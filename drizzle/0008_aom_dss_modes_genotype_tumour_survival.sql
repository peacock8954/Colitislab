ALTER TABLE experiments ADD COLUMN post_recovery_days INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN aom_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN aom_dose_mg_kg REAL NOT NULL DEFAULT 10;
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN aom_conc_mg_ml REAL NOT NULL DEFAULT 2;
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN aom_extra_ul REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN genotype TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN aom_baseline_weight_g REAL;
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN tumor_count INTEGER;
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN largest_tumor_mm REAL;
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN death_day INTEGER;
--> statement-breakpoint
CREATE TABLE cage_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id INTEGER NOT NULL,
  cage TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
