import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";

const PORT = Number(process.env.PORT ?? 4000);
const BALL_EVERY_MS = 2000; // the brief asks for a ball at least every 3 seconds; this leaves a second to spare
const STUCK_AFTER_MS = 60_000;
const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, DEMO_FAN_EMAIL, DEMO_FAN_PASSWORD, NODE_ENV } = process.env;

// On the host, a missing DATABASE_URL must stop us. Otherwise we would quietly use the
// local database, and every ball and account would vanish at the next restart.
if (NODE_ENV === "production" && !DATABASE_URL) {
  console.error("DATABASE_URL is not set. Not starting.");
  process.exit(1);
}

if (!DATABASE_URL) mkdirSync(".data", { recursive: true });
const db = await openDb(DATABASE_URL, ".data/pg");
const { server, demo, auth, close } = await createApp(db);

// The only way to become an admin: the server's own settings, never a web request.
// These two accounts are the test logins in the README, so they are set again at every start.
if (ADMIN_EMAIL && ADMIN_PASSWORD) await auth.ensureAccount(ADMIN_EMAIL, ADMIN_PASSWORD, "Admin", "admin");
if (DEMO_FAN_EMAIL && DEMO_FAN_PASSWORD) await auth.ensureAccount(DEMO_FAN_EMAIL, DEMO_FAN_PASSWORD, "Demo Fan", "fan");

demo.start(BALL_EVERY_MS);
server.listen(PORT, () => console.log(`Krikbuzz Live is running on http://localhost:${PORT}`));

// A safety net. If the database is fine but no ball has been saved for a minute, something is stuck.
// Stop with an error, so the host starts a fresh copy. It carries on from the last saved ball.
const startedAt = Date.now();
setInterval(() => {
  if (demo.saving && Date.now() - Math.max(demo.lastBallAt, startedAt) > STUCK_AFTER_MS) {
    console.error("No ball for a minute. Restarting.");
    process.exit(1);
  }
}, 10_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void close().finally(() => process.exit(0)));
}
