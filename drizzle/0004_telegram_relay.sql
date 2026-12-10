CREATE TABLE relay_config (
 id TEXT PRIMARY KEY,
 key_digest TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 last_seen_at INTEGER,
 bot_username TEXT,
 paired INTEGER NOT NULL DEFAULT 0,
 last_test_at INTEGER
);
--> statement-breakpoint
CREATE TABLE relay_jobs (
 id TEXT PRIMARY KEY,
 kind TEXT NOT NULL,
 body TEXT NOT NULL,
 status TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 lease TEXT,
 lease_expires INTEGER,
 finished_at INTEGER,
 result TEXT
);
--> statement-breakpoint
CREATE INDEX relay_jobs_queue ON relay_jobs(status, created_at);
