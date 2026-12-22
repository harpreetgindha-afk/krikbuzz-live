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
  seq: number;
  at: string;
  score: ScoreLine;
  commentary?: string | null;
}

export class Store {
  constructor(private db: Db) {}

  async addMatch(id: string, name: string) {
    await this.db.query("INSERT INTO matches (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, name]);
  }

  async matches() {
    return (await this.db.query<{ id: string; name: string }>("SELECT id, name FROM matches ORDER BY id")).rows;
  }

  async addBall(b: BallMessage) {
    await this.db.query(
      "INSERT INTO balls (match_id, seq, game, innings, over, data) VALUES ($1, $2, $3, $4, $5, $6)",
      [b.matchId, b.seq, b.game, b.innings, b.over, JSON.stringify(b)],
    );
  }

  /** Every ball after `since`, oldest first. This is what makes catching up work. */
  async ballsSince(matchId: string, since: number): Promise<BallMessage[]> {
    const { rows } = await this.db.query(
      "SELECT data, commentary FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq",
      [matchId, since],
    );
    return rows.map((r) => ({ ...r.data, commentary: r.commentary }));
  }

  /** The newest game's balls, used to rebuild the score when the server restarts. */
  async latestGame(matchId: string): Promise<BallMessage[]> {
    const { rows } = await this.db.query(
      `SELECT data FROM balls
       WHERE match_id = $1 AND game = (SELECT max(game) FROM balls WHERE match_id = $1)
       ORDER BY seq`,
      [matchId],
    );
    return rows.map((r) => r.data);
  }

  /** The demo never stops, so old games are cleared to keep the database small. */
  async deleteGamesBefore(matchId: string, game: number) {
    await this.db.query("DELETE FROM balls WHERE match_id = $1 AND game < $2", [matchId, game]);
  }
}
