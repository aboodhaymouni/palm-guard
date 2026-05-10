// Build-time configuration. Per-installation secrets (WiFi, server IP) live
// in include/secrets.h - copy include/secrets.h.example before flashing.
#pragma once

#include "secrets.h"

// ─── Device identity ───────────────────────────────────────────────────
#ifndef PG_DEVICE_ID
#define PG_DEVICE_ID "PG-001"
#endif
#ifndef PG_FW_VERSION
#define PG_FW_VERSION "0.2.0-serial"
#endif

// ─── Cycle timing ──────────────────────────────────────────────────────
// 250 ms cycle = 4 Hz update rate. Each cycle samples ~100 ms of vibration +
// ~100 ms of audio, then issues an async DS18B20 conversion whose result is
// picked up on a later cycle so we never block on the ~190 ms 1-Wire wait.
#define PG_CYCLE_INTERVAL_MS         250
#define PG_STREAM_CYCLE_INTERVAL_MS  250

// ─── Output transport ──────────────────────────────────────────────────
// PG_EMIT_SERIAL=1: print every reading as a single JSON line over UART0.
//   The Python serial-bridge (tools/serial_bridge.py) picks them up and
//   forwards to the local backend. Use this when there is no WiFi.
// PG_EMIT_HTTP=1: also try HTTP POST when WiFi is available.
#define PG_EMIT_SERIAL  1
#define PG_EMIT_HTTP    0
#define PG_SERIAL_TAG   "#PG#"          // line prefix recognized by the bridge

// ─── Pin map (USER WIRING) ─────────────────────────────────────────────
// INMP441 acoustic mic
#define PG_I2S_BCLK     9    // INMP441 SCK
#define PG_I2S_LRCK     10   // INMP441 WS
#define PG_I2S_DIN      11   // INMP441 SD

// LM393 / SW-420 vibration module (analog out)
#define PG_VIB_ADC_PIN  4    // A0 of the vibration module

// DS18B20 trunk-core probe (1-Wire)
#define PG_ONEWIRE_PIN  0    // DATA pin (4.7 kOhm pull-up to 3V3 required)

// I2C bus (BME680 not yet wired - kept for future)
#define PG_I2C_SDA      8
#define PG_I2C_SCL      18
#define PG_BME680_PRESENT 0   // set to 1 once BME680 is connected

#define PG_BAT_ADC_PIN  1

// ─── I2S audio ─────────────────────────────────────────────────────────
#define PG_AUDIO_SR        16000
// 1024 samples = 64 ms @ 16 kHz; matches the in-firmware FFT length so we
// don't need to zero-pad. Bin width = 16000/1024 = 15.6 Hz.
#define PG_AUDIO_SAMPLES   1024
#define PG_AUDIO_WINDOW_MS ((PG_AUDIO_SAMPLES * 1000) / PG_AUDIO_SR)
#ifndef PG_FFT_N
#define PG_FFT_N        1024
#endif
#define PG_FFT_LOG2N    10                  // log2(1024)

// ─── Vibration (analog ADC) ────────────────────────────────────────────
#define PG_VIB_SAMPLE_HZ 1000
#define PG_VIB_WINDOW_MS 100               // shrunk from 1000 ms for fast cycles
#define PG_VIB_SAMPLES   ((PG_VIB_SAMPLE_HZ * PG_VIB_WINDOW_MS) / 1000)

// ─── BME680 (unused for now) ───────────────────────────────────────────
#define PG_BME680_I2C_ADDR  0x77
#define PG_BME680_HOT_C     320
#define PG_BME680_HEAT_MS   150

// ─── DS18B20 ───────────────────────────────────────────────────────────
#define PG_DS18B20_RES        10

// ─── Networking (only used when PG_EMIT_HTTP=1) ────────────────────────
#define PG_HTTP_TIMEOUT_MS  5000
#define PG_WIFI_CONNECT_TIMEOUT_MS 8000

// secrets.h placeholders so the firmware still compiles in serial-only mode
#ifndef PG_WIFI_SSID
#define PG_WIFI_SSID     ""
#define PG_WIFI_PASSWORD ""
#define PG_SERVER_HOST   "127.0.0.1"
#define PG_SERVER_PORT   4000
#endif
