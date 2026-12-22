// Puts the parts together: web routes, WebSocket and the live match.
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import { WebSocketServer } from "ws";
import { Auth, readCredentials } from "./auth.ts";
import type { Db } from "./db.ts";
import { Hub } from "./hub.ts";
import { LiveMatch } from "./match.ts";
import { RateLimiter } from "./rateLimit.ts";
import { Store } from "./store.ts";

const WEB_DIR = path.resolve(import.meta.dirname, "../web/dist");
const MINUTE = 60_000;
const HEARTBEAT_MS = 30_000;
const STALLED_AFTER_MS = 10_000;
const MAX_EXTRA_BALLS = 6;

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

/** Turns "?since=41" into 41. Anything we cannot read gives null. A negative number gives 0. */
function readSince(value: unknown): number | null {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : null;
}

export async function createApp(db: Db) {
  const hub = new Hub();
  const auth = new Auth(db);
  const demo = new LiveMatch("demo", "Mumbai Monsoons v Delhi Thunder", new Store(db), hub);
  await demo.load(); // the saved balls are in memory before the first fan can connect
  const matches = new Map([[demo.id, demo]]);

  // Limits. An "address" is the visitor's IP address.
  const signups = new RateLimiter(300, 60 * MINUTE); // new accounts, per address
  const loginTries = new RateLimiter(600, 10 * MINUTE); // every login try, per address
  const wrongPasswords = new RateLimiter(10, 10 * MINUTE); // wrong passwords only, per address and email
  const extraBalls = new RateLimiter(30, MINUTE); // balls bowled by admins, all admins together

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

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // For monitoring: answers 503 when no ball has been saved for 10 seconds.
  app.get("/api/status", (_req, res) => {
    const live = Date.now() - demo.lastBallAt < STALLED_AFTER_MS;
    res.status(live ? 200 : 503).json({
      match: live ? "live" : "stalled",
      db: demo.saving ? "ok" : "failing",
      lastSeq: demo.lastSeq,
    });
  });

  app.post("/api/auth/signup", async (req, res) => {
    const input = readCredentials(req.body, true);
    if (typeof input === "string") return void res.status(400).json({ error: input });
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

  app.get("/api/matches", (_req, res) => {
    res.json({ matches: [...matches.values()].map((m) => m.summary()) });
  });

  app.get("/api/matches/:id", (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) return void res.status(404).json({ error: "Match not found" });
    res.json({ ...match.summary(), game: match.game });
  });

  app.get("/api/matches/:id/balls", (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) return void res.status(404).json({ error: "Match not found" });
    const since = readSince(req.query.since) ?? 0;
    res.json({ balls: match.recent.filter((saved) => saved.ball.seq > since).map((saved) => saved.ball) });
  });

  // Admins can bowl up to 6 extra balls at once. The admin test login is public, so all admins
  // share one budget. Over the budget they simply get fewer balls, never an error.
  app.post("/api/matches/:id/simulate", auth.requireUser, auth.requireAdmin, async (req, res) => {
    const match = matches.get(String(req.params.id));
    if (!match) return void res.status(404).json({ error: "Match not found" });
    const wanted = Math.min(MAX_EXTRA_BALLS, Math.max(1, Math.floor(Number(req.body?.balls)) || 1));
    const balls = [];
    while (balls.length < wanted && extraBalls.allow("all admins")) balls.push(await match.bowl());
    res.json({ balls });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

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

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const url = new URL(req.url ?? "/", "http://localhost"); // throws on an odd address such as "//"
      const match = matches.get(url.searchParams.get("matchId") ?? "");
      if (url.pathname !== "/ws" || !match) throw new Error("not a live feed");
      const since = readSince(url.searchParams.get("since"));
      sockets.handleUpgrade(req, socket, head, (ws) => {
        alive.add(ws);
        ws.on("pong", () => alive.add(ws));
        hub.join(ws, match.id, match.recent, since);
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
