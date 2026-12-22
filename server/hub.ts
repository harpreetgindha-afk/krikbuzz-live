// The WebSocket hub: sends every ball to every fan, and lets a returning fan catch up.
import { WebSocket } from "ws";
import type { BallMessage, Store } from "./store.ts";

interface Fan {
  socket: WebSocket;
  lastSeq: number; // the newest ball this fan has been sent
  waiting: BallMessage[] | null; // live balls held back while the fan catches up
}

const MAX_UNSENT_BYTES = 1_000_000;

export class Hub {
  private rooms = new Map<string, Set<Fan>>();

  constructor(private store: Store) {}

  /**
   * Add a fan. The order of these steps matters:
   *  1. join the room first, but hold back live balls
   *  2. send the missed balls from the database
   *  3. send the held-back balls, skipping any already sent in step 2
   * Reading the database first and joining second would lose a ball bowled in between.
   */
  async join(socket: WebSocket, matchId: string, since: number | null) {
    const fan: Fan = { socket, lastSeq: since ?? 0, waiting: since === null ? null : [] };
    const room = this.rooms.get(matchId) ?? new Set<Fan>();
    this.rooms.set(matchId, room);
    room.add(fan);
    socket.on("close", () => room.delete(fan));
    socket.on("error", () => socket.terminate());

    if (since === null) return; // a fan who gives no `since` just gets live balls
    try {
      for (const ball of await this.store.ballsSince(matchId, since)) this.sendBall(fan, ball);
      const held = fan.waiting ?? [];
      fan.waiting = null;
      for (const ball of held) this.sendBall(fan, ball);
    } catch {
      socket.close(1011, "could not load missed balls"); // the client will reconnect and retry
    }
  }

  broadcastBall(ball: BallMessage) {
    for (const fan of this.rooms.get(ball.matchId) ?? []) {
      if (fan.waiting) fan.waiting.push(ball);
      else this.sendBall(fan, ball);
    }
  }

  private sendBall(fan: Fan, ball: BallMessage) {
    if (ball.seq <= fan.lastSeq) return; // never send the same ball twice
    if (fan.socket.readyState !== WebSocket.OPEN) return;
    // A very slow phone must not fill the server's memory. It reconnects and catches up.
    if (fan.socket.bufferedAmount > MAX_UNSENT_BYTES) return fan.socket.terminate();
    fan.lastSeq = ball.seq;
    fan.socket.send(JSON.stringify(ball));
  }
}
