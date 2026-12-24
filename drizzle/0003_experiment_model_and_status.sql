ALTER TABLE experiments ADD COLUMN model TEXT NOT NULL DEFAULT 'DSS';
--> statement-breakpoint
ALTER TABLE experiments ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
