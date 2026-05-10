// Ingestion pipeline shared by:
//   - HTTP route POST /api/v1/readings  (real ESP32-S3 + Python mock)
//   - services/demoMode.js               (auto-fallback when no device connected)
//
// Same path for both, so risk score, alerts, and live broadcasts behave
// identically regardless of source.

import db, { now, get, run } from '../db.js';
import * as risk   from './riskScore.js';
import * as alerts from './alertEngine.js';
import * as socket from './socket.js';

const insertReading = db.prepare(`
  INSERT INTO readings (
    device_id, ts, device_ts, seq,
    sa, sv, st, svoc, risk_score, classification,
    core_c, amb_c, hum, pres, gas_kohm,
    vib_rms, vib_pk, vib_dom_hz,
    ac_clk, ac_cent, ac_flat, ac_rms, ac_zcr,
    bands_json, peaks_json,
    battery_pct, rssi
  ) VALUES (
    :device_id, :ts, :device_ts, :seq,
    :sa, :sv, :st, :svoc, :risk_score, :classification,
    :core_c, :amb_c, :hum, :pres, :gas_kohm,
    :vib_rms, :vib_pk, :vib_dom_hz,
    :ac_clk, :ac_cent, :ac_flat, :ac_rms, :ac_zcr,
    :bands_json, :peaks_json,
    :battery_pct, :rssi
  )
`);


// Map env.amb_c into th block (riskScore wants thermal.amb_c for ST baseline cold-start).
const normalize = (p) => {
  if (p.th?.amb_c == null && p.env?.amb_c != null) {
    p.th = { ...(p.th ?? {}), amb_c: p.env.amb_c };
  }
  if (!p.vb) p.vb = {};
  return p;
};


const upsertDevice = (deviceId, sys, ip, isDemo = false) => {
  const t = now();
  const existing = get('SELECT id FROM devices WHERE id = ?', deviceId);
  if (!existing) {
    run(
      `INSERT INTO devices (id, fw_version, last_seen, battery_pct, battery_mv, rssi, ip_address, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'online')`,
      deviceId, sys?.fw ?? null, t,
      sys?.bat_pct ?? null, sys?.bat_mv ?? null, sys?.rssi ?? null, ip ?? null
    );
    socket.emitDeviceStatus({ id: deviceId, status: 'online', new: true, demo: isDemo });
  } else {
    run(
      `UPDATE devices
         SET last_seen=?, battery_pct=COALESCE(?, battery_pct),
             battery_mv=COALESCE(?, battery_mv), rssi=COALESCE(?, rssi),
             fw_version=COALESCE(?, fw_version), ip_address=COALESCE(?, ip_address),
             status='online'
       WHERE id=?`,
      t, sys?.bat_pct ?? null, sys?.bat_mv ?? null, sys?.rssi ?? null,
      sys?.fw ?? null, ip ?? null, deviceId
    );
  }
};


/**
 * Process a Palm Guard JSON payload from any source.
 *  payload: parsed + zod-validated reading body
 *  ip:      string for the devices.ip_address column (request IP, or 'demo')
 *  isDemo:  true when called from services/demoMode (skips alert+broadcast for noise)
 *
 * Returns { id, risk_score, classification, stream_bands, server_ts }.
 */
export const ingest = (payload, ip = null, isDemo = false) => {
  const p = normalize(payload);

  upsertDevice(p.dev, p.sys, ip, isDemo);

  const scored = risk.compute(p.dev, p);
  const t = now();

  const row = {
    device_id: p.dev,
    ts: t,
    device_ts: p.ts ?? null,
    seq: p.seq ?? null,
    sa: scored.sa, sv: scored.sv, st: scored.st, svoc: scored.svoc,
    risk_score: scored.risk_score, classification: scored.classification,
    core_c: p.th?.core_c ?? null,
    amb_c:  p.th?.amb_c ?? p.env?.amb_c ?? null,
    hum: p.env?.hum ?? null,
    pres: p.env?.pres ?? null,
    gas_kohm: p.env?.gas_kohm ?? null,
    vib_rms: p.vb?.vib_rms ?? null,
    vib_pk: p.vb?.vib_pk ?? null,
    vib_dom_hz: p.vb?.vib_dom_hz ?? null,
    ac_clk: p.ac?.clk ?? null,
    ac_cent: p.ac?.cent ?? null,
    ac_flat: p.ac?.flat ?? null,
    ac_rms: p.ac?.rms ?? null,
    ac_zcr: p.ac?.zcr ?? null,
    bands_json: p.ac?.bands ? JSON.stringify(p.ac.bands) : null,
    peaks_json: p.ac?.peaks ? JSON.stringify(p.ac.peaks) : null,
    battery_pct: p.sys?.bat_pct ?? null,
    rssi: p.sys?.rssi ?? null,
  };

  const info = insertReading.run(row);
  const stored = get('SELECT * FROM readings WHERE id = ?', info.lastInsertRowid);

  // Run alert engine + broadcast even for demo so the dashboard exercises the full pipeline
  const baselineRow = get('SELECT * FROM baselines WHERE device_id = ?', p.dev);
  alerts.evaluate(stored, baselineRow);

  socket.emitReading({
    ...stored,
    bands16: p.ac?.bands16 ?? null,
    wv:      p.ac?.wv ?? null,
    weights: scored.weights,
    is_demo: isDemo || p.dev?.startsWith?.('PG-DEMO') || false,
  });

  return {
    id: stored.id,
    risk_score: stored.risk_score,
    classification: stored.classification,
    stream_bands: socket.isStreaming(p.dev),
    server_ts: t,
  };
};
