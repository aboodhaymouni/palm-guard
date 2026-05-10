// Live audio + full sensor diagnostics for one selected device.
//
// Top: a large pulsing VU meter showing instant RMS (responds to ANY sound).
// Middle: scrolling oscilloscope painted from the firmware's `wv` array
//         (32 amplitude samples per 100 ms reading -> 320 columns/sec).
// Bottom: 4 dedicated 60-reading line charts, one per sensor.
//
// What triggers the mic display:
//   - VU meter pulses with broadband loudness (RMS dBFS, -90 = silence, -20 = loud)
//   - Oscilloscope shows high-resolution amplitude across the 100 ms window
//   - Click counter ticks on transient peaks (envelope > 2.5x running mean)
import { useEffect, useRef, useState } from 'react';
import { Activity, ChevronDown, Mic, Waves, Thermometer, Wind, Volume2, Zap, AudioLines } from 'lucide-react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid,
} from 'recharts';

import Card from '../components/ui/Card.jsx';
import LiveBadge from '../components/LiveBadge.jsx';
import { Badge, severityType } from '../components/ui/Badge.jsx';
import { useDevices } from '../hooks/useDevices.js';
import { onEvent, subscribeSpectrogram, unsubscribeSpectrogram } from '../socket.js';
import { api } from '../api.js';
import { useCountUp } from '../hooks/useCountUp.js';

const HISTORY_KEEP = 120;
const OSC_WIDTH    = 800;
const OSC_HEIGHT   = 200;

// VU meter: maps -80..0 dBFS to 0..1 fill ratio.
const dbToFraction = (db) => {
  if (db == null) return 0;
  return Math.max(0, Math.min(1, (db + 80) / 80));
};

// Convert a `wv` byte (0..100) to a column color and bar height (0..1).
// 0 ≈ silent (-60 dB), 100 ≈ full scale (0 dB)
const wvColor = (v) => {
  // green at quiet -> yellow -> orange -> red at loud
  const t = v / 100;
  if (t < 0.4) return ['#10b981', t / 0.4];                    // emerald
  if (t < 0.7) return ['#f59e0b', (t - 0.4) / 0.3];            // amber
  return ['#ef4444', (t - 0.7) / 0.3];                          // red
};


// ─── Big VU meter ──────────────────────────────────────────────────────
const VuMeter = ({ rmsDb, classification }) => {
  const fill = dbToFraction(rmsDb);
  const animatedFill = useCountUp(Math.round(fill * 100), { duration: 80 });
  const pct = animatedFill / 100;
  const ringColor = pct > 0.7 ? '#ef4444' : pct > 0.4 ? '#f59e0b' : '#10b981';

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-44 h-44">
        {/* Outer pulsing glow */}
        <div className="absolute inset-0 rounded-full pointer-events-none transition-opacity"
             style={{
               background: `radial-gradient(circle, ${ringColor}55 0%, transparent 70%)`,
               opacity: pct,
               transform: `scale(${1 + pct * 0.3})`,
             }} />
        {/* SVG ring */}
        <svg className="absolute inset-0 -rotate-90" viewBox="0 0 200 200">
          <circle cx="100" cy="100" r="80" stroke="currentColor" strokeWidth="10"
                  fill="transparent" className="text-gray-200 dark:text-gray-800" />
          <circle cx="100" cy="100" r="80" stroke={ringColor} strokeWidth="10"
                  fill="transparent" strokeLinecap="round"
                  strokeDasharray={2 * Math.PI * 80}
                  strokeDashoffset={2 * Math.PI * 80 * (1 - pct)}
                  style={{ transition: 'stroke-dashoffset 60ms linear, stroke 200ms' }} />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center flex-col">
          <Volume2 size={28} style={{ color: ringColor }} />
          <div className="text-3xl font-black tabular-nums mt-1" style={{ color: ringColor }}>
            {rmsDb != null ? Math.round(rmsDb) : '–'}
          </div>
          <div className="text-[10px] uppercase tracking-widest text-gray-400 dark:text-gray-500">dBFS</div>
        </div>
      </div>
      <div className="text-xs text-gray-500 dark:text-gray-400 mt-2 text-center">
        loudness · -80 quiet · 0 max
      </div>
    </div>
  );
};


// ─── Scrolling oscilloscope (mini-wave) ────────────────────────────────
const Oscilloscope = ({ historyRef }) => {
  const canvasRef = useRef(null);
  const animRef = useRef(null);
  const lastDrawnSeq = useRef(-1);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    c.width = OSC_WIDTH;
    c.height = OSC_HEIGHT;

    // Initial: dark bg
    ctx.fillStyle = '#0a0d14';
    ctx.fillRect(0, 0, OSC_WIDTH, OSC_HEIGHT);

    const tick = () => {
      const hist = historyRef.current;
      // Drain all unprocessed wv arrays
      while (hist.length > 0) {
        const r = hist.shift();
        if (!r.wv || !Array.isArray(r.wv)) continue;
        const cols = r.wv.length;
        // Shift canvas left by `cols` pixels
        ctx.drawImage(c, cols, 0, OSC_WIDTH - cols, OSC_HEIGHT, 0, 0, OSC_WIDTH - cols, OSC_HEIGHT);
        // Paint the newest cols on the right edge
        for (let i = 0; i < cols; i++) {
          const v = r.wv[i] ?? 0;
          const [color, intensity] = wvColor(v);
          const x = OSC_WIDTH - cols + i;
          // Background black for that column
          ctx.fillStyle = '#0a0d14';
          ctx.fillRect(x, 0, 1, OSC_HEIGHT);
          // Centered bar from middle
          const barH = (v / 100) * (OSC_HEIGHT * 0.92);
          const y0 = (OSC_HEIGHT - barH) / 2;
          // Gradient column
          const grad = ctx.createLinearGradient(0, y0, 0, y0 + barH);
          grad.addColorStop(0, color);
          grad.addColorStop(0.5, color);
          grad.addColorStop(1, color);
          ctx.fillStyle = grad;
          ctx.globalAlpha = Math.min(1, 0.4 + intensity * 0.6);
          ctx.fillRect(x, y0, 1, barH);
          ctx.globalAlpha = 1;
        }
      }
      animRef.current = requestAnimationFrame(tick);
    };
    animRef.current = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(animRef.current);
  }, [historyRef]);

  return (
    <canvas ref={canvasRef} className="w-full h-[200px] rounded-2xl spectrogram-canvas" />
  );
};


// ─── Sensor live chart (recharts LineChart over last N readings) ─────────
const SensorChart = ({ icon: Icon, title, source, color, valueKey, secondaryKey, secondaryColor, unit, decimals = 1, history }) => {
  const data = history.map((r, i) => ({
    t: i,
    v: Number.isFinite(r[valueKey]) ? r[valueKey] : null,
    v2: secondaryKey && Number.isFinite(r[secondaryKey]) ? r[secondaryKey] : null,
  }));
  const last = history[history.length - 1];
  const lastVal = last?.[valueKey];
  const display = useCountUp(lastVal ?? 0, { duration: 200, decimals });
  const hasData = lastVal != null && Number.isFinite(lastVal);

  return (
    <Card className="p-4 border border-gray-100 dark:border-gray-800">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg" style={{ background: color + '22' }}>
            <Icon size={14} style={{ color }} />
          </div>
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200">{title}</div>
            <div className="text-[9px] font-mono text-gray-400 dark:text-gray-500 uppercase tracking-wider">{source}</div>
          </div>
        </div>
        <div className="text-right">
          <div className="text-lg font-black tabular-nums" style={{ color: hasData ? color : '#9ca3af' }}>
            {hasData ? display.toFixed(decimals) : '–'}
            <span className="text-[10px] text-gray-400 dark:text-gray-500 ml-1">{unit}</span>
          </div>
          {secondaryKey && last?.[secondaryKey] != null && (
            <div className="text-[10px] text-gray-500 dark:text-gray-400">
              {last[secondaryKey]?.toFixed(decimals)} {unit}
            </div>
          )}
        </div>
      </div>
      <div className="h-24 text-gray-500 dark:text-gray-400">
        {data.length < 2 ? (
          <div className="h-full flex items-center justify-center text-[10px] uppercase tracking-widest text-gray-400 dark:text-gray-500">
            collecting...
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -28 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.1} vertical={false} />
              <XAxis dataKey="t" hide />
              <YAxis tick={{ fontSize: 9, fill: 'currentColor' }} stroke="currentColor" strokeOpacity={0.2} width={36} />
              <Tooltip
                contentStyle={{ background: 'rgba(15, 20, 34, 0.95)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 11, color: '#e5e7eb', padding: '4px 8px' }}
                labelStyle={{ display: 'none' }}
                itemStyle={{ color: '#e5e7eb', padding: 0 }}
                formatter={(v, name) => [v?.toFixed?.(decimals) + ' ' + unit, name === 'v2' ? 'ambient' : title.toLowerCase()]}
              />
              {secondaryKey && (
                <Line type="monotone" dataKey="v2" stroke={secondaryColor} strokeWidth={1.5} dot={false} strokeDasharray="3 3" connectNulls isAnimationActive={false} />
              )}
              <Line type="monotone" dataKey="v" stroke={color} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
};


export const LiveSpectrogram = () => {
  const { devices } = useDevices();
  const [deviceId, setDeviceId] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [latest, setLatest] = useState(null);
  const [history, setHistory] = useState([]);
  const oscQueueRef = useRef([]);                 // queue of unprocessed wv arrays for the canvas

  useEffect(() => {
    if (!deviceId && devices.length) {
      const real = devices.find(d => !d.id.startsWith('PG-DEMO'));
      setDeviceId((real || devices[0]).id);
    }
  }, [devices, deviceId]);

  useEffect(() => {
    if (!deviceId) return;
    setLatest(null);
    setHistory([]);
    oscQueueRef.current = [];

    api.readings({ device_id: deviceId, limit: HISTORY_KEEP, since: Math.floor(Date.now()/1000) - 600 })
      .then(rows => {
        const ord = rows.slice().reverse();
        setHistory(ord);
        setLatest(ord[ord.length - 1] ?? null);
      })
      .catch(() => {});

    subscribeSpectrogram(deviceId);
    setStreaming(true);
    const renew = setInterval(() => subscribeSpectrogram(deviceId), 50_000);

    const off = onEvent('live:reading', (r) => {
      if (r.device_id !== deviceId) return;
      setLatest(r);
      setHistory(prev => {
        const next = [...prev, r];
        return next.length > HISTORY_KEEP ? next.slice(-HISTORY_KEEP) : next;
      });
      // Push wv to the oscilloscope queue (rendered on next animation frame)
      if (r.wv && Array.isArray(r.wv)) {
        oscQueueRef.current.push({ wv: r.wv });
      }
    });

    return () => {
      clearInterval(renew);
      off();
      unsubscribeSpectrogram(deviceId);
      setStreaming(false);
    };
  }, [deviceId]);

  const rmsDb = latest?.ac_rms;

  return (
    <div className="space-y-5">
      {/* Header */}
      <Card className="p-5 md:p-6 border border-gray-100 dark:border-gray-800">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <AudioLines className="text-emerald-500" /> Live Acoustic + Sensor Telemetry
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
              INMP441 oscilloscope at 320 columns/sec · all sensors live · 4 Hz refresh
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative">
              <select
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                className="appearance-none px-4 py-2.5 pr-10 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-bold text-gray-700 dark:text-gray-200 cursor-pointer hover:border-emerald-500 transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {devices.length === 0 && <option value="">no devices</option>}
                {devices.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.id}{d.id.startsWith('PG-DEMO') ? ' (demo)' : ''}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400" />
            </div>
            <Badge type={streaming ? 'success' : 'neutral'} text={streaming ? 'streaming' : 'idle'} />
          </div>
        </div>
      </Card>

      {/* VU meter + scrolling oscilloscope */}
      <Card className="p-5 md:p-6 border border-gray-100 dark:border-gray-800">
        <div className="flex flex-col md:flex-row gap-6 items-center">
          <VuMeter rmsDb={rmsDb} />
          <div className="flex-1 w-full">
            <div className="flex justify-between items-baseline mb-2">
              <h3 className="font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Mic size={16} className="text-fuchsia-500" />
                Audio waveform
              </h3>
              <div className="text-[10px] uppercase tracking-widest text-gray-400 dark:text-gray-500">
                32 samples × 4 Hz = 320 cols/sec
              </div>
            </div>
            <Oscilloscope historyRef={oscQueueRef} />
            <div className="grid grid-cols-3 gap-2 mt-3 text-[10px]">
              <div className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> quiet (≤ -36 dB)
              </div>
              <div className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400">
                <span className="w-2 h-2 rounded-full bg-amber-500" /> moderate (-36 to -18 dB)
              </div>
              <div className="flex items-center gap-1.5 text-gray-500 dark:text-gray-400">
                <span className="w-2 h-2 rounded-full bg-red-500" /> loud (≥ -18 dB)
              </div>
            </div>
          </div>
        </div>

        {/* Acoustic feature stats */}
        {latest && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm mt-5">
            <Stat label="Risk score"     value={latest.risk_score?.toFixed(1) ?? '–'} accent={severityType(latest.classification)} />
            <Stat label="Click rate /s"  value={latest.ac_clk?.toFixed(1) ?? '–'} hint="sudden peaks above ambient × 2.5" />
            <Stat label="ZCR"            value={latest.ac_zcr?.toFixed(2) ?? '–'} hint="zero-crossings — high pitch indicator" />
            <Stat label="RMS dBFS"       value={latest.ac_rms?.toFixed(1) ?? '–'} hint="broadband loudness" />
            <Stat label="Cycle"          value="250 ms" hint="4 Hz update rate" />
          </div>
        )}
      </Card>

      {/* What triggers what */}
      <Card className="p-5 border border-gray-100 dark:border-gray-800">
        <h3 className="font-bold text-gray-900 dark:text-white flex items-center gap-2 mb-3">
          <Zap size={16} className="text-amber-500" /> What makes the mic respond
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs text-gray-600 dark:text-gray-300">
          <Trigger title="VU meter (loudness)"
                   detail="Any sound above ~-70 dBFS makes the ring fill. Snap, voice, knock, breath — all trigger." />
          <Trigger title="Oscilloscope columns"
                   detail="Each column = 3.1 ms of audio. Columns turn green/yellow/red based on sub-window RMS in 6-byte 0..100 packets." />
          <Trigger title="click_rate /s"
                   detail="Counts envelope spikes (chunk RMS > running mean × 2.5). Fingers tapping = ~5/s, talking = ~2/s, silence = 0." />
          <Trigger title="ZCR"
                   detail="Zero-crossing rate. High whistles → 0.4+, normal voice → 0.05-0.20, deep rumble → 0.01-0.03." />
          <Trigger title="Risk score (acoustic part)"
                   detail="Larvae-like sustained click pattern in 2-5 kHz. Random noise won't trigger; sustained chewing-like sounds do." />
          <Trigger title="Sample rate"
                   detail="16 kHz mono audio → max detectable freq = 8 kHz. Above that gets aliased and ignored." />
        </div>
      </Card>

      {/* All sensor charts */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg text-gray-900 dark:text-white flex items-center gap-2">
            <Activity size={18} className="text-emerald-500" />
            All sensors · last 120 readings (~30 s window)
          </h3>
          <div className="text-xs text-gray-500 dark:text-gray-400">streams in real-time</div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <SensorChart icon={Mic}        title="Acoustic click rate" source="INMP441 · I2S"
                       color="#d946ef" valueKey="ac_clk"     unit="/sec" decimals={1} history={history} />
          <SensorChart icon={Waves}      title="Vibration RMS"        source="LM393 · ADC"
                       color="#06b6d4" valueKey="vib_rms"    unit="g"    decimals={3} history={history} />
          <SensorChart icon={Thermometer} title="Trunk core temperature" source="DS18B20 · 1-Wire"
                       color="#f97316" valueKey="core_c"     unit="°C"   decimals={1} history={history} />
          <SensorChart icon={Wind}       title="Acoustic RMS (loudness)" source="INMP441 · dBFS"
                       color="#10b981" valueKey="ac_rms"     unit="dB"   decimals={1} history={history} />
        </div>
      </div>
    </div>
  );
};

const Stat = ({ label, value, accent, hint }) => (
  <div className={`p-3 rounded-xl border ${
    accent === 'critical' ? 'bg-red-50 border-red-100 dark:bg-red-950/40 dark:border-red-900/60' :
    accent === 'warning'  ? 'bg-orange-50 border-orange-100 dark:bg-orange-950/40 dark:border-orange-900/60' :
                            'bg-gray-50 border-gray-100 dark:bg-gray-800/50 dark:border-gray-800'
  }`}>
    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1">{label}</div>
    <div className="text-lg font-bold font-mono text-gray-900 dark:text-white">{value}</div>
    {hint && <div className="text-[9px] text-gray-500 dark:text-gray-500 mt-1 leading-tight">{hint}</div>}
  </div>
);

const Trigger = ({ title, detail }) => (
  <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800">
    <div className="text-[11px] font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200 mb-1">{title}</div>
    <div className="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed">{detail}</div>
  </div>
);

export default LiveSpectrogram;
