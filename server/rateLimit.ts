/** Allows `max` actions per key in any `windowMs`. Example: 5 messages per 10 seconds per fan. */
export function rateLimiter(max: number, windowMs: number) {
  const history = new Map<string, number[]>();

  // Forget keys that have gone quiet, so memory does not grow forever.
  setInterval(() => {
    for (const [key, times] of history) if (times[times.length - 1] < Date.now() - windowMs) history.delete(key);
  }, 60_000).unref();

  return (key: string, now = Date.now()): boolean => {
    const recent = (history.get(key) ?? []).filter((time) => time > now - windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(now);
    history.set(key, recent);
    return allowed;
  };
}
