// Runs one looping match: make a ball -> save it -> remember it -> send it to the fans.
import { readyLine } from "./commentary.ts";
import type { Hub, SavedBall } from "./hub.ts";
import { applyBall, currentInnings, isLegal, newGame, oversText, replay, runRate, type Game } from "./scoring.ts";
import { nextDelivery, TEAMS } from "./simulator.ts";
import type { BallMessage, Store } from "./store.ts";

const GAMES_KEPT = 2; // the game being played and the one before it

/** What a ball brought to an end. Predictions are scored when an over ends. */
export interface Ended {
  over: boolean;
  innings: boolean;
}

export class LiveMatch {
  game: Game = newGame(1, TEAMS);
  lastSeq = 0;
  lastBallAt = 0; // when the newest ball went out; the status page reads this
  saving = true; // false while the database is refusing balls
  recent: SavedBall[] = []; // every kept ball, oldest first. Catching up reads this, not the database.
  private timer?: NodeJS.Timeout;
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * Extra work after a ball has been sent, set by app.ts: score predictions, ask the AI for a line.
   * The next ball waits for it, so it must be quick. If it fails, the match carries on.
   */
  afterBall: (ball: BallMessage, ended: Ended) => Promise<void> = async () => {};

  constructor(readonly id: string, readonly name: string, private store: Store, private hub: Hub) {}

  /**
   * Read the saved balls and rebuild the score from them.
   * Used when the server starts, so a restart does not reset the match, and after a failed save.
   */
  async load() {
    await this.store.addMatch(this.id, this.name);
    const balls = await this.store.allBalls(this.id);
    const last = balls.at(-1);
    this.recent = balls.map((ball) => ({ ball, text: JSON.stringify(ball) }));
    this.lastSeq = last?.seq ?? 0;
    this.game = last ? replay(last.game, balls.filter((b) => b.game === last.game), TEAMS) : newGame(1, TEAMS);
    this.hub.sendNew(this.id, this.recent); // fans get any ball that was saved without us knowing
  }

  /**
   * Balls are bowled strictly one at a time, even if two requests arrive together.
   * `showAt` is a clock time. The ball is saved at once, but no fan gets it before that moment.
   */
  bowl(showAt = 0): Promise<BallMessage> {
    const next = this.queue.then(() => this.bowlNow(showAt));
    this.queue = next.catch((err) => this.recover(err));
    return next;
  }

  /**
   * A ball failed. We can no longer be sure what the database holds: a save that timed out may
   * still have been stored, or another copy of this server may have saved that number first.
   * So read the match again before the next ball.
   */
  private async recover(err: Error) {
    if (this.saving) console.error("match paused, a ball could not be saved:", err?.message ?? err);
    this.saving = false;
    await this.load().catch(() => {}); // if this fails too, the next ball simply tries again
  }

  private async bowlNow(showAt: number): Promise<BallMessage> {
    // Work on a copy of the game. It replaces the real one only after the ball is saved.
    const startsNewGame = this.game.result !== null;
    const game = startsNewGame ? newGame(this.game.number + 1, TEAMS) : structuredClone(this.game);
    if (startsNewGame) await this.store.deleteGamesBefore(this.id, game.number - GAMES_KEPT + 1);

    const delivery = nextDelivery(game);
    const ballsBefore = currentInnings(game).legalBalls;
    applyBall(game, delivery, TEAMS);
    const inn = game.innings[delivery.innings - 1];
    const seq = this.lastSeq + 1;

    const ball: BallMessage = {
      type: "ball",
      matchId: this.id,
      seq,
      ...delivery,
      ball: (ballsBefore % 6) + 1,
      runs: delivery.batterRuns + delivery.extras,
      score: {
        batting: inn.batting,
        runs: inn.runs,
        wickets: inn.wickets,
        overs: oversText(inn.legalBalls),
        runRate: runRate(inn.runs, inn.legalBalls),
        target: delivery.innings === 2 ? game.target : null,
        result: game.result,
      },
      commentary: readyLine(delivery, seq),
      commentaryBy: "template",
      at: new Date(Math.max(showAt, Date.now())).toISOString(), // the moment fans get it
    };

    // 1. Save. If this fails, nothing below happens, so a fan never sees a ball the database lost.
    await this.store.addBall(ball);
    // Most saves take a few milliseconds, but now and then the host's database needs a second or two.
    // The match clock bowls each ball early and we wait here, so fans still get it exactly on time.
    if (showAt > Date.now()) await new Promise((wait) => setTimeout(wait, showAt - Date.now()));
    if (!this.saving) console.log("match running again");
    this.saving = true;
    this.game = game;
    this.lastSeq = seq;
    this.lastBallAt = Date.now();

    // 2. Remember.
    if (startsNewGame) this.recent = this.recent.filter((saved) => saved.ball.game > game.number - GAMES_KEPT);
    this.recent.push({ ball, text: JSON.stringify(ball) });

    // 3. Send.
    this.hub.sendNew(this.id, this.recent);

    // 4. Afterwards. The ball is already saved and sent, so a failure here is logged and nothing more.
    const ended = { over: inn.done || (isLegal(delivery) && inn.legalBalls % 6 === 0), innings: inn.done };
    await this.afterBall(ball, ended).catch((err) => console.error("work after a ball failed:", err?.message ?? err));
    return ball;
  }

  /** The balls of the game being played now, oldest first. */
  currentBalls(): BallMessage[] {
    return this.recent.filter((saved) => saved.ball.game === this.game.number).map((saved) => saved.ball);
  }

  /** Swap in the AI's line for a ball we still remember, so fans who join later get it too. */
  setCommentary(seq: number, line: string) {
    const saved = this.recent.findLast((s) => s.ball.seq === seq);
    if (!saved) return;
    saved.ball.commentary = line;
    saved.ball.commentaryBy = "ai";
    saved.text = JSON.stringify(saved.ball);
  }

  /**
   * Show a ball every `everyMs`. Each ball is bowled and saved as soon as the one before it has gone out,
   * and then waits for its moment. So a save may take almost the whole gap before any fan notices.
   */
  start(everyMs: number) {
    let showAt = Date.now() + everyMs; // the moment fans get the next ball
    const tick = async () => {
      const saved = await this.bowl(showAt).then(() => true, () => false);
      if (!this.timer) return; // stop() was called while this ball was being bowled
      // The next ball is due one gap after this one, or at once if we are running behind.
      if (saved) showAt = Math.max(showAt + everyMs, Date.now());
      // After a failure, wait the full gap so a struggling database is not hammered.
      this.timer = setTimeout(tick, saved ? 0 : everyMs);
    };
    this.timer = setTimeout(tick, 0);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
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
