import { SPO2_WARNING_BELOW, WALK_WINDOWS } from "@/lib/config";
import {
  WALK_WINDOW_KEYS,
  type Hrv,
  type MorningData,
  type NightMetrics,
  type SleepNight,
  type SleepStageType,
  type Walking,
  type WeeklySleep,
} from "@/lib/morning-data";
import { formatClock, formatMonthDay, userClock } from "@/lib/time";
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

function formatSleepMinutes(minutes: number): string {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60);
  return hours ? `${hours}時間${total % 60}分` : `${total % 60}分`;
}

function WeeklySleepBlock({ weekly }: { weekly: WeeklySleep }) {
  const stats = [
    {
      label: "平均睡眠",
      value: weekly.avgAsleepMinutes !== null ? formatSleepMinutes(weekly.avgAsleepMinutes) : null,
    },
    {
      label: "平均就寝",
      value: weekly.avgBedtime ? formatClock(weekly.avgBedtime) : null,
    },
    {
      label: "平均起床",
      value: weekly.avgWakeTime ? formatClock(weekly.avgWakeTime) : null,
    },
    {
      label: "平均効率",
      value: weekly.avgEfficiency !== null ? `${weekly.avgEfficiency}%` : null,
    },
    {
      label: "深い睡眠",
      value: weekly.avgDeepMinutes !== null ? `${Math.round(weekly.avgDeepMinutes)}分` : null,
    },
    {
      label: "レム睡眠",
      value: weekly.avgRemMinutes !== null ? `${Math.round(weekly.avgRemMinutes)}分` : null,
    },
    {
      label: "平均HRV",
      value: weekly.avgHrvMs !== null ? `${Math.round(weekly.avgHrvMs)}ms` : null,
    },
    {
      label: "安静時心拍",
      value: weekly.avgRestingHr !== null ? `${Math.round(weekly.avgRestingHr)}bpm` : null,
    },
  ];
  return (
    <section className={styles.weekly} aria-label="今週の睡眠">
      <div className={styles.weeklyHeadingRow}>
        <h3 className={styles.weeklyHeading}>今週の睡眠</h3>
        <p className={styles.weeklyPeriod}>
          {formatMonthDay(weekly.startDate)}〜{formatMonthDay(weekly.endDate)}・{weekly.days}日分
        </p>
      </div>
      <dl className={styles.weeklyStats}>
        {stats.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      {(weekly.longest || weekly.shortest) && (
        <p className={styles.weeklyExtremes}>
          {weekly.longest &&
            `最長 ${formatMonthDay(weekly.longest.date)}・${formatSleepMinutes(weekly.longest.minutes)}`}
          {weekly.longest && weekly.shortest && "　"}
          {weekly.shortest &&
            `最短 ${formatMonthDay(weekly.shortest.date)}・${formatSleepMinutes(weekly.shortest.minutes)}`}
        </p>
      )}
      <div className={styles.weeklyAnalysis}>
        {weekly.analysis.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </div>
    </section>
  );
}

function SleepSection({
  sleep,
  metrics,
  weekly,
  today,
}: {
  sleep: SleepNight | null;
  metrics: NightMetrics | null;
  weekly: WeeklySleep | null;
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

      <dl className={styles.stats}>
        <div>
          <dt>効率</dt>
          <dd>
            {efficiency !== null ? (
              <p className={styles.statValue}>
                {efficiency}
                <span className={styles.statUnit}>%</span>
              </p>
            ) : (
              <Missing />
            )}
          </dd>
        </div>
        <div>
          <dt>HRV</dt>
          <dd>
            <HrvValue hrv={metrics?.hrv ?? { kind: "missing" }} />
          </dd>
        </div>
        <div>
          <dt>安静時心拍</dt>
          <dd>
            {metrics?.restingHr != null ? (
              <p className={styles.statValue}>
                {metrics.restingHr}
                <span className={styles.statUnit}>bpm</span>
              </p>
            ) : (
              <Missing />
            )}
          </dd>
        </div>
      </dl>

      <StageGraph sleep={sleep} />
      {weekly && <WeeklySleepBlock weekly={weekly} />}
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
      <SleepSection
        sleep={data.sleep}
        metrics={data.metrics}
        weekly={data.weeklySleep}
        today={data.today}
      />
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
