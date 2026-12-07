import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";

export const PASSCODE_COOKIE = "morning_passcode";
const PASSCODE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const PASSCODE_MAX_AGE_MS = PASSCODE_MAX_AGE_SECONDS * 1000;
const MAX_FAILURES = 5;
const LOCKOUT_MS = 60 * 1000;
/** Failures older than this are forgotten, which also bounds the per-IP map. */
const FAILURE_MEMORY_MS = 15 * 60 * 1000;

export type UnlockResult = "granted" | "wrong" | "locked";

type Gate = { readonly passcode: string; readonly signingKey: string };

/** The gate is enabled only when `APP_PASSCODE` is set. */
function configuredGate(): Gate | null {
  const passcode = process.env.APP_PASSCODE;
  if (!passcode) return null;
  return { passcode, signingKey: process.env.APP_PASSCODE_SIGNING_KEY || passcode };
}

function sign(key: string, message: string): string {
  return createHmac("sha256", key).update(message).digest("hex");
}

/**
 * `<issuedAtMs>.<signature>`: carries no passcode, the server re-checks its age, and
 * the signature covers the passcode so changing `APP_PASSCODE` revokes issued cookies.
 */
function accessToken(gate: Gate, issuedAtMs: number): string {
  const signature = sign(gate.signingKey, `morning-app access ${issuedAtMs}\n${gate.passcode}`);
  return `${issuedAtMs}.${signature}`;
}

function validToken(token: string, gate: Gate, nowMs: number): boolean {
  const issuedAtMs = Number(token.split(".", 1)[0]);
  if (!Number.isSafeInteger(issuedAtMs)) return false;
  if (issuedAtMs > nowMs || nowMs - issuedAtMs > PASSCODE_MAX_AGE_MS) return false;
  return sameToken(token, accessToken(gate, issuedAtMs));
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

type Attempt = { failures: number; lastFailureMs: number; lockedUntilMs: number };

/** Per-instance memory: recent consecutive failures per client IP, and lockout end. */
const attempts = new Map<string, Attempt>();
let lastPruneMs = 0;

/**
 * Client IP as set by the hosting edge (Vercel overwrites `x-real-ip`). The leading
 * `x-forwarded-for` entries are client-writable, so only its last hop is a fallback.
 */
async function clientIp(): Promise<string> {
  const h = await headers();
  const lastHop = h.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return h.get("x-real-ip")?.trim() || lastHop || "unknown";
}

function expired(a: Attempt, nowMs: number): boolean {
  return a.lockedUntilMs <= nowMs && nowMs - a.lastFailureMs > FAILURE_MEMORY_MS;
}

function pruneAttempts(nowMs: number): void {
  if (nowMs - lastPruneMs < LOCKOUT_MS) return;
  lastPruneMs = nowMs;
  for (const [ip, a] of attempts) {
    if (expired(a, nowMs)) attempts.delete(ip);
  }
}

export async function hasAccess(): Promise<boolean> {
  const store = await cookies();
  const gate = configuredGate();
  if (gate === null) return true;
  const token = store.get(PASSCODE_COOKIE)?.value;
  return token !== undefined && validToken(token, gate, Date.now());
}

/** Checks `input` against `APP_PASSCODE` and sets the access cookie on success. */
export async function grantAccess(input: string): Promise<UnlockResult> {
  const gate = configuredGate();
  if (gate === null) return "granted";
  const ip = await clientIp();
  const nowMs = Date.now();
  pruneAttempts(nowMs);
  const known = attempts.get(ip);
  const entry =
    known && !expired(known, nowMs) ? known : { failures: 0, lastFailureMs: 0, lockedUntilMs: 0 };
  if (entry.lockedUntilMs > nowMs) return "locked";

  if (!sameToken(sign(gate.signingKey, input), sign(gate.signingKey, gate.passcode))) {
    entry.failures += 1;
    entry.lastFailureMs = nowMs;
    if (entry.failures >= MAX_FAILURES) {
      entry.failures = 0;
      entry.lockedUntilMs = nowMs + LOCKOUT_MS;
    }
    attempts.set(ip, entry);
    return entry.lockedUntilMs > nowMs ? "locked" : "wrong";
  }

  attempts.delete(ip);
  (await cookies()).set(PASSCODE_COOKIE, accessToken(gate, nowMs), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PASSCODE_MAX_AGE_SECONDS,
  });
  return "granted";
}
