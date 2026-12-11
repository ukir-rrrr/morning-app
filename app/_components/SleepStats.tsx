"use client";

import { Collapse, SimpleGrid, UnstyledButton } from "@mantine/core";
import { useId, useState, type ReactNode } from "react";
import type { Hrv } from "@/lib/morning-data";
import styles from "./Records.module.css";

type MetricKey = "efficiency" | "hrv" | "restingHr";

export type MetricExplanation = {
  readonly meaning: string;
  readonly daily: readonly string[];
};

function Missing({ label = "データなし" }: { label?: string }) {
  return <span className={styles.missing}>{label}</span>;
}

function HrvValue({ hrv }: { hrv: Hrv }) {
  switch (hrv.kind) {
    case "missing":
      return <Missing />;
    case "absolute":
      return (
        <>
          <p className={styles.statValue}>
            {Math.round(hrv.ms)}
            <span className={styles.statUnit}>ms</span>
          </p>
          <p className={styles.statNote}>平常値は記録{hrv.samples}日分で未算出</p>
        </>
      );
    case "relative": {
      const diff = Math.round(hrv.ms - hrv.baselineMs);
      const sign = diff > 0 ? "+" : diff < 0 ? "−" : "±";
      return (
        <>
          <p className={styles.statValue}>
            {sign}
            {Math.abs(diff)}
            <span className={styles.statUnit}>ms</span>
          </p>
          <p className={styles.statNote}>平常 {Math.round(hrv.baselineMs)}ms</p>
        </>
      );
    }
    default: {
      const exhaustive: never = hrv;
      return exhaustive;
    }
  }
}

export default function SleepStats({
  efficiency,
  hrv,
  restingHr,
  explanations,
}: {
  readonly efficiency: number | null;
  readonly hrv: Hrv;
  readonly restingHr: number | null;
  readonly explanations: Readonly<Record<MetricKey, MetricExplanation | null>>;
}) {
  const [openMetric, setOpenMetric] = useState<MetricKey | null>(null);
  const [lastMetric, setLastMetric] = useState<MetricKey>("efficiency");
  const explanationId = useId();
  const metrics: readonly {
    readonly key: MetricKey;
    readonly label: string;
    readonly value: ReactNode;
  }[] = [
    {
      key: "efficiency",
      label: "効率",
      value:
        efficiency !== null ? (
          <p className={styles.statValue}>
            {efficiency}
            <span className={styles.statUnit}>%</span>
          </p>
        ) : (
          <Missing />
        ),
    },
    { key: "hrv", label: "HRV", value: <HrvValue hrv={hrv} /> },
    {
      key: "restingHr",
      label: "安静時心拍",
      value:
        restingHr !== null ? (
          <p className={styles.statValue}>
            {restingHr}
            <span className={styles.statUnit}>bpm</span>
          </p>
        ) : (
          <Missing />
        ),
    },
  ];
  const shownMetric = openMetric ?? lastMetric;
  const shownExplanation = explanations[shownMetric];
  const isOpen = openMetric !== null;

  return (
    <div className={styles.sleepStats}>
      <SimpleGrid cols={3} spacing="xs" className={styles.stats}>
        {metrics.map(({ key, label, value }) => {
          const explanation = explanations[key];
          const expanded = openMetric === key;
          const body = (
            <>
              <span className={styles.statLabel}>
                {label}
                {explanation && (
                  <span
                    className={`${styles.statToggleIcon} ${expanded ? styles.statToggleOpen : ""}`}
                    aria-hidden
                  >
                    ⌄
                  </span>
                )}
              </span>
              {value}
            </>
          );
          return explanation ? (
            <UnstyledButton
              key={key}
              className={styles.statTile}
              data-active={expanded || undefined}
              aria-expanded={expanded}
              aria-controls={explanationId}
              aria-label={`${label}の説明を${expanded ? "閉じる" : "開く"}`}
              onClick={() => {
                setLastMetric(key);
                setOpenMetric(expanded ? null : key);
              }}
            >
              {body}
            </UnstyledButton>
          ) : (
            <div key={key} className={styles.statTile}>
              {body}
            </div>
          );
        })}
      </SimpleGrid>
      <Collapse expanded={isOpen} transitionDuration={220}>
        <div className={styles.explanationText} id={explanationId}>
          {shownExplanation && (
            <>
              <p className={styles.explanationMeaning}>{shownExplanation.meaning}</p>
              {shownExplanation.daily.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </>
          )}
        </div>
      </Collapse>
    </div>
  );
}
