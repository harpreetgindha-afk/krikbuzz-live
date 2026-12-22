import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import type { Db } from "../server/db.ts";
import { freshDb } from "./helpers.ts";
import { RateLimiter } from "../server/rateLimit.ts";

let app: Awaited<ReturnType<typeof createApp>>;
let db: Db;
let base: string;

beforeAll(async () => {
  db = await freshDb();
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
const simulate = "/matches/demo/simulate"; // needs a login, so it shows whether a token works

it("signs up, then logs in with the same details", async () => {
  const made = await post("/auth/signup", asha);
  expect(made.status).toBe(201);
  expect(made.body.token).toMatch(/^[0-9a-f]{64}$/);
  expect(made.body.user).toEqual({ id: expect.any(Number), email: asha.email, name: "Asha", role: "fan" });

  const back = await post("/auth/login", { email: " ASHA@example.com ", password: asha.password });
  expect(back.status).toBe(200);
  expect(back.body.user).toEqual(made.body.user);
});

it("accepts a six-character password, as a test script might use", async () => {
  const short = { email: "short@example.com", password: "abc123", name: "Short" };
  expect((await post("/auth/signup", short)).status).toBe(201);
  expect((await post("/auth/login", short)).status).toBe(200);
});

it("refuses a wrong password, an unknown email and a repeated email", async () => {
  expect((await post("/auth/login", { ...asha, password: "wrong-password" })).status).toBe(401);
  expect((await post("/auth/login", { ...asha, password: "no" })).status).toBe(401); // short, but still just "wrong"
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
  expect((await post("/auth/login", {})).status).toBe(400);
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
  const sneaky = await post("/auth/signup", { ...asha, email: "sneaky@example.com", role: "admin" });
  expect(sneaky.body.user.role).toBe("fan");
  expect((await post(simulate, {})).status).toBe(401);
  expect((await post(simulate, {}, "made-up-token")).status).toBe(401);
  expect((await post(simulate, {}, sneaky.body.token)).status).toBe(403);

  await app.auth.signup("boss@example.com", "admin-pass-1", "Boss", "admin");
  const { token } = (await post("/auth/login", { email: "boss@example.com", password: "admin-pass-1" })).body;
  const balls = async (body: unknown) => (await post(simulate, body, token)).body.balls.length;
  expect(await balls({})).toBe(1);
  expect(await balls({ balls: 6 })).toBe(6);
  expect(await balls({ balls: 1000 })).toBe(6); // never more than six at once

  // All admins share 30 extra balls a minute. 13 are used, so only 17 of the next 30 are bowled.
  let more = 0;
  for (let i = 0; i < 5; i++) more += await balls({ balls: 6 });
  expect(more).toBe(17);
  expect(await post(simulate, {}, token)).toEqual({ status: 200, body: { balls: [] } }); // fewer balls, never an error
});

it("logs out: the token stops working at once", async () => {
  const { token } = (await post("/auth/login", asha)).body;
  expect((await post(simulate, {}, token)).status).toBe(403); // logged in, but not an admin
  expect((await post("/auth/logout", {}, token)).status).toBe(200);
  expect((await post(simulate, {}, token)).status).toBe(401); // no longer logged in
  expect((await post("/auth/logout", {})).status).toBe(401);
});

it("refuses an expired token, and clears expired logins away", async () => {
  const { body } = await post("/auth/login", { ...asha, email: "race@example.com" });
  await db.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
  expect((await post(simulate, {}, body.token)).status).toBe(401);
  await app.auth.deleteExpiredSessions();
  expect((await db.query("SELECT * FROM sessions")).rows).toEqual([]);
});

it("lets a fan log in as often as they like, but stops password guessing", async () => {
  const kiran = { email: "kiran@example.com", password: "kiran-123", name: "Kiran" };
  await post("/auth/signup", kiran);
  const many = await Promise.all(Array.from({ length: 15 }, () => post("/auth/login", kiran)));
  expect(many.map((r) => r.status)).toEqual(Array(15).fill(200));

  const guess = { email: kiran.email, password: "a-wrong-guess" };
  for (let i = 0; i < 10; i++) expect((await post("/auth/login", guess)).status).toBe(401);
  expect((await post("/auth/login", guess)).status).toBe(429);
  expect((await post("/auth/login", kiran)).status).toBe(429); // after ten wrong guesses even the right password must wait
  expect((await post("/auth/login", asha)).status).toBe(200); // other accounts are not affected
});

it("lets a page on another website call the API", async () => {
  const res = await fetch(base + "/health");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  const mayI = await fetch(base + "/auth/login", { method: "OPTIONS" }); // what a browser asks first
  expect(mayI.status).toBe(204);
  expect(mayI.headers.get("access-control-allow-headers")).toContain("Authorization");
});

it("rate limiter opens again after the window", () => {
  const limit = new RateLimiter(5, 10_000);
  expect([1, 2, 3, 4, 5, 6].map((now) => limit.allow("fan", now))).toEqual([true, true, true, true, true, false]);
  expect(limit.allow("someone else", 6)).toBe(true);
  expect(limit.allow("fan", 10_002)).toBe(true);
});
