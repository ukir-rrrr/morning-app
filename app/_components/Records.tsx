import { SPO2_WARNING_BELOW, WALK_WINDOWS } from "@/lib/config";
import {
  WALK_WINDOW_KEYS,
  type Hrv,
  type MorningData,
  type NightMetrics,
  type SleepNight,
  type SleepStageType,
  type Walking,
} from "@/lib/morning-data";
import { formatClock, formatMonthDay, userClock } from "@/lib/time";
import SleepStats, { type MetricExplanation } from "./SleepStats";
import styles from "./Records.module.css";

function Missing({ label = "データなし" }: { label?: string }) {
  return <span className={styles.missing}>{label}</span>;
}

function sleepRange(sleep: SleepNight): string | null {
  if (!sleep.start || !sleep.end) return null;
  return `${formatClock(userClock(sleep.start))} – ${formatClock(userClock(sleep.end))}`;
}

function Duration({ minutes }: { minutes: number }) {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return (
    <p className={styles.hero}>
      {h}
      <span className={styles.heroUnit}>時間</span>
      {m}
      <span className={styles.heroUnit}>分</span>
    </p>
  );
}

const STAGES = [
  { key: "deep", label: "深い", className: styles.deep },
  { key: "light", label: "浅い", className: styles.light },
  { key: "rem", label: "レム", className: styles.rem },
] as const;

function StageBar({ stages }: { stages: NonNullable<SleepNight["stages"]> }) {
  const total = stages.light + stages.deep + stages.rem;
  return (
    <div className={styles.stages}>
      <div className={styles.stageBar} role="img" aria-label="睡眠ステージの比率">
        {STAGES.map(({ key, className }) => (
          <span
            key={key}
            className={className}
            style={{ flexGrow: stages[key] / total }}
          />
        ))}
      </div>
      <ul className={styles.legend}>
        {STAGES.map(({ key, label, className }) => (
          <li key={key}>
            <span className={`${styles.dot} ${className}`} aria-hidden />
            {label}
            <span className={styles.legendValue}>{stages[key]}分</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const STAGE_GRAPH_LEVELS: Record<
  SleepStageType,
  { readonly label: string; readonly y: number; readonly className: string }
> = {
  AWAKE: { label: "覚醒", y: 16, className: styles.graphAwake },
  REM: { label: "レム", y: 50, className: styles.graphRem },
  LIGHT: { label: "浅い", y: 84, className: styles.graphLight },
  DEEP: { label: "深い", y: 118, className: styles.graphDeep },
};
const STAGE_GRAPH_ORDER: readonly SleepStageType[] = ["AWAKE", "REM", "LIGHT", "DEEP"];
const STAGE_GRAPH_WIDTH = 640;
const STAGE_GRAPH_HEIGHT = 134;
const STAGE_GRAPH_LEFT = 8;
const STAGE_GRAPH_RIGHT = 8;

function StageGraph({ sleep }: { sleep: SleepNight }) {
  if (!sleep.start || !sleep.end || sleep.stageSegments.length === 0) return null;
  const startMs = sleep.start.getTime();
  const endMs = sleep.end.getTime();
  if (endMs <= startMs) return null;
  const plotWidth = STAGE_GRAPH_WIDTH - STAGE_GRAPH_LEFT - STAGE_GRAPH_RIGHT;
  const x = (time: number) =>
    STAGE_GRAPH_LEFT + ((time - startMs) / (endMs - startMs)) * plotWidth;
  const segments = sleep.stageSegments.flatMap((segment) => {
    const start = Math.max(segment.start.getTime(), startMs);
    const end = Math.min(segment.end.getTime(), endMs);
    if (end <= start) return [];
    return [{ ...segment, x1: x(start), x2: x(end) }];
  });
  if (segments.length === 0) return null;

  return (
    <div className={styles.stageGraph}>
      <div className={styles.stageGraphBody}>
        <div className={styles.stageLabels}>
          {STAGE_GRAPH_ORDER.map((type) => {
            const level = STAGE_GRAPH_LEVELS[type];
            return (
              <span key={type} style={{ top: `${(level.y / STAGE_GRAPH_HEIGHT) * 100}%` }}>
                {level.label}
              </span>
            );
          })}
        </div>
        <svg
          className={styles.stageGraphSvg}
          viewBox={`0 0 ${STAGE_GRAPH_WIDTH} ${STAGE_GRAPH_HEIGHT}`}
          role="img"
          aria-label="睡眠ステージの推移"
        >
          {STAGE_GRAPH_ORDER.map((type) => {
            const level = STAGE_GRAPH_LEVELS[type];
            return (
              <line
                key={type}
                className={styles.stageGrid}
                x1={STAGE_GRAPH_LEFT}
                x2={STAGE_GRAPH_WIDTH - STAGE_GRAPH_RIGHT}
                y1={level.y}
                y2={level.y}
              />
            );
          })}
          {segments.slice(1).map((segment, index) => {
            const previous = segments[index];
            if (previous.type === segment.type) return null;
            const from = STAGE_GRAPH_LEVELS[previous.type];
            const to = STAGE_GRAPH_LEVELS[segment.type];
            return (
              <line
                key={`join-${index}`}
                className={styles.stageConnector}
                x1={previous.x2}
                x2={previous.x2}
                y1={from.y}
                y2={to.y}
              />
            );
          })}
          {segments.map((segment) => {
            const level = STAGE_GRAPH_LEVELS[segment.type];
            return (
              <line
                key={segment.start.toISOString()}
                className={`${styles.stageSegment} ${level.className}`}
                x1={segment.x1}
                x2={segment.x2}
                y1={level.y}
                y2={level.y}
              />
            );
          })}
        </svg>
      </div>
      <div className={styles.stageTimes}>
        <span>{formatClock(userClock(sleep.start))}</span>
        <span>{formatClock(userClock(sleep.end))}</span>
      </div>
    </div>
  );
}

function efficiencyExplanation(sleep: SleepNight): MetricExplanation | null {
  const inBed = sleep.minutesInSleepPeriod;
  if (sleep.minutesAsleep === null || !inBed) return null;
  const asleep = sleep.minutesAsleep;
  const awake = sleep.minutesAwake ?? Math.max(inBed - asleep, 0);
  const awakening =
    awake === 0
      ? "途中の覚醒はありませんでした"
      : awake <= 20
        ? `途中の覚醒は${awake}分だけでした`
        : `途中の覚醒は${awake}分ありました`;
  return {
    meaning: "ベッドにいた時間のうち、実際に眠っていた割合",
    daily: `ベッドにいた${inBed}分のうち${asleep}分が睡眠で、${awakening}。`,
  };
}

function hrvExplanation(hrv: Hrv): MetricExplanation | null {
  if (hrv.kind === "missing") return null;
  const meaning = "心拍の間隔のゆらぎで、体の回復の目安。高めの日は回復寄りとされます";
  if (hrv.kind === "absolute") {
    return {
      meaning,
      daily: `今朝は${Math.round(hrv.ms)}msです。平常値は記録${hrv.samples}日分のため未算出です。`,
    };
  }
  const diff = hrv.ms - hrv.baselineMs;
  const relation = diff >= 3 ? "高め" : diff <= -3 ? "低め" : "ほぼ平常";
  return {
    meaning,
    daily: `平常${Math.round(hrv.baselineMs)}msに対して今朝は${Math.round(hrv.ms)}msと${relation}です。`,
  };
}

function restingHrExplanation(metrics: NightMetrics | null): MetricExplanation | null {
  if (metrics?.restingHr == null) return null;
  const meaning = "眠っている間などの安静時の心拍数で、低めが心肺の負担が少ない目安とされます";
  const value = metrics.restingHr;
  const baseline = metrics.restingHrBaseline;
  if (baseline.kind === "insufficient") {
    return {
      meaning,
      daily: `今朝は${value}bpmです。平常値は記録${baseline.samples}日分のため未算出です。`,
    };
  }
  const diff = value - baseline.average;
  const relation = diff >= 2 ? "高め" : diff <= -2 ? "低め" : "ほぼ平常";
  return {
    meaning,
    daily: `平常${Math.round(baseline.average)}bpmに対して今朝は${value}bpmと${relation}です。`,
  };
}

function SleepSection({
  sleep,
  metrics,
  today,
}: {
  sleep: SleepNight | null;
  metrics: NightMetrics | null;
  today: string;
}) {
  if (!sleep) {
    return (
      <section className={styles.section} aria-label="睡眠">
        <h2 className={styles.heading}>睡眠</h2>
        <p className={styles.empty}>睡眠の記録がまだありません</p>
      </section>
    );
  }
  const range = sleepRange(sleep);
  const efficiency =
    sleep.minutesAsleep !== null && sleep.minutesInSleepPeriod
      ? Math.round((sleep.minutesAsleep / sleep.minutesInSleepPeriod) * 100)
      : null;
  const spo2 = metrics?.spo2Avg ?? null;

  return (
    <section className={styles.section} aria-label="睡眠">
      <div className={styles.headingRow}>
        <h2 className={styles.heading}>睡眠</h2>
        <p className={styles.headingMeta}>
          {sleep.date !== today && (
            <span className={styles.stale}>{formatMonthDay(sleep.date)}の記録</span>
          )}
          {range ?? <Missing label="時刻なし" />}
        </p>
      </div>

      {sleep.minutesAsleep !== null ? (
        <Duration minutes={sleep.minutesAsleep} />
      ) : (
        <p className={styles.hero}>
          <Missing label="睡眠時間なし" />
        </p>
      )}

      {sleep.stages ? (
        <StageBar stages={sleep.stages} />
      ) : (
        <p className={styles.empty}>ステージの記録なし</p>
      )}

      {spo2 !== null && spo2 < SPO2_WARNING_BELOW && (
        <p className={styles.warning} role="note">
          SpO2 平均 {spo2.toFixed(1)}%（{SPO2_WARNING_BELOW}% 未満）
        </p>
      )}

      <SleepStats
        efficiency={efficiency}
        hrv={metrics?.hrv ?? { kind: "missing" }}
        restingHr={metrics?.restingHr ?? null}
        explanations={{
          efficiency: efficiencyExplanation(sleep),
          hrv: hrvExplanation(metrics?.hrv ?? { kind: "missing" }),
          restingHr: restingHrExplanation(metrics),
        }}
      />

      <StageGraph sleep={sleep} />
    </section>
  );
}

function WalkSection({ walking }: { walking: Walking }) {
  const hasWalks = WALK_WINDOW_KEYS.some((key) => walking.minutes[key] !== null);
  return (
    <section className={`${styles.section} ${styles.walk}`} aria-label="歩行">
      <div className={styles.walkMain}>
        <h2 className={styles.heading}>歩行</h2>
        {walking.steps !== null && (
          <p className={styles.steps}>
            {walking.steps.toLocaleString("ja-JP")}
            <span className={styles.statUnit}>歩</span>
            <span className={styles.stepsNote}>昨日</span>
          </p>
        )}
      </div>
      {hasWalks ? (
        <ul className={styles.walkBreakdown}>
          {WALK_WINDOW_KEYS.map((key) => {
            const minutes = walking.minutes[key];
            return (
              <li key={key}>
                <span className={styles.walkLabel}>{WALK_WINDOWS[key].label}</span>
                {minutes !== null ? (
                  <>
                    {Math.round(minutes)}
                    <span className={styles.statUnit}>分</span>
                  </>
                ) : (
                  <Missing label="—" />
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.empty}>昨日のウォーキング記録なし</p>
      )}
    </section>
  );
}

export function Records({ data }: { data: MorningData }) {
  if (data.kind === "unavailable") {
    return (
      <div className={styles.records}>
        <section className={styles.section}>
          <p className={styles.empty}>
            {data.reason === "config"
              ? "データベースが設定されていません"
              : "記録を読み込めませんでした"}
          </p>
        </section>
      </div>
    );
  }
  return (
    <div className={styles.records}>
      <SleepSection sleep={data.sleep} metrics={data.metrics} today={data.today} />
      <WalkSection walking={data.walking} />
    </div>
  );
}

export function RecordsSkeleton() {
  return (
    <div className={styles.records}>
      <section className={styles.section} aria-busy>
        <h2 className={styles.heading}>睡眠</h2>
        <p className={styles.empty}>読み込み中…</p>
      </section>
    </div>
  );
}
