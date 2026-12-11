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
import { Tooltip } from "@mantine/core";
import MantineShell from "./MantineShell";
import SleepStats, { type MetricExplanation } from "./SleepStats";
import SleepTabs from "./SleepTabs";
import styles from "./Records.module.css";

function Missing({ label = "データなし" }: { label?: string }) {
  return <span className={styles.missing}>{label}</span>;
}

function sleepRange(sleep: SleepNight): string | null {
  if (!sleep.start || !sleep.end) return null;
  return `${formatClock(userClock(sleep.start))} – ${formatClock(userClock(sleep.end))}`;
}

function durationParts(minutes: number) {
  return { h: Math.floor(minutes / 60), m: Math.round(minutes % 60) };
}

const STAGES = [
  { key: "deep", label: "深い", className: styles.deep },
  { key: "light", label: "浅い", className: styles.light },
  { key: "rem", label: "レム", className: styles.rem },
] as const;

const STAGE_CLASS: Record<SleepStageType, string> = {
  AWAKE: styles.dialAwake,
  REM: styles.dialRem,
  LIGHT: styles.dialLight,
  DEEP: styles.dialDeep,
};

const STAGE_NAME: Record<SleepStageType, string> = {
  AWAKE: "覚醒",
  REM: "レム",
  LIGHT: "浅い",
  DEEP: "深い",
};

const DIAL_SIZE = 300;
const DIAL_CENTER = DIAL_SIZE / 2;
const DIAL_RADIUS = 118;

/** Angle on a 12-hour face, in radians, 12 o'clock at the top. */
function dialAngle(instant: Date): number {
  const { hour, minute } = userClock(instant);
  return (((hour % 12) * 60 + minute) / 720) * 2 * Math.PI - Math.PI / 2;
}

function polar(angle: number, radius: number) {
  return {
    x: DIAL_CENTER + Math.cos(angle) * radius,
    y: DIAL_CENTER + Math.sin(angle) * radius,
  };
}

function arcPath(from: number, to: number, radius: number): string {
  let sweep = to - from;
  if (sweep < 0) sweep += 2 * Math.PI;
  const start = polar(from, radius);
  const end = polar(from + sweep, radius);
  const large = sweep > Math.PI ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/** 12時間の文字盤に、寝ていた時間をステージ色の弧で描く。 */
function SleepDial({ sleep }: { sleep: SleepNight }) {
  const start = sleep.start;
  const end = sleep.end;
  // 12時間の文字盤なので、12時間以上の睡眠は弧が一周を超えて読めなくなる。
  // その夜は弧を描かず、中央の睡眠時間だけを出す。
  const spanOk =
    start !== null && end !== null && end > start && end.getTime() - start.getTime() < 12 * 3600000;
  const segments = spanOk
    ? sleep.stageSegments.filter((segment) => segment.end > start && segment.start < end)
    : [];
  const duration = sleep.minutesAsleep !== null ? durationParts(sleep.minutesAsleep) : null;
  const ticks = Array.from({ length: 60 }, (_, index) => index);

  return (
    <figure className={styles.dial}>
      <svg
        viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
        className={styles.dialSvg}
        role="img"
        aria-label={sleepRange(sleep) ?? "睡眠時間"}
      >
        {ticks.map((index) => {
          const angle = (index / 60) * 2 * Math.PI - Math.PI / 2;
          const major = index % 5 === 0;
          const outer = polar(angle, 142);
          const inner = polar(angle, major ? 134 : 138);
          return (
            <line
              key={index}
              className={major ? styles.dialTickMajor : styles.dialTick}
              x1={outer.x}
              y1={outer.y}
              x2={inner.x}
              y2={inner.y}
            />
          );
        })}
        <circle className={styles.dialTrack} cx={DIAL_CENTER} cy={DIAL_CENTER} r={DIAL_RADIUS} />
        {spanOk && segments.length === 0 && (
          <path className={`${styles.dialArc} ${styles.dialLight}`} d={arcPath(dialAngle(start), dialAngle(end), DIAL_RADIUS)} />
        )}
        {spanOk &&
          segments.map((segment) => {
            const from = segment.start < start ? start : segment.start;
            const to = segment.end > end ? end : segment.end;
            return (
              <Tooltip
                key={segment.start.toISOString()}
                label={`${STAGE_NAME[segment.type]}　${formatClock(userClock(from))}–${formatClock(userClock(to))}`}
              >
                <path
                  className={`${styles.dialArc} ${STAGE_CLASS[segment.type]}`}
                  d={arcPath(dialAngle(from), dialAngle(to), DIAL_RADIUS)}
                />
              </Tooltip>
            );
          })}
        {spanOk &&
          [start, end].map((instant, index) => {
            const point = polar(dialAngle(instant), DIAL_RADIUS);
            return (
              <circle
                key={index}
                className={index === 0 ? styles.dialMarkStart : styles.dialMarkEnd}
                cx={point.x}
                cy={point.y}
                r={index === 0 ? 5 : 6}
              />
            );
          })}
        {[12, 3, 6, 9].map((hour) => {
          const point = polar(((hour % 12) / 12) * 2 * Math.PI - Math.PI / 2, 98);
          return (
            <text key={hour} className={styles.dialNumeral} x={point.x} y={point.y}>
              {hour}
            </text>
          );
        })}
      </svg>
      <figcaption className={styles.dialCenter}>
        {duration ? (
          <p className={styles.hero}>
            {duration.h}
            <span className={styles.heroUnit}>時間</span>
            {duration.m}
            <span className={styles.heroUnit}>分</span>
          </p>
        ) : (
          <Missing label="睡眠時間なし" />
        )}
        {start && end && (
          <p className={styles.dialRange}>
            {formatClock(userClock(start))}
            <span aria-hidden> → </span>
            {formatClock(userClock(end))}
          </p>
        )}
      </figcaption>
    </figure>
  );
}

function StageBreakdown({ stages }: { stages: NonNullable<SleepNight["stages"]> }) {
  const total = stages.light + stages.deep + stages.rem;
  return (
    <ul className={styles.stageList} aria-label="睡眠ステージの内訳">
      {STAGES.map(({ key, label, className }) => (
        <li key={key}>
          <span className={styles.stageListLabel}>
            <span className={`${styles.dot} ${className}`} aria-hidden />
            {label}
          </span>
          <span className={styles.stageListValue}>
            {stages[key]}
            <span className={styles.statUnit}>分</span>
          </span>
          <span className={styles.stageListShare}>{Math.round((stages[key] / total) * 100)}%</span>
          <span className={styles.stageListBar} aria-hidden>
            <span className={className} style={{ width: `${(stages[key] / total) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const STAGE_DEPTH: Record<SleepStageType, number> = { AWAKE: 0, REM: 1, LIGHT: 2, DEEP: 3 };
const STAGE_DEPTH_LABELS = ["覚醒", "レム", "浅い", "深い"] as const;
const GRAPH_W = 640;
const GRAPH_H = 120;
const GRAPH_TOP = 10;
const GRAPH_STEP = 33;

/** 眠りの深さを下向きの地形として描くヒプノグラム。 */
function StageGraph({ sleep }: { sleep: SleepNight }) {
  if (!sleep.start || !sleep.end || sleep.stageSegments.length === 0) return null;
  const startMs = sleep.start.getTime();
  const endMs = sleep.end.getTime();
  if (endMs <= startMs) return null;
  const x = (time: number) => ((time - startMs) / (endMs - startMs)) * GRAPH_W;
  const y = (type: SleepStageType) => GRAPH_TOP + STAGE_DEPTH[type] * GRAPH_STEP;
  const segments = sleep.stageSegments.flatMap((segment) => {
    const from = Math.max(segment.start.getTime(), startMs);
    const to = Math.min(segment.end.getTime(), endMs);
    return to > from ? [{ type: segment.type, x1: x(from), x2: x(to) }] : [];
  });
  if (segments.length === 0) return null;
  const line = segments
    .map((segment, index) => `${index === 0 ? "M" : "L"} ${segment.x1.toFixed(1)} ${y(segment.type)} H ${segment.x2.toFixed(1)}`)
    .join(" ");
  const area = `${line} V ${GRAPH_TOP} H ${segments[0].x1.toFixed(1)} Z`;
  const hours: { ms: number; left: number; hour: number }[] = [];
  for (let ms = Math.ceil(startMs / 3600000) * 3600000; ms < endMs; ms += 3600000) {
    const left = (x(ms) / GRAPH_W) * 100;
    const hour = userClock(new Date(ms)).hour;
    if (left > 10 && left < 90 && hour % 2 === 0) hours.push({ ms, left, hour });
  }
  const gradientId = `depth-${sleep.date}`;

  return (
    <div className={styles.stageGraph}>
      <div className={styles.stageGraphBody}>
        <div className={styles.stageLabels}>
          {STAGE_DEPTH_LABELS.map((label, index) => (
            <span key={label} style={{ top: `${((GRAPH_TOP + index * GRAPH_STEP) / GRAPH_H) * 100}%` }}>
              {label}
            </span>
          ))}
        </div>
        <svg
          className={styles.stageGraphSvg}
          viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="睡眠ステージの推移"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#2d3f63" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#2d3f63" stopOpacity="0.32" />
            </linearGradient>
          </defs>
          {STAGE_DEPTH_LABELS.map((label, index) => (
            <line
              key={label}
              className={styles.stageGrid}
              x1={0}
              x2={GRAPH_W}
              y1={GRAPH_TOP + index * GRAPH_STEP}
              y2={GRAPH_TOP + index * GRAPH_STEP}
            />
          ))}
          {hours.map((tick) => (
            <line
              key={tick.ms}
              className={styles.stageHourLine}
              x1={(tick.left / 100) * GRAPH_W}
              x2={(tick.left / 100) * GRAPH_W}
              y1={0}
              y2={GRAPH_H}
            />
          ))}
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} className={styles.stageLine} />
          {segments
            .filter((segment) => segment.type === "AWAKE")
            .map((segment) => (
              <line
                key={segment.x1}
                className={styles.stageAwake}
                x1={segment.x1}
                x2={Math.max(segment.x2, segment.x1 + 2)}
                y1={GRAPH_TOP}
                y2={GRAPH_TOP}
              />
            ))}
        </svg>
      </div>
      <div className={styles.stageTimes}>
        <span>{formatClock(userClock(sleep.start))}</span>
        {hours.map((tick) => (
          <span key={tick.ms} className={styles.stageHour} style={{ left: `${tick.left}%` }}>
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
    <section className={`${styles.weekly} ${styles.block}`} aria-label="今週の睡眠">
      <div className={styles.weeklyHeadingRow}>
        <h3 className={styles.blockHeading}>今週の睡眠</h3>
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

  const header = (
    <div className={styles.headingGroup}>
      <h2 className={styles.heading}>睡眠</h2>
      <p className={styles.headingMeta}>
        {sleep.date !== today && (
          <span className={styles.stale}>{formatMonthDay(sleep.date)}の記録</span>
        )}
        {range ?? <Missing label="時刻なし" />}
      </p>
    </div>
  );

  const night = (
    <>
      <div className={styles.sleepTop}>
        <SleepDial sleep={sleep} />
        <div className={styles.sleepSide}>
          {sleep.stages ? (
            <StageBreakdown stages={sleep.stages} />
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
            trends={{
              efficiency: metrics?.efficiencyHistory.map((point) => point.value) ?? [],
              hrv: metrics?.hrvHistory.map((point) => point.value) ?? [],
              restingHr: metrics?.restingHrHistory.map((point) => point.value) ?? [],
            }}
          />
        </div>
      </div>

      <div className={styles.block}>
        <h3 className={styles.blockHeading}>眠りの深さ</h3>
        <StageGraph sleep={sleep} />
      </div>
    </>
  );

  return (
    <section className={styles.section} aria-label="睡眠">
      <SleepTabs
        header={header}
        night={night}
        week={weekly ? <WeeklySleepBlock weekly={weekly} /> : null}
      />
    </section>
  );
}

function StepGoalProgress({ steps }: { steps: number | null }) {
  if (steps === null) return null;
  const percent = Math.floor((steps * 100) / STEP_GOAL);
  const units = STEP_GOAL / 1000;
  return (
    <div className={styles.stepsGoal}>
      <div className={styles.ruler} aria-hidden>
        {Array.from({ length: units }, (_, index) => {
          const fill = Math.min(Math.max(steps / 1000 - index, 0), 1);
          return (
            <span key={index} className={styles.rulerCell}>
              <span style={{ width: `${fill * 100}%` }} />
            </span>
          );
        })}
      </div>
      <div className={styles.rulerScale} aria-hidden>
        <span>0</span>
        <span>{(STEP_GOAL / 2).toLocaleString("ja-JP")}</span>
        <span>{STEP_GOAL.toLocaleString("ja-JP")}</span>
      </div>
      <p className={styles.stepsGoalNote}>
        {`目標の${percent}%・${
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
  const max = values.length ? Math.max(...values, STEP_GOAL) : STEP_GOAL;
  return (
    <div className={styles.block}>
      <div className={styles.stepsWeekHeadingRow}>
        <h3 className={styles.blockHeading}>1週間の歩数</h3>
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
            <span className={styles.stepsGoalLine} style={{ bottom: `${(STEP_GOAL / max) * 100}%` }}>
              <span>目標</span>
            </span>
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
                      <Tooltip
                        label={`${formatMonthDay(point.date)}（${weekdayLabel(point.date)}）${point.steps.toLocaleString("ja-JP")}歩`}
                      >
                        <span
                          className={`${styles.stepsBar} ${yesterday ? styles.stepsBarYesterday : ""}`}
                          style={{ height: `${height}%` }}
                        />
                      </Tooltip>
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
        <div className={styles.headingRow}>
          <h2 className={styles.heading}>歩行</h2>
          <p className={styles.headingMeta}>昨日</p>
        </div>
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
                <span className={styles.walkLabel}>{WALK_WINDOWS[key].label}のウォーキング</span>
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
    <MantineShell>
      <div className={styles.records}>
        <SleepSection
          sleep={data.sleep}
          metrics={data.metrics}
          weekly={data.weeklySleep}
          today={data.today}
        />
        <WalkSection walking={data.walking} />
      </div>
    </MantineShell>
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
