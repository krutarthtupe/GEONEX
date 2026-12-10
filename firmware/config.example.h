#pragma once
// Copy to config.h locally. Fill in your actual credentials; never commit this file.
#define WIFI_SSID "YOUR_WIFI"
#define WIFI_PASSWORD "YOUR_PASSWORD"
#define SITE_URL "https://geonex-panvel.splendidsunflower16.chatgpt.site/api/ingest"
#define DEVICE_KEY "YOUR_DEVICE_KEY"
#define SERVICE_AUTH "" // Only for a private deployment; public site needs DEVICE_KEY.
#define TLS_ROOT_CA R"PEM(-----BEGIN CERTIFICATE-----
REPLACE_WITH_TRUSTED_ROOT_CA
-----END CERTIFICATE-----
)PEM"
