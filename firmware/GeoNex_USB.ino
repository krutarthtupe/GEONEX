// GeoNex USB serial firmware: ESP32 Dev Module, 115200 baud.
 // No ESP32 Wi-Fi, credentials, or external Arduino libraries.
#include <Arduino.h>
#include <Preferences.h>
#include <math.h>

constexpr int LEVEL_PIN = 35;
constexpr int RAIN_AO = 34;
constexpr int RAIN_DO = 32;
constexpr int FLOW_PIN = 27;
constexpr bool RAIN_WIRED = true;
constexpr bool LEVEL_WIRED = true;
constexpr bool RAIN_ACTIVE_LOW = true;

// Enable ONLY after confirming sensor model, rated supply, signal level
// (maximum 3.3 V at GPIO27), common GND, and connecting safely.
// Measure pulses per litre with a measuring container; never guess.
constexpr bool FLOW_WIRED_SAFELY = false;
constexpr float PULSES_PER_LITRE = 0.0f; // Set measured value when available.

constexpr unsigned long SAMPLE_MS = 5000;
Preferences pref;
bool preferencesOK = false;
int dryADC = -1, wetADC = -1;
float referenceCm = 0.0f;
volatile uint32_t flowPulses = 0;
portMUX_TYPE pulseMux = portMUX_INITIALIZER_UNLOCKED;
unsigned long lastSample = 0;
String commandLine;

void IRAM_ATTR flowPulseISR() {
  portENTER_CRITICAL_ISR(&pulseMux);
  flowPulses++;
  portEXIT_CRITICAL_ISR(&pulseMux);
}

int averageADC(int pin) {
  uint32_t sum = 0;
  for (int i = 0; i < 24; ++i) {
    sum += analogRead(pin);
    delay(3);
  }
  return (int)(sum / 24);
}

bool levelCalibrated() {
  return dryADC >= 0 && wetADC >= 0 && dryADC <= 4095 &&
         wetADC <= 4095 && abs(wetADC - dryADC) >= 50 &&
         isfinite(referenceCm) && referenceCm > 0;
}

void saveCalibration() {
  if (!preferencesOK) return;
  pref.putInt("dry", dryADC);
  pref.putInt("wet", wetADC);
  pref.putFloat("cm", referenceCm);
}

// Calibrate while the sensor is held vertically at the measured marked depth.
// d       = completely dry, record baseline (invalidates previous wet calibration)
// f 3.0   = wet to exactly 3.0 cm; use YOUR measured safe sensing length
// reset   = delete stored depth calibration
// Two-point estimate, valid within the calibrated interval. Above it = null,
// never extrapolate beyond the sensing strip's calibrated range.
void handleCommand(String s) {
  s.trim();
  if (s == "d" && LEVEL_WIRED) {
    dryADC = averageADC(LEVEL_PIN);
    wetADC = -1;
    referenceCm = 0;
    saveCalibration();
    Serial.printf("Dry ADC saved: %d. Next dip to a measured depth and enter f <cm>.\n", dryADC);
  } else if (s.startsWith("f ") && LEVEL_WIRED) {
    if (dryADC < 0) {
      Serial.println("First remove water and send d.");
      return;
    }
    String depthText = s.substring(2);
    depthText.trim();
    char* end = nullptr;
    float cm = strtof(depthText.c_str(), &end);
    if (!end || *end != '\0' || end == depthText.c_str() ||
        !isfinite(cm) || cm <= 0 || cm > 10000) {
      Serial.println("Use f followed by measured depth in cm, e.g. f 3.0.");
      return;
    }
    int v = averageADC(LEVEL_PIN);
    if (abs(v - dryADC) < 50) {
      Serial.println("Too little ADC change. Check the sensor and repeat.");
      return;
    }
    wetADC = v;
    referenceCm = cm;
    saveCalibration();
    Serial.printf("Calibration saved: %d to %d ADC; 0 to %.2f cm approximately.\n", dryADC, wetADC, referenceCm);
    if (referenceCm < 8)
      Serial.println("NOTE: sensing range is below the dashboard's 8 cm prototype critical threshold.");
  } else if (s == "reset") {
    dryADC = wetADC = -1;
    referenceCm = 0;
    saveCalibration();
    Serial.println("Calibration cleared; water level is unavailable.");
  } else {
    Serial.println("Commands: d | f <actual cm> | reset");
  }
}

void readCommands() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n') {
      if (commandLine.length()) handleCommand(commandLine);
      commandLine = "";
    } else if (c != '\r' && commandLine.length() < 80) {
      commandLine += c;
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(200);
  analogReadResolution(12);
  if (RAIN_WIRED) pinMode(RAIN_DO, INPUT);
  if (FLOW_WIRED_SAFELY) {
    // Use a verified 3.3V-compatible signal/level shifter, external pull-up
    // only if your sensor's output type requires it.
    pinMode(FLOW_PIN, INPUT);
    attachInterrupt(digitalPinToInterrupt(FLOW_PIN), flowPulseISR, RISING);
  }
  preferencesOK = pref.begin("geonex-cal", false);
  if (preferencesOK) {
    dryADC = pref.getInt("dry", -1);
    wetADC = pref.getInt("wet", -1);
    referenceCm = pref.getFloat("cm", 0);
  }
  Serial.println("\nGeoNex ESP32 | 115200 baud / Newline");
  Serial.println("Water level calibration: dry -> d; dip to known depth -> f <cm>.");
  Serial.printf("Saved depth calibration: %s\n", levelCalibrated() ? "present" : "not calibrated");
  if (!FLOW_WIRED_SAFELY) Serial.println("Flow disabled pending safe wiring and calibration.");
  lastSample = millis();
  Serial.println("USB data stream ready.");
}

void loop() {
  readCommands();
  unsigned long now = millis();
  if (now - lastSample < SAMPLE_MS) { delay(10); return; }

  // Count pulses over the actual elapsed interval, including network time.
  unsigned long elapsed = now - lastSample;
  lastSample = now;
  uint32_t pulses = 0;
  if (FLOW_WIRED_SAFELY) {
    portENTER_CRITICAL(&pulseMux);
    pulses = flowPulses;
    flowPulses = 0;
    portEXIT_CRITICAL(&pulseMux);
  }
  int levelRaw = LEVEL_WIRED ? averageADC(LEVEL_PIN) : -1;
  int rainRaw = RAIN_WIRED ? averageADC(RAIN_AO) : -1;
  int wetVotes = 0;
  if (RAIN_WIRED) {
    for (int i = 0; i < 9; ++i) {
      bool high = digitalRead(RAIN_DO) == HIGH;
      if (RAIN_ACTIVE_LOW ? !high : high) wetVotes++;
      delay(10);
    }
  }

  String level = "null", flow = "null", rain = "null";
  if (LEVEL_WIRED && levelCalibrated()) {
    float ratio = (float)(levelRaw - dryADC) / (float)(wetADC - dryADC);
    // Ignore values beyond the validated range (with small ADC tolerance).
    if (ratio >= -0.05f && ratio <= 1.05f) {
      level = String(constrain(ratio, 0.0f, 1.0f) * referenceCm, 2);
    }
  }
  if (FLOW_WIRED_SAFELY && PULSES_PER_LITRE > 0 && elapsed > 0) {
    flow = String((pulses / PULSES_PER_LITRE) * (60000.0f / elapsed), 2);
  }
  if (RAIN_WIRED) rain = (wetVotes >= 5 ? "1" : "0");

  Serial.printf("LEVEL ADC=%d | RAIN ADC=%d | FLOW pulses=%lu (%lu ms)\n",
    levelRaw, rainRaw, (unsigned long)pulses, elapsed);
  String body = "{\"station\":\"GN-01\",\"water_level_cm\":" + level +
    ",\"flow_lpm\":" + flow + ",\"rain_detected\":" + rain + "}";
  Serial.println("GEONEX " + body);

}
