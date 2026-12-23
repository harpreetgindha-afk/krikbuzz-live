// One line of commentary for every ball.
// A ready-made line is saved with the ball, so a ball always has a line, even with no AI.
// Afterwards the AI may write a better one. It is kept only if it passes the check below.
import type { LLM } from "./llm.ts";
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

/** What happened, in words only. This is ALL the AI is told about a ball: it never sees a score. */
export function inWords({ wicket, extraType, batterRuns }: Delivery): string {
  if (wicket === "lbw") return "the batter is out, leg before wicket";
  if (wicket) return `the batter is out, ${wicket}`;
  if (extraType === "wide") return "a wide, so an extra run";
  if (extraType === "noball") return "a no-ball, so an extra run";
  if (extraType) return extraType === "bye" ? "they run a bye" : "they run a leg bye";
  return ["no run", "a single", "they run two", "they run three", "hit for four", "", "hit for six"][batterRuns];
}

// A word on the left may appear only if the rule on the right is true for this ball.
// When in doubt a word is on this list: losing a good AI line costs nothing, the ready-made line stays.
const ONLY_IF: [RegExp, (d: Delivery) => boolean][] = [
  [/\b(six|sixes|maximum|stands)\b/, (d) => d.batterRuns === 6], // only a six lands in the stands
  [/\b(four|fours)\b/, (d) => d.batterRuns === 4],
  [/\bboundar(y|ies)\b/, (d) => d.batterRuns === 4 || d.batterRuns === 6],
  [/\b(two|couple)\b/, (d) => d.batterRuns === 2],
  [/\bthree\b/, (d) => d.batterRuns === 3],
  [/\b(one|singles?)\b/, (d) => d.batterRuns === 1],
  [/\b(dot|no run)\b/, (d) => d.batterRuns === 0 && d.extras === 0],
  [/\bdefen[cds]\w*\b/, (d) => d.batterRuns === 0], // a batter who scored did not defend
  [/\b(out|wickets?|dismiss\w*|departs|gone|strikes)\b/, (d) => d.wicket !== null], // "the bowler strikes" means a wicket
  [/\b(caught|catch|catches|taken)\b/, (d) => d.wicket === "caught"],
  [/\b(bowled|stumps?|castle[sd]?)\b/, (d) => d.wicket === "bowled"],
  [/\b(lbw|leg[- ]before)\b/, (d) => d.wicket === "lbw"],
  [/\brun[- ]?out\b/, (d) => d.wicket === "run out"],
  [/\bstumped\b/, () => false], // this simulator has no stumpings
  [/\bwides?\b/, (d) => d.extraType === "wide"],
  [/\bno[- ]?balls?\b/, (d) => d.extraType === "noball"],
  [/\bbyes?\b/, (d) => d.extraType === "bye" || d.extraType === "legbye"],
];

// Words that count, compare or look back. The AI was told about one ball and nothing else,
// so any of these can only be made up.
const NUMBERS = "five|seven|eight|nine|ten|eleven|twelve|\\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand";
const COUNTING = "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|once|twice|again|another|more|back-to-back|consecutive|successive";
const HISTORY = "century|ton|hat[- ]?trick|maiden|duck|record|average|strike rate|partnership|career|milestone|today|tonight|yesterday|season|series|tournament";
const MATCH_STATE = "match|game|innings|win|wins|won|winning|victory|lead|leads|target|chase|score|scores|total|final|finish|metres?|meters?";
/** Numbers and statistics. Also used for the innings summary's headline. */
export const STATISTIC = new RegExp(`\\d|\\b(${NUMBERS}|${COUNTING}|${HISTORY})\\b`);
const NEVER = new RegExp(`\\b(${MATCH_STATE})\\b`);

/** Words with a capital letter in the middle of a sentence. These are almost always names. */
export const namesIn = (line: string) => line.match(/(?<=[a-z,;:] )[A-Z][a-z]+/g) ?? [];

/**
 * The check for an AI line. The rule: the AI may describe the ball, but it may never add a fact.
 * So: one short line, no digits, no statistic words, no name other than the two players it was given,
 * and no event word (four, six, wicket, wide...) unless that is what happened.
 * `allNames` is every player and team name in the match.
 */
export function lineIsSafe(line: string, d: Delivery, allNames: string[]): boolean {
  const text = line.toLowerCase();
  if (line.length < 10 || line.length > 140 || line.includes("\n") || STATISTIC.test(text) || NEVER.test(text)) return false;
  for (const [word, allowed] of ONLY_IF) if (word.test(text) && !allowed(d)) return false;
  const given = `${d.batter} ${d.bowler}`.split(" ");
  // The first word of a sentence always has a capital letter, so we cannot tell "Tight" from "Kohli".
  // So the line must start with a name we gave. The instructions ask the AI for exactly that.
  if (!given.includes(line.match(/^[A-Za-z]+/)?.[0] ?? "")) return false;
  if (namesIn(line).some((word) => !given.includes(word))) return false; // a name we never gave it: an invented fielder, a real cricketer
  const others = allNames.filter((name) => name !== d.batter && name !== d.bowler);
  return !others.some((name) => name.toLowerCase().split(" ").some((part) => new RegExp(`\\b${part}\\b`).test(text)));
}

const SYSTEM = `You are a TV cricket commentator. Write ONE short, natural line (at most 16 words) about the ball described.
Start the line with the bowler's or the batter's name. Say only what happened and add no detail you were not given.
Match the size of the moment: calm for no run or a single, excited for a four, a six or a wicket.
Never write a digit, a number, a score, a statistic or a record. Name no player except the two given.
No quotes, no emojis, no line breaks.`;

// Each ball is looked at from a different side, so two dot balls in a row do not get the same sentence.
const ANGLES = ["Talk about the bowler.", "Talk about the batter.", "Talk about how the batter played it.", "Keep it very short."];

/** Asks the AI for a line. Returns null if the AI gave nothing, or gave a line that fails the check. */
export async function aiLine(llm: LLM, d: Delivery, allNames: string[], seq: number): Promise<string | null> {
  const reply = await llm({
    feature: "commentary",
    system: SYSTEM,
    user: `Bowler: ${d.bowler}\nBatter: ${d.batter}\nWhat happened: ${inWords(d)}\n${ANGLES[seq % ANGLES.length]}`,
    maxTokens: 60,
    timeoutMs: 1500,
  });
  const line = reply?.replace(/^["'\s]+|["'\s]+$/g, "") ?? "";
  return lineIsSafe(line, d, allNames) ? line : null;
}
