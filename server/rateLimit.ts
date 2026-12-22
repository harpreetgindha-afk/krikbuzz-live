/** Allows `max` actions per key in any `windowMs`. Example: 5 messages per 10 seconds per fan. */
export class RateLimiter {
  private history = new Map<string, number[]>(); // key -> the times of its recent actions

  constructor(private max: number, private windowMs: number) {
    // Forget keys that have gone quiet, so memory does not grow for ever.
    setInterval(() => {
      for (const key of this.history.keys()) if (this.recent(key, Date.now()).length === 0) this.history.delete(key);
    }, 60_000).unref();
  }

  private recent(key: string, now: number) {
    return (this.history.get(key) ?? []).filter((time) => time > now - this.windowMs);
  }

  /** True when this key has used up its allowance. */
  isFull(key: string, now = Date.now()) {
    return this.recent(key, now).length >= this.max;
  }

  /** Count one action. */
  add(key: string, now = Date.now()) {
    this.history.set(key, [...this.recent(key, now), now]);
  }

  /** Count one action if there is room for it. Returns false when there is none. */
  allow(key: string, now = Date.now()) {
    if (this.isFull(key, now)) return false;
    this.add(key, now);
    return true;
  }
}
