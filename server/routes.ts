// Every web address of the API. app.ts builds the parts and hands them in.
import type { Express, Request, Response } from "express";
import { askTheMatch } from "./ask.ts";
import { type Auth, readCredentials } from "./auth.ts";
import type { Chat } from "./chat.ts";
import type { LLM } from "./llm.ts";
import type { LiveMatch } from "./match.ts";
import { blocks, listBlocks } from "./moderation.ts";
import { BUCKETS, type Predictions } from "./predictions.ts";
import { RateLimiter } from "./rateLimit.ts";
import { scorecard } from "./scorecard.ts";
import { OVERS } from "./scoring.ts";
import type { Summaries } from "./summary.ts";

const MINUTE = 60_000;
const STALLED_AFTER_MS = 10_000;
const MAX_EXTRA_BALLS = 6;

export interface Parts {
  auth: Auth;
  matches: Map<string, LiveMatch>;
  predictions: Predictions;
  chat: Chat;
  summaries: Summaries;
  llm: LLM;
}

/** Turns "?since=41" into 41. Anything we cannot read gives null. A negative number gives 0. */
export function readSince(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : null;
}

export function addRoutes(app: Express, { auth, matches, predictions, chat, summaries, llm }: Parts) {
  const demo = matches.get("demo")!;

  // Limits. An "address" is the visitor's IP address.
  const signups = new RateLimiter(300, 60 * MINUTE); // new accounts, per address
  const loginTries = new RateLimiter(600, 10 * MINUTE); // every login try, per address
  const wrongPasswords = new RateLimiter(10, 10 * MINUTE); // wrong passwords only, per address and email
  const extraBalls = new RateLimiter(30, MINUTE); // balls bowled by admins, all admins together
  const chatMessages = new RateLimiter(5, 10_000); // the brief: 5 messages per 10 seconds, per fan
  const aiQuestions = new RateLimiter(10, MINUTE); // per fan; over this, Ask still answers, without the AI

  /** Finds the match named in the address. Answers 404 itself when there is none. */
  const findMatch = (req: Request, res: Response) => {
    const match = matches.get(String(req.params.id));
    if (!match) res.status(404).json({ error: "Match not found" });
    return match;
  };

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // For monitoring: answers 503 when no ball has been saved for 10 seconds.
  app.get("/api/status", (_req, res) => {
    const live = Date.now() - demo.lastBallAt < STALLED_AFTER_MS;
    res.status(live ? 200 : 503).json({
      match: live ? "live" : "stalled",
      db: demo.saving ? "ok" : "failing",
      ai: llm.status(),
      lastSeq: demo.lastSeq,
    });
  });

  // ---- Accounts ----

  app.post("/api/auth/signup", async (req, res) => {
    const input = readCredentials(req.body, true);
    if (typeof input === "string") return void res.status(400).json({ error: input });
    // Names are shown to everyone on the leaderboard and in chat.
    if (listBlocks(input.name)) return void res.status(400).json({ error: "Please choose a different name" });
    if (!signups.allow(req.ip ?? "")) return void res.status(429).json({ error: "Too many new accounts. Try again later." });
    const user = await auth.signup(input.email, input.password, input.name);
    if (!user) return void res.status(409).json({ error: "This email already has an account" });
    res.status(201).json({ token: await auth.newToken(user), user });
  });

  app.post("/api/auth/login", async (req, res) => {
    const input = readCredentials(req.body, false);
    if (typeof input === "string") return void res.status(400).json({ error: input });
    const address = req.ip ?? "";
    const guesser = `${address} ${input.email}`;
    if (!loginTries.allow(address) || wrongPasswords.isFull(guesser)) {
      return void res.status(429).json({ error: "Too many tries. Wait a few minutes." });
    }
    const user = await auth.login(input.email, input.password);
    if (!user) {
      wrongPasswords.add(guesser); // only wrong passwords count, so logging in correctly is never blocked
      return void res.status(401).json({ error: "Wrong email or password" });
    }
    res.json({ token: await auth.newToken(user), user });
  });

  app.post("/api/auth/logout", auth.requireUser, async (_req, res) => {
    await auth.logout(res.locals.tokenHash);
    res.json({ ok: true });
  });

  // ---- The match ----

  app.get("/api/matches", (_req, res) => {
    res.json({ matches: [...matches.values()].map((m) => m.summary()) });
  });

  app.get("/api/matches/:id", (req, res) => {
    const match = findMatch(req, res);
    if (match) res.json({ ...match.summary(), game: match.game.number });
  });

  app.get("/api/matches/:id/balls", (req, res) => {
    const match = findMatch(req, res);
    if (!match) return;
    const since = readSince(req.query.since) ?? 0;
    res.json({ balls: match.recent.filter((saved) => saved.ball.seq > since).map((saved) => saved.ball) });
  });

  app.get("/api/matches/:id/scorecard", async (req, res) => {
    const match = findMatch(req, res);
    if (match) res.json({ ...scorecard(match.game), summaries: await summaries.ofGame(match.id, match.game.number) });
  });

  // Admins can bowl up to 6 extra balls at once. The admin test login is public, so all admins
  // share one budget. Over the budget they simply get fewer balls, never an error.
  app.post("/api/matches/:id/simulate", auth.requireUser, auth.requireAdmin, async (req, res) => {
    const match = findMatch(req, res);
    if (!match) return;
    const wanted = Math.min(MAX_EXTRA_BALLS, Math.max(1, Math.floor(Number(req.body?.balls)) || 1));
    const balls = [];
    while (balls.length < wanted && extraBalls.allow("all admins")) balls.push(await match.bowl());
    res.json({ balls });
  });

  // ---- Predictions ----

  app.post("/api/matches/:id/predictions", auth.requireUser, async (req, res) => {
    const match = findMatch(req, res);
    if (!match) return;
    const innings = Number(req.body?.innings);
    const over = Number(req.body?.over);
    const bucket = String(req.body?.bucket ?? "").trim();
    const bucketOk = (BUCKETS as readonly string[]).includes(bucket);
    if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > OVERS || !bucketOk) {
      return void res.status(400).json({ error: `Send innings (1 or 2), over (1 to ${OVERS}) and bucket (${BUCKETS.join(", ")})` });
    }
    // An innings that ended early (all out) has no more overs to guess.
    if (!match.game.result && match.game.innings[innings - 1]?.done) {
      return void res.status(409).json({ code: "locked", error: "That innings is over" });
    }
    // Once a game has its result, the next ball starts a new game. A guess made now is for that game.
    const game = match.game.result ? match.game.number + 1 : match.game.number;
    const outcome = await predictions.add(match.id, { game, innings, over }, res.locals.user.id, bucket as (typeof BUCKETS)[number], match.lastSeq);
    if (outcome === "locked") return void res.status(409).json({ code: "locked", error: "Predictions for this over are closed" });
    if (outcome === "duplicate") return void res.status(409).json({ code: "duplicate", error: "You have already predicted this over" });
    res.status(201).json({ prediction: { matchId: match.id, game, innings, over, bucket, points: null } });
  });

  app.get("/api/matches/:id/predictions", auth.requireUser, async (req, res) => {
    const match = findMatch(req, res);
    if (match) res.json({ predictions: await predictions.mine(match.id, res.locals.user.id) });
  });

  app.get("/api/matches/:id/leaderboard", async (req, res) => {
    const match = findMatch(req, res);
    if (match) res.json({ leaderboard: await predictions.leaderboard(match.id) });
  });

  // ---- Chat ----

  app.get("/api/matches/:id/chat", async (req, res) => {
    const match = findMatch(req, res);
    if (match) res.json({ messages: await chat.recent(match.id) });
  });

  // The order of the checks matters: the cheap ones first, and the limit before the AI,
  // so someone sending a flood of messages cannot use up the AI budget.
  app.post("/api/matches/:id/chat", auth.requireUser, async (req, res) => {
    const match = findMatch(req, res);
    if (!match) return;
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (text.length < 1 || text.length > 280) return void res.status(400).json({ error: "Write a message of 1 to 280 characters" });
    if (!chatMessages.allow(String(res.locals.user.id))) {
      return void res.status(429).json({ error: "Slow down: 5 messages every 10 seconds" });
    }
    if (await blocks(llm, text)) return void res.status(422).json({ error: "Message blocked: keep it friendly" });
    res.status(201).json({ message: await chat.add(match.id, res.locals.user, text) });
  });

  // ---- Ask the match ----

  // Always answers 200 with { answer }. A question we cannot answer gets a polite refusal, not an error.
  app.post("/api/matches/:id/ask", auth.requireUser, async (req, res) => {
    const match = findMatch(req, res);
    if (!match) return;
    const question = typeof req.body?.question === "string" ? req.body.question.trim().slice(0, 300) : "";
    if (!question) return void res.status(400).json({ error: "Send a question" });
    const mayUseAi = aiQuestions.allow(String(res.locals.user.id));
    res.json(await askTheMatch(llm, match.game, match.currentBalls(), question, mayUseAi));
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
}
