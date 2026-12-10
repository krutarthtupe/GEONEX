// ESP32 + ArduinoJson 7. Starter transport sketch. Replace nulls only after sensor calibration.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "config.h"

void setup() {
  Serial.begin(115200); WiFi.begin(WIFI_SSID,WIFI_PASSWORD);
}
void loop() {
  if(WiFi.status()!=WL_CONNECTED){delay(5000);return;}
  WiFiClientSecure client; client.setCACert(TLS_ROOT_CA);
  HTTPClient http;
  if(http.begin(client,SITE_URL)){
    http.addHeader("Content-Type","application/json");
    http.addHeader("X-Device-Key",DEVICE_KEY);
    if(String(SERVICE_AUTH).length()>0) http.addHeader("OAI-Sites-Authorization",String("Bearer ")+SERVICE_AUTH);
    JsonDocument doc;
    doc["station"]="GN-01";
    // Calibration and wiring are sensor-specific. Never submit mock values as live readings.
    // Water Level Sensor: calibrated depth in cm.
    doc["water_level_cm"]=nullptr;
    // Water Flow Sensor: calibrated, nonnegative rate in L/min.
    doc["flow_lpm"]=nullptr;
    // Rain Sensor: 0 = dry, 1 = wet. Not rainfall intensity.
    doc["rain_detected"]=nullptr;
    String body;serializeJson(doc,body);
    Serial.printf("Telemetry HTTP %d\n",http.POST(body));http.end();
  }
  delay(5000);
}
