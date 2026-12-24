import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
  Bar, ComposedChart,
  CartesianGrid,
  Cell,
  Customized,
  ErrorBar,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer, Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { buildXlsx, buildZip, type Sheet } from "./xlsx";
import { buildPzfx } from "./pzfx";
import { RELEASE_FILES } from "./releasePack";
import {
  descriptive,
  formatP,
  kruskalWallis,
  mannWhitney,
  oneWayAnova,
  stars,
  tukeyHsd,
  welchT,
} from "./stats";

const FIELDS = actionFields<typeof Actions>();

type Experiment = ApiResponse<typeof api, "listExperiments">["experiments"][number];
type Detail = ApiResponse<typeof api, "getExperiment">;
type Group = Detail["groups"][number];
type Mouse = Detail["mice"][number];
type Score = Detail["scores"][number];

/* ---------- DAI helpers (Cooper-style rubric) ---------- */

export function parseWeightBands(bands: string): [number, number, number, number, number] {
  const parsed = bands.split(",").map((v) => parseFloat(v.trim())).filter((v) => Number.isFinite(v));
  return parsed.length === 5
    ? (parsed as [number, number, number, number, number])
    : [1, 5, 10, 15, 20];
}

export function weightLossScore(lossPct: number, scale: number = 5, bands?: string): number {
  if (scale === 5) {
    const [b0, b1, b2, b3, b4] = parseWeightBands(bands ?? "1,5,10,15,20");
    if (lossPct < b0) return 0;
    if (lossPct <= b1) return 1;
    if (lossPct <= b2) return 2;
    if (lossPct <= b3) return 3;
    if (lossPct <= b4) return 4;
    return 5;
  }
  if (lossPct < 1) return 0;
  if (lossPct <= 5) return 1;
  if (lossPct <= 10) return 2;
  if (lossPct <= 20) return 3;
  return 4;
}

export function stoolOptions(scale: number): { value: number; label: string }[] {
  return scale === 5
    ? [
        { value: 0, label: "Normal" },
        { value: 1, label: "Soft" },
        { value: 2, label: "Loose" },
        { value: 3, label: "Very loose" },
        { value: 4, label: "Diarrhoea" },
        { value: 5, label: "Watery" },
      ]
    : [
        { value: 0, label: "Normal" },
        { value: 2, label: "Loose" },
        { value: 4, label: "Diarrhoea" },
      ];
}

export function bleedingOptions(scale: number): { value: number; label: string }[] {
  return scale === 5
    ? [
        { value: 0, label: "None" },
        { value: 1, label: "Trace" },
        { value: 2, label: "Occult +" },
        { value: 3, label: "Streaks" },
        { value: 4, label: "Gross" },
        { value: 5, label: "Gross+clots" },
      ]
    : [
        { value: 0, label: "None" },
        { value: 2, label: "Occult +" },
        { value: 4, label: "Gross" },
      ];
}

interface DaiResult {
  lossPct: number | null;
  weightPct: number | null;
  weightScore: number | null;
  daiSum: number | null;
  daiMean: number | null;
}

function computeDai(
  baseline: number | null,
  weight: number | null,
  stool: number | null,
  bleeding: number | null,
  scale: number = 5,
  bands?: string,
): DaiResult {
  let lossPct: number | null = null;
  let weightPct: number | null = null;
  let wScore: number | null = null;
  if (baseline && weight !== null) {
    weightPct = (weight / baseline) * 100;
    lossPct = 100 - weightPct;
    wScore = weightLossScore(lossPct, scale, bands);
  }
  const daiSum =
    wScore !== null && stool !== null && bleeding !== null ? wScore + stool + bleeding : null;
  return {
    lossPct,
    weightPct,
    weightScore: wScore,
    daiSum,
    daiMean: daiSum !== null ? daiSum / 3 : null,
  };
}

/**
 * Baseline actually used for weight-loss % / DAI / graphs. If the user never
 * tapped "Set baseline", the first entered weight is used automatically as
 * the baseline reference — otherwise every % and DAI value is null and the
 * graphs look blank even though data was entered.
 */
function effectiveBaseline(
  baselineWeightG: number | null,
  scores: { day: number; weightG: number | null }[],
): { weight: number; auto: boolean; day: number | null } | null {
  if (baselineWeightG) return { weight: baselineWeightG, auto: false, day: null };
  const first = [...scores]
    .filter((s) => s.weightG !== null && s.weightG > 0)
    .sort((a, b) => a.day - b.day)[0];
  return first && first.weightG !== null
    ? { weight: first.weightG, auto: true, day: first.day }
    : null;
}

function fmt(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return n.toFixed(digits);
}

function meanSem(values: number[]): { mean: number; sem: number; n: number } | null {
  if (!values.length) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (values.length === 1) return { mean, sem: 0, n: 1 };
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return { mean, sem: Math.sqrt(variance) / Math.sqrt(values.length), n: values.length };
}

export function ageWeeksAt(dob: string, onDate?: string): number | null {
  if (!dob) return null;
  const birth = new Date(`${dob}T00:00:00`);
  const on = onDate ? new Date(`${onDate}T00:00:00`) : new Date();
  if (Number.isNaN(birth.getTime()) || Number.isNaN(on.getTime())) return null;
  return Math.round(((on.getTime() - birth.getTime()) / (7 * 24 * 60 * 60 * 1000)) * 10) / 10;
}

export interface TimelineExp {
  model: string;
  durationDays: number;
  cycles: number;
  recoveryDays: number;
  postRecoveryDays?: number;
}

/**
 * Last day index of the timeline (Day 0 is always the first column).
 * DSS colitis only: Day 0 baseline, DSS for durationDays, then optional
 * water recovery. AOM-DSS: Day 0 = AOM injection, then DSS cycles with
 * water recovery between, and the final day is harvest.
 */
export function totalTimelineDays(exp: TimelineExp): number {
  if (exp.model === "AOM-DSS") {
    return exp.cycles * exp.durationDays + (exp.cycles - 1) * exp.recoveryDays + 1;
  }
  return exp.durationDays + (exp.postRecoveryDays ?? 0);
}

export type DayPhase = "baseline" | "aom" | "dss" | "water" | "harvest";

export function phaseForDay(exp: TimelineExp, day: number): { phase: DayPhase; label: string } {
  const total = totalTimelineDays(exp);
  if (exp.model === "AOM-DSS") {
    if (day === 0) return { phase: "aom", label: "AOM injection" };
    if (day >= total) return { phase: "harvest", label: "Harvest" };
    const d = day - 1;
    const cycleLen = exp.durationDays + exp.recoveryDays;
    const cycle = Math.floor(d / cycleLen) + 1;
    const inCycle = d % cycleLen;
    return inCycle < exp.durationDays
      ? { phase: "dss", label: `DSS cycle ${cycle}` }
      : { phase: "water", label: `Water recovery ${cycle}` };
  }
  if (day === 0) return { phase: "baseline", label: "Baseline" };
  if (day <= exp.durationDays) return { phase: "dss", label: "DSS" };
  return { phase: "water", label: "Water recovery" };
}

function download(filename: string, content: string, type = "text/plain") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- Small UI pieces ---------- */

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
        {label}
      </span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-[var(--dim)]">{hint}</span> : null}
    </label>
  );
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const savedTime = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const btnPrimary =
  "rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50";
const btnGhost =
  "rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium text-[var(--text)] disabled:opacity-50";


export function RubricTable({ compact = false, scale = 5, bands }: { compact?: boolean; scale?: number; bands?: string }) {
  const rows: [string, string, string, string][] =
    scale === 5
      ? (() => {
          const [b0, b1, b2, b3, b4] = parseWeightBands(bands ?? "1,5,10,15,20");
          return [
            ["0", `None / gain (<${b0}% loss)`, "Normal, formed pellets", "None"],
            ["1", `${b0}–${b1}% loss`, "Soft pellets", "Trace occult blood"],
            ["2", `${b1}–${b2}% loss`, "Loose stools", "Occult blood (Hemoccult +)"],
            ["3", `${b2}–${b3}% loss`, "Very loose stools", "Visible blood streaks"],
            ["4", `${b3}–${b4}% loss`, "Diarrhoea", "Gross bleeding"],
            ["5", `>${b4}% loss`, "Watery diarrhoea", "Gross bleeding with clots"],
          ] as [string, string, string, string][];
        })()
      : [
          ["0", "None / gain (<1% loss)", "Normal, formed pellets", "None"],
          ["1", "1–5% loss", "—", "—"],
          ["2", "5–10% loss", "Loose stools", "Occult blood (Hemoccult +)"],
          ["3", "10–20% loss", "—", "—"],
          ["4", ">20% loss", "Diarrhoea", "Gross bleeding"],
        ];
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left">
              <th className="py-2 pr-3 font-semibold">Score</th>
              <th className="py-2 pr-3 font-semibold">Weight loss</th>
              <th className="py-2 pr-3 font-semibold">Stool consistency</th>
              <th className="py-2 font-semibold">Bleeding</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]} className="border-b border-[var(--border)] last:border-0">
                <td className="font-mono-num py-2 pr-3 font-semibold">{r[0]}</td>
                <td className="py-2 pr-3">{r[1]}</td>
                <td className="py-2 pr-3">{r[2]}</td>
                <td className="py-2">{r[3]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!compact && (
        <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
          Disease Activity Index (DAI): each component is scored 0–{scale} (choose 0–4 Cooper-style
          or 0–5 per experiment), then combined either as a sum (0–{scale * 3}) or as their mean
          (0–{scale}) — ColitisLab stores both and
          lets you choose which to graph. Rubrics vary between labs and protocols; check this
          against your approved animal protocol and your lab's SOP before scoring, and record any
          deviation in the experiment notes.
        </p>
      )}
      {!compact && (
        <div className="mt-4">
          <FormulasBox />
        </div>
      )}
    </div>
  );
}

export function FormulasBox() {
  const formulas: [string, string][] = [
    ["Weight loss %", "(baseline weight − today's weight) ÷ baseline weight × 100"],
    ["Weight (% of baseline)", "today's weight ÷ baseline weight × 100  (= 100 − weight loss %)"],
    ["Weight score (0–4 scale)", "0: <1% loss · 1: 1–5% · 2: 5–10% · 3: 10–20% · 4: >20% loss"],
    ["Weight score (0–5 scale)", "0: <1% loss · 1: 1–5% · 2: 5–10% · 3: 10–15% · 4: 15–20% · 5: >20% loss"],
    ["DAI (your rubric)", "DAI = (weight loss score + blood in stool score + stool consistency score) ÷ 3"],
    ["DAI range", "Each component 0–5 daily, so DAI ranges 0–5. CSV also exports the three components and their sum (0–15)."],
    ["Group mean", "sum of mouse values in the group that day ÷ number of mice scored (n)"],
    ["SEM", "standard deviation ÷ √n — error bars on graphs are mean ± SEM"],
    ["Statistics (exploratory)", "2 groups: Welch's unpaired t-test + Mann–Whitney U. More than 2 groups: one-way ANOVA + Tukey HSD pairwise + Kruskal–Wallis. Exact p-values with stars (* <0.05, ** <0.01, *** <0.001, **** <0.0001, ns). On the weight loss and DAI line graphs, each line's final point carries its endpoint significance label as in published colitis figures (stars if significant vs Control, ns if not significant vs Control), the big box at the top right of the graph gives the endpoint value vs Control for every group, and the small stars at the top give every day. Use 'Show significance as' to switch between stars, p-value, or both; exact p-values for a chosen day are also in the panel under each graph. The final picture compares every group with Control only, on the latest scored day: brackets with significance on the graph itself, mean ± SEM and n under each group, and a values table with the difference vs Control. Per-day tests are uncorrected for multiple comparisons; AUC compares the whole time course with one value per mouse. Confirm publication analysis (repeated-measures two-way ANOVA / mixed model) in GraphPad Prism or R — the Prism-ready CSV pastes straight into Prism."],
    ["DSS solution", "% w/v × 10 = grams of DSS per litre (e.g. 2.5% = 25 g/L; 250 ml bottle = 6.25 g)"],
    ["Approx. DSS dose", "% w/v × 10 (mg/ml) × water intake (ml/mouse/day) = mg DSS per mouse per day"],
  ];
  return (
    <div className="rounded-xl bg-[var(--surface-alt)] p-4">
      <h3 className="font-display text-lg font-semibold">How every number is calculated</h3>
      <dl className="mt-2 space-y-2 text-sm">
        {formulas.map(([term, formula]) => (
          <div key={term} className="grid gap-0.5 sm:grid-cols-[180px_1fr]">
            <dt className="font-semibold">{term}</dt>
            <dd className="font-mono-num text-[13px] leading-relaxed">{formula}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-[var(--dim)]">
        Worked example: baseline 20.0 g, today 17.0 g → weight loss = (20 − 17) ÷ 20 × 100 = 15%
        → weight score 3. With blood score 2 and stool score 2, DAI = (3 + 2 + 2) ÷ 3 = 2.33.
      </p>
    </div>
  );
}

export function HowToGuide() {
  const steps: [string, string][] = [
    ["1 · Create the experiment", "Tap “+ New experiment”. Give it a unique name (e.g. “DSS + IL-22-Fc, cohort 3”), choose the model (DSS, TNBS or adoptive transfer), strain, sex, age and Day 0 date. Every experiment is fully separate — its own groups, mice, cages, scores, graphs and exports never mix with another experiment."],
    ["2 · One sex per experiment, grouped into cages", "One experiment = either male OR female mice only, never mixed. Choose the sex at setup; every cage in that experiment is that sex (Cage 1F.1, 2F.1… or Cage 1M.1, 2M.1…). Define each group with its treatment and mouse number — for example Control (water), DSS + vehicle, DSS + treatment, n = 5–10 each. Mice get IDs M01, M02, …; tap the Mouse ID in the Daily Sheet (or under Setup → Mice & endpoint) to change it to the ear-tag / tail-mark ID used in the animal facility, so you know exactly which mouse in the cage you are holding."],
    ["3 · Randomise and blind", "With randomisation on, mice are shuffled across groups and each group gets a shuffled blinding code (A, B, C…). Scoring screens then show only codes, so the person scoring doesn't know the treatment. Unblind with the toggle at the top of the experiment when scoring is finished; the full key is under “Setup”."],
    ["4 · Two modes: DSS only or AOM-DSS", "Choose at creation. DSS colitis only = ONE cycle: Day 0 baseline weighing, DSS for your days (editable % and days under Setup), optional water recovery, daily DAI, endpoint colon/histology. AOM-DSS colon cancer = Day 0 AOM injection (dose calculator under Setup: weight → µL from mg/kg and mg/ml, plus extra µL), then multiple DSS cycles with water recovery between — the Daily Sheet shows a DSS/water banner above the day columns all the way to harvest. AOM-DSS keeps two baselines (AOM-day weight and DSS Day 1 weight) and % change from both; genotype is free text per mouse and mixed genotypes can share a cage; mark a mouse dead with the small “† dead?” option inside its day cell and survival is counted; endpoint adds tumour count and largest tumour size. Tabs are simple: Setup | Daily Sheet | Graphs & Stats | Export."],
    ["5 · Prepare DSS with the calculator", "Open “DSS calculator” (or “Setup” inside the experiment): enter % w/v, DSS grade/MW, mice per cage, cage number, water intake and days. It tells you grams per bottle, total grams to weigh, and the fresh-solution schedule."],
    ["6 · Score daily at the cage side", "Open the experiment → “Daily Sheet”. It is an Excel-like sheet: one row per mouse (Mouse ID, cage, group/blind code, baseline — Mouse ID column stays frozen) and one column per day (Day 0, 1, 2 …), scrolling sideways for later days. Type each weight straight into its cell; weight-loss % and DAI show under the weight, so you can track one mouse across its whole row. Under the weight in the same cell, pick S (stool consistency) and B (blood) — DAI calculates itself right there, no separate panel. Enter/↓ moves to the next mouse, Tab to the next day. Any mouse reaching your humane-endpoint threshold is flagged red. Everything saves automatically as you type — watch for “Saved ✓” with the time at the bottom; there is no Save button to forget. Cage labels are free text: tap a cage label in the sheet to type whatever label your animal facility uses, or rename a whole cage from the cage view. On Day 0, set each weight as the baseline."],
    ["7 · Endpoint, graphs, statistics and export", "At endpoint, enter colon length, histology and tumour count/size under Setup → “Mice & endpoint”. “Graphs & Stats” shows Day 0 to the last day curves by group — body weight % of baseline, weight loss % and DAI (mean ± SEM, optional individual mice), with the endpoint significance label beside each line's final point (stars vs Control, ns = not significant vs Control), a big endpoint box at the top right of each graph, and stars/ns for every day at the top — then the final picture: every group compared with Control on the latest scored day (weight loss % and DAI), significance brackets on the graph itself (stars, p-value, or both — your choice) and a values table (mean ± SEM, difference vs Control, exact p) — plus colon-length and histology bar/dot plots, downloadable as SVG or PNG. The Statistics panel gives n, mean, SD, SEM and median per group with Welch t-test / Mann–Whitney (2 groups) or one-way ANOVA + Tukey HSD / Kruskal–Wallis (more groups), exact p-values and stars, a per-day table, whole-course AUC comparison, a Statistics CSV and a Prism-ready CSV to paste into GraphPad Prism. Statistics are exploratory — confirm the final repeated-measures analysis in Prism/R before publication. “Export” gives a true GraphPad Prism file (.pzfx, opens directly in Prism 9/10), Excel/CSV copies, graphs, and a copyable ARRIVE-style methods paragraph."],
    ["Running several experiments", "The Experiments list shows every study with its ID (EXP-001, EXP-002…), model, start date and status. Search by name or filter by status/model. Use “Clone as template” to start the next cohort with the same groups and settings (fresh randomisation and codes, no old data), and mark finished studies completed or archived so the active list stays clean."],
  ];
  return (
    <div>
      <ol className="space-y-4">
        {steps.map(([title, body]) => (
          <li key={title}>
            <h3 className="font-display text-lg font-semibold">{title}</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{body}</p>
          </li>
        ))}
      </ol>
      <div className="mt-6 rounded-xl bg-[var(--warn-bg)] p-4">
        <h3 className="font-display text-lg font-semibold">What ColitisLab needs from you to match your lab exactly</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed">
          <li>Your exact 0–5 rubric: the weight-loss % bands, and what stool scores 1–5 and bleeding scores 1–5 mean in your lab (the defaults here are a starting point — change them in settings).</li>
          <li>Humane endpoint is set to your rule: alert at 20% weight loss, experiment must stop at 25% (alert threshold editable 20–25% in settings). Add any other endpoint signs you score.</li>
          <li>Typical DSS % and days for your strain/sex, and how often you replace DSS bottles.</li>
          <li>Your histology scoring scale, if you want it named in the tool and methods paragraph.</li>
        </ul>
      </div>
      <div className="mt-6">
        <FormulasBox />
      </div>
    </div>
  );
}

/* ---------- DSS calculator ---------- */

export function DssCalculator({
  initialPercent = 2.5,
  initialGrade = "36–50 kDa",
  initialDays = 7,
  initialFresh = 2,
  onApply,
}: {
  initialPercent?: number;
  initialGrade?: string;
  initialDays?: number;
  initialFresh?: number;
  onApply?: (v: { percent: number; grade: string; days: number; fresh: number }) => void;
}) {
  const [percent, setPercent] = useState(String(initialPercent));
  const [grade, setGrade] = useState(initialGrade);
  const [micePerCage, setMicePerCage] = useState("5");
  const [cages, setCages] = useState("4");
  const [intake, setIntake] = useState("5");
  const [days, setDays] = useState(String(initialDays));
  const [fresh, setFresh] = useState(String(initialFresh));
  const [bottleMl, setBottleMl] = useState("250");
  const [overage, setOverage] = useState("20");

  const p = parseFloat(percent) || 0;
  const mpc = parseFloat(micePerCage) || 0;
  const nc = parseFloat(cages) || 0;
  const intakeMl = parseFloat(intake) || 0;
  const d = Math.max(0, Math.round(parseFloat(days) || 0));
  const freshEvery = Math.max(1, Math.round(parseFloat(fresh) || 1));
  const bottle = parseFloat(bottleMl) || 0;
  const over = (parseFloat(overage) || 0) / 100;

  const mice = mpc * nc;
  const dailyVolumeMl = mice * intakeMl;
  const totalVolumeMl = dailyVolumeMl * d * (1 + over);
  const gramsPerLitre = p * 10;
  const totalGrams = (totalVolumeMl / 1000) * gramsPerLitre;
  const gramsPerBottle = (bottle / 1000) * gramsPerLitre;
  const doseMgPerMouseDay = p * 10 * intakeMl;
  const preparations: { day: number; volumeMl: number; grams: number }[] = [];
  for (let start = 0; start < d; start += freshEvery) {
    const span = Math.min(freshEvery, d - start);
    const vol = dailyVolumeMl * span * (1 + over);
    preparations.push({ day: start, volumeMl: vol, grams: (vol / 1000) * gramsPerLitre });
  }

  const num = (
    label: string,
    value: string,
    set: (v: string) => void,
    hint?: string,
  ) => (
    <Field label={label} hint={hint}>
      <input
        aria-label={label}
        className={`${inputCls} font-mono-num`}
        inputMode="decimal"
        value={value}
        onChange={(e) => set(e.target.value)}
       
      />
    </Field>
  );

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {num("DSS concentration (% w/v)", percent, setPercent)}
        <Field label="DSS grade / MW">
          <select
            aria-label="DSS grade / MW"
            className={inputCls}
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
          >
            <option>36–50 kDa</option>
            <option>40 kDa</option>
            <option>25 kDa</option>
            <option>5 kDa</option>
            <option>Other (note in experiment)</option>
          </select>
        </Field>
        {num("Mice per cage", micePerCage, setMicePerCage)}
        {num("Number of DSS cages", cages, setCages)}
        {num("Water intake (ml/mouse/day)", intake, setIntake, "Typical adult mouse ≈ 4–7 ml/day.")}
        {num("Days on DSS", days, setDays)}
        {num("Fresh solution every (days)", fresh, setFresh)}
        {num("Bottle volume (ml)", bottleMl, setBottleMl)}
        {num("Overage (%)", overage, setOverage, "Extra for spillage & bottle changes.")}
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          [`${fmt(gramsPerLitre, 1)} g`, "DSS per litre"],
          [`${fmt(gramsPerBottle, 2)} g`, `per ${fmt(bottle, 0)} ml bottle`],
          [`${fmt(totalVolumeMl / 1000, 2)} L`, `total volume (${fmt(mice, 0)} mice, ${d} days)`],
          [`${fmt(totalGrams, 1)} g`, "total DSS to order / weigh"],
        ].map(([big, small]) => (
          <div
            key={small}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3"
          >
            <div className="font-display text-2xl font-semibold">{big}</div>
            <div className="text-xs text-[var(--dim)]">{small}</div>
          </div>
        ))}
      </div>

      <p className="mt-4 text-sm text-[var(--dim)]">
        At {fmt(intakeMl, 1)} ml/day intake, each mouse drinks roughly{" "}
        <span className="font-mono-num font-semibold text-[var(--text)]">
          {fmt(doseMgPerMouseDay, 0)} mg DSS/day
        </span>
        . Actual intake varies with strain, sex, temperature and disease severity — weigh bottles
        if dose matters for your readout.
      </p>

      {preparations.length > 0 && (
        <div className="mt-5">
          <h3 className="font-display text-lg font-semibold">Fresh-solution schedule</h3>
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {preparations.map((prep) => (
              <li key={prep.day} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                <span className="font-mono-num font-semibold">Day {prep.day}</span>
                <span>
                  Prepare{" "}
                  <span className="font-mono-num font-semibold">{fmt(prep.volumeMl, 0)} ml</span>{" "}
                  — dissolve{" "}
                  <span className="font-mono-num font-semibold">{fmt(prep.grams, 2)} g</span> DSS
                  ({grade}) in drinking water.
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-[var(--dim)]">
            Dissolve fully (stirring, gentle warmth if your SOP allows), protect from prolonged
            light, and replace bottles on this schedule even if solution remains.
          </p>
        </div>
      )}

      {onApply && (
        <button
          type="button"
          className={`${btnPrimary} mt-5`}
          onClick={() => onApply({ percent: p, grade, days: d, fresh: freshEvery })}
        >
          Apply these settings to the experiment
        </button>
      )}
    </div>
  );
}

/* ---------- New experiment ---------- */

interface GroupDraft {
  name: string;
  treatment: string;
  nMice: string;
}

function NewExperimentForm({ onCreated, onCancel }: { onCreated: (id: number) => void; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [model, setModel] = useState<"DSS" | "AOM-DSS" | "TNBS" | "Adoptive transfer" | "Other">("DSS");
  const [strain, setStrain] = useState("C57BL/6J");
  const [sex, setSex] = useState<"Female" | "Male">("Female");
  const [cycles, setCycles] = useState("3");
  const [recoveryDays, setRecoveryDays] = useState("14");
  const [postRecoveryDays, setPostRecoveryDays] = useState("0");
  const [aomDate, setAomDate] = useState("");
  const [aomDoseMgKg, setAomDoseMgKg] = useState("10");
  const [aomConcMgMl, setAomConcMgMl] = useState("2");
  const [aomExtraUl, setAomExtraUl] = useState("0");
  const [genotype, setGenotype] = useState("");
  const [ageWeeks, setAgeWeeks] = useState("8");
  const [dssPercent, setDssPercent] = useState("3");
  const [dssGrade, setDssGrade] = useState("36–50 kDa");
  const [dssSupplier, setDssSupplier] = useState("");
  const [startDate, setStartDate] = useState("");
  const [cohortDob, setCohortDob] = useState("");
  const [durationDays, setDurationDays] = useState("7");
  const [freshEveryDays, setFreshEveryDays] = useState("2");
  const [humaneThreshold, setHumaneThreshold] = useState("20");
  const [daiMode, setDaiMode] = useState<"sum" | "mean">("mean");
  const [daiScale, setDaiScale] = useState<4 | 5>(5);
  const [micePerCage, setMicePerCage] = useState("5");
  const [randomise, setRandomise] = useState(true);
  const [groups, setGroups] = useState<GroupDraft[]>([
    { name: "Control", treatment: "Drinking water only", nMice: "8" },
    { name: "DSS + vehicle", treatment: "DSS in drinking water + vehicle", nMice: "8" },
    { name: "DSS + treatment", treatment: "DSS in drinking water + test treatment", nMice: "8" },
  ]);
  const [error, setError] = useState("");

  const create = useMutation({
    mutationFn: () =>
      api.createExperiment({
        name: name.trim(),
        model,
        cohortDob,
        cycles: parseInt(cycles, 10) || 1,
        recoveryDays: parseInt(recoveryDays, 10) || 14,
        postRecoveryDays: parseInt(postRecoveryDays, 10) || 0,
        aomDate,
        aomDoseMgKg: parseFloat(aomDoseMgKg) || 10,
        aomConcMgMl: parseFloat(aomConcMgMl) || 2,
        aomExtraUl: parseFloat(aomExtraUl) || 0,
        genotype,
        strain,
        sex,
        ageWeeks: ageWeeks ? parseFloat(ageWeeks) : null,
        dssPercent: parseFloat(dssPercent) || 0,
        dssGrade,
        dssSupplier,
        startDate,
        durationDays: parseInt(durationDays, 10) || 7,
        freshEveryDays: parseInt(freshEveryDays, 10) || 2,
        humaneThreshold: parseFloat(humaneThreshold) || 20,
        daiMode,
        daiScale,
        micePerCage: parseInt(micePerCage, 10) || 5,
        randomise,
        groups: groups.map((g) => ({
          name: g.name.trim(),
          treatment: g.treatment,
          nFemale: 0,
          nMale: 0,
          nMice: parseInt(g.nMice, 10) || 0,
        })),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      onCreated(res.id);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Could not create the experiment."),
  });

  const submit = () => {
    if (!name.trim()) {
      setError("Give the experiment a name first.");
      return;
    }
    if (groups.some((g) => !g.name.trim() || (parseInt(g.nMice, 10) || 0) <= 0)) {
      setError("Every group needs a name and at least one mouse.");
      return;
    }
    setError("");
    create.mutate();
  };

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <h2 className="font-display text-2xl font-semibold">New experiment</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Mice are labelled M01, M02, … and, if you randomise, shuffled across groups. Each group
        also gets a shuffled blinding code (A, B, C…) so daily scoring can be done blind.
      </p>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Experiment name">
            <input
              aria-label="Experiment name"
              {...FIELDS.createExperiment.name}
              className={inputCls}
              placeholder="e.g. DSS + IL-22-Fc, cohort 3"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <span className="mb-1 block text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
            Experiment mode — choose one
          </span>
          <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Experiment mode">
            <button
              type="button"
              aria-label="Mode: DSS colitis only, single cycle"
              aria-pressed={model === "DSS"}
              onClick={() => setModel("DSS")}
              className={`rounded-xl border p-3 text-left ${
                model === "DSS"
                  ? "border-[var(--accent)] bg-[var(--surface-alt)] shadow-[inset_0_0_0_1px_var(--accent)]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <span className="font-display block text-lg font-semibold">1 · DSS colitis only</span>
              <span className="mt-0.5 block text-sm text-[var(--dim)]">
                Single DSS cycle, short timeline. Day 0 baseline, daily DAI, optional water
                recovery, endpoint colon length + histology.
              </span>
            </button>
            <button
              type="button"
              aria-label="Mode: AOM-DSS colon cancer, multiple cycles"
              aria-pressed={model === "AOM-DSS"}
              onClick={() => setModel("AOM-DSS")}
              className={`rounded-xl border p-3 text-left ${
                model === "AOM-DSS"
                  ? "border-[var(--accent)] bg-[var(--surface-alt)] shadow-[inset_0_0_0_1px_var(--accent)]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <span className="font-display block text-lg font-semibold">2 · AOM-DSS colon cancer</span>
              <span className="mt-0.5 block text-sm text-[var(--dim)]">
                AOM injection (Day 0, dose calculator), then multiple DSS cycles with water
                recovery between, long timeline to harvest, tumour number/size at endpoint.
              </span>
            </button>
          </div>
          <label className="mt-2 block text-sm text-[var(--dim)]">
            Other model instead?{" "}
            <select
              aria-label="Other model"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
              value={model === "DSS" || model === "AOM-DSS" ? "" : model}
              onChange={(e) => {
                if (e.target.value) setModel(e.target.value as typeof model);
              }}
            >
              <option value="">No — DSS or AOM-DSS above</option>
              <option value="TNBS">TNBS</option>
              <option value="Adoptive transfer">Adoptive transfer</option>
              <option value="Other">Other</option>
            </select>
          </label>
        </div>
        <Field label="Strain">
          <input aria-label="Strain" {...FIELDS.createExperiment.strain} className={inputCls} value={strain} onChange={(e) => setStrain(e.target.value)} />
        </Field>
        <Field label="Sex (one sex per experiment)" hint="Either all female or all male — never mixed.">
          <select aria-label="Sex" className={inputCls} value={sex} onChange={(e) => setSex(e.target.value as "Female" | "Male")}>
            <option value="Female">♀ Female only</option>
            <option value="Male">♂ Male only</option>
          </select>
        </Field>
        <Field
          label={model === "AOM-DSS" ? "Start date (Day 0 = AOM injection)" : "Start date (Day 0 baseline)"}
          hint={model === "AOM-DSS" ? "DSS cycle 1 starts Day 1." : undefined}
        >
          <input aria-label="Start date" type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <Field
          label="Genotype (whole cohort, free text)"
          hint="e.g. WT, HET, KO — or leave blank and fill per mouse later. Mixed genotypes in one cage are allowed."
        >
          <input aria-label="Genotype for whole cohort" {...FIELDS.createExperiment.genotype} className={inputCls} placeholder="WT / HET / KO / …" value={genotype} onChange={(e) => setGenotype(e.target.value)} />
        </Field>
        {model === "AOM-DSS" && (
          <>
            <Field label="AOM injection date" hint="If different from Day 0 start date.">
              <input aria-label="AOM injection date" type="date" className={inputCls} value={aomDate} onChange={(e) => setAomDate(e.target.value)} />
            </Field>
            <Field label="AOM dose (mg/kg)" hint="Editable — confirm against your protocol.">
              <input aria-label="AOM dose in mg per kg" {...FIELDS.createExperiment.aomDoseMgKg} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomDoseMgKg} onChange={(e) => setAomDoseMgKg(e.target.value)} />
            </Field>
            <Field label="AOM working concentration (mg/ml)">
              <input aria-label="AOM concentration in mg per ml" {...FIELDS.createExperiment.aomConcMgMl} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomConcMgMl} onChange={(e) => setAomConcMgMl(e.target.value)} />
            </Field>
            <Field label="Extra volume per injection (µL)" hint="Added to each calculated volume, if your protocol does that.">
              <input aria-label="Extra AOM volume in microlitres" {...FIELDS.createExperiment.aomExtraUl} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomExtraUl} onChange={(e) => setAomExtraUl(e.target.value)} />
            </Field>
          </>
        )}
        <Field label="DSS concentration (% w/v)">
          <input aria-label="DSS concentration percent" {...FIELDS.createExperiment.dssPercent} className={`${inputCls} font-mono-num`} inputMode="decimal" value={dssPercent} onChange={(e) => setDssPercent(e.target.value)} />
        </Field>
        <Field label={model === "AOM-DSS" ? "DSS days per cycle" : "Duration (days on DSS, one cycle)"} hint="Editable later under Setup.">
          <div className="flex gap-2">
            <input aria-label="Duration in days" {...FIELDS.createExperiment.durationDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={durationDays} onChange={(e) => setDurationDays(e.target.value)} />
            {[5, 7, 10].map((d) => (
              <button
                key={d}
                type="button"
                aria-label={`Set duration ${d} days`}
                aria-pressed={durationDays === String(d)}
                onClick={() => setDurationDays(String(d))}
                className={`min-h-11 shrink-0 rounded-lg border px-3 text-sm font-semibold ${durationDays === String(d) ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
              >
                {d}d
              </button>
            ))}
          </div>
        </Field>
        {model !== "AOM-DSS" && (
          <Field label="Water recovery after DSS (days, optional)" hint="0 = endpoint straight after DSS.">
            <input aria-label="Water recovery days after DSS" {...FIELDS.createExperiment.postRecoveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={postRecoveryDays} onChange={(e) => setPostRecoveryDays(e.target.value)} />
          </Field>
        )}
        {model === "AOM-DSS" && (
          <>
            <Field label="Number of DSS cycles" hint="AOM-DSS = multiple cycles, water recovery between each.">
              <input aria-label="Number of DSS cycles" {...FIELDS.createExperiment.cycles} className={`${inputCls} font-mono-num`} inputMode="numeric" value={cycles} onChange={(e) => setCycles(e.target.value)} />
            </Field>
            <Field label="Recovery days between cycles">
              <input aria-label="Recovery days between cycles" {...FIELDS.createExperiment.recoveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={recoveryDays} onChange={(e) => setRecoveryDays(e.target.value)} />
            </Field>
          </>
        )}
      </div>

      <details className="mt-4 rounded-xl border border-[var(--border)] p-3">
        <summary className="cursor-pointer text-base font-semibold">
          Advanced options (optional) — DOB/age, DSS grade, DAI scale, cage size
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Date of birth (whole cohort)" hint="Same DOB for all mice; edit per mouse later if litters differ. Age in weeks is calculated automatically.">
          <input aria-label="Cohort date of birth" type="date" className={inputCls} value={cohortDob} onChange={(e) => setCohortDob(e.target.value)} />
        </Field>
        <Field label="Age at start (weeks, if no DOB)">
          <input aria-label="Age at start in weeks" {...FIELDS.createExperiment.ageWeeks} className={`${inputCls} font-mono-num`} inputMode="decimal" value={ageWeeks} onChange={(e) => setAgeWeeks(e.target.value)} />
        </Field>
        <Field label="DSS grade / MW">
          <select aria-label="DSS grade" className={inputCls} value={dssGrade} onChange={(e) => setDssGrade(e.target.value)}>
            <option>36–50 kDa</option>
            <option>40 kDa</option>
            <option>25 kDa</option>
            <option>5 kDa</option>
            <option>Other (note in experiment)</option>
          </select>
        </Field>
        <Field label="DSS supplier / catalogue no.">
          <input aria-label="DSS supplier" {...FIELDS.createExperiment.dssSupplier} className={inputCls} placeholder="e.g. MP Biomedicals 02160110" value={dssSupplier} onChange={(e) => setDssSupplier(e.target.value)} />
        </Field>
        <Field label="Fresh DSS solution every (days)">
          <input aria-label="Fresh solution every days" {...FIELDS.createExperiment.freshEveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={freshEveryDays} onChange={(e) => setFreshEveryDays(e.target.value)} />
        </Field>
        <Field label="Humane alert weight loss (%)" hint="Alert at 20% (editable 20–25%); experiment must stop at 25%.">
          <input aria-label="Humane endpoint weight loss percent" {...FIELDS.createExperiment.humaneThreshold} className={`${inputCls} font-mono-num`} inputMode="decimal" value={humaneThreshold} onChange={(e) => setHumaneThreshold(e.target.value)} />
        </Field>
        <Field label="DAI reporting">
          <select aria-label="DAI reporting" className={inputCls} value={daiMode} onChange={(e) => setDaiMode(e.target.value as "sum" | "mean")}>
            <option value="mean">DAI = (weight + blood + stool) ÷ 3, range 0–5</option>
            <option value="sum">Sum of components (0–15)</option>
          </select>
        </Field>
        <Field label="DAI component scale">
          <select aria-label="DAI component scale" className={inputCls} value={daiScale} onChange={(e) => setDaiScale(parseInt(e.target.value, 10) as 4 | 5)}>
            <option value={5}>0–5 per component (weight, stool, bleeding)</option>
            <option value={4}>0–4 per component (Cooper-style)</option>
          </select>
        </Field>
        <Field label="Mice per cage">
          <input aria-label="Mice per cage" {...FIELDS.createExperiment.micePerCage} className={`${inputCls} font-mono-num`} inputMode="numeric" value={micePerCage} onChange={(e) => setMicePerCage(e.target.value)} />
        </Field>
        </div>
      </details>

      <h3 className="font-display mt-6 text-lg font-semibold">Groups</h3>
      <p className="mt-1 text-sm text-[var(--dim)]">
        All mice in this experiment are {sex.toLowerCase()} — cages will be Cage 1{sex === "Female" ? "F" : "M"}.1,
        Cage 2{sex === "Female" ? "F" : "M"}.1, and so on. For the other sex, create a separate experiment.
      </p>
      <div className="mt-2 space-y-2">
        {groups.map((g, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border)] p-3 sm:grid-cols-[1fr_1.4fr_90px_auto]">
            <input
              aria-label={`Group ${i + 1} name`}
              {...FIELDS.createExperiment.groups.name}
              className={inputCls}
              placeholder="Group name"
              value={g.name}
              onChange={(e) => setGroups(groups.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
            />
            <input
              aria-label={`Group ${i + 1} treatment`}
              {...FIELDS.createExperiment.groups.treatment}
              className={`${inputCls} col-span-2 sm:col-span-1`}
              placeholder="Treatment"
              value={g.treatment}
              onChange={(e) => setGroups(groups.map((x, j) => (j === i ? { ...x, treatment: e.target.value } : x)))}
            />
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-[var(--dim)]">Mice (n)</span>
              <input
                aria-label={`Group ${i + 1} number of mice`}
                {...FIELDS.createExperiment.groups.nMice}
                className={`${inputCls} font-mono-num`}
                inputMode="numeric"
                placeholder="8"
                value={g.nMice}
                onChange={(e) => setGroups(groups.map((x, j) => (j === i ? { ...x, nMice: e.target.value } : x)))}
              />
            </label>
            <button
              type="button"
              aria-label={`Remove group ${i + 1}`}
              className={btnGhost}
              disabled={groups.length <= 1}
              onClick={() => setGroups(groups.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`${btnGhost} mt-2`}
        onClick={() => setGroups([...groups, { name: "", treatment: "", nMice: "8" }])}
      >
        + Add group
      </button>

      <label className="mt-5 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          aria-label="Randomise mice across groups"
          className="mt-0.5 h-5 w-5 accent-[#0b5563]"
          checked={randomise}
          onChange={(e) => setRandomise(e.target.checked)}
        />
        <span>
          <span className="font-semibold">Randomise mice across groups</span> and assign shuffled
          blinding codes. Turn off only if allocation is already fixed (e.g. genotype groups).
        </span>
      </label>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} disabled={create.isPending} onClick={submit}>
          {create.isPending ? "Creating…" : "Create experiment"}
        </button>
        <button type="button" className={btnGhost} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/* ---------- Daily scoring ---------- */

interface Draft {
  weight: string;
  stool: number | null;
  bleeding: number | null;
  notes: string;
}

function MouseIdInput({
  mouse,
  onRename,
}: {
  mouse: Mouse;
  onRename: (id: number, label: string) => void;
}) {
  const [value, setValue] = useState(mouse.label);
  const commit = () => {
    const next = value.trim();
    if (next && next !== mouse.label) onRename(mouse.id, next);
    else setValue(mouse.label);
  };
  return (
    <input
      aria-label={`Mouse ID for ${mouse.label} in ${mouse.cage || "no cage"} — edit to ear tag or tail mark ID`}
      title="Mouse ID — tap to edit (ear tag / tail mark)"
      {...FIELDS.updateMouse.label}
      className="font-mono-num w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 text-base font-bold text-[var(--text)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)] focus:bg-[var(--surface)]"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function CageLabelInput({
  mouse,
  onChange,
}: {
  mouse: Mouse;
  onChange: (id: number, cage: string) => void;
}) {
  const [value, setValue] = useState(mouse.cage);
  const commit = () => {
    const next = value.trim();
    if (next !== mouse.cage) onChange(mouse.id, next);
  };
  return (
    <input
      aria-label={`Cage label for ${mouse.label} — free text, edit to your animal facility label`}
      title="Cage label — free text, tap to edit"
      {...FIELDS.updateMouse.cage}
      placeholder="Cage label"
      className="w-full rounded-md border border-transparent bg-transparent px-1 py-0 text-[11px] leading-tight font-normal text-[var(--dim)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:text-[var(--text)]"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function ScoreTab({ detail }: { detail: Detail }) {
  const queryClient = useQueryClient();
  const exp = detail.experiment;
  const cageFilterRef = useRef("all");
  const scoredDays = detail.scores.map((s) => s.day);
  const lastScored = scoredDays.length ? Math.max(...scoredDays) : 0;
  const totalDays = totalTimelineDays(exp);
  const allDays = Array.from({ length: totalDays + 1 }, (_, d) => d);
  const [day, setDay] = useState(Math.min(lastScored, totalDays));
  const [selectedMouseId, setSelectedMouseId] = useState<number | null>(
    detail.mice[0]?.id ?? null,
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notice, setNotice] = useState("");
  const [showRubric, setShowRubric] = useState(false);
  const [cageFilter, setCageFilterState] = useState<string>("all");
  const setCageFilter = (c: string) => {
    cageFilterRef.current = c;
    setCageFilterState(c);
  };
  const gridRef = useRef<HTMLDivElement>(null);

  const groupById = useMemo(() => new Map(detail.groups.map((g) => [g.id, g])), [detail.groups]);
  const scoreByMouseDay = useMemo(() => {
    const m = new Map<string, Score>();
    for (const s of detail.scores) m.set(`${s.mouseId}:${s.day}`, s);
    return m;
  }, [detail.scores]);

  const savedDraft = (mouse: Mouse, forDay: number): Draft => {
    const s = scoreByMouseDay.get(`${mouse.id}:${forDay}`);
    return {
      weight: s?.weightG !== null && s?.weightG !== undefined ? String(s.weightG) : "",
      stool: s?.stoolScore ?? null,
      bleeding: s?.bleedingScore ?? null,
      notes: s?.notes ?? "",
    };
  };
  const draftFor = (mouse: Mouse, forDay: number): Draft =>
    drafts[`${mouse.id}:${forDay}`] ?? savedDraft(mouse, forDay);

  const setDraftFor = (mouse: Mouse, forDay: number, patch: Partial<Draft>) => {
    const key = `${mouse.id}:${forDay}`;
    setDrafts((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? savedDraft(mouse, forDay)), ...patch },
    }));
  };

  // Unsaved edits can span several days: moving around the sheet never
  // discards them, and one Save writes every edited cell.
  const dirtyEntries = Object.entries(drafts).map(([key, draft]) => {
    const [mouseId = 0, entryDay = 0] = key.split(":").map(Number);
    return { mouseId, entryDay, draft };
  });
  const dirtyDays = [...new Set(dirtyEntries.map((e) => e.entryDay))].sort((a, b) => a - b);

  const baselineFor = (mouse: Mouse) =>
    effectiveBaseline(
      mouse.baselineWeightG,
      allDays.map((d) => {
        const dr = draftFor(mouse, d);
        const w = dr.weight ? parseFloat(dr.weight) : null;
        return { day: d, weightG: w !== null && Number.isFinite(w) ? w : null };
      }),
    );

  const daiFor = (mouse: Mouse, forDay: number) => {
    const d = draftFor(mouse, forDay);
    return computeDai(
      baselineFor(mouse)?.weight ?? null,
      d.weight ? parseFloat(d.weight) : null,
      d.stool,
      d.bleeding,
      exp.daiScale,
      exp.weightBands,
    );
  };
  const isComplete = (mouse: Mouse, forDay: number) => {
    const d = draftFor(mouse, forDay);
    return Boolean(d.weight) && d.stool !== null && d.bleeding !== null;
  };

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["experiment", exp.id] });
    queryClient.invalidateQueries({ queryKey: ["experiments"] });
  };

  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const saveAll = useMutation({
    mutationFn: async (
      entries: { mouseId: number; entryDay: number; draft: Draft }[],
    ) => {
      for (const entry of entries) {
        const d = entry.draft;
        await api.upsertScore({
          mouseId: entry.mouseId,
          day: entry.entryDay,
          weightG: d.weight ? parseFloat(d.weight) : null,
          stoolScore: d.stool,
          bleedingScore: d.bleeding,
          notes: d.notes,
        });
      }
      return entries;
    },
    onSuccess: (entries) => {
      // Clear only the entries just saved, and only if not edited again
      // while saving — newer typing is never discarded.
      setDrafts((prev) => {
        const next = { ...prev };
        for (const e of entries) {
          const key = `${e.mouseId}:${e.entryDay}`;
          if (JSON.stringify(next[key]) === JSON.stringify(e.draft)) delete next[key];
        }
        return next;
      });
      setSaveFailed(false);
      setLastSaved(savedTime());
      invalidate();
    },
    onError: () => setSaveFailed(true),
  });
  const saveAllRef = useRef(saveAll);
  saveAllRef.current = saveAll;

  // Autosave: every entry saves itself shortly after typing stops.
  // No Save button to forget.
  useEffect(() => {
    if (!dirtyEntries.length) return;
    const snapshot = dirtyEntries;
    const t = setTimeout(() => {
      if (!saveAllRef.current.isPending) saveAllRef.current.mutate(snapshot);
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, saveAll.isPending]);

  const setBaseline = useMutation({
    mutationFn: (args: { id: number; weight: number }) =>
      api.updateMouse({ id: args.id, baselineWeightG: args.weight }),
    onSuccess: () => {
      setNotice("Baseline weight set.");
      invalidate();
    },
    onError: () => setNotice("Could not set the baseline weight."),
  });

  const setAomBaseline = useMutation({
    mutationFn: (args: { id: number; weight: number }) =>
      api.updateMouse({ id: args.id, aomBaselineWeightG: args.weight }),
    onSuccess: () => {
      setNotice("AOM baseline weight set.");
      invalidate();
    },
    onError: () => setNotice("Could not set the AOM baseline weight."),
  });

  const updateMouseField = useMutation({
    mutationFn: (args: Parameters<typeof api.updateMouse>[0]) => api.updateMouse(args),
    onSuccess: () => {
      setNotice("Mouse updated.");
      invalidate();
    },
    onError: () => setNotice("Could not update the mouse."),
  });

  const [cageNoteDraft, setCageNoteDraft] = useState<string | null>(null);
  const [cageNoteSavedAt, setCageNoteSavedAt] = useState<string | null>(null);
  const saveCageNote = useMutation({
    mutationFn: (args: { cage: string; note: string }) =>
      api.updateCageNote({ experimentId: exp.id, cage: args.cage, note: args.note }),
    onSuccess: (_data, args) => {
      setCageNoteDraft((prev) => (prev === args.note ? null : prev));
      setCageNoteSavedAt(savedTime());
      invalidate();
    },
    onError: () => setNotice("Could not save the cage note — it is still on screen."),
  });
  const saveCageNoteRef = useRef(saveCageNote);
  saveCageNoteRef.current = saveCageNote;
  // Autosave cage note after typing stops.
  useEffect(() => {
    if (cageNoteDraft === null || cageFilterRef.current === "all") return;
    const cage = cageFilterRef.current;
    const note = cageNoteDraft;
    const t = setTimeout(() => {
      if (!saveCageNoteRef.current.isPending)
        saveCageNoteRef.current.mutate({ cage, note });
    }, 900);
    return () => clearTimeout(t);
  }, [cageNoteDraft, saveCageNote.isPending]);

  const renameCage = useMutation({
    mutationFn: (args: { oldCage: string; newCage: string }) =>
      api.renameCage({ experimentId: exp.id, ...args }),
    onSuccess: (_data, args) => {
      setCageFilter(args.newCage);
      setNotice(`Cage renamed to “${args.newCage}” for all its mice. Saved ✓ ${savedTime()}`);
      invalidate();
    },
    onError: () => setNotice("Could not rename the cage."),
  });

  const renameMouse = useMutation({
    mutationFn: (args: { id: number; label: string }) => api.updateMouse(args),
    onSuccess: () => {
      setNotice("Mouse ID updated.");
      invalidate();
    },
    onError: () => setNotice("Could not update the Mouse ID."),
  });

  const dateForDay = (d: number) => {
    if (!exp.startDate) return "";
    const date = new Date(`${exp.startDate}T00:00:00`);
    if (Number.isNaN(date.getTime())) return "";
    date.setDate(date.getDate() + d);
    return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  };

  const allSortedMice = [...detail.mice].sort(
    (a, b) => a.cage.localeCompare(b.cage) || a.label.localeCompare(b.label),
  );
  const cages = [...new Set(allSortedMice.map((m) => m.cage || "No cage"))];
  const sortedMice =
    cageFilter === "all"
      ? allSortedMice
      : allSortedMice.filter((m) => (m.cage || "No cage") === cageFilter);

  const selectedMouse =
    detail.mice.find((m) => m.id === selectedMouseId) ?? sortedMice[0] ?? detail.mice[0] ?? null;
  const selectCell = (mouse: Mouse, forDay: number) => {
    setSelectedMouseId(mouse.id);
    setDay(forDay);
  };

  const focusCell = (mouseId: number, forDay: number) => {
    const el = gridRef.current?.querySelector<HTMLInputElement>(
      `[data-cell="${mouseId}:${forDay}"]`,
    );
    el?.focus();
    el?.select();
  };

  // Humane-endpoint alerts for the day currently selected in the sheet.
  const alerts = detail.mice
    .map((mouse) => ({ mouse, dai: daiFor(mouse, day) }))
    .filter(({ dai }) => dai.lossPct !== null && dai.lossPct >= exp.humaneThreshold);

  const dayStats = allDays.map((d) => {
    const scored = detail.mice.filter((m) => isComplete(m, d)).length;
    const daiValues = detail.mice
      .map((m) => daiFor(m, d))
      .map((r) => (exp.daiMode === "sum" ? r.daiSum : r.daiMean))
      .filter((v): v is number => v !== null);
    return {
      d,
      scored,
      meanDai: daiValues.length
        ? daiValues.reduce((a, b) => a + b, 0) / daiValues.length
        : null,
      unsaved: dirtyDays.includes(d),
    };
  });

  if (!detail.mice.length) {
    return (
      <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm">
        No mice in this experiment yet. Add mice under “Mice &amp; endpoint”, then the scoring
        sheet will show one row per mouse and one column per day.
      </p>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-2xl font-semibold">Daily scoring sheet</h2>
        <span className="text-sm text-[var(--dim)]">
          {exp.model === "AOM-DSS"
            ? `AOM-DSS · ${exp.cycles} DSS cycles · `
            : exp.model === "DSS"
              ? "DSS colitis · one cycle · "
              : `${exp.model} · `}
          {exp.blinded ? "blinded (codes only) · " : ""}
          {detail.mice.length} mice · Days 0–{totalDays} · alive{" "}
          {detail.mice.filter((m) => m.status !== "found_dead" && m.deathDay === null).length}/
          {detail.mice.length}
          {detail.mice.some((m) => m.deathDay !== null || m.status === "found_dead")
            ? ` · † ${detail.mice.filter((m) => m.deathDay !== null || m.status === "found_dead").length} dead`
            : ""}
        </span>
        <button
          type="button"
          className={`${btnGhost} ml-auto`}
          onClick={() => setShowRubric(!showRubric)}
        >
          {showRubric ? "Hide rubric" : "DAI rubric"}
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        <strong>One row per mouse, one column per day.</strong> Each cell is complete: type
        weight (g), pick S = stool consistency and B = blood under it — DAI calculates itself in
        the same cell and everything autosaves. Scroll sideways for later days; Mouse ID stays
        frozen and is editable (ear tag / tail mark).
      </p>

      {showRubric && (
        <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <RubricTable compact scale={exp.daiScale} bands={exp.weightBands} />
        </div>
      )}

      {day === 0 && exp.model === "AOM-DSS" && (
        <p className="mt-3 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">
          <strong>Day 0 — AOM injection day:</strong> weigh every mouse, enter the weight in the
          Day 0 column, tap its cell, then “Use as AOM baseline” below — the AOM dose volume for
          that mouse is calculated there and under Setup. DSS cycle 1 starts Day 1; set the DSS
          Day 1 baseline from the Day 1 weight. Two baselines are kept: % change from AOM weight
          and weight-loss % from DSS Day 1 weight (used for DAI).{" "}
          {detail.mice.filter((m) => m.aomBaselineWeightG).length}/{detail.mice.length} AOM
          baselines set.
        </p>
      )}
      {day === 0 && exp.model !== "AOM-DSS" && (
        <p className="mt-3 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">
          <strong>Day 0 — baseline weighing (before DSS starts):</strong> enter every mouse's
          weight in the Day 0 column, then tap “Set baseline” in its Day 0 cell.{" "}
          {detail.mice.filter((m) => m.baselineWeightG).length}/{detail.mice.length} baselines
          set. If you skip “Set baseline”, the first entered weight is used automatically as
          the baseline, so weight-loss %, DAI and the graphs still show.
        </p>
      )}

      <div
        className="mt-3 flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label="Cage view filter"
      >
        <span className="text-sm font-semibold">Cage:</span>
        {["all", ...cages].map((cage) => (
          <button
            key={cage}
            type="button"
            aria-label={cage === "all" ? "Show all cages" : `Show only ${cage}`}
            aria-pressed={cageFilter === cage}
            onClick={() => {
              setCageFilter(cage);
              const first =
                cage === "all"
                  ? allSortedMice[0]
                  : allSortedMice.find((m) => (m.cage || "No cage") === cage);
              if (first) setSelectedMouseId(first.id);
            }}
            className={`min-h-10 rounded-full border px-3 text-sm font-medium ${
              cageFilter === cage
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[var(--surface)]"
            }`}
          >
            {cage === "all" ? "All cages" : cage}
          </button>
        ))}
      </div>

      {cageFilter !== "all" && (
        <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <label className="block text-sm font-semibold" htmlFor="cage-note">
            Cage note — {cageFilter}
          </label>
          <textarea
            id="cage-note"
            aria-label={`Cage note for ${cageFilter}`}
            {...FIELDS.updateCageNote.note}
            className={`${inputCls} mt-1`}
            rows={2}
            placeholder="e.g. loose stool / blood seen in this cage — source mouse not sure"
            value={
              cageNoteDraft ??
              detail.cageNotes.find((n) => n.cage === cageFilter)?.note ??
              ""
            }
            onChange={(e) => setCageNoteDraft(e.target.value)}
          />
          <p role="status" className="mt-1 text-xs text-[var(--dim)]">
            {saveCageNote.isPending
              ? "Saving…"
              : cageNoteDraft !== null
                ? "Autosaving…"
                : cageNoteSavedAt
                  ? `Saved ✓ ${cageNoteSavedAt}`
                  : "Note saves automatically"}
          </p>
          <div className="mt-3">
            <label className="block text-sm font-semibold" htmlFor="cage-rename">
              Cage label (free text — your animal facility label)
            </label>
            <input
              id="cage-rename"
              key={cageFilter}
              aria-label={`Rename cage ${cageFilter} for all mice in it`}
              defaultValue={cageFilter}
              {...FIELDS.renameCage.newCage}
              className={`${inputCls} mt-1`}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next && next !== cageFilter)
                  renameCage.mutate({ oldCage: cageFilter, newCage: next });
                else e.target.value = cageFilter;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
            <p className="mt-1 text-xs text-[var(--dim)]">
              Renames this cage for all its mice. You can also edit one mouse's cage
              label directly in its row.
            </p>
          </div>
        </div>
      )}
      {cageFilter === "all" && detail.cageNotes.some((n) => n.note.trim()) && (
        <div className="mt-3 space-y-1 text-sm">
          {detail.cageNotes
            .filter((n) => n.note.trim())
            .map((n) => (
              <p key={n.cage} className="rounded-lg bg-[var(--surface-alt)] px-3 py-2">
                <strong>{n.cage} note:</strong> {n.note}
              </p>
            ))}
        </div>
      )}

      {alerts.length > 0 && (
        <div className="mt-3 space-y-2" role="alert">
          {alerts.map(({ mouse, dai }) => {
            const critical = (dai.lossPct ?? 0) >= 25;
            return (
              <p
                key={mouse.id}
                className={`rounded-lg px-3 py-2 text-sm font-medium ${
                  critical
                    ? "bg-[var(--danger-bg)] text-[var(--danger)]"
                    : "bg-[var(--warn-bg)] text-[var(--warn)]"
                }`}
              >
                {critical ? "⛔ STOP — humane endpoint reached: " : "⚠ Humane-endpoint alert: "}
                {mouse.label} ({mouse.cage}) has lost {fmt(dai.lossPct)}% of baseline on Day{" "}
                {day}
                {critical
                  ? " — 25% reached. The experiment must stop for this mouse now, per your protocol."
                  : ` — at or beyond the ${fmt(exp.humaneThreshold, 0)}% alert level (hard stop at 25%). Monitor closely and follow your approved protocol.`}
              </p>
            );
          })}
        </div>
      )}

      {/* Excel-like grid: frozen Mouse ID column, days scroll horizontally. */}
      <div
        ref={gridRef}
        className="mt-3 max-h-[72vh] overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
        aria-label="Scoring sheet — mice in rows, days in columns. Scroll sideways for later days."
      >
        <table className="border-separate border-spacing-0">
          <thead>
            <tr aria-label="DSS and water phase banner">
              <th
                scope="col"
                className="sticky top-0 left-0 z-30 w-[150px] min-w-[150px] border-r border-b border-[var(--border)] bg-[var(--surface-alt)] px-2 py-1 text-left text-[11px] font-bold"
              >
                Phase →
              </th>
              {allDays.map((d) => {
                const { phase, label } = phaseForDay(exp, d);
                const bg =
                  phase === "dss"
                    ? "#fde8d7"
                    : phase === "water"
                      ? "#dbeafe"
                      : phase === "aom"
                        ? "#ede9fe"
                        : phase === "harvest"
                          ? "#dcfce7"
                          : "#eef4f4";
                return (
                  <th
                    key={d}
                    scope="col"
                    className="sticky top-0 z-10 min-w-[98px] border-r border-b border-[var(--border)] px-1 py-1 text-center text-[11px] font-bold text-[#12262b]"
                    style={{ backgroundColor: bg }}
                  >
                    {label}
                  </th>
                );
              })}
            </tr>
            <tr>
              <th
                scope="col"
                className="sticky top-[25px] left-0 z-30 w-[150px] min-w-[150px] border-r border-b border-[var(--border)] bg-[var(--surface-alt)] px-2 py-2 text-left align-bottom"
              >
                <span className="block text-xs font-bold tracking-wide uppercase">Mouse ID</span>
                <span className="block text-[11px] font-normal text-[var(--dim)]">
                  cage · group · baseline
                </span>
              </th>
              {dayStats.map(({ d, scored, meanDai, unsaved }) => (
                <th
                  key={d}
                  scope="col"
                  className={`sticky top-[25px] z-10 min-w-[98px] border-r border-b border-[var(--border)] px-1 py-1.5 align-bottom ${
                    d === day ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Select day ${d}, ${scored} of ${detail.mice.length} mice scored${unsaved ? ", unsaved changes" : ""}`}
                    aria-pressed={d === day}
                    onClick={() => setDay(d)}
                    className="w-full rounded-md px-1 py-0.5 text-center"
                  >
                    <span className="font-mono-num block text-base leading-tight font-bold">
                      Day {d}
                      {detail.mice.length > 0 && scored === detail.mice.length ? " ✓" : ""}
                      {unsaved ? " •" : ""}
                    </span>
                    <span className={`block text-[11px] leading-tight ${d === day ? "" : "text-[var(--dim)]"}`}>
                      {dateForDay(d) ? `${dateForDay(d)} · ` : ""}
                      {scored}/{detail.mice.length} scored
                    </span>
                    <span className={`font-mono-num block text-[11px] leading-tight ${d === day ? "" : "text-[var(--dim)]"}`}>
                      mean DAI {meanDai === null ? "—" : fmt(meanDai, exp.daiMode === "sum" ? 1 : 2)}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedMice.map((mouse, rowIndex) => {
              const group = groupById.get(mouse.groupId);
              const effBase = baselineFor(mouse);
              const isSelectedRow = selectedMouse?.id === mouse.id;
              return (
                <tr key={mouse.id} className={isSelectedRow ? "bg-[var(--surface-alt)]" : ""}>
                  <th
                    scope="row"
                    className={`sticky left-0 z-20 w-[150px] min-w-[150px] border-r border-b border-[var(--border)] px-2 py-1.5 text-left align-top ${
                      isSelectedRow ? "bg-[var(--surface-alt)]" : "bg-[var(--surface)]"
                    }`}
                  >
                    <span className="flex items-center gap-1">
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: group?.color ?? "#888" }}
                        aria-hidden
                      />
                      <MouseIdInput
                        key={`${mouse.id}-${mouse.label}`}
                        mouse={mouse}
                        onRename={(id, label) => renameMouse.mutate({ id, label })}
                      />
                    </span>
                    <span className="flex items-center pl-3">
                      <CageLabelInput
                        key={`${mouse.id}-${mouse.cage}`}
                        mouse={mouse}
                        onChange={(id, cage) => updateMouseField.mutate({ id, cage })}
                      />
                      <span className="text-[11px] text-[var(--dim)]">
                        {mouse.sex === "Female" ? "♀" : mouse.sex === "Male" ? "♂" : ""}
                      </span>
                    </span>
                    <span className="block pl-4 text-[11px] leading-tight font-normal text-[var(--dim)]">
                      {exp.blinded ? `Code ${group?.blindCode ?? "?"}` : group?.name}
                      {mouse.genotype ? ` · ${mouse.genotype}` : ""}
                    </span>
                    <span className="font-mono-num block pl-4 text-[11px] leading-tight font-normal text-[var(--dim)]">
                      {mouse.baselineWeightG
                        ? `Baseline ${fmt(mouse.baselineWeightG)} g`
                        : effBase
                          ? `Baseline ${fmt(effBase.weight)} g (first weight, auto)`
                          : "Baseline: first weight will be used"}
                      {mouse.deathDay !== null
                        ? ` · † dead Day ${mouse.deathDay}`
                        : mouse.status !== "alive"
                          ? ` · ${mouse.status.replace("_", " ")}`
                          : ""}
                    </span>
                  </th>
                  {allDays.map((d) => {
                    const draft = draftFor(mouse, d);
                    const r = daiFor(mouse, d);
                    const daiValue = exp.daiMode === "sum" ? r.daiSum : r.daiMean;
                    const alert = r.lossPct !== null && r.lossPct >= exp.humaneThreshold;
                    const critical = r.lossPct !== null && r.lossPct >= 25;
                    const isSelectedCell = isSelectedRow && d === day;
                    const unsaved = `${mouse.id}:${d}` in drafts;
                    const isDeadCell = mouse.deathDay !== null && d >= mouse.deathDay;
                    const aomChange =
                      exp.model === "AOM-DSS" && mouse.aomBaselineWeightG && draft.weight
                        ? ((parseFloat(draft.weight) - mouse.aomBaselineWeightG) /
                            mouse.aomBaselineWeightG) *
                          100
                        : null;
                    return (
                      <td
                        key={d}
                        onClick={() => selectCell(mouse, d)}
                        className={`min-w-[110px] border-r border-b border-[var(--border)] px-1.5 py-1.5 align-top ${
                          isDeadCell
                            ? "bg-[var(--surface-alt)] opacity-70"
                            : critical
                            ? "bg-[var(--danger-bg)]"
                            : alert
                              ? "bg-[var(--warn-bg)]"
                              : d === day
                                ? "bg-[var(--surface-alt)]"
                                : ""
                        } ${isSelectedCell ? "shadow-[inset_0_0_0_2px_var(--accent)]" : ""}`}
                      >
                        {isDeadCell && d > (mouse.deathDay ?? 0) ? (
                          <span className="block py-2 text-center text-sm font-bold text-[var(--dim)]">
                            † Dead
                          </span>
                        ) : (
                        <input
                          data-cell={`${mouse.id}:${d}`}
                          aria-label={`Weight in grams for mouse ${mouse.label} (${mouse.cage || "no cage"}) on day ${d}`}
                          {...FIELDS.updateMouse.baselineWeightG}
                          className="font-mono-num w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-1 py-1.5 text-center text-base font-semibold text-[var(--text)] outline-none focus:border-[var(--accent)]"
                          inputMode="decimal"
                          placeholder="g"
                          value={draft.weight}
                          onFocus={() => selectCell(mouse, d)}
                          onChange={(e) =>
                            setDraftFor(mouse, d, { weight: e.target.value })
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === "ArrowDown") {
                              e.preventDefault();
                              const next = sortedMice[rowIndex + 1];
                              if (next) {
                                selectCell(next, d);
                                focusCell(next.id, d);
                              }
                            } else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              const prev = sortedMice[rowIndex - 1];
                              if (prev) {
                                selectCell(prev, d);
                                focusCell(prev.id, d);
                              }
                            }
                          }}
                        />
                        )}
                        {isDeadCell && d === mouse.deathDay && (
                          <span className="block text-center text-[11px] font-bold text-[var(--danger)]">
                            † Dead Day {d}
                          </span>
                        )}
                        <span
                          className={`font-mono-num mt-0.5 block text-center text-[11px] leading-tight ${
                            critical
                              ? "font-bold text-[var(--danger)]"
                              : alert
                                ? "font-bold text-[var(--warn)]"
                                : "text-[var(--dim)]"
                          }`}
                        >
                          {r.lossPct === null
                            ? effBase
                              ? "loss —"
                              : "enter weight"
                            : r.lossPct > 0
                              ? `loss ${fmt(r.lossPct)}%`
                              : `gain ${fmt(-r.lossPct)}%`}
                          {unsaved ? " •" : ""}
                        </span>
                        {aomChange !== null && (
                          <span className="font-mono-num block text-center text-[11px] leading-tight text-[var(--dim)]">
                            vs AOM {aomChange >= 0 ? "+" : ""}
                            {fmt(aomChange)}%
                          </span>
                        )}
                        {!isDeadCell && (
                          <span className="mt-1 flex items-center justify-center gap-1">
                            <label className="flex items-center gap-0.5 text-[11px] font-semibold text-[var(--dim)]">
                              S
                              <select
                                aria-label={`Stool consistency score for mouse ${mouse.label} on day ${d}`}
                                className="font-mono-num min-h-9 w-10 rounded-md border border-[var(--border)] bg-[var(--surface)] px-0.5 text-center text-sm font-semibold text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                value={draft.stool === null ? "" : String(draft.stool)}
                                onFocus={() => selectCell(mouse, d)}
                                onChange={(e) =>
                                  setDraftFor(mouse, d, {
                                    stool: e.target.value === "" ? null : parseInt(e.target.value, 10),
                                  })
                                }
                              >
                                <option value="">–</option>
                                {Array.from({ length: exp.daiScale + 1 }, (_, v) => (
                                  <option key={v} value={v}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="flex items-center gap-0.5 text-[11px] font-semibold text-[var(--dim)]">
                              B
                              <select
                                aria-label={`Blood score for mouse ${mouse.label} on day ${d}`}
                                className="font-mono-num min-h-9 w-10 rounded-md border border-[var(--border)] bg-[var(--surface)] px-0.5 text-center text-sm font-semibold text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                value={draft.bleeding === null ? "" : String(draft.bleeding)}
                                onFocus={() => selectCell(mouse, d)}
                                onChange={(e) =>
                                  setDraftFor(mouse, d, {
                                    bleeding: e.target.value === "" ? null : parseInt(e.target.value, 10),
                                  })
                                }
                              >
                                <option value="">–</option>
                                {Array.from({ length: exp.daiScale + 1 }, (_, v) => (
                                  <option key={v} value={v}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </span>
                        )}
                        <span
                          className={`font-mono-num mt-0.5 block text-center text-sm leading-tight font-bold ${
                            critical
                              ? "text-[var(--danger)]"
                              : alert
                                ? "text-[var(--warn)]"
                                : "text-[var(--text)]"
                          }`}
                        >
                          DAI {daiValue === null ? "—" : fmt(daiValue, exp.daiMode === "sum" ? 0 : 2)}
                        </span>
                        {(d === 0 || (exp.model === "AOM-DSS" && d === 1)) && draft.weight && !isDeadCell && (
                          <span className="mt-0.5 flex flex-wrap justify-center gap-1">
                            {parseFloat(draft.weight) !== mouse.baselineWeightG && (
                              <button
                                type="button"
                                aria-label={`Use day ${d} weight as baseline for mouse ${mouse.label}`}
                                className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold"
                                onClick={() =>
                                  setBaseline.mutate({ id: mouse.id, weight: parseFloat(draft.weight) })
                                }
                              >
                                Set baseline
                              </button>
                            )}
                            {exp.model === "AOM-DSS" && d === 0 &&
                              parseFloat(draft.weight) !== mouse.aomBaselineWeightG && (
                                <button
                                  type="button"
                                  aria-label={`Use day 0 weight as AOM baseline for mouse ${mouse.label}`}
                                  className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold"
                                  onClick={() =>
                                    setAomBaseline.mutate({
                                      id: mouse.id,
                                      weight: parseFloat(draft.weight),
                                    })
                                  }
                                >
                                  Set AOM baseline
                                </button>
                              )}
                          </span>
                        )}
                        {isDeadCell && d === mouse.deathDay ? (
                          <button
                            type="button"
                            aria-label={`Undo dead marking for mouse ${mouse.label}`}
                            className="mx-auto mt-0.5 block rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold"
                            onClick={() =>
                              updateMouseField.mutate({ id: mouse.id, deathDay: null, status: "alive" })
                            }
                          >
                            Undo — alive
                          </button>
                        ) : (
                          !isDeadCell && (
                            <button
                              type="button"
                              aria-label={`Mark mouse ${mouse.label} dead on day ${d}`}
                              title={`Mark dead on Day ${d}`}
                              className="mx-auto mt-0.5 block rounded px-1.5 py-0 text-[10px] text-[var(--dim)]"
                              onClick={() =>
                                updateMouseField.mutate({
                                  id: mouse.id,
                                  deathDay: d,
                                  status: "found_dead",
                                })
                              }
                            >
                              † dead?
                            </button>
                          )
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        Each cell is complete in one place: weight (g) on top, S = stool consistency and B =
        blood under it — pick 0–{exp.daiScale} for each and DAI calculates itself in the same
        cell. ✓ in a day header = every mouse scored that day, red cell = at
        or beyond the {fmt(exp.humaneThreshold, 0)}% weight-loss alert. Enter / ↓ moves to the
        next mouse in the same day, Tab moves to the next day — like Excel.
      </p>

      <div className="sticky bottom-0 mt-4 flex items-center gap-3 bg-[var(--bg)] py-3 pb-safe">
        <p role="status" className="text-sm font-medium">
          {saveAll.isPending
            ? "Saving…"
            : saveFailed
              ? "⚠ Could not save — entries still on screen"
              : dirtyEntries.length
                ? "Unsaved changes — autosaving…"
                : lastSaved
                  ? `Saved ✓ ${lastSaved}`
                  : "All changes save automatically ✓"}
        </p>
        {saveFailed && dirtyEntries.length > 0 && (
          <button
            type="button"
            className={btnGhost}
            onClick={() => saveAll.mutate(dirtyEntries)}
          >
            Retry save
          </button>
        )}
        {notice && <p className="text-sm text-[var(--dim)]">{notice}</p>}
      </div>
    </div>
  );
}

/* ---------- Mice & endpoint ---------- */

function MouseRow({ mouse, group, blinded, startDate }: { mouse: Mouse; group: Group | undefined; blinded: boolean; startDate: string }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(mouse.label);
  const [cage, setCage] = useState(mouse.cage);
  const [baseline, setBaseline] = useState(mouse.baselineWeightG?.toString() ?? "");
  const [colon, setColon] = useState(mouse.colonLengthCm?.toString() ?? "");
  const [colonWeight, setColonWeight] = useState(mouse.colonWeightG?.toString() ?? "");
  const [spleenWeight, setSpleenWeight] = useState(mouse.spleenWeightMg?.toString() ?? "");
  const [histo, setHisto] = useState(mouse.histologyScore?.toString() ?? "");
  const [status, setStatus] = useState<Mouse["status"]>(mouse.status);
  const [sex, setSex] = useState<Mouse["sex"]>(mouse.sex);
  const [dob, setDob] = useState(mouse.dob);
  const [genotype, setGenotype] = useState(mouse.genotype);
  const [aomBaseline, setAomBaseline] = useState(mouse.aomBaselineWeightG?.toString() ?? "");
  const [tumorCount, setTumorCount] = useState(mouse.tumorCount?.toString() ?? "");
  const [largestTumor, setLargestTumor] = useState(mouse.largestTumorMm?.toString() ?? "");
  const [deathDay, setDeathDay] = useState(mouse.deathDay?.toString() ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [msg, setMsg] = useState("");

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["experiment"] });
  // Autosave: leaving any field (or changing a dropdown) saves the row.
  const save = useMutation({
    mutationFn: (override: { status?: Mouse["status"]; sex?: Mouse["sex"]; dob?: string }) =>
      api.updateMouse({
        id: mouse.id,
        label: label.trim() || mouse.label,
        cage: cage.trim(),
        baselineWeightG: baseline ? parseFloat(baseline) : null,
        colonLengthCm: colon ? parseFloat(colon) : null,
        colonWeightG: colonWeight ? parseFloat(colonWeight) : null,
        spleenWeightMg: spleenWeight ? parseFloat(spleenWeight) : null,
        histologyScore: histo ? parseFloat(histo) : null,
        status: override.status ?? status,
        sex: override.sex ?? sex,
        dob: override.dob ?? dob,
        genotype: genotype.trim(),
        aomBaselineWeightG: aomBaseline ? parseFloat(aomBaseline) : null,
        tumorCount: tumorCount ? parseInt(tumorCount, 10) : null,
        largestTumorMm: largestTumor ? parseFloat(largestTumor) : null,
        deathDay: deathDay ? parseInt(deathDay, 10) : null,
      }),
    onSuccess: () => {
      setMsg(`Saved ✓ ${savedTime()}`);
      invalidate();
    },
    onError: () => setMsg("⚠ Save failed — value still on screen"),
  });
  const commit = () => save.mutate({});
  const del = useMutation({
    mutationFn: () => api.deleteMouse({ id: mouse.id }),
    onSuccess: invalidate,
    onError: () => setMsg("Delete failed"),
  });

  const numField = (
    text: string,
    value: string,
    set: (v: string) => void,
    placeholder: string,
    fieldProps: Record<string, string | number | boolean>,
  ) => (
    <Field label={text}>
      <input
        aria-label={`${text} for ${mouse.label}`}
        {...fieldProps}
        className={`${inputCls} font-mono-num`}
        inputMode="decimal"
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
        onBlur={commit}
      />
    </Field>
  );

  return (
    <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: group?.color ?? "#888" }} aria-hidden />
        <span className="font-display text-lg font-semibold">{mouse.label}</span>
        <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold">
          {blinded ? `Code ${group?.blindCode ?? "?"}` : group?.name}
        </span>
        
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Field label="Mouse ID (ear tag / tail mark)">
          <input aria-label={`Mouse ID for ${mouse.label}`} {...FIELDS.updateMouse.label} className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} onBlur={commit} />
        </Field>
        <Field label="Cage label (free text)">
          <input aria-label={`Cage for ${mouse.label}`} {...FIELDS.updateMouse.cage} className={inputCls} value={cage} onChange={(e) => setCage(e.target.value)} onBlur={commit} />
        </Field>
        <Field label="Genotype (free text)">
          <input aria-label={`Genotype for ${mouse.label}`} {...FIELDS.updateMouse.genotype} className={inputCls} placeholder="WT / HET / KO / …" value={genotype} onChange={(e) => setGenotype(e.target.value)} onBlur={commit} />
        </Field>
        {numField("Baseline (g)", baseline, setBaseline, "Day 0 / DSS Day 1", FIELDS.updateMouse.baselineWeightG)}
        {numField("AOM baseline (g)", aomBaseline, setAomBaseline, "AOM day", FIELDS.updateMouse.aomBaselineWeightG)}
        {numField("Colon length (cm)", colon, setColon, "Endpoint", FIELDS.updateMouse.colonLengthCm)}
        {numField("Colon weight (g)", colonWeight, setColonWeight, "Harvest", FIELDS.updateMouse.colonWeightG)}
        {numField("Spleen weight (mg)", spleenWeight, setSpleenWeight, "Harvest", FIELDS.updateMouse.spleenWeightMg)}
        {numField("Histology score", histo, setHisto, "Your scale", FIELDS.updateMouse.histologyScore)}
        {numField("Tumour count", tumorCount, setTumorCount, "Harvest", FIELDS.updateMouse.tumorCount)}
        {numField("Largest tumour (mm)", largestTumor, setLargestTumor, "Harvest", FIELDS.updateMouse.largestTumorMm)}
        {numField("Death day (†)", deathDay, setDeathDay, "If died", FIELDS.updateMouse.deathDay)}
        <Field
          label="Date of birth"
          hint={
            dob
              ? `Age at start: ${ageWeeksAt(dob, startDate) ?? "—"} wk · today: ${ageWeeksAt(dob) ?? "—"} wk`
              : "Age in weeks calculates automatically."
          }
        >
          <input aria-label={`Date of birth for ${mouse.label}`} type="date" className={inputCls} value={dob} onChange={(e) => { setDob(e.target.value); save.mutate({ dob: e.target.value }); }} />
        </Field>
        <Field label="Sex">
          <select aria-label={`Sex for ${mouse.label}`} className={inputCls} value={sex} onChange={(e) => { const v = e.target.value as Mouse["sex"]; setSex(v); save.mutate({ sex: v }); }}>
            <option value="">Not recorded</option>
            <option value="Female">♀ Female</option>
            <option value="Male">♂ Male</option>
          </select>
        </Field>
        <Field label="Status">
          <select
            aria-label={`Status for ${mouse.label}`}
            className={inputCls}
            value={status}
            onChange={(e) => { const v = e.target.value as Mouse["status"]; setStatus(v); save.mutate({ status: v }); }}
          >
            <option value="alive">Alive</option>
            <option value="endpoint">Endpoint reached</option>
            <option value="found_dead">Found dead</option>
            <option value="excluded">Excluded</option>
          </select>
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <span role="status" className="self-center text-xs text-[var(--dim)]">
          {save.isPending ? "Saving…" : msg || "Changes save automatically ✓"}
        </span>
        {confirmDelete ? (
          <>
            <button type="button" className="rounded-lg bg-[var(--danger)] px-3 py-2 text-sm font-semibold text-white" onClick={() => del.mutate()}>
              Confirm delete {mouse.label} + scores
            </button>
            <button type="button" className={btnGhost} onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className={btnGhost} onClick={() => setConfirmDelete(true)}>
            Delete mouse
          </button>
        )}
      </div>
    </article>
  );
}

function MiceTab({ detail }: { detail: Detail }) {
  const queryClient = useQueryClient();
  const exp = detail.experiment;
  const groupById = new Map(detail.groups.map((g) => [g.id, g]));
  const [newLabel, setNewLabel] = useState("");
  const [newGroup, setNewGroup] = useState(detail.groups[0]?.id ?? 0);
  const [newCage, setNewCage] = useState("");
  const [msg, setMsg] = useState("");
  const [bulkDob, setBulkDob] = useState("");
  const [bulkGroup, setBulkGroup] = useState<string>("all");
  const setBulk = useMutation({
    mutationFn: () =>
      api.setCohortDob({
        experimentId: exp.id,
        groupId: bulkGroup === "all" ? null : parseInt(bulkGroup, 10),
        dob: bulkDob,
      }),
    onSuccess: (res) => {
      setMsg(`Date of birth set for ${res.updated} mice.`);
      queryClient.invalidateQueries({ queryKey: ["experiment", exp.id] });
    },
    onError: () => setMsg("Could not set date of birth."),
  });
  const add = useMutation({
    mutationFn: () =>
      api.addMouse({ experimentId: exp.id, groupId: newGroup, label: newLabel.trim(), cage: newCage, baselineWeightG: null }),
    onSuccess: () => {
      setNewLabel("");
      setMsg("Mouse added.");
      queryClient.invalidateQueries({ queryKey: ["experiment", exp.id] });
    },
    onError: () => setMsg("Could not add the mouse."),
  });

  const sorted = [...detail.mice].sort((a, b) => a.cage.localeCompare(b.cage) || a.label.localeCompare(b.label));
  return (
    <div>
      <p className="text-sm text-[var(--dim)]">
        Endpoint entry lives here: colon length (cm, caecum to rectum, unstretched) and histology
        score on your lab's scale. Baseline weight drives every weight-loss calculation.
      </p>
      <div className="mt-4 space-y-3">
        {sorted.map((mouse) => (
          <MouseRow
            key={`${mouse.id}-${mouse.baselineWeightG}-${mouse.colonLengthCm}-${mouse.histologyScore}-${mouse.status}-${mouse.sex}-${mouse.dob}`}
            mouse={mouse}
            group={groupById.get(mouse.groupId)}
            blinded={exp.blinded}
            startDate={exp.startDate}
          />
        ))}
      </div>
      <section className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-display text-lg font-semibold">Set date of birth for a cohort / group</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Apply one DOB to the whole experiment or a single group. Age in weeks at experiment
          start and today is calculated automatically everywhere.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label="Date of birth">
            <input aria-label="Cohort date of birth" type="date" className={inputCls} value={bulkDob} onChange={(e) => setBulkDob(e.target.value)} />
          </Field>
          <Field label="Apply to">
            <select aria-label="Apply DOB to" className={inputCls} value={bulkGroup} onChange={(e) => setBulkGroup(e.target.value)}>
              <option value="all">Whole cohort (all mice)</option>
              {detail.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {exp.blinded ? `Code ${g.blindCode}` : g.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end">
            <button type="button" className={btnPrimary} disabled={!bulkDob || setBulk.isPending} onClick={() => setBulk.mutate()}>
              Apply DOB
            </button>
          </div>
        </div>
      </section>

      <section className="mt-6 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-display text-lg font-semibold">Add a mouse</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Field label="Mouse ID (ear tag / tail mark)">
            <input aria-label="New mouse ID" {...FIELDS.addMouse.label} className={inputCls} placeholder="M16" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
          </Field>
          <Field label="Group">
            <select aria-label="New mouse group" className={inputCls} value={newGroup} onChange={(e) => setNewGroup(parseInt(e.target.value, 10))}>
              {detail.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {exp.blinded ? `Code ${g.blindCode}` : g.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Cage">
            <input aria-label="New mouse cage" {...FIELDS.addMouse.cage} className={inputCls} value={newCage} onChange={(e) => setNewCage(e.target.value)} />
          </Field>
          <div className="flex items-end">
            <button
              type="button"
              className={btnPrimary}
              disabled={!newLabel.trim() || add.isPending}
              onClick={() => add.mutate()}
            >
              Add mouse
            </button>
          </div>
        </div>
        {msg && <p className="mt-2 text-sm text-[var(--dim)]">{msg}</p>}
      </section>
    </div>
  );
}

/* ---------- Graphs & statistics ---------- */

type MetricKey = "weightPct" | "weightLoss" | "dai" | "colon" | "colonWeight" | "spleenWeight" | "histology" | "tumorCount" | "largestTumor";
type EndpointMetric = "colon" | "colonWeight" | "spleenWeight" | "histology" | "tumorCount" | "largestTumor";

const METRIC_LABELS: Record<MetricKey, string> = {
  weightPct: "Body weight (% of baseline)",
  weightLoss: "Weight loss (%)",
  dai: "Disease Activity Index (DAI)",
  colon: "Colon length (cm)",
  colonWeight: "Colon weight (g)",
  spleenWeight: "Spleen weight (mg)",
  histology: "Histology score",
  tumorCount: "Tumour count",
  largestTumor: "Largest tumour (mm)",
};

function testLines(
  groupLabels: string[],
  groupValues: number[][],
): { test: string; detail: string; p: number | null }[] {
  const valid = groupValues
    .map((values, idx) => ({ values, label: groupLabels[idx] as string }))
    .filter((g) => g.values.length > 0);
  if (valid.length < 2) return [];
  const lines: { test: string; detail: string; p: number | null }[] = [];
  if (valid.length === 2) {
    const [a, b] = valid as [{ values: number[]; label: string }, { values: number[]; label: string }];
    const w = welchT(a.values, b.values);
    if (w) {
      lines.push({
        test: `Welch's unpaired t-test (${a.label} vs ${b.label})`,
        detail: `mean difference ${fmt(w.diff, 2)} (95% CI ${fmt(w.ciLow, 2)} to ${fmt(w.ciHigh, 2)}), t(${fmt(w.df, 1)}) = ${fmt(w.t, 2)}`,
        p: w.p,
      });
    }
    const mw = mannWhitney(a.values, b.values);
    if (mw) {
      lines.push({
        test: `Mann–Whitney U test (${a.label} vs ${b.label}, ${mw.method})`,
        detail: `U = ${fmt(mw.u, 1)}`,
        p: mw.p,
      });
    }
    return lines;
  }
  const values = valid.map((g) => g.values);
  const anova = oneWayAnova(values);
  if (anova) {
    lines.push({
      test: "One-way ANOVA (all groups)",
      detail: `F(${anova.df1}, ${anova.df2}) = ${fmt(anova.f, 2)}`,
      p: anova.p,
    });
  }
  const kw = kruskalWallis(values);
  if (kw) {
    lines.push({
      test: "Kruskal–Wallis test (all groups, non-parametric)",
      detail: `H(${kw.df}) = ${fmt(kw.h, 2)}`,
      p: kw.p,
    });
  }
  for (const pair of tukeyHsd(values)) {
    const a = valid[pair.i] as { label: string };
    const b = valid[pair.j] as { label: string };
    lines.push({
      test: `Tukey HSD (${a.label} vs ${b.label})`,
      detail: `mean difference ${fmt(pair.diff, 2)} (95% CI ${fmt(pair.ciLow, 2)} to ${fmt(pair.ciHigh, 2)}), q = ${fmt(pair.q, 2)}`,
      p: pair.p,
    });
  }
  return lines;
}

function StatsComparison({
  title,
  groupLabels,
  groupValues,
  groupColors,
}: {
  title: string;
  groupLabels: string[];
  groupValues: number[][];
  groupColors: string[];
}) {
  const lines = testLines(groupLabels, groupValues);
  return (
    <div className="mt-4">
      <h4 className="font-display text-lg font-semibold">{title}</h4>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left">
              <th className="py-1.5 pr-3 font-semibold">Group</th>
              <th className="py-1.5 pr-3 font-semibold">n</th>
              <th className="py-1.5 pr-3 font-semibold">Mean</th>
              <th className="py-1.5 pr-3 font-semibold">SD</th>
              <th className="py-1.5 pr-3 font-semibold">SEM</th>
              <th className="py-1.5 font-semibold">Median</th>
            </tr>
          </thead>
          <tbody>
            {groupValues.map((values, idx) => {
              const d = descriptive(values);
              return (
                <tr key={groupLabels[idx]} className="border-b border-[var(--border)] last:border-0">
                  <td className="py-1.5 pr-3">
                    <span
                      className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
                      style={{ backgroundColor: groupColors[idx] ?? "#888" }}
                      aria-hidden
                    />
                    {groupLabels[idx]}
                  </td>
                  <td className="font-mono-num py-1.5 pr-3">{d?.n ?? 0}</td>
                  <td className="font-mono-num py-1.5 pr-3">{d ? fmt(d.mean, 2) : "—"}</td>
                  <td className="font-mono-num py-1.5 pr-3">{d ? fmt(d.sd, 2) : "—"}</td>
                  <td className="font-mono-num py-1.5 pr-3">{d ? fmt(d.sem, 2) : "—"}</td>
                  <td className="font-mono-num py-1.5">{d ? fmt(d.median, 2) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {lines.length ? (
        <ul className="mt-2 space-y-1.5 text-sm">
          {lines.map((line) => (
            <li key={line.test} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">{line.test}:</span>
              <span className="text-[var(--dim)]">{line.detail},</span>
              <span className="font-mono-num font-bold">
                {formatP(line.p)} {stars(line.p)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Not enough data for a test yet — each group needs scored mice (n ≥ 2 per group for a
          t-test / ANOVA).
        </p>
      )}
    </div>
  );
}

interface PairwiseComparison {
  i: number;
  j: number;
  p: number;
  diff: number;
  ciLow: number;
  ciHigh: number;
}

/** Every group compared with every other group: Welch's t-test for two
 *  groups, Tukey HSD pairwise comparisons for more than two. Results are
 *  cached by value, because the day-by-day graph labels recompute the same
 *  comparisons on every render. */
const pairwiseCache = new Map<string, PairwiseComparison[]>();
function pairwiseComparisons(values: number[][]): PairwiseComparison[] {
  const cacheKey = values.map((vals) => vals.join(",")).join("|");
  const cached = pairwiseCache.get(cacheKey);
  if (cached) return cached;
  const valid = values
    .map((vals, idx) => ({ vals, idx }))
    .filter((g) => g.vals.length > 0);
  let result: PairwiseComparison[] = [];
  if (valid.length === 2) {
    const [a, b] = valid as [{ vals: number[]; idx: number }, { vals: number[]; idx: number }];
    const w = welchT(a.vals, b.vals);
    result = w
      ? [{ i: a.idx, j: b.idx, p: w.p, diff: w.diff, ciLow: w.ciLow, ciHigh: w.ciHigh }]
      : [];
  } else if (valid.length > 2) {
    // No within-group variance at all (e.g. Day 0: every mouse is at 0%
    // weight loss / DAI 0): Tukey HSD is undefined, but the answer is
    // plain — identical means are ns, different constant means differ.
    const summaries = valid.map((g) => descriptive(g.vals));
    if (summaries.every((d) => d !== null && d.n >= 2 && d.sd === 0)) {
      for (let a = 0; a < valid.length; a++) {
        for (let b = a + 1; b < valid.length; b++) {
          const diff = (summaries[a]?.mean ?? 0) - (summaries[b]?.mean ?? 0);
          result.push({
            i: valid[a]?.idx ?? a,
            j: valid[b]?.idx ?? b,
            p: diff === 0 ? 1 : 0,
            diff,
            ciLow: diff,
            ciHigh: diff,
          });
        }
      }
    } else {
      result = tukeyHsd(valid.map((g) => g.vals)).map((pair) => ({
        i: valid[pair.i]?.idx ?? pair.i,
        j: valid[pair.j]?.idx ?? pair.j,
        p: pair.p,
        diff: pair.diff,
        ciLow: pair.ciLow,
        ciHigh: pair.ciHigh,
      }));
    }
  }
  if (pairwiseCache.size > 400) pairwiseCache.clear();
  pairwiseCache.set(cacheKey, result);
  return result;
}

/* ---------- Day-by-day significance labels drawn on the line graphs ---------- */

/** How the user wants significance shown on the graphs: stars (the published
 *  convention, default), the exact p-value, or both together. */
type SigDisplay = "stars" | "p" | "both";

/** Significance symbol for a comparison against Control: stars when
 *  significant vs Control, "ns" when not significant vs Control. Endpoint
 *  labels are always vs Control — there is no "#" family. */
function sigSymbol(p: number): string {
  if (p >= 0.05) return "ns";
  const count = p < 0.0001 ? 4 : p < 0.001 ? 3 : p < 0.01 ? 2 : 1;
  return "*".repeat(count);
}

function sigLabel(p: number, display: SigDisplay): string {
  if (display === "p") return formatP(p);
  if (display === "both") return `${sigSymbol(p)} ${formatP(p)}`;
  return sigSymbol(p);
}

interface DaySignificanceLabel {
  /** Pair letter ("a", "b", …) when there is more than one pair, else "". */
  prefix: string;
  /** Stars, "ns", "—" (not testable that day) or "" (day not scored yet). */
  text: string;
  significant: boolean;
}

interface DaySignificance {
  legend: string;
  /** Top margin (px) the chart must reserve for the legend + label rows. */
  topMargin: number;
  rowHeight: number;
  /** 1 = every day labelled; larger for long timelines so labels fit. */
  step: number;
  points: { day: number; labels: DaySignificanceLabel[] }[];
  /** Latest scored (endpoint) day, drawn as a large box at the right end of
   *  the graph: every non-Control group vs Control with its stars AND exact
   *  p-value, in type big enough to read on a phone without zooming. */
  endpoint: {
    day: number;
    comparisons: {
      pairLabel: string;
      p: number;
      significant: boolean;
    }[];
    /** One label per group, drawn beside that line's final point: every
     *  non-Control group compared vs Control — stars if significant vs
     *  Control, "ns" if not significant vs Control, Control = ref. */
    lineLabels: {
      groupIdx: number;
      groupLabel: string;
      color: string;
      mean: number;
      /** null for the Control/reference group itself. */
      p: number | null;
      againstLabel: string;
    }[];
  } | null;
  /** Height (px) reserved above the plot for the endpoint box. */
  endpointHeight: number;
}

const pairLetter = (index: number): string =>
  index < 26 ? String.fromCharCode(97 + index) : `a${index - 25}`;

/** Significance for every day of a time course, ready to draw at the top of
 *  the line graph above each day: one row per group-vs-group pair, stars or
 *  "ns" per day — plus a large endpoint box at the right end of the graph
 *  giving the latest scored day's stars WITH the exact p-value for every
 *  comparison, so the endpoint values are on the graph itself. */
function buildDaySignificance(
  days: number[],
  groupLabels: string[],
  valuesForDay: (day: number) => number[][],
  options?: { controlIdx?: number; groupColors?: string[] },
): DaySignificance | null {
  const pairs: { i: number; j: number }[] = [];
  for (let i = 0; i < groupLabels.length; i++)
    for (let j = i + 1; j < groupLabels.length; j++) pairs.push({ i, j });
  if (!pairs.length || !days.length) return null;
  const maxDay = Math.max(...days);
  // Comparisons for every day, computed once: the endpoint is the latest
  // day that could actually be tested (Day 7 in a normal DSS course).
  const byDay = new Map(
    days.map((day) => {
      const values = valuesForDay(day);
      return [
        day,
        {
          scored: values.some((vals) => vals.length > 0),
          comparisons: pairwiseComparisons(values),
        },
      ] as const;
    }),
  );
  const testableDays = days.filter((day) => (byDay.get(day)?.comparisons.length ?? 0) > 0);
  if (!testableDays.length) return null;
  const endpointDay = Math.max(...testableDays);
  const endpointComparisons = byDay.get(endpointDay)?.comparisons ?? [];
  const controlIdx = options?.controlIdx ?? 0;
  const endpointValues = valuesForDay(endpointDay);
  const comparisonP = (a: number, b: number): number | null =>
    endpointComparisons.find(
      (c) => (c.i === a && c.j === b) || (c.i === b && c.j === a),
    )?.p ?? null;
  const endpoint = {
    day: endpointDay,
    // Endpoint box: vs Control only, so a group that is ns vs Control
    // reads "ns" here and beside its line — never hashes vs DSS.
    comparisons: endpointComparisons
      .filter((c) => c.i === controlIdx || c.j === controlIdx)
      .map((c) => {
        const otherIdx = c.i === controlIdx ? c.j : c.i;
        return {
          pairLabel: `${groupLabels[otherIdx]} vs ${groupLabels[controlIdx]}`,
          p: c.p,
          significant: c.p < 0.05,
        };
      }),
    lineLabels: groupLabels.flatMap((groupLabel, groupIdx) => {
      const stats = descriptive(endpointValues[groupIdx] ?? []);
      if (!stats) return [];
      const isControl = groupIdx === controlIdx;
      return [
        {
          groupIdx,
          groupLabel,
          color: options?.groupColors?.[groupIdx] ?? "#888888",
          mean: stats.mean,
          p: isControl ? null : comparisonP(groupIdx, controlIdx),
          againstLabel: groupLabels[controlIdx] ?? "",
        },
      ];
    }),
  };
  // Day 0–7 (a normal DSS course) labels every day; a long AOM-DSS timeline
  // labels every few days so the stars stay readable instead of overlapping.
  // The endpoint day is always labelled, even on a long timeline.
  const step = maxDay <= 10 ? 1 : Math.ceil(maxDay / 10);
  const labelledDays = [
    ...new Set([...days.filter((day) => day % step === 0), endpointDay]),
  ].sort((a, b) => a - b);
  const points = labelledDays.map((day) => {
    const entry = byDay.get(day);
    const scored = entry?.scored ?? false;
    const comparisons = entry?.comparisons ?? [];
    const labels = pairs.map((pair, pairIdx) => {
      const prefix = pairs.length > 1 ? pairLetter(pairIdx) : "";
      if (!scored) return { prefix, text: "", significant: false };
      const match = comparisons.find((c) => c.i === pair.i && c.j === pair.j);
      if (!match) return { prefix, text: "—", significant: false };
      return { prefix, text: stars(match.p), significant: match.p < 0.05 };
    });
    return { day, labels };
  });
  const testName = groupLabels.length > 2 ? "Tukey HSD" : "Welch's t-test";
  const legend =
    pairs.length === 1
      ? `Stars each day${step > 1 ? ` (every ${step} days)` : ""}: ${groupLabels[pairs[0]?.i ?? 0]} vs ${groupLabels[pairs[0]?.j ?? 1]} (${testName})`
      : `Stars each day${step > 1 ? ` (every ${step} days)` : ""}: ${pairs
          .map((pair, idx) => `${pairLetter(idx)} ${groupLabels[pair.i]}–${groupLabels[pair.j]}`)
          .join(" · ")} (${testName})`;
  const rowHeight = pairs.length === 1 ? 22 : 20;
  const legendLines = Math.max(1, Math.ceil(legend.length / 34));
  // Endpoint box: heading + one large row per comparison.
  const endpointHeight = 36 + endpoint.comparisons.length * 27 + 10;
  return {
    legend,
    topMargin:
      14 + legendLines * 15 + endpointHeight + 10 + pairs.length * rowHeight + 6,
    rowHeight,
    step,
    points,
    endpoint,
    endpointHeight,
  };
}

interface DaySignificanceLabelsProps {
  significance: DaySignificance;
  maxDay: number;
  /** Stars, p-value, or both — the user's choice on Graphs & Stats. */
  display?: SigDisplay;
  /* Injected by Recharts (Customized receives the chart props + state). */
  xAxisMap?: Record<string, { scale?: (value: number) => number }>;
  yAxisMap?: Record<string, { scale?: (value: number) => number }>;
  offset?: { left: number; top: number; width: number; height: number };
  width?: number;
}

/** Drawn inside the chart SVG so it is also in the downloaded SVG/PNG:
 *  per-day stars in a band above the plot, a large endpoint box at the right
 *  end giving every comparison's significance, and one label beside each
 *  line's final point (* vs Control, ns = not significant vs Control). */
function DaySignificanceLabels(props: DaySignificanceLabelsProps) {
  const { significance, maxDay, xAxisMap, yAxisMap, offset, width } = props;
  const display = props.display ?? "stars";
  if (!offset) return null;
  const scale = xAxisMap ? Object.values(xAxisMap)[0]?.scale : undefined;
  const yScale = yAxisMap ? Object.values(yAxisMap)[0]?.scale : undefined;
  const xForDay = (day: number): number =>
    scale
      ? scale(day)
      : offset.left + (maxDay > 0 ? (day / maxDay) * offset.width : offset.width / 2);
  const bandX = Math.max(2, offset.left - 36);
  // Wrap the legend to the actual chart width (phone vs desktop).
  const chartWidth = width ?? offset.left + offset.width + 64;
  const bandWidth = Math.max(0, chartWidth - bandX - 4);
  const charsPerLine = Math.max(28, Math.floor((chartWidth - bandX - 18) / 6.4));
  const legendLines: string[] = [];
  for (const word of significance.legend.split(" ")) {
    const last = legendLines[legendLines.length - 1];
    if (last === undefined || (last.length + 1 + word.length > charsPerLine && last.length > 0)) {
      legendLines.push(word);
    } else {
      legendLines[legendLines.length - 1] = `${last} ${word}`;
    }
  }
  const rows = significance.points[0]?.labels.length ?? 0;
  const singlePair = rows === 1;
  const endpoint = significance.endpoint;
  const endpointText = endpoint
    ? `Day ${endpoint.day} endpoint: ${endpoint.comparisons
        .map((c) => `${c.pairLabel}: ${sigSymbol(c.p)}, ${formatP(c.p)}`)
        .join(". ")}. Beside each line's final point: ${endpoint.lineLabels
        .map((l) =>
          l.p === null
            ? `${l.groupLabel} reference`
            : `${l.groupLabel} ${sigSymbol(l.p)} versus ${l.againstLabel}, ${formatP(l.p)}`,
        )
        .join(". ")}.`
    : "";
  const ariaText = `${significance.legend}. ${endpointText} ${significance.points
    .filter((point) => point.labels.some((label) => label.text))
    .map(
      (point) =>
        `Day ${point.day}: ${point.labels
          .map((label) => `${label.prefix ? `${label.prefix} ` : ""}${label.text}`)
          .join(", ")}`,
    )
    .join(". ")}`;
  // Large endpoint box, right-aligned above the plot at the endpoint end.
  const legendBottom = 10 + legendLines.length * 15;
  const boxW = Math.min(330, Math.max(240, chartWidth - 12));
  const boxX = Math.max(4, chartWidth - boxW - 4);
  const boxY = legendBottom + 4;
  const boxH = significance.endpointHeight;
  const endpointX = endpoint ? xForDay(endpoint.day) : 0;
  // Labels beside each line's final point, nudged apart so they never overlap.
  const labelGap = display === "both" ? 36 : 24;
  const lineLabels = (endpoint?.lineLabels ?? [])
    .map((label) => ({
      ...label,
      pointY: yScale ? yScale(label.mean) : Number.NaN,
      labelY: yScale ? yScale(label.mean) : Number.NaN,
    }))
    .filter((label) => Number.isFinite(label.pointY))
    .sort((a, b) => a.pointY - b.pointY);
  for (let i = 1; i < lineLabels.length; i++) {
    const prev = lineLabels[i - 1];
    const cur = lineLabels[i];
    if (prev && cur && cur.labelY - prev.labelY < labelGap)
      cur.labelY = prev.labelY + labelGap;
  }
  const plotBottom = offset.top + offset.height;
  for (let i = lineLabels.length - 1; i >= 0; i--) {
    const cur = lineLabels[i];
    const next = lineLabels[i + 1];
    if (!cur) continue;
    const maxY = next ? next.labelY - labelGap : plotBottom - 4;
    if (cur.labelY > maxY) cur.labelY = Math.max(offset.top + 12, maxY);
  }
  return (
    <g role="img" aria-label={ariaText} fontFamily="system-ui, sans-serif">
      <rect
        x={bandX}
        y={3}
        width={bandWidth}
        height={Math.max(0, offset.top - 7)}
        rx={7}
        fill="var(--surface-alt)"
        fillOpacity={0.65}
      />
      {legendLines.map((line, idx) => (
        <text
          key={`${idx}-${line}`}
          x={bandX + 8}
          y={19 + idx * 15}
          fontSize={12}
          fontWeight={600}
          fill="var(--dim)"
        >
          {line}
        </text>
      ))}
      {endpoint && (
        <g>
          {/* Dashed guide from the endpoint box down to the final points. */}
          <line
            x1={endpointX}
            x2={endpointX}
            y1={boxY + boxH}
            y2={plotBottom}
            stroke="var(--accent)"
            strokeWidth={1.4}
            strokeDasharray="5 4"
            strokeOpacity={0.55}
          />
          <rect
            x={boxX}
            y={boxY}
            width={boxW}
            height={boxH}
            rx={10}
            fill="var(--surface)"
            stroke="var(--accent)"
            strokeWidth={2.5}
          />
          <text
            x={boxX + 12}
            y={boxY + 24}
            fontSize={16}
            fontWeight={800}
            fill="var(--accent)"
          >
            {`Day ${endpoint.day} endpoint vs Control — ${
              display === "p"
                ? "p-values"
                : display === "both"
                  ? "stars + p-values"
                  : "significance"
            }`}
          </text>
          {endpoint.comparisons.map((comparison, idx) => (
            <g key={comparison.pairLabel}>
              <text
                x={boxX + 12}
                y={boxY + 52 + idx * 27}
                fontSize={display === "stars" ? 14 : 12.5}
                fontWeight={600}
                fill="var(--text)"
              >
                {comparison.pairLabel}
              </text>
              <text
                x={boxX + boxW - 12}
                y={boxY + 52 + idx * 27}
                textAnchor="end"
                fontSize={display === "stars" ? 19 : 13.5}
                fontWeight={800}
                fill={comparison.significant ? "var(--text)" : "var(--dim)"}
              >
                {sigLabel(comparison.p, display)}
              </text>
            </g>
          ))}
        </g>
      )}
      {significance.points.map((point, pointIdx) => {
        const x = xForDay(point.day);
        const isEndpoint = endpoint !== null && point.day === endpoint.day;
        // Keep the endpoint day's stars inside the chart instead of clipped
        // at the right edge, and highlight that column: it is the day
        // readers look for first.
        const anchor = isEndpoint ? "end" : pointIdx === 0 ? "start" : "middle";
        const labelX = isEndpoint
          ? Math.min(chartWidth - 4, x + 20)
          : pointIdx === 0
            ? Math.max(bandX + 4, x - 18)
            : x;
        return (
          <g key={point.day}>
            {isEndpoint && (
              <rect
                x={labelX - 50}
                y={offset.top - 6 - rows * significance.rowHeight - 4}
                width={54}
                height={rows * significance.rowHeight + 8}
                rx={6}
                fill="var(--accent)"
                fillOpacity={0.16}
              />
            )}
            {point.labels.map((label, rowIdx) => {
              if (!label.text) return null;
              // Rows stack upward from just above the plot area.
              const y =
                offset.top - 6 - (rows - 1 - rowIdx) * significance.rowHeight;
              return (
                <text
                  key={rowIdx}
                  x={labelX}
                  y={y}
                  textAnchor={anchor}
                  fontSize={isEndpoint ? 15 : singlePair ? 16 : 10}
                  fontWeight={label.significant || isEndpoint ? 800 : 600}
                  fill={label.significant ? "var(--text)" : "var(--dim)"}
                >
                  {label.prefix ? (
                    <tspan fontSize={8.5} fontWeight={700} fill="var(--dim)">
                      {label.text.startsWith("*")
                        ? label.prefix
                        : `${label.prefix} `}
                    </tspan>
                  ) : null}
                  {label.text}
                </text>
              );
            })}
          </g>
        );
      })}
      {/* One label beside each line's final point: every group vs Control —
          stars if significant vs Control, ns if not, Control = reference. */}
      {endpoint &&
        lineLabels.map((label) => {
          const labelX = endpointX + 11;
          const isRef = label.p === null && label.groupLabel === label.againstLabel;
          const symbol =
            label.p === null ? (isRef ? "ref" : "—") : sigSymbol(label.p);
          return (
            <g key={`${label.groupIdx}-${label.groupLabel}`}>
              {Math.abs(label.labelY - label.pointY) > 7 && (
                <line
                  x1={endpointX + 4}
                  x2={labelX - 2}
                  y1={label.pointY}
                  y2={label.labelY - 5}
                  stroke={label.color}
                  strokeWidth={1.3}
                />
              )}
              <circle
                cx={endpointX}
                cy={label.pointY}
                r={4}
                fill={label.color}
                stroke="var(--surface)"
                strokeWidth={1.6}
              />
              {display !== "p" && (
                <text
                  x={labelX}
                  y={label.labelY + (display === "both" ? -1 : 6)}
                  fontSize={label.p === null ? 13 : 18}
                  fontWeight={800}
                  fill={label.p === null ? "var(--dim)" : label.color}
                  stroke="var(--surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {symbol}
                </text>
              )}
              {display !== "stars" && label.p !== null && (
                <text
                  x={labelX}
                  y={label.labelY + (display === "both" ? 15 : 6)}
                  fontSize={12.5}
                  fontWeight={700}
                  fill="var(--text)"
                  stroke="var(--surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {formatP(label.p)}
                </text>
              )}
              {display === "p" && label.p === null && (
                <text
                  x={labelX}
                  y={label.labelY + 6}
                  fontSize={13}
                  fontWeight={800}
                  fill="var(--dim)"
                  stroke="var(--surface)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {symbol}
                </text>
              )}
            </g>
          );
        })}
    </g>
  );
}

/** Significance levels for one time-course metric (weight loss / DAI),
 *  comparing each group with every other group on a chosen day. */
function PairwiseSignificancePanel({
  title,
  unit,
  diffUnit,
  day,
  days,
  onDayChange,
  groupLabels,
  groupColors,
  values,
  note,
}: {
  title: string;
  unit: string;
  diffUnit: string;
  day: number;
  days: number[];
  onDayChange: (day: number) => void;
  groupLabels: string[];
  groupColors: string[];
  values: number[][];
  note?: string;
}) {
  const pairs = pairwiseComparisons(values);
  const validCount = values.filter((v) => v.length > 0).length;
  const testName =
    validCount > 2
      ? "Tukey HSD pairwise comparisons (after one-way ANOVA)"
      : "Welch's unpaired t-test";
  const latestDay = days.length ? Math.max(...days) : day;
  const meanSemText = (idx: number) => {
    const d = descriptive(values[idx] ?? []);
    return d
      ? `${groupLabels[idx]} ${fmt(d.mean, 2)} ± ${fmt(d.sem, 2)}${unit} (n=${d.n})`
      : `${groupLabels[idx]} no data (n=0)`;
  };
  const dot = (idx: number) => (
    <span
      className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle"
      style={{ backgroundColor: groupColors[idx] ?? "#888" }}
      aria-hidden
    />
  );
  return (
    <div
      className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3"
      aria-label={`${title} significance, every group versus every other group`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h4 className="font-display text-base font-semibold">
          {title} significance — every group vs every other group
        </h4>
        <label className="ml-auto flex items-center gap-2 text-sm font-semibold">
          Compare on
          <select
            aria-label={`Day for ${title} group-versus-group significance`}
            className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm font-semibold"
            value={day}
            onChange={(e) => onDayChange(parseInt(e.target.value, 10))}
          >
            {days.map((d) => (
              <option key={d} value={d}>
                Day {d}
                {d === latestDay ? " (latest scored)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {pairs.length ? (
        <ul className="mt-2 space-y-2">
          {pairs.map((pair) => {
            const significant = pair.p < 0.05;
            return (
              <li
                key={`${pair.i}-${pair.j}`}
                className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">
                    {dot(pair.i)}
                    {groupLabels[pair.i]} <span className="text-[var(--dim)]">vs</span>{" "}
                    {dot(pair.j)}
                    {groupLabels[pair.j]}
                  </p>
                  <p className="font-mono-num mt-0.5 text-xs text-[var(--dim)]">
                    Mean ± SEM: {meanSemText(pair.i)} · {meanSemText(pair.j)}
                  </p>
                  <p className="font-mono-num mt-0.5 text-xs text-[var(--dim)]">
                    Difference (first − second): {pair.diff > 0 ? "+" : ""}
                    {fmt(pair.diff, 2)} {diffUnit} (95% CI {fmt(pair.ciLow, 2)} to{" "}
                    {fmt(pair.ciHigh, 2)})
                  </p>
                </div>
                <div
                  className={`min-w-[96px] shrink-0 rounded-lg px-2.5 py-1.5 text-center ${
                    significant
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] bg-[var(--surface-alt)] text-[var(--dim)]"
                  }`}
                >
                  <span className="block text-lg leading-tight font-bold">{stars(pair.p)}</span>
                  <span className="font-mono-num block text-xs font-semibold">
                    {formatP(pair.p)}
                  </span>
                  <span className="block text-[11px]">
                    {significant ? "Significant" : "Not significant"}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Not enough data for a group-vs-group test on Day {day} yet — each group needs at
          least 2 scored mice that day (currently{" "}
          {groupLabels.map((label, idx) => `${label} n=${values[idx]?.length ?? 0}`).join(" · ")}
          ).
        </p>
      )}
      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
        {testName}, Day {day}. Significance levels: * p &lt; 0.05 · ** p &lt; 0.01 · *** p
        &lt; 0.001 · **** p &lt; 0.0001 · ns = not significant (p ≥ 0.05). Exact p-values are
        shown for every pair. Checking several days is exploratory and is not corrected across
        days.
        {note ? ` ${note}` : ""}
      </p>
    </div>
  );
}

/* ---------- Final picture: every group compared with Control ---------- */

interface VsControlComparison {
  /** Index of the group being compared with the reference/control group. */
  other: number;
  p: number;
  /** Mean difference, other group − control. */
  diff: number;
  ciLow: number;
  ciHigh: number;
}

/** Only the comparisons against the control/reference group (not every pair),
 *  ordered shortest bracket first so brackets stack without crossing. */
function vsControlComparisons(
  values: number[][],
  controlIdx: number,
): VsControlComparison[] {
  return pairwiseComparisons(values)
    .filter((pair) => pair.i === controlIdx || pair.j === controlIdx)
    .map((pair) => {
      const other = pair.i === controlIdx ? pair.j : pair.i;
      // pairwiseComparisons reports diff as i − j; we want other − control.
      const flip = pair.i === controlIdx;
      return {
        other,
        p: pair.p,
        diff: flip ? -pair.diff : pair.diff,
        ciLow: flip ? -pair.ciHigh : pair.ciLow,
        ciHigh: flip ? -pair.ciLow : pair.ciHigh,
      };
    })
    .sort((a, b) => Math.abs(a.other - controlIdx) - Math.abs(b.other - controlIdx));
}

/** The control group is the one named "Control"; when blinded, codes must not
 *  reveal which group is the control, so the first group is the reference and
 *  the user can pick another code. */
function referenceGroupIndex(detail: Detail): number {
  if (detail.experiment.blinded) return 0;
  const idx = detail.groups.findIndex((g) => /control/i.test(g.name));
  return idx >= 0 ? idx : 0;
}

interface FinalFigureDot {
  gi: number;
  value: number;
  mouse: string;
}

/** Publication-style final-day picture, as in published colitis figures:
 *  mean ± SEM bars with one dot per mouse, and a significance bracket from
 *  Control to every other group labelled with stars AND the exact p-value on
 *  the graph itself. Mean ± SEM and n are printed under each group, so the
 *  downloaded SVG/PNG carries the values too. */
function FinalVsControlFigure({
  title,
  yLabel,
  unit,
  day,
  groupLabels,
  groupColors,
  values,
  dots,
  controlIdx,
  display = "stars",
}: {
  title: string;
  yLabel: string;
  unit: string;
  day: number;
  groupLabels: string[];
  groupColors: string[];
  values: number[][];
  dots: FinalFigureDot[];
  controlIdx: number;
  display?: SigDisplay;
}) {
  const summaries = values.map((vals) => descriptive(vals));
  const comparisons = vsControlComparisons(values, controlIdx);
  const controlLabel = groupLabels[controlIdx] ?? "Control";
  const validCount = values.filter((v) => v.length > 0).length;
  const testName = validCount > 2 ? "Tukey HSD" : "Welch's t-test";
  const allValues = [
    ...dots.map((d) => d.value),
    ...summaries.flatMap((d) => (d ? [d.mean - d.sem, d.mean + d.sem] : [])),
  ];
  if (!allValues.length) {
    return (
      <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-alt)] p-6 text-center text-sm text-[var(--dim)]">
        No {title} values on Day {day} yet — enter them in the Daily Sheet and the final
        comparison with {controlLabel} will appear here.
      </p>
    );
  }
  const rawMin = Math.min(0, ...allValues);
  const rawMax = Math.max(0, ...allValues);
  const range = rawMax - rawMin || 1;
  const yMax = rawMax + range * 0.22;
  const yMin = rawMin < 0 ? rawMin - range * 0.18 : 0;
  const W = 640;
  const left = 74;
  const right = 20;
  const plotW = W - left - right;
  const plotH = 300;
  const bracketLevels = Math.max(1, comparisons.length);
  const plotTop = 108 + (bracketLevels - 1) * 50;
  const axisY = plotTop + plotH;
  const nameParts = groupLabels.map((label) => label.split(" + "));
  const maxNameLines = Math.max(1, ...nameParts.map((parts) => parts.length));
  const nameY = axisY + 24;
  const valueY = nameY + maxNameLines * 18 + 2;
  const nY = valueY + 18;
  const refY = nY + 17;
  const footnoteY = refY + 28;
  const H = footnoteY + 30;
  const y = (v: number) => plotTop + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const slot = plotW / Math.max(1, groupLabels.length);
  const barW = Math.min(96, slot * 0.54);
  const cx = (i: number) => left + slot * i + slot / 2;
  const ticks = Array.from({ length: 6 }, (_, i) => yMin + ((yMax - yMin) / 5) * i);
  const jitter = [-18, 0, 18, -9, 9, -24, 24, -4, 4, 13];
  const ariaText = `${title}, Day ${day}, each group compared with ${controlLabel} (${testName}). ${comparisons
    .map(
      (c) =>
        `${groupLabels[c.other]} vs ${controlLabel}: ${stars(c.p)}, ${formatP(c.p)}`,
    )
    .join(". ")}`;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      className="h-auto w-full"
      role="img"
      aria-label={ariaText}
      fontFamily="system-ui, sans-serif"
    >
      <text x={16} y={30} fontSize={23} fontWeight={700} fill="var(--text)">
        {title} — Day {day}
      </text>
      <text x={16} y={54} fontSize={15} fill="var(--dim)">
        Every group vs {controlLabel} ({testName}) ·{" "}
        {display === "p"
          ? "exact p-value"
          : display === "both"
            ? "stars + exact p-value"
            : "stars"}{" "}
        on each bracket
      </text>
      {ticks.map((tick) => (
        <g key={tick}>
          <line x1={left} x2={W - right} y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeDasharray="3 3" />
          <text x={left - 8} y={y(tick) + 4} textAnchor="end" fontSize={13} fill="var(--dim)">
            {fmt(Math.abs(tick) < 0.005 ? 0 : tick, Math.abs(tick) < 2 ? 2 : Math.abs(tick) < 20 ? 1 : 0)}
          </text>
        </g>
      ))}
      <line x1={left} x2={left} y1={plotTop - 8} y2={axisY} stroke="var(--dim)" />
      <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} stroke="var(--dim)" strokeWidth={1.4} />
      <text
        x={22}
        y={plotTop + plotH / 2}
        textAnchor="middle"
        fontSize={15}
        fill="var(--text)"
        transform={`rotate(-90 22 ${plotTop + plotH / 2})`}
      >
        {yLabel}
      </text>
      {groupLabels.map((label, i) => {
        const d = summaries[i] ?? null;
        const color = groupColors[i] ?? "#888";
        const isControl = i === controlIdx;
        const groupDots = dots.filter((dot) => dot.gi === i);
        return (
          <g key={`${label}-${i}`}>
            {d && (
              <>
                <rect
                  x={cx(i) - barW / 2}
                  y={Math.min(y(d.mean), y(0))}
                  width={barW}
                  height={Math.max(0, Math.abs(y(0) - y(d.mean)))}
                  fill={color}
                  fillOpacity={isControl ? 0.65 : 0.45}
                  stroke={color}
                  strokeWidth={isControl ? 3 : 1.6}
                />
                <line x1={cx(i)} x2={cx(i)} y1={y(d.mean + d.sem)} y2={y(d.mean - d.sem)} stroke={color} strokeWidth={2.2} />
                <line x1={cx(i) - 11} x2={cx(i) + 11} y1={y(d.mean + d.sem)} y2={y(d.mean + d.sem)} stroke={color} strokeWidth={2.2} />
                <line x1={cx(i) - 11} x2={cx(i) + 11} y1={y(d.mean - d.sem)} y2={y(d.mean - d.sem)} stroke={color} strokeWidth={2.2} />
              </>
            )}
            {groupDots.map((dot, di) => (
              <circle
                key={`${dot.mouse}-${di}`}
                cx={cx(i) + (groupDots.length > 1 ? (jitter[di % jitter.length] ?? 0) : 0)}
                cy={y(dot.value)}
                r={5.5}
                fill={color}
                stroke="#ffffff"
                strokeWidth={1.4}
              >
                <title>{`${dot.mouse}: ${fmt(dot.value, 2)}${unit}`}</title>
              </circle>
            ))}
            <text x={cx(i)} y={nameY} textAnchor="middle" fontSize={17} fontWeight={700} fill="var(--text)">
              {(nameParts[i] ?? [label]).map((part, pi) => (
                <tspan key={part} x={cx(i)} dy={pi === 0 ? 0 : 18}>
                  {pi === 0 ? part : `+ ${part}`}
                </tspan>
              ))}
            </text>
            <text x={cx(i)} y={valueY} textAnchor="middle" fontSize={16} fontWeight={600} fill="var(--text)">
              {d
                ? d.n > 1
                  ? `${fmt(d.mean, 2)} ± ${fmt(d.sem, 2)}${unit}`
                  : `${fmt(d.mean, 2)}${unit}`
                : "no data"}
            </text>
            <text x={cx(i)} y={nY} textAnchor="middle" fontSize={13} fill="var(--dim)">
              n={d?.n ?? 0}
            </text>
            {isControl && (
              <text x={cx(i)} y={refY} textAnchor="middle" fontSize={12.5} fontWeight={700} fill="var(--accent)">
                (reference)
              </text>
            )}
          </g>
        );
      })}
      {comparisons.map((comparison, level) => {
        const bracketY = plotTop - 20 - level * 50;
        const x1 = cx(controlIdx);
        const x2 = cx(comparison.other);
        const labelX = Math.min(W - 112, Math.max(112, (x1 + x2) / 2));
        return (
          <g key={comparison.other} stroke="var(--text)" strokeWidth={1.8}>
            <path
              d={`M ${x1} ${bracketY + 10} L ${x1} ${bracketY} L ${x2} ${bracketY} L ${x2} ${bracketY + 10}`}
              fill="none"
            />
            <text
              x={labelX}
              y={bracketY - 8}
              textAnchor="middle"
              fontSize={24}
              fontWeight={800}
              fill="var(--text)"
              stroke="none"
            >
              {sigLabel(comparison.p, display)}
            </text>
          </g>
        );
      })}
      <text x={16} y={footnoteY} fontSize={12.5} fill="var(--dim)">
        {"Mean ± SEM under each group · dot = one mouse · bracket = group vs " + controlLabel}
      </text>
      <text x={16} y={footnoteY + 17} fontSize={12.5} fill="var(--dim)">
        {"* p < 0.05 · ** p < 0.01 · *** p < 0.001 · **** p < 0.0001 · ns = not significant (p ≥ 0.05)"}
      </text>
    </svg>
  );
}

/** The exact values behind the final picture, one row per group vs Control. */
function FinalVsControlTable({
  title,
  unit,
  diffUnit,
  day,
  groupLabels,
  groupColors,
  values,
  controlIdx,
}: {
  title: string;
  unit: string;
  diffUnit: string;
  day: number;
  groupLabels: string[];
  groupColors: string[];
  values: number[][];
  controlIdx: number;
}) {
  const comparisons = vsControlComparisons(values, controlIdx);
  const controlLabel = groupLabels[controlIdx] ?? "Control";
  const controlDesc = descriptive(values[controlIdx] ?? []);
  const meanSem = (idx: number) => {
    const d = descriptive(values[idx] ?? []);
    if (!d) return "no data (n=0)";
    return d.n > 1
      ? `${fmt(d.mean, 2)} ± ${fmt(d.sem, 2)}${unit} (n=${d.n})`
      : `${fmt(d.mean, 2)}${unit} (n=${d.n})`;
  };
  const dot = (idx: number) => (
    <span
      className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
      style={{ backgroundColor: groupColors[idx] ?? "#888" }}
      aria-hidden
    />
  );
  return (
    <div className="mt-4">
      <h4 className="font-display text-lg font-semibold">
        {title} — Day {day} values vs {controlLabel}
      </h4>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left">
              <th className="py-1.5 pr-3 font-semibold">Comparison</th>
              <th className="py-1.5 pr-3 font-semibold">Group mean ± SEM</th>
              <th className="py-1.5 pr-3 font-semibold">{controlLabel} mean ± SEM</th>
              <th className="py-1.5 pr-3 font-semibold">Difference vs {controlLabel}</th>
              <th className="py-1.5 font-semibold">Significance</th>
            </tr>
          </thead>
          <tbody>
            {groupLabels.map((label, idx) => {
              if (idx === controlIdx) return null;
              const comparison = comparisons.find((c) => c.other === idx);
              return (
                <tr key={`${label}-${idx}`} className="border-b border-[var(--border)] last:border-0">
                  <td className="py-2 pr-3 font-semibold">
                    {dot(idx)}
                    {label} <span className="font-normal text-[var(--dim)]">vs</span>{" "}
                    {dot(controlIdx)}
                    {controlLabel}
                  </td>
                  <td className="font-mono-num py-2 pr-3">{meanSem(idx)}</td>
                  <td className="font-mono-num py-2 pr-3">
                    {controlDesc ? meanSem(controlIdx) : "no data (n=0)"}
                  </td>
                  <td className="font-mono-num py-2 pr-3">
                    {comparison
                      ? `${comparison.diff > 0 ? "+" : ""}${fmt(comparison.diff, 2)} ${diffUnit} (95% CI ${fmt(comparison.ciLow, 2)} to ${fmt(comparison.ciHigh, 2)})`
                      : "—"}
                  </td>
                  <td className="py-2">
                    {comparison ? (
                      <span className="font-mono-num font-bold">
                        {stars(comparison.p)} {formatP(comparison.p)}
                        <span className="ml-2 font-sans text-xs font-semibold text-[var(--dim)]">
                          {comparison.p < 0.05 ? "Significant" : "Not significant"}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[var(--dim)]">
                        Not enough data yet (each group needs n ≥ 2)
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** User option: show significance on the graphs as stars, as the exact
 *  p-value, or both. Applies to the endpoint labels on the line graphs, the
 *  final-picture brackets, and the downloaded SVG/PNG graphs. */
function SigDisplayToggle({
  value,
  onChange,
}: {
  value: SigDisplay;
  onChange: (display: SigDisplay) => void;
}) {
  const options: { key: SigDisplay; label: string }[] = [
    { key: "stars", label: "Stars **** / ns" },
    { key: "p", label: "p-value" },
    { key: "both", label: "Both" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-bold">Show significance as:</span>
      <div
        className="flex overflow-hidden rounded-lg border border-[var(--border)]"
        role="group"
        aria-label="Show significance as stars, p-value, or both"
      >
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            aria-pressed={value === option.key}
            onClick={() => onChange(option.key)}
            className={`min-h-11 px-3.5 text-sm font-bold ${
              value === option.key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <span className="text-xs text-[var(--dim)]">
        * vs Control · ns = not significant vs Control
      </span>
    </div>
  );
}

/** Demo check panel: DEMO CHECK is designed so one group is ns vs Control and
 *  another is **** vs Control at the endpoint; DEMO CHECK 2 (reshuffled,
 *  4 groups) is a gradient — DSS ****, partially effective Treatment A
 *  *** (weight loss) / ** (DAI), stronger Treatment B borderline * (weight
 *  loss) but ns (DAI), all vs Control. The verdict part sits at the top of
 *  Graphs & Stats so the contrast is seen immediately; the raw part (under
 *  the final picture) prints every mouse's raw values plus a CSV download,
 *  so the mean ± SEM, stars/ns and p-values can be re-analysed independently
 *  in Excel / Prism / R. */
function DemoCheckPanel({
  detail,
  controlIdx,
  part,
}: {
  detail: Detail;
  controlIdx: number;
  part: "verdict" | "raw";
}) {
  const exp = detail.experiment;
  const isCheck2 = exp.name.startsWith("DEMO CHECK 2");
  const groupLabels = detail.groups.map((g) =>
    exp.blinded ? `Code ${g.blindCode}` : g.name,
  );
  const controlLabel = groupLabels[controlIdx] ?? "Control";
  const days = [...new Set(detail.scores.map((s) => s.day))].sort((a, b) => a - b);
  const endpointDay = days.length ? Math.max(...days) : 0;
  const scoreByMouseDay = new Map(detail.scores.map((s) => [`${s.mouseId}:${s.day}`, s]));

  const rows = detail.groups.flatMap((group, gi) =>
    detail.mice
      .filter((m) => m.groupId === group.id && m.status !== "excluded")
      .map((mouse) => {
        const baseline =
          effectiveBaseline(
            mouse.baselineWeightG,
            detail.scores.filter((sc) => sc.mouseId === mouse.id),
          )?.weight ?? null;
        const byDay = days.map((day) => {
          const score = scoreByMouseDay.get(`${mouse.id}:${day}`);
          const dai = computeDai(
            baseline,
            score?.weightG ?? null,
            score?.stoolScore ?? null,
            score?.bleedingScore ?? null,
            exp.daiScale,
            exp.weightBands,
          );
          return { day, score, dai };
        });
        const endpoint = byDay.find((d) => d.day === endpointDay);
        return { gi, group, mouse, baseline, byDay, endpoint };
      }),
  );
  const valuesFor = (metric: "weightLoss" | "dai"): number[][] =>
    detail.groups.map((_, gi) =>
      rows
        .filter((r) => r.gi === gi)
        .map((r) =>
          metric === "weightLoss"
            ? (r.endpoint?.dai.lossPct ?? null)
            : exp.daiMode === "sum"
              ? (r.endpoint?.dai.daiSum ?? null)
              : (r.endpoint?.dai.daiMean ?? null),
        )
        .filter((v): v is number => v !== null),
    );
  const lossValues = valuesFor("weightLoss");
  const daiValues = valuesFor("dai");
  const lossComparisons = vsControlComparisons(lossValues, controlIdx);
  const daiComparisons = vsControlComparisons(daiValues, controlIdx);
  const testName =
    detail.groups.filter((_, gi) => (lossValues[gi]?.length ?? 0) > 0).length > 2
      ? "Tukey HSD after one-way ANOVA"
      : "Welch's unpaired t-test";
  const meanSemText = (values: number[], unit: string) => {
    const d = descriptive(values);
    if (!d) return "no data";
    return d.n > 1
      ? `${fmt(d.mean, 2)} ± ${fmt(d.sem, 2)}${unit} (n=${d.n})`
      : `${fmt(d.mean, 2)}${unit} (n=${d.n})`;
  };

  if (part === "verdict") {
    return (
      <section
        aria-label={
          isCheck2
            ? `Demo check 2 reshuffled: significance gradient versus ${controlLabel}`
            : `Demo check: not significant versus significant versus ${controlLabel}`
        }
        className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
      >
        <h3 className="font-display text-2xl font-semibold">
          {isCheck2
            ? "Demo check 2 — reshuffled: **** vs *** vs * vs ns"
            : "Demo check — ns vs significant, side by side"}
        </h3>
        {isCheck2 ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            Reshuffled sample, different pattern from DEMO CHECK, set up on purpose: at
            Day {endpointDay}, vs {controlLabel} —{" "}
            <strong>DSS should read ****</strong> (weight loss and DAI);{" "}
            <strong>
              DSS + Treatment A (partially effective) should read *** for weight loss and
              ** for DAI
            </strong>{" "}
            — much less disease than DSS, but still significantly different from{" "}
            {controlLabel}, so it must not read ns; and{" "}
            <strong>
              DSS + Treatment B (stronger) should read * for weight loss — borderline
              significant — but ns for DAI
            </strong>
            . The verdict is per group <em>and</em> per metric: the same treatment can be
            * on one measure and ns on another. If the labels below match that, the
            significance identification is working. The same verdict is on the graphs
            (endpoint box + final picture brackets), the raw per-mouse table is under the
            final picture, and every value is also in the Daily Sheet. Test: {testName}.
          </p>
        ) : (
          <p className="mt-1 text-sm text-[var(--dim)]">
            This sample is set up on purpose: at Day {endpointDay},{" "}
            <strong>DSS should read **** — significantly different from {controlLabel}</strong>,
            and{" "}
            <strong>
              DSS + Treatment should read ns — not significantly different from {controlLabel}
            </strong>{" "}
            (treatment rescued back to {controlLabel} level), for both weight loss and DAI.
            If the labels below match that, the significance identification is working. The
            same verdict is on the graphs (endpoint box + final picture brackets), the raw
            per-mouse table is under the final picture, and every value is also in the Daily
            Sheet. Test: {testName}.
          </p>
        )}
        <p className="font-mono-num mt-2 text-sm">
          {controlLabel} reference, Day {endpointDay}: weight loss{" "}
          {meanSemText(lossValues[controlIdx] ?? [], "%")} · DAI{" "}
          {meanSemText(daiValues[controlIdx] ?? [], "")}
        </p>
        <div className={`mt-3 grid gap-3 sm:grid-cols-2 ${isCheck2 ? "lg:grid-cols-3" : ""}`}>
          {detail.groups.map((group, gi) => {
            if (gi === controlIdx) return null;
            const loss = lossComparisons.find((c) => c.other === gi);
            const dai = daiComparisons.find((c) => c.other === gi);
            const metricRow = (
              label: string,
              comparison: VsControlComparison | undefined,
              values: number[],
              unit: string,
            ) => (
              <li className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 text-sm">
                    <span className="font-semibold">{label}</span>
                    <span className="font-mono-num block text-xs text-[var(--dim)]">
                      {meanSemText(values, unit)}
                    </span>
                  </span>
                  {comparison ? (
                    <span
                      className={`shrink-0 text-3xl leading-none font-extrabold ${
                        comparison.p < 0.05 ? "text-[var(--text)]" : "text-[var(--dim)]"
                      }`}
                    >
                      {stars(comparison.p)}
                    </span>
                  ) : (
                    <span className="shrink-0 text-sm text-[var(--dim)]">
                      not enough data
                    </span>
                  )}
                </div>
                {comparison && (
                  <p className="font-mono-num mt-1 text-right text-xs font-semibold text-[var(--dim)]">
                    {formatP(comparison.p)} ·{" "}
                    {comparison.p < 0.05 ? "Significant" : "Not significant"}
                  </p>
                )}
              </li>
            );
            return (
              <div
                key={group.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3"
              >
                <h4 className="font-display text-lg font-semibold">
                  <span
                    className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
                    style={{ backgroundColor: group.color }}
                    aria-hidden
                  />
                  {groupLabels[gi]} vs {controlLabel} — Day {endpointDay}
                </h4>
                <ul className="mt-2 space-y-2">
                  {metricRow("Weight loss (%)", loss, lossValues[gi] ?? [], "%")}
                  {metricRow("DAI", dai, daiValues[gi] ?? [], "")}
                </ul>
              </div>
            );
          })}
        </div>
        {isCheck2 &&
          (() => {
            // Partial rescue check: Treatment A must also be significantly
            // below DSS itself — *** vs Control alone does not prove the
            // treatment did anything.
            const dssIdx = detail.groups.findIndex((g) => g.name === "DSS");
            const aIdx = detail.groups.findIndex((g) => g.name.includes("Treatment A"));
            if (dssIdx < 0 || aIdx < 0) return null;
            const pairP = (values: number[][]) =>
              pairwiseComparisons(values).find(
                (p) =>
                  (p.i === dssIdx && p.j === aIdx) || (p.i === aIdx && p.j === dssIdx),
              )?.p;
            const lossP = pairP(lossValues);
            const daiP = pairP(daiValues);
            if (lossP === undefined || daiP === undefined) return null;
            return (
              <p className="mt-3 text-sm text-[var(--dim)]">
                Partial rescue, checked the other way:{" "}
                <strong>
                  {groupLabels[aIdx]} vs {groupLabels[dssIdx]}
                </strong>{" "}
                at Day {endpointDay} — weight loss{" "}
                <span className="font-mono-num font-bold text-[var(--text)]">
                  {stars(lossP)} {formatP(lossP)}
                </span>
                , DAI{" "}
                <span className="font-mono-num font-bold text-[var(--text)]">
                  {stars(daiP)} {formatP(daiP)}
                </span>
                . So Treatment A is significantly better than DSS <em>and</em> still
                significantly different from {controlLabel} — that is exactly what
                “partially effective” means, and why it reads ***/** vs {controlLabel},
                not ns and not ****.
              </p>
            );
          })()}
      </section>
    );
  }

  const downloadRawCsv = () => {
    const esc = (v: string | number | null | undefined) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const num = (v: number | null | undefined) =>
      v === null || v === undefined ? "" : Math.round(v * 10000) / 10000;
    const lines = [
      [
        "experiment",
        "demo_sample_data",
        "group",
        "mouse",
        "cage",
        "day",
        "baseline_weight_g",
        "weight_g",
        "weight_loss_pct",
        "weight_score",
        "stool_score",
        "blood_score",
        "dai_mean",
        "dai_sum",
        "colon_length_cm",
        "colon_weight_g",
        "spleen_weight_mg",
        "histology_score",
      ].join(","),
    ];
    for (const row of rows) {
      for (const d of row.byDay) {
        lines.push(
          [
            esc(exp.name),
            "yes - designed sample, not real mice",
            esc(groupLabels[row.gi] ?? ""),
            esc(row.mouse.label),
            esc(row.mouse.cage),
            d.day,
            num(row.baseline),
            num(d.score?.weightG),
            num(d.dai.lossPct),
            num(d.dai.weightScore),
            num(d.score?.stoolScore),
            num(d.score?.bleedingScore),
            num(d.dai.daiMean),
            num(d.dai.daiSum),
            num(row.mouse.colonLengthCm),
            num(row.mouse.colonWeightG),
            num(row.mouse.spleenWeightMg),
            num(row.mouse.histologyScore),
          ].join(","),
        );
      }
    }
    download(
      isCheck2 ? "ColitisLab_demo_check2_raw_data.csv" : "ColitisLab_demo_raw_data.csv",
      lines.join("\n"),
      "text/csv",
    );
  };

  return (
    <section
      aria-label="Raw data table, every mouse"
      className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-xl font-semibold">
          Raw data — every mouse, check it yourself
        </h3>
        <button type="button" className={`${btnGhost} ml-auto`} onClick={downloadRawCsv}>
          ⬇ Download raw data CSV
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Designed sample data, not real mice. Weight loss % = (baseline − Day {endpointDay}{" "}
        weight) ÷ baseline × 100 (negative = weight gain). Weight score from the loss %
        bands; DAI (mean) = (weight score + stool + blood) ÷ 3. Group values below are
        mean ± SEM; significance vs {controlLabel} is {testName}. Download the CSV (one
        row per mouse per day) and re-analyse it in Excel, Prism or R —{" "}
        {isCheck2
          ? `you should get DSS ****, DSS + Treatment A *** (weight loss) / ** (DAI), and DSS + Treatment B * (weight loss) / ns (DAI) vs ${controlLabel}.`
          : `you should get DSS **** and DSS + Treatment ns vs ${controlLabel}.`}{" "}
        The same raw values are in the Daily Sheet, and the full export (Excel / Prism
        .pzfx) is in the Export tab.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left">
              <th className="py-1.5 pr-3 font-semibold">Group vs {controlLabel}</th>
              <th className="py-1.5 pr-3 font-semibold">Day {endpointDay} weight loss, mean ± SEM</th>
              <th className="py-1.5 pr-3 font-semibold">Significance</th>
              <th className="py-1.5 pr-3 font-semibold">Day {endpointDay} DAI, mean ± SEM</th>
              <th className="py-1.5 font-semibold">Significance</th>
            </tr>
          </thead>
          <tbody>
            {detail.groups.map((group, gi) => {
              const loss = lossComparisons.find((c) => c.other === gi);
              const dai = daiComparisons.find((c) => c.other === gi);
              const sigCell = (comparison: VsControlComparison | undefined) =>
                gi === controlIdx ? (
                  <span className="text-[var(--dim)]">reference</span>
                ) : comparison ? (
                  <span className="font-mono-num font-bold">
                    {stars(comparison.p)} {formatP(comparison.p)}
                    <span className="ml-1.5 font-sans text-xs font-semibold text-[var(--dim)]">
                      {comparison.p < 0.05 ? "Significant" : "Not significant"}
                    </span>
                  </span>
                ) : (
                  "—"
                );
              return (
                <tr key={group.id} className="border-b border-[var(--border)] last:border-0">
                  <td className="py-2 pr-3 font-semibold">
                    <span
                      className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
                      style={{ backgroundColor: group.color }}
                      aria-hidden
                    />
                    {groupLabels[gi]}
                  </td>
                  <td className="font-mono-num py-2 pr-3">
                    {meanSemText(lossValues[gi] ?? [], "%")}
                  </td>
                  <td className="py-2 pr-3">{sigCell(loss)}</td>
                  <td className="font-mono-num py-2 pr-3">
                    {meanSemText(daiValues[gi] ?? [], "")}
                  </td>
                  <td className="py-2">{sigCell(dai)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[980px] border-collapse text-sm">
          <caption className="py-1 text-left text-sm font-semibold">
            Per-mouse raw values: body weight (g) by day, then Day {endpointDay} scores
          </caption>
          <thead>
            <tr className="border-b border-[var(--border)] text-left">
              <th className="py-1.5 pr-3 font-semibold">Group</th>
              <th className="py-1.5 pr-3 font-semibold">Mouse</th>
              {days.map((day) => (
                <th key={day} className="font-mono-num py-1.5 pr-3 font-semibold">
                  Day {day} (g)
                </th>
              ))}
              <th className="py-1.5 pr-3 font-semibold">Loss % Day {endpointDay}</th>
              <th className="py-1.5 pr-3 font-semibold">Stool</th>
              <th className="py-1.5 pr-3 font-semibold">Blood</th>
              <th className="py-1.5 pr-3 font-semibold">Weight score</th>
              <th className="py-1.5 pr-3 font-semibold">DAI</th>
              <th className="py-1.5 font-semibold">Colon (cm)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.mouse.id}
                className="border-b border-[var(--border)] last:border-0"
              >
                <td className="py-1.5 pr-3 font-semibold">
                  <span
                    className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
                    style={{ backgroundColor: row.group.color }}
                    aria-hidden
                  />
                  {groupLabels[row.gi]}
                </td>
                <td className="font-mono-num py-1.5 pr-3">{row.mouse.label}</td>
                {row.byDay.map((d) => (
                  <td key={d.day} className="font-mono-num py-1.5 pr-3">
                    {d.score?.weightG !== null && d.score?.weightG !== undefined
                      ? fmt(d.score.weightG, 1)
                      : "—"}
                  </td>
                ))}
                <td className="font-mono-num py-1.5 pr-3 font-bold">
                  {fmt(row.endpoint?.dai.lossPct, 2)}
                </td>
                <td className="font-mono-num py-1.5 pr-3">
                  {row.endpoint?.score?.stoolScore ?? "—"}
                </td>
                <td className="font-mono-num py-1.5 pr-3">
                  {row.endpoint?.score?.bleedingScore ?? "—"}
                </td>
                <td className="font-mono-num py-1.5 pr-3">
                  {row.endpoint?.dai.weightScore ?? "—"}
                </td>
                <td className="font-mono-num py-1.5 pr-3 font-bold">
                  {fmt(
                    exp.daiMode === "sum"
                      ? row.endpoint?.dai.daiSum
                      : row.endpoint?.dai.daiMean,
                    2,
                  )}
                </td>
                <td className="font-mono-num py-1.5">
                  {fmt(row.mouse.colonLengthCm, 1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function GraphsTab({
  detail,
  sigDisplay,
  onSigDisplayChange,
  onOpenDemo,
  openingDemo,
}: {
  detail: Detail;
  sigDisplay: SigDisplay;
  onSigDisplayChange: (display: SigDisplay) => void;
  onOpenDemo?: () => void;
  openingDemo?: boolean;
}) {
  const exp = detail.experiment;
  // Clean graphs by default: ONE mean ± SEM line per group only.
  // Individual mouse lines appear only if the user turns the toggle on.
  // A single-mouse experiment still shows its line (the group mean, n=1).
  const [individual, setIndividual] = useState(false);
  const lastScoredDay = detail.scores.length
    ? Math.max(...detail.scores.map((s) => s.day))
    : 0;
  const [statsMetric, setStatsMetric] = useState<MetricKey>("weightLoss");
  const [statsDay, setStatsDay] = useState(lastScoredDay);
  // Day chosen for the group-vs-group significance shown on/under the weight
  // loss and DAI graphs; null follows the latest scored day automatically.
  const [lossSigDayPick, setLossSigDayPick] = useState<number | null>(null);
  const [daiSigDayPick, setDaiSigDayPick] = useState<number | null>(null);
  const lossSigDay = lossSigDayPick ?? lastScoredDay;
  const daiSigDay = daiSigDayPick ?? lastScoredDay;
  const scoredDays = [...new Set(detail.scores.map((s) => s.day))].sort((a, b) => a - b);
  // Reference group for the final picture: the group named Control by
  // default (first group when blinded); the user can pick another group.
  const [referencePick, setReferencePick] = useState<number | null>(null);
  const detectedControlIdx = referenceGroupIndex(detail);
  const controlIdx =
    referencePick !== null && referencePick < detail.groups.length
      ? referencePick
      : detectedControlIdx;
  const weightRef = useRef<HTMLDivElement>(null);
  const lossRef = useRef<HTMLDivElement>(null);
  const daiRef = useRef<HTMLDivElement>(null);
  const finalLossRef = useRef<HTMLDivElement>(null);
  const finalDaiRef = useRef<HTMLDivElement>(null);
  const colonRef = useRef<HTMLDivElement>(null);
  const histoRef = useRef<HTMLDivElement>(null);

  const groupLabel = (g: Group) => (exp.blinded ? `Code ${g.blindCode}` : g.name);
  const groupLabels = detail.groups.map(groupLabel);
  const groupColors = detail.groups.map((g) => g.color);
  const maxDay = Math.max(totalTimelineDays(exp), ...detail.scores.map((s) => s.day), 0);
  const days = Array.from({ length: maxDay + 1 }, (_, d) => d);
  const scoreByMouseDay = new Map(detail.scores.map((s) => [`${s.mouseId}:${s.day}`, s]));

  const baselineFor = (mouse: Mouse) =>
    effectiveBaseline(
      mouse.baselineWeightG,
      detail.scores.filter((sc) => sc.mouseId === mouse.id),
    );
  const autoBaselineMice = detail.mice
    .filter((m) => m.status !== "excluded")
    .map((m) => ({ mouse: m, base: baselineFor(m) }))
    .filter((x) => x.base?.auto);

  const metricValue = (mouse: Mouse, metric: MetricKey, day: number): number | null => {
    if (metric === "colon") return mouse.colonLengthCm;
    if (metric === "colonWeight") return mouse.colonWeightG;
    if (metric === "spleenWeight") return mouse.spleenWeightMg;
    if (metric === "histology") return mouse.histologyScore;
    if (metric === "tumorCount") return mouse.tumorCount;
    if (metric === "largestTumor") return mouse.largestTumorMm;
    const score = scoreByMouseDay.get(`${mouse.id}:${day}`);
    if (!score) return null;
    const dai = computeDai(
      baselineFor(mouse)?.weight ?? null,
      score.weightG,
      score.stoolScore,
      score.bleedingScore,
      exp.daiScale,
      exp.weightBands,
    );
    if (metric === "weightPct") return dai.weightPct;
    if (metric === "weightLoss") return dai.lossPct;
    return exp.daiMode === "sum" ? dai.daiSum : dai.daiMean;
  };

  const groupValuesFor = (metric: MetricKey, day: number): number[][] =>
    detail.groups.map((g) =>
      detail.mice
        .filter((m) => m.groupId === g.id && m.status !== "excluded")
        .map((m) => metricValue(m, metric, day))
        .filter((v): v is number => v !== null),
    );

  /** Area under the curve per mouse (trapezoidal, over scored days). */
  const aucGroupValues = (metric: "weightLoss" | "dai"): number[][] =>
    detail.groups.map((g) =>
      detail.mice
        .filter((m) => m.groupId === g.id && m.status !== "excluded")
        .map((m) => {
          const points = days
            .map((d) => ({ d, v: metricValue(m, metric, d) }))
            .filter((p): p is { d: number; v: number } => p.v !== null);
          if (points.length < 2) return null;
          let auc = 0;
          for (let i = 1; i < points.length; i++) {
            const prev = points[i - 1] as { d: number; v: number };
            const cur = points[i] as { d: number; v: number };
            auc += ((prev.v + cur.v) / 2) * (cur.d - prev.d);
          }
          return auc;
        })
        .filter((v): v is number => v !== null),
    );

  const buildSeries = (metric: MetricKey) =>
    days.map((day) => {
      const row: Record<string, number | string | [number, number] | null> = { day };
      detail.groups.forEach((g, gi) => {
        const values = groupValuesFor(metric, day)[gi] ?? [];
        const stats = meanSem(values);
        row[`g${g.id}`] = stats ? Math.round(stats.mean * 100) / 100 : null;
        row[`g${g.id}_err`] = stats ? [stats.sem, stats.sem] : [0, 0];
        row[`g${g.id}_n`] = stats?.n ?? 0;
      });
      if (individual) {
        for (const mouse of detail.mice) {
          row[`m${mouse.id}`] =
            mouse.status === "excluded" ? null : metricValue(mouse, metric, day);
        }
      }
      return row;
    });

  const weightData = buildSeries("weightPct");
  const lossData = buildSeries("weightLoss");
  const daiData = buildSeries("dai");
  // Endpoint labels compare every group vs Control (stars, or ns).
  const sigOptions = { controlIdx, groupColors };
  // Stars/ns for every day at the top of each line graph, a large endpoint
  // box at the right end, and one label beside each line's final point.
  const weightSig = buildDaySignificance(
    days,
    groupLabels,
    (day) => groupValuesFor("weightPct", day),
    sigOptions,
  );
  const lossSig = buildDaySignificance(
    days,
    groupLabels,
    (day) => groupValuesFor("weightLoss", day),
    sigOptions,
  );
  const daiSig = buildDaySignificance(
    days,
    groupLabels,
    (day) => groupValuesFor("dai", day),
    sigOptions,
  );
  // Final picture: latest scored day for each measure, every group vs Control.
  const controlLabel = groupLabels[controlIdx] ?? "Control";
  const finalDayFor = (metric: "weightLoss" | "dai"): number => {
    const scored = days.filter((day) =>
      groupValuesFor(metric, day).some((vals) => vals.length > 0),
    );
    return scored.length ? Math.max(...scored) : lastScoredDay;
  };
  const finalLossDay = finalDayFor("weightLoss");
  const finalDaiDay = finalDayFor("dai");
  const timeDots = (metric: "weightLoss" | "dai", day: number): FinalFigureDot[] =>
    detail.mice
      .filter((m) => m.status !== "excluded")
      .map((m) => {
        const gi = detail.groups.findIndex((x) => x.id === m.groupId);
        const value = metricValue(m, metric, day);
        return value === null || gi < 0 ? null : { gi, value, mouse: m.label };
      })
      .filter((d): d is FinalFigureDot => d !== null);

  const endpointData = (metric: EndpointMetric) =>
    detail.groups.map((g, gi) => {
      const values = groupValuesFor(metric, 0)[gi] ?? [];
      const stats = meanSem(values);
      return {
        name: groupLabel(g),
        mean: stats ? Math.round(stats.mean * 100) / 100 : null,
        err: stats ? ([stats.sem, stats.sem] as [number, number]) : ([0, 0] as [number, number]),
        n: stats?.n ?? 0,
        fill: g.color,
      };
    });
  const endpointDots = (metric: EndpointMetric) =>
    detail.mice
      .filter((m) => m.status !== "excluded")
      .map((m) => {
        const gi = detail.groups.findIndex((x) => x.id === m.groupId);
        const g = detail.groups[gi];
        const value = metricValue(m, metric, 0);
        return value === null || !g
          ? null
          : { name: groupLabel(g), value, mouse: m.label, fill: g.color, gi };
      })
      .filter(
        (d): d is { name: string; value: number; mouse: string; fill: string; gi: number } =>
          d !== null,
      );

  const colonData = endpointData("colon");
  const colonWeightData = endpointData("colonWeight");
  const spleenData = endpointData("spleenWeight");
  const histoData = endpointData("histology");
  const tumorData = endpointData("tumorCount");
  const largestTumorData = endpointData("largestTumor");
  const hasColon = colonData.some((d) => d.mean !== null);
  const hasColonWeight = colonWeightData.some((d) => d.mean !== null);
  const hasSpleen = spleenData.some((d) => d.mean !== null);
  const hasHisto = histoData.some((d) => d.mean !== null);
  const hasTumor = tumorData.some((d) => d.mean !== null);
  const hasLargestTumor = largestTumorData.some((d) => d.mean !== null);
  const colonWeightRef = useRef<HTMLDivElement>(null);
  const spleenRef = useRef<HTMLDivElement>(null);
  const tumorRef = useRef<HTMLDivElement>(null);
  const largestTumorRef = useRef<HTMLDivElement>(null);
  const hasScores = detail.scores.some(
    (sc) => sc.weightG !== null || sc.stoolScore !== null || sc.bleedingScore !== null,
  );
  const hasPoints = (data: ReturnType<typeof buildSeries>) =>
    data.some((row) => detail.groups.some((g) => row[`g${g.id}`] !== null && row[`g${g.id}`] !== undefined));
  const paddedDomain = (
    data: ReturnType<typeof buildSeries>,
    include: number,
  ): [number, number] => {
    const values: number[] = [include];
    for (const row of data)
      for (const [key, v] of Object.entries(row))
        if ((key.startsWith("g") || key.startsWith("m")) && typeof v === "number" && !key.endsWith("_n"))
          values.push(v);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = Math.max(2, (max - min) * 0.2);
    return [Math.floor(min - pad), Math.ceil(max + pad)];
  };
  const chartPlaceholder = (text: string) => (
    <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-alt)] p-6 text-center">
      <p className="text-sm font-medium text-[var(--dim)]">{text}</p>
    </div>
  );

  const svgString = (ref: React.RefObject<HTMLDivElement | null>): string | null => {
    const svg = ref.current?.querySelector("svg");
    if (!svg) return null;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("width", "100%");
    bg.setAttribute("height", "100%");
    bg.setAttribute("fill", "#ffffff");
    clone.insertBefore(bg, clone.firstChild);
    return new XMLSerializer()
      .serializeToString(clone)
      .replaceAll("var(--border)", "#d9e4e6")
      .replaceAll("var(--danger)", "#b42318")
      .replaceAll("var(--dim)", "#5a6e73")
      .replaceAll("var(--surface-alt)", "#eef4f4")
      .replaceAll("var(--surface)", "#ffffff")
      .replaceAll("var(--accent)", "#0b5563")
      .replaceAll("var(--text)", "#12262b");
  };
  const downloadSvg = (ref: React.RefObject<HTMLDivElement | null>, filename: string) => {
    const text = svgString(ref);
    if (text) download(filename, text, "image/svg+xml");
  };
  const downloadPng = (ref: React.RefObject<HTMLDivElement | null>, filename: string) => {
    const text = svgString(ref);
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      const scale = 3;
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) return;
      ctx2d.fillStyle = "#ffffff";
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
      ctx2d.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const pngUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = pngUrl;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(pngUrl);
      }, "image/png");
    };
    img.src = url;
  };
  const chartButtons = (ref: React.RefObject<HTMLDivElement | null>, base: string) => (
    <span className="ml-auto flex gap-1.5">
      <button type="button" className={btnGhost} aria-label={`Download ${base} graph as SVG`} onClick={() => downloadSvg(ref, `ColitisLab_${base}.svg`)}>
        SVG
      </button>
      <button type="button" className={btnGhost} aria-label={`Download ${base} graph as PNG`} onClick={() => downloadPng(ref, `ColitisLab_${base}.png`)}>
        PNG
      </button>
    </span>
  );

  const lineChart = (
    data: ReturnType<typeof buildSeries>,
    yLabel: string,
    domain: [number | string, number | string],
    referenceY?: number,
    referenceLabel?: string,
    significance?: DaySignificance | null,
  ) => (
    <ResponsiveContainer
      width="100%"
      height={320 + (significance ? significance.topMargin - 12 : 0)}
    >
      <LineChart
        data={data}
        margin={{
          top: significance?.topMargin ?? 12,
          // Room at the right end for the label beside each line's final
          // point, so it is never clipped.
          right: significance ? (sigDisplay === "stars" ? 60 : 92) : 16,
          bottom: 8,
          left: 0,
        }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="day" type="number" domain={[0, maxDay]} tickCount={maxDay + 1} label={{ value: "Days", position: "insideBottom", offset: -2 }} />
        <YAxis domain={domain} label={{ value: yLabel, angle: -90, position: "insideLeft" }} width={68} />
        <Tooltip />
        <Legend verticalAlign="bottom" />
        {significance && (
          <Customized
            component={
              <DaySignificanceLabels
                significance={significance}
                maxDay={maxDay}
                display={sigDisplay}
              />
            }
          />
        )}
        {referenceY !== undefined && (
          <ReferenceLine
            y={referenceY}
            stroke="var(--danger)"
            strokeDasharray="6 4"
            label={{ value: referenceLabel ?? "", fontSize: 11, fill: "var(--danger)" }}
          />
        )}
        {individual &&
          detail.mice.map((mouse) => {
            const g = detail.groups.find((x) => x.id === mouse.groupId);
            const fewMice = detail.mice.length <= 3;
            return (
              <Line
                isAnimationActive={false}
                key={mouse.id}
                type="monotone"
                dataKey={`m${mouse.id}`}
                name={mouse.label}
                stroke={g?.color ?? "#888"}
                strokeOpacity={fewMice ? 0.9 : 0.35}
                strokeWidth={fewMice ? 2 : 1}
                dot={{ r: fewMice ? 4 : 2 }}
                connectNulls
                legendType={detail.mice.length <= 12 ? undefined : "none"}
              />
            );
          })}
        {detail.groups.map((g) => {
          const maxN = Math.max(0, ...data.map((row) => Number(row[`g${g.id}_n`] ?? 0)));
          return (
            <Line
              isAnimationActive={false}
              key={g.id}
              type="monotone"
              dataKey={`g${g.id}`}
              name={
                maxN <= 1
                  ? `${groupLabel(g)} (n=${maxN}, no SEM)`
                  : `${groupLabel(g)} (mean ± SEM, n=${maxN})`
              }
              stroke={g.color}
              strokeWidth={3}
              dot={{ r: 6, strokeWidth: 2, fill: "var(--surface)" }}
              activeDot={{ r: 7 }}
              connectNulls
            >
              {maxN > 1 && (
                <ErrorBar dataKey={`g${g.id}_err`} width={7} strokeWidth={1.6} stroke={g.color} />
              )}
            </Line>
          );
        })}
      </LineChart>
    </ResponsiveContainer>
  );

  const pairwiseSignificance = (values: number[][]) => pairwiseComparisons(values);

  /* Harvest bar plot: mean ± SEM bars, one dot per mouse, and significance
     brackets between groups labelled with stars + exact p-value. */
  const endpointChart = (
    metric: EndpointMetric,
    data: ReturnType<typeof endpointData>,
    yLabel: string,
  ) => {
    const dots = endpointDots(metric);
    const pairs = pairwiseSignificance(groupValuesFor(metric, 0));
    const W = 640;
    const H = 436;
    const left = 72;
    const right = 24;
    const top = 122;
    const bottom = 78;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const maxValue = Math.max(
      0.001,
      ...data.map((d) => (d.mean ?? 0) + (d.err[0] ?? 0)),
      ...dots.map((d) => d.value),
    );
    const yMax = maxValue * 1.5;
    const y = (v: number) => top + plotH - (v / yMax) * plotH;
    const slot = plotW / Math.max(1, data.length);
    const barW = Math.min(92, slot * 0.52);
    const cx = (i: number) => left + slot * i + slot / 2;
    const ticks = Array.from({ length: 6 }, (_, i) => (yMax / 5) * i);
    const orderedPairs = [...pairs].sort((a, b) => a.j - a.i - (b.j - b.i));
    return (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label={`${yLabel} bar plot, mean plus minus SEM, one dot per mouse, significance brackets with exact p-values`}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={W - right} y1={y(tick)} y2={y(tick)} stroke="var(--border)" strokeDasharray="3 3" />
            <text x={left - 8} y={y(tick) + 4} textAnchor="end" fontSize="13" fill="var(--dim)">
              {fmt(tick, tick < 2 ? 2 : tick < 20 ? 1 : 0)}
            </text>
          </g>
        ))}
        <line x1={left} x2={left} y1={top - 30} y2={y(0)} stroke="var(--dim)" />
        <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} stroke="var(--dim)" />
        <text
          x={20}
          y={top + plotH / 2}
          textAnchor="middle"
          fontSize="14"
          fill="var(--text)"
          transform={`rotate(-90 20 ${top + plotH / 2})`}
        >
          {yLabel}
        </text>
        {data.map((d, i) => (
          <g key={d.name}>
            {d.mean !== null && (
              <>
                <rect
                  x={cx(i) - barW / 2}
                  y={y(d.mean)}
                  width={barW}
                  height={Math.max(0, y(0) - y(d.mean))}
                  fill={d.fill}
                  fillOpacity={0.5}
                  stroke={d.fill}
                  strokeWidth={1.5}
                />
                <line x1={cx(i)} x2={cx(i)} y1={y(d.mean + (d.err[0] ?? 0))} y2={y(Math.max(0, d.mean - (d.err[0] ?? 0)))} stroke={d.fill} strokeWidth={2} />
                <line x1={cx(i) - 10} x2={cx(i) + 10} y1={y(d.mean + (d.err[0] ?? 0))} y2={y(d.mean + (d.err[0] ?? 0))} stroke={d.fill} strokeWidth={2} />
                <line x1={cx(i) - 10} x2={cx(i) + 10} y1={y(Math.max(0, d.mean - (d.err[0] ?? 0)))} y2={y(Math.max(0, d.mean - (d.err[0] ?? 0)))} stroke={d.fill} strokeWidth={2} />
              </>
            )}
            {dots
              .filter((dot) => dot.gi === i)
              .map((dot, di, arr) => (
                <circle
                  key={`${dot.mouse}-${di}`}
                  cx={cx(i) + (arr.length > 1 ? ((di % 3) - 1) * 13 : 0)}
                  cy={y(dot.value)}
                  r={5.5}
                  fill={dot.fill}
                  stroke="#ffffff"
                  strokeWidth={1.4}
                >
                  <title>{`${dot.mouse}: ${fmt(dot.value, 2)}`}</title>
                </circle>
              ))}
            <text x={cx(i)} y={y(0) + 24} textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--text)">
              {d.name.split(" + ").map((part, pi) => (
                <tspan key={part} x={cx(i)} dy={pi === 0 ? 0 : 17}>
                  {pi === 0 ? part : `+ ${part}`}
                </tspan>
              ))}
            </text>
            <text x={cx(i)} y={y(0) + 62} textAnchor="middle" fontSize="12" fill="var(--dim)">
              n={d.n}
            </text>
          </g>
        ))}
        {orderedPairs.map((pair, level) => {
          const bracketY = top - 20 - level * 40;
          const x1 = cx(pair.i);
          const x2 = cx(pair.j);
          return (
            <g key={`${pair.i}-${pair.j}`} stroke="var(--text)" strokeWidth={1.6}>
              <path d={`M ${x1} ${bracketY + 9} L ${x1} ${bracketY} L ${x2} ${bracketY} L ${x2} ${bracketY + 9}`} fill="none" />
              <text
                x={(x1 + x2) / 2}
                y={bracketY - 7}
                textAnchor="middle"
                fontSize="19"
                fontWeight="800"
                fill="var(--text)"
                stroke="none"
              >
                {sigLabel(pair.p, sigDisplay)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  };

  /* ----- CSV exports ----- */
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const round = (v: number | null | undefined, digits = 4) =>
    v === null || v === undefined || Number.isNaN(v) ? "" : Math.round(v * 10 ** digits) / 10 ** digits;

  const downloadPrismCsv = () => {
    const metric = statsMetric;
    const lines: string[] = [];
    if (metric !== "weightPct" && metric !== "weightLoss" && metric !== "dai") {
      // Prism grouped table: one column per group, one row per mouse.
      lines.push(groupLabels.map(esc).join(","));
      const cols = groupValuesFor(metric, 0);
      const maxN = Math.max(0, ...cols.map((c) => c.length));
      for (let r = 0; r < maxN; r++) {
        lines.push(cols.map((c) => round(c[r])).join(","));
      }
    } else {
      // Prism XY table: Day in column 1, then one Y column per mouse,
      // grouped by treatment — paste straight into a Prism XY table.
      const mice = detail.groups.flatMap((g) =>
        detail.mice
          .filter((m) => m.groupId === g.id && m.status !== "excluded")
          .map((m) => ({ mouse: m, label: `${groupLabel(g)} — ${m.label}` })),
      );
      lines.push(["Day", ...mice.map((x) => esc(x.label))].join(","));
      for (const d of days) {
        lines.push(
          [d, ...mice.map((x) => round(metricValue(x.mouse, metric, d)))].join(","),
        );
      }
    }
    download(
      `ColitisLab_Prism_${metric}.csv`,
      lines.join("\n"),
      "text/csv",
    );
  };

  const downloadStatsCsv = () => {
    const rows: string[] = [
      "section,metric,day,group_or_comparison,n,mean,sd,sem,median,test,detail,p_value,significance",
    ];
    const pushDescriptive = (section: string, metric: string, day: string, values: number[][]) => {
      values.forEach((vals, gi) => {
        const d = descriptive(vals);
        rows.push(
          [
            section, esc(metric), day, esc(groupLabels[gi]), d?.n ?? 0,
            round(d?.mean), round(d?.sd), round(d?.sem), round(d?.median), "", "", "", "",
          ].join(","),
        );
      });
    };
    const pushTests = (section: string, metric: string, day: string, values: number[][]) => {
      for (const line of testLines(groupLabels, values)) {
        rows.push(
          [
            section, esc(metric), day, "", "", "", "", "", "",
            esc(line.test), esc(line.detail),
            line.p === null ? "" : line.p.toExponential(4), stars(line.p),
          ].join(","),
        );
      }
    };
    for (const metric of ["weightLoss", "dai"] as const) {
      for (const d of days) {
        const values = groupValuesFor(metric, d);
        if (!values.some((v) => v.length)) continue;
        pushDescriptive("per_day", METRIC_LABELS[metric], String(d), values);
        pushTests("per_day", METRIC_LABELS[metric], String(d), values);
      }
      const auc = aucGroupValues(metric);
      pushDescriptive("auc", `${METRIC_LABELS[metric]} AUC (per mouse)`, "", auc);
      pushTests("auc", `${METRIC_LABELS[metric]} AUC (per mouse)`, "", auc);
      // Final picture values: latest scored day, every group vs Control only.
      const finalDay = metric === "weightLoss" ? finalLossDay : finalDaiDay;
      const finalValues = groupValuesFor(metric, finalDay);
      if (finalValues.some((v) => v.length)) {
        pushDescriptive("final_vs_control", METRIC_LABELS[metric], String(finalDay), finalValues);
        const testName =
          finalValues.filter((v) => v.length > 0).length > 2
            ? "Tukey HSD"
            : "Welch's unpaired t-test";
        for (const comparison of vsControlComparisons(finalValues, controlIdx)) {
          rows.push(
            [
              "final_vs_control", esc(METRIC_LABELS[metric]), String(finalDay),
              esc(`${groupLabels[comparison.other]} vs ${controlLabel}`),
              finalValues[comparison.other]?.length ?? 0, "", "", "", "",
              esc(`${testName} (${groupLabels[comparison.other]} vs ${controlLabel})`),
              esc(
                `mean difference vs ${controlLabel} ${round(comparison.diff)} (95% CI ${round(comparison.ciLow)} to ${round(comparison.ciHigh)})`,
              ),
              comparison.p.toExponential(4), stars(comparison.p),
            ].join(","),
          );
        }
      }
    }
    for (const metric of ["colon", "colonWeight", "spleenWeight", "histology", "tumorCount", "largestTumor"] as const) {
      const values = groupValuesFor(metric, 0);
      if (!values.some((v) => v.length)) continue;
      pushDescriptive("endpoint", METRIC_LABELS[metric], "", values);
      pushTests("endpoint", METRIC_LABELS[metric], "", values);
    }
    rows.push(
      esc("Exploratory statistics from ColitisLab. Per-day tests are uncorrected for multiple comparisons; confirm repeated-measures analysis in GraphPad Prism / R before publication."),
    );
    download("ColitisLab_statistics.csv", rows.join("\n"), "text/csv");
  };

  // Endpoint significance needs at least 2 scored mice in at least 2 groups
  // on the latest scored day. Without it there are no endpoint stars/p-values
  // to draw — say so plainly and offer the demo, where Day 7 values show.
  const hasEndpointValues =
    pairwiseComparisons(groupValuesFor("weightLoss", finalLossDay)).length > 0 ||
    pairwiseComparisons(groupValuesFor("dai", finalDaiDay)).length > 0;
  const noEndpointPrompt = !hasEndpointValues ? (
    <section
      aria-label="No endpoint significance values yet"
      className="rounded-2xl border-2 border-[var(--warn)] bg-[var(--warn-bg)] p-4"
    >
      <h3 className="font-display text-xl font-semibold">
        No endpoint stars / p-values yet in this experiment
      </h3>
      <p className="mt-1 text-sm">
        The endpoint labels (Day 7 in a normal DSS course) appear at the right
        end of the weight-loss and DAI graphs once at least 2 mice in each of
        at least 2 groups are scored on the latest day. This experiment does
        not have that yet, so there are no endpoint values to show here.
      </p>
      {onOpenDemo && (
        <button
          type="button"
          className={`${btnPrimary} mt-3 px-5 py-3 text-base`}
          disabled={openingDemo}
          onClick={onOpenDemo}
        >
          {openingDemo
            ? "Opening demo…"
            : "▶ Open Demo — ns vs significant check (Day 7 stars + p-values)"}
        </button>
      )}
      <p className="mt-2 text-xs text-[var(--dim)]">
        Or enter weights, stool (S) and blood (B) in the Daily Sheet and the
        endpoint labels will appear on your own graphs.
      </p>
    </section>
  ) : null;

  if (!hasScores && !hasColon && !hasColonWeight && !hasSpleen && !hasHisto && !hasTumor) {
    return (
      <div className="space-y-6">
        {noEndpointPrompt}
        <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center text-sm text-[var(--dim)]">
          Enter weight in Daily Sheet, graph will appear here. Add stool (S) and blood (B)
          scores in the same cells and the DAI graph will appear here too.
        </p>
      </div>
    );
  }

  // Worked accuracy example for the demo: Day-last weight loss %, one group
  // mean/SEM by hand plus a Welch t-test, so it can be verified in Excel/Prism.
  const accDay = lastScoredDay;
  const accValues = groupValuesFor("weightLoss", accDay);
  const accIdx =
    (accValues[1]?.length ?? 0) >= 2 ? 1 : accValues.findIndex((v) => v.length >= 2);
  const accGroup = accIdx >= 0 ? detail.groups[accIdx] : undefined;
  const accDesc = accIdx >= 0 ? descriptive(accValues[accIdx] ?? []) : null;
  const accCompareIdx =
    accIdx >= 0
      ? accValues.findIndex((v, i) => i !== accIdx && v.length >= 2 && i > accIdx)
      : -1;
  const accWelch =
    accIdx >= 0 && accCompareIdx >= 0
      ? welchT(accValues[accIdx] ?? [], accValues[accCompareIdx] ?? [])
      : null;
  const incompleteDaiCells = detail.scores.filter(
    (sc) =>
      (sc.weightG !== null || sc.stoolScore !== null || sc.bleedingScore !== null) &&
      !(sc.weightG !== null && sc.stoolScore !== null && sc.bleedingScore !== null),
  ).length;
  const isTimeMetric = statsMetric === "weightPct" || statsMetric === "weightLoss" || statsMetric === "dai";
  const statsTitle = isTimeMetric
    ? `${statsMetric === "dai" ? `DAI (${exp.daiMode === "sum" ? `sum 0–${exp.daiScale * 3}` : `mean 0–${exp.daiScale}`})` : METRIC_LABELS[statsMetric]} — Day ${statsDay}`
    : METRIC_LABELS[statsMetric];

  return (
    <div className="space-y-6">
      {noEndpointPrompt}
      <SigDisplayToggle value={sigDisplay} onChange={onSigDisplayChange} />
      {exp.isDemo && exp.name.startsWith("DEMO CHECK") && (
        <DemoCheckPanel detail={detail} controlIdx={controlIdx} part="verdict" />
      )}
      {autoBaselineMice.length > 0 && (
        <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn)]" role="status">
          Baseline was not set for{" "}
          {autoBaselineMice
            .map((x) => `${x.mouse.label} (Day ${x.base?.day}, ${fmt(x.base?.weight)} g)`)
            .join(", ")}{" "}
          — the graph uses the first entered weight as the baseline reference. To lock a
          different baseline, tap “Set baseline” in that mouse's Day 0 cell in the Daily Sheet.
        </p>
      )}

      {(
        <>
          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-xl font-semibold">a · Weight loss (% of baseline)</h3>
              {chartButtons(lossRef, "weight_loss")}
            </div>
            <label className="mt-1 flex items-center gap-2 text-xs text-[var(--dim)]">
              <input
                type="checkbox"
                aria-label="Show individual mice"
                className="h-4 w-4 accent-[#0b5563]"
                checked={individual}
                onChange={(e) => setIndividual(e.target.checked)}
              />
              Show individual mice (off = one clean mean ± SEM line per group)
            </label>
            <div ref={lossRef}>
              {hasPoints(lossData)
                ? lineChart(lossData, "Weight loss (%)", paddedDomain(lossData, 0), exp.humaneThreshold, `Humane endpoint (${fmt(exp.humaneThreshold, 0)}% loss)`, lossSig)
                : chartPlaceholder("Enter weight in Daily Sheet, graph will appear here.")}
            </div>
            <p className="text-xs text-[var(--dim)]">
              At the right-hand endpoint of each line is that group's significance label vs{" "}
              {controlLabel}: stars if significant vs {controlLabel}, ns if not significant vs{" "}
              {controlLabel}, ref = {controlLabel} reference (* p &lt; 0.05, ** p &lt; 0.01,
              *** p &lt; 0.001, **** p &lt; 0.0001). The big box at the top right of the graph
              gives the Day {lossSig?.endpoint?.day ?? finalLossDay} endpoint value vs{" "}
              {controlLabel} for every group, and the small stars at the top show every day.
              Use “Show significance
              as” above to switch between stars, p-value, or both. Exact p-values for any chosen
              day are in the panel below. Points are group mean ± SEM.
            </p>
            <PairwiseSignificancePanel
              title="Weight loss (%)"
              unit="%"
              diffUnit="percentage points"
              day={lossSigDay}
              days={scoredDays.length ? scoredDays : [0]}
              onDayChange={setLossSigDayPick}
              groupLabels={groupLabels}
              groupColors={groupColors}
              values={groupValuesFor("weightLoss", lossSigDay)}
            />
          </section>

          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-xl font-semibold">
                b · Disease Activity Index ({exp.daiMode === "sum" ? `sum, 0–${exp.daiScale * 3}` : `mean, 0–${exp.daiScale}`})
              </h3>
              {chartButtons(daiRef, "DAI")}
            </div>
            <div ref={daiRef}>
              {hasPoints(daiData)
                ? lineChart(daiData, "DAI", [0, exp.daiMode === "sum" ? exp.daiScale * 3 : exp.daiScale], undefined, undefined, daiSig)
                : chartPlaceholder(
                    "Enter weight, stool (S) and blood (B) in Daily Sheet, DAI graph will appear here.",
                  )}
            </div>
            <p className="text-xs text-[var(--dim)]">
              DAI per mouse per day from weight-loss, stool and bleeding scores
              {incompleteDaiCells > 0
                ? ` — ${incompleteDaiCells} cell(s) are missing weight, stool or blood, so no DAI point is plotted for those days yet. Fill all three in the same cell.`
                : "."}{" "}
              At the right-hand endpoint of each line is that group's significance label vs{" "}
              {controlLabel}: stars if significant vs {controlLabel}, ns if not significant vs{" "}
              {controlLabel}, ref = {controlLabel} reference. The big box at the top right
              gives the Day {daiSig?.endpoint?.day ?? finalDaiDay} endpoint value vs{" "}
              {controlLabel} for every group; the small stars at the top show every day.
              Exact p-values
              for any chosen day are in the panel below.
            </p>
            <PairwiseSignificancePanel
              title="Disease Activity Index (DAI)"
              unit=""
              diffUnit="DAI points"
              day={daiSigDay}
              days={scoredDays.length ? scoredDays : [0]}
              onDayChange={setDaiSigDayPick}
              groupLabels={groupLabels}
              groupColors={groupColors}
              values={groupValuesFor("dai", daiSigDay)}
              note="DAI is an ordinal score, so also check the Mann–Whitney / Kruskal–Wallis result in Statistics below before quoting it."
            />
          </section>

          {/* Latest-day significance up front, in large type: every group
              compared with every other group, so the Day 7 stars cannot
              be missed. The same stars are on the graphs below. */}
          {detail.groups.length >= 2 && hasScores && (
            <section
              aria-label={`Day ${Math.max(finalLossDay, finalDaiDay)} significance, every group compared with every other group`}
              className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
            >
              <h3 className="font-display text-2xl font-semibold">
                Day {Math.max(finalLossDay, finalDaiDay)} significance — every group
                compared
              </h3>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Latest scored day, each group vs every other group (
                {detail.groups.length > 2
                  ? "Tukey HSD after one-way ANOVA"
                  : "Welch's unpaired t-test"}
                ). * p &lt; 0.05 · ** p &lt; 0.01 · *** p &lt; 0.001 · **** p &lt;
                0.0001 · ns = not significant. The vs-Control values are also in the big
                endpoint box at the top right of the weight-loss and DAI graphs above,
                beside each line's final point, and on the final picture below.
              </p>
              <div className="mt-3 grid gap-4 lg:grid-cols-2">
                {(
                  [
                    ["Weight loss (%)", finalLossDay, groupValuesFor("weightLoss", finalLossDay)],
                    ["Disease Activity Index (DAI)", finalDaiDay, groupValuesFor("dai", finalDaiDay)],
                  ] as const
                ).map(([metricTitle, metricDay, metricValues]) => {
                  const pairs = pairwiseComparisons(metricValues);
                  return (
                    <div
                      key={metricTitle}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3"
                    >
                      <h4 className="font-display text-lg font-semibold">
                        {metricTitle} — Day {metricDay}
                      </h4>
                      {pairs.length ? (
                        <ul className="mt-2 space-y-2">
                          {pairs.map((pair) => (
                            <li
                              key={`${pair.i}-${pair.j}`}
                              className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                            >
                              <span className="min-w-0 text-sm font-semibold">
                                {groupLabels[pair.i]}{" "}
                                <span className="text-[var(--dim)]">vs</span>{" "}
                                {groupLabels[pair.j]}
                              </span>
                              <span className="shrink-0 text-right">
                                <span
                                  className={`block text-2xl leading-none font-extrabold ${
                                    pair.p < 0.05
                                      ? "text-[var(--text)]"
                                      : "text-[var(--dim)]"
                                  }`}
                                >
                                  {stars(pair.p)}
                                </span>
                                <span className="font-mono-num block text-xs font-semibold text-[var(--dim)]">
                                  {formatP(pair.p)} ·{" "}
                                  {pair.p < 0.05 ? "Significant" : "Not significant"}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-2 text-sm text-[var(--dim)]">
                          Not enough scored mice on Day {metricDay} for a
                          group-vs-group test yet (each group needs at least 2).
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-xl font-semibold">Body weight (% of Day 0 baseline)</h3>
              {chartButtons(weightRef, "body_weight")}
            </div>
            <div ref={weightRef}>
              {hasPoints(weightData)
                ? lineChart(weightData, "% of baseline", paddedDomain(weightData, 100), 100 - exp.humaneThreshold, `Humane endpoint (${fmt(exp.humaneThreshold, 0)}% loss)`, weightSig)
                : chartPlaceholder("Enter weight in Daily Sheet, graph will appear here.")}
            </div>
            <p className="text-xs text-[var(--dim)]">
              Day 0–{maxDay}. Each point is a scored day (line connects scored days); with one
              mouse the point is that mouse (n=1, no SEM/error bar). Dashed line, when in view,
              = {fmt(100 - exp.humaneThreshold, 0)}% of baseline ({fmt(exp.humaneThreshold, 0)}%
              loss humane endpoint). The stars at the top of the graph are the significance for
              each day, above that day (* p &lt; 0.05, ** p &lt; 0.01, *** p &lt; 0.001, **** p
              &lt; 0.0001, ns = not significant that day).
            </p>
          </section>

          {/* Final picture: at the end, every group compared with Control,
              brackets + stars + exact p-values on the graph, values below. */}
          <section
            aria-label={`Final picture, every group compared with ${controlLabel}`}
            className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h3 className="font-display text-2xl font-semibold">
                Final picture — every group vs {controlLabel}
              </h3>
              <label className="ml-auto flex items-center gap-2 text-sm font-semibold">
                Compare against
                <select
                  aria-label="Control (reference) group for the final comparison"
                  className="min-h-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm font-semibold"
                  value={controlIdx}
                  onChange={(e) => setReferencePick(parseInt(e.target.value, 10))}
                >
                  {groupLabels.map((label, idx) => (
                    <option key={`${label}-${idx}`} value={idx}>
                      {label}
                      {idx === detectedControlIdx && !exp.blinded ? " (Control)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="mt-1 text-sm text-[var(--dim)]">
              The end picture, like a published colitis figure: on the latest scored day,
              each group is compared only with {controlLabel}. The bracket over each pair
              carries the significance (stars, p-value, or both — your choice at the top of this page) on the graph itself (
              {detail.groups.length > 2
                ? "Tukey HSD after one-way ANOVA"
                : "Welch's unpaired t-test"}
              ); bars are mean ± SEM with one dot per mouse, and the mean ± SEM and n are
              printed under every group. Exact values are in the tables under the graphs.
              Download either picture as SVG or PNG — brackets, p-values and values are
              inside the file.
            </p>
            {detail.groups.length < 2 ? (
              <p className="mt-3 text-sm text-[var(--dim)]">
                Add at least one more group (for example DSS or DSS + Treatment) and the
                final comparison with {controlLabel} will appear here.
              </p>
            ) : (
              <>
                <div className="mt-4 grid gap-6 lg:grid-cols-2">
                  <div className="rounded-xl border border-[var(--border)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-display text-lg font-semibold">
                        Weight loss (%) vs {controlLabel} — Day {finalLossDay}
                      </h4>
                      {chartButtons(finalLossRef, "final_weight_loss_vs_control")}
                    </div>
                    <div ref={finalLossRef}>
                      <FinalVsControlFigure
                        title="Weight loss (%)"
                        yLabel="Weight loss (%)"
                        unit="%"
                        day={finalLossDay}
                        groupLabels={groupLabels}
                        groupColors={groupColors}
                        values={groupValuesFor("weightLoss", finalLossDay)}
                        dots={timeDots("weightLoss", finalLossDay)}
                        controlIdx={controlIdx}
                        display={sigDisplay}
                      />
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border)] p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-display text-lg font-semibold">
                        DAI vs {controlLabel} — Day {finalDaiDay}
                      </h4>
                      {chartButtons(finalDaiRef, "final_DAI_vs_control")}
                    </div>
                    <div ref={finalDaiRef}>
                      <FinalVsControlFigure
                        title="Disease Activity Index (DAI)"
                        yLabel="DAI"
                        unit=""
                        day={finalDaiDay}
                        groupLabels={groupLabels}
                        groupColors={groupColors}
                        values={groupValuesFor("dai", finalDaiDay)}
                        dots={timeDots("dai", finalDaiDay)}
                        controlIdx={controlIdx}
                        display={sigDisplay}
                      />
                    </div>
                  </div>
                </div>
                <FinalVsControlTable
                  title="Weight loss (%)"
                  unit="%"
                  diffUnit="percentage points"
                  day={finalLossDay}
                  groupLabels={groupLabels}
                  groupColors={groupColors}
                  values={groupValuesFor("weightLoss", finalLossDay)}
                  controlIdx={controlIdx}
                />
                <FinalVsControlTable
                  title="Disease Activity Index (DAI)"
                  unit=""
                  diffUnit="DAI points"
                  day={finalDaiDay}
                  groupLabels={groupLabels}
                  groupColors={groupColors}
                  values={groupValuesFor("dai", finalDaiDay)}
                  controlIdx={controlIdx}
                />
                <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
                  Difference = group mean − {controlLabel} mean. Stars: * p &lt; 0.05 · **
                  p &lt; 0.01 · *** p &lt; 0.001 · **** p &lt; 0.0001 · ns = not significant
                  (p ≥ 0.05). These final-day tests are exploratory — confirm the
                  publication analysis in GraphPad Prism / R.
                </p>
              </>
            )}
          </section>
        </>
      )}

      {exp.isDemo && exp.name.startsWith("DEMO CHECK") && (
        <DemoCheckPanel detail={detail} controlIdx={controlIdx} part="raw" />
      )}

      {exp.isDemo && accGroup && accDesc && (
        <section
          aria-label="Accuracy check"
          className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
        >
          <h3 className="font-display text-xl font-semibold">
            Accuracy check — verify these numbers yourself
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Designed demo-check sample data (fixed values, same every time — not real mice). Worked
            example: <strong>weight loss % on Day {accDay}</strong>, group{" "}
            <strong>{groupLabel(accGroup)}</strong>, n={accDesc.n}.
          </p>
          <ul className="mt-2 space-y-1.5 text-sm">
            <li>
              <span className="font-semibold">Individual mice:</span>{" "}
              <span className="font-mono-num">
                {(accValues[accIdx] ?? []).map((v) => fmt(v, 2)).join(", ")}
              </span>{" "}
              (% weight loss)
            </li>
            <li>
              <span className="font-semibold">Mean</span> = sum ÷ {accDesc.n} ={" "}
              <span className="font-mono-num font-bold">{fmt(accDesc.mean, 2)}%</span>{" "}
              (Excel: <span className="font-mono-num">=AVERAGE(...)</span>)
            </li>
            <li>
              <span className="font-semibold">SD</span> ={" "}
              <span className="font-mono-num font-bold">{fmt(accDesc.sd, 2)}</span> (Excel:{" "}
              <span className="font-mono-num">=STDEV.S(...)</span>);{" "}
              <span className="font-semibold">SEM</span> = SD ÷ √{accDesc.n} ={" "}
              <span className="font-mono-num font-bold">{fmt(accDesc.sem, 2)}</span> — this is
              the error bar on the graph.
            </li>
            {accWelch && accCompareIdx >= 0 && (
              <li>
                <span className="font-semibold">
                  Welch's unpaired t-test, {groupLabel(accGroup)} vs{" "}
                  {groupLabels[accCompareIdx]} (Day {accDay} weight loss %):
                </span>{" "}
                t({fmt(accWelch.df, 1)}) ={" "}
                <span className="font-mono-num font-bold">{fmt(accWelch.t, 2)}</span>,{" "}
                <span className="font-mono-num font-bold">
                  {formatP(accWelch.p)} {stars(accWelch.p)}
                </span>{" "}
                (Excel: <span className="font-mono-num">=T.TEST(group1, group2, 2, 3)</span>;
                Prism: unpaired t test with Welch's correction). The{" "}
                {detail.groups.length}-group comparison in Statistics below uses one-way
                ANOVA + Tukey HSD and Kruskal–Wallis.
              </li>
            )}
          </ul>
          <p className="mt-2 text-xs text-[var(--dim)]">
            Statistics validated: the calculation code was checked against reference values
            from SciPy (mean/SEM, Welch t-test, Mann–Whitney, one-way ANOVA, Kruskal–Wallis
            and Tukey HSD) and the p-values matched. Stars: * p &lt; 0.05, ** p &lt; 0.01,
            *** p &lt; 0.001, **** p &lt; 0.0001, ns = not significant. Per-day tests are exploratory and
            uncorrected — confirm publication analysis in Prism/R.
          </p>
        </section>
      )}


      {(hasColon || hasColonWeight || hasSpleen || hasHisto || hasTumor || hasLargestTumor) && (
        <>
          <div>
            <h3 className="font-display text-2xl font-semibold">Harvest / endpoint</h3>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Bars are group mean ± SEM, one dot per mouse. Brackets show significance between
              groups ({detail.groups.length === 2 ? "Welch's t-test" : "Tukey HSD after one-way ANOVA"}):
              stars and exact p-value on every graph. On the curves above, the stars at the top
              of each graph give the significance for every day (every group vs every other
              group), with exact p-values in the panels under the weight-loss and DAI graphs;
              survival is below.
            </p>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
          {hasColon && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Colon length at endpoint (cm)</h3>
                {chartButtons(colonRef, "colon_length")}
              </div>
              <div ref={colonRef}>{endpointChart("colon", colonData, "cm")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {colonData.map((d) => `${d.name}: ${d.n}`).join(" · ")}
              </p>
            </section>
          )}
          {hasColonWeight && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Colon weight at harvest (g)</h3>
                {chartButtons(colonWeightRef, "colon_weight")}
              </div>
              <div ref={colonWeightRef}>{endpointChart("colonWeight", colonWeightData, "Colon weight (g)")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {colonWeightData.map((d) => `${d.name}: ${d.n}`).join(" · ")}
              </p>
            </section>
          )}
          {hasSpleen && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Spleen weight at harvest (mg)</h3>
                {chartButtons(spleenRef, "spleen_weight")}
              </div>
              <div ref={spleenRef}>{endpointChart("spleenWeight", spleenData, "Spleen weight (mg)")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {spleenData.map((d) => `${d.name}: ${d.n}`).join(" · ")}
              </p>
            </section>
          )}
          {hasHisto && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Histology score at endpoint</h3>
                {chartButtons(histoRef, "histology")}
              </div>
              <div ref={histoRef}>{endpointChart("histology", histoData, "Score")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {histoData.map((d) => `${d.name}: ${d.n}`).join(" · ")} · your lab's scale
              </p>
            </section>
          )}
          {hasTumor && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Tumour count at harvest</h3>
                {chartButtons(tumorRef, "tumour_count")}
              </div>
              <div ref={tumorRef}>{endpointChart("tumorCount", tumorData, "Tumours")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {tumorData.map((d) => `${d.name}: ${d.n}`).join(" · ")}
              </p>
            </section>
          )}
          {hasLargestTumor && (
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-xl font-semibold">Largest tumour at harvest (mm)</h3>
                {chartButtons(largestTumorRef, "largest_tumour")}
              </div>
              <div ref={largestTumorRef}>{endpointChart("largestTumor", largestTumorData, "mm")}</div>
              <p className="text-xs text-[var(--dim)]">
                Mean ± SEM with one dot per mouse; brackets = significance in your chosen format (stars / p-value / both). n ={" "}
                {largestTumorData.map((d) => `${d.name}: ${d.n}`).join(" · ")}
              </p>
            </section>
          )}
          </div>
        </>
      )}

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="font-display text-xl font-semibold">Survival</h3>
        <ul className="mt-2 space-y-1 text-sm">
          {detail.groups.map((g) => {
            const mice = detail.mice.filter((m) => m.groupId === g.id && m.status !== "excluded");
            const dead = mice.filter((m) => m.deathDay !== null || m.status === "found_dead");
            return (
              <li key={g.id}>
                <span
                  className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
                  style={{ backgroundColor: g.color }}
                  aria-hidden
                />
                <strong>{groupLabel(g)}:</strong> {mice.length - dead.length}/{mice.length} alive
                {mice.length ? ` (${fmt(((mice.length - dead.length) / mice.length) * 100, 0)}%)` : ""}
                {dead.length
                  ? ` · † ${dead.map((m) => `${m.label}${m.deathDay !== null ? ` Day ${m.deathDay}` : ""}`).join(", ")}`
                  : " · no deaths recorded"}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Statistics panel */}
      <section
        aria-label="Statistics"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-xl font-semibold">Statistics (exploratory)</h3>
          <span className="ml-auto flex flex-wrap gap-1.5">
            <button type="button" className={btnGhost} onClick={downloadStatsCsv}>
              Statistics CSV
            </button>
            <button type="button" className={btnGhost} onClick={downloadPrismCsv}>
              Prism-ready CSV ({METRIC_LABELS[statsMetric]})
            </button>
          </span>
        </div>
        <p className="mt-1 rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--warn)]">
          Exploratory, Prism-like results for checking your experiment day to day — not a Prism
          replacement for publication. Per-day tests are uncorrected for multiple comparisons,
          group sizes are small, and the same mice are measured repeatedly, so confirm the final
          analysis (e.g. repeated-measures two-way ANOVA or a mixed-effects model, with your
          chosen post-hoc correction) in GraphPad Prism / R. DAI is an ordinal score, so the
          Mann–Whitney / Kruskal–Wallis result is often the safer one to quote. Stars: * p &lt;
          0.05, ** p &lt; 0.01, *** p &lt; 0.001, **** p &lt; 0.0001, ns = not significant. Exact p-values are always
          shown.
        </p>

        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Statistics metric">
          {(Object.keys(METRIC_LABELS) as MetricKey[]).map((metric) => (
            <button
              key={metric}
              type="button"
              aria-label={`Statistics for ${METRIC_LABELS[metric]}`}
              aria-pressed={statsMetric === metric}
              onClick={() => setStatsMetric(metric)}
              className={`min-h-10 rounded-full border px-3 text-sm font-medium ${
                statsMetric === metric
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              {METRIC_LABELS[metric]}
            </button>
          ))}
        </div>

        {isTimeMetric && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Statistics day">
            <span className="text-sm font-semibold">Day:</span>
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-label={`Statistics for day ${d}`}
                aria-pressed={statsDay === d}
                onClick={() => setStatsDay(d)}
                className={`font-mono-num min-h-10 min-w-10 rounded-lg border px-2 text-sm font-semibold ${
                  statsDay === d
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                {d}
              </button>
            ))}
          </div>
        )}

        <StatsComparison
          title={statsTitle}
          groupLabels={groupLabels}
          groupValues={groupValuesFor(statsMetric, statsDay)}
          groupColors={groupColors}
        />

        {isTimeMetric && (
          <div className="mt-6">
            <h4 className="font-display text-lg font-semibold">
              {METRIC_LABELS[statsMetric]} — every day (mean ± SEM, n)
            </h4>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left">
                    <th className="py-1.5 pr-3 font-semibold">Day</th>
                    {groupLabels.map((label) => (
                      <th key={label} className="py-1.5 pr-3 font-semibold">{label}</th>
                    ))}
                    <th className="py-1.5 pr-3 font-semibold">
                      {detail.groups.length === 2 ? "Welch t-test" : "One-way ANOVA"}
                    </th>
                    <th className="py-1.5 font-semibold">
                      {detail.groups.length === 2 ? "Mann–Whitney" : "Kruskal–Wallis"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {days.map((d) => {
                    const values = groupValuesFor(statsMetric, d);
                    const lines = testLines(groupLabels, values);
                    const parametric = lines[0];
                    const nonparametric = lines[1];
                    return (
                      <tr
                        key={d}
                        className={`border-b border-[var(--border)] last:border-0 ${d === statsDay ? "bg-[var(--surface-alt)] font-semibold" : ""}`}
                      >
                        <td className="font-mono-num py-1.5 pr-3">
                          <button
                            type="button"
                            aria-label={`Show day ${d} statistics in detail`}
                            className="underline decoration-dotted underline-offset-2"
                            onClick={() => setStatsDay(d)}
                          >
                            {d}
                          </button>
                        </td>
                        {values.map((vals, gi) => {
                          const desc = descriptive(vals);
                          return (
                            <td key={groupLabels[gi]} className="font-mono-num py-1.5 pr-3">
                              {desc ? `${fmt(desc.mean, 2)} ± ${fmt(desc.sem, 2)} (${desc.n})` : "—"}
                            </td>
                          );
                        })}
                        <td className="font-mono-num py-1.5 pr-3">
                          {parametric ? `${formatP(parametric.p)} ${stars(parametric.p)}` : "—"}
                        </td>
                        <td className="font-mono-num py-1.5">
                          {nonparametric ? `${formatP(nonparametric.p)} ${stars(nonparametric.p)}` : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-xs text-[var(--dim)]">
              Per-day p-values are uncorrected for testing {days.length} days — treat a single
              starred day with caution. The AUC summary below compares the whole time course with
              one test per mouse.
            </p>
          </div>
        )}

        {hasScores && (
          <div className="mt-6">
            <h4 className="font-display text-lg font-semibold">
              Whole time course — area under the curve (AUC) per mouse
            </h4>
            <p className="text-sm text-[var(--dim)]">
              One AUC value per mouse (trapezoidal, over its scored days), then groups compared
              once — a simple whole-experiment summary that avoids testing every day separately.
              Mice with fewer scored days have AUC over a shorter span, so keep scoring complete.
            </p>
            <StatsComparison
              title="Weight loss (%) AUC"
              groupLabels={groupLabels}
              groupValues={aucGroupValues("weightLoss")}
              groupColors={groupColors}
            />
            <StatsComparison
              title="DAI AUC"
              groupLabels={groupLabels}
              groupValues={aucGroupValues("dai")}
              groupColors={groupColors}
            />
          </div>
        )}

        <p className="mt-4 text-xs text-[var(--dim)]">
          Prism-ready CSV: for weight/DAI it is a Prism XY table (Day in column 1, one column per
          mouse grouped by treatment); for colon length/histology it is a grouped table (one
          column per group, one row per mouse). Paste it into GraphPad Prism to reproduce the
          graph and run your confirmatory analysis. Statistics CSV contains every number above.
        </p>
      </section>
    </div>
  );
}

/* ---------- Plan & settings ---------- */

function PlanTab({ detail, onDeleted }: { detail: Detail; onDeleted: () => void }) {
  const queryClient = useQueryClient();
  const exp = detail.experiment;
  const [name, setName] = useState(exp.name);
  const [notes, setNotes] = useState(exp.notes);
  const [dssPercent, setDssPercent] = useState(String(exp.dssPercent));
  const [durationDays, setDurationDays] = useState(String(exp.durationDays));
  const [freshEveryDays, setFreshEveryDays] = useState(String(exp.freshEveryDays));
  const [humaneThreshold, setHumaneThreshold] = useState(String(exp.humaneThreshold));
  const [cycles, setCycles] = useState(String(exp.cycles));
  const [recoveryDays, setRecoveryDays] = useState(String(exp.recoveryDays));
  const [postRecoveryDays, setPostRecoveryDays] = useState(String(exp.postRecoveryDays));
  const [aomDate, setAomDate] = useState(exp.aomDate);
  const [aomDoseMgKg, setAomDoseMgKg] = useState(String(exp.aomDoseMgKg));
  const [aomConcMgMl, setAomConcMgMl] = useState(String(exp.aomConcMgMl));
  const [aomExtraUl, setAomExtraUl] = useState(String(exp.aomExtraUl));
  const [bands, setBands] = useState<string[]>(() =>
    parseWeightBands(exp.weightBands).map(String),
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRerandomise, setConfirmRerandomise] = useState(false);
  const [msg, setMsg] = useState("");

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["experiment", exp.id] });
    queryClient.invalidateQueries({ queryKey: ["experiments"] });
  };
  const update = useMutation({
    mutationFn: (args: Parameters<typeof api.updateExperiment>[0]) => api.updateExperiment(args),
    onSuccess: () => {
      setMsg(`Saved ✓ ${savedTime()}`);
      invalidate();
    },
    onError: () => setMsg("⚠ Could not save — value still on screen."),
  });
  // Autosave: leaving any settings field saves everything — no Save button.
  const commitSettings = (overrideDuration?: string) => {
    update.mutate({
      id: exp.id,
      name: name.trim() || exp.name,
      notes,
      dssPercent: parseFloat(dssPercent) || exp.dssPercent,
      durationDays: parseInt(overrideDuration ?? durationDays, 10) || exp.durationDays,
      freshEveryDays: parseInt(freshEveryDays, 10) || exp.freshEveryDays,
      humaneThreshold: parseFloat(humaneThreshold) || exp.humaneThreshold,
      weightBands: bands.map((b) => parseFloat(b) || 0).join(","),
      cycles: parseInt(cycles, 10) || exp.cycles,
      recoveryDays: parseInt(recoveryDays, 10) || exp.recoveryDays,
      postRecoveryDays: parseInt(postRecoveryDays, 10) || 0,
      aomDate,
      aomDoseMgKg: parseFloat(aomDoseMgKg) || exp.aomDoseMgKg,
      aomConcMgMl: parseFloat(aomConcMgMl) || exp.aomConcMgMl,
      aomExtraUl: parseFloat(aomExtraUl) || 0,
    });
  };

  const rerandomise = useMutation({
    mutationFn: () => api.rerandomise({ experimentId: exp.id }),
    onSuccess: () => {
      setConfirmRerandomise(false);
      setMsg("Mice re-randomised and new blinding codes assigned.");
      invalidate();
    },
    onError: () => setMsg("Re-randomisation failed."),
  });
  const del = useMutation({
    mutationFn: () => api.deleteExperiment({ id: exp.id }),
    onSuccess: () => {
      invalidate();
      onDeleted();
    },
    onError: () => setMsg("Delete failed."),
  });

  const groupById = new Map(detail.groups.map((g) => [g.id, g]));
  const sortedMice = [...detail.mice].sort((a, b) => a.label.localeCompare(b.label));

  const aomDose = parseFloat(aomDoseMgKg) || exp.aomDoseMgKg;
  const aomConc = parseFloat(aomConcMgMl) || exp.aomConcMgMl;
  const aomExtra = parseFloat(aomExtraUl) || 0;
  return (
    <div className="space-y-6">
      {exp.model === "AOM-DSS" && (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
          <h3 className="font-display text-xl font-semibold">AOM dose calculator</h3>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Day 0 = AOM injection{exp.aomDate ? ` (${exp.aomDate})` : ""}, then {exp.cycles} DSS
            cycles ({exp.durationDays} days DSS + {exp.recoveryDays} days water recovery between
            cycles), harvest Day {totalTimelineDays(exp)}. Injection volume (µL) = mouse weight
            (g) × dose (mg/kg) ÷ concentration (mg/ml)
            {aomExtra > 0 ? `, plus ${fmt(aomExtra, 0)} µL extra per mouse` : ""}. Confirm dose
            and concentration against your approved protocol — edit them in Experiment settings
            below.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left">
                  <th className="py-2 pr-3">Mouse ID</th>
                  <th className="py-2 pr-3">Cage</th>
                  <th className="py-2 pr-3">Genotype</th>
                  <th className="py-2 pr-3">AOM-day weight (g)</th>
                  <th className="py-2 pr-3">AOM dose (µg)</th>
                  <th className="py-2">Injection volume (µL)</th>
                </tr>
              </thead>
              <tbody>
                {sortedMice.map((m) => {
                  const w = m.aomBaselineWeightG ?? m.baselineWeightG;
                  const volume = w ? (w * aomDose) / aomConc : null;
                  return (
                    <tr key={m.id} className="border-b border-[var(--border)] last:border-0">
                      <td className="font-mono-num py-1.5 pr-3 font-semibold">{m.label}</td>
                      <td className="py-1.5 pr-3">{m.cage}</td>
                      <td className="py-1.5 pr-3">{m.genotype || "—"}</td>
                      <td className="font-mono-num py-1.5 pr-3">{w ? fmt(w) : "weigh on Day 0"}</td>
                      <td className="font-mono-num py-1.5 pr-3">{w ? fmt(w * aomDose, 0) : "—"}</td>
                      <td className="font-mono-num py-1.5 font-bold">
                        {volume !== null
                          ? `${fmt(volume, 1)}${aomExtra > 0 ? ` + ${fmt(aomExtra, 0)} = ${fmt(volume + aomExtra, 1)}` : ""}`
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">DSS preparation for this experiment</h3>
        <p className="mt-1 mb-4 text-sm text-[var(--dim)]">
          Pre-filled from the experiment settings. Adjust cage numbers to your DSS cages, then apply
          back if you change concentration, grade, duration or refresh schedule.
        </p>
        <DssCalculator
          key={`${exp.dssPercent}-${exp.dssGrade}-${exp.durationDays}-${exp.freshEveryDays}`}
          initialPercent={exp.dssPercent}
          initialGrade={exp.dssGrade}
          initialDays={exp.durationDays}
          initialFresh={exp.freshEveryDays}
          onApply={(v) =>
            update.mutate({
              id: exp.id,
              dssPercent: v.percent,
              dssGrade: v.grade,
              durationDays: v.days,
              freshEveryDays: v.fresh,
            })
          }
        />
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">Randomisation &amp; blinding key</h3>
        {exp.blinded ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            Scoring is currently <strong>blinded</strong> — group names are hidden behind codes.
            Unblind from the toggle above when scoring is finished; the full key will appear here.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[480px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left">
                  <th className="py-2 pr-3">Mouse</th>
                  <th className="py-2 pr-3">Cage</th>
                  <th className="py-2 pr-3">Blind code</th>
                  <th className="py-2">Group</th>
                </tr>
              </thead>
              <tbody>
                {sortedMice.map((m) => {
                  const g = groupById.get(m.groupId);
                  return (
                    <tr key={m.id} className="border-b border-[var(--border)] last:border-0">
                      <td className="font-mono-num py-1.5 pr-3 font-semibold">{m.label}</td>
                      <td className="py-1.5 pr-3">{m.cage}</td>
                      <td className="font-mono-num py-1.5 pr-3">{g?.blindCode}</td>
                      <td className="py-1.5">
                        <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: g?.color }} aria-hidden />
                        {g?.name}
                        {g?.treatment ? <span className="text-[var(--dim)]"> — {g.treatment}</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {confirmRerandomise ? (
            <>
              <button type="button" className="rounded-lg bg-[var(--warn)] px-3 py-2 text-sm font-semibold text-white" onClick={() => rerandomise.mutate()}>
                Confirm re-randomise (new codes)
              </button>
              <button type="button" className={btnGhost} onClick={() => setConfirmRerandomise(false)}>
                Keep current allocation
              </button>
            </>
          ) : (
            <button type="button" className={btnGhost} onClick={() => setConfirmRerandomise(true)}>
              Re-randomise mice &amp; codes
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          Re-randomising keeps group sizes but changes which mouse is in which group — only do this
          before treatment starts.
        </p>
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">Experiment settings</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input aria-label="Experiment name" {...FIELDS.updateExperiment.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => commitSettings()} />
          </Field>
          <Field label="DAI reporting">
            <select
              aria-label="DAI reporting"
              className={inputCls}
              value={exp.daiMode}
              onChange={(e) => update.mutate({ id: exp.id, daiMode: e.target.value as "sum" | "mean" })}
            >
              <option value="sum">Sum of components</option>
              <option value="mean">Mean of components</option>
            </select>
          </Field>
          <Field label="DAI component scale">
            <select
              aria-label="DAI component scale"
              className={inputCls}
              value={exp.daiScale}
              onChange={(e) => update.mutate({ id: exp.id, daiScale: parseInt(e.target.value, 10) as 4 | 5 })}
            >
              <option value={5}>0–5 per component</option>
              <option value={4}>0–4 per component (Cooper-style)</option>
            </select>
          </Field>
          <Field label="DSS concentration (% w/v)" hint="Editable any time — e.g. 3% or less/more.">
            <input aria-label="DSS concentration percent" {...FIELDS.updateExperiment.dssPercent} className={`${inputCls} font-mono-num`} inputMode="decimal" value={dssPercent} onChange={(e) => setDssPercent(e.target.value)} onBlur={() => commitSettings()} />
          </Field>
          <Field label="Duration (days)" hint="5 days, 10 days — editable any time.">
            <div className="flex gap-2">
              <input aria-label="Duration in days" {...FIELDS.updateExperiment.durationDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={durationDays} onChange={(e) => setDurationDays(e.target.value)} onBlur={() => commitSettings()} />
              {[5, 7, 10].map((d) => (
                <button key={d} type="button" aria-label={`Set duration ${d} days`} aria-pressed={durationDays === String(d)} onClick={() => { setDurationDays(String(d)); commitSettings(String(d)); }} className={`min-h-11 shrink-0 rounded-lg border px-3 text-sm font-semibold ${durationDays === String(d) ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)]"}`}>
                  {d}d
                </button>
              ))}
            </div>
          </Field>
          {exp.model === "AOM-DSS" ? (
            <>
              <Field label="Number of DSS cycles" hint="AOM-DSS cancer model = multiple cycles.">
                <input aria-label="Number of DSS cycles" {...FIELDS.updateExperiment.cycles} className={`${inputCls} font-mono-num`} inputMode="numeric" value={cycles} onChange={(e) => setCycles(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
              <Field label="Recovery days between cycles">
                <input aria-label="Recovery days between cycles" {...FIELDS.updateExperiment.recoveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={recoveryDays} onChange={(e) => setRecoveryDays(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
            </>
          ) : (
            <>
              <p className="text-sm text-[var(--dim)] sm:col-span-2">
                {exp.model === "DSS"
                  ? "DSS colitis = one cycle only. For multiple cycles, use the AOM-DSS mode."
                  : ""}
              </p>
              <Field label="Water recovery after DSS (days, optional)">
                <input aria-label="Water recovery days after DSS" {...FIELDS.updateExperiment.postRecoveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={postRecoveryDays} onChange={(e) => setPostRecoveryDays(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
            </>
          )}
          {exp.model === "AOM-DSS" && (
            <>
              <Field label="AOM injection date">
                <input aria-label="AOM injection date" type="date" className={inputCls} value={aomDate} onChange={(e) => setAomDate(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
              <Field label="AOM dose (mg/kg)">
                <input aria-label="AOM dose in mg per kg" {...FIELDS.updateExperiment.aomDoseMgKg} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomDoseMgKg} onChange={(e) => setAomDoseMgKg(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
              <Field label="AOM working concentration (mg/ml)">
                <input aria-label="AOM concentration in mg per ml" {...FIELDS.updateExperiment.aomConcMgMl} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomConcMgMl} onChange={(e) => setAomConcMgMl(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
              <Field label="Extra volume per injection (µL)">
                <input aria-label="Extra AOM volume in microlitres" {...FIELDS.updateExperiment.aomExtraUl} className={`${inputCls} font-mono-num`} inputMode="decimal" value={aomExtraUl} onChange={(e) => setAomExtraUl(e.target.value)} onBlur={() => commitSettings()} />
              </Field>
            </>
          )}
          <Field label="Fresh DSS solution every (days)">
            <input aria-label="Fresh solution every days" {...FIELDS.updateExperiment.freshEveryDays} className={`${inputCls} font-mono-num`} inputMode="numeric" value={freshEveryDays} onChange={(e) => setFreshEveryDays(e.target.value)} onBlur={() => commitSettings()} />
          </Field>
          <div className="sm:col-span-2">
            <span className="mb-1 block text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
              Weight-loss % bands for scores 0–5 (editable until you confirm)
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <span>0: &lt;</span>
              {bands.map((band, i) => (
                <span key={i} className="flex items-center gap-1.5">
                  <input
                    aria-label={`Weight loss band ${i + 1} percent`}
                    className={`${inputCls} font-mono-num w-16 px-2 text-center`}
                    inputMode="decimal"
                    value={band}
                    onChange={(e) =>
                      setBands(bands.map((b, j) => (j === i ? e.target.value : b)))
                    }
                    onBlur={() => commitSettings()}
                  />
                  <span>{i < 4 ? `% → ${i + 1}: ≤` : `% → 5: above`}</span>
                </span>
              ))}
            </div>
            <span className="mt-1 block text-xs text-[var(--dim)]">
              Default bands: &lt;1% = 0, 1–5% = 1, 5–10% = 2, 10–15% = 3, 15–20% = 4, &gt;20% = 5.
              DAI = (weight + blood + stool) ÷ 3.
            </span>
          </div>
          <Field label="Humane alert weight loss (%)" hint="Alert at this level (20–25%); hard stop at 25%.">
            <input aria-label="Humane endpoint weight loss percent" {...FIELDS.updateExperiment.humaneThreshold} className={`${inputCls} font-mono-num`} inputMode="decimal" value={humaneThreshold} onChange={(e) => setHumaneThreshold(e.target.value)} onBlur={() => commitSettings()} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes" hint="Protocol deviations, ethics approval no., DSS lot, anything future-you needs.">
              <textarea aria-label="Experiment notes" {...FIELDS.updateExperiment.notes} className={`${inputCls} min-h-24`} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => commitSettings()} />
            </Field>
          </div>
        </div>
        <p role="status" className="mt-3 text-sm text-[var(--dim)]">
          {update.isPending ? "Saving…" : msg || "Settings save automatically ✓"}
        </p>
      </section>

      <section className="rounded-2xl border border-[var(--danger)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold text-[var(--danger)]">Delete experiment</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Permanently removes this experiment, its mice and all scores. Export the CSV first if you
          might need the data.
        </p>
        {confirmDelete ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="rounded-lg bg-[var(--danger)] px-4 py-2.5 text-sm font-semibold text-white" onClick={() => del.mutate()}>
              Yes, delete “{exp.name}”
            </button>
            <button type="button" className={btnGhost} onClick={() => setConfirmDelete(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <button type="button" className={`${btnGhost} mt-3`} onClick={() => setConfirmDelete(true)}>
            Delete this experiment…
          </button>
        )}
      </section>
    </div>
  );
}

/* ---------- Export & methods ---------- */

function methodsParagraph(detail: Detail): string {
  const exp = detail.experiment;
  const groupText = detail.groups
    .map((g) => {
      const n = detail.mice.filter((m) => m.groupId === g.id).length;
      return `${g.name} (n = ${n}${g.treatment ? `; ${g.treatment}` : ""})`;
    })
    .join(", ");
  const agesAtStart = detail.mice
    .map((m) => ageWeeksAt(m.dob, exp.startDate))
    .filter((v): v is number => v !== null);
  const ageText = agesAtStart.length
    ? Math.min(...agesAtStart) === Math.max(...agesAtStart)
      ? `${fmt(agesAtStart[0], 1)}-week-old`
      : `${fmt(Math.min(...agesAtStart), 1)}–${fmt(Math.max(...agesAtStart), 1)}-week-old`
    : exp.ageWeeks
      ? `${fmt(exp.ageWeeks, 0)}-week-old`
      : "";
  const animalBits = [
    ageText,
    exp.sex ? exp.sex.toLowerCase() : "",
    exp.strain || "mice",
  ]
    .filter(Boolean)
    .join(" ");
  const induction =
    exp.model === "DSS"
      ? `Colitis was induced in ${animalBits} by administration of ${fmt(exp.dssPercent)}% (w/v) dextran sulfate sodium (DSS, ${exp.dssGrade}${exp.dssSupplier ? `, ${exp.dssSupplier}` : ""}) in the drinking water for ${exp.durationDays} days, with fresh DSS solution prepared every ${exp.freshEveryDays} day${exp.freshEveryDays === 1 ? "" : "s"}.`
      : exp.model === "AOM-DSS"
        ? `Colorectal tumours were induced in ${animalBits} by a single intraperitoneal injection of azoxymethane (AOM, ${fmt(exp.aomDoseMgKg)} mg/kg) followed by ${exp.cycles} cycles of ${fmt(exp.dssPercent)}% (w/v) DSS (${exp.dssGrade}${exp.dssSupplier ? `, ${exp.dssSupplier}` : ""}) in the drinking water for ${exp.durationDays} days per cycle, separated by ${exp.recoveryDays} days of recovery on regular drinking water, with fresh DSS solution prepared every ${exp.freshEveryDays} day${exp.freshEveryDays === 1 ? "" : "s"}.`
        : exp.model === "TNBS"
        ? `Colitis was induced in ${animalBits} by intrarectal administration of TNBS [dose, vehicle, volume and schedule — confirm against protocol]; animals were monitored for ${exp.durationDays} days.`
        : exp.model === "Adoptive transfer"
          ? `Colitis was induced in ${animalBits} by adoptive transfer of [cell population, number and route — confirm against protocol]; animals were monitored for ${exp.durationDays} days.`
          : `Colitis was induced in ${animalBits} using [model details — confirm against protocol]; animals were monitored for ${exp.durationDays} days.`;
  return [
    induction,
    `Animals were randomly allocated to the following groups: ${groupText}.`,
    exp.daiScale === 5
      ? `Body weight, stool consistency and rectal bleeding were assessed daily by an investigator blinded to group allocation, and combined into a disease activity index (DAI) as the ${exp.daiMode === "sum" ? "sum" : "mean"} of the component scores, each scored 0–5 (weight loss: 0, none; 1, 1–5%; 2, 5–10%; 3, 10–15%; 4, 15–20%; 5, >20%; stool consistency: 0, normal; 1, soft; 2, loose; 3, very loose; 4, diarrhoea; 5, watery diarrhoea; bleeding: 0, none; 1, trace occult; 2, occult blood; 3, visible streaks; 4, gross bleeding; 5, gross bleeding with clots) [confirm rubric against lab SOP].`
      : `Body weight, stool consistency and rectal bleeding were assessed daily by an investigator blinded to group allocation, and combined into a disease activity index (DAI) as the ${exp.daiMode === "sum" ? "sum" : "mean"} of the component scores (weight loss: 0, none; 1, 1–5%; 2, 5–10%; 3, 10–20%; 4, >20%; stool consistency: 0, normal; 2, loose stools; 4, diarrhoea; bleeding: 0, none; 2, occult blood; 4, gross bleeding).`,
    `Mice were monitored daily; a humane-endpoint alert was triggered at ≥${fmt(exp.humaneThreshold, 0)}% loss of baseline body weight and the experiment was stopped for any mouse reaching 25% loss [confirm against approved protocol].`,
    exp.model === "AOM-DSS"
      ? `At harvest, colon length was measured from caecum to rectum, macroscopic tumours were counted and the largest tumour diameter recorded, and histological damage was scored on [state scale and reference] by a blinded assessor.`
      : `At endpoint, colon length was measured from caecum to rectum and histological damage was scored on [state scale and reference] by a blinded assessor.`,
    `All animal procedures were approved by [institutional animal care and use committee / ethics body, approval no. ____] and are reported in accordance with the ARRIVE guidelines. Data are presented as mean ± SEM; statistical analysis was performed using [test, software and version].`,
  ].join(" ");
}

function ExportTab({
  detail,
  sigDisplay,
  onSigDisplayChange,
}: {
  detail: Detail;
  sigDisplay: SigDisplay;
  onSigDisplayChange: (display: SigDisplay) => void;
}) {
  const exp = detail.experiment;
  const [methods, setMethods] = useState(() => methodsParagraph(detail));
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const weightChartRef = useRef<HTMLDivElement>(null);
  const lossChartRef = useRef<HTMLDivElement>(null);
  const daiChartRef = useRef<HTMLDivElement>(null);
  const colonChartRef = useRef<HTMLDivElement>(null);
  const finalLossChartRef = useRef<HTMLDivElement>(null);
  const finalDaiChartRef = useRef<HTMLDivElement>(null);

  const groupLabel = (g: Group) => (exp.blinded ? `Code ${g.blindCode}` : g.name);
  const maxDay = Math.max(totalTimelineDays(exp), ...detail.scores.map((s) => s.day), 0);
  const days = Array.from({ length: maxDay + 1 }, (_, d) => d);
  const scoreByMouseDay = new Map(detail.scores.map((s) => [`${s.mouseId}:${s.day}`, s]));
  const orderedMice = detail.groups.flatMap((g) =>
    detail.mice.filter((m) => m.groupId === g.id).map((m) => ({ mouse: m, group: g })),
  );
  const baselineFor = (mouse: Mouse) =>
    effectiveBaseline(mouse.baselineWeightG, detail.scores.filter((s) => s.mouseId === mouse.id));
  const round2 = (v: number | null | undefined) =>
    v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 100) / 100;

  type ExportMetric = "weightPct" | "weightLoss" | "dai" | "weight" | "stool" | "blood";
  const valueFor = (
    mouse: Mouse,
    metric: ExportMetric,
    day: number,
    raw = false,
  ): number | null => {
    const score = scoreByMouseDay.get(`${mouse.id}:${day}`);
    if (!score) return null;
    if (metric === "weight") return score.weightG;
    if (metric === "stool") return score.stoolScore;
    if (metric === "blood") return score.bleedingScore;
    const dai = computeDai(
      baselineFor(mouse)?.weight ?? null,
      score.weightG,
      score.stoolScore,
      score.bleedingScore,
      exp.daiScale,
      exp.weightBands,
    );
    // raw = unrounded, so the significance stars on the export graphs match
    // the Graphs & Stats calculation exactly.
    const finish = (v: number | null) => (raw ? v : round2(v));
    if (metric === "weightPct") return finish(dai.weightPct);
    if (metric === "weightLoss") return finish(dai.lossPct);
    return finish(exp.daiMode === "sum" ? dai.daiSum : dai.daiMean);
  };

  const xyRows = (metric: ExportMetric): (string | number | null)[][] => [
    ["Day", ...orderedMice.map(({ mouse, group }) => `${groupLabel(group)} — ${mouse.label}`)],
    ...days.map((day) => [day, ...orderedMice.map(({ mouse }) => valueFor(mouse, metric, day))]),
  ];

  const endpointRows = (): (string | number | null)[][] => {
    const params: { title: string; get: (m: Mouse) => number | null }[] = [
      { title: "Colon length (cm)", get: (m) => m.colonLengthCm },
      { title: "Colon weight (g)", get: (m) => m.colonWeightG },
      { title: "Spleen weight (mg)", get: (m) => m.spleenWeightMg },
      { title: "Histology score", get: (m) => m.histologyScore },
      { title: "Tumour count", get: (m) => m.tumorCount },
      { title: "Largest tumour (mm)", get: (m) => m.largestTumorMm },
    ];
    const header: (string | null)[] = [];
    for (const param of params) {
      for (const g of detail.groups) header.push(`${param.title} — ${groupLabel(g)}`);
      header.push(null);
    }
    const maxN = Math.max(0, ...detail.groups.map((g) => detail.mice.filter((m) => m.groupId === g.id).length));
    const rows: (string | number | null)[][] = [header];
    for (let i = 0; i < maxN; i++) {
      const row: (string | number | null)[] = [];
      for (const param of params) {
        for (const g of detail.groups) {
          const mouse = detail.mice.filter((m) => m.groupId === g.id)[i];
          row.push(mouse ? param.get(mouse) : null);
        }
        row.push(null);
      }
      rows.push(row);
    }
    return rows;
  };

  const summaryRows = (): (string | number | null)[][] => {
    const rows: (string | number | null)[][] = [["Parameter", "Day", "Group", "n", "Mean", "SD", "SEM"]];
    const metrics: [ExportMetric, string][] = [
      ["weightPct", "Body weight (% of baseline)"],
      ["weightLoss", "Weight loss (%)"],
      ["dai", `DAI (${exp.daiMode}, 0-${exp.daiMode === "sum" ? exp.daiScale * 3 : exp.daiScale})`],
      ["weight", "Raw weight (g)"],
    ];
    for (const [metric, label] of metrics)
      for (const day of days)
        for (const g of detail.groups) {
          const values = detail.mice
            .filter((m) => m.groupId === g.id && m.status !== "excluded")
            .map((m) => valueFor(m, metric, day))
            .filter((v): v is number => v !== null);
          if (!values.length) continue;
          const d = descriptive(values);
          rows.push([label, day, groupLabel(g), d?.n ?? 0, round2(d?.mean), round2(d?.sd), round2(d?.sem)]);
        }
    return rows;
  };

  const mouseInfoRows = (): (string | number | null)[][] => [
    ["Mouse ID", "Group", "Blind code", "Cage", "Sex", "Genotype", "Date of birth", "Baseline weight (g)", "Baseline source", "AOM baseline (g)", "Status", "Death day", "Colon length (cm)", "Colon weight (g)", "Spleen weight (mg)", "Histology score", "Tumour count", "Largest tumour (mm)", "Notes"],
    ...orderedMice.map(({ mouse, group }) => {
      const base = baselineFor(mouse);
      return [
        mouse.label, groupLabel(group), group.blindCode, mouse.cage, mouse.sex, mouse.genotype,
        mouse.dob, base ? round2(base.weight) : null,
        base ? (base.auto ? `First entered weight (Day ${base.day}, auto)` : "Set baseline") : "Not set",
        mouse.aomBaselineWeightG, mouse.status, mouse.deathDay, mouse.colonLengthCm,
        mouse.colonWeightG, mouse.spleenWeightMg, mouse.histologyScore, mouse.tumorCount,
        mouse.largestTumorMm, mouse.notes,
      ];
    }),
  ];

  const longRows = (): (string | number | null)[][] => [
    ["Experiment", "Demo sample data", "Group", "Blind code", "Mouse ID", "Cage", "Sex", "Genotype", "Day", "Phase", "Weight (g)", "Baseline (g)", "Body weight (% of baseline)", "Weight loss (%)", "Weight score", "Stool score", "Blood score", "DAI (mean)", "DAI (sum)", "Colon length (cm)", "Colon weight (g)", "Spleen weight (mg)", "Histology score", "Tumour count", "Largest tumour (mm)", "Status", "Notes"],
    ...orderedMice.flatMap(({ mouse, group }) =>
      days.map((day) => {
        const score = scoreByMouseDay.get(`${mouse.id}:${day}`);
        const base = baselineFor(mouse);
        const dai = computeDai(base?.weight ?? null, score?.weightG ?? null, score?.stoolScore ?? null, score?.bleedingScore ?? null, exp.daiScale, exp.weightBands);
        return [
          exp.name, exp.isDemo ? "yes - sample" : "no", groupLabel(group), group.blindCode,
          mouse.label, mouse.cage, mouse.sex, mouse.genotype, day, phaseForDay(exp, day).label,
          score?.weightG ?? null, base ? round2(base.weight) : null, round2(dai.weightPct),
          round2(dai.lossPct), dai.weightScore, score?.stoolScore ?? null,
          score?.bleedingScore ?? null, round2(dai.daiMean), dai.daiSum, mouse.colonLengthCm,
          mouse.colonWeightG, mouse.spleenWeightMg, mouse.histologyScore, mouse.tumorCount,
          mouse.largestTumorMm, mouse.status,
          score?.notes ?? "",
        ];
      }),
    ),
  ];

  const readmeRows = (): (string | number | null)[][] => [
    ["ColitisLab export for GraphPad Prism"],
    ["Experiment", exp.name],
    ["Demo sample data", exp.isDemo ? "YES - designed sample mice, not real" : "No"],
    ["Model", exp.model],
    ["Groups", detail.groups.map((g) => `${groupLabel(g)} (n=${detail.mice.filter((m) => m.groupId === g.id).length})`).join("; ")],
    ["DAI", `${exp.daiMode} of weight-loss, stool and blood scores, each 0-${exp.daiScale}`],
    [],
    ["HOW TO PUT THIS INTO GRAPHPAD PRISM"],
    ["1", "Open this .xlsx file in Excel (or LibreOffice) and choose a sheet, e.g. Body_weight_pct_XY."],
    ["2", "In Prism: File > New > New Data Table and Graph > XY. Choose: X = Numbers, Y = Enter and plot a single Y value for each point (or replicates if you regroup columns)."],
    ["3", "Select all cells in the sheet (Ctrl+A), copy (Ctrl+C), click the top-left cell of the Prism XY table and paste (Ctrl+V). Day goes in the X column; each mouse is one Y column, titled Group - Mouse ID."],
    ["4", "Repeat with Weight_loss_pct_XY and DAI_XY for the other XY graphs. Raw_weight_g, Stool_score and Blood_score are the same layout."],
    ["5", "Endpoint_by_group: in Prism use a Column table; each column is one parameter for one group (colon length, histology, tumour count, largest tumour)."],
    ["6", "Mean_SEM_summary gives n, mean, SD and SEM per group per day if you want to plot mean +/- SEM directly."],
    ["7", "Mouse_info and All_data_long contain every mouse and every value, so no parameter is missed."],
    [],
    ["Sheets in this file"],
    ["Body_weight_pct_XY", "Day rows, one column per mouse, grouped by treatment"],
    ["Weight_loss_pct_XY", "Day rows, one column per mouse"],
    ["DAI_XY", "Day rows, one column per mouse"],
    ["Raw_weight_g / Stool_score / Blood_score", "Raw daily values, same XY layout"],
    ["Endpoint_by_group", "Colon length, histology, tumour count, largest tumour as Prism column datasets"],
    ["Mean_SEM_summary", "n, mean, SD, SEM per group per day"],
    ["Mouse_info", "Mouse ID, cage, sex, genotype, group, baseline, endpoint"],
    ["All_data_long", "Every mouse, every day, every parameter in one table"],
  ];

  const prismSheets = (): Sheet[] => [
    { name: "README_Prism", rows: readmeRows() },
    { name: "Body_weight_pct_XY", rows: xyRows("weightPct") },
    { name: "Weight_loss_pct_XY", rows: xyRows("weightLoss") },
    { name: "DAI_XY", rows: xyRows("dai") },
    { name: "Raw_weight_g", rows: xyRows("weight") },
    { name: "Stool_score", rows: xyRows("stool") },
    { name: "Blood_score", rows: xyRows("blood") },
    { name: "Endpoint_by_group", rows: endpointRows() },
    { name: "Mean_SEM_summary", rows: summaryRows() },
    { name: "Mouse_info", rows: mouseInfoRows() },
    { name: "All_data_long", rows: longRows() },
  ];

  const safeName = exp.name.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "experiment";
  const downloadBlob = (filename: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = useMutation({
    mutationFn: () => api.exportCsv({ experimentId: exp.id }),
    onSuccess: (res) => {
      download(res.filename, res.csv, "text/csv");
      setMsg(`Downloaded ${res.filename}`);
    },
    onError: () => setMsg("CSV export failed."),
  });

  const downloadPrism = () => {
    downloadBlob(`ColitisLab_${safeName}_for_Prism.xlsx`, buildXlsx(prismSheets()));
    setMsg("Downloaded Excel (.xlsx) — all parameters, one sheet each. This is the Excel copy; the .pzfx file above is the one that opens directly in GraphPad Prism.");
  };

  /* True GraphPad Prism file (.pzfx, PrismXMLVersion 5.00): XY tables for
     body weight / weight loss / DAI by day (one Y column per group, one
     subcolumn per mouse) and Column tables for the final endpoint day and
     harvest measures. Opens directly in Prism 9, and in Prism 10
     (compatibility mode). Data tables only — make graphs/analyses in Prism. */
  const prismFileXml = (): string => {
    const miceOf = (groupId: number) =>
      detail.mice.filter((m) => m.groupId === groupId && m.status !== "excluded");
    const xyTable = (title: string, metric: ExportMetric, decimals = 3) => ({
      title,
      xTitle: "Days",
      xValues: days,
      decimals,
      groups: detail.groups.map((g) => ({
        title: groupLabel(g),
        subcolumns: miceOf(g.id).map((mouse) =>
          days.map((day) => valueFor(mouse, metric, day, true)),
        ),
      })),
    });
    const finalDay = (metric: ExportMetric): number | null => {
      const scored = days.filter((day) =>
        detail.groups.some((g) =>
          miceOf(g.id).some((mouse) => valueFor(mouse, metric, day, true) !== null),
        ),
      );
      return scored.length ? Math.max(...scored) : null;
    };
    const columnTable = (
      title: string,
      get: (mouse: Mouse) => number | null,
      decimals = 3,
    ) => ({
      title,
      decimals,
      groups: detail.groups.map((g) => ({
        title: groupLabel(g),
        values: miceOf(g.id).map(get),
      })),
    });
    const lossDay = finalDay("weightLoss");
    const daiDay = finalDay("dai");
    const harvest: { title: string; get: (m: Mouse) => number | null; decimals?: number }[] = [
      { title: "Colon length (cm)", get: (m) => m.colonLengthCm },
      { title: "Colon weight (g)", get: (m) => m.colonWeightG },
      { title: "Spleen weight (mg)", get: (m) => m.spleenWeightMg, decimals: 1 },
      { title: "Histology score", get: (m) => m.histologyScore, decimals: 2 },
      { title: "Tumour count", get: (m) => m.tumorCount, decimals: 0 },
      { title: "Largest tumour (mm)", get: (m) => m.largestTumorMm, decimals: 2 },
    ];
    return buildPzfx({
      title: exp.name,
      notes: `${exp.isDemo ? "DEMO SAMPLE DATA — designed sample mice, not a real experiment. " : ""}Exported from ColitisLab. XY tables: X = Days, one Y column per group, one subcolumn (replicate) per mouse. Column tables: one column per group, one value per mouse. Make graphs and analyses in Prism (repeated-measures two-way ANOVA / mixed model for the time course).`,
      constants: [
        { name: "Experiment Date", value: exp.startDate },
        { name: "Experiment ID", value: `EXP-${String(exp.id).padStart(3, "0")}` },
        { name: "Project", value: exp.name },
        { name: "Protocol", value: `${exp.model} model, ${fmt(exp.dssPercent)}% DSS (${exp.dssGrade})` },
      ],
      xyTables: [
        xyTable("Body weight (% of baseline)", "weightPct", 2),
        xyTable("Weight loss (%)", "weightLoss", 2),
        xyTable(
          `DAI (${exp.daiMode}, 0-${exp.daiMode === "sum" ? exp.daiScale * 3 : exp.daiScale})`,
          "dai",
          2,
        ),
        xyTable("Raw weight (g)", "weight", 2),
      ],
      columnTables: [
        ...(lossDay !== null
          ? [
              columnTable(
                `Weight loss (%) — Day ${lossDay} endpoint`,
                (mouse) => valueFor(mouse, "weightLoss", lossDay, true),
                2,
              ),
            ]
          : []),
        ...(daiDay !== null
          ? [
              columnTable(
                `DAI — Day ${daiDay} endpoint`,
                (mouse) => valueFor(mouse, "dai", daiDay, true),
                2,
              ),
            ]
          : []),
        ...harvest
          .filter((param) =>
            detail.mice.some((m) => m.status !== "excluded" && param.get(m) !== null),
          )
          .map((param) => columnTable(param.title, param.get, param.decimals)),
      ],
    });
  };
  const downloadPrismFile = () => {
    downloadBlob(
      `ColitisLab_${safeName}.pzfx`,
      new Blob([prismFileXml()], { type: "application/x-graphpad-prism" }),
    );
    setMsg(
      "Downloaded the Prism file (.pzfx) — open it directly in GraphPad Prism 9 or 10. XY tables for weight / weight loss / DAI by day, Column tables for endpoint and harvest.",
    );
  };
  const downloadRaw = () => {
    const sheets: Sheet[] = [
      { name: "All_data_long", rows: longRows() },
      { name: "Raw_weight_g", rows: xyRows("weight") },
      { name: "Stool_score", rows: xyRows("stool") },
      { name: "Blood_score", rows: xyRows("blood") },
      { name: "Mouse_info", rows: mouseInfoRows() },
      { name: "Endpoint_by_group", rows: endpointRows() },
    ];
    downloadBlob(`ColitisLab_${safeName}_raw_data.xlsx`, buildXlsx(sheets));
    setMsg("Downloaded raw data (.xlsx): every mouse, every day, all values.");
  };

  /* Graphs for download: one clean mean +/- SEM line per group. */
  const meanSeries = (metric: ExportMetric) =>
    days.map((day) => {
      const row: Record<string, number | string | [number, number] | null> = { day };
      for (const g of detail.groups) {
        const values = detail.mice
          .filter((m) => m.groupId === g.id && m.status !== "excluded")
          .map((m) => valueFor(m, metric, day))
          .filter((v): v is number => v !== null);
        const stats = meanSem(values);
        row[`g${g.id}`] = stats ? Math.round(stats.mean * 100) / 100 : null;
        row[`g${g.id}_err`] = stats ? [stats.sem, stats.sem] : [0, 0];
      }
      return row;
    });
  const colonSeries = detail.groups.map((g) => {
    const values = detail.mice
      .filter((m) => m.groupId === g.id && m.status !== "excluded")
      .map((m) => m.colonLengthCm)
      .filter((v): v is number => v !== null);
    const stats = meanSem(values);
    return {
      name: groupLabel(g),
      mean: stats ? Math.round(stats.mean * 100) / 100 : null,
      err: stats ? ([stats.sem, stats.sem] as [number, number]) : ([0, 0] as [number, number]),
      fill: g.color,
    };
  });
  const hasColon = colonSeries.some((d) => d.mean !== null);

  // Same day-by-day significance stars as Graphs & Stats, so the downloaded
  // PNG/SVG graphs carry them too.
  const exportGroupLabels = detail.groups.map(groupLabel);
  const exportSigControlIdx = referenceGroupIndex(detail);
  const exportSignificance = (metric: ExportMetric) =>
    buildDaySignificance(
      days,
      exportGroupLabels,
      (day) =>
        detail.groups.map((g) =>
          detail.mice
            .filter((m) => m.groupId === g.id && m.status !== "excluded")
            .map((m) => valueFor(m, metric, day, true))
            .filter((v): v is number => v !== null),
        ),
      {
        controlIdx: exportSigControlIdx,
        groupColors: detail.groups.map((g) => g.color),
      },
    );

  const exportLineChart = (metric: ExportMetric, yLabel: string) => {
    const significance = exportSignificance(metric);
    return (
    <ResponsiveContainer
      width="100%"
      height={280 + (significance ? significance.topMargin - 12 : 0)}
    >
      <LineChart
        data={meanSeries(metric)}
        margin={{
          top: significance?.topMargin ?? 12,
          right: significance ? (sigDisplay === "stars" ? 60 : 92) : 16,
          bottom: 8,
          left: 0,
        }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="day" type="number" domain={[0, maxDay]} tickCount={maxDay + 1} label={{ value: "Days", position: "insideBottom", offset: -2 }} />
        <YAxis domain={["auto", "auto"]} label={{ value: yLabel, angle: -90, position: "insideLeft" }} width={68} />
        <Tooltip />
        <Legend verticalAlign="bottom" />
        {significance && (
          <Customized
            component={
              <DaySignificanceLabels
                significance={significance}
                maxDay={maxDay}
                display={sigDisplay}
              />
            }
          />
        )}
        {detail.groups.map((g) => (
          <Line
            isAnimationActive={false}
            key={g.id}
            type="monotone"
            dataKey={`g${g.id}`}
            name={`${groupLabel(g)} (mean ± SEM)`}
            stroke={g.color}
            strokeWidth={3}
            dot={{ r: 6, strokeWidth: 2, fill: "var(--surface)" }}
            connectNulls
          >
            <ErrorBar dataKey={`g${g.id}_err`} width={7} strokeWidth={1.6} stroke={g.color} />
          </Line>
        ))}
      </LineChart>
    </ResponsiveContainer>
    );
  };

  // Final pictures for the download: latest scored day, every group vs
  // Control, brackets with stars + exact p-values on the graph itself.
  const exportControlIdx = referenceGroupIndex(detail);
  const exportControlLabel = exportGroupLabels[exportControlIdx] ?? "Control";
  const exportGroupValues = (metric: ExportMetric, day: number): number[][] =>
    detail.groups.map((g) =>
      detail.mice
        .filter((m) => m.groupId === g.id && m.status !== "excluded")
        .map((m) => valueFor(m, metric, day, true))
        .filter((v): v is number => v !== null),
    );
  const exportFinalDay = (metric: ExportMetric): number | null => {
    const scored = days.filter((day) =>
      exportGroupValues(metric, day).some((vals) => vals.length > 0),
    );
    return scored.length ? Math.max(...scored) : null;
  };
  const exportFinalLossDay = exportFinalDay("weightLoss");
  const exportFinalDaiDay = exportFinalDay("dai");
  const exportTimeDots = (metric: ExportMetric, day: number): FinalFigureDot[] =>
    detail.mice
      .filter((m) => m.status !== "excluded")
      .map((m) => {
        const gi = detail.groups.findIndex((x) => x.id === m.groupId);
        const value = valueFor(m, metric, day, true);
        return value === null || gi < 0 ? null : { gi, value, mouse: m.label };
      })
      .filter((d): d is FinalFigureDot => d !== null);
  const hasFinalPictures = detail.groups.length >= 2;

  const chartRefs: { base: string; ref: React.RefObject<HTMLDivElement | null> }[] = [
    { base: "body_weight_pct", ref: weightChartRef },
    { base: "weight_loss_pct", ref: lossChartRef },
    { base: "DAI", ref: daiChartRef },
    ...(hasFinalPictures && exportFinalLossDay !== null
      ? [{ base: "final_weight_loss_vs_control", ref: finalLossChartRef }]
      : []),
    ...(hasFinalPictures && exportFinalDaiDay !== null
      ? [{ base: "final_DAI_vs_control", ref: finalDaiChartRef }]
      : []),
    ...(hasColon ? [{ base: "colon_length", ref: colonChartRef }] : []),
  ];
  const svgText = (ref: React.RefObject<HTMLDivElement | null>): string | null => {
    const svg = ref.current?.querySelector("svg");
    if (!svg) return null;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bg.setAttribute("width", "100%");
    bg.setAttribute("height", "100%");
    bg.setAttribute("fill", "#ffffff");
    clone.insertBefore(bg, clone.firstChild);
    return new XMLSerializer()
      .serializeToString(clone)
      .replaceAll("var(--border)", "#d9e4e6")
      .replaceAll("var(--surface-alt)", "#eef4f4")
      .replaceAll("var(--surface)", "#ffffff")
      .replaceAll("var(--dim)", "#5a6e73")
      .replaceAll("var(--accent)", "#0b5563")
      .replaceAll("var(--danger)", "#b42318")
      .replaceAll("var(--text)", "#12262b");
  };
  const pngBytes = async (svg: string): Promise<Uint8Array | null> => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("png"));
        img.src = url;
      });
      const scale = 3;
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx2d = canvas.getContext("2d");
      if (!ctx2d) return null;
      ctx2d.fillStyle = "#ffffff";
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
      ctx2d.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  const graphFiles = async (): Promise<{ name: string; data: Uint8Array }[]> => {
    const encoder = new TextEncoder();
    const files: { name: string; data: Uint8Array }[] = [];
    for (const { base, ref } of chartRefs) {
      const svg = svgText(ref);
      if (!svg) continue;
      files.push({ name: `graphs/${base}.svg`, data: encoder.encode(svg) });
      const png = await pngBytes(svg);
      if (png) files.push({ name: `graphs/${base}.png`, data: png });
    }
    return files;
  };
  const downloadGraphs = async () => {
    setBusy("graphs");
    try {
      const files = await graphFiles();
      downloadBlob(`ColitisLab_${safeName}_graphs.zip`, buildZip(files));
      setMsg(`Downloaded graphs (.zip): ${files.length} files, PNG + SVG for each graph.`);
    } finally {
      setBusy("");
    }
  };
  const longCsv = () => {
    const esc = (v: string | number | null) => {
      const s = v === null ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };
    return longRows().map((row) => row.map(esc).join(",")).join("\n");
  };
  const downloadEverything = async () => {
    setBusy("everything");
    try {
      const encoder = new TextEncoder();
      const prism = new Uint8Array(await buildXlsx(prismSheets()).arrayBuffer());
      const raw = new Uint8Array(
        await buildXlsx([
          { name: "All_data_long", rows: longRows() },
          { name: "Mouse_info", rows: mouseInfoRows() },
        ]).arrayBuffer(),
      );
      const files = [
        { name: `ColitisLab_${safeName}.pzfx`, data: encoder.encode(prismFileXml()) },
        { name: `ColitisLab_${safeName}_for_Prism.xlsx`, data: prism },
        { name: `ColitisLab_${safeName}_raw_data.xlsx`, data: raw },
        { name: `ColitisLab_${safeName}_all_data.csv`, data: encoder.encode(longCsv()) },
        { name: "methods_paragraph.txt", data: encoder.encode(methods) },
        {
          name: "README.txt",
          data: encoder.encode(
            [
              `ColitisLab export — ${exp.name}${exp.isDemo ? " (DEMO SAMPLE DATA, designed sample mice)" : ""}`,
              "",
              ".pzfx: true GraphPad Prism file (PrismXMLVersion 5.00) - open directly in Prism 9 or 10. XY tables by day + Column tables for endpoint/harvest.",
              "for_Prism.xlsx: Excel checking copy (does not open as a Prism file).",
              "raw_data.xlsx / all_data.csv: every mouse, every day, every parameter.",
              "graphs/: body weight %, weight loss %, DAI (and colon length) as PNG + SVG, mean +/- SEM per group, with significance stars/ns for every day at the top of each line graph, plus final_weight_loss_vs_control and final_DAI_vs_control: the final pictures comparing every group with Control on the latest scored day, brackets with stars and exact p-values on the graph.",
              "methods_paragraph.txt: ARRIVE-style draft — check bracketed parts before use.",
            ].join("\n"),
          ),
        },
        ...(await graphFiles()),
      ];
      downloadBlob(`ColitisLab_${safeName}_everything.zip`, buildZip(files));
      setMsg("Downloaded everything (.zip): Prism file (.pzfx), Excel, raw data, CSV, graphs and methods paragraph.");
    } finally {
      setBusy("");
    }
  };

  const copyMethods = async () => {
    try {
      await navigator.clipboard.writeText(methods);
      setMsg("Methods paragraph copied.");
    } catch {
      setMsg("Copy was blocked — select the text and copy manually.");
    }
  };

  const choices: { title: string; text: string; action: () => void; pending?: boolean }[] = [
    {
      title: "Download Prism file (.pzfx) — opens directly in GraphPad Prism",
      text: "True Prism file (PrismXMLVersion 5.00), compatible with GraphPad Prism 9 and Prism 10 (compatibility mode). XY tables for body weight %, weight loss % and DAI by day — one Y column per group, one subcolumn per mouse — plus Column tables for the endpoint day and harvest (colon length/weight, spleen, histology, tumours). Just open it in Prism; no copy-paste.",
      action: downloadPrismFile,
    },
    {
      title: "Download Excel (.xlsx)",
      text: "Excel copy, all parameters, one sheet each: body weight %, weight loss %, DAI, raw weight, stool, blood, endpoint, mean ± SEM, mouse info. For checking in Excel — it does not open as a Prism file; use the .pzfx above for Prism.",
      action: downloadPrism,
    },
    {
      title: "Download Raw Data",
      text: "Excel (.xlsx) with every mouse and every day: weights, stool, blood, DAI, colon, histology, cage, genotype. CSV version below.",
      action: downloadRaw,
    },
    {
      title: "Download Graphs",
      text: `All graphs as PNG + SVG in one .zip: body weight %, weight loss %, DAI and colon length, one mean ± SEM line per group, endpoint significance beside each line's final point (shown as ${sigDisplay === "p" ? "p-values" : sigDisplay === "both" ? "stars + p-values" : "stars"} — change it with the toggle below), plus the final pictures vs Control.`,
      action: () => void downloadGraphs(),
      pending: busy === "graphs",
    },
    {
      title: "Download Everything",
      text: "One .zip with the Prism file (.pzfx) + Excel + raw data + CSV + graphs + methods paragraph. Send this single file and nothing is missed.",
      action: () => void downloadEverything(),
      pending: busy === "everything",
    },
  ];

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-2xl font-semibold">Download — one click</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          {exp.isDemo ? "Demo sample data. " : ""}For GraphPad Prism, download the{" "}
          <strong>.pzfx Prism file</strong> — it opens directly in Prism 9 and Prism 10
          (compatibility mode), with XY tables by day and Column tables for endpoint/harvest.
          The .xlsx is the Excel copy only.
        </p>
        <div className="mt-3">
          <SigDisplayToggle value={sigDisplay} onChange={onSigDisplayChange} />
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {choices.map((choice, i) => (
            <div key={choice.title} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
              <button
                type="button"
                className={`${i === 0 ? btnPrimary : btnGhost} w-full px-4 py-3 text-base`}
                disabled={choice.pending}
                onClick={choice.action}
              >
                {choice.pending ? "Preparing…" : `⬇ ${choice.title}`}
              </button>
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">{choice.text}</p>
            </div>
          ))}
        </div>
        {exp.isDemo && (
          <div className="mt-4 rounded-xl border border-[var(--accent)] bg-[var(--surface-alt)] p-3 text-sm">
            <p className="font-bold">Demo step 4 — try the download (sample data, safe):</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>Press <strong>⬇ Download Prism file (.pzfx)</strong> above. You get a true Prism file with all demo parameters — nothing missed.</li>
              <li>Open the .pzfx file directly in GraphPad Prism 9 or 10. XY tables (weight, weight loss, DAI by day) and Column tables (endpoint, colon, histology) are already made.</li>
              <li>Make a graph from an XY table in Prism and check it matches the ColitisLab graph. Then start your own experiment from the demo.</li>
            </ol>
          </div>
        )}
        <div className="mt-4 rounded-xl bg-[var(--surface-alt)] p-3 text-sm">
          <p className="font-bold">Open it in Prism, step by step:</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>Press <strong>⬇ Download Prism file (.pzfx)</strong> above.</li>
            <li>Open the downloaded <strong>.pzfx</strong> file in GraphPad Prism 9 or 10 (double-click, or File → Open). No Excel, no copy-paste.</li>
            <li>You will see XY tables — <strong>Body weight (%)</strong>, <strong>Weight loss (%)</strong>, <strong>DAI</strong> (X = Days, one Y column per group, one subcolumn per mouse) — and Column tables for the endpoint day and harvest.</li>
            <li>Select an XY table and make a graph (mean ± SEM), then run your analysis in Prism. The Excel (.xlsx) download is only a checking copy.</li>
          </ol>
        </div>
        {msg && (
          <p role="status" className="mt-3 text-sm font-medium">
            {msg}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">Graphs in the download</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          One mean ± SEM line per group, with the endpoint significance label beside each
          line's final point (* vs {exportControlLabel}, ns = not significant vs{" "}
          {exportControlLabel}), the big endpoint box at the top right of each graph, and the final
          pictures at the end. Significance is shown as{" "}
          {sigDisplay === "p" ? "p-values" : sigDisplay === "both" ? "stars + p-values" : "stars"}{" "}
          — change it with “Show significance as” at the top of this page. These exact
          graphs are saved as PNG + SVG.
        </p>
        <h4 className="font-display mt-4 text-lg font-semibold">Body weight (% of baseline)</h4>
        <div ref={weightChartRef}>{exportLineChart("weightPct", "% of baseline")}</div>
        <h4 className="font-display mt-4 text-lg font-semibold">Weight loss (%)</h4>
        <div ref={lossChartRef}>{exportLineChart("weightLoss", "Weight loss (%)")}</div>
        <h4 className="font-display mt-4 text-lg font-semibold">
          Disease Activity Index ({exp.daiMode}, 0–{exp.daiMode === "sum" ? exp.daiScale * 3 : exp.daiScale})
        </h4>
        <div ref={daiChartRef}>{exportLineChart("dai", "DAI")}</div>
        {hasFinalPictures && exportFinalLossDay !== null && (
          <>
            <h4 className="font-display mt-4 text-lg font-semibold">
              Final picture — Weight loss (%) vs {exportControlLabel} (Day{" "}
              {exportFinalLossDay})
            </h4>
            <div ref={finalLossChartRef}>
              <FinalVsControlFigure
                title="Weight loss (%)"
                yLabel="Weight loss (%)"
                unit="%"
                day={exportFinalLossDay}
                groupLabels={exportGroupLabels}
                groupColors={detail.groups.map((g) => g.color)}
                values={exportGroupValues("weightLoss", exportFinalLossDay)}
                dots={exportTimeDots("weightLoss", exportFinalLossDay)}
                controlIdx={exportControlIdx}
                display={sigDisplay}
              />
            </div>
          </>
        )}
        {hasFinalPictures && exportFinalDaiDay !== null && (
          <>
            <h4 className="font-display mt-4 text-lg font-semibold">
              Final picture — DAI vs {exportControlLabel} (Day {exportFinalDaiDay})
            </h4>
            <div ref={finalDaiChartRef}>
              <FinalVsControlFigure
                title="Disease Activity Index (DAI)"
                yLabel="DAI"
                unit=""
                day={exportFinalDaiDay}
                groupLabels={exportGroupLabels}
                groupColors={detail.groups.map((g) => g.color)}
                values={exportGroupValues("dai", exportFinalDaiDay)}
                dots={exportTimeDots("dai", exportFinalDaiDay)}
                controlIdx={exportControlIdx}
                display={sigDisplay}
              />
            </div>
          </>
        )}
        {hasColon && (
          <>
            <h4 className="font-display mt-4 text-lg font-semibold">Colon length at endpoint (cm)</h4>
            <div ref={colonChartRef}>
              <ResponsiveContainer width="100%" height={260}>
                <ComposedChart data={colonSeries} margin={{ top: 12, right: 16, bottom: 8, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="name" type="category" interval={0} tick={{ fontSize: 12 }} />
                  <YAxis domain={[0, "auto"]} label={{ value: "cm", angle: -90, position: "insideLeft" }} width={52} />
                  <Tooltip />
                  <Bar dataKey="mean" name="Mean ± SEM" isAnimationActive={false}>
                    {colonSeries.map((d) => (
                      <Cell key={d.name} fill={d.fill} fillOpacity={0.55} />
                    ))}
                    <ErrorBar dataKey="err" width={7} strokeWidth={1.6} />
                  </Bar>
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">Data export (CSV)</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          One row per mouse per day: weights, % of baseline, component scores, DAI (sum and mean),
          colon length, histology, group and blind code. Opens in Excel, R, Python or GraphPad
          Prism. A single-parameter Prism-ready CSV is also in Graphs &amp; Stats → Statistics.
        </p>
        <button type="button" className={`${btnPrimary} mt-4`} disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
          {exportCsv.isPending ? "Preparing…" : "Download CSV"}
        </button>
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <h3 className="font-display text-xl font-semibold">ARRIVE-style methods paragraph</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Generated from this experiment's settings. Fill in the bracketed parts — ethics approval,
          histology scale, statistics — and check every number against your protocol before use.
        </p>
        <textarea
          aria-label="Methods paragraph"
          className={`${inputCls} mt-3 min-h-56 leading-relaxed`}
          value={methods}
          onChange={(e) => setMethods(e.target.value)}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} onClick={copyMethods}>
            Copy paragraph
          </button>
          <button type="button" className={btnGhost} onClick={() => download("ColitisLab_methods.txt", methods)}>
            Download .txt
          </button>
          <button type="button" className={btnGhost} onClick={() => setMethods(methodsParagraph(detail))}>
            Regenerate from settings
          </button>
        </div>
      </section>
    </div>
  );
}

/* ---------- Experiment view ---------- */

type ExpTab = "setup" | "sheet" | "graphs" | "export";

function ExperimentView({
  id,
  onBack,
  onOpenExperiment,
}: {
  id: number;
  onBack: () => void;
  onOpenExperiment?: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ExpTab>("sheet");
  // Stars (published convention) by default; user can switch to p-value/both.
  const [sigDisplay, setSigDisplay] = useState<SigDisplay>("stars");
  const detail = useQuery({
    queryKey: ["experiment", id],
    queryFn: () => api.getExperiment({ id }),
  });
  const experimentsList = useQuery({
    queryKey: ["experiments"],
    queryFn: () => api.listExperiments({}),
  });
  const createDemo = useMutation({
    mutationFn: () => api.createDemo({}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setTab("graphs");
      onOpenExperiment?.(res.id);
    },
  });
  const openDemo = () => {
    const existing = experimentsList.data?.experiments.find(
      (e) =>
        e.isDemo &&
        e.name.startsWith("DEMO CHECK") &&
        !e.name.startsWith("DEMO CHECK 2") &&
        e.id !== id,
    );
    setTab("graphs");
    if (existing) onOpenExperiment?.(existing.id);
    else createDemo.mutate();
  };
  const startFromDemo = useMutation({
    mutationFn: () =>
      api.cloneExperiment({ id, name: "My experiment (from demo template)" }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      onOpenExperiment?.(res.id);
    },
  });
  const toggleBlind = useMutation({
    mutationFn: (blinded: boolean) => api.updateExperiment({ id, blinded }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["experiment", id] });
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
    },
  });

  if (detail.isPending) return <p className="py-10 text-center text-[var(--dim)]">Loading experiment…</p>;
  if (detail.error || !detail.data)
    return (
      <div className="py-10 text-center">
        <p className="text-[var(--danger)]">Could not load this experiment.</p>
        <button type="button" className={`${btnGhost} mt-3`} onClick={onBack}>
          Back to experiments
        </button>
      </div>
    );

  const d = detail.data;
  const exp = d.experiment;
  const tabs: { key: ExpTab; label: string }[] = [
    { key: "setup", label: "Setup" },
    { key: "sheet", label: "Daily Sheet" },
    { key: "graphs", label: "Graphs & Stats" },
    { key: "export", label: "Export" },
  ];

  return (
    <div>
      <button type="button" className="text-sm font-medium text-[var(--accent)]" onClick={onBack}>
        ← All experiments
      </button>
      <div className="mt-2 flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-3xl leading-tight font-semibold">{exp.name}</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {[exp.strain, exp.sex, exp.ageWeeks ? `${fmt(exp.ageWeeks, 0)} weeks` : ""]
              .filter(Boolean)
              .join(" · ")}
            {` · ${fmt(exp.dssPercent)}% DSS (${exp.dssGrade}) · ${
              exp.model === "AOM-DSS"
                ? `${exp.cycles} cycles × ${exp.durationDays} days DSS + ${exp.recoveryDays} days recovery`
                : `${exp.durationDays} days, one cycle`
            } · `}
            {exp.mouseCount} mice in {exp.groupCount} groups
            {exp.startDate ? ` · Day 0 = ${exp.startDate}` : ""}
          </p>
          <p className="mt-2 flex flex-wrap gap-1.5 text-xs font-semibold">
            <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 font-mono-num">EXP-{String(exp.id).padStart(3, "0")}</span>
            <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5">{exp.model} model</span>
            <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 capitalize">{exp.status}</span>
          </p>
        </div>
        <button
          type="button"
          aria-pressed={exp.blinded}
          className={`rounded-full border px-4 py-2 text-sm font-semibold ${
            exp.blinded
              ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
              : "border-[var(--border)] bg-[var(--surface)]"
          }`}
          disabled={toggleBlind.isPending}
          onClick={() => toggleBlind.mutate(!exp.blinded)}
        >
          {exp.blinded ? "🙈 Blinded — tap to unblind" : "👁 Unblinded — tap to blind"}
        </button>
      </div>

      {exp.isDemo && (
        <section
          aria-label="Demo guide"
          className="mt-3 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4"
        >
          <p className="text-sm font-bold">
            ▶ Demo — sample data, safe to explore. Nothing here is a real experiment.
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Like a GraphPad Prism example file: follow the 4 steps, tap anything, change
            values — your own experiments are not affected.
            {exp.name.startsWith("DEMO CHECK 2")
              ? " This reshuffled demo is set up as a gradient at Day 7 vs Control: DSS ****, partially effective DSS + Treatment A *** (weight loss) / ** (DAI), stronger DSS + Treatment B borderline * (weight loss) but ns (DAI). Open Graphs & Stats to see the verdict, then read the raw per-mouse table and re-analyse it yourself."
              : exp.name.startsWith("DEMO CHECK") &&
                " This demo is set up so DSS is **** significantly different from Control at Day 7 while DSS + Treatment is ns — not significantly different from Control. Open Graphs & Stats to see the verdict, then read the raw per-mouse table and re-analyse it yourself."}
          </p>
          <ol className="mt-3 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["setup", "1 · Setup", "Groups, mice, DSS % and days"],
                ["sheet", "2 · Daily Sheet", "Fill weight, stool (S) and blood (B) — DAI calculates itself"],
                ["graphs", "3 · Graphs & Stats", "Significance verdict vs Control, weight, DAI, mean ± SEM, exact p-values, raw data table"],
                ["export", "4 · Export", "Download demo data for Prism, raw data, graphs — then import into Prism"],
              ] as [ExpTab, string, string][]
            ).map(([key, title, text]) => (
              <li key={key}>
                <button
                  type="button"
                  aria-label={`Demo step: ${title}`}
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                  className={`w-full rounded-xl border px-3 py-2.5 text-left ${
                    tab === key
                      ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                      : "border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  <span className="block text-sm font-bold">{title}</span>
                  <span className="block text-xs text-[var(--dim)]">{text}</span>
                </button>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            disabled={startFromDemo.isPending}
            onClick={() => startFromDemo.mutate()}
          >
            {startFromDemo.isPending
              ? "Creating your experiment…"
              : "Start my own experiment from this demo"}
          </button>
          <p className="mt-1.5 text-xs text-[var(--dim)]">
            Copies the groups and settings with fresh mouse IDs, randomisation and blinding
            codes — no demo scores. Delete the demo itself from Setup when you're done.
          </p>
          {startFromDemo.isError && (
            <p className="mt-1 text-sm text-[var(--danger)]">
              Could not create your experiment from the demo — try again.
            </p>
          )}
        </section>
      )}

      <nav className="mt-5 flex gap-1 overflow-x-auto border-b border-[var(--border)]" aria-label="Experiment sections">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-pressed={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-11 shrink-0 border-b-2 px-3 text-sm font-semibold whitespace-nowrap ${
              tab === t.key
                ? "border-[var(--accent)] text-[var(--accent)]"
                : "border-transparent text-[var(--dim)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <div className="mt-5">
        {tab === "setup" && (
          <div className="space-y-6">
            <PlanTab detail={d} onDeleted={onBack} />
            <details className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <summary className="font-display cursor-pointer text-xl font-semibold">
                Mice &amp; endpoint — IDs, genotype, colon, histology, tumours
              </summary>
              <div className="mt-4">
                <MiceTab detail={d} />
              </div>
            </details>
          </div>
        )}
        {tab === "sheet" && <ScoreTab detail={d} />}
        {tab === "graphs" && (
          <GraphsTab
            detail={d}
            sigDisplay={sigDisplay}
            onSigDisplayChange={setSigDisplay}
            onOpenDemo={openDemo}
            openingDemo={createDemo.isPending}
          />
        )}
        {tab === "export" && (
          <ExportTab
            key={exp.id}
            detail={d}
            sigDisplay={sigDisplay}
            onSigDisplayChange={setSigDisplay}
          />
        )}
      </div>
    </div>
  );
}

/* ---------- Release & publish pack ---------- */

function ReleasePanel() {
  const [msg, setMsg] = useState("");
  const downloadAll = () => {
    const enc = new TextEncoder();
    const blob = buildZip(
      RELEASE_FILES.map((f) => ({ name: `colitislab/${f.name}`, data: enc.encode(f.content) })),
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ColitisLab_Release_Pack.zip";
    a.click();
    URL.revokeObjectURL(url);
    setMsg("Downloaded ColitisLab_Release_Pack.zip — documents + standalone demo. The complete source code is in the separate ColitisLab_Release_2026-12-24.zip pack sent with this update.");
  };
  const steps: [string, string][] = [
    ["1 · Create the repo (only you, ~2 min)", "You already have GitHub (peacock8954). Create a new PUBLIC repository named colitislab — do not tick README/.gitignore/license, the pack already has them. Repo: github.com/peacock8954/colitislab"],
    ["2 · Upload the pack (only you, ~5 min)", "Unzip ColitisLab_Release_2026-12-24.zip (sent with this update — it contains the complete updated source code). On the empty repo page choose “uploading an existing file” and drag in the contents of its colitislab folder. The download buttons below give the documents + demo only. Sample data only — no real experiments are in the pack."],
    ["3 · Zenodo DOI (only you)", "Log in to Zenodo with ORCID, switch ON peacock8954/colitislab under Zenodo → GitHub BEFORE releasing. Then GitHub → Releases → tag v1.0.0, attach ColitisLab_Demo.html, publish. Zenodo archives it and mints your DOI."],
    ["4 · Web version on Vercel (not built yet — next step)", "Honest status: the downloadable demo works anywhere today, but the full app still needs a standalone web build before Vercel can host it — that build is the next thing to build. Then Vercel → Import peacock8954/colitislab → Deploy (only you, for the account). Later updates: push to GitHub and the same link updates automatically."],
    ["5 · Publish the paper (only you submit)", "Confirm affiliation, DAI rubric and Prism opening, add the DOI, then submit paper.md to JOSS with the repo URL. Zenodo DOI first; do not submit to JOSS and Bioinformatics at the same time."],
  ];
  return (
    <div>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        Prepared for you: the complete updated code package matching this hosted version (in the
        ColitisLab_Release_2026-12-24.zip pack sent with this update), README, MIT LICENSE in your
        name, CITATION.cff, JOSS paper draft, single-file downloadable demo, and a step-by-step
        guide. One piece is not built yet: the standalone web edition for Vercel (Step 4).
        Nothing is published yet — it goes public only when you create the repository.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={`${btnPrimary} px-5 py-3 text-base`} onClick={downloadAll}>
          ⬇ Download release pack (.zip)
        </button>
        {RELEASE_FILES.map((f) => (
          <button
            key={f.name}
            type="button"
            className={btnGhost}
            aria-label={`Download ${f.label}`}
            onClick={() => {
              download(f.name, f.content, f.name.endsWith(".html") ? "text/html" : "text/plain");
              setMsg(`Downloaded ${f.name}.`);
            }}
          >
            ⬇ {f.name}
          </button>
        ))}
      </div>
      {msg && <p className="mt-2 text-sm font-medium text-[var(--accent)]">{msg}</p>}
      <ol className="mt-5 space-y-3">
        {steps.map(([title, body]) => (
          <li key={title} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
            <p className="font-semibold">{title}</p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{body}</p>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-sm leading-relaxed text-[var(--dim)]">
        Full detail, exact clicks and wording are in <strong>RELEASE_GUIDE.md</strong> in the download.
        Decisions still yours: affiliation line, exact DAI rubric, opening the .pzfx in your Prism,
        and when to press publish.
      </p>
    </div>
  );
}

/* ---------- App shell ---------- */

type HomeTab = "experiments" | "calculator" | "rubric" | "guide" | "release";

export function App() {
  const queryClient = useQueryClient();
  const [homeTab, setHomeTab] = useState<HomeTab>("experiments");
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [msg, setMsg] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [confirmArchiveId, setConfirmArchiveId] = useState<number | null>(null);
  const [modelFilter, setModelFilter] = useState<string>("all");
  const [rubricScale, setRubricScale] = useState<4 | 5>(5);

  const experiments = useQuery({
    queryKey: ["experiments"],
    queryFn: () => api.listExperiments({}),
  });
  const cloneExperiment = useMutation({
    mutationFn: (id: number) => api.cloneExperiment({ id }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setMsg("Cloned as a new template experiment — fresh randomisation and blinding codes, no old scores.");
      setOpenId(res.id);
    },
    onError: () => setMsg("Cloning failed."),
  });
  const setStatus = useMutation({
    mutationFn: (args: { id: number; status: "active" | "completed" | "archived" }) =>
      api.updateExperiment(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["experiments"] }),
    onError: () => setMsg("Could not update the experiment status."),
  });
  const createAomDemo = useMutation({
    mutationFn: () => api.createAomDemo({}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setOpenId(res.id);
    },
  });
  const createHarvestDemo = useMutation({
    mutationFn: () => api.createHarvestDemo({}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setOpenId(res.id);
    },
    onError: () => setMsg("Could not create the harvest demo."),
  });
  const createDemo = useMutation({
    mutationFn: () => api.createDemo({}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setOpenId(res.id);
    },
    onError: () => setMsg("Could not create the demo experiment."),
  });
  const createReshuffledDemo = useMutation({
    mutationFn: () => api.createReshuffledDemo({}),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["experiments"] });
      setOpenId(res.id);
    },
    onError: () => setMsg("Could not create the reshuffled demo experiment."),
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-5xl px-4 pb-10">
        {openId !== null ? (
          <div className="pt-4">
            <ExperimentView id={openId} onBack={() => setOpenId(null)} onOpenExperiment={setOpenId} />
          </div>
        ) : (
          <>
            <header className="pt-6 pb-2">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                Plan a DSS colitis experiment, randomise and blind your groups, score disease
                activity cage-side on your phone, and leave with publication graphs, a CSV and a
                methods paragraph.
              </p>
            </header>

            <nav className="mt-3 flex flex-wrap gap-1 border-b border-[var(--border)]" aria-label="ColitisLab sections">
              {(
                [
                  ["experiments", "Experiments"],
                  ["calculator", "DSS calculator"],
                  ["rubric", "DAI rubric"],
                  ["guide", "How to use in lab"],
                  ["release", "Release & publish"],
                ] as [HomeTab, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={homeTab === key}
                  onClick={() => setHomeTab(key)}
                  className={`min-h-11 border-b-2 px-3 text-sm font-semibold ${
                    homeTab === key
                      ? "border-[var(--accent)] text-[var(--accent)]"
                      : "border-transparent text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>

            <div className="mt-5">
              {homeTab === "calculator" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
                  <h2 className="font-display text-2xl font-semibold">DSS dose calculator</h2>
                  <p className="mt-1 mb-4 text-sm text-[var(--dim)]">
                    How much DSS to weigh, how much solution to make, and when to make it fresh.
                  </p>
                  <DssCalculator />
                </section>
              )}

              {homeTab === "rubric" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
                  <h2 className="font-display text-2xl font-semibold">Disease Activity Index rubric</h2>
                  <div className="mt-3 flex gap-2" role="group" aria-label="Rubric scale">
                    {([5, 4] as const).map((scale) => (
                      <button
                        key={scale}
                        type="button"
                        aria-label={`Show 0 to ${scale} rubric`}
                        aria-pressed={rubricScale === scale}
                        onClick={() => setRubricScale(scale)}
                        className={`min-h-11 rounded-lg border px-4 text-sm font-semibold ${rubricScale === scale ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)]"}`}
                      >
                        0–{scale} scale
                      </button>
                    ))}
                  </div>
                  <div className="mt-3">
                    <RubricTable scale={rubricScale} />
                  </div>
                </section>
              )}

              {homeTab === "guide" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
                  <h2 className="font-display mb-4 text-2xl font-semibold">How to use ColitisLab in the lab</h2>
                  <HowToGuide />
                </section>
              )}

              {homeTab === "release" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
                  <h2 className="font-display mb-3 text-2xl font-semibold">Release &amp; publish ColitisLab</h2>
                  <ReleasePanel />
                </section>
              )}

              {homeTab === "experiments" &&
                (creating ? (
                  <NewExperimentForm
                    onCreated={(id) => {
                      setCreating(false);
                      setOpenId(id);
                    }}
                    onCancel={() => setCreating(false)}
                  />
                ) : (
                  <div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={`${btnPrimary} px-5 py-3 text-base`}
                        disabled={createDemo.isPending}
                        onClick={() => {
                          const existing = experiments.data?.experiments.find(
                            (e) =>
                              e.isDemo &&
                              e.name.startsWith("DEMO CHECK") &&
                              !e.name.startsWith("DEMO CHECK 2"),
                          );
                          if (existing) setOpenId(existing.id);
                          else createDemo.mutate();
                        }}
                      >
                        {createDemo.isPending
                          ? "Opening demo…"
                          : "▶ Open Demo — ns vs significant check"}
                      </button>
                      <button
                        type="button"
                        className={`${btnPrimary} px-5 py-3 text-base`}
                        disabled={createReshuffledDemo.isPending}
                        onClick={() => {
                          const existing = experiments.data?.experiments.find(
                            (e) => e.isDemo && e.name.startsWith("DEMO CHECK 2"),
                          );
                          if (existing) setOpenId(existing.id);
                          else createReshuffledDemo.mutate();
                        }}
                      >
                        {createReshuffledDemo.isPending
                          ? "Opening reshuffled demo…"
                          : "▶ Open Demo Check 2 — reshuffled: partial vs borderline"}
                      </button>
                      <button type="button" className={`${btnGhost} px-4 py-3`} onClick={() => setCreating(true)}>
                        + New experiment
                      </button>
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={createAomDemo.isPending}
                        onClick={() => createAomDemo.mutate()}
                      >
                        {createAomDemo.isPending ? "Creating demo…" : "Explore AOM-DSS demo (sample data)"}
                      </button>
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={createHarvestDemo.isPending}
                        onClick={() => {
                          const existing = experiments.data?.experiments.find(
                            (e) => e.isDemo && e.name.startsWith("HARVEST DEMO"),
                          );
                          if (existing) setOpenId(existing.id);
                          else createHarvestDemo.mutate();
                        }}
                      >
                        {createHarvestDemo.isPending
                          ? "Opening harvest demo…"
                          : "Harvest demo — complete endpoint (sample)"}
                      </button>
                    </div>
                    {msg && <p className="mt-2 text-sm text-[var(--danger)]">{msg}</p>}

                    {experiments.isPending && <p className="py-8 text-[var(--dim)]">Loading experiments…</p>}
                    {experiments.error && (
                      <p className="py-8 text-[var(--danger)]">Could not load experiments. Pull to retry or reopen ColitisLab.</p>
                    )}
                    {experiments.data && experiments.data.experiments.length > 0 && (
                      <div className="mt-5 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                        <input
                          aria-label="Search experiments"
                          className={inputCls}
                          placeholder="Search by name, EXP ID, strain…"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                        <select aria-label="Filter by status" className={inputCls} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                          <option value="all">All statuses</option>
                          <option value="active">Active</option>
                          <option value="completed">Completed</option>
                          <option value="archived">Archived</option>
                        </select>
                        <select aria-label="Filter by model" className={inputCls} value={modelFilter} onChange={(e) => setModelFilter(e.target.value)}>
                          <option value="all">All models</option>
                          <option value="DSS">DSS</option>
                          <option value="AOM-DSS">AOM-DSS</option>
                          <option value="TNBS">TNBS</option>
                          <option value="Adoptive transfer">Adoptive transfer</option>
                          <option value="Other">Other</option>
                        </select>
                      </div>
                    )}
                    {experiments.data && experiments.data.experiments.length === 0 && (
                      <div className="mt-6 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-6 text-center">
                        <p className="font-display text-xl font-semibold">No experiments yet</p>
                        <p className="mx-auto mt-2 max-w-md text-sm text-[var(--dim)]">
                          Create your first experiment — groups, randomisation and blinding codes
                          are set up for you — or explore the clearly-labelled demo first. New to
                          ColitisLab? See “How to use in lab” above.
                        </p>
                      </div>
                    )}
                    <div className="mt-5 space-y-3">
                      {experiments.data?.experiments
                        .filter((exp: Experiment) => {
                          const q = search.trim().toLowerCase();
                          const matchesSearch =
                            !q ||
                            exp.name.toLowerCase().includes(q) ||
                            `exp-${String(exp.id).padStart(3, "0")}`.includes(q) ||
                            exp.strain.toLowerCase().includes(q) ||
                            exp.model.toLowerCase().includes(q);
                          return (
                            matchesSearch &&
                            (statusFilter === "all" || exp.status === statusFilter) &&
                            (modelFilter === "all" || exp.model === modelFilter)
                          );
                        })
                        .map((exp: Experiment) => (
                          <article
                            key={exp.id}
                            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
                          >
                            <button
                              type="button"
                              aria-label={`Open experiment ${exp.name}`}
                              onClick={() => setOpenId(exp.id)}
                              className="block w-full text-left"
                            >
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-xl font-semibold">{exp.name}</span>
                                {exp.isDemo && (
                                  <span className="rounded-full bg-[var(--warn-bg)] px-2 py-0.5 text-xs font-bold text-[var(--warn)]">
                                    DEMO
                                  </span>
                                )}
                                <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold font-mono-num">
                                  EXP-{String(exp.id).padStart(3, "0")}
                                </span>
                                <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold">
                                  {exp.model}
                                </span>
                                <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold capitalize">
                                  {exp.status}
                                </span>
                                {exp.blinded && !exp.isDemo && (
                                  <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-semibold">
                                    Blinded
                                  </span>
                                )}
                              </span>
                              <span className="mt-1 block text-sm text-[var(--dim)]">
                                {[exp.strain, exp.sex].filter(Boolean).join(" · ")}
                                {exp.model === "DSS" ? ` · ${fmt(exp.dssPercent)}% DSS` : ""}
                                {` · ${exp.durationDays} days · ${exp.mouseCount} mice · ${exp.groupCount} groups · ${exp.scoredDays} day${exp.scoredDays === 1 ? "" : "s"} scored`}
                                {exp.startDate ? ` · started ${exp.startDate}` : " · no start date set"}
                              </span>
                            </button>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button type="button" className={btnGhost} aria-label={`Clone ${exp.name} as template`} disabled={cloneExperiment.isPending} onClick={() => cloneExperiment.mutate(exp.id)}>
                                Clone as template
                              </button>
                              {exp.status === "active" && (
                                <button type="button" className={btnGhost} aria-label={`Mark ${exp.name} completed`} onClick={() => setStatus.mutate({ id: exp.id, status: "completed" })}>
                                  Mark completed
                                </button>
                              )}
                              {exp.status !== "archived" ? (
                                confirmArchiveId === exp.id ? (
                                  <>
                                    <button type="button" className="rounded-lg bg-[var(--warn)] px-3 py-2 text-sm font-semibold text-white" aria-label={`Confirm archive ${exp.name}`} onClick={() => { setStatus.mutate({ id: exp.id, status: "archived" }); setConfirmArchiveId(null); }}>
                                      Confirm archive
                                    </button>
                                    <button type="button" className={btnGhost} onClick={() => setConfirmArchiveId(null)}>
                                      Keep active
                                    </button>
                                  </>
                                ) : (
                                  <button type="button" className={btnGhost} aria-label={`Archive ${exp.name}`} onClick={() => setConfirmArchiveId(exp.id)}>
                                    Archive
                                  </button>
                                )
                              ) : (
                                <button type="button" className={btnGhost} aria-label={`Reactivate ${exp.name}`} onClick={() => setStatus.mutate({ id: exp.id, status: "active" })}>
                                  Reactivate
                                </button>
                              )}
                            </div>
                          </article>
                        ))}
                      {experiments.data &&
                        experiments.data.experiments.length > 0 &&
                        experiments.data.experiments.filter(
                          (exp: Experiment) =>
                            (statusFilter === "all" || exp.status === statusFilter) &&
                            (modelFilter === "all" || exp.model === modelFilter) &&
                            (!search.trim() ||
                              exp.name.toLowerCase().includes(search.trim().toLowerCase())),
                        ).length === 0 && (
                          <p className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-5 text-center text-sm text-[var(--dim)]">
                            No experiments match that search/filter. Clear the search or choose “All”.
                          </p>
                        )}
                    </div>
                  </div>
                ))}
            </div>
          </>
        )}

        <footer className="mt-12 border-t border-[var(--border)] pt-4 text-center text-sm text-[var(--dim)]">
          <p>
            <span className="font-display font-semibold text-[var(--text)]">ColitisLab</span> ·
            Created by Pooja Rani Mina, PhD
          </p>
          <p className="mt-1 text-xs">
            Free tool for IBD researchers. Always follow your approved animal protocol — ColitisLab
            flags thresholds, it does not replace veterinary or ethics oversight.
          </p>
        </footer>
      </main>
    </div>
  );
}
