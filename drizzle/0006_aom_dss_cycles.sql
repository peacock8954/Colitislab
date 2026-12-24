ALTER TABLE experiments ADD COLUMN cycles INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN recovery_days INTEGER NOT NULL DEFAULT 14;
