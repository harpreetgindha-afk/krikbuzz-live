import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { openDb, type Db } from "../server/db.ts";
import { rateLimiter } from "../server/rateLimit.ts";

let app: Awaited<ReturnType<typeof createApp>>;
let db: Db;
let base: string;

beforeAll(async () => {
  db = await openDb("");
  app = await createApp(db);
  await new Promise<void>((ready) => app.server.listen(0, ready));
  base = `http://localhost:${(app.server.address() as AddressInfo).port}/api`;
});
afterAll(() => app.close());

async function post(path: string, body: unknown, token?: string) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const asha = { email: "asha@example.com", password: "cricket-123", name: "Asha" };

it("signs up, then logs in with the same details", async () => {
  const made = await post("/auth/signup", asha);
  expect(made.status).toBe(201);
  expect(made.body.token).toMatch(/^[0-9a-f]{64}$/);
  expect(made.body.user).toEqual({ id: expect.any(Number), email: asha.email, name: "Asha", role: "fan" });

  const back = await post("/auth/login", { email: " ASHA@example.com ", password: asha.password });
  expect(back.status).toBe(200);
  expect(back.body.user).toEqual(made.body.user);
});

it("refuses a wrong password, an unknown email and a repeated email", async () => {
  expect((await post("/auth/login", { ...asha, password: "wrong-password" })).status).toBe(401);
  expect((await post("/auth/login", { ...asha, email: "nobody@example.com" })).status).toBe(401);
  expect((await post("/auth/signup", asha)).status).toBe(409);
});

it("creates one account when the same email signs up five times at once", async () => {
  const same = { ...asha, email: "race@example.com" };
  const results = await Promise.all(Array.from({ length: 5 }, () => post("/auth/signup", same)));
  expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
});

it("refuses missing or odd input without crashing", async () => {
  for (const bad of [{}, null, { email: 5 }, { ...asha, email: "no" }, { ...asha, password: "short" }, { ...asha, name: " " }]) {
    expect((await post("/auth/signup", bad)).status).toBe(400);
  }
});

it("never stores the password or the token itself", async () => {
  const { body } = await post("/auth/login", asha);
  const saved = JSON.stringify([
    (await db.query("SELECT * FROM users")).rows, (await db.query("SELECT * FROM sessions")).rows,
  ]);
  expect(saved).not.toContain(asha.password);
  expect(saved).not.toContain(body.token);
});

it("lets only an admin use /simulate, and nobody can sign up as one", async () => {
  const path = "/matches/demo/simulate";
  const sneaky = await post("/auth/signup", { ...asha, email: "sneaky@example.com", role: "admin" });
  expect(sneaky.body.user.role).toBe("fan");
  expect((await post(path, {})).status).toBe(401);
  expect((await post(path, {}, "made-up-token")).status).toBe(401);
  expect((await post(path, {}, sneaky.body.token)).status).toBe(403);

  await app.auth.signup("boss@example.com", "admin-pass-1", "Boss", "admin");
  const admin = await post("/auth/login", { email: "boss@example.com", password: "admin-pass-1" });
  const done = await post(path, { balls: 6 }, admin.body.token);
  expect(done.status).toBe(200);
  expect(done.body.balls).toHaveLength(6);
  expect((await post(path, { balls: 1000 }, admin.body.token)).status).toBe(400);
});

it("refuses an expired token", async () => {
  const { body } = await post("/auth/login", { ...asha, email: "race@example.com" });
  await db.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
  expect((await post("/matches/demo/simulate", {}, body.token)).status).toBe(401);
});

it("slows down password guessing", async () => {
  const tries = await Promise.all(Array.from({ length: 12 }, () =>
    post("/auth/login", { email: "target@example.com", password: "guess-guess" })));
  expect(tries.filter((r) => r.status === 429)).toHaveLength(2);
});

it("rate limiter opens again after the window", () => {
  const allow = rateLimiter(5, 10_000);
  expect([1, 2, 3, 4, 5, 6].map((n) => allow("fan", n))).toEqual([true, true, true, true, true, false]);
  expect(allow("someone else", 6)).toBe(true);
  expect(allow("fan", 10_002)).toBe(true);
});
