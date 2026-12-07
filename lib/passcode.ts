import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

export const PASSCODE_COOKIE = "morning_passcode";
const PASSCODE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/** The gate is enabled only when `APP_PASSCODE` is set. */
function configuredPasscode(): string | null {
  return process.env.APP_PASSCODE || null;
}

/** Cookie value derived from the passcode, so the passcode itself never leaves the server. */
function passcodeToken(passcode: string): string {
  return createHmac("sha256", passcode).update("morning-app passcode").digest("hex");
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
  return sameToken(store.get(PASSCODE_COOKIE)?.value ?? "", passcodeToken(passcode));
}

/** Sets the access cookie and returns true when `input` matches `APP_PASSCODE`. */
export async function grantAccess(input: string): Promise<boolean> {
  const passcode = configuredPasscode();
  if (passcode === null) return true;
  const token = passcodeToken(passcode);
  if (!sameToken(passcodeToken(input), token)) return false;
  (await cookies()).set(PASSCODE_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PASSCODE_MAX_AGE_SECONDS,
  });
  return true;
}
