// Cricket scoring rules. Pure functions: no database, no network, no clock.
// The scorecard is never stored. It is always worked out by replaying the balls,
// so the score cannot disagree with the ball-by-ball record.

export type ExtraType = "wide" | "noball" | "bye" | "legbye";
export type WicketKind = "bowled" | "caught" | "lbw" | "run out";

/** What happened on one delivery. */
export interface Delivery {
  game: number; // the demo match loops; each loop is a new game
  innings: 1 | 2;
  over: number; // 1 = the first over
  batter: string; // the batter who faced this ball
  bowler: string;
  batterRuns: number; // runs credited to the batter
  extras: number;
  extraType: ExtraType | null;
  wicket: WicketKind | null; // the batter who faced the ball is the one out
}

export interface Team {
  name: string;
  players: string[]; // in batting order; the last five bowl
}

export interface Batter {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: string | null;
}

export interface Bowler {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
}

export interface Innings {
  number: 1 | 2;
  batting: string;
  bowling: string;
  runs: number;
  wickets: number;
  extras: number;
  legalBalls: number;
  overRuns: number[]; // overRuns[0] = runs in over 1
  batters: Batter[];
  bowlers: Bowler[];
  striker: string; // the batter who will face the next ball
  nonStriker: string;
  done: boolean;
}

export interface Game {
  number: number;
  innings: Innings[];
  target: number | null;
  result: string | null; // set once the game is over
}

export const OVERS = 20;

/** Wides and no-balls do not count towards the six balls of an over. */
export const isLegal = (d: Pick<Delivery, "extraType">) =>
  d.extraType !== "wide" && d.extraType !== "noball";

/** 75 legal balls -> "12.3" (12 complete overs and 3 balls). */
export const oversText = (legalBalls: number) =>
  `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

/** Runs per six legal balls, to two decimals. */
export const runRate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs * 600) / legalBalls) / 100;

function newInnings(number: 1 | 2, batting: Team, bowling: Team): Innings {
  const batter = (name: string): Batter => ({
    name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null,
  });
  return {
    number,
    batting: batting.name,
    bowling: bowling.name,
    runs: 0,
    wickets: 0,
    extras: 0,
    legalBalls: 0,
    overRuns: [],
    batters: [batter(batting.players[0]), batter(batting.players[1])],
    bowlers: [],
    striker: batting.players[0],
    nonStriker: batting.players[1],
    done: false,
  };
}

/** Teams take turns to bat first, so odd and even games differ. */
export const battingOrder = (game: number, teams: [Team, Team]): [Team, Team] =>
  game % 2 === 1 ? teams : [teams[1], teams[0]];

export function newGame(number: number, teams: [Team, Team]): Game {
  const [first, second] = battingOrder(number, teams);
  return { number, innings: [newInnings(1, first, second)], target: null, result: null };
}

/** Add one ball to the game. This is the only place the score changes. */
export function applyBall(game: Game, d: Delivery, teams: [Team, Team]): void {
  const inn = game.innings[d.innings - 1];
  const legal = isLegal(d);
  const total = d.batterRuns + d.extras;
  const [first, second] = battingOrder(game.number, teams);
  const battingTeam = d.innings === 1 ? first : second;

  // Team total
  inn.runs += total;
  inn.extras += d.extras;
  inn.overRuns[d.over - 1] = (inn.overRuns[d.over - 1] ?? 0) + total;
  if (legal) inn.legalBalls += 1;

  // Batter: a wide is not a ball faced
  const batter = inn.batters.find((b) => b.name === d.batter)!;
  batter.runs += d.batterRuns;
  if (d.extraType !== "wide") batter.balls += 1;
  if (d.batterRuns === 4) batter.fours += 1;
  if (d.batterRuns === 6) batter.sixes += 1;

  // Bowler: byes and leg byes are not the bowler's fault
  let bowler = inn.bowlers.find((b) => b.name === d.bowler);
  if (!bowler) {
    bowler = { name: d.bowler, legalBalls: 0, runs: 0, wickets: 0 };
    inn.bowlers.push(bowler);
  }
  if (legal) bowler.legalBalls += 1;
  const isBye = d.extraType === "bye" || d.extraType === "legbye";
  bowler.runs += d.batterRuns + (isBye ? 0 : d.extras);

  const swapEnds = () => {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  };

  // Wicket: the next player in the batting order comes in
  if (d.wicket) {
    inn.wickets += 1;
    if (d.wicket !== "run out") bowler.wickets += 1;
    batter.out = d.wicket === "run out" ? "run out" : `${d.wicket} b ${d.bowler}`;
    const next = battingTeam.players[inn.batters.length];
    if (next) {
      inn.batters.push({ name: next, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });
      inn.striker = next;
    }
  }

  // Batters change ends when they run an odd number, and after every over
  const runsRun = d.batterRuns + (isBye ? d.extras : 0);
  if (runsRun % 2 === 1) swapEnds();
  if (legal && inn.legalBalls % 6 === 0) swapEnds();

  // End of innings and end of game
  const chased = game.target !== null && inn.runs >= game.target;
  if (inn.wickets === 10 || inn.legalBalls === OVERS * 6 || chased) {
    inn.done = true;
    if (d.innings === 1) {
      game.target = inn.runs + 1;
      game.innings.push(newInnings(2, second, first));
    } else {
      const firstRuns = game.innings[0].runs;
      if (chased) game.result = `${inn.batting} won by ${10 - inn.wickets} wickets`;
      else if (inn.runs === firstRuns) game.result = "Match tied";
      else game.result = `${inn.bowling} won by ${firstRuns - inn.runs} runs`;
    }
  }
}

/** Rebuild a whole game from its stored balls. */
export function replay(number: number, balls: Delivery[], teams: [Team, Team]): Game {
  const game = newGame(number, teams);
  for (const ball of balls) applyBall(game, ball, teams);
  return game;
}

/** The innings being played now. */
export const currentInnings = (game: Game) => game.innings[game.innings.length - 1];
