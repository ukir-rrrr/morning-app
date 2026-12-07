"use client";

import { useActionState } from "react";
import { unlock, type UnlockState } from "../actions";
import styles from "./PasscodeGate.module.css";

const INITIAL: UnlockState = { wrong: false };

export default function PasscodeGate() {
  const [state, action, pending] = useActionState(unlock, INITIAL);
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
            aria-invalid={state.wrong}
            className={styles.input}
          />
        </label>
        {state.wrong && (
          <p className={styles.error} role="alert">
            合言葉が違います
          </p>
        )}
        <button type="submit" className={styles.button} disabled={pending}>
          {pending ? "確認しています…" : "開く"}
        </button>
      </form>
    </main>
  );
}
