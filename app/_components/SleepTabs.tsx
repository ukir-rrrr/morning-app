"use client";

import { SegmentedControl } from "@mantine/core";
import { useState, type ReactNode } from "react";
import styles from "./Records.module.css";

export default function SleepTabs({
  header,
  night,
  week,
}: {
  readonly header: ReactNode;
  readonly night: ReactNode;
  readonly week: ReactNode | null;
}) {
  const [view, setView] = useState<"night" | "week">("night");
  return (
    <>
      <div className={styles.headingRow}>
        {header}
        {week !== null && (
          <SegmentedControl
            size="xs"
            radius="xs"
            classNames={{
              root: styles.segment,
              indicator: styles.segmentIndicator,
              label: styles.segmentLabel,
            }}
            value={view}
            onChange={(value) => setView(value === "week" ? "week" : "night")}
            data={[
              { label: "昨夜", value: "night" },
              { label: "今週", value: "week" },
            ]}
            aria-label="表示する期間"
          />
        )}
      </div>
      {view === "night" || week === null ? night : week}
    </>
  );
}
