"use client";

import { useActionState } from "react";
import { unlock, type UnlockState } from "../actions";
import styles from "./PasscodeGate.module.css";

const INITIAL: UnlockState = { result: null };

const ERROR_MESSAGE = {
  wrong: "合言葉が違います",
  locked: "続けて間違えたため、1分ほど待ってからもう一度入力してください",
} as const;

export default function PasscodeGate() {
  const [state, action, pending] = useActionState(unlock, INITIAL);
  const error =
    state.result === "wrong" || state.result === "locked" ? ERROR_MESSAGE[state.result] : null;
  return (
    <main className={`screen ${styles.gate}`}>
      <form action={action} className={styles.form}>
        <h1 className={styles.title}>合言葉</h1>
        <p className={styles.lead}>朝の1画面を開くには、合言葉を入力してください。</p>
        <label className={styles.field}>
          <span className={styles.label}>合言葉</span>
          <input
            type="password"
            name="passcode"
            required
            autoComplete="current-password"
            autoFocus
            aria-invalid={error !== null}
            className={styles.input}
          />
        </label>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <button type="submit" className={styles.button} disabled={pending}>
          {pending ? "確認しています…" : "開く"}
        </button>
      </form>
    </main>
  );
}
