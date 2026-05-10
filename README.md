# 🌴 Palm Guard

**AI-Powered Multi-Sensor Early Warning System for Red Palm Weevil (RPW) Detection**

Real-time IoT system that ingests acoustic, vibration, thermal, and (optional) VOC data from an **ESP32-S3** sensor node, runs a multi-sensor fusion risk-score engine, and pushes everything live to a React dashboard. Runs entirely on `localhost` — no cloud required.

> 🏆 *Submission to the Khalifa International Award for Date Palm and Agricultural Innovation, December 2025*
> Team: VR & CS, University of Petra, Jordan

---

## ✨ What you get

- **4 Hz live update rate** — every 250 ms a new reading streams from ESP32 → backend → dashboard
- **Real-time audio oscilloscope** — 320 amplitude columns/second from the INMP441 mic
- **Risk-score engine** — 4-sensor fusion (`SA + SV + ST + SVOC`) with adaptive weights, 7 alert rule
- **Auto-fallback demo mode** — when no real device is connected, the backend simulates two sensors so the dashboard is never empty
- **AI Assistant** — chat with your farm; backend forwards questions to OpenRouter with live sensor context
- **No WiFi needed** — included Python serial-bridge forwards USB → backend if the ESP32 is plugged in over USB
- **Satellite digital twin** — pan/zoom the actual farm aerial photo, with palms positioned by real lat/lng

---

## 🧭 Table of Contents

1. [Architecture](#-architecture)
2. [Quick start (5 minutes)](#-quick-start-5-minutes)
3. [Hardware bill of materials](#-hardware-bill-of-materials)
4. [Wiring guide](#-wiring-guide-detailed)
   - [BME680 environmental sensor](#bme680-vcc--gnd--sda--scl--sdo--cs)
5. [Software stack](#-software-stack)
6. [Folder layout](#-folder-layout)
7. [How the risk score works](#-how-the-risk-score-works)
8. [Adding the BME680 later](#-adding-the-bme680-later)
9. [Troubleshooting](#-troubleshooting)
10. [Team & License](#-team--license)

---

## 🏗 Architecture

```
                                      ┌────────────────────────────────┐
                                      │  React dashboard (Vite, 5173)  │
                                      │  • Live Analysis · sensor      │
                                      │    stream · alerts · map       │
                                      │  • AI Assistant                │
                                      │  • Live audio oscilloscope     │
                                      └────────────────┬───────────────┘
                                                       │ Socket.IO + REST
                                                       ▼
                                      ┌────────────────────────────────┐
                                      │ Node backend (Express, 4000)   │
                                      │  • POST /api/v1/readings       │
                                      │  • Risk-score + alert engine   │
                                      │  • node:sqlite DB              │
                                      │  • Auto-fallback demo mode     │
                                      └────────────────┬───────────────┘
                                                       │ HTTP POST
            ┌──────────────────────────────────────────┴─────────────┐
            │                                                          │
   ┌────────┴─────────┐                                ┌───────────────┴────────┐
   │ Python serial    │ ◄─ USB ─                       │ Optional: real ESP32   │
   │ bridge (no WiFi) │   Serial                       │ HTTP POST over WiFi    │
   └────────┬─────────┘                                └───────────────┬────────┘
            │                                                          │
   ┌────────┴─────────────────────────────────────────────────────────┴────────┐
   │  ESP32-S3 firmware                                                         │
   │   INMP441 (I2S mic) · LM393 (analog vibration) · DS18B20 (1-Wire temp)    │
   │   BME680 (I2C env+VOC, optional)                                          │
   │   250 ms cycles · time-domain audio features · async DS18B20             │
   └────────────────────────────────────────────────────────────────────────────┘
```

---

## 🚀 Quick start (5 minutes)

### Prerequisites

- **Windows / macOS / Linux** with [Node.js 22+](https://nodejs.org/) and [Python 3.11+](https://www.python.org/)
- An **ESP32-S3-DevKitC-1** dev board (8MB or 16MB Flash variant)
- The 4 sensors (or just the ones you have — code is tolerant of missing ones)

### Step 1 — clone

```bash
git clone https://github.com/aboodhaymouni/palm-guard.git
cd palm-guard
```

### Step 2 — install all JS deps (one command)

```bash
npm run install:all
```

Pulls dependencies for the **root**, **backend**, and **frontend** workspaces.

### Step 3 — start backend + frontend

```bash
npm start
```

Or one-click on Windows:

```powershell
.\start.bat
```

Two console windows open. Browser opens to **<http://localhost:5173>**.

You'll immediately see the dashboard in **DEMO MODE** (orange banner) — two simulated devices stream realistic readings every 2 seconds. **The whole UI works without any hardware.**

### Step 4 — flash the ESP32 (when you have the board)

```bash
pip install -U platformio
cd firmware/palmguard-esp32s3
copy include\secrets.h.example include\secrets.h    # then edit with WiFi creds (optional)
python -m platformio run -e palmguard -t upload
```

### Step 5 — bring real data online

- **Without WiFi** (USB only): `python tools/serial_bridge.py --port COM4`
- **With WiFi**: set `PG_EMIT_HTTP=1` in `firmware/palmguard-esp32s3/include/config.h` and edit `secrets.h` — the firmware POSTs directly.

The dashboard **switches from DEMO to LIVE automatically** within 5 seconds of the first real reading.

---

## 🛠 Hardware bill of materials

| Component | Model | Bus | Purpose |
|---|---|---|---|
| MCU | **ESP32-S3-DevKitC-1** | USB-C | edge processing + WiFi |
| Microphone | **INMP441** I2S MEMS | I2S | acoustic FFT / waveform |
| Vibration | **LM393 / SW-420 / 801S** module | analog (ADC) | vibration intensity |
| Trunk temperature | **DS18B20** waterproof probe | 1-Wire | core temperature |
| Environment + VOC | **BME680** breakout (CJMCU-680) | I2C | temp / hum / pressure / gas |
| Pull-up resistor | **4.7 kΩ** | — | DS18B20 data line |
| Breadboard + jumper wires | — | — | wiring |

> **MPU6050 alternative**: if you have a real I2C 6-axis IMU instead of the LM393 module, you can swap `vibration.cpp` back to the MPU6050 path. The user's prototype used LM393, so that's the default in this build.

---

## 🔌 Wiring guide (detailed)

### Pin map currently programmed in `firmware/palmguard-esp32s3/include/config.h`

| ESP32-S3 GPIO | Connects to | Note |
|---|---|---|
| **3V3** | VDD/VCC of every sensor | 🔴 single power rail |
| **GND** | GND of every sensor + INMP441 L/R + MPU/BME ADO/SDO + CS rails | ⚫ shared ground |
| **GPIO 9** | INMP441 **SCK** (BCLK) | I2S clock |
| **GPIO 10** | INMP441 **WS** (LRCK) | I2S word-select |
| **GPIO 11** | INMP441 **SD** | I2S data in |
| **GPIO 4** | LM393 vibration **A0** (analog out) | ADC input |
| **GPIO 0** | DS18B20 **DATA** + 4.7 kΩ pull-up to 3V3 | 1-Wire (⚠ strapping pin — pull-up keeps it HIGH at boot, OK) |
| **GPIO 8** | BME680 **SDA** | I2C data |
| **GPIO 18** | BME680 **SCL** | I2C clock |
| **GPIO 19, 20** | reserved (native USB) | do not use |
| **GPIO 26-32** | reserved (in-package SPI flash) | do not use |
| **GPIO 33-37** | reserved (PSRAM on R8 modules) | do not use |
| **GPIO 43, 44** | reserved (UART0 — USB-Serial) | do not use |
| **GPIO 45, 46** | reserved (strapping) | do not use |

### BME680 (VCC / GND / SDA / SCL / SDO / CS)

```
ESP32-S3                BME680 (CJMCU-680)
─────────               ──────────────────
3V3      ───────────▶   VCC
GND      ───────────▶   GND
GPIO 8   ────SDA────▶   SDA
GPIO 18  ────SCL────▶   SCL
GND      ───────────▶   SDO   (sets I2C address to 0x77 — what the firmware expects)
3V3      ───────────▶   CS    (forces I2C mode — without this the chip enters SPI and stays silent)
```

✅ **All 6 pins must be wired exactly like this for the existing programmed configuration to work.**

If your breakout doesn't have an exposed `CS` pin, it's already pulled to 3V3 internally and you can ignore it. If you want the alternate I2C address `0x76`, tie `SDO` to **3V3** instead and change `PG_BME680_I2C_ADDR 0x77` → `0x76` in `config.h`.

### INMP441 (acoustic mic)

```
ESP32-S3            INMP441
─────────           ───────
3V3      ───────▶   VDD
GND      ───────▶   GND
GND      ───────▶   L/R   ⚠ MUST be tied to GND (selects left channel — what firmware reads)
GPIO 9   ───────▶   SCK
GPIO 10  ───────▶   WS    (some breakouts label it LRCK)
GPIO 11  ───────▶   SD    (data out → MCU)
```

### LM393 / SW-420 vibration module

```
ESP32-S3            LM393 module
─────────           ────────────
3V3      ───────▶   VCC
GND      ───────▶   GND
GPIO 4   ───────▶   A0    (analog out — read by ADC)
                    DO    (digital threshold out, leave floating, unused)
```

### DS18B20 trunk probe

```
                    ┌── red ──▶ 3V3
                    │
GPIO 0   ────DATA──┤── yellow ──▶ DATA
                    │            │
                    │            4.7 kΩ ── 3V3        ⚠ pull-up REQUIRED
                    │
                    └── black ──▶ GND
```

Without the 4.7 kΩ pull-up the bus floats and reads garbage / 85.0°C constant.

### Visual layout

```
           ┌─────────────────────────────┐
           │  ESP32-S3 DevKitC-1         │
   ┌────3V3┤●                          ●├GND──────┐
   │       │                            │         │
   │  GP 0 ┤●  DS18B20 DATA  + 4.7kΩ↑   │         │
   │  GP 4 ┤●  LM393 A0                 │         │
   │  GP 8 ┤●  I2C SDA  (BME680)        │         │
   │  GP 9 ┤●  INMP441 SCK              │         │
   │  GP10 ┤●  INMP441 WS               │         │
   │  GP11 ┤●  INMP441 SD               │         │
   │  GP18 ┤●  I2C SCL  (BME680)        │         │
   │       │  [USB-C]                   │         │
   │       └─────────────────────────────┘         │
   │                                                │
   ├─── 3V3 power rail (top of breadboard) ────────┤
   │  ───▶ INMP441 VDD                              │
   │  ───▶ LM393 VCC                                │
   │  ───▶ DS18B20 red                              │
   │  ───▶ BME680 VCC + CS                          │
   │  ───▶ 4.7 kΩ to GPIO 0 line                    │
   │                                                │
   └─── GND power rail (bottom of breadboard) ─────┘
      ───▶ INMP441 GND + L/R
      ───▶ LM393 GND
      ───▶ DS18B20 black
      ───▶ BME680 GND + SDO
```

---

## 🧰 Software stack

| Layer | Technology | Why |
|---|---|---|
| Sensor node | ESP32-S3 + Arduino + legacy `driver/i2s.h` | broad framework support, no external FFT libs needed |
| Backend | Node.js 22 + Express + Socket.IO + `node:sqlite` | real-time push, single-file DB, zero native deps |
| Frontend | Vite + React 18 + Tailwind + recharts + Socket.IO client | fast HMR, modern dark UI |
| Mock + bridge | Python 3.11 + `pyserial` + threadpool POSTs | parallel HTTP forwarding at 4 Hz |
| Hardware bring-up | PlatformIO + `OneWire` + `ArduinoJson` | offline-friendly minimal lib set |

---

## 🗂 Folder layout

```
palm-guard/
├── backend/                      # Node.js API + Socket.IO server (port 4000)
│   ├── server.js
│   ├── db.js  •  schema.sql
│   ├── routes/   readings devices palms alerts stats reports chat system
│   ├── services/ riskScore alertEngine baseline retention socket
│   │              demoMode chat ingest
│   └── data/palmguard.db          (auto-created, gitignored)
├── frontend/                     # Vite + React dashboard (port 5173)
│   ├── src/
│   │   ├── App.jsx
│   │   ├── pages/      LandingPage Overview Palms Alerts Network
│   │   │                Reports LiveSpectrogram
│   │   ├── components/  Sidebar Header KpiCard PalmGridMap
│   │   │                LiveAnalysis LiveSensorPanel LiveBadge
│   │   │                DemoModeBanner AIAssistant ToastContainer
│   │   └── hooks/       useTheme useToast useFarmStats useDevices
│   │                    useAlerts useLiveReadings useSystemMode useCountUp
│   └── public/  logo + farm satellite image
├── firmware/palmguard-esp32s3/   # PlatformIO project
│   ├── include/  config.h  secrets.h.example  secrets.h (gitignored)
│   ├── src/main.cpp
│   ├── src/sensors/  acoustic  vibration  thermal  env
│   └── src/detect.cpp             pin auto-scanner
├── tools/                        # Python helpers
│   ├── mock_device.py             stand-alone mock ESP32
│   ├── seed_palms.py              seed 80-palm grid
│   ├── serial_bridge.py           USB → backend bridge
│   └── read_detect.py             one-shot serial reader
├── docs/  ARCHITECTURE.md  API.md  ESP32_SETUP.md
├── package.json   start.bat   .gitignore
└── README.md
```

---

## 🧠 How the risk score works

```
RiskScore = wA·SA  +  wV·SV  +  wT·ST  +  wVOC·SVOC
            (acoustic) (vibration) (thermal) (chemical)

  Defaults:  wA=0.40   wV=0.25   wT=0.20   wVOC=0.15
  Adaptive:  wind > 0.5 g  →  down-weight A,V; up-weight T, VOC
             ambient < 10 °C or > 40 °C  →  down-weight T
             chemical event in last 72 h  →  down-weight VOC

  Classification:  0-30 = LOW (green) · 31-60 = MEDIUM (orange) · 61-100 = HIGH (red)
```

| Sub-score | Source | What triggers it |
|---|---|---|
| **SA** acoustic | INMP441 RMS / ZCR / click rate (FFT later) | sustained click pattern in 2-5 kHz |
| **SV** vibration | LM393 RMS / peak / dom-Hz | internal-band 5-25 Hz |
| **ST** thermal | DS18B20 vs ambient EWMA | trunk core > baseline + 0.5 °C |
| **SVOC** chemical | BME680 gas resistance + DBC | low gas-kΩ vs 7-day baseline |

7 alert rules: `HIGH_RISK`, `MEDIUM_SUSTAINED`, `ANOMALY_SPIKE`, `LOW_BATTERY`, `OFFLINE`, `THERMAL_STRESS`, `VOC_SURGE`. Full details in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## ➕ Adding the BME680 later

The BME680 is **optional** in the current build (config flag `PG_BME680_PRESENT 0`) so the firmware compiles even without the Adafruit library. Once you've wired the BME680 according to the table above:

1. Edit `firmware/palmguard-esp32s3/include/config.h`:
   ```c
   #define PG_BME680_PRESENT 1
   ```

2. Re-add the library deps in `firmware/palmguard-esp32s3/platformio.ini`:
   ```ini
   lib_deps =
     bblanchon/ArduinoJson@^7.0
     paulstoffregen/OneWire@^2.3
     adafruit/Adafruit BME680 Library@^2.0
     adafruit/Adafruit Unified Sensor@^1.1
   ```

3. Re-flash:
   ```bash
   python -m platformio run -e palmguard -t upload
   ```

The backend already understands the `env` block — humidity, pressure, gas resistance will appear instantly in the dashboard's Sensor Stream + Live Spectrogram pages.

---

## 🔍 Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Dashboard shows "DEMO MODE" forever | No real device reporting | Plug ESP32 in + run `python tools/serial_bridge.py` |
| `pio` not found | PlatformIO not in PATH | use `python -m platformio` instead |
| `'pio' could not open COM4` | Bridge or another monitor holding the port | kill python processes, re-flash |
| Boot-loop on power-up | DS18B20 pulling GPIO 0 LOW at boot | verify the 4.7 kΩ pull-up is actually wired between DATA and 3V3 |
| Acoustic spectrogram is dark / empty | FFT disabled (ESP-DSP unavailable) | dashboard now shows live oscilloscope from `mini_wave` instead |
| BME680 not detected | `SDO` floating or `CS` floating | tie SDO→GND and CS→3V3 explicitly |
| Bridge shows < 4 Hz | POSTs blocking serial reads | already mitigated via thread pool — should auto-recover |
| `i2c_set_pin: scl gpio number error` | invalid pin like GPIO 22 (S3 doesn't have it) | use 8/18 as documented |

---

## 👥 Team & License

**University of Petra**, Jordan — VR & CS

- **Abdalrahman Alaa Al-Haymouni** — Hardware & Embedded Systems Lead — `info@dev-abdalrahman.com`
- **Abdelrhman Elkurdi** — AI & Signal Processing Lead — `abdalrhmankurdi12@gmail.com`
- **Zaid Mahmoud Abu Al-Sha'ar** — Software Architecture Lead — `abualshaarzaid@gmail.com`

Submitted to the **Khalifa International Award for Date Palm and Agricultural Innovation**, Pioneering and Sophisticated Innovations track, December 2025.

---

### License

[MIT](LICENSE) — do anything you want, attribution appreciated.
