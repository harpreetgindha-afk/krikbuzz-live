import { describe, expect, it } from "vitest";
import { applyBall, currentInnings, newGame, oversText, replay, runRate, type Delivery } from "../server/scoring.ts";
import { nextDelivery, TEAMS } from "../server/simulator.ts";

/** Bowl a list of balls to a fresh game; each one only says what is special about it. */
function play(balls: Partial<Delivery>[]) {
  const game = newGame(1, TEAMS);
  for (const ball of balls) {
    const inn = currentInnings(game);
    applyBall(game, {
      game: 1, innings: inn.number, over: Math.floor(inn.legalBalls / 6) + 1, batter: inn.striker,
      bowler: "Sahil Bedi", batterRuns: 0, extras: 0, extraType: null, wicket: null, ...ball,
    }, TEAMS);
  }
  return game;
}
const [one, two, three] = TEAMS[0].players;

describe("scoring", () => {
  it("writes overs and run rate the cricket way", () => {
    expect(oversText(75)).toBe("12.3");
    expect(oversText(6)).toBe("1.0");
    expect(runRate(50, 36)).toBe(8.33);
    expect(runRate(1, 0)).toBe(0);
  });

  it("does not count wides and no-balls as balls of the over", () => {
    const inn = play([
      { extras: 1, extraType: "wide" }, { extras: 1, extraType: "noball", batterRuns: 4 }, { batterRuns: 2 },
    ]).innings[0];
    expect(inn.runs).toBe(8);
    expect(inn.legalBalls).toBe(1);
    expect(inn.batters[0]).toMatchObject({ runs: 6, balls: 2, fours: 1 }); // the wide is not faced
    expect(inn.bowlers[0]).toMatchObject({ runs: 8, legalBalls: 1 });
  });

  it("does not charge byes to the bowler or credit them to the batter", () => {
    const inn = play([{ extras: 1, extraType: "bye" }]).innings[0];
    expect(inn.runs).toBe(1);
    expect(inn.batters[0]).toMatchObject({ runs: 0, balls: 1 });
    expect(inn.bowlers[0].runs).toBe(0);
    expect(inn.striker).toBe(two); // they ran one, so they changed ends
  });

  it("changes ends on odd runs and at the end of the over", () => {
    expect(play([{ batterRuns: 1 }]).innings[0].striker).toBe(two);
    expect(play([{ batterRuns: 2 }]).innings[0].striker).toBe(one);
    expect(play(Array(6).fill({})).innings[0].striker).toBe(two);
    expect(play([...Array(5).fill({}), { batterRuns: 1 }]).innings[0].striker).toBe(one); // both cancel out
  });

  it("brings in the next batter, and gives run outs to nobody", () => {
    const inn = play([{ wicket: "bowled" }, { wicket: "run out" }]).innings[0];
    expect(inn.wickets).toBe(2);
    expect(inn.batters.map((b) => b.out)).toEqual(["bowled b Sahil Bedi", null, "run out", null]);
    expect(inn.batters[2].name).toBe(three);
    expect(inn.bowlers[0].wickets).toBe(1);
  });

  it("ends the innings at ten wickets and sets the target", () => {
    const game = play([{ batterRuns: 4 }, ...Array(10).fill({ wicket: "bowled" })]);
    expect(game.innings[0].done).toBe(true);
    expect(game.target).toBe(5);
    expect(currentInnings(game).number).toBe(2);
  });

  it("finishes the game for a chase, a defence and a tie", () => {
    const first = [{ batterRuns: 4 }, ...Array(10).fill({ wicket: "bowled" as const })];
    const allOut = Array(10).fill({ wicket: "bowled" as const });
    expect(play([...first, { batterRuns: 6 }]).result).toBe("Delhi Thunder won by 10 wickets");
    expect(play([...first, ...allOut]).result).toBe("Mumbai Monsoons won by 4 runs");
    expect(play([...first, { batterRuns: 4 }, ...allOut]).result).toBe("Match tied");
  });
});

describe("simulator", () => {
  it("always produces games whose numbers add up", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 1; n <= 200; n++) {
      const game = newGame(n, TEAMS);
      const balls: Delivery[] = [];
      while (!game.result) {
        const ball = nextDelivery(game, random);
        balls.push(ball);
        applyBall(game, ball, TEAMS);
        expect(balls.length).toBeLessThan(400);
      }
      for (const inn of game.innings) {
        const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
        expect(sum(inn.batters.map((b) => b.runs)) + inn.extras).toBe(inn.runs);
        expect(sum(inn.overRuns)).toBe(inn.runs);
        expect(sum(inn.bowlers.map((b) => b.legalBalls))).toBe(inn.legalBalls);
        expect(Math.max(...inn.bowlers.map((b) => b.legalBalls))).toBeLessThanOrEqual(24);
        expect(inn.legalBalls).toBeLessThanOrEqual(120);
      }
      expect(replay(n, balls, TEAMS)).toEqual(game); // stored balls rebuild the same score
    }
  });
});
