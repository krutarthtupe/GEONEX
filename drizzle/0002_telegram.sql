CREATE TABLE telegram_config (
 id TEXT PRIMARY KEY,
 token_cipher TEXT NOT NULL,
 bot_username TEXT NOT NULL,
 pair_hash TEXT,
 pair_expires INTEGER,
 chat_id TEXT,
 last_test_at INTEGER,
 last_sent_at INTEGER,
 last_status TEXT
);
