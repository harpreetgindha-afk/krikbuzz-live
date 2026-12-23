import { afterEach, expect, it } from "vitest";
import { aiLine, inWords, lineIsSafe, readyLine } from "../server/commentary.ts";
import type { Delivery } from "../server/scoring.ts";
import { TEAMS } from "../server/simulator.ts";
import { facts, readPick } from "../server/summary.ts";
import { fakeAi, startServer, stopServers, until } from "./helpers.ts";

afterEach(stopServers);
const players = TEAMS.flatMap((team) => team.players);
const ball = (over: Partial<Delivery> = {}): Delivery => ({
  game: 1, innings: 1, over: 1, batter: "Arjun Rao", bowler: "Sahil Bedi", batterRuns: 0, extras: 0, extraType: null, wicket: null, ...over,
});
const four = ball({ batterRuns: 4 });

it("has a ready-made line for every kind of ball, and tells the AI only words", () => {
  const kinds = [ball(), ...[1, 2, 3, 4, 6].map((batterRuns) => ball({ batterRuns })),
    ...(["wide", "noball", "bye", "legbye"] as const).map((extraType) => ball({ extras: 1, extraType })),
    ...(["bowled", "caught", "lbw", "run out"] as const).map((wicket) => ball({ wicket }))];
  for (const kind of kinds) {
    expect(readyLine(kind, 7).length).toBeGreaterThan(10);
    expect(inWords(kind)).toMatch(/^[a-z ,-]+$/); // no digits ever reach the AI
  }
});

it("keeps an AI line only if it adds no fact", () => {
  const safe = (line: string, d = four) => lineIsSafe(line, d, players);
  expect(safe("Arjun Rao leans into it and threads the gap for four!")).toBe(true);
  expect(safe("Rao times it beautifully, the bowler can only watch.")).toBe(true);

  // The first word always has a capital letter, so it must be a name we gave: nothing else can be told from a name.
  expect(safe("Glorious timing from Rao, the bowler can only watch.")).toBe(false);
  expect(safe("Kohli would love that shot from Arjun Rao.")).toBe(false); // a real cricketer, hidden in first place

  expect(safe("That takes Arjun Rao to 54 off 30 balls.")).toBe(false); // a digit
  expect(safe("Arjun Rao brings up his fifty with a lovely drive.")).toBe(false); // a statistic word
  expect(safe("Arjun Rao smashes it over the rope for six!")).toBe(false); // it was a four, not a six
  expect(safe("Sahil Bedi strikes, Arjun Rao is out!")).toBe(false); // there was no wicket
  expect(safe("Kabir Sethi watches as Arjun Rao finds the gap.")).toBe(false); // a player it was not given
  expect(safe("Nice.")).toBe(false); // too short
  expect(safe(`Arjun Rao ${"drives ".repeat(30)}`)).toBe(false); // too long
  expect(safe("Line one for Arjun Rao.\nLine two.")).toBe(false);

  expect(safe("Sahil Bedi hits the stumps, Arjun Rao is bowled and out!", ball({ wicket: "bowled" }))).toBe(true);
  expect(safe("Arjun Rao is caught in the deep and out!", ball({ wicket: "bowled" }))).toBe(false); // the wrong kind of wicket

  // Lines that got past an earlier version of this check. Each one invents something.
  // Every line starts with a name we gave, so it is the invented part that must stop it.
  const dot = ball(), single = ball({ batterRuns: 1 }), two = ball({ batterRuns: 2 }), caught = ball({ wicket: "caught" }), six = ball({ batterRuns: 6 });
  const invented: [string, Delivery][] = [
    ["Sahil Bedi castles Arjun Rao, clean bowled!", dot],
    ["Arjun Rao is taken at slip off Sahil Bedi, what a catch!", dot],
    ["Arjun Rao nudges it away and they take one.", dot],
    ["Arjun Rao hits back-to-back boundaries off Sahil Bedi!", four],
    ["Arjun Rao launches a ninety-metre six!", six],
    ["Arjun Rao has his sixth maximum today.", six],
    ["Arjun Rao is caught by Sharma at long-on!", caught], // a fielder who does not exist
    ["Sahil Bedi has his fourth wicket, Arjun Rao caught.", caught],
    ["Arjun Rao is bowled, he is out!", caught], // the wrong kind of wicket
    ["Sahil Bedi wins the match for Delhi, Arjun Rao is caught!", caught],
    ["Arjun Rao defends with Mumbai stuck on sixty-one.", dot],
    // From the real model on the live link (22 Dec):
    ["Arjun Rao launches the ball into the stands for a four.", four], // the stands mean a six
    ["Sahil Bedi strikes! Arjun Rao sends it for six!", six], // "the bowler strikes" means a wicket
    ["Arjun Rao and Sahil Bedi complete a two-run partnership.", two], // a batter and a bowler are not partners
    ["Arjun Rao calmly defends the delivery.", single], // he scored a run, so he did not defend
  ];
  expect(invented.filter(([line, d]) => safe(line, d)).map(([line]) => line)).toEqual([]);
});

it("throws away a bad AI line and returns a good one", async () => {
  expect(await aiLine(fakeAi(() => '"Arjun Rao pierces the field, a lovely four!"'), four, players, 1)).toBe("Arjun Rao pierces the field, a lovely four!");
  expect(await aiLine(fakeAi(() => "His 12th four of the day!"), four, players, 1)).toBeNull();
  expect(await aiLine(fakeAi(() => null), four, players, 1)).toBeNull();
  // Each ball gets a different angle, so the same kind of ball is not described the same way twice.
  const asked: string[] = [];
  for (const seq of [1, 2]) await aiLine(fakeAi(({ user }) => (asked.push(user), null)), four, players, seq);
  expect(asked[0]).not.toBe(asked[1]);
});

it("never lets a slow AI delay a ball, then swaps the better line in", async () => {
  let asked = 0;
  const s = await startServer(fakeAi(async ({ feature, user }) => {
    if (feature !== "commentary") return null;
    asked++;
    await new Promise((wait) => setTimeout(wait, 1500)); // a slow AI
    return `${user.match(/Batter: (.+)/)![1]} soaks up the noise from the crowd.`; // a line must start with a name it was given
  }));
  const page = await s.listen("&extras=1");
  const plain = await s.listen();

  const began = Date.now();
  for (let i = 0; i < 3; i++) await s.app.demo.bowl();
  expect(Date.now() - began).toBeLessThan(1000); // three balls, none waited for the AI
  await until(() => page.ofType("ball").length === 3);
  expect(page.ofType("ball").map((b) => b.commentaryBy)).toEqual(["template", "template", "template"]);
  expect(asked).toBe(1); // one AI call at a time: balls 2 and 3 keep their ready-made lines

  await until(() => page.ofType("commentary").length === 1);
  expect(page.ofType("commentary")[0]).toEqual({ type: "commentary", matchId: "demo", seq: 1, commentary: `${page.ofType("ball")[0].batter} soaks up the noise from the crowd.`, commentaryBy: "ai" });
  expect(plain.messages.every((m) => m.type === "ball")).toBe(true); // plain connections get balls only

  const stored = (await s.get("/matches/demo/balls?since=0")).body.balls;
  expect(stored.map((b: any) => b.commentaryBy)).toEqual(["ai", "template", "template"]);
  // A fan who joins later and catches up gets the AI line too.
  const late = await s.listen("&since=0");
  await until(() => late.messages.length === 3);
  expect(late.messages[0].commentaryBy).toBe("ai");
});

it("does not ask the AI when nobody is watching", async () => {
  let asked = 0;
  const s = await startServer(fakeAi(() => (asked++, null)));
  for (let i = 0; i < 5; i++) await s.app.demo.bowl();
  expect(asked).toBe(0);
});

it("writes an innings summary from facts, and reads only a correct AI pick", async () => {
  const s = await startServer(fakeAi(({ feature }) => (feature === "summary" ? '{"pick":[2,4,1],"headline":"A chase is on after a lively start"}' : null)));
  await s.listen();
  await s.bowlUntil(() => s.app.demo.game.innings[0].done);
  const all = facts(s.app.demo.game.innings[0]);
  expect(all).toHaveLength(6);

  let summaries: any[] = [];
  for (let tries = 0; tries < 100 && summaries.length === 0; tries++) {
    await new Promise((wait) => setTimeout(wait, 20)); // the summary is written in the background
    summaries = (await s.get("/matches/demo/scorecard")).body.summaries;
  }
  expect(summaries[0]).toMatchObject({ innings: 1, headline: "A chase is on after a lively start", highlights: [all[1], all[3], all[0]], writtenBy: "ai" });

  expect(readPick('{"pick":[1,2,3],"headline":"What an innings"}', 6)).toEqual({ pick: [1, 2, 3], headline: "What an innings" });
  expect(readPick('{"pick":[1,2,3],"headline":"They made 180"}', 6)).toBeNull(); // a number in the headline
  expect(readPick('{"pick":[1,2,3],"headline":"Two hundred up as the bowlers tire"}', 6)).toBeNull(); // a number in words
  expect(readPick('{"pick":[1,2,3],"headline":"A century for Arjun Rao as Mumbai cruise"}', 6)).toBeNull(); // a statistic, and names
  expect(readPick('{"pick":[1,2,3],"headline":"Rao lights up the evening"}', 6, ["Arjun Rao", "Mumbai Monsoons"])).toBeNull(); // a name in first place
  expect(readPick('{"pick":[1,2,3],"headline":"Fireworks light up the evening"}', 6, ["Arjun Rao", "Mumbai Monsoons"])).not.toBeNull();
  expect(readPick('{"pick":[1,1,2],"headline":"What an innings"}', 6)).toBeNull(); // the same fact twice
  expect(readPick('{"pick":[1,2,9],"headline":"What an innings"}', 6)).toBeNull(); // no fact 9
  expect(readPick("nonsense", 6)).toBeNull();
});

it("writes the innings summary even when nobody is watching, without spending the AI on it", async () => {
  let asked = 0;
  const s = await startServer(fakeAi(() => (asked++, null)));
  await s.bowlUntil(() => s.app.demo.game.innings[0].done); // no fan is connected
  let summaries: any[] = [];
  for (let tries = 0; tries < 100 && summaries.length === 0; tries++) {
    await new Promise((wait) => setTimeout(wait, 20));
    summaries = (await s.get("/matches/demo/scorecard")).body.summaries;
  }
  expect(summaries[0]).toMatchObject({ innings: 1, writtenBy: "template" }); // a fan who arrives later still sees it
  expect(asked).toBe(0);
});
