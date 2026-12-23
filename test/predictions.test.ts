import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bucketOf, overIsFinished, pointsFor, Predictions } from "../server/predictions.ts";
import { newGame } from "../server/scoring.ts";
import { TEAMS } from "../server/simulator.ts";
import { startServer, stopServers, until } from "./helpers.ts";

let s: Awaited<ReturnType<typeof startServer>>;
beforeEach(async () => {
  s = await startServer();
});
afterEach(stopServers);

const url = "/matches/demo/predictions";
const innings1 = () => s.app.demo.game.innings[0];
/** The over being bowled now, or about to start. */
const currentOver = () => Math.floor(innings1().legalBalls / 6) + 1;

it("puts runs in the right bucket and gives 10, 3 or 0 points", () => {
  expect([0, 5, 6, 10, 11, 36].map(bucketOf)).toEqual([0, 0, 1, 1, 2, 2]);
  expect(pointsFor(1, 1)).toBe(10); // the right bucket
  expect(pointsFor(0, 1)).toBe(3); // the bucket next to it
  expect(pointsFor(2, 1)).toBe(3);
  expect(pointsFor(0, 2)).toBe(0); // two buckets away
});

it("knows when an over can no longer change", () => {
  const game = newGame(1, TEAMS);
  expect(overIsFinished(game, { game: 1, innings: 1, over: 1 })).toBe(false);
  game.innings[0].legalBalls = 6;
  expect(overIsFinished(game, { game: 1, innings: 1, over: 1 })).toBe(true);
  expect(overIsFinished(game, { game: 1, innings: 1, over: 2 })).toBe(false);
  expect(overIsFinished(game, { game: 1, innings: 2, over: 1 })).toBe(false); // that innings has not started
  game.innings[0].done = true; // all out: every over of this innings is now finished
  expect(overIsFinished(game, { game: 1, innings: 1, over: 20 })).toBe(true);
  expect(overIsFinished(game, { game: 2, innings: 1, over: 1 })).toBe(false); // a later game
});

it("needs a login and checks the input", async () => {
  const fan = await s.newFan();
  expect((await s.post(url, { innings: 1, over: 2, bucket: "0-5" })).status).toBe(401);
  for (const bad of [{}, { innings: 3, over: 2, bucket: "0-5" }, { innings: 1, over: 21, bucket: "0-5" },
    { innings: 1, over: 1.5, bucket: "0-5" }, { innings: 1, over: 2, bucket: "12-20" }]) {
    expect((await s.post(url, bad, fan.token)).status).toBe(400);
  }
  expect((await s.post("/matches/nope/predictions", { innings: 1, over: 2, bucket: "0-5" }, fan.token)).status).toBe(404);
});

it("accepts one prediction per fan per over, and locks the over when it starts", async () => {
  const fan = await s.newFan();
  await s.app.demo.bowl(); // over 1 has started

  const next = { innings: 1, over: 2, bucket: "6-10" };
  const saved = await s.post(url, next, fan.token);
  expect(saved.status).toBe(201);
  expect(saved.body.prediction).toMatchObject({ ...next, game: 1, points: null });

  const again = await s.post(url, { ...next, bucket: "11+" }, fan.token);
  expect(again).toMatchObject({ status: 409, body: { code: "duplicate" } });

  const tooLate = await s.post(url, { innings: 1, over: 1, bucket: "0-5" }, fan.token);
  expect(tooLate).toMatchObject({ status: 409, body: { code: "locked" } });

  const other = await s.newFan();
  expect((await s.post(url, next, other.token)).status).toBe(201); // another fan can still predict over 2
  await s.bowlUntil(() => currentOver() === 2 && s.app.demo.recent.at(-1)!.ball.over === 2);
  const third = await s.newFan();
  expect((await s.post(url, next, third.token)).body.code).toBe("locked"); // over 2 has started now
});

it("scores an over when it ends and shows it on the leaderboard", async () => {
  const fans = [await s.newFan("Low"), await s.newFan("Middle"), await s.newFan("High")];
  const buckets = ["0-5", "6-10", "11+"];
  for (const [i, fan] of fans.entries()) await s.post(url, { innings: 1, over: 1, bucket: buckets[i] }, fan.token);

  const before = await s.get("/matches/demo/leaderboard");
  expect(before.body.leaderboard.map((row: any) => row.points)).toEqual([0, 0, 0]); // visible before any points

  const page = await s.listen("&extras=1");
  const plain = await s.listen();
  await s.bowlUntil(() => innings1().legalBalls >= 6 || innings1().done);

  const right = bucketOf(innings1().overRuns[0]);
  const expected = fans.map((fan, i) => ({ userId: fan.id, name: fan.name, points: pointsFor(i, right) }));
  const { leaderboard } = (await s.get("/matches/demo/leaderboard")).body;
  expect(leaderboard.map(({ rank, ...row }: any) => row).sort((a: any, b: any) => a.userId - b.userId)).toEqual(expected);
  expect(leaderboard[0]).toMatchObject({ rank: 1, points: 10 });
  expect(leaderboard.map((row: any) => row.points)).toEqual([...leaderboard.map((row: any) => row.points)].sort((a, b) => b - a));

  const mine = await s.get(url, fans[0].token);
  expect(mine.body.predictions).toEqual([{ game: 1, innings: 1, over: 1, bucket: "0-5", points: pointsFor(0, right) }]);

  // Our page is told the new leaderboard at once. A plain connection gets balls only.
  await until(() => page.ofType("leaderboard").length === 1);
  expect(page.ofType("leaderboard")[0].leaderboard).toEqual(leaderboard);
  expect(plain.messages.every((m) => m.type === "ball")).toBe(true);
});

it("gives no points for an over that was never bowled, and scoring twice changes nothing", async () => {
  const fan = await s.newFan();
  await s.post(url, { innings: 1, over: 20, bucket: "0-5" }, fan.token);
  const predictions = new Predictions(s.db);

  const game = structuredClone(s.app.demo.game);
  game.innings[0].done = true; // pretend the side was bowled out early
  expect(await predictions.scoreFinished("demo", game, [])).toBe(true);
  expect(await predictions.scoreFinished("demo", game, [])).toBe(false);
  expect((await s.get(url, fan.token)).body.predictions[0].points).toBe(0); // "0-5" would be right for 0 runs, but no ball was bowled
});

it("keeps an over open until fans get its first ball, although that ball is saved earlier", async () => {
  const [early, late] = [await s.newFan(), await s.newFan()];
  await s.bowlUntil(() => innings1().legalBalls === 6); // over 1 is finished, over 2 has not started
  const store = (s.app.demo as any).store;
  const realSave = store.addBall.bind(store);
  let saved = false;
  store.addBall = async (ball: unknown) => {
    await realSave(ball);
    saved = true;
  };
  const shown = s.app.demo.bowl(Date.now() + 1000); // the first ball of over 2: saved now, shown in a second
  await until(() => saved);
  expect((await s.post(url, { innings: 1, over: 2, bucket: "6-10" }, early.token)).status).toBe(201); // no fan has seen it yet
  await shown;
  expect((await s.post(url, { innings: 1, over: 2, bucket: "6-10" }, late.token)).status).toBe(409); // now the over has started
});

it("stays correct when a prediction races the first ball of its over", async () => {
  const fan = await s.newFan();
  await s.bowlUntil(() => innings1().legalBalls === 6); // over 1 is finished, over 2 has not started
  const [answer] = await Promise.all([s.post(url, { innings: 1, over: 2, bucket: "6-10" }, fan.token), s.app.demo.bowl()]);
  expect([201, 409]).toContain(answer.status);
  await s.bowlUntil(() => innings1().legalBalls >= 12 || innings1().done);
  const mine = (await s.get(url, fan.token)).body.predictions;
  // Either it got in and was scored, or it was refused and nothing was saved. Never half of each.
  if (answer.status === 201) expect(mine[0].points).toEqual(expect.any(Number));
  else expect(mine).toEqual([]);
});

it("closes every over of an innings that ended early", async () => {
  const fan = await s.newFan();
  vi.spyOn(Math, "random").mockReturnValue(0.97); // every ball is a wicket, so the side is all out in the second over
  await s.bowlUntil(() => innings1().done);
  vi.restoreAllMocks();
  expect(innings1().legalBalls).toBe(10);
  // Over 5 of the first innings will never be bowled, so it cannot be guessed. The second innings can.
  expect((await s.post(url, { innings: 1, over: 5, bucket: "0-5" }, fan.token)).body.code).toBe("locked");
  expect((await s.post(url, { innings: 2, over: 1, bucket: "0-5" }, fan.token)).status).toBe(201);
});

it("lists the newest fan first among fans with equal points, so a new fan is never cut off the end", async () => {
  const older = await s.newFan("Older");
  const newer = await s.newFan("Newer");
  for (const fan of [older, newer]) await s.post(url, { innings: 1, over: 3, bucket: "0-5" }, fan.token);
  const { leaderboard } = (await s.get("/matches/demo/leaderboard")).body;
  expect(leaderboard.map((row: any) => [row.rank, row.name])).toEqual([[1, "Newer"], [1, "Older"]]);
});
