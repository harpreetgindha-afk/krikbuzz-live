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
import { rateLimiter } from "./rateLimit.ts";
import { Store } from "./store.ts";

const WEB_DIR = path.resolve(import.meta.dirname, "../web/dist");
const HEARTBEAT_MS = 30_000;

/** Turns "?since=41" into 41. Missing gives null; nonsense gives "bad". */
function readSince(value: unknown): number | null | "bad" {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : "bad";
}

export async function createApp(db: Db) {
  const store = new Store(db);
  const hub = new Hub(store);
  const auth = new Auth(db);
  const mayTryLogin = rateLimiter(10, 60_000);
  const demo = new LiveMatch("demo", "Mumbai Monsoons v Delhi Thunder", store, hub);
  await demo.load();
  const matches = new Map([[demo.id, demo]]);

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "10kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/auth/signup", async (req, res) => {
    const input = readCredentials(req.body, true);
    if (typeof input === "string") return void res.status(400).json({ error: input });
    const user = await auth.signup(input.email, input.password, input.name);
    if (!user) return void res.status(409).json({ error: "This email already has an account" });
    res.status(201).json({ token: await auth.newToken(user), user });
  });

  app.post("/api/auth/login", async (req, res) => {
    const input = readCredentials(req.body, false);
    if (typeof input === "string") return void res.status(400).json({ error: input });
    if (!mayTryLogin(input.email)) return void res.status(429).json({ error: "Too many tries. Wait a minute." });
    const user = await auth.login(input.email, input.password);
    if (!user) return void res.status(401).json({ error: "Wrong email or password" });
    res.json({ token: await auth.newToken(user), user });
  });

  app.get("/api/matches", (_req, res) => {
    res.json({ matches: [...matches.values()].map((m) => m.summary()) });
  });

  app.get("/api/matches/:id", (req, res) => {
    const match = matches.get(req.params.id);
    if (!match) return void res.status(404).json({ error: "Match not found" });
    res.json({ ...match.summary(), game: match.game });
  });

  app.get("/api/matches/:id/balls", async (req, res) => {
    if (!matches.has(req.params.id)) return void res.status(404).json({ error: "Match not found" });
    const since = readSince(req.query.since);
    if (since === "bad") return void res.status(400).json({ error: "since must be a whole number" });
    res.json({ balls: await store.ballsSince(req.params.id, since ?? 0) });
  });

  // Admins can bowl extra balls at once, to show the match moving faster.
  app.post("/api/matches/:id/simulate", auth.requireUser, auth.requireAdmin, async (req, res) => {
    const match = matches.get(String(req.params.id));
    if (!match) return void res.status(404).json({ error: "Match not found" });
    const count = req.body?.balls ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 60) {
      return void res.status(400).json({ error: "balls must be a whole number from 1 to 60" });
    }
    const balls = [];
    for (let i = 0; i < count; i++) balls.push(await match.bowl());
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
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const alive = new WeakSet<object>(); // fans who answered the last ping

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const matchId = url.searchParams.get("matchId") ?? "";
    const since = readSince(url.searchParams.get("since"));
    if (url.pathname !== "/ws" || !matches.has(matchId) || since === "bad") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      alive.add(ws);
      ws.on("pong", () => alive.add(ws));
      void hub.join(ws, matchId, since);
    });
  });

  // Ping every fan. Anyone who did not answer the previous ping has gone, so hang up.
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, HEARTBEAT_MS);

  const close = async () => {
    demo.stop();
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    await new Promise((done) => server.close(done));
    await db.close();
  };

  return { server, demo, auth, close };
}
