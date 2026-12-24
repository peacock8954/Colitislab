ALTER TABLE experiments ADD COLUMN dai_scale INTEGER NOT NULL DEFAULT 4;
--> statement-breakpoint
ALTER TABLE mice ADD COLUMN sex TEXT NOT NULL DEFAULT '';
