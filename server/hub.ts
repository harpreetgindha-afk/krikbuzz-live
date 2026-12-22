// The WebSocket hub. It has one rule:
// send each fan every saved ball with a number higher than the last one they were sent.
// The same rule covers a live ball (normally one to send) and a fan who was away (many to send).
import { WebSocket } from "ws";
import type { BallMessage } from "./store.ts";

/** A saved ball, kept twice: as data, and as ready-to-send text so it is not rebuilt for every fan. */
export interface SavedBall {
  ball: BallMessage;
  text: string;
}

interface Fan {
  socket: WebSocket;
  lastSeq: number; // the newest ball this fan has been sent
  extras: boolean; // our own page asks for extras: leaderboard, AI commentary and summary updates
}

const MAX_UNSENT_BYTES = 1_000_000;

export class Hub {
  private rooms = new Map<string, Set<Fan>>();

  /**
   * Add a fan. `since` is the number of the last ball they already have.
   * No `since` means they only want live balls, so they start at the newest one.
   * A `since` from the future (the database was reset) is treated the same way.
   */
  join(socket: WebSocket, matchId: string, balls: SavedBall[], since: number | null, extras = false) {
    const newest = balls.at(-1)?.ball.seq ?? 0;
    const fan: Fan = { socket, lastSeq: Math.min(since ?? newest, newest), extras };
    const room = this.rooms.get(matchId) ?? new Set<Fan>();
    this.rooms.set(matchId, room);
    room.add(fan);
    socket.on("close", () => room.delete(fan));
    socket.on("error", () => socket.terminate());
    this.catchUp(fan, balls);
  }

  /** Called after every saved ball: bring every fan of this match up to date. */
  sendNew(matchId: string, balls: SavedBall[]) {
    for (const fan of this.rooms.get(matchId) ?? []) this.catchUp(fan, balls);
  }

  /**
   * Send something that is not a ball. A chat message goes to everyone.
   * With `extrasOnly`, it goes only to our own page, so a plain connection sees just balls and chat.
   */
  send(matchId: string, message: object, extrasOnly = false) {
    const text = JSON.stringify(message);
    for (const fan of this.rooms.get(matchId) ?? []) {
      if (extrasOnly && !fan.extras) continue;
      const { socket } = fan;
      if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount <= MAX_UNSENT_BYTES) socket.send(text);
    }
  }

  /** How many fans are connected to this match right now. */
  count(matchId: string) {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  /** Nothing in here waits, so two balls can never overtake each other. */
  private catchUp(fan: Fan, balls: SavedBall[]) {
    let next = balls.length; // walk back to the first ball this fan has not had
    while (next > 0 && balls[next - 1].ball.seq > fan.lastSeq) next--;

    for (const { ball, text } of balls.slice(next)) {
      if (fan.socket.readyState !== WebSocket.OPEN) return;
      // A very slow phone must not fill the server's memory. It reconnects and catches up.
      if (fan.socket.bufferedAmount > MAX_UNSENT_BYTES) return fan.socket.terminate();
      fan.socket.send(text);
      fan.lastSeq = ball.seq;
    }
  }
}
