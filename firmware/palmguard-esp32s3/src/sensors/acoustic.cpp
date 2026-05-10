// INMP441 I2S microphone — uses the *legacy* driver/i2s.h API which is the
// one shipped with arduino-esp32 v3.0.x. The new ESP-IDF v5 driver
// (driver/i2s_std.h) and ESP-DSP for FFT aren't available in this framework
// build, so we do time-domain features only:
//   - RMS dBFS  (broadband energy)
//   - ZCR       (zero-crossing rate, rough pitch indicator)
//   - click_rate: count of envelope spikes (chunks whose RMS > running mean × 2.5)
//
// FFT-derived features (band energies, peaks, centroid, flatness) are left as
// safe defaults; the backend riskScore.compute() handles missing fields.
#include "acoustic.h"
#include "../../include/config.h"

#include <Arduino.h>
#include <math.h>
#include <string.h>
#include "driver/i2s.h"

namespace {

constexpr i2s_port_t I2S_PORT = I2S_NUM_0;
constexpr int CHUNK = 256;                                   // samples per i2s_read (~16 ms @ 16 kHz)
constexpr int SAMPLES = PG_AUDIO_SAMPLES;                    // 100 ms of audio

bool inited = false;

// 1-pole high-pass filter to drop DC + sub-100Hz rumble
float hpf_y_prev = 0, hpf_x_prev = 0;
constexpr float HPF_ALPHA = 0.97f;

bool i2s_setup() {
  i2s_config_t cfg = {};
  cfg.mode                 = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX);
  cfg.sample_rate          = PG_AUDIO_SR;
  cfg.bits_per_sample      = I2S_BITS_PER_SAMPLE_32BIT;
  cfg.channel_format       = I2S_CHANNEL_FMT_ONLY_LEFT;
  cfg.communication_format = I2S_COMM_FORMAT_STAND_I2S;
  cfg.intr_alloc_flags     = ESP_INTR_FLAG_LEVEL1;
  cfg.dma_buf_count        = 4;
  cfg.dma_buf_len          = CHUNK;
  cfg.use_apll             = false;
  cfg.tx_desc_auto_clear   = false;
  cfg.fixed_mclk           = 0;

  i2s_pin_config_t pins = {};
  pins.mck_io_num   = I2S_PIN_NO_CHANGE;
  pins.bck_io_num   = PG_I2S_BCLK;
  pins.ws_io_num    = PG_I2S_LRCK;
  pins.data_out_num = I2S_PIN_NO_CHANGE;
  pins.data_in_num  = PG_I2S_DIN;

  if (i2s_driver_install(I2S_PORT, &cfg, 0, nullptr) != ESP_OK) return false;
  if (i2s_set_pin(I2S_PORT, &pins) != ESP_OK)                   return false;
  i2s_zero_dma_buffer(I2S_PORT);
  return true;
}

}  // namespace


bool acoustic_init() {
  if (inited) return true;
  if (!i2s_setup()) {
    Serial.println(F("[acoustic] I2S init failed"));
    return false;
  }
  // Discard ~50 ms of warm-up samples
  static int32_t warmup[CHUNK];
  size_t got = 0;
  for (int i = 0; i < 4; ++i) {
    i2s_read(I2S_PORT, warmup, sizeof(warmup), &got, 100 / portTICK_PERIOD_MS);
  }
  inited = true;
  Serial.println(F("[acoustic] INMP441 ready (legacy I2S, time-domain only)"));
  return true;
}


bool acoustic_sample(AcousticFeatures &out, bool stream_bands16) {
  memset(&out, 0, sizeof(out));
  for (int i = 0; i < 6; ++i) out.bands[i] = -90.0f;
  out.flatness    = 1.0f;                                   // 1.0 = flat (no FFT info)
  out.rms_dbfs    = -90.0f;
  out.peak_count  = 0;
  if (!inited && !acoustic_init()) return false;

  static int32_t raw[CHUNK];

  double total_sum_sq = 0;
  int    total_n      = 0;
  int    total_zc     = 0;
  bool   prev_pos     = false;
  bool   init_sign    = false;

  // Click / envelope tracking
  float env_avg = 0;
  int   env_n   = 0;
  int   click_count = 0;
  bool  above   = false;

  // Mini-wave: SAMPLES split into PG_MINI_WAVE_LEN sub-windows
  constexpr int MINI_TARGET = SAMPLES / PG_MINI_WAVE_LEN;   // 1600/32 = 50
  double mini_sum_sq = 0;
  int    mini_n      = 0;
  int    mini_idx    = 0;
  for (int i = 0; i < PG_MINI_WAVE_LEN; ++i) out.mini_wave[i] = 0;

  // Read until we've covered ~1 second of audio
  while (total_n < SAMPLES) {
    size_t got = 0;
    if (i2s_read(I2S_PORT, raw, sizeof(raw), &got, 200 / portTICK_PERIOD_MS) != ESP_OK) {
      return false;
    }
    int n = got / sizeof(int32_t);
    if (n == 0) continue;

    double chunk_sum_sq = 0;
    for (int i = 0; i < n; ++i) {
      // INMP441: 24-bit signed left-justified in 32-bit slots
      float x = (float)(raw[i] >> 8) / 8388608.0f;          // ~[-1, 1]

      // 1-pole HPF
      float y = HPF_ALPHA * (hpf_y_prev + x - hpf_x_prev);
      hpf_x_prev = x;
      hpf_y_prev = y;

      total_sum_sq += (double)y * y;
      chunk_sum_sq += (double)y * y;
      total_n++;

      // Mini-wave bucketing
      mini_sum_sq += (double)y * y;
      mini_n++;
      if (mini_n >= MINI_TARGET && mini_idx < PG_MINI_WAVE_LEN) {
        float mini_rms = sqrtf((float)(mini_sum_sq / mini_n));
        float mini_db  = 20.0f * log10f(fmaxf(mini_rms, 1e-6f));
        // Map -60..0 dBFS to 0..100 (with clamp)
        int v = (int)((mini_db + 60.0f) * 100.0f / 60.0f);
        if (v < 0) v = 0; if (v > 100) v = 100;
        out.mini_wave[mini_idx++] = (uint8_t)v;
        mini_sum_sq = 0;
        mini_n = 0;
      }

      bool pos = y > 0;
      if (init_sign && pos != prev_pos) total_zc++;
      prev_pos  = pos;
      init_sign = true;
    }

    // Per-chunk RMS feeds the click detector
    float chunk_rms = sqrtf(chunk_sum_sq / n);
    if (env_n >= 4) {
      if (chunk_rms > env_avg * 2.5f && !above) { click_count++; above = true; }
      if (chunk_rms < env_avg * 1.4f) above = false;
    }
    env_avg = (env_avg * env_n + chunk_rms) / (env_n + 1);
    env_n++;
  }

  if (total_n > 0) {
    float rms = sqrtf((float)(total_sum_sq / total_n));
    out.rms_dbfs = 20.0f * log10f(fmaxf(rms, 1e-9f));
    out.zcr      = (float)total_zc / total_n;
  }
  out.click_rate = (float)click_count;     // ~clicks per second (window is ~1s)
  return true;
}
