// When an innings ends: a headline and three highlights.
// Code writes every fact as a finished sentence. The AI only picks the three most interesting
// and writes a headline with no numbers in it. So it cannot mix up who scored what.
import { namesIn, STATISTIC } from "./commentary.ts";
import type { Db } from "./db.ts";
import type { LLM } from "./llm.ts";
import { oversText, type Innings } from "./scoring.ts";

export interface Summary {
  type: "summary";
  matchId: string;
  game: number;
  innings: number;
  headline: string;
  highlights: string[];
  writtenBy: "ai" | "template";
}

/** The facts of a finished innings, most important first. */
export function facts(inn: Innings): string[] {
  const top = inn.batters.reduce((a, b) => (b.runs > a.runs ? b : a));
  const best = inn.bowlers.reduce((a, b) => (b.wickets > a.wickets || (b.wickets === a.wickets && b.runs < a.runs) ? b : a));
  const bigOver = inn.overRuns.indexOf(Math.max(...inn.overRuns));
  const fours = inn.batters.reduce((sum, b) => sum + b.fours, 0);
  const sixes = inn.batters.reduce((sum, b) => sum + b.sixes, 0);
  return [
    `${inn.batting} made ${inn.runs}/${inn.wickets} in ${oversText(inn.legalBalls)} overs.`,
    `${top.name} top-scored with ${top.runs} off ${top.balls} balls.`,
    `${best.name} had the best bowling: ${best.wickets} for ${best.runs}.`,
    `The biggest over was over ${bigOver + 1}, which went for ${inn.overRuns[bigOver]}.`,
    `The innings had ${fours} fours and ${sixes} sixes.`,
    `${inn.bowling} gave away ${inn.extras} extras.`,
  ];
}

const SYSTEM = `You are given numbered facts about a cricket innings that has just ended.
Reply with JSON only: {"pick":[1,2,3],"headline":"..."}
"pick" is the numbers of the three most interesting facts. "headline" is one lively line of at most 12 words
with NO digits, numbers, scores or player names in it.`;

/**
 * Reads the AI's reply. Returns null unless it is exactly three different fact numbers and a number-free headline.
 * `names` is every team and player of the innings: none of them may be in the headline.
 */
export function readPick(reply: string | null, factCount: number, names: string[] = []): { pick: number[]; headline: string } | null {
  try {
    const { pick, headline } = JSON.parse(reply!.slice(reply!.indexOf("{"), reply!.lastIndexOf("}") + 1));
    const valid = Array.isArray(pick) && pick.length === 3 && new Set(pick).size === 3
      && pick.every((n) => Number.isInteger(n) && n >= 1 && n <= factCount);
    // The headline is the AI's own words, so it gets the same check as commentary: no numbers, no statistics, no names.
    const clean = typeof headline === "string" && headline.length >= 5 && headline.length <= 100 && !headline.includes("\n")
      && !STATISTIC.test(headline.toLowerCase()) && namesIn(headline).length === 0;
    // A capital letter proves nothing for the first word, so the innings' own names are also looked for one by one.
    const words = clean ? headline.toLowerCase().split(/[^a-z]+/) : [];
    const named = names.some((name) => name.toLowerCase().split(" ").some((part) => words.includes(part)));
    return valid && clean && !named ? { pick, headline } : null;
  } catch {
    return null;
  }
}

export class Summaries {
  constructor(private db: Db) {}

  /** Write and save the summary of a finished innings. Saving twice does nothing. */
  async write(llm: LLM, matchId: string, game: number, inn: Innings, useAi = true): Promise<Summary> {
    const all = facts(inn);
    const reply = useAi
      ? await llm({
          feature: "summary",
          system: SYSTEM,
          user: all.map((fact, i) => `${i + 1}. ${fact}`).join("\n"),
          maxTokens: 80,
          timeoutMs: 5000,
        })
      : null;
    const names = [inn.batting, inn.bowling, ...inn.batters.map((b) => b.name), ...inn.bowlers.map((b) => b.name)];
    const chosen = readPick(reply, all.length, names);
    const summary: Summary = {
      type: "summary",
      matchId,
      game,
      innings: inn.number,
      headline: chosen?.headline ?? `End of the ${inn.number === 1 ? "first" : "second"} innings.`,
      highlights: chosen ? chosen.pick.map((n) => all[n - 1]) : all.slice(0, 3),
      writtenBy: chosen ? "ai" : "template",
    };
    await this.db.query(
      `INSERT INTO innings_summaries (match_id, game, innings, headline, highlights, written_by)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [matchId, game, inn.number, summary.headline, JSON.stringify(summary.highlights), summary.writtenBy],
    );
    // Summaries of games that are no longer kept are not needed any more.
    void this.db.query("DELETE FROM innings_summaries WHERE match_id = $1 AND game < $2", [matchId, game - 1]).catch(() => {});
    return summary;
  }

  /** The summaries of one game, first innings first. */
  async ofGame(matchId: string, game: number): Promise<Summary[]> {
    const { rows } = await this.db.query(
      "SELECT game, innings, headline, highlights, written_by FROM innings_summaries WHERE match_id = $1 AND game = $2 ORDER BY innings",
      [matchId, game],
    );
    return rows.map((r) => ({
      type: "summary", matchId, game: r.game, innings: r.innings, headline: r.headline, highlights: r.highlights, writtenBy: r.written_by,
    }));
  }
}
