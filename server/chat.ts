// Fan chat: save a message, then send it to every fan of the match.
import type { User } from "./auth.ts";
import type { Db } from "./db.ts";
import type { Hub } from "./hub.ts";

export interface ChatMessage {
  type: "chat";
  id: number;
  matchId: string;
  userId: number;
  name: string;
  text: string;
  at: string;
}

const KEPT = 500; // the demo runs for weeks, so only the newest messages are kept
const SHOWN = 50;

export class Chat {
  constructor(private db: Db, private hub: Hub) {}

  /** Same order as a ball: save first, then send. */
  async add(matchId: string, user: User, text: string): Promise<ChatMessage> {
    const { rows } = await this.db.query(
      "INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at",
      [matchId, user.id, text],
    );
    const { id, created_at } = rows[0];
    const message: ChatMessage = {
      type: "chat", id, matchId, userId: user.id, name: user.name, text, at: new Date(created_at).toISOString(),
    };
    this.hub.send(matchId, message);
    // Tidy up in the background. If it fails, the next message tries again.
    void this.db.query("DELETE FROM chat_messages WHERE match_id = $1 AND id <= $2", [matchId, id - KEPT]).catch(() => {});
    return message;
  }

  /** The newest messages, oldest first, for a fan who has just opened the page. */
  async recent(matchId: string): Promise<ChatMessage[]> {
    const { rows } = await this.db.query(
      `SELECT c.id, c.user_id, u.name, c.text, c.created_at
       FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT ${SHOWN}`,
      [matchId],
    );
    return rows.reverse().map((r) => ({
      type: "chat", id: r.id, matchId, userId: r.user_id, name: r.name, text: r.text, at: new Date(r.created_at).toISOString(),
    }));
  }
}
