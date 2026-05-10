// INMP441 I2S microphone with in-firmware radix-2 FFT.
//
// Per cycle we capture 1024 audio samples (~64 ms at 16 kHz), apply a Hann
// window, run a 1024-point FFT, and bin the magnitude spectrum into 16
// linear bands of 500 Hz each (covering 0 - 8 kHz). The bands array is what
// the dashboard's spectrogram waterfall renders.
//
// We also keep the time-domain features (RMS dBFS, ZCR, click rate) and the
// 32-sample mini-waveform used by the live oscilloscope.
#include "acoustic.h"
#include "../../include/config.h"

#include <Arduino.h>
#include <math.h>
#include <string.h>
#include "driver/i2s.h"

namespace {

constexpr i2s_port_t I2S_PORT = I2S_NUM_0;
constexpr int CHUNK   = 256;
constexpr int N       = PG_FFT_N;            // 1024
constexpr int LOG2N   = PG_FFT_LOG2N;        // 10
constexpr int BANDS   = 16;
constexpr float SR    = (float)PG_AUDIO_SR;

bool inited        = false;
bool tables_ready  = false;

// Hann window (1024 floats = 4 KB)
__attribute__((aligned(16))) float window_tab[N];
// FFT scratch buffers (8 KB each)
__attribute__((aligned(16))) float fft_re[N];
__attribute__((aligned(16))) float fft_im[N];
// Magnitude (^2) — only first N/2 bins are meaningful
__attribute__((aligned(16))) float mag2[N / 2];

// 1-pole HPF state
float hpf_y_prev = 0, hpf_x_prev = 0;
constexpr float HPF_ALPHA = 0.97f;

// ─── I2S setup ─────────────────────────────────────────────────────────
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


// ─── In-place radix-2 Cooley-Tukey FFT ─────────────────────────────────
// `re` and `im` are length N (power of two).  Computes the forward DFT.
void fft_inplace(float *re, float *im) {
  // Bit-reverse permutation
  int j = 0;
  for (int i = 1; i < N; i++) {
    int bit = N >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j ^= bit;
    if (i < j) {
      float tr = re[i]; re[i] = re[j]; re[j] = tr;
      float ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  // Butterflies
  for (int len = 2; len <= N; len <<= 1) {
    float angle = -2.0f * (float)M_PI / (float)len;
    float wlen_r = cosf(angle);
    float wlen_i = sinf(angle);
    int half = len >> 1;
    for (int i = 0; i < N; i += len) {
      float wr = 1.0f, wi = 0.0f;
      for (int k = 0; k < half; k++) {
        float ur = re[i + k];
        float ui = im[i + k];
        float vr_in = re[i + k + half];
        float vi_in = im[i + k + half];
        // v = w * (vr_in + j vi_in)
        float vr = wr * vr_in - wi * vi_in;
        float vi = wr * vi_in + wi * vr_in;
        re[i + k]        = ur + vr;
        im[i + k]        = ui + vi;
        re[i + k + half] = ur - vr;
        im[i + k + half] = ui - vi;
        // w *= wlen
        float new_wr = wr * wlen_r - wi * wlen_i;
        wi           = wr * wlen_i + wi * wlen_r;
        wr           = new_wr;
      }
    }
  }
}

void initTables() {
  if (tables_ready) return;
  for (int i = 0; i < N; ++i) {
    window_tab[i] = 0.5f * (1.0f - cosf(2.0f * (float)M_PI * (float)i / (float)(N - 1)));
  }
  tables_ready = true;
}

}  // namespace


bool acoustic_init() {
  if (inited) return true;
  if (!i2s_setup()) {
    Serial.println(F("[acoustic] I2S init failed"));
    return false;
  }
  initTables();
  // Discard ~50 ms of warm-up samples
  static int32_t warmup[CHUNK];
  size_t got = 0;
  for (int i = 0; i < 4; ++i) {
    i2s_read(I2S_PORT, warmup, sizeof(warmup), &got, 100 / portTICK_PERIOD_MS);
  }
  inited = true;
  Serial.println(F("[acoustic] INMP441 ready (FFT 1024-pt, 16 bands)"));
  return true;
}


bool acoustic_sample(AcousticFeatures &out, bool stream_bands16) {
  memset(&out, 0, sizeof(out));
  out.flatness = 1.0f;
  out.rms_dbfs = -90.0f;
  if (!inited && !acoustic_init()) return false;

  // ── 1. Capture exactly N samples (1024 = 64 ms) ──────────────────────
  static int32_t raw[CHUNK];
  int filled = 0;
  while (filled < N) {
    size_t got = 0;
    if (i2s_read(I2S_PORT, raw, sizeof(raw), &got, 200 / portTICK_PERIOD_MS) != ESP_OK) {
      return false;
    }
    int n = got / sizeof(int32_t);
    if (n == 0) continue;
    if (filled + n > N) n = N - filled;
    for (int i = 0; i < n; ++i) {
      // INMP441: 24-bit signed left-justified in 32-bit slots
      float x = (float)(raw[i] >> 8) / 8388608.0f;
      // 1-pole HPF
      float y = HPF_ALPHA * (hpf_y_prev + x - hpf_x_prev);
      hpf_x_prev = x;
      hpf_y_prev = y;
      fft_re[filled + i] = y;
      fft_im[filled + i] = 0.0f;
    }
    filled += n;
  }

  // ── 2. Time-domain features over the buffer ──────────────────────────
  double total_sum_sq = 0;
  int total_zc = 0;
  bool prev_pos = false;
  bool init_sign = false;

  // mini_wave (32 sub-windows of 32 samples each)
  constexpr int MINI_TARGET = N / PG_MINI_WAVE_LEN;     // 1024/32 = 32
  for (int i = 0; i < PG_MINI_WAVE_LEN; ++i) out.mini_wave[i] = 0;
  double mini_sum_sq = 0;
  int    mini_n = 0;
  int    mini_idx = 0;

  for (int i = 0; i < N; ++i) {
    float y = fft_re[i];
    total_sum_sq += (double)y * y;
    mini_sum_sq  += (double)y * y;
    mini_n++;
    if (mini_n >= MINI_TARGET && mini_idx < PG_MINI_WAVE_LEN) {
      float r = sqrtf((float)(mini_sum_sq / mini_n));
      float db = 20.0f * log10f(fmaxf(r, 1e-6f));
      int v = (int)((db + 60.0f) * 100.0f / 60.0f);
      if (v < 0) v = 0; if (v > 100) v = 100;
      out.mini_wave[mini_idx++] = (uint8_t)v;
      mini_sum_sq = 0;
      mini_n = 0;
    }
    bool pos = y > 0;
    if (init_sign && pos != prev_pos) total_zc++;
    prev_pos = pos;
    init_sign = true;
  }

  float rms = sqrtf((float)(total_sum_sq / N));
  out.rms_dbfs = 20.0f * log10f(fmaxf(rms, 1e-9f));
  out.zcr      = (float)total_zc / (float)N;

  // ── 3. Apply Hann window in-place, run FFT ───────────────────────────
  for (int i = 0; i < N; ++i) fft_re[i] *= window_tab[i];
  fft_inplace(fft_re, fft_im);

  // ── 4. Magnitude (^2) for first N/2 bins and bin into 16 bands ───────
  for (int i = 0; i < N / 2; ++i) {
    mag2[i] = fft_re[i] * fft_re[i] + fft_im[i] * fft_im[i];
  }

  // 16 linear bands of 500 Hz each, covering 0 - 8 kHz.
  // Bin width = SR/N = 15.625 Hz, so 32 bins per 500 Hz band.
  const float bin_hz = SR / (float)N;
  const float band_w = 500.0f;
  int   per_band = (int)(band_w / bin_hz);    // 32
  for (int b = 0; b < BANDS; ++b) {
    int lo = b * per_band;
    int hi = (b + 1) * per_band;
    if (hi > N / 2) hi = N / 2;
    float p = 0;
    for (int i = lo; i < hi; ++i) p += mag2[i];
    p /= (float)(hi - lo);
    out.bands16[b] = 10.0f * log10f(fmaxf(p, 1e-12f));
  }

  // 6 coarser bands for the existing `bands` field (same logic, wider buckets)
  const float band6_edges[] = { 0, 500, 1000, 2000, 4000, 6000, 8000 };
  for (int b = 0; b < 6; ++b) {
    int lo = (int)(band6_edges[b]   / bin_hz);
    int hi = (int)(band6_edges[b+1] / bin_hz);
    if (hi > N / 2) hi = N / 2;
    if (hi <= lo)   hi = lo + 1;
    float p = 0;
    for (int i = lo; i < hi; ++i) p += mag2[i];
    p /= (float)(hi - lo);
    out.bands[b] = 10.0f * log10f(fmaxf(p, 1e-12f));
  }

  // ── 5. Top-5 peaks in 1-8 kHz ────────────────────────────────────────
  int peak_idx[5] = {0,0,0,0,0};
  float peak_db[5] = { -INFINITY, -INFINITY, -INFINITY, -INFINITY, -INFINITY };
  int b_lo = (int)(1000.0f / bin_hz);
  int b_hi = (int)(8000.0f / bin_hz);
  for (int i = b_lo + 1; i < b_hi - 1; ++i) {
    if (mag2[i] > mag2[i-1] && mag2[i] > mag2[i+1]) {
      float db = 10.0f * log10f(fmaxf(mag2[i], 1e-12f));
      for (int p = 0; p < 5; ++p) {
        if (db > peak_db[p]) {
          for (int q = 4; q > p; --q) {
            peak_db[q]  = peak_db[q-1];
            peak_idx[q] = peak_idx[q-1];
          }
          peak_db[p]  = db;
          peak_idx[p] = i;
          break;
        }
      }
    }
  }
  out.peak_count = 0;
  for (int p = 0; p < 5 && peak_db[p] > -90.0f; ++p) {
    out.peaks[p][0] = (float)peak_idx[p] * bin_hz;
    out.peaks[p][1] = peak_db[p];
    out.peak_count++;
  }

  // ── 6. Centroid + flatness ───────────────────────────────────────────
  float sum_p = 0, sum_fp = 0;
  int max_bin = (int)(8000.0f / bin_hz);
  for (int i = 1; i < max_bin; ++i) {
    sum_p  += mag2[i];
    sum_fp += mag2[i] * (float)i * bin_hz;
  }
  out.centroid_hz = sum_p > 0 ? (sum_fp / sum_p) : 0;

  float log_sum = 0, lin_sum = 0;
  int n_flat = 0;
  int fl_lo = (int)(500.0f / bin_hz);
  int fl_hi = (int)(8000.0f / bin_hz);
  for (int i = fl_lo; i < fl_hi; ++i) {
    log_sum += logf(fmaxf(mag2[i], 1e-12f));
    lin_sum += mag2[i];
    n_flat++;
  }
  if (n_flat > 0 && lin_sum > 0) {
    float gm = expf(log_sum / n_flat);
    float am = lin_sum / n_flat;
    float f = gm / am;
    if (f < 0) f = 0; if (f > 1) f = 1;
    out.flatness = f;
  }

  // ── 7. Click rate (transient peaks in 2-8 kHz envelope) ──────────────
  // Approximation from the band power: count of frames where 2-8 kHz energy
  // exceeds the broadband average × 2.5. Since our window is 64 ms we just
  // do a coarse single check per cycle (good enough for early detection).
  float mid_hi = 0;
  int cnt = 0;
  for (int b = 4; b < 16; ++b) { mid_hi += out.bands16[b]; cnt++; }
  mid_hi /= cnt;
  float mid_lo_avg = 0; cnt = 0;
  for (int b = 0; b < 4; ++b) { mid_lo_avg += out.bands16[b]; cnt++; }
  mid_lo_avg /= cnt;
  out.click_rate = (mid_hi - mid_lo_avg) > 6.0f ? 6.0f : 0.0f;   // boolean-ish

  out.stream_bands16 = true;     // always ship bands16 in this build
  return true;
}
