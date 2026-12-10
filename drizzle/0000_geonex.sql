CREATE TABLE device_keys (id TEXT PRIMARY KEY, digest TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE readings (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, station TEXT NOT NULL, rainfall REAL, upstream REAL, downstream REAL, road REAL, outfall REAL, discharge REAL, status INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX readings_time ON readings(ts DESC);
--> statement-breakpoint
CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL);
