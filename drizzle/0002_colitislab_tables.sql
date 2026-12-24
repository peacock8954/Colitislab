DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  strain TEXT NOT NULL DEFAULT '',
  sex TEXT NOT NULL DEFAULT '',
  age_weeks REAL,
  dss_percent REAL NOT NULL DEFAULT 2.5,
  dss_grade TEXT NOT NULL DEFAULT '36–50 kDa',
  dss_supplier TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL DEFAULT '',
  duration_days INTEGER NOT NULL DEFAULT 7,
  fresh_every_days INTEGER NOT NULL DEFAULT 2,
  humane_threshold REAL NOT NULL DEFAULT 20,
  dai_mode TEXT NOT NULL DEFAULT 'sum',
  blinded INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  treatment TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#0B5563',
  blind_code TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE mice (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  label TEXT NOT NULL,
  cage TEXT NOT NULL DEFAULT '',
  baseline_weight_g REAL,
  colon_length_cm REAL,
  histology_score REAL,
  status TEXT NOT NULL DEFAULT 'alive',
  notes TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE daily_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mouse_id INTEGER NOT NULL,
  day INTEGER NOT NULL,
  weight_g REAL,
  stool_score INTEGER,
  bleeding_score INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  UNIQUE(mouse_id, day)
);
