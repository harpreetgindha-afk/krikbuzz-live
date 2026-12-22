// Runs one looping match: make a ball -> save it -> send it to the fans.
import type { Hub } from "./hub.ts";
import { applyBall, currentInnings, newGame, oversText, replay, runRate, type Game } from "./scoring.ts";
import { nextDelivery, TEAMS } from "./simulator.ts";
import type { BallMessage, Store } from "./store.ts";

const GAMES_KEPT = 5;

export class LiveMatch {
  game: Game = newGame(1, TEAMS);
  lastSeq = 0;
  private timer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly id: string, readonly name: string, private store: Store, private hub: Hub) {}

  /** Continue from the last saved ball, so a server restart does not reset the match. */
  async load() {
    await this.store.addMatch(this.id, this.name);
    const balls = await this.store.latestGame(this.id);
    if (balls.length > 0) {
      this.game = replay(balls[0].game, balls, TEAMS);
      this.lastSeq = balls[balls.length - 1].seq;
    }
  }

  /** Balls are bowled strictly one at a time, even if two requests arrive together. */
  bowl(): Promise<BallMessage> {
    const next = this.queue.then(() => this.bowlNow());
    this.queue = next.catch(() => {});
    return next;
  }

  private async bowlNow(): Promise<BallMessage> {
    if (this.game.result) {
      this.game = newGame(this.game.number + 1, TEAMS);
      await this.store.deleteGamesBefore(this.id, this.game.number - GAMES_KEPT + 1);
    }

    const delivery = nextDelivery(this.game);
    const after = structuredClone(this.game); // only kept if the save below works
    applyBall(after, delivery, TEAMS);
    const inn = after.innings[delivery.innings - 1];

    const ball: BallMessage = {
      type: "ball",
      matchId: this.id,
      seq: this.lastSeq + 1,
      at: new Date().toISOString(),
      ...delivery,
      score: {
        batting: inn.batting,
        runs: inn.runs,
        wickets: inn.wickets,
        overs: oversText(inn.legalBalls),
        runRate: runRate(inn.runs, inn.legalBalls),
        target: delivery.innings === 2 ? after.target : null,
        result: after.result,
      },
    };

    // Save first, then send: a fan can never see a ball that the database lost.
    await this.store.addBall(ball);
    this.game = after;
    this.lastSeq = ball.seq;
    this.hub.broadcastBall(ball);
    return ball;
  }

  start(everyMs: number) {
    this.timer = setInterval(() => {
      this.bowl().catch((err) => console.error("ball failed, will try again:", err.message));
    }, everyMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  summary() {
    const inn = currentInnings(this.game);
    return {
      id: this.id,
      name: this.name,
      status: "live",
      lastSeq: this.lastSeq,
      score: `${inn.batting} ${inn.runs}/${inn.wickets} (${oversText(inn.legalBalls)})`,
    };
  }
}
