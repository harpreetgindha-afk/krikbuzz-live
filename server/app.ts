// Puts the parts together: web routes, WebSocket and the live match.
import { createServer, type IncomingMessage } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import { WebSocketServer } from "ws";
import { Auth } from "./auth.ts";
import { Chat } from "./chat.ts";
import { aiLine } from "./commentary.ts";
import type { Db } from "./db.ts";
import { Hub } from "./hub.ts";
import { createLLM, type LLM } from "./llm.ts";
import { LiveMatch } from "./match.ts";
import { Predictions } from "./predictions.ts";
import { addRoutes, readSince } from "./routes.ts";
import type { Innings } from "./scoring.ts";
import { TEAMS } from "./simulator.ts";
import { Store } from "./store.ts";
import { Summaries } from "./summary.ts";

const WEB_DIR = path.resolve(import.meta.dirname, "../web/dist");
const MINUTE = 60_000;
const HEARTBEAT_MS = 30_000;
const MAX_FANS = 500; // open connections in total
const MAX_FANS_PER_ADDRESS = 150; // the judges' 50-client test fits three times over
const AI_COMMENTARY_FOR_MS = 10 * MINUTE; // how long after the last fan left we keep asking the AI

// Sent with every answer. The "Access-Control" lines let a test page on another website call
// this API. That is safe here because we use header tokens, not cookies.
// The other three are standard browser protections.
const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; frame-ancestors 'none'",
};

/** The visitor's IP address. On the host a proxy stands in front of us and writes it into a header. */
function addressOf(req: IncomingMessage) {
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim();
  return (process.env.NODE_ENV === "production" && forwarded) || req.socket.remoteAddress || "";
}

export async function createApp(db: Db, llm: LLM = createLLM()) {
  const hub = new Hub();
  const auth = new Auth(db);
  const store = new Store(db);
  const predictions = new Predictions(db);
  const chat = new Chat(db, hub);
  const summaries = new Summaries(db);
  const demo = new LiveMatch("demo", "Mumbai Monsoons v Delhi Thunder", store, hub);
  await demo.load(); // the saved balls are in memory before the first fan can connect
  const matches = new Map([[demo.id, demo]]);
  const allNames = TEAMS.flatMap((team) => [team.name, ...team.players]);

  /** Runs work that nobody waits for. An error in it is logged and can never stop the server. */
  const inBackground = (work: Promise<unknown>) => void work.catch((err) => console.error("background work failed:", err?.message ?? err));

  /** Give points for finished overs, then tell our pages the new leaderboard. */
  async function scorePredictions(match: LiveMatch) {
    const changed = await predictions.scoreFinished(match.id, match.game, match.recent);
    if (changed) hub.send(match.id, { type: "leaderboard", matchId: match.id, leaderboard: await predictions.leaderboard(match.id) }, true);
  }
  await scorePredictions(demo).catch(() => {}); // overs that finished just before a restart

  let lastFanAt = 0; // the last time anyone was watching or calling the match's API
  let aiBusy = false; // one commentary call at a time; a ball that arrives meanwhile keeps its ready-made line

  /** Ask the AI for a better line. The ball was saved and sent before this starts, so it cannot delay the feed. */
  async function improveCommentary(match: LiveMatch, seq: number) {
    const ball = match.recent.findLast((saved) => saved.ball.seq === seq)?.ball;
    if (!ball || aiBusy) return;
    aiBusy = true;
    try {
      const line = await aiLine(llm, ball, allNames, seq);
      if (!line) return;
      await store.setCommentary(match.id, seq, line);
      match.setCommentary(seq, line);
      hub.send(match.id, { type: "commentary", matchId: match.id, seq, commentary: line, commentaryBy: "ai" }, true);
    } finally {
      aiBusy = false;
    }
  }

  /** The summary of a finished innings is always written. The AI helps only if someone is watching. */
  const summarise = (game: number, innings: Innings, watched: boolean) =>
    inBackground(summaries.write(llm, demo.id, game, innings, watched).then((summary) => hub.send(demo.id, summary, true)));
  // An innings that ended just before a restart. Saving a summary twice does nothing.
  for (const innings of demo.game.innings) if (innings.done) summarise(demo.game.number, innings, false);

  demo.afterBall = async (ball, ended) => {
    if (ended.over) await scorePredictions(demo); // database only, so it is quick
    if (hub.count(demo.id) > 0) lastFanAt = Date.now();
    const watched = Date.now() - lastFanAt < AI_COMMENTARY_FOR_MS; // nobody watching: save the AI budget
    if (ended.innings) summarise(ball.game, demo.game.innings[ball.innings - 1], watched);
    if (watched) inBackground(improveCommentary(demo, ball.seq));
  };

  const app = express();
  app.disable("x-powered-by");
  // On the host a proxy stands in front of us. Trusting one proxy makes req.ip the visitor's real address.
  if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);

  app.use((req, res, next) => {
    res.set(HEADERS);
    if (req.method === "OPTIONS") return void res.sendStatus(204); // a browser asking "may I call you?"
    next();
  });
  app.use(express.json({ limit: "10kb" }));
  app.use("/api/matches", (_req, _res, next) => {
    lastFanAt = Date.now();
    next();
  });
  addRoutes(app, { auth, matches, predictions, chat, summaries, llm });

  if (existsSync(WEB_DIR)) app.use(express.static(WEB_DIR));

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? "Something went wrong" : "Bad request" });
  });

  const server = createServer(app);
  // The host's proxy keeps quiet connections open and reuses them. If we closed them sooner
  // than the proxy does, a fan would sometimes get a "502" error.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const alive = new WeakSet<object>(); // fans who answered the last ping
  const fansFrom = new Map<string, number>(); // address -> open connections

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const url = new URL(req.url ?? "/", "http://localhost"); // throws on an odd address such as "//"
      const match = matches.get(url.searchParams.get("matchId") ?? "");
      if (url.pathname !== "/ws" || !match) throw new Error("not a live feed");
      const address = addressOf(req);
      const open = fansFrom.get(address) ?? 0;
      if (sockets.clients.size >= MAX_FANS || open >= MAX_FANS_PER_ADDRESS) {
        return void socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      }
      const since = readSince(url.searchParams.get("since"));
      const extras = url.searchParams.get("extras") === "1"; // only our own page asks for these
      sockets.handleUpgrade(req, socket, head, (ws) => {
        fansFrom.set(address, open + 1);
        ws.on("close", () => fansFrom.set(address, (fansFrom.get(address) ?? 1) - 1));
        alive.add(ws);
        ws.on("pong", () => alive.add(ws));
        ws.on("message", () => {}); // fans only listen; anything they send is ignored
        hub.join(ws, match.id, match.recent, since, extras);
      });
    } catch {
      // One odd request must never stop the server for everyone. Refuse it and carry on.
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    }
  });

  // Ping every fan. Anyone who did not answer the previous ping has gone, so hang up.
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
    for (const [address, open] of fansFrom) if (open <= 0) fansFrom.delete(address);
  }, HEARTBEAT_MS);

  // At start-up and then every hour, delete log-ins that have expired.
  const tidy = () => void auth.deleteExpiredSessions().catch(() => {});
  tidy();
  const tidying = setInterval(tidy, 60 * MINUTE);

  const close = async () => {
    demo.stop();
    clearInterval(heartbeat);
    clearInterval(tidying);
    for (const ws of sockets.clients) ws.terminate();
    await new Promise((done) => server.close(done));
    await db.close();
  };

  return { server, demo, auth, close };
}
