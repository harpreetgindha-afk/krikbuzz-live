// Every SQL query about matches and balls lives here.
import type { Db } from "./db.ts";
import type { Delivery } from "./scoring.ts";

/** The score straight after a ball, sent along with it so phones need no maths. */
export interface ScoreLine {
  batting: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  result: string | null;
}

/** Exactly what a fan receives, both live and when catching up. */
export interface BallMessage extends Delivery {
  type: "ball";
  matchId: string;
  seq: number; // counts up for ever: 1, 2, 3...
  ball: number; // which ball of the over this is, 1 to 6
  runs: number; // everything this ball added to the score: batterRuns + extras
  score: ScoreLine;
  commentary: string;
  commentaryBy: "template" | "ai";
  at: string;
}

export class Store {
  constructor(private db: Db) {}

  async addMatch(id: string, name: string) {
    await this.db.query("INSERT INTO matches (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, name]);
  }

  /** Fails if this match already has a ball with this `seq`. That is what keeps the numbers unique. */
  async addBall(ball: BallMessage) {
    // The commentary line has its own columns, so the AI can replace it later without touching the ball.
    const { commentary, commentaryBy, ...data } = ball;
    await this.db.query(
      `INSERT INTO balls (match_id, seq, game, innings, over, data, commentary, commentary_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ball.matchId, ball.seq, ball.game, ball.innings, ball.over, JSON.stringify(data), commentary, commentaryBy],
    );
  }

  /** Every stored ball of a match, oldest first. Read when the server starts. */
  async allBalls(matchId: string): Promise<BallMessage[]> {
    const { rows } = await this.db.query(
      "SELECT data, commentary, commentary_by FROM balls WHERE match_id = $1 ORDER BY seq",
      [matchId],
    );
    return rows.map((r) => ({ ...r.data, commentary: r.commentary, commentaryBy: r.commentary_by }));
  }

  /** The AI wrote a better line for a ball that is already saved. Only the line changes, never the ball. */
  async setCommentary(matchId: string, seq: number, line: string) {
    await this.db.query("UPDATE balls SET commentary = $3, commentary_by = 'ai' WHERE match_id = $1 AND seq = $2", [matchId, seq, line]);
  }

  /** The demo never stops, so old games are cleared to keep the database small. */
  async deleteGamesBefore(matchId: string, game: number) {
    await this.db.query("DELETE FROM balls WHERE match_id = $1 AND game < $2", [matchId, game]);
  }
}
