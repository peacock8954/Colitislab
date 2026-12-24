import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const experiments = sqliteTable("experiments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  model: text("model", { enum: ["DSS", "AOM-DSS", "TNBS", "Adoptive transfer", "Other"] }).notNull().default("DSS"),
  status: text("status", { enum: ["active", "completed", "archived"] }).notNull().default("active"),
  strain: text("strain").notNull().default(""),
  sex: text("sex").notNull().default(""),
  ageWeeks: real("age_weeks"),
  dssPercent: real("dss_percent").notNull().default(2.5),
  dssGrade: text("dss_grade").notNull().default("36–50 kDa"),
  dssSupplier: text("dss_supplier").notNull().default(""),
  startDate: text("start_date").notNull().default(""),
  durationDays: integer("duration_days").notNull().default(7),
  freshEveryDays: integer("fresh_every_days").notNull().default(2),
  humaneThreshold: real("humane_threshold").notNull().default(20),
  daiMode: text("dai_mode", { enum: ["sum", "mean"] }).notNull().default("mean"),
  daiScale: integer("dai_scale").notNull().default(5),
  weightBands: text("weight_bands").notNull().default("1,5,10,15,20"),
  cycles: integer("cycles").notNull().default(1),
  recoveryDays: integer("recovery_days").notNull().default(14),
  postRecoveryDays: integer("post_recovery_days").notNull().default(0),
  aomDate: text("aom_date").notNull().default(""),
  aomDoseMgKg: real("aom_dose_mg_kg").notNull().default(10),
  aomConcMgMl: real("aom_conc_mg_ml").notNull().default(2),
  aomExtraUl: real("aom_extra_ul").notNull().default(0),
  blinded: integer("blinded").notNull().default(1),
  isDemo: integer("is_demo").notNull().default(0),
  notes: text("notes").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const groups = sqliteTable("groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  experimentId: integer("experiment_id").notNull(),
  name: text("name").notNull(),
  treatment: text("treatment").notNull().default(""),
  color: text("color").notNull().default("#0B5563"),
  blindCode: text("blind_code").notNull().default(""),
  sort: integer("sort").notNull().default(0),
});

export const mice = sqliteTable("mice", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  experimentId: integer("experiment_id").notNull(),
  groupId: integer("group_id").notNull(),
  label: text("label").notNull(),
  cage: text("cage").notNull().default(""),
  sex: text("sex", { enum: ["", "Female", "Male"] }).notNull().default(""),
  dob: text("dob").notNull().default(""),
  genotype: text("genotype").notNull().default(""),
  baselineWeightG: real("baseline_weight_g"),
  aomBaselineWeightG: real("aom_baseline_weight_g"),
  tumorCount: integer("tumor_count"),
  largestTumorMm: real("largest_tumor_mm"),
  deathDay: integer("death_day"),
  colonLengthCm: real("colon_length_cm"),
  colonWeightG: real("colon_weight_g"),
  spleenWeightMg: real("spleen_weight_mg"),
  histologyScore: real("histology_score"),
  status: text("status", { enum: ["alive", "endpoint", "found_dead", "excluded"] })
    .notNull()
    .default("alive"),
  notes: text("notes").notNull().default(""),
});

export const dailyScores = sqliteTable("daily_scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mouseId: integer("mouse_id").notNull(),
  day: integer("day").notNull(),
  weightG: real("weight_g"),
  stoolScore: integer("stool_score"),
  bleedingScore: integer("bleeding_score"),
  notes: text("notes").notNull().default(""),
});

export const cageNotes = sqliteTable("cage_notes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  experimentId: integer("experiment_id").notNull(),
  cage: text("cage").notNull(),
  note: text("note").notNull().default(""),
});
