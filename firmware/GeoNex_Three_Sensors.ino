/*
  GEONEX | Final ESP32 prototype firmware — THREE SENSORS ONLY
  Arduino IDE board: ESP32 Dev Module; USB Serial: 115200 baud.
  JSON lines for local USB dashboard; no external Arduino libraries.

  Rain AO=34, DO=32, water-level S=35, flow pulse=27.
  Rain and water-level modules must be 3.3V compatible.
  Flow signal must be conditioned to 3.3V. Verify supply and pinout.

  Serial commands:
    d : capture dry water-level calibration
    f : capture maximum safe wet sensing area
  Calibration is saved after both points are valid.
*/

#include <Arduino.h>
#include <Preferences.h>

constexpr uint8_t RAIN_AO = 34;
constexpr uint8_t RAIN_DO = 32;
constexpr uint8_t WATER_LEVEL = 35;
constexpr uint8_t FLOW_PIN = 27;

constexpr bool ENABLE_FLOW = true;    // false if flow sensor is not connected
constexpr bool RAIN_ACTIVE_LOW = true;

// Example for some half-inch Hall flow sensors; verify and calibrate yours.
constexpr float PULSES_PER_LITER = 450.0f;
constexpr uint32_t SAMPLE_MS = 1000;
constexpr float HIGH_THRESHOLD = 75.0f;
constexpr float HIGH_CLEAR_THRESHOLD = 65.0f;

Preferences prefs;
bool storageReady = false;
int dryADC = -1, fullADC = -1;
bool capturedDry = false, capturedFull = false;
bool highWater = false;
uint32_t lastSample = 0;
uint64_t totalPulses = 0;

volatile uint32_t windowPulses = 0;
portMUX_TYPE pulseMux = portMUX_INITIALIZER_UNLOCKED;

void IRAM_ATTR flowPulse() {
  portENTER_CRITICAL_ISR(&pulseMux);
  ++windowPulses;
  portEXIT_CRITICAL_ISR(&pulseMux);
}

int readAverage(uint8_t pin) {
  uint32_t sum = 0;
  for (int i=0; i<16; ++i) {
    sum += analogRead(pin);
    delay(2);
  }
  return static_cast<int>(sum / 16);
}

bool calibrated() {
  return dryADC >= 0 && dryADC <= 4095 &&
         fullADC >= 0 && fullADC <= 4095 &&
         abs(fullADC - dryADC) >= 50;
}

float relativeLevel(int raw) {
  float percent = 100.0f * (raw - dryADC) / (fullADC - dryADC);
  return constrain(percent, 0.0f, 100.0f);
}

void info(const char* msg) {
  Serial.printf("{\"type\":\"info\",\"message\":\"%s\"}\n", msg);
}

void processCommand(char command) {
  if (command == 'd' || command == 'D') {
    dryADC = readAverage(WATER_LEVEL);
    capturedDry = true;
    info("Dry calibration captured");
  } else if (command == 'f' || command == 'F') {
    fullADC = readAverage(WATER_LEVEL);
    capturedFull = true;
    info("Full calibration captured");
  } else {
    return;
  }

  Serial.printf("{\"type\":\"calibration\",\"dryADC\":%d,\"fullADC\":%d,\"valid\":%s}\n",
                dryADC, fullADC, calibrated() ? "true" : "false");
  if (capturedDry && capturedFull && calibrated() && storageReady) {
    // Store both values together so that a restart cannot mix two calibrations.
    int points[2] = {dryADC, fullADC};
    if (prefs.putBytes("level", points, sizeof(points)) == sizeof(points)) {
      capturedDry = false;
      capturedFull = false;
      info("Water calibration saved");
    } else {
      info("Calibration active but flash save failed");
    }
  }
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  pinMode(RAIN_AO, INPUT);
  pinMode(RAIN_DO, INPUT);
  pinMode(WATER_LEVEL, INPUT);

  storageReady = prefs.begin("geonex", false);
  if (storageReady && prefs.getBytesLength("level") == sizeof(int)*2) {
    int points[2];
    if (prefs.getBytes("level", points, sizeof(points)) == sizeof(points)) {
      dryADC = points[0];
      fullADC = points[1];
    }
  }
  if (!storageReady) info("Flash storage unavailable; calibrate each session");

  if (ENABLE_FLOW) {
    pinMode(FLOW_PIN, INPUT_PULLDOWN);
    attachInterrupt(digitalPinToInterrupt(FLOW_PIN), flowPulse, RISING);
  }
  lastSample = millis();
  info("GEONEX ready; d=dry f=full");
}

void loop() {
  while (Serial.available() > 0) processCommand(static_cast<char>(Serial.read()));

  uint32_t now = millis();
  const uint32_t elapsed = now - lastSample;
  if (elapsed >= SAMPLE_MS) {
    uint32_t pulses = 0;
    if (ENABLE_FLOW) {
      portENTER_CRITICAL(&pulseMux);
      pulses = windowPulses;
      windowPulses = 0;
      portEXIT_CRITICAL(&pulseMux);
      totalPulses += pulses;
    }
    lastSample = now;

    const int rainRaw = readAverage(RAIN_AO);
    const bool rain = digitalRead(RAIN_DO) == (RAIN_ACTIVE_LOW ? LOW : HIGH);
    const int waterRaw = readAverage(WATER_LEVEL);
    const bool valid = calibrated();
    const float waterPct = valid ? relativeLevel(waterRaw) : 0.0f;
    const char* status = "UNCALIBRATED";
    if (valid) {
      if (waterPct >= HIGH_THRESHOLD) highWater = true;
      else if (waterPct <= HIGH_CLEAR_THRESHOLD) highWater = false;
      status = highWater ? "HIGH" : waterPct >= 30.0f ? "MEDIUM" : "LOW";
    } else {
      highWater = false;
    }

    Serial.printf("{\"type\":\"telemetry\",\"rainDetected\":%s,\"rainRaw\":%d,\"waterLevelRaw\":%d,\"waterLevel\":",
                  rain ? "true" : "false", rainRaw, waterRaw);
    if (valid) Serial.printf("%.1f", waterPct);
    else Serial.print("null");

    Serial.print(",\"flowRate\":");
    if (ENABLE_FLOW) {
      float lpm = (pulses * 60000.0f) / (PULSES_PER_LITER * elapsed);
      Serial.printf("%.3f", lpm);
    } else Serial.print("null");

    Serial.print(",\"totalLiters\":");
    if (ENABLE_FLOW) Serial.printf("%.3f", static_cast<double>(totalPulses) / PULSES_PER_LITER);
    else Serial.print("null");

    Serial.printf(",\"flowPulses\":%lu,\"calibrated\":%s,\"status\":\"%s\",\"uptimeMs\":%lu}\n",
                  static_cast<unsigned long>(pulses), valid ? "true" : "false", status,
                  static_cast<unsigned long>(now));
  }

}
