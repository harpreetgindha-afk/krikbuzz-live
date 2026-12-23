// Predictions: before an over starts, a fan guesses how many runs it will have.
// This file locks, saves and scores the guesses, and builds the leaderboard.
import type { Db } from "./db.ts";
import type { SavedBall } from "./hub.ts";
import type { Game } from "./scoring.ts";

export const BUCKETS = ["0-5", "6-10", "11+"] as const;
export type Bucket = (typeof BUCKETS)[number];

/** Which bucket a number of runs falls in: 0, 1 or 2 (its place in BUCKETS). */
export const bucketOf = (runs: number) => (runs <= 5 ? 0 : runs <= 10 ? 1 : 2);

/** 10 points for the right bucket, 3 for the bucket next to it, otherwise 0. */
export const pointsFor = (guess: number, right: number) => [10, 3, 0][Math.abs(guess - right)];

interface Over {
  game: number;
  innings: number;
  over: number;
}

/** True once an over can no longer change: it was bowled, or its innings or game ended first. */
export function overIsFinished(game: Game, p: Over) {
  if (p.game !== game.number) return p.game < game.number;
  const innings = game.innings[p.innings - 1];
  return game.result !== null || (innings !== undefined && (innings.done || innings.legalBalls >= p.over * 6));
}

export class Predictions {
  constructor(private db: Db) {}

  /**
   * Save a guess, unless the over has started or this fan already guessed it.
   * The check and the save are ONE statement, so no ball can slip in between them.
   * A ball is saved a moment before fans get it (see match.ts), so only balls the fans already have
   * (up to `shownSeq`) can close an over.
   */
  async add(matchId: string, p: Over, userId: number, bucket: Bucket, shownSeq: number): Promise<"saved" | "locked" | "duplicate"> {
    const key = [matchId, p.game, p.innings, p.over, userId];
    const saved = await this.db.query(
      `INSERT INTO predictions (match_id, game, innings, over, user_id, bucket)
       SELECT $1, $2::int, $3::int, $4::int, $5::int, $6
       WHERE NOT EXISTS (
         SELECT 1 FROM balls
         WHERE match_id = $1 AND game = $2::int AND seq <= $7::int
           AND (innings > $3::int OR (innings = $3::int AND over >= $4::int)))
       ON CONFLICT DO NOTHING
       RETURNING over`,
      [...key, bucket, shownSeq],
    );
    if (saved.rows.length > 0) return "saved";
    const mine = await this.db.query(
      "SELECT 1 FROM predictions WHERE match_id = $1 AND game = $2 AND innings = $3 AND over = $4 AND user_id = $5",
      key,
    );
    return mine.rows.length > 0 ? "duplicate" : "locked";
  }

  /**
   * Give points to every guess whose over is finished. Returns true if anything was scored.
   * It only touches guesses that have no points yet, so running it twice changes nothing,
   * and a run that failed is simply made up for by the next one.
   */
  async scoreFinished(matchId: string, game: Game, balls: SavedBall[]) {
    const waiting = await this.db.query<Over>(
      "SELECT DISTINCT game, innings, over FROM predictions WHERE match_id = $1 AND points IS NULL",
      [matchId],
    );
    let scored = false;
    for (const p of waiting.rows) {
      if (!overIsFinished(game, p)) continue;
      const bowled = balls.filter(({ ball }) => ball.game === p.game && ball.innings === p.innings && ball.over === p.over);
      const runs = bowled.reduce((sum, { ball }) => sum + ball.runs, 0);
      // An over that was never bowled (the innings ended first) gives nobody points.
      const points = bowled.length > 0 ? BUCKETS.map((_, guess) => pointsFor(guess, bucketOf(runs))) : [0, 0, 0];
      await this.db.query(
        `UPDATE predictions
         SET points = CASE bucket WHEN '0-5' THEN $5::int WHEN '6-10' THEN $6::int ELSE $7::int END
         WHERE match_id = $1 AND game = $2 AND innings = $3 AND over = $4 AND points IS NULL`,
        [matchId, p.game, p.innings, p.over, ...points],
      );
      scored = true;
    }
    return scored;
  }

  /**
   * Every fan who has made a guess, best first. A brand-new fan shows up with 0 points.
   * Among fans with equal points the newest comes first, so a new fan is never cut off the end of a long list.
   */
  async leaderboard(matchId: string) {
    const { rows } = await this.db.query<{ userId: number; name: string; points: number }>(
      `SELECT u.id AS "userId", u.name, COALESCE(SUM(p.points), 0)::int AS points
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, u.id DESC
       LIMIT 1000`,
      [matchId],
    );
    // Fans with equal points share a rank: 1, 2, 2, 4.
    return rows.map((row, i) => ({ rank: rows.findIndex((r) => r.points === row.points) + 1, ...row }));
  }

  /** One fan's latest guesses, newest first. `points` is null until the over is finished. */
  async mine(matchId: string, userId: number) {
    const { rows } = await this.db.query(
      `SELECT game, innings, over, bucket, points FROM predictions
       WHERE match_id = $1 AND user_id = $2
       ORDER BY game DESC, innings DESC, over DESC
       LIMIT 20`,
      [matchId, userId],
    );
    return rows;
  }
}
