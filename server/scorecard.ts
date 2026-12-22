// The full scorecard of the game being played, in the shape the page shows.
// Nothing here is stored: it is all worked out from the game, which is rebuilt from the saved balls.
import { oversText, runRate, type Game } from "./scoring.ts";

export function scorecard(game: Game) {
  return {
    game: game.number,
    target: game.target,
    result: game.result,
    innings: game.innings.map((inn) => ({
      number: inn.number,
      batting: inn.batting,
      bowling: inn.bowling,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: oversText(inn.legalBalls),
      runRate: runRate(inn.runs, inn.legalBalls),
      extras: inn.extras,
      done: inn.done,
      batters: inn.batters.map((b) => ({
        ...b,
        // Runs per 100 balls, to one decimal.
        strikeRate: b.balls === 0 ? 0 : Math.round((b.runs * 1000) / b.balls) / 10,
        atCrease: !b.out && !inn.done && (b.name === inn.striker || b.name === inn.nonStriker),
      })),
      bowlers: inn.bowlers.map((b) => ({
        name: b.name,
        overs: oversText(b.legalBalls),
        runs: b.runs,
        wickets: b.wickets,
        economy: runRate(b.runs, b.legalBalls), // runs given away per over
      })),
    })),
  };
}

export type Scorecard = ReturnType<typeof scorecard>;
