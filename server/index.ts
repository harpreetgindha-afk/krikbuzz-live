import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";

const PORT = Number(process.env.PORT ?? 4000);
const BALL_EVERY_MS = 2500; // the brief asks for at least one ball every 3 seconds

if (!process.env.DATABASE_URL) mkdirSync(".data", { recursive: true });
const db = await openDb(process.env.DATABASE_URL, ".data/pg");
const { server, demo, auth, close } = await createApp(db);

// The only way to become an admin: the server's own settings, never a web request.
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (ADMIN_EMAIL && ADMIN_PASSWORD) await auth.signup(ADMIN_EMAIL.toLowerCase(), ADMIN_PASSWORD, "Admin", "admin");

demo.start(BALL_EVERY_MS);
server.listen(PORT, () => console.log(`Krikbuzz Live is running on http://localhost:${PORT}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void close().finally(() => process.exit(0)));
}
