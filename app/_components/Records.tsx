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
import {
  Alert,
  Badge,
  ColorSwatch,
  Group,
  Paper,
  ProgressRoot,
  ProgressSection,
  RingProgress,
  SimpleGrid,
  Title,
  Tooltip,
} from "@mantine/core";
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
  { key: "deep", label: "深い", color: "#2d3f63" },
  { key: "light", label: "浅い", color: "#7899b8" },
  { key: "rem", label: "レム", color: "#bdd2e4" },
] as const;

function StageBar({ stages }: { stages: NonNullable<SleepNight["stages"]> }) {
  const total = stages.light + stages.deep + stages.rem;
  return (
    <div className={styles.stages}>
      <ProgressRoot size={12} radius="xl" aria-label="睡眠ステージの比率">
        {STAGES.map(({ key, label, color }) => (
          <Tooltip key={key} label={`${label} ${stages[key]}分（${Math.round((stages[key] / total) * 100)}%）`}>
            <ProgressSection value={(stages[key] / total) * 100} color={color} />
          </Tooltip>
        ))}
      </ProgressRoot>
      <Group gap="lg" mt={12} className={styles.legend}>
        {STAGES.map(({ key, label, color }) => (
          <Group key={key} gap={6} wrap="nowrap">
            <ColorSwatch color={color} size={10} withShadow={false} />
            {label}
            <span className={styles.legendValue}>{stages[key]}分</span>
          </Group>
        ))}
      </Group>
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
    <div className={styles.weekly} aria-label="今週の睡眠">
      <p className={styles.weeklyPeriod}>
        {formatMonthDay(weekly.startDate)}〜{formatMonthDay(weekly.endDate)}・{weekly.days}日分の平均
      </p>
      <SimpleGrid cols={{ base: 2, xs: 4 }} spacing="xs" mt="sm">
        {stats.map(({ label, value }) => (
          <div key={label} className={styles.weeklyStat}>
            <span>{label}</span>
            <strong>{value ?? "—"}</strong>
          </div>
        ))}
      </SimpleGrid>
      {(weekly.longest || weekly.shortest) && (
        <Group gap="xs" mt="md">
          {weekly.longest && (
            <Badge variant="light" color="ink" radius="sm" size="lg" className={styles.badge}>
              最長 {formatMonthDay(weekly.longest.date)}・{formatSleepMinutes(weekly.longest.minutes)}
            </Badge>
          )}
          {weekly.shortest && (
            <Badge variant="light" color="clay" radius="sm" size="lg" className={styles.badge}>
              最短 {formatMonthDay(weekly.shortest.date)}・{formatSleepMinutes(weekly.shortest.minutes)}
            </Badge>
          )}
        </Group>
      )}
      <div className={styles.weeklyAnalysis}>
        {weekly.analysis.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </div>
    </div>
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
      <Paper component="section" className={styles.card} aria-label="睡眠">
        <Title order={2} className={styles.heading}>睡眠</Title>
        <p className={styles.empty}>睡眠の記録がまだありません</p>
      </Paper>
    );
  }
  const range = sleepRange(sleep);
  const efficiency =
    sleep.minutesAsleep !== null && sleep.minutesInSleepPeriod
      ? Math.round((sleep.minutesAsleep / sleep.minutesInSleepPeriod) * 100)
      : null;
  const spo2 = metrics?.spo2Avg ?? null;

  const header = (
    <div>
      <Title order={2} className={styles.heading}>睡眠</Title>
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
        <Alert variant="light" color="clay" radius="md" mt="md" role="note">
          SpO2 平均 {spo2.toFixed(1)}%（{SPO2_WARNING_BELOW}% 未満）
        </Alert>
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

      <div className={styles.graphPanel}>
        <p className={styles.panelLabel}>ステージの推移</p>
        <StageGraph sleep={sleep} />
      </div>
    </>
  );

  return (
    <Paper component="section" className={styles.card} aria-label="睡眠">
      <SleepTabs
        header={header}
        night={night}
        week={weekly ? <WeeklySleepBlock weekly={weekly} /> : null}
      />
    </Paper>
  );
}

function StepGoalRing({ steps }: { steps: number }) {
  const percent = Math.floor((steps * 100) / STEP_GOAL);
  return (
    <RingProgress
      size={128}
      thickness={9}
      roundCaps
      rootColor="#ecebe6"
      sections={[{ value: Math.min(percent, 100), color: steps >= STEP_GOAL ? "clay.6" : "ink.7" }]}
      label={
        <div className={styles.ringLabel}>
          <strong>{percent}</strong>
          <span>%</span>
        </div>
      }
      aria-label={`目標の${percent}%`}
    />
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
    <div className={styles.graphPanel}>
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
                      <Tooltip label={`${formatMonthDay(point.date)}（${weekdayLabel(point.date)}） ${point.steps.toLocaleString("ja-JP")}歩`}>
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
  const steps = walking.steps;
  return (
    <Paper component="section" className={styles.card} aria-label="歩行">
      <div className={styles.cardHeader}>
        <Title order={2} className={styles.heading}>歩行</Title>
        <Badge variant="outline" color="ink" radius="xl" size="sm" className={styles.badge}>
          昨日
        </Badge>
      </div>
      {steps !== null ? (
        <div className={styles.walkMain}>
          <StepGoalRing steps={steps} />
          <div>
            <p className={styles.steps}>
              {steps.toLocaleString("ja-JP")}
              <span className={styles.statUnit}>歩</span>
            </p>
            <p className={styles.stepsGoalNote}>
              目標 {STEP_GOAL.toLocaleString("ja-JP")}歩・
              {steps >= STEP_GOAL
                ? "達成"
                : `あと${(STEP_GOAL - steps).toLocaleString("ja-JP")}歩`}
            </p>
          </div>
        </div>
      ) : (
        <p className={styles.empty}>昨日の歩数記録なし</p>
      )}
      {hasWalks ? (
        <SimpleGrid cols={2} spacing="xs" mt="lg">
          {WALK_WINDOW_KEYS.map((key) => {
            const minutes = walking.minutes[key];
            return (
              <div key={key} className={styles.walkTile}>
                <span className={styles.walkLabel}>{WALK_WINDOWS[key].label}のウォーキング</span>
                {minutes !== null ? (
                  <p className={styles.walkValue}>
                    {Math.round(minutes)}
                    <span className={styles.statUnit}>分</span>
                  </p>
                ) : (
                  <Missing label="—" />
                )}
              </div>
            );
          })}
        </SimpleGrid>
      ) : (
        <p className={styles.empty}>昨日のウォーキング記録なし</p>
      )}
      <WeeklyStepsChart walking={walking} />
    </Paper>
  );
}

export function Records({ data }: { data: MorningData }) {
  if (data.kind === "unavailable") {
    return (
      <div className={styles.records}>
        <section className={styles.card}>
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
      <section className={styles.card} aria-busy>
        <h2 className={styles.heading}>睡眠</h2>
        <p className={styles.empty}>読み込み中…</p>
      </section>
    </div>
  );
}
