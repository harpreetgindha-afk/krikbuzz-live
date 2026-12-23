// Starts the real server and talks to it the way the judges' tests will.
import { connect, type AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../server/app.ts";
import type { Db } from "../server/db.ts";
import { freshDb } from "./helpers.ts";
import { Hub } from "../server/hub.ts";
import { LiveMatch } from "../server/match.ts";
import type { BallMessage, Store } from "../server/store.ts";

let app: Awaited<ReturnType<typeof createApp>>;
let db: Db;
let base: string;

beforeEach(async () => {
  db = await freshDb();
  app = await createApp(db);
  await new Promise<void>((ready) => app.server.listen(0, ready));
  base = `localhost:${(app.server.address() as AddressInfo).port}`;
  vi.spyOn(console, "error").mockImplementation(() => {}); // the failure tests log on purpose
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

const get = async (path: string) => {
  const res = await fetch(`http://${base}${path}`);
  return { status: res.status, body: await res.json() };
};
const bowl = async (count: number) => {
  for (let i = 0; i < count; i++) await app.demo.bowl();
};
const store = () => (app.demo as any).store as Store;

/** Connect a fan and record each ball with the time it arrived. `since` goes into the address exactly as given. */
async function fan(since?: number | string) {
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

it("answers the health, matches and status endpoints", async () => {
  expect((await get("/api/health")).body).toEqual({ status: "ok" });
  expect((await get("/api/matches")).body.matches[0]).toMatchObject({ id: "demo", status: "live" });
  expect(await get("/api/status")).toMatchObject({ status: 503, body: { match: "stalled" } }); // no ball yet
  await bowl(1);
  expect(await get("/api/status")).toEqual({ status: 200, body: { match: "live", db: "ok", ai: "off", lastSeq: 1 } });
});

it("returns every ball after `since`, and forgives odd values", async () => {
  await bowl(10);
  const { body } = await get("/api/matches/demo/balls?since=6");
  expect(body.balls.map((b: BallMessage) => b.seq)).toEqual([7, 8, 9, 10]);
  expect(body.balls[0].type).toBe("ball");
  for (const odd of ["", "?since=", "?since=abc", "?since=-1", "?since=undefined"]) {
    expect((await get(`/api/matches/demo/balls${odd}`)).body.balls).toHaveLength(10);
  }
  expect((await get("/api/matches/demo/balls?since=999")).body.balls).toEqual([]);
  expect((await get("/api/matches/nope/balls")).status).toBe(404);
});

it("lets a fan connect whatever they send as `since`", async () => {
  await bowl(5);
  const fromStart = await fan(-1); // a negative number means "from the start"
  // Values we cannot read, and a number from the future, mean "live balls only".
  const liveOnly = await Promise.all(["undefined", "null", "abc", "", 999].map((odd) => fan(odd)));
  await bowl(1);
  await until(() => fromStart.balls.length === 6 && liveOnly.every((f) => f.balls.length === 1));
  expect(fromStart.seqs()).toEqual(range(1, 6));
  for (const f of liveOnly) expect(f.seqs()).toEqual([6]);
});

it("survives an oddly formed WebSocket request", async () => {
  const port = (app.server.address() as AddressInfo).port;
  const reply = await new Promise<string>((done) => {
    const socket = connect(port, "localhost", () =>
      socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
    socket.on("data", (data) => done(String(data)));
  });
  expect(reply).toContain("400 Bad Request");
  expect((await get("/api/health")).status).toBe(200); // the server is still running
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

it("gives every ball a commentary line, and the balls' runs add up to the score", async () => {
  await bowl(300); // more than one innings
  const balls: BallMessage[] = (await get("/api/matches/demo/balls")).body.balls;
  const totals = new Map<string, number>(); // one running total per innings
  for (const b of balls) {
    expect(b.commentary.length).toBeGreaterThan(5);
    expect(b.commentaryBy).toBe("template");
    const total = (totals.get(`${b.game}/${b.innings}`) ?? 0) + b.runs;
    totals.set(`${b.game}/${b.innings}`, total);
    expect(b.score.runs).toBe(total);
    const legal = b.extraType !== "wide" && b.extraType !== "noball";
    if (legal) expect(b.score.overs).toBe(b.ball === 6 ? `${b.over}.0` : `${b.over - 1}.${b.ball}`);
  }
  // The WebSocket sends exactly the same balls as the REST endpoint.
  const viewer = await fan(0);
  await until(() => viewer.balls.length === 300);
  expect(viewer.balls.map(({ arrived, ...ball }) => ball)).toEqual(balls);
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

it("catches up 50 fans who all join from the start at the same moment", async () => {
  await bowl(100);
  const [fans] = await Promise.all([Promise.all(Array.from({ length: 50 }, () => fan(0))), bowl(5)]);
  await until(() => fans.every((f) => f.balls.length === 105));
  for (const f of fans) expect(f.seqs()).toEqual(range(1, 105));
});

it("keeps numbers unique when many balls are requested at once", async () => {
  await Promise.all(Array.from({ length: 30 }, () => app.demo.bowl()));
  const { body } = await get("/api/matches/demo/balls?since=0");
  expect(body.balls.map((b: BallMessage) => b.seq)).toEqual(range(1, 30));
});

it("continues the same match after a restart", async () => {
  await bowl(40);
  const before = structuredClone({ game: app.demo.game, balls: app.demo.recent.map((saved) => saved.ball) });
  await app.demo.load();
  expect(app.demo.game).toEqual(before.game);
  expect(app.demo.recent.map((saved) => saved.ball)).toEqual(before.balls);
  expect(app.demo.lastSeq).toBe(40);
});

it("keeps only the last two games, in memory and in the database", async () => {
  while (app.demo.game.number < 3) await app.demo.bowl();
  const games = (balls: { game: number }[]) => [...new Set(balls.map((b) => b.game))];
  expect(games(app.demo.recent.map((saved) => saved.ball))).toEqual([2, 3]);
  expect(games((await db.query("SELECT game FROM balls ORDER BY seq")).rows)).toEqual([2, 3]);
  const seqs = app.demo.recent.map((saved) => saved.ball.seq);
  expect(seqs).toEqual(range(seqs[0], app.demo.lastSeq)); // the numbers kept counting up across games
}, 30_000);

it("saves a ball early, but shows it only at the moment the match clock names", async () => {
  const watcher = await fan();
  let saved = false;
  const realSave = store().addBall.bind(store());
  store().addBall = async (ball) => {
    await realSave(ball);
    saved = true;
  };
  const showAt = Date.now() + 1000;
  const shown = app.demo.bowl(showAt);
  await until(() => saved);
  expect(watcher.balls.length).toBe(0); // it is in the database, but no fan has it yet
  expect((await get("/api/matches/demo/balls?since=0")).body.balls).toEqual([]); // and the API agrees with the fans
  const ball = await shown;
  expect(Date.now()).toBeGreaterThanOrEqual(showAt - 5); // a timer may fire a millisecond or two early
  expect(Date.parse(ball.at)).toBe(showAt);
  await until(() => watcher.balls.length === 1);
});

it("lets the match clock bowl every ball a gap early, so no fan gets one before its moment", async () => {
  const watcher = await fan();
  app.demo.start(300);
  await until(() => watcher.balls.length >= 3);
  app.demo.stop();
  await app.demo.bowl(); // balls go one at a time, so this also waits for one that was still on its way
  for (const ball of watcher.balls) expect(ball.arrived).toBeGreaterThanOrEqual(Date.parse(ball.at) - 5);
  const moments = watcher.balls.map((ball) => Date.parse(ball.at));
  expect(moments[1] - moments[0]).toBeGreaterThanOrEqual(300); // one gap apart (more only if this computer could not keep up)
});

it("carries on after a save that reported failure but was in fact stored", async () => {
  const watcher = await fan();
  const realSave = store().addBall.bind(store());
  store().addBall = async (ball) => {
    store().addBall = realSave;
    await realSave(ball);
    throw new Error("timed out");
  };
  await expect(app.demo.bowl()).rejects.toThrow("timed out");
  await bowl(2);
  await until(() => watcher.balls.length === 3);
  expect(watcher.seqs()).toEqual([1, 2, 3]); // the "failed" ball was not lost, and no number was used twice
  expect(app.demo.saving).toBe(true);
});

it("recovers when another copy of the server has already saved that ball number", async () => {
  const copy = new LiveMatch("demo", "second copy", store(), new Hub());
  await copy.load();
  await app.demo.bowl(); // the first copy saves ball 1
  await expect(copy.bowl()).rejects.toThrow(); // the second also tries number 1, and the database refuses
  expect((await copy.bowl()).seq).toBe(2); // it read the match again, so it carries on from 2
  await expect(app.demo.bowl()).rejects.toThrow(); // now the first copy is the one behind
  expect((await app.demo.bowl()).seq).toBe(3);
  expect(app.demo.recent.map((saved) => saved.ball.seq)).toEqual([1, 2, 3]);
});
