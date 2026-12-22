// Sign up, log in, and "who is making this request?"
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "./db.ts";

export interface User {
  id: number;
  email: string;
  name: string;
  role: "fan" | "admin";
}

const scryptAsync = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** We never store a password, only a slow one-way hash of it with a random salt. */
async function hashPassword(password: string, salt = randomBytes(16).toString("hex")) {
  return `${salt}:${(await scryptAsync(password, salt, 64)).toString("hex")}`;
}

async function passwordMatches(password: string, stored: string) {
  const attempt = await hashPassword(password, stored.split(":")[0]);
  return timingSafeEqual(Buffer.from(attempt), Buffer.from(stored));
}
const UNKNOWN_USER_HASH = await hashPassword("nobody"); // so unknown emails take just as long to check

export class Auth {
  constructor(private db: Db) {}

  /** Returns null when the email is already taken. The role is never read from the request. */
  async signup(email: string, password: string, name: string, role: User["role"] = "fan"): Promise<User | null> {
    const { rows } = await this.db.query<User>(
      `INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
      [email, name, role, await hashPassword(password)],
    );
    return rows[0] ?? null;
  }

  /**
   * The accounts named in the server's settings (admin, and the demo fan in the README).
   * Created if missing, and reset to the settings at every start, so the published logins always work.
   */
  async ensureAccount(email: string, password: string, name: string, role: User["role"]) {
    await this.db.query(
      `INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET name = $2, role = $3, password_hash = $4`,
      [email.toLowerCase(), name, role, await hashPassword(password)],
    );
  }

  async login(email: string, password: string): Promise<User | null> {
    const { rows } = await this.db.query("SELECT * FROM users WHERE email = $1", [email]);
    const ok = await passwordMatches(password, rows[0]?.password_hash ?? UNKNOWN_USER_HASH);
    if (!rows[0] || !ok) return null;
    const { id, name, role } = rows[0];
    return { id, email, name, role };
  }

  /** A token is a long random string. The database keeps only its hash, so a leak is useless. */
  async newToken(user: User): Promise<string> {
    const token = randomBytes(32).toString("hex");
    await this.db.query(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '7 days')",
      [sha256(token), user.id],
    );
    return token;
  }

  /** Blocks the request unless it has a valid "Authorization: Bearer <token>" header. */
  requireUser = async (req: Request, res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
    const { rows } = await this.db.query<User>(
      `SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (!rows[0]) return void res.status(401).json({ error: "Please log in" });
    res.locals.user = rows[0];
    res.locals.tokenHash = sha256(token);
    next();
  };

  /** Logging out deletes the session, so the token stops working at once. */
  async logout(tokenHash: string) {
    await this.db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  }

  /** Run every hour, so old log-ins do not pile up in the database. */
  async deleteExpiredSessions() {
    await this.db.query("DELETE FROM sessions WHERE expires_at < now()");
  }

  /** Use after requireUser. */
  requireAdmin = (_req: Request, res: Response, next: NextFunction) => {
    if (res.locals.user.role !== "admin") return void res.status(403).json({ error: "Admins only" });
    next();
  };
}

/**
 * Checks what the user typed. Returns clean values, or a message saying what is wrong.
 * Logging in only needs both fields to be there: a wrong password must get "wrong password", not "bad input".
 */
export function readCredentials(body: any, signingUp: boolean) {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const email = text(body?.email).trim().toLowerCase();
  const password = text(body?.password);
  const name = text(body?.name).trim();
  if (!email || !password || email.length > 200 || password.length > 200) return "Enter your email and password";
  if (!signingUp) return { email, password, name };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email";
  if (password.length < 6) return "Password must have at least 6 characters";
  if (name.length < 1 || name.length > 50) return "Enter a name of up to 50 characters";
  return { email, password, name };
}
