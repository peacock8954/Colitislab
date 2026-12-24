import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

function ageWeeksAt(dob: string, onDate: string): number | "" {
  if (!dob) return "";
  const birth = new Date(`${dob}T00:00:00`);
  const on = onDate ? new Date(`${onDate}T00:00:00`) : new Date();
  if (Number.isNaN(birth.getTime()) || Number.isNaN(on.getTime())) return "";
  return Math.round(((on.getTime() - birth.getTime()) / (7 * 24 * 60 * 60 * 1000)) * 10) / 10;
}

const GROUP_COLORS = ["#0B5563", "#C2410C", "#6D28D9", "#15803D", "#B42318", "#1D4ED8", "#A16207", "#0F766E"];
const BLIND_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
}

export function parseWeightBands(bands: string): number[] {
  const parsed = bands.split(",").map((v) => parseFloat(v.trim())).filter((v) => Number.isFinite(v));
  return parsed.length === 5 ? parsed : [1, 5, 10, 15, 20];
}

export function weightLossScore(lossPct: number, scale: number = 5, bands?: string): number {
  if (scale === 5) {
    const [b0, b1, b2, b3, b4] = parseWeightBands(bands ?? "1,5,10,15,20") as [number, number, number, number, number];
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

const experimentOut = z.object({
  id: z.number(),
  name: z.string(),
  model: z.enum(["DSS", "AOM-DSS", "TNBS", "Adoptive transfer", "Other"]),
  status: z.enum(["active", "completed", "archived"]),
  strain: z.string(),
  sex: z.string(),
  ageWeeks: z.number().nullable(),
  dssPercent: z.number(),
  dssGrade: z.string(),
  dssSupplier: z.string(),
  startDate: z.string(),
  durationDays: z.number(),
  freshEveryDays: z.number(),
  humaneThreshold: z.number(),
  daiMode: z.enum(["sum", "mean"]),
  daiScale: z.number(),
  weightBands: z.string(),
  cycles: z.number(),
  recoveryDays: z.number(),
  postRecoveryDays: z.number(),
  aomDate: z.string(),
  aomDoseMgKg: z.number(),
  aomConcMgMl: z.number(),
  aomExtraUl: z.number(),
  blinded: z.boolean(),
  isDemo: z.boolean(),
  notes: z.string(),
  createdAt: z.string(),
  groupCount: z.number(),
  mouseCount: z.number(),
  scoredDays: z.number(),
});

type ExperimentRow = typeof schema.experiments.$inferSelect;

function toExperimentOut(
  row: ExperimentRow,
  counts: { groupCount: number; mouseCount: number; scoredDays: number },
): z.infer<typeof experimentOut> {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    status: row.status,
    strain: row.strain,
    sex: row.sex,
    ageWeeks: row.ageWeeks,
    dssPercent: row.dssPercent,
    dssGrade: row.dssGrade,
    dssSupplier: row.dssSupplier,
    startDate: row.startDate,
    durationDays: row.durationDays,
    freshEveryDays: row.freshEveryDays,
    humaneThreshold: row.humaneThreshold,
    daiMode: row.daiMode,
    daiScale: row.daiScale,
    weightBands: row.weightBands,
    cycles: row.cycles,
    recoveryDays: row.recoveryDays,
    postRecoveryDays: row.postRecoveryDays,
    aomDate: row.aomDate,
    aomDoseMgKg: row.aomDoseMgKg,
    aomConcMgMl: row.aomConcMgMl,
    aomExtraUl: row.aomExtraUl,
    blinded: row.blinded === 1,
    isDemo: row.isDemo === 1,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    ...counts,
  };
}

async function loadCounts(ctx: Ctx, experimentId: number) {
  const db = ctx.db<typeof schema>();
  const gs = await db.select().from(schema.groups).where(eq(schema.groups.experimentId, experimentId));
  const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, experimentId));
  const mouseIds = ms.map((m) => m.id);
  const scores = mouseIds.length
    ? await db.select().from(schema.dailyScores).where(inArray(schema.dailyScores.mouseId, mouseIds))
    : [];
  return {
    groupCount: gs.length,
    mouseCount: ms.length,
    scoredDays: new Set(scores.map((s) => s.day)).size,
  };
}

const groupInput = z.object({
  name: z.string().trim().min(1).max(80),
  treatment: z.string().trim().max(200).default(""),
  nMice: z.number().int().min(0).max(60).default(0),
  nFemale: z.number().int().min(0).max(60).default(0),
  nMale: z.number().int().min(0).max(60).default(0),
});

export const Actions = {
  listExperiments: defineAction({
    description: "Lists all saved ColitisLab experiments, newest first, with group, mouse and scored-day counts.",
    request: z.object({}),
    response: z.object({ experiments: z.array(experimentOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.experiments).orderBy(asc(schema.experiments.id));
      const out = [];
      for (const row of [...rows].reverse()) {
        out.push(toExperimentOut(row, await loadCounts(ctx, row.id)));
      }
      return { experiments: out };
    },
  }),

  getExperiment: defineAction({
    description: "Returns one experiment with its groups, mice and every daily DAI score.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      experiment: experimentOut,
      groups: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          treatment: z.string(),
          color: z.string(),
          blindCode: z.string(),
          sort: z.number(),
        }),
      ),
      mice: z.array(
        z.object({
          id: z.number(),
          groupId: z.number(),
          label: z.string(),
          cage: z.string(),
          sex: z.enum(["", "Female", "Male"]),
          dob: z.string(),
          genotype: z.string(),
          baselineWeightG: z.number().nullable(),
          aomBaselineWeightG: z.number().nullable(),
          tumorCount: z.number().nullable(),
          largestTumorMm: z.number().nullable(),
          deathDay: z.number().nullable(),
          colonLengthCm: z.number().nullable(),
          colonWeightG: z.number().nullable(),
          spleenWeightMg: z.number().nullable(),
          histologyScore: z.number().nullable(),
          status: z.enum(["alive", "endpoint", "found_dead", "excluded"]),
          notes: z.string(),
        }),
      ),
      cageNotes: z.array(z.object({ cage: z.string(), note: z.string() })),
      scores: z.array(
        z.object({
          id: z.number(),
          mouseId: z.number(),
          day: z.number(),
          weightG: z.number().nullable(),
          stoolScore: z.number().nullable(),
          bleedingScore: z.number().nullable(),
          notes: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.experiments).where(eq(schema.experiments.id, args.id));
      if (!row) throw new Error("Experiment not found.");
      const gs = await db
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.experimentId, args.id))
        .orderBy(asc(schema.groups.sort));
      const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.id)).orderBy(asc(schema.mice.id));
      const mouseIds = ms.map((m) => m.id);
      const scores = mouseIds.length
        ? await db
            .select()
            .from(schema.dailyScores)
            .where(inArray(schema.dailyScores.mouseId, mouseIds))
            .orderBy(asc(schema.dailyScores.day))
        : [];
      const notes = await db
        .select()
        .from(schema.cageNotes)
        .where(eq(schema.cageNotes.experimentId, args.id));
      return {
        experiment: toExperimentOut(row, await loadCounts(ctx, row.id)),
        cageNotes: notes.map((n) => ({ cage: n.cage, note: n.note })),
        groups: gs.map((g) => ({
          id: g.id,
          name: g.name,
          treatment: g.treatment,
          color: g.color,
          blindCode: g.blindCode,
          sort: g.sort,
        })),
        mice: ms.map((m) => ({
          id: m.id,
          groupId: m.groupId,
          label: m.label,
          cage: m.cage,
          sex: m.sex,
          dob: m.dob,
          genotype: m.genotype,
          baselineWeightG: m.baselineWeightG,
          aomBaselineWeightG: m.aomBaselineWeightG,
          tumorCount: m.tumorCount,
          largestTumorMm: m.largestTumorMm,
          deathDay: m.deathDay,
          colonLengthCm: m.colonLengthCm,
          colonWeightG: m.colonWeightG,
          spleenWeightMg: m.spleenWeightMg,
          histologyScore: m.histologyScore,
          status: m.status,
          notes: m.notes,
        })),
        scores: scores.map((s) => ({
          id: s.id,
          mouseId: s.mouseId,
          day: s.day,
          weightG: s.weightG,
          stoolScore: s.stoolScore,
          bleedingScore: s.bleedingScore,
          notes: s.notes,
        })),
      };
    },
  }),

  createExperiment: defineAction({
    description:
      "Creates an experiment with groups and mice, optionally randomising mice across groups and assigning shuffled blinding codes.",
    request: z.object({
      name: z.string().trim().min(1).max(120),
      model: z.enum(["DSS", "AOM-DSS", "TNBS", "Adoptive transfer", "Other"]).default("DSS"),
      strain: z.string().trim().max(80).default(""),
      sex: z.enum(["Female", "Male"]),
      cohortDob: z.string().max(20).default(""),
      cycles: z.number().int().min(1).max(10).default(1),
      recoveryDays: z.number().int().min(0).max(60).default(14),
      postRecoveryDays: z.number().int().min(0).max(60).default(0),
      aomDate: z.string().max(20).default(""),
      aomDoseMgKg: z.number().min(0).max(100).default(10),
      aomConcMgMl: z.number().min(0.01).max(100).default(2),
      aomExtraUl: z.number().min(0).max(100).default(0),
      genotype: z.string().trim().max(40).default(""),
      ageWeeks: z.number().min(0).max(200).nullable().default(null),
      dssPercent: z.number().min(0).max(20),
      dssGrade: z.string().trim().max(80).default("36–50 kDa"),
      dssSupplier: z.string().trim().max(120).default(""),
      startDate: z.string().max(20).default(""),
      durationDays: z.number().int().min(1).max(60),
      freshEveryDays: z.number().int().min(1).max(14).default(2),
      humaneThreshold: z.number().min(20).max(25).default(20),
      daiMode: z.enum(["sum", "mean"]).default("mean"),
      daiScale: z.union([z.literal(4), z.literal(5)]).default(5),
      weightBands: z.string().max(60).default("1,5,10,15,20"),
      micePerCage: z.number().int().min(1).max(20).default(5),
      randomise: z.boolean().default(true),
      groups: z.array(groupInput).min(1).max(12),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: args.name,
          model: args.model,
          cycles: args.model === "AOM-DSS" ? args.cycles : 1,
          recoveryDays: args.recoveryDays,
          postRecoveryDays: args.model === "AOM-DSS" ? 0 : args.postRecoveryDays,
          aomDate: args.aomDate,
          aomDoseMgKg: args.aomDoseMgKg,
          aomConcMgMl: args.aomConcMgMl,
          aomExtraUl: args.aomExtraUl,
          status: "active",
          strain: args.strain,
          sex: args.sex,
          ageWeeks: args.ageWeeks,
          dssPercent: args.dssPercent,
          dssGrade: args.dssGrade,
          dssSupplier: args.dssSupplier,
          startDate: args.startDate,
          durationDays: args.durationDays,
          freshEveryDays: args.freshEveryDays,
          humaneThreshold: args.humaneThreshold,
          daiMode: args.daiMode,
          daiScale: args.daiScale,
          weightBands: args.weightBands,
          blinded: 1,
          isDemo: 0,
        })
        .returning();
      if (!exp) throw new Error("Could not create experiment.");

      const codes = shuffle(BLIND_LETTERS.split("")).slice(0, args.groups.length);
      const groupIds: number[] = [];
      for (let i = 0; i < args.groups.length; i++) {
        const g = args.groups[i] as z.infer<typeof groupInput>;
        const [inserted] = await db
          .insert(schema.groups)
          .values({
            experimentId: exp.id,
            name: g.name,
            treatment: g.treatment,
            color: GROUP_COLORS[i % GROUP_COLORS.length] as string,
            blindCode: codes[i] ?? String(i + 1),
            sort: i,
          })
          .returning();
        if (inserted) groupIds.push(inserted.id);
      }

      // Mouse labels M01..Mn; allocation shuffled when randomising.
      // Cages are sex-segregated: females and males are never mixed in a cage.
      // One experiment = one sex only (all male OR all female, never mixed).
      const groupCounts = args.groups.map((g) => {
        const total = g.nMice > 0 ? g.nMice : g.nFemale + g.nMale;
        return {
          female: args.sex === "Female" ? total : 0,
          male: args.sex === "Male" ? total : 0,
          unsexed: 0,
          total,
        };
      });
      const total = groupCounts.reduce((sum, c) => sum + c.total, 0);
      const labels = Array.from({ length: total }, (_, i) => `M${String(i + 1).padStart(2, "0")}`);
      const allocation: { label: string; groupIndex: number; sex: "" | "Female" | "Male" }[] = [];
      groupCounts.forEach((counts, gi) => {
        for (let k = 0; k < counts.female; k++) allocation.push({ label: "", groupIndex: gi, sex: "Female" });
        for (let k = 0; k < counts.male; k++) allocation.push({ label: "", groupIndex: gi, sex: "Male" });
        for (let k = 0; k < counts.unsexed; k++) allocation.push({ label: "", groupIndex: gi, sex: "" });
      });
      const orderedLabels = args.randomise ? shuffle(labels) : labels;
      allocation.forEach((slot, i) => {
        slot.label = orderedLabels[i] as string;
      });
      allocation.sort((a, b) => a.label.localeCompare(b.label));

      const cageSeen = new Map<string, number>();
      for (const slot of allocation) {
        const key = `${slot.groupIndex}:${slot.sex}`;
        const seen = cageSeen.get(key) ?? 0;
        cageSeen.set(key, seen + 1);
        const cageIndex = Math.floor(seen / args.micePerCage);
        const sexTag = slot.sex === "Female" ? "F" : slot.sex === "Male" ? "M" : "";
        await db.insert(schema.mice).values({
          experimentId: exp.id,
          groupId: groupIds[slot.groupIndex] as number,
          label: slot.label,
          cage: `Cage ${slot.groupIndex + 1}${sexTag}.${cageIndex + 1}`,
          sex: slot.sex,
          dob: args.cohortDob,
          genotype: args.genotype,
        });
      }
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  updateExperiment: defineAction({
    description: "Updates experiment settings such as DSS concentration, duration, blinding state and humane-endpoint threshold.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(120).optional(),
      model: z.enum(["DSS", "AOM-DSS", "TNBS", "Adoptive transfer", "Other"]).optional(),
      status: z.enum(["active", "completed", "archived"]).optional(),
      strain: z.string().trim().max(80).optional(),
      sex: z.string().trim().max(40).optional(),
      ageWeeks: z.number().min(0).max(200).nullable().optional(),
      dssPercent: z.number().min(0).max(20).optional(),
      dssGrade: z.string().trim().max(80).optional(),
      dssSupplier: z.string().trim().max(120).optional(),
      startDate: z.string().max(20).optional(),
      durationDays: z.number().int().min(1).max(60).optional(),
      freshEveryDays: z.number().int().min(1).max(14).optional(),
      humaneThreshold: z.number().min(20).max(25).optional(),
      daiMode: z.enum(["sum", "mean"]).optional(),
      daiScale: z.union([z.literal(4), z.literal(5)]).optional(),
      weightBands: z.string().max(60).optional(),
      cycles: z.number().int().min(1).max(10).optional(),
      recoveryDays: z.number().int().min(0).max(60).optional(),
      postRecoveryDays: z.number().int().min(0).max(60).optional(),
      aomDate: z.string().max(20).optional(),
      aomDoseMgKg: z.number().min(0).max(100).optional(),
      aomConcMgMl: z.number().min(0.01).max(100).optional(),
      aomExtraUl: z.number().min(0).max(100).optional(),
      blinded: z.boolean().optional(),
      notes: z.string().max(4000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { id, blinded, ...rest } = args;
      await db
        .update(schema.experiments)
        .set({ ...rest, ...(blinded !== undefined ? { blinded: blinded ? 1 : 0 } : {}) })
        .where(eq(schema.experiments.id, id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteExperiment: defineAction({
    description: "Permanently deletes an experiment with its groups, mice and scores.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.id));
      const mouseIds = ms.map((m) => m.id);
      if (mouseIds.length) {
        await db.delete(schema.dailyScores).where(inArray(schema.dailyScores.mouseId, mouseIds));
      }
      await db.delete(schema.mice).where(eq(schema.mice.experimentId, args.id));
      await db.delete(schema.cageNotes).where(eq(schema.cageNotes.experimentId, args.id));
      await db.delete(schema.groups).where(eq(schema.groups.experimentId, args.id));
      await db.delete(schema.experiments).where(eq(schema.experiments.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  cloneExperiment: defineAction({
    description:
      "Clones an experiment as a template for a new cohort: copies settings, groups and mouse numbers with fresh randomisation and blinding codes, but no scores or endpoint data.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(120).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [src] = await db.select().from(schema.experiments).where(eq(schema.experiments.id, args.id));
      if (!src) throw new Error("Experiment not found.");
      const srcGroups = await db
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.experimentId, args.id))
        .orderBy(asc(schema.groups.sort));
      const srcMice = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.id));
      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: args.name ?? `${src.name} (copy)`,
          model: src.model,
          status: "active",
          strain: src.strain,
          sex: src.sex,
          ageWeeks: src.ageWeeks,
          dssPercent: src.dssPercent,
          dssGrade: src.dssGrade,
          dssSupplier: src.dssSupplier,
          startDate: "",
          durationDays: src.durationDays,
          freshEveryDays: src.freshEveryDays,
          humaneThreshold: src.humaneThreshold,
          daiMode: src.daiMode,
          daiScale: src.daiScale,
          weightBands: src.weightBands,
          cycles: src.cycles,
          recoveryDays: src.recoveryDays,
          postRecoveryDays: src.postRecoveryDays,
          aomDate: "",
          aomDoseMgKg: src.aomDoseMgKg,
          aomConcMgMl: src.aomConcMgMl,
          aomExtraUl: src.aomExtraUl,
          blinded: 1,
          isDemo: 0,
          notes: src.isDemo ? "" : src.notes,
        })
        .returning();
      if (!exp) throw new Error("Could not clone experiment.");
      const codes = shuffle(BLIND_LETTERS.split("")).slice(0, srcGroups.length);
      const groupIds: number[] = [];
      const groupSizes: number[] = [];
      for (let i = 0; i < srcGroups.length; i++) {
        const g = srcGroups[i] as (typeof srcGroups)[number];
        groupSizes.push(srcMice.filter((m) => m.groupId === g.id).length);
        const [inserted] = await db
          .insert(schema.groups)
          .values({
            experimentId: exp.id,
            name: g.name,
            treatment: g.treatment,
            color: g.color,
            blindCode: codes[i] ?? String(i + 1),
            sort: i,
          })
          .returning();
        if (inserted) groupIds.push(inserted.id);
      }
      const total = groupSizes.reduce((a, b) => a + b, 0);
      const labels = shuffle(Array.from({ length: total }, (_, i) => `M${String(i + 1).padStart(2, "0")}`));
      const allocation: {
        label: string;
        groupIndex: number;
        sex: "" | "Female" | "Male";
        genotype: string;
      }[] = [];
      srcGroups.forEach((g, gi) => {
        const groupMice = srcMice.filter((m) => m.groupId === g.id);
        for (const m of groupMice)
          allocation.push({ label: "", groupIndex: gi, sex: m.sex, genotype: m.genotype });
      });
      allocation.forEach((slot, i) => {
        slot.label = labels[i] as string;
      });
      allocation.sort((a, b) => a.label.localeCompare(b.label));
      const cageSeen = new Map<string, number>();
      for (const slot of allocation) {
        const key = `${slot.groupIndex}:${slot.sex}`;
        const seen = cageSeen.get(key) ?? 0;
        cageSeen.set(key, seen + 1);
        const sexTag = slot.sex === "Female" ? "F" : slot.sex === "Male" ? "M" : "";
        await db.insert(schema.mice).values({
          experimentId: exp.id,
          groupId: groupIds[slot.groupIndex] as number,
          label: slot.label,
          cage: `Cage ${slot.groupIndex + 1}${sexTag}.${Math.floor(seen / 5) + 1}`,
          sex: slot.sex,
          genotype: slot.genotype,
        });
      }
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  rerandomise: defineAction({
    description: "Re-shuffles mouse-to-group allocation and blinding codes, keeping group sizes unchanged.",
    request: z.object({ experimentId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const gs = await db
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.experimentId, args.experimentId))
        .orderBy(asc(schema.groups.sort));
      const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.experimentId));
      const sizes = gs.map((g) => ms.filter((m) => m.groupId === g.id).length);
      const slots: number[] = [];
      gs.forEach((g, gi) => {
        for (let k = 0; k < (sizes[gi] ?? 0); k++) slots.push(g.id);
      });
      const shuffledSlots = shuffle(slots);
      for (let i = 0; i < ms.length; i++) {
        const mouse = ms[i] as (typeof ms)[number];
        await db
          .update(schema.mice)
          .set({ groupId: shuffledSlots[i] as number })
          .where(eq(schema.mice.id, mouse.id));
      }
      const codes = shuffle(BLIND_LETTERS.split("")).slice(0, gs.length);
      for (let i = 0; i < gs.length; i++) {
        await db
          .update(schema.groups)
          .set({ blindCode: codes[i] ?? String(i + 1) })
          .where(eq(schema.groups.id, (gs[i] as (typeof gs)[number]).id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateMouse: defineAction({
    description: "Updates one mouse: label, cage, baseline weight, endpoint colon length, histology score, status or notes.",
    request: z.object({
      id: z.number().int().positive(),
      label: z.string().trim().min(1).max(40).optional(),
      cage: z.string().trim().max(40).optional(),
      sex: z.enum(["", "Female", "Male"]).optional(),
      dob: z.string().max(20).optional(),
      genotype: z.string().trim().max(40).optional(),
      baselineWeightG: z.number().min(0).max(200).nullable().optional(),
      aomBaselineWeightG: z.number().min(0).max(200).nullable().optional(),
      tumorCount: z.number().int().min(0).max(500).nullable().optional(),
      largestTumorMm: z.number().min(0).max(100).nullable().optional(),
      deathDay: z.number().int().min(0).max(365).nullable().optional(),
      colonLengthCm: z.number().min(0).max(30).nullable().optional(),
      colonWeightG: z.number().min(0).max(20).nullable().optional(),
      spleenWeightMg: z.number().min(0).max(5000).nullable().optional(),
      histologyScore: z.number().min(0).max(100).nullable().optional(),
      status: z.enum(["alive", "endpoint", "found_dead", "excluded"]).optional(),
      notes: z.string().max(1000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { id, ...rest } = args;
      await db.update(schema.mice).set(rest).where(eq(schema.mice.id, id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addMouse: defineAction({
    description: "Adds one mouse to a group of an experiment.",
    request: z.object({
      experimentId: z.number().int().positive(),
      groupId: z.number().int().positive(),
      label: z.string().trim().min(1).max(40),
      cage: z.string().trim().max(40).default(""),
      sex: z.enum(["", "Female", "Male"]).default(""),
      dob: z.string().max(20).default(""),
      genotype: z.string().trim().max(40).default(""),
      baselineWeightG: z.number().min(0).max(200).nullable().default(null),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.mice)
        .values({
          experimentId: args.experimentId,
          groupId: args.groupId,
          label: args.label,
          cage: args.cage,
          sex: args.sex,
          dob: args.dob,
          genotype: args.genotype,
          baselineWeightG: args.baselineWeightG,
        })
        .returning();
      if (!inserted) throw new Error("Could not add mouse.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteMouse: defineAction({
    description: "Deletes one mouse and all of its daily scores.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.dailyScores).where(eq(schema.dailyScores.mouseId, args.id));
      await db.delete(schema.mice).where(eq(schema.mice.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setCohortDob: defineAction({
    description:
      "Sets the same date of birth for every mouse in an experiment, or only one group when groupId is given.",
    request: z.object({
      experimentId: z.number().int().positive(),
      groupId: z.number().int().positive().nullable().default(null),
      dob: z.string().max(20),
    }),
    response: z.object({ updated: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.experimentId));
      const targets = args.groupId ? ms.filter((m) => m.groupId === args.groupId) : ms;
      for (const m of targets) {
        await db.update(schema.mice).set({ dob: args.dob }).where(eq(schema.mice.id, m.id));
      }
      ctx.invalidateQueries();
      return { updated: targets.length };
    },
  }),

  updateCageNote: defineAction({
    description: "Saves (or clears) the free-text note for one cage in an experiment.",
    request: z.object({
      experimentId: z.number().int().positive(),
      cage: z.string().trim().min(1).max(40),
      note: z.string().max(2000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.cageNotes)
        .where(eq(schema.cageNotes.experimentId, args.experimentId));
      const match = existing.find((n) => n.cage === args.cage);
      if (match) {
        await db
          .update(schema.cageNotes)
          .set({ note: args.note })
          .where(eq(schema.cageNotes.id, match.id));
      } else if (args.note.trim()) {
        await db.insert(schema.cageNotes).values({
          experimentId: args.experimentId,
          cage: args.cage,
          note: args.note,
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  renameCage: defineAction({
    description:
      "Renames a cage label (free text, as used in the animal facility) for every mouse in that cage and its cage note.",
    request: z.object({
      experimentId: z.number().int().positive(),
      oldCage: z.string().trim().min(1).max(40),
      newCage: z.string().trim().min(1).max(40),
    }),
    response: z.object({ updated: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ms = await db
        .select()
        .from(schema.mice)
        .where(eq(schema.mice.experimentId, args.experimentId));
      const targets = ms.filter((m) => m.cage === args.oldCage);
      for (const m of targets) {
        await db.update(schema.mice).set({ cage: args.newCage }).where(eq(schema.mice.id, m.id));
      }
      const notes = await db
        .select()
        .from(schema.cageNotes)
        .where(eq(schema.cageNotes.experimentId, args.experimentId));
      for (const n of notes.filter((x) => x.cage === args.oldCage)) {
        await db
          .update(schema.cageNotes)
          .set({ cage: args.newCage })
          .where(eq(schema.cageNotes.id, n.id));
      }
      ctx.invalidateQueries();
      return { updated: targets.length };
    },
  }),

  upsertScore: defineAction({
    description: "Saves (or replaces) one mouse's daily score: weight, stool score, bleeding score and notes for a given day.",
    request: z.object({
      mouseId: z.number().int().positive(),
      day: z.number().int().min(0).max(365),
      weightG: z.number().min(0).max(200).nullable(),
      stoolScore: z.number().int().min(0).max(5).nullable(),
      bleedingScore: z.number().int().min(0).max(5).nullable(),
      notes: z.string().max(1000).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dailyScores)
        .where(eq(schema.dailyScores.mouseId, args.mouseId));
      const match = existing.find((s) => s.day === args.day);
      if (match) {
        await db
          .update(schema.dailyScores)
          .set({
            weightG: args.weightG,
            stoolScore: args.stoolScore,
            bleedingScore: args.bleedingScore,
            notes: args.notes,
          })
          .where(eq(schema.dailyScores.id, match.id));
      } else {
        await db.insert(schema.dailyScores).values({
          mouseId: args.mouseId,
          day: args.day,
          weightG: args.weightG,
          stoolScore: args.stoolScore,
          bleedingScore: args.bleedingScore,
          notes: args.notes,
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteScore: defineAction({
    description: "Deletes one daily score row.",
    request: z.object({ mouseId: z.number().int().positive(), day: z.number().int().min(0).max(365) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dailyScores)
        .where(eq(schema.dailyScores.mouseId, args.mouseId));
      const match = existing.find((s) => s.day === args.day);
      if (match) await db.delete(schema.dailyScores).where(eq(schema.dailyScores.id, match.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createDemo: defineAction({
    description:
      "Creates a fresh, clearly labelled DEMO CHECK sample experiment (fixed designed data, not real mice: Control, DSS and DSS + Treatment, n=6 per group, Day 0-7) set up so at the Day 7 endpoint DSS is significantly different from Control (****) while DSS + Treatment is not significantly different from Control (ns) for both weight loss and DAI, so the significance identification can be visually verified against the raw per-mouse data.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      // Fixed designed sample (not random, not real mice), built so the
      // endpoint verdict is unambiguous and can be re-analysed by hand:
      //   Day 7 weight loss: Control -2.04 ± 0.28%, DSS 11.33 ± 0.62%
      //     (Tukey HSD vs Control p ~ 4e-12, ****), DSS + Treatment
      //     -1.24 ± 0.39% (vs Control p ~ 0.44, ns).
      //   Day 7 DAI (mean): Control 0.11, DSS 3.67 (p ~ 2e-11, ****),
      //     DSS + Treatment 0.44 (p ~ 0.22, ns).
      // The ns verdict also holds with an uncorrected Welch t-test
      // (weight loss p ~ 0.13, DAI p ~ 0.07), so either check agrees.
      const round1 = (v: number) => Math.round(v * 10) / 10;

      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: "DEMO CHECK — ns vs significant (sample, not real)",
          model: "DSS",
          status: "active",
          strain: "C57BL/6J",
          sex: "Female",
          ageWeeks: 8,
          dssPercent: 2.5,
          dssGrade: "36–50 kDa",
          dssSupplier: "",
          startDate: "",
          durationDays: 7,
          freshEveryDays: 2,
          humaneThreshold: 20,
          daiMode: "mean",
          daiScale: 5,
          blinded: 0,
          isDemo: 1,
          notes:
            "DEMO CHECK sample data (fixed designed values, not a real experiment): Control / DSS / DSS + Treatment, n=6 female mice per group, Day 0-7 weights, stool and blood, colon length/weight, spleen weight and histology at endpoint. Set up on purpose so at Day 7 DSS is **** significantly different from Control while DSS + Treatment is ns — not significantly different from Control (weight loss and DAI). Check the verdict at the top of Graphs & Stats, read the raw per-mouse table under the final picture (also in the Daily Sheet), download the raw CSV and re-analyse it yourself. Delete the demo when done; your real experiments are not touched.",
        })
        .returning();
      if (!exp) throw new Error("Could not create demo.");

      const demoGroups = [
        {
          name: "Control",
          treatment: "Drinking water only (sample)",
          color: GROUP_COLORS[3] as string,
          prefix: "C",
        },
        {
          name: "DSS",
          treatment: "2.5% DSS in drinking water (sample) — designed **** vs Control",
          color: GROUP_COLORS[1] as string,
          prefix: "DSS",
        },
        {
          name: "DSS + Treatment",
          treatment:
            "2.5% DSS + test treatment (sample) — designed ns vs Control (rescued to Control level)",
          color: GROUP_COLORS[0] as string,
          prefix: "TRT",
        },
      ];
      // Fixed per-mouse raw values, group by group (n=6 each).
      const baselines: number[][] = [
        [20.4, 19.8, 21.1, 20.0, 20.8, 19.6],
        [20.6, 19.9, 21.3, 20.2, 21.0, 19.7],
        [20.1, 20.9, 19.7, 21.2, 20.5, 19.9],
      ];
      // Target Day 7 weight loss % per mouse (negative = weight gain).
      // Daily weights follow the fractions below towards these endpoints,
      // so Day 7 weights are exactly baseline x (1 - loss/100), rounded
      // to 0.1 g as read off a balance.
      const endpointLossPct: number[][] = [
        [-2.6, -1.8, -2.2, -1.2, -3.0, -1.6],
        [10.8, 12.4, 9.6, 11.7, 13.1, 10.2],
        [-2.0, -0.8, -2.4, -0.2, -1.6, -0.6],
      ];
      const lossFractions: number[][] = [
        [0, 0.15, 0.32, 0.5, 0.67, 0.82, 0.92, 1],
        [0, 0.03, 0.09, 0.2, 0.4, 0.65, 0.85, 1],
        [0, 0.15, 0.32, 0.5, 0.67, 0.82, 0.92, 1],
      ];
      // Small day-to-day wobble (% points) per mouse position, the same in
      // every group and zero on Day 0 and Day 7, so it adds realistic
      // spread without moving any group mean or the endpoint verdict.
      const wobble: number[][] = [
        [0, 0.6, -0.4, 0.3, -0.5, 0.2, -0.2, 0],
        [0, -0.5, 0.6, -0.3, 0.4, -0.2, 0.1, 0],
        [0, 0.2, 0.1, -0.6, 0.3, -0.4, 0.5, 0],
        [0, -0.3, -0.2, 0.5, -0.1, 0.6, -0.4, 0],
        [0, 0.4, -0.6, 0.1, 0.2, -0.5, 0.3, 0],
        [0, -0.4, 0.5, -0.2, -0.3, 0.3, -0.3, 0],
      ];
      // Day 7 stool / bleeding scores per mouse (0-5 scale); earlier days
      // step up towards them.
      const endpointStool: number[][] = [
        [0, 0, 1, 0, 0, 1],
        [4, 5, 4, 4, 5, 4],
        [1, 1, 0, 2, 1, 1],
      ];
      const endpointBlood: number[][] = [
        [0, 0, 0, 0, 0, 0],
        [4, 4, 3, 5, 4, 3],
        [0, 1, 0, 1, 0, 0],
      ];
      const scoreFractions = [0, 0, 0.1, 0.3, 0.5, 0.72, 0.88, 1];
      // Harvest values per mouse, same pattern: DSS far from Control,
      // Treatment back at Control level (ns vs Control).
      const colonLengthCm: number[][] = [
        [8.6, 8.2, 8.8, 8.4, 9.0, 8.3],
        [5.8, 5.4, 6.1, 5.6, 5.2, 5.9],
        [8.3, 8.0, 8.6, 8.2, 8.5, 8.1],
      ];
      const colonWeightG: number[][] = [
        [0.31, 0.33, 0.3, 0.34, 0.32, 0.31],
        [0.55, 0.58, 0.52, 0.57, 0.6, 0.54],
        [0.33, 0.35, 0.31, 0.36, 0.32, 0.34],
      ];
      const spleenWeightMg: number[][] = [
        [86, 92, 88, 95, 84, 90],
        [198, 215, 186, 208, 224, 192],
        [90, 104, 88, 108, 94, 92],
      ];
      const histologyScore: number[][] = [
        [0.2, 0.4, 0.3, 0.5, 0.2, 0.3],
        [9.4, 10.1, 8.7, 9.8, 10.4, 9.1],
        [0.2, 1.1, 0.1, 1.3, 0.4, 0.8],
      ];

      for (let gi = 0; gi < demoGroups.length; gi++) {
        const g = demoGroups[gi] as (typeof demoGroups)[number];
        const [group] = await db
          .insert(schema.groups)
          .values({
            experimentId: exp.id,
            name: g.name,
            treatment: g.treatment,
            color: g.color,
            blindCode: BLIND_LETTERS[gi] as string,
            sort: gi,
          })
          .returning();
        if (!group) continue;
        for (let mi = 0; mi < 6; mi++) {
          const baseline = (baselines[gi] as number[])[mi] as number;
          const [mouse] = await db
            .insert(schema.mice)
            .values({
              experimentId: exp.id,
              groupId: group.id,
              label: `${g.prefix}-${String(mi + 1).padStart(2, "0")}`,
              cage: `Demo cage ${gi + 1}F.${mi < 3 ? 1 : 2}`,
              sex: "Female",
              baselineWeightG: baseline,
              colonLengthCm: (colonLengthCm[gi] as number[])[mi] as number,
              colonWeightG: (colonWeightG[gi] as number[])[mi] as number,
              spleenWeightMg: (spleenWeightMg[gi] as number[])[mi] as number,
              tumorCount: 0,
              largestTumorMm: 0,
              histologyScore: (histologyScore[gi] as number[])[mi] as number,
              status: "endpoint",
            })
            .returning();
          if (!mouse) continue;
          for (let day = 0; day <= 7; day++) {
            const lossPct =
              ((endpointLossPct[gi] as number[])[mi] as number) *
                ((lossFractions[gi] as number[])[day] as number) +
              ((wobble[mi] as number[])[day] as number);
            await db.insert(schema.dailyScores).values({
              mouseId: mouse.id,
              day,
              weightG: round1(baseline * (1 - lossPct / 100)),
              stoolScore: Math.round(
                ((endpointStool[gi] as number[])[mi] as number) *
                  (scoreFractions[day] as number),
              ),
              bleedingScore: Math.round(
                ((endpointBlood[gi] as number[])[mi] as number) *
                  (scoreFractions[day] as number),
              ),
              notes: day === 0 ? "Demo check sample data (designed, not real)" : "",
            });
          }
        }
      }
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  createReshuffledDemo: defineAction({
    description:
      "Creates a fresh, clearly labelled DEMO CHECK 2 reshuffled sample experiment (fixed designed data, not real mice: Control, DSS, DSS + Treatment A and DSS + Treatment B, n=6 per group, Day 0-7) with a different outcome pattern from DEMO CHECK: at the Day 7 endpoint DSS is **** vs Control, partially effective Treatment A is *** (weight loss) / ** (DAI) vs Control, and stronger Treatment B is borderline * for weight loss but ns for DAI vs Control, so the right stars/ns per group and per metric can be checked against the raw per-mouse data. Existing experiments and demos are not touched.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      // Fixed designed sample (not random, not real mice), reshuffled into a
      // 4-group gradient so every group earns a different verdict vs Control
      // at Day 7 (Tukey HSD after one-way ANOVA, cross-checked in SciPy
      // against both Tukey HSD and Dunnett vs Control — same stars/ns):
      //   Weight loss: Control -1.94 ± 0.46%, DSS 11.78 ± 0.68% (****,
      //     p ~ 1e-11), DSS + Treatment A 2.54 ± 0.66% (***, p ~ 0.0004;
      //     partial rescue — far below DSS, still significantly above
      //     Control), DSS + Treatment B 0.98 ± 0.71% (*, p ~ 0.020,
      //     borderline significant).
      //   DAI (mean): Control 0.11 ± 0.07, DSS 3.61 ± 0.23 (****),
      //     Treatment A 1.06 ± 0.16 (**, p ~ 0.0037), Treatment B
      //     0.44 ± 0.16 (ns, p ~ 0.51) — so Treatment B is * on weight
      //     loss but ns on DAI: the verdict is per metric, not per group.
      const round1 = (v: number) => Math.round(v * 10) / 10;

      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: "DEMO CHECK 2 — reshuffled: partial vs borderline (sample, not real)",
          model: "DSS",
          status: "active",
          strain: "C57BL/6J",
          sex: "Female",
          ageWeeks: 8,
          dssPercent: 2.5,
          dssGrade: "36–50 kDa",
          dssSupplier: "",
          startDate: "",
          durationDays: 7,
          freshEveryDays: 2,
          humaneThreshold: 20,
          daiMode: "mean",
          daiScale: 5,
          blinded: 0,
          isDemo: 1,
          notes:
            "DEMO CHECK 2 reshuffled sample data (fixed designed values, not a real experiment): Control / DSS / DSS + Treatment A / DSS + Treatment B, n=6 female mice per group, Day 0-7 weights, stool and blood, colon length/weight, spleen weight and histology at endpoint. Different pattern from DEMO CHECK, on purpose: at Day 7 DSS is **** vs Control (weight loss and DAI), partially effective Treatment A is *** for weight loss and ** for DAI vs Control (much less disease than DSS, still significantly different from Control), and stronger Treatment B is borderline * for weight loss but ns for DAI vs Control. Check the verdict at the top of Graphs & Stats, read the raw per-mouse table under the final picture (also in the Daily Sheet), download the raw CSV and re-analyse it yourself. Delete the demo when done; your real experiments and the other demos are not touched.",
        })
        .returning();
      if (!exp) throw new Error("Could not create reshuffled demo.");

      const demoGroups = [
        {
          name: "Control",
          treatment: "Drinking water only (sample)",
          color: GROUP_COLORS[3] as string,
          prefix: "C",
        },
        {
          name: "DSS",
          treatment: "2.5% DSS in drinking water (sample) — designed **** vs Control",
          color: GROUP_COLORS[1] as string,
          prefix: "DSS",
        },
        {
          name: "DSS + Treatment A",
          treatment:
            "2.5% DSS + treatment A (sample) — partially effective: designed *** weight loss / ** DAI vs Control",
          color: GROUP_COLORS[0] as string,
          prefix: "TA",
        },
        {
          name: "DSS + Treatment B",
          treatment:
            "2.5% DSS + treatment B (sample) — stronger: designed borderline * weight loss, ns DAI vs Control",
          color: GROUP_COLORS[2] as string,
          prefix: "TB",
        },
      ];
      // Fixed per-mouse raw values, group by group (n=6 each).
      const baselines: number[][] = [
        [20.7, 19.9, 21.2, 20.1, 20.9, 19.7],
        [20.3, 21.0, 19.8, 20.8, 19.6, 21.1],
        [19.8, 20.6, 21.3, 20.0, 20.4, 19.9],
        [20.9, 20.2, 19.7, 21.2, 20.5, 20.0],
      ];
      // Target Day 7 weight loss % per mouse (negative = weight gain).
      // Daily weights follow the fractions below towards these endpoints,
      // so Day 7 weights are exactly baseline x (1 - loss/100), rounded
      // to 0.1 g as read off a balance.
      const endpointLossPct: number[][] = [
        [-3.2, -0.6, -2.4, -0.9, -2.9, -1.4],
        [13.9, 10.2, 12.8, 10.9, 13.2, 9.8],
        [4.5, 1.1, 3.8, 0.7, 3.4, 2.1],
        [3.0, -1.3, 2.2, -0.7, 2.6, 0.4],
      ];
      const lossFractions: number[][] = [
        [0, 0.18, 0.35, 0.52, 0.68, 0.84, 0.93, 1],
        [0, 0.02, 0.08, 0.18, 0.38, 0.62, 0.84, 1],
        [0, 0.05, 0.14, 0.28, 0.48, 0.7, 0.88, 1],
        [0, 0.08, 0.2, 0.36, 0.55, 0.74, 0.9, 1],
      ];
      // Small day-to-day wobble (% points) per mouse position, the same in
      // every group and zero on Day 0 and Day 7, so it adds realistic
      // spread without moving any group mean or the endpoint verdict.
      const wobble: number[][] = [
        [0, 0.6, -0.4, 0.3, -0.5, 0.2, -0.2, 0],
        [0, -0.5, 0.6, -0.3, 0.4, -0.2, 0.1, 0],
        [0, 0.2, 0.1, -0.6, 0.3, -0.4, 0.5, 0],
        [0, -0.3, -0.2, 0.5, -0.1, 0.6, -0.4, 0],
        [0, 0.4, -0.6, 0.1, 0.2, -0.5, 0.3, 0],
        [0, -0.4, 0.5, -0.2, -0.3, 0.3, -0.3, 0],
      ];
      // Day 7 stool / bleeding scores per mouse (0-5 scale); earlier days
      // step up towards them.
      const endpointStool: number[][] = [
        [0, 0, 1, 0, 0, 1],
        [5, 4, 5, 4, 4, 3],
        [2, 1, 3, 1, 2, 1],
        [1, 0, 1, 0, 1, 1],
      ];
      const endpointBlood: number[][] = [
        [0, 0, 0, 0, 0, 0],
        [4, 4, 5, 3, 4, 3],
        [1, 1, 1, 1, 0, 1],
        [0, 0, 1, 0, 0, 0],
      ];
      const scoreFractions = [0, 0, 0.1, 0.3, 0.5, 0.72, 0.88, 1];
      // Harvest values per mouse, same gradient: DSS far from Control,
      // Treatment A part-way back, Treatment B close to Control.
      const colonLengthCm: number[][] = [
        [8.7, 8.3, 8.9, 8.4, 8.8, 8.2],
        [5.9, 6.3, 5.6, 6.1, 5.7, 6.4],
        [7.5, 7.9, 7.3, 8.0, 7.6, 7.8],
        [8.1, 8.5, 7.9, 8.6, 8.2, 8.4],
      ];
      const colonWeightG: number[][] = [
        [0.31, 0.33, 0.3, 0.34, 0.32, 0.31],
        [0.56, 0.53, 0.59, 0.55, 0.6, 0.52],
        [0.44, 0.41, 0.46, 0.4, 0.45, 0.42],
        [0.37, 0.34, 0.38, 0.33, 0.36, 0.35],
      ];
      const spleenWeightMg: number[][] = [
        [88, 94, 86, 96, 84, 91],
        [214, 196, 222, 204, 228, 190],
        [152, 138, 160, 132, 156, 144],
        [114, 102, 120, 98, 110, 106],
      ];
      const histologyScore: number[][] = [
        [0.3, 0.5, 0.2, 0.4, 0.2, 0.3],
        [9.6, 8.9, 10.2, 9.2, 10.5, 8.6],
        [4.8, 4.1, 5.3, 3.8, 5.0, 4.4],
        [1.9, 1.4, 2.3, 1.2, 2.0, 1.6],
      ];

      for (let gi = 0; gi < demoGroups.length; gi++) {
        const g = demoGroups[gi] as (typeof demoGroups)[number];
        const [group] = await db
          .insert(schema.groups)
          .values({
            experimentId: exp.id,
            name: g.name,
            treatment: g.treatment,
            color: g.color,
            blindCode: BLIND_LETTERS[gi] as string,
            sort: gi,
          })
          .returning();
        if (!group) continue;
        for (let mi = 0; mi < 6; mi++) {
          const baseline = (baselines[gi] as number[])[mi] as number;
          const [mouse] = await db
            .insert(schema.mice)
            .values({
              experimentId: exp.id,
              groupId: group.id,
              label: `${g.prefix}-${String(mi + 1).padStart(2, "0")}`,
              cage: `Demo cage ${gi + 1}F.${mi < 3 ? 1 : 2}`,
              sex: "Female",
              baselineWeightG: baseline,
              colonLengthCm: (colonLengthCm[gi] as number[])[mi] as number,
              colonWeightG: (colonWeightG[gi] as number[])[mi] as number,
              spleenWeightMg: (spleenWeightMg[gi] as number[])[mi] as number,
              tumorCount: 0,
              largestTumorMm: 0,
              histologyScore: (histologyScore[gi] as number[])[mi] as number,
              status: "endpoint",
            })
            .returning();
          if (!mouse) continue;
          for (let day = 0; day <= 7; day++) {
            const lossPct =
              ((endpointLossPct[gi] as number[])[mi] as number) *
                ((lossFractions[gi] as number[])[day] as number) +
              ((wobble[mi] as number[])[day] as number);
            await db.insert(schema.dailyScores).values({
              mouseId: mouse.id,
              day,
              weightG: round1(baseline * (1 - lossPct / 100)),
              stoolScore: Math.round(
                ((endpointStool[gi] as number[])[mi] as number) *
                  (scoreFractions[day] as number),
              ),
              bleedingScore: Math.round(
                ((endpointBlood[gi] as number[])[mi] as number) *
                  (scoreFractions[day] as number),
              ),
              notes: day === 0 ? "Demo check 2 reshuffled sample data (designed, not real)" : "",
            });
          }
        }
      }
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  createHarvestDemo: defineAction({
    description:
      "Creates a clearly labelled HARVEST DEMO sample AOM-DSS experiment (seeded, reproducible: Control, AOM-DSS and AOM-DSS + Treatment, n=6 per group, complete harvest details per mouse) so harvest graphs and significance can be checked; it is not real experimental data.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      let seed = 20261223;
      const rand = () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const jitter = (spread: number) => (rand() * 2 - 1) * spread;
      const clampScore = (v: number) => Math.max(0, Math.min(5, Math.round(v)));
      const round1 = (v: number) => Math.round(v * 10) / 10;
      const round2 = (v: number) => Math.round(v * 100) / 100;

      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: "HARVEST DEMO — sample AOM-DSS, not real",
          model: "AOM-DSS",
          status: "active",
          strain: "C57BL/6J",
          sex: "Female",
          ageWeeks: 8,
          dssPercent: 2,
          dssGrade: "36–50 kDa",
          durationDays: 7,
          cycles: 2,
          recoveryDays: 7,
          freshEveryDays: 2,
          humaneThreshold: 20,
          daiMode: "mean",
          daiScale: 5,
          aomDoseMgKg: 10,
          aomConcMgMl: 2,
          blinded: 0,
          isDemo: 1,
          notes:
            "HARVEST DEMO sample data (seed 20261223, reproducible): Control / AOM-DSS / AOM-DSS + Treatment, n=6 female mice per group. Day 0 AOM, Days 1-7 DSS cycle 1, Days 8-14 water, Days 15-21 DSS cycle 2, Day 22 harvest. Complete harvest per mouse: colon length, colon weight, spleen weight, histology, tumour count, largest tumour, survival, final weight and DAI. Sample mice only — delete when done.",
        })
        .returning();
      if (!exp) throw new Error("Could not create harvest demo.");

      const demoGroups = [
        { name: "Control", treatment: "No AOM, drinking water only (sample)", color: GROUP_COLORS[3] as string },
        { name: "AOM-DSS", treatment: "AOM + 2 DSS cycles (sample)", color: GROUP_COLORS[1] as string },
        { name: "AOM-DSS + Treatment", treatment: "AOM + 2 DSS cycles + test treatment (sample)", color: GROUP_COLORS[0] as string },
      ];
      const harvestMean = {
        colonLength: [8.4, 6.1, 7.2],
        colonWeight: [0.32, 0.58, 0.44],
        spleen: [88, 212, 146],
        histology: [0.3, 9.1, 5.4],
        tumors: [0, 7.2, 3.8],
        largest: [0, 4.8, 3.1],
      };
      const totalDay = 22;
      const phaseFor = (day: number) =>
        day === 0 ? "aom" : day === totalDay ? "harvest" : day <= 7 || day >= 15 ? "dss" : "water";

      let mouseCounter = 0;
      for (let gi = 0; gi < demoGroups.length; gi++) {
        const g = demoGroups[gi] as (typeof demoGroups)[number];
        const [group] = await db
          .insert(schema.groups)
          .values({ experimentId: exp.id, name: g.name, treatment: g.treatment, color: g.color, blindCode: BLIND_LETTERS[gi] as string, sort: gi })
          .returning();
        if (!group) continue;
        for (let mi = 0; mi < 6; mi++) {
          mouseCounter++;
          const aomBaseline = round1(20.4 + jitter(1.0));
          const dssBaseline = round1(aomBaseline + 0.2 + jitter(0.2));
          const severity = 1 + jitter(0.2);
          const isDead = gi === 1 && mi === 5;
          const deathDay = isDead ? 18 : null;
          const [mouse] = await db
            .insert(schema.mice)
            .values({
              experimentId: exp.id,
              groupId: group.id,
              label: `Harvest-${String(mouseCounter).padStart(2, "0")}`,
              cage: `Harvest cage ${gi + 1}F.${mi < 3 ? 1 : 2}`,
              sex: "Female",
              genotype: "WT (sample)",
              baselineWeightG: dssBaseline,
              aomBaselineWeightG: aomBaseline,
              colonLengthCm: isDead ? null : round1((harvestMean.colonLength[gi] as number) + jitter(0.35)),
              colonWeightG: isDead ? null : round2((harvestMean.colonWeight[gi] as number) * (1 + jitter(0.12))),
              spleenWeightMg: isDead ? null : Math.round((harvestMean.spleen[gi] as number) * (1 + jitter(0.16))),
              histologyScore: isDead ? null : round1(Math.max(0, (harvestMean.histology[gi] as number) + jitter(0.9))),
              tumorCount: isDead ? null : Math.max(0, Math.round((harvestMean.tumors[gi] as number) * severity + jitter(1.2))),
              largestTumorMm: isDead ? null : round1(Math.max(0, (harvestMean.largest[gi] as number) * severity + jitter(0.7))),
              deathDay,
              status: isDead ? "found_dead" : "endpoint",
              notes: isDead ? "Found dead Day 18 (sample)" : "Harvest Day 22 (sample)",
            })
            .returning();
          if (!mouse) continue;
          let pct = 100;
          for (let day = 0; day <= totalDay; day++) {
            if (deathDay !== null && day > deathDay) break;
            const phase = phaseFor(day);
            if (day > 0) {
              if (phase === "dss") pct -= (gi === 0 ? -0.18 : gi === 1 ? 1.45 : 0.85) * severity;
              else if (phase === "water") pct += gi === 0 ? 0.18 : 0.75;
              else if (phase === "harvest") pct += gi === 0 ? 0.1 : 0.3;
            }
            const stoolMean = phase === "dss" ? (gi === 0 ? 0 : gi === 1 ? 3.2 : 1.9) : phase === "harvest" ? (gi === 0 ? 0 : gi === 1 ? 2.4 : 1.4) : gi === 0 ? 0 : 0.7;
            const bleedMean = phase === "dss" ? (gi === 0 ? 0 : gi === 1 ? 2.7 : 1.5) : phase === "harvest" ? (gi === 0 ? 0 : gi === 1 ? 1.9 : 1.0) : gi === 0 ? 0 : 0.4;
            await db.insert(schema.dailyScores).values({
              mouseId: mouse.id,
              day,
              weightG: day === 0 ? aomBaseline : round1(dssBaseline * ((pct + jitter(0.4)) / 100)),
              stoolScore: day === 0 ? 0 : clampScore(stoolMean * severity + jitter(0.55)),
              bleedingScore: day === 0 ? 0 : clampScore(bleedMean * severity + jitter(0.55)),
              notes: day === 0 ? "AOM injection (sample)" : day === totalDay ? "Harvest (sample)" : deathDay === day ? "Found dead (sample)" : "",
            });
          }
        }
      }
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  createAomDemo: defineAction({
    description:
      "Creates a clearly labelled AOM-DSS demo experiment with illustrative simulated sample data (multiple DSS/water cycles, genotypes, tumour endpoint); it is not real experimental data.",
    request: z.object({}),
    response: z.object({ id: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [exp] = await db
        .insert(schema.experiments)
        .values({
          name: "DEMO AOM-DSS — illustrative sample data, not a real experiment",
          model: "AOM-DSS",
          status: "active",
          strain: "C57BL/6J",
          sex: "Male",
          ageWeeks: 8,
          dssPercent: 2,
          dssGrade: "36–50 kDa",
          dssSupplier: "",
          startDate: "",
          durationDays: 5,
          cycles: 3,
          recoveryDays: 14,
          aomDoseMgKg: 10,
          aomConcMgMl: 2,
          aomExtraUl: 10,
          freshEveryDays: 2,
          humaneThreshold: 20,
          daiMode: "mean",
          daiScale: 5,
          blinded: 0,
          isDemo: 1,
          notes:
            "Sample demo only: Day 0 = AOM injection, then 3 cycles of 5 days DSS + 14 days water recovery, harvest on the last day. Genotypes are mixed within cages in this sample. Delete it and create your own experiment for real work.",
        })
        .returning();
      if (!exp) throw new Error("Could not create AOM-DSS demo.");

      const demoGroups = [
        { name: "WT sample", treatment: "AOM + DSS cycles (sample)", color: GROUP_COLORS[0] as string },
        { name: "KO sample", treatment: "AOM + DSS cycles (sample)", color: GROUP_COLORS[1] as string },
      ];
      const genotypes = ["WT", "HET", "WT", "KO", "HET", "KO"];
      const tumorCounts: Record<number, number[]> = { 0: [2, 3, 1, 4, 2, 3], 1: [6, 8, 5, 9, 7, 0] };
      const largestTumor: Record<number, number[]> = { 0: [2.1, 2.8, 1.6, 3.2, 2.4, 2.9], 1: [4.2, 5.1, 3.8, 5.6, 4.7, 0] };
      const colonByGroup: Record<number, number[]> = { 0: [7.6, 7.3, 7.8, 7.1, 7.5, 7.4], 1: [6.4, 6.1, 6.6, 5.9, 6.3, null as unknown as number] };
      // Timeline: Day 0 AOM, Days 1-5 DSS, 6-19 water, 20-24 DSS, 25-38 water,
      // 39-43 DSS, Day 44 harvest.
      const totalDay = 44;
      const phaseFor = (day: number) => {
        if (day === 0) return "aom";
        if (day === totalDay) return "harvest";
        const d = day - 1;
        const inCycle = d % 19;
        return inCycle < 5 ? "dss" : "water";
      };

      let mouseCounter = 0;
      for (let gi = 0; gi < demoGroups.length; gi++) {
        const g = demoGroups[gi] as (typeof demoGroups)[number];
        const [group] = await db
          .insert(schema.groups)
          .values({
            experimentId: exp.id,
            name: g.name,
            treatment: g.treatment,
            color: g.color,
            blindCode: BLIND_LETTERS[gi] as string,
            sort: gi,
          })
          .returning();
        if (!group) continue;
        for (let mi = 0; mi < 6; mi++) {
          mouseCounter++;
          const aomBaseline = Math.round((23.5 + mi * 0.6 + gi * 0.4) * 10) / 10;
          const dssBaseline = Math.round((aomBaseline + 0.3) * 10) / 10;
          const isDeadSample = gi === 1 && mi === 5;
          const deathDay = isDeadSample ? 31 : null;
          const [mouse] = await db
            .insert(schema.mice)
            .values({
              experimentId: exp.id,
              groupId: group.id,
              label: `S${String(mouseCounter).padStart(2, "0")}`,
              cage: `Cage ${Math.floor(mi / 3) + 1}M.1`,
              sex: "Male",
              genotype: genotypes[mi] as string,
              baselineWeightG: dssBaseline,
              aomBaselineWeightG: aomBaseline,
              colonLengthCm: isDeadSample ? null : ((colonByGroup[gi] as number[])[mi] ?? null),
              histologyScore: isDeadSample ? null : gi === 0 ? 4 + (mi % 3) : 7 + (mi % 3),
              tumorCount: isDeadSample ? null : ((tumorCounts[gi] as number[])[mi] ?? null),
              largestTumorMm: isDeadSample ? null : ((largestTumor[gi] as number[])[mi] ?? null),
              deathDay,
              status: isDeadSample ? "found_dead" : "endpoint",
            })
            .returning();
          if (!mouse) continue;
          // Sample weight trajectory: dip during each DSS cycle, recover on water,
          // gradual gain overall; KO sample dips deeper.
          let pct = 100;
          for (let day = 0; day <= totalDay; day++) {
            if (deathDay !== null && day > deathDay) break;
            const phase = phaseFor(day);
            if (day > 0) {
              if (phase === "dss") pct -= gi === 0 ? 1.1 : 1.7;
              else if (phase === "water") pct += 0.55;
              else if (phase === "harvest") pct += 0.2;
            }
            const jitter = (mi - 2.5) * 0.35;
            const weight = Math.round(dssBaseline * ((pct + jitter * Math.min(1, day / 20)) / 100) * 10) / 10;
            await db.insert(schema.dailyScores).values({
              mouseId: mouse.id,
              day,
              weightG: weight,
              stoolScore: phase === "dss" ? (gi === 0 ? 2 : 3) : 0,
              bleedingScore: phase === "dss" ? (gi === 0 ? 1 : 2) : 0,
              notes: day === 0 ? "AOM injection (sample)" : deathDay === day ? "Found dead (sample)" : "",
            });
          }
        }
      }
      await db.insert(schema.cageNotes).values({
        experimentId: exp.id,
        cage: "Cage 1M.1",
        note: "Sample cage note: loose stool seen in this cage during cycle 1 — check which mouse.",
      });
      ctx.invalidateQueries();
      return { id: exp.id };
    },
  }),

  exportCsv: defineAction({
    description:
      "Returns the full experiment dataset as CSV text: one row per mouse per day with weights, component scores, DAI, colon length and histology.",
    request: z.object({ experimentId: z.number().int().positive() }),
    response: z.object({ filename: z.string(), csv: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [exp] = await db.select().from(schema.experiments).where(eq(schema.experiments.id, args.experimentId));
      if (!exp) throw new Error("Experiment not found.");
      const gs = await db.select().from(schema.groups).where(eq(schema.groups.experimentId, args.experimentId));
      const ms = await db.select().from(schema.mice).where(eq(schema.mice.experimentId, args.experimentId));
      const mouseIds = ms.map((m) => m.id);
      const scores = mouseIds.length
        ? await db.select().from(schema.dailyScores).where(inArray(schema.dailyScores.mouseId, mouseIds))
        : [];
      const groupById = new Map(gs.map((g) => [g.id, g]));
      const cageNoteRows = await db
        .select()
        .from(schema.cageNotes)
        .where(eq(schema.cageNotes.experimentId, args.experimentId));
      const cageNoteByCage = new Map(cageNoteRows.map((n) => [n.cage, n.note]));
      const esc = (v: string | number | null | undefined) => {
        const s = v === null || v === undefined ? "" : String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const header = [
        "experiment", "is_demo", "model", "mouse", "cage", "cage_note", "sex", "genotype", "date_of_birth", "age_at_start_weeks", "current_age_weeks", "group", "treatment", "blind_code", "day", "date",
        "weight_g", "baseline_weight_g", "weight_pct_of_baseline", "weight_loss_pct", "weight_score",
        "aom_baseline_weight_g", "pct_change_from_aom_baseline",
        "stool_score", "bleeding_score", "dai_sum", "dai_mean", "dai_scale",
        "colon_length_cm", "histology_score", "tumor_count", "largest_tumor_mm", "status", "death_day", "notes",
      ];
      const lines = [header.join(",")];
      const sortedMice = [...ms].sort((a, b) => a.label.localeCompare(b.label));
      for (const mouse of sortedMice) {
        const group = groupById.get(mouse.groupId);
        const mouseScores = scores.filter((s) => s.mouseId === mouse.id).sort((a, b) => a.day - b.day);
        const rows = mouseScores.length ? mouseScores : [null];
        for (const s of rows) {
          let weightPct: number | "" = "";
          let lossPct: number | "" = "";
          let wScore: number | "" = "";
          let daiSum: number | "" = "";
          let daiMean: number | "" = "";
          let pctFromAom: number | "" = "";
          let date = "";
          if (s) {
            if (exp.startDate) {
              const d = new Date(`${exp.startDate}T00:00:00`);
              if (!Number.isNaN(d.getTime())) {
                d.setDate(d.getDate() + s.day);
                date = d.toISOString().slice(0, 10);
              }
            }
            if (s.weightG !== null && mouse.baselineWeightG) {
              weightPct = Math.round((s.weightG / mouse.baselineWeightG) * 1000) / 10;
              lossPct = Math.round((100 - (s.weightG / mouse.baselineWeightG) * 100) * 10) / 10;
              wScore = weightLossScore(lossPct, exp.daiScale, exp.weightBands);
            }
            if (s.weightG !== null && mouse.aomBaselineWeightG) {
              pctFromAom =
                Math.round(((s.weightG - mouse.aomBaselineWeightG) / mouse.aomBaselineWeightG) * 1000) / 10;
            }
            if (wScore !== "" && s.stoolScore !== null && s.bleedingScore !== null) {
              daiSum = wScore + s.stoolScore + s.bleedingScore;
              daiMean = Math.round((daiSum / 3) * 100) / 100;
            }
          }
          lines.push(
            [
              esc(exp.name), exp.isDemo === 1 ? "demo" : "", esc(exp.model), esc(mouse.label), esc(mouse.cage),
              esc(cageNoteByCage.get(mouse.cage) ?? ""), esc(mouse.sex), esc(mouse.genotype),
              esc(mouse.dob), ageWeeksAt(mouse.dob, exp.startDate), ageWeeksAt(mouse.dob, ""),
              esc(group?.name ?? ""), esc(group?.treatment ?? ""), esc(group?.blindCode ?? ""),
              s ? s.day : "", date,
              s?.weightG ?? "", mouse.baselineWeightG ?? "", weightPct, lossPct, wScore,
              mouse.aomBaselineWeightG ?? "", pctFromAom,
              s?.stoolScore ?? "", s?.bleedingScore ?? "", daiSum, daiMean, exp.daiScale,
              mouse.colonLengthCm ?? "", mouse.histologyScore ?? "",
              mouse.tumorCount ?? "", mouse.largestTumorMm ?? "",
              mouse.status, mouse.deathDay ?? "", esc(s?.notes ?? mouse.notes),
            ].join(","),
          );
        }
      }
      const safeName = exp.name.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "experiment";
      return { filename: `ColitisLab_${safeName}.csv`, csv: lines.join("\n") };
    },
  }),
} satisfies ActionsModule;
