#pragma once

#include "../sensors/acoustic.h"
#include "../sensors/vibration.h"
#include "../sensors/thermal.h"
#include "../sensors/env.h"

struct PostResult {
    bool  ok;
    bool  stream_bands;     // backend tells us a dashboard wants the spectrogram stream
    int   http_code;
};

// Build a Palm Guard JSON payload for one cycle and POST it to
// /api/v1/readings on the backend. `seq` should monotonically increase across
// reboots-in-flight (use a counter in main.cpp).
PostResult poster_send(uint32_t seq,
                       const AcousticFeatures &ac,
                       const VibrationFeatures &vib,
                       const ThermalFeatures &th,
                       const EnvFeatures &env,
                       int battery_pct);
