// The ball simulator: invents one believable delivery at a time.
import { currentInnings, type Delivery, type Game, type Team, type WicketKind } from "./scoring.ts";

// Made-up teams and players, so we never publish fake statistics about real people.
export const TEAMS: [Team, Team] = [
  {
    name: "Mumbai Monsoons",
    players: ["Arjun Rao", "Kabir Sethi", "Dev Malhotra", "Rohan Pillai", "Ishaan Bose", "Nikhil Verma",
      "Yash Thakkar", "Sameer Khan", "Vikram Naidu", "Tarun Gill", "Omkar Joshi"],
  },
  {
    name: "Delhi Thunder",
    players: ["Aarav Mehta", "Karan Oberoi", "Rishi Anand", "Zaid Qureshi", "Manav Sood", "Pranav Iyer",
      "Harsh Vohra", "Imran Sheikh", "Lakshya Dutt", "Gopal Reddy", "Sahil Bedi"],
  },
];

type Outcome = Pick<Delivery, "batterRuns" | "extras" | "extraType" | "wicket">;
const bat = (batterRuns: number): Outcome => ({ batterRuns, extras: 0, extraType: null, wicket: null });

// [chance out of 100, outcome]. The chances add up to 100.
const CHANCES: [number, Outcome | "wicket"][] = [
  [32, bat(0)],
  [34, bat(1)],
  [8, bat(2)],
  [1, bat(3)],
  [11, bat(4)],
  [5, bat(6)],
  [3, { batterRuns: 0, extras: 1, extraType: "wide", wicket: null }],
  [0.5, { batterRuns: 0, extras: 1, extraType: "noball", wicket: null }],
  [0.5, { batterRuns: 0, extras: 1, extraType: "bye", wicket: null }],
  [1, { batterRuns: 0, extras: 1, extraType: "legbye", wicket: null }],
  [4, "wicket"],
];
const WICKETS: WicketKind[] = ["caught", "caught", "caught", "bowled", "bowled", "lbw", "run out"];

/** Decide the next ball. `random` can be swapped in tests to get a repeatable match. */
export function nextDelivery(game: Game, random: () => number = Math.random): Delivery {
  const inn = currentInnings(game);
  const over = Math.floor(inn.legalBalls / 6) + 1;

  // Five bowlers in rotation: nobody bowls two overs in a row or more than four.
  const bowlers = TEAMS.find((t) => t.name === inn.bowling)!.players.slice(6);
  const bowler = bowlers[(over - 1) % bowlers.length];

  let roll = random() * 100;
  let outcome: Outcome | "wicket" = bat(0);
  for (const [chance, result] of CHANCES) {
    if (roll < chance) {
      outcome = result;
      break;
    }
    roll -= chance;
  }
  if (outcome === "wicket") {
    outcome = { ...bat(0), wicket: WICKETS[Math.floor(random() * WICKETS.length)] };
  }

  return { game: game.number, innings: inn.number, over, batter: inn.striker, bowler, ...outcome };
}
