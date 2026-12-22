// Shared by the feature tests: start the real server on a free port and talk to it like a judge's test would.
import type { AddressInfo } from "node:net";
import pg from "pg";
import { expect } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import { openDb, type Db } from "../server/db.ts";
import type { AiRequest, LLM } from "../server/llm.ts";

/** A stand-in for the AI. The test decides what it "says". */
export const fakeAi = (reply: (request: AiRequest) => string | null | Promise<string | null>): LLM =>
  Object.assign(async (request: AiRequest) => reply(request), { status: () => "ok" as const });
export const noAi = fakeAi(() => null);

/**
 * A new, empty database for one test.
 * Normally that is the built-in one, in memory. When TEST_DATABASE_URL points at a real Postgres
 * (as it does in GitHub Actions), each test gets its own freshly created database there instead,
 * so the same tests also prove the SQL works on the real thing.
 */
export async function freshDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return openDb("");
  const name = `test_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
  const admin = new pg.Client(url);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  return openDb(url.replace(/\/[^/]*$/, `/${name}`));
}

const running: { close(): Promise<void> }[] = [];
/** Stop every server a test started. Call it in afterEach. */
export const stopServers = async () => {
  for (const app of running.splice(0)) await app.close();
};

export async function startServer(llm: LLM = noAi) {
  const db = await freshDb();
  const app = await createApp(db, llm);
  running.push(app);
  await new Promise<void>((ready) => app.server.listen(0, ready));
  const host = `localhost:${(app.server.address() as AddressInfo).port}`;
  let users = 0;

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(`http://${host}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  return {
    app,
    db,
    get: (path: string, token?: string) => call("GET", path, undefined, token),
    post: (path: string, body: unknown, token?: string) => call("POST", path, body, token),

    /** Sign up a new fan and return their token and id. */
    async newFan(name = "Fan") {
      const made = await call("POST", "/auth/signup", { email: `fan${++users}@example.com`, password: "cricket-123", name });
      return { token: made.body.token as string, id: made.body.user.id as number, name };
    },

    /** Bowl until `done` is true. */
    async bowlUntil(done: () => boolean) {
      for (let i = 0; i < 400 && !done(); i++) await app.demo.bowl();
      expect(done()).toBe(true);
    },

    /** Open a WebSocket and collect everything it receives. */
    async listen(query = "") {
      const messages: any[] = [];
      const ws = new WebSocket(`ws://${host}/ws?matchId=demo${query}`);
      ws.on("message", (raw) => messages.push(JSON.parse(String(raw))));
      await new Promise((open, fail) => ws.once("open", open).once("error", fail));
      return { ws, messages, ofType: (type: string) => messages.filter((m) => m.type === type) };
    },
  };
}

export async function until(check: () => boolean) {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
}
