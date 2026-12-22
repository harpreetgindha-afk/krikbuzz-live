import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";

const PORT = Number(process.env.PORT ?? 4000);
const BALL_EVERY_MS = 2000; // the brief asks for a ball at least every 3 seconds; this leaves a second to spare
const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, NODE_ENV } = process.env;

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
if (ADMIN_EMAIL && ADMIN_PASSWORD) await auth.signup(ADMIN_EMAIL.toLowerCase(), ADMIN_PASSWORD, "Admin", "admin");

demo.start(BALL_EVERY_MS);
server.listen(PORT, () => console.log(`Krikbuzz Live is running on http://localhost:${PORT}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void close().finally(() => process.exit(0)));
}
