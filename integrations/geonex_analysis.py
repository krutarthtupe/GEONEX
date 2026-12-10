"""Import the three-sensor GeoNex CSV into local SQLite, summarizing each data source separately."""
import csv
import math
import sqlite3
import statistics
import sys

if len(sys.argv) != 2:
    raise SystemExit("Usage: python geonex_analysis.py readings.csv")

FIELDS = ("water_level_cm", "flow_lpm", "rain_detected")
def number(value, binary=False):
    if value in ("", None):
        return None
    v = float(value)
    if not math.isfinite(v) or v < 0 or (binary and v not in (0, 1)):
        raise ValueError("Invalid calibrated sensor measurement")
    return int(v) if binary else v

with open(sys.argv[1], newline="", encoding="utf-8-sig") as f:
    reader = csv.DictReader(f)
    if not {"source", "time", "station", *FIELDS}.issubset(reader.fieldnames or []):
        raise SystemExit("Export the updated three-sensor CSV from GeoNex. Legacy CSV format is not supported.")
    rows = []
    try:
        for row in reader:
            if row["source"] not in ("live", "demo"):
                raise ValueError("Unknown data source")
            rows.append((row["source"], row["time"], row["station"],
                         number(row["water_level_cm"]), number(row["flow_lpm"]),
                         number(row["rain_detected"], binary=True)))
    except (ValueError, TypeError) as exc:
        raise SystemExit(f"Invalid CSV near line {reader.line_num}: {exc}") from exc

with sqlite3.connect("geonex_history.sqlite") as db:
    db.execute("""CREATE TABLE IF NOT EXISTS sensor_telemetry(
        source TEXT, time TEXT, station TEXT, water_level_cm REAL, flow_lpm REAL,
        rain_detected INTEGER CHECK(rain_detected IN (0,1)), UNIQUE(source,time,station))""")
    db.executemany("INSERT OR REPLACE INTO sensor_telemetry VALUES(?,?,?,?,?,?)", rows)

print(f"Imported {len(rows)} observations into geonex_history.sqlite")
for source in ("live", "demo"):
    group = [r for r in rows if r[0] == source]
    if not group:
        continue
    print(f"\n{source.upper()} ({len(group)} observations):")
    for i, name in enumerate(FIELDS[:2], 3):
        values = [r[i] for r in group if r[i] is not None]
        print(f"{name}: mean {statistics.fmean(values):.2f}, max {max(values):.2f}" if values else f"{name}: no measurements")
    rain = [r[5] for r in group if r[5] is not None]
    print(f"Rain plate: {sum(rain)} wet readings out of {len(rain)} valid readings" if rain else "Rain plate: no measurements")
