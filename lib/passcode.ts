import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const PASSCODE_COOKIE = "morning_passcode";
const PASSCODE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const PASSCODE_MAX_AGE_MS = PASSCODE_MAX_AGE_SECONDS * 1000;

/** The gate is enabled only when `APP_PASSCODE` is set. */
function configuredPasscode(): string | null {
  return process.env.APP_PASSCODE || null;
}

function sign(passcode: string, message: string): string {
  return createHmac("sha256", passcode).update(message).digest("hex");
}

/** `<issuedAtMs>.<signature>`: derived from the passcode, so the passcode itself never leaves the server. */
function accessToken(passcode: string, issuedAtMs: number): string {
  return `${issuedAtMs}.${sign(passcode, `morning-app access ${issuedAtMs}`)}`;
}

function validToken(token: string, passcode: string, nowMs: number): boolean {
  const issuedAtMs = Number(token.split(".", 1)[0]);
  if (!Number.isSafeInteger(issuedAtMs)) return false;
  if (issuedAtMs > nowMs || nowMs - issuedAtMs > PASSCODE_MAX_AGE_MS) return false;
  return sameToken(token, accessToken(passcode, issuedAtMs));
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function hasAccess(): Promise<boolean> {
  const store = await cookies();
  const passcode = configuredPasscode();
  if (passcode === null) return true;
  const token = store.get(PASSCODE_COOKIE)?.value;
  return token !== undefined && validToken(token, passcode, Date.now());
}

/** Sets the access cookie and returns true when `input` matches `APP_PASSCODE`. */
export async function grantAccess(input: string): Promise<boolean> {
  const passcode = configuredPasscode();
  if (passcode === null) return true;
  const matches = sameToken(sign(passcode, input), sign(passcode, passcode));
  if (!matches) return false;
  (await cookies()).set(PASSCODE_COOKIE, accessToken(passcode, Date.now()), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PASSCODE_MAX_AGE_SECONDS,
  });
  return true;
}
