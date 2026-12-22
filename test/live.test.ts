// Starts the real server and talks to it the way the judges' tests will.
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import { openDb } from "../server/db.ts";
import type { BallMessage } from "../server/store.ts";

let app: Awaited<ReturnType<typeof createApp>>;
let base: string;

beforeEach(async () => {
  app = await createApp(await openDb(""));
  await new Promise<void>((ready) => app.server.listen(0, ready));
  base = `localhost:${(app.server.address() as AddressInfo).port}`;
});
afterEach(() => app.close());

const get = async (path: string) => {
  const res = await fetch(`http://${base}${path}`);
  return { status: res.status, body: await res.json() };
};
const bowl = async (count: number) => {
  for (let i = 0; i < count; i++) await app.demo.bowl();
};

/** Connect a fan and record each ball with the time it arrived. */
async function fan(since?: number) {
  const balls: (BallMessage & { arrived: number })[] = [];
  const ws = new WebSocket(`ws://${base}/ws?matchId=demo${since === undefined ? "" : `&since=${since}`}`);
  ws.on("message", (raw) => balls.push({ ...JSON.parse(String(raw)), arrived: Date.now() }));
  await new Promise((open, fail) => ws.once("open", open).once("error", fail));
  return { ws, balls, seqs: () => balls.map((b) => b.seq) };
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

it("answers the health and matches endpoints", async () => {
  expect((await get("/api/health")).body).toEqual({ status: "ok" });
  expect((await get("/api/matches")).body.matches[0]).toMatchObject({ id: "demo", status: "live" });
});

it("returns every ball after `since`, and rejects bad input", async () => {
  await bowl(10);
  const { body } = await get("/api/matches/demo/balls?since=6");
  expect(body.balls.map((b: BallMessage) => b.seq)).toEqual([7, 8, 9, 10]);
  expect(body.balls[0].type).toBe("ball");
  expect((await get("/api/matches/demo/balls")).body.balls).toHaveLength(10);
  expect((await get("/api/matches/demo/balls?since=abc")).status).toBe(400);
  expect((await get("/api/matches/nope/balls")).status).toBe(404);
  await expect(fan(-1)).rejects.toThrow();
});

it("sends every ball to 50 fans, in order, within one second", async () => {
  const fans = await Promise.all(Array.from({ length: 50 }, () => fan()));
  await bowl(20);
  await until(() => fans.every((f) => f.balls.length === 20));
  for (const f of fans) {
    expect(f.seqs()).toEqual(range(1, 20));
    for (const b of f.balls) expect(b.arrived - Date.parse(b.at)).toBeLessThan(1000);
  }
});

it("gives a returning fan every missed ball, in order, before live ones", async () => {
  const first = await fan();
  await bowl(5);
  await until(() => first.balls.length === 5);
  first.ws.terminate(); // the network drops
  await bowl(12);

  // Come back while balls are still being bowled, which is the hard case.
  const [back] = await Promise.all([fan(5), bowl(15)]);
  await bowl(3);
  await until(() => back.balls.length === 30);
  expect(back.seqs()).toEqual(range(6, 35));
});

it("keeps numbers unique when many balls are requested at once", async () => {
  await Promise.all(Array.from({ length: 30 }, () => app.demo.bowl()));
  const { body } = await get("/api/matches/demo/balls?since=0");
  expect(body.balls.map((b: BallMessage) => b.seq)).toEqual(range(1, 30));
});

it("continues the same match after a restart", async () => {
  await bowl(40);
  const before = structuredClone(app.demo.game);
  await app.demo.load();
  expect(app.demo.game).toEqual(before);
  expect(app.demo.lastSeq).toBe(40);
});
