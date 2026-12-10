ALTER TABLE push_subscriptions ADD COLUMN account_id TEXT;
--> statement-breakpoint
CREATE INDEX push_subscriptions_account ON push_subscriptions(account_id);
--> statement-breakpoint
CREATE TABLE push_test_dispatch (account_id TEXT PRIMARY KEY, last_sent_at INTEGER NOT NULL);
