CREATE TABLE sensor_readings (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 ts INTEGER NOT NULL,
 station TEXT NOT NULL,
 water_level_cm REAL CHECK (water_level_cm >= 0),
 flow_lpm REAL CHECK (flow_lpm >= 0),
 rain_detected INTEGER CHECK (rain_detected IN (0,1)),
 status INTEGER NOT NULL CHECK (status IN (-1,0,1,2))
);
--> statement-breakpoint
CREATE INDEX sensor_readings_time ON sensor_readings(ts DESC);
--> statement-breakpoint
CREATE INDEX sensor_readings_station_time ON sensor_readings(station,ts DESC);
