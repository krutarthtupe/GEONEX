CREATE TABLE telegram_bootstrap (
 id TEXT PRIMARY KEY,
 fingerprint TEXT NOT NULL,
 state TEXT NOT NULL,
 attempted_at INTEGER NOT NULL
);
