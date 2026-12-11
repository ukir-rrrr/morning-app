import { SPO2_WARNING_BELOW, STEP_GOAL, WALK_WINDOWS } from "@/lib/config";
import {
  WALK_WINDOW_KEYS,
  type MetricHistoryPoint,
  type MorningData,
  type NightMetrics,
  type SleepNight,
  type SleepStageType,
  type Walking,
  type WeeklySleep,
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
  const hourTicks: { ms: number; x: number; hour: number }[] = [];
  const HOUR = 3600000;
  for (let ms = Math.ceil(startMs / HOUR) * HOUR; ms < endMs; ms += HOUR) {
    const tickX = x(ms);
    // Keep clear of the start/end labels at the edges.
    if (tickX < STAGE_GRAPH_WIDTH * 0.1 || tickX > STAGE_GRAPH_WIDTH * 0.9) continue;
    const hour = userClock(new Date(ms)).hour;
    if (hour % 2 === 0) hourTicks.push({ ms, x: tickX, hour });
  }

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
          {hourTicks.map((tick) => (
            <line
              key={tick.ms}
              className={styles.stageHourLine}
              x1={tick.x}
              x2={tick.x}
              y1={4}
              y2={STAGE_GRAPH_HEIGHT - 4}
            />
          ))}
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
        {hourTicks.map((tick) => (
          <span
            key={tick.ms}
            className={styles.stageHour}
            style={{ left: `${(tick.x / STAGE_GRAPH_WIDTH) * 100}%` }}
          >
            {tick.hour}時
          </span>
        ))}
        <span>{formatClock(userClock(sleep.end))}</span>
      </div>
    </div>
  );
}

function average(values: readonly number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function signed(value: number, unit: string): string {
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  return `${sign}${Math.abs(rounded)}${unit}`;
}

function comparisonLine(
  baseline: number,
  current: number,
  unit: string,
  flatThreshold: number,
  diffUnit = unit,
): string {
  const diff = current - baseline;
  const relation = diff >= flatThreshold ? "高め" : diff <= -flatThreshold ? "低め" : "ほぼ平常";
  return `直近14日の平均${Math.round(baseline)}${unit}に対してこの記録は${Math.round(current)}${unit}で、差は${signed(diff, diffUnit)}で、${relation}です。`;
}

function positionLine(
  history: readonly MetricHistoryPoint[],
  current: number,
): string | null {
  const latest = history[history.length - 1]?.date;
  if (!latest) return null;
  const latestMs = Date.parse(`${latest}T00:00:00Z`);
  const recentPoints = history.filter(
    (point) => Math.round((latestMs - Date.parse(`${point.date}T00:00:00Z`)) / 86400000) <= 6,
  );
  if (recentPoints.length < 4) return null;
  const recent = recentPoints.map((point) => point.value);
  const max = Math.max(...recent);
  const min = Math.min(...recent);
  if (current === max && recent.filter((value) => value === max).length === 1) {
    return `直近7日の記録${recent.length}件の中では最も高い値です。`;
  }
  if (current === min && recent.filter((value) => value === min).length === 1) {
    return `直近7日の記録${recent.length}件の中では最も低い値です。`;
  }
  return null;
}

function trendLine(
  history: readonly MetricHistoryPoint[],
  unit: string,
  flatThreshold: number,
): string | null {
  const latest = history[history.length - 1]?.date;
  if (!latest) return null;
  const latestMs = Date.parse(`${latest}T00:00:00Z`);
  const recentPoints = history.filter(
    (point) => Math.round((latestMs - Date.parse(`${point.date}T00:00:00Z`)) / 86400000) <= 4,
  );
  if (recentPoints.length < 4) return null;
  const recent = recentPoints.map((point) => point.value);
  const first = average(recent.slice(0, 2));
  const last = average(recent.slice(-2));
  if (first === null || last === null) return null;
  const diff = last - first;
  const direction = Math.abs(diff) < flatThreshold ? "横ばい" : diff > 0 ? "上がり基調" : "下がり基調";
  const values = recent.map((value) => `${Math.round(value)}${unit}`).join(" → ");
  return `直近5日の記録${recent.length}件の値は${values}で、${direction}です。`;
}

function efficiencyExplanation(
  sleep: SleepNight,
  metrics: NightMetrics | null,
): MetricExplanation | null {
  const inBed = sleep.minutesInSleepPeriod;
  if (sleep.minutesAsleep === null || !inBed) return null;
  const asleep = sleep.minutesAsleep;
  const awake = sleep.minutesAwake ?? Math.max(inBed - asleep, 0);
  const efficiency = Math.round((asleep / inBed) * 100);
  const awakening =
    awake === 0
      ? "途中の覚醒はありませんでした"
      : awake <= 20
        ? `途中の覚醒は${awake}分だけでした`
        : `途中の覚醒は${awake}分ありました`;
  const daily = [`ベッドにいた${inBed}分のうち${asleep}分が睡眠で、${awakening}。`];
  const history = metrics?.efficiencyHistory ?? [];
  const previous = history.filter((point) => point.date !== sleep.date).map((point) => point.value);
  const baseline = average(previous);
  if (baseline !== null && previous.length >= 3) {
    daily.push(comparisonLine(baseline, efficiency, "%", 2, "ポイント"));
  }
  const position = positionLine(history, efficiency);
  if (position) daily.push(position);
  const trend = trendLine(history, "%", 2);
  if (trend) daily.push(trend);
  if (efficiency < 85 && awake >= 30) {
    daily.push(`この夜は効率が85%を下回り、中途覚醒は${awake}分でした。`);
  }
  return {
    meaning:
      "ベッドにいた時間のうち、実際に眠っていた割合です。高いほど床についてから眠りにつき、眠り続けられた読み方をします。一般には85%以上が目安とされます。",
    daily,
  };
}

function hrvExplanation(metrics: NightMetrics | null): MetricExplanation | null {
  const hrv = metrics?.hrv;
  if (!metrics || !hrv || hrv.kind === "missing") return null;
  const current = hrv.ms;
  const daily: string[] = [];
  if (hrv.kind === "absolute") {
    daily.push(`この記録は${Math.round(current)}msです。平常値は記録${hrv.samples}日分のため未算出です。`);
  } else {
    daily.push(comparisonLine(hrv.baselineMs, current, "ms", 3));
  }
  const position = positionLine(metrics.hrvHistory, current);
  if (position) daily.push(position);
  const trend = trendLine(metrics.hrvHistory, "ms", 2);
  if (trend) daily.push(trend);
  return {
    meaning:
      "心拍の間隔のゆらぎで、体の回復の目安とされます。同じ人の中では高めの日は回復寄り、低めの日は負担や疲労が残っている可能性として読まれます。一般的な数値は年齢や測り方で差が大きいため、ここでは自分の平常値との比較を中心に見ます。",
    daily,
  };
}

function restingHrExplanation(metrics: NightMetrics | null): MetricExplanation | null {
  if (metrics?.restingHr == null) return null;
  const value = metrics.restingHr;
  const baseline = metrics.restingHrBaseline;
  const daily: string[] = [];
  if (baseline.kind === "insufficient") {
    daily.push(`この記録は${value}bpmです。平常値は記録${baseline.samples}日分のため未算出です。`);
  } else {
    daily.push(comparisonLine(baseline.average, value, "bpm", 2));
  }
  const position = positionLine(metrics.restingHrHistory, value);
  if (position) daily.push(position);
  const trend = trendLine(metrics.restingHrHistory, "bpm", 1);
  if (trend) daily.push(trend);
  return {
    meaning:
      "眠っている間など、体が落ち着いているときの心拍数です。一般には成人で60〜100bpmが目安とされますが、個人差があります。同じ人の中では低めの日は心肺の負担が少ない読み方をされます。",
    daily,
  };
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
      <section className={`${styles.section} ${styles.night}`} aria-label="睡眠">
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
    <section className={`${styles.section} ${styles.night}`} aria-label="睡眠">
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
          efficiency: efficiencyExplanation(sleep, metrics),
          hrv: hrvExplanation(metrics),
          restingHr: restingHrExplanation(metrics),
        }}
      />

      <StageGraph sleep={sleep} />
      {weekly && <WeeklySleepBlock weekly={weekly} />}
    </section>
  );
}

function StepGoalProgress({ steps }: { steps: number | null }) {
  if (steps === null) return null;
  const percent = Math.floor((steps * 100) / STEP_GOAL);
  const width = Math.min((steps / STEP_GOAL) * 100, 100);
  return (
    <div className={styles.stepsGoal}>
      <div className={styles.stepsGoalBar} aria-hidden>
        <span style={{ width: `${width}%` }} />
      </div>
      <p className={styles.stepsGoalNote}>
        {`${percent}%（目標 ${STEP_GOAL.toLocaleString("ja-JP")}歩）・${
          steps >= STEP_GOAL
            ? "目標達成"
            : `あと${(STEP_GOAL - steps).toLocaleString("ja-JP")}歩`
        }`}
      </p>
    </div>
  );
}

function weekdayLabel(ymd: string): string {
  return ["日", "月", "火", "水", "木", "金", "土"][new Date(`${ymd}T00:00:00Z`).getUTCDay()];
}

function WeeklyStepsChart({ walking }: { walking: Walking }) {
  const values = walking.week.flatMap((point) => (point.steps === null ? [] : [point.steps]));
  const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const max = values.length ? Math.max(...values, 1) : 1;
  return (
    <div className={styles.stepsWeek}>
      <div className={styles.stepsWeekHeadingRow}>
        <h3 className={styles.stepsWeekHeading}>1週間の歩数</h3>
        {average !== null && (
          <p className={styles.stepsWeekAverage}>平均 {Math.round(average).toLocaleString("ja-JP")}歩</p>
        )}
      </div>
      {values.length ? (
        <>
          <div
            className={styles.stepsChart}
            role="img"
            aria-label={walking.week
              .map((point) => `${formatMonthDay(point.date)} ${point.steps === null ? "記録なし" : `${point.steps}歩`}`)
              .join("、")}
          >
            {average !== null && (
              <span
                className={styles.stepsAverageLine}
                style={{ bottom: `${Math.min((average / max) * 100, 100)}%` }}
              >
                <span>平均</span>
              </span>
            )}
            {walking.week.map((point) => {
              const height = point.steps !== null ? Math.max((point.steps / max) * 100, point.steps > 0 ? 3 : 0) : 0;
              const yesterday = point.date === walking.date;
              return (
                <div key={point.date} className={styles.stepsDay}>
                  {point.steps !== null && (
                    <>
                      <span className={styles.stepsBarValue} style={{ bottom: `calc(${height}% + 5px)` }}>
                        {point.steps.toLocaleString("ja-JP")}
                      </span>
                      <span
                        className={`${styles.stepsBar} ${yesterday ? styles.stepsBarYesterday : ""}`}
                        style={{ height: `${height}%` }}
                      />
                    </>
                  )}
                  <span className={`${styles.stepsDayLabel} ${yesterday ? styles.stepsDayLabelYesterday : ""}`}>
                    {weekdayLabel(point.date)}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <p className={styles.empty}>1週間の歩数記録なし</p>
      )}
    </div>
  );
}

function WalkSection({ walking }: { walking: Walking }) {
  const hasWalks = WALK_WINDOW_KEYS.some((key) => walking.minutes[key] !== null);
  return (
    <section className={`${styles.section} ${styles.walk}`} aria-label="歩行">
      <div className={styles.walkMain}>
        <h2 className={styles.heading}>
          歩行<span className={styles.headingSub}>昨日</span>
        </h2>
        {walking.steps !== null && (
          <p className={styles.steps}>
            {walking.steps.toLocaleString("ja-JP")}
            <span className={styles.statUnit}>歩</span>
          </p>
        )}
      </div>
      <StepGoalProgress steps={walking.steps} />
      {hasWalks ? (
        <ul className={styles.walkBreakdown}>
          {WALK_WINDOW_KEYS.map((key) => {
            const minutes = walking.minutes[key];
            return (
              <li key={key}>
                <span className={styles.walkLabel}>
                  {WALK_WINDOWS[key].label}のウォーキング
                </span>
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
      <WeeklyStepsChart walking={walking} />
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
      <section className={`${styles.section} ${styles.night}`} aria-busy>
        <h2 className={styles.heading}>睡眠</h2>
        <p className={styles.empty}>読み込み中…</p>
      </section>
    </div>
  );
}
