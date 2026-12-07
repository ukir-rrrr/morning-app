"use server";

import { grantAccess } from "@/lib/passcode";

export type UnlockState = { readonly wrong: boolean };

export async function unlock(_previous: UnlockState, form: FormData): Promise<UnlockState> {
  const input = form.get("passcode");
  const granted = typeof input === "string" && (await grantAccess(input));
  return { wrong: !granted };
}
