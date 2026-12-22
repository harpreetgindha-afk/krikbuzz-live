// One line of commentary for every ball. These ready-made lines are saved with the ball,
// so a ball always has a line, even when no AI is available.
import type { Delivery } from "./scoring.ts";

function lines({ batter, bowler, wicket, extraType, batterRuns }: Delivery): string[] {
  if (wicket === "bowled") return [`Bowled! ${bowler} hits the stumps and ${batter} is out.`, `OUT! ${batter} misses and ${bowler} knocks the stumps over.`];
  if (wicket === "caught") return [`OUT! ${batter} hits it in the air and is caught off ${bowler}.`, `Caught! ${bowler} gets ${batter}.`];
  if (wicket === "lbw") return [`OUT, leg before wicket! ${bowler} hits ${batter} on the pad in front of the stumps.`];
  if (wicket === "run out") return [`Run out! ${batter} does not make it back in time.`];

  if (extraType === "wide") return [`Wide from ${bowler}, too far from ${batter}. An extra run.`];
  if (extraType === "noball") return [`No-ball from ${bowler}. An extra run, and the ball is bowled again.`];
  if (extraType === "bye") return [`${batter} misses, so does the keeper, and they run a bye.`];
  if (extraType === "legbye") return [`Off ${batter}'s pad and they run a leg bye.`];

  if (batterRuns === 6) return [`SIX! ${batter} hits ${bowler} over the rope.`, `SIX! That is huge from ${batter}.`];
  if (batterRuns === 4) return [`FOUR! ${batter} finds the gap off ${bowler}.`, `FOUR! ${batter} sends it racing to the rope.`];
  if (batterRuns === 3) return [`Good running. ${batter} comes back for three.`];
  if (batterRuns === 2) return [`${batter} pushes it into the gap and they run two.`, `Two more for ${batter}.`];
  if (batterRuns === 1) return [`${batter} taps it away for a single.`, `A quick single for ${batter}.`, `${batter} takes one off ${bowler}.`];
  return [`No run. ${bowler} keeps ${batter} quiet.`, `${batter} defends. No run.`, `Good ball from ${bowler}. No run.`];
}

/** The ball's number picks the line, so the same sentence does not repeat every time. */
export function readyLine(delivery: Delivery, seq: number): string {
  const choices = lines(delivery);
  return choices[seq % choices.length];
}
