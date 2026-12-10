CREATE TABLE adc_alert_state (
 station TEXT PRIMARY KEY,
 active INTEGER NOT NULL CHECK (active IN (0,1)),
 delivery TEXT NOT NULL,
 changed_at INTEGER NOT NULL
);
