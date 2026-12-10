# GeoNex — Panvel Flood Intelligence (VS Code Local Edition)

Same GeoNex dashboard, with direct local Telegram connectivity. No cloud owner sign-in, relay key, Python relay, npm install, or external database needed.

## Start (Windows)

1. Extract the entire ZIP. Open the extracted GeoNex_VSCode folder in VS Code.
2. Install Node.js 24 LTS if Node is missing (https://nodejs.org/). Node 22.13+ is also supported. Open a new terminal after install.
3. In VS Code Terminal run `npm start`. If PowerShell blocks npm.ps1, use `npm.cmd start` instead or select Command Prompt. Alternatively double-click START_GEONEX.bat.
4. Open http://127.0.0.1:4173 in desktop Chrome or Edge. Do not use Live Server or open index.html from disk. Keep the terminal running.

## Telegram — one-time connection

1. Open Telegram alerts in the dashboard. Stop all old Python relays or other polling consumers for this bot.
2. Paste your existing @BotFather token (not the relay key) and click Connect bot.
3. Click Open Telegram bot & Start. In Telegram press Start (on the linked message). Return to the dashboard and click Verify pairing. If the link expires or the page refreshes, click New pairing link.
4. Once Connected, click Send Telegram test alert, confirm, and verify on the phone. Telegram API acceptance is not proof of notification receipt.

The bot token is encrypted and saved in .geonex-data/geonex.sqlite, with its local encryption key stored separately in .geonex-data/telegram.key. The paired chat persists across restarts. Keep the whole .geonex-data directory private; do not share it or upload it to GitHub. Back up both files together with the server stopped. Do not share bot tokens, including in screenshots. The server only listens at 127.0.0.1; it is intended for a trusted local PC, not public or LAN deployment. Any program with access to the local machine can potentially reach it.

## Live ESP32 + automatic alerts

- The existing current three-sensor sketch is included in firmware/GeoNex_Three_Sensors.ino. If the existing ESP32 already streams valid telemetry, keep it as-is. Otherwise flash this sketch after verifying the pin wiring and signal voltage protection for your actual hardware.
- Connect ESP32 over USB. Close Arduino Serial Monitor/Plotter and other software using the COM port.
- Overview → Live mode → Connect ESP32 → select COM port. Default baud: 115200.
- The browser reads actual raw 12-bit ADC (0–4095), estimated flow, and wet/dry rain state. The raw water sensor triggers a Telegram warning when it rises strictly above 1800 ADC; at 1800 or below it rearms. Remaining above the threshold sends no repeat. Raw ADC warning is independent of calibration. Calibrated-depth readings (legacy sketch) retain original warning and critical rules.
- Keep the server, browser tab in Live mode, ESP32, and internet on. Closing the browser disconnects direct USB monitoring.
- If delivery fails, check Telegram pairing, network and phone. Uncertain sends are not automatically replayed to avoid duplicate warnings; after a reading at or below 1800, the next genuine rise can alert again. Long-running high readings are not a heartbeat or a repeat warning.
- Demo mode is synthetic and never triggers automatic Telegram messages.

## Other dashboard functions

- Overview, Sensor network, History & CSV export, conceptual Panvel study-area layout, hydraulic simulation, GIS / QGIS GeoJSON import and weather map remain included.
- Google satellite 3D terrain requires your own Maps JavaScript API key restricted to http://127.0.0.1:4173/*. Google imagery / building coverage and Windy weather depend on their external services and internet access.
- Calibrated legacy telemetry history uses local SQLite. The three-sensor raw USB measurements are displayed and charted from the browser's live session; raw ADC warning state is saved locally. Do not interpret raw ADC as a measured water depth.
- Stop the server with Ctrl+C. Run `npm start` again to restart. To run automated tests: `npm test`. They use mocked Telegram responses, not your live bot.

Research prototype only. Confirm actual field conditions; follow official flood warnings. This ZIP is local-only and does not update the hosted website.
