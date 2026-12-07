"use server";

import { grantAccess, type UnlockResult } from "@/lib/passcode";

export type UnlockState = { readonly result: UnlockResult | null };

export async function unlock(_previous: UnlockState, form: FormData): Promise<UnlockState> {
  const input = form.get("passcode");
  return { result: await grantAccess(typeof input === "string" ? input : "") };
}
