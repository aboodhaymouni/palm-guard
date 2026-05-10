// /api/v1/devices - registry CRUD (devices auto-create on first POST /readings)
import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now } from '../db.js';

const router = Router();

router.get('/', (_req, res) => {
  const t = now();
  const rows = all(`
    SELECT d.*,
           p.lat, p.lng, p.variety,
           CASE
             WHEN d.last_seen IS NULL              THEN 'unknown'
             WHEN d.last_seen >= ? - 300           THEN 'online'
             WHEN d.last_seen >= ? - 1800          THEN 'idle'
             ELSE 'offline'
           END AS computed_status
    FROM devices d
    LEFT JOIN palms p ON p.id = d.palm_id
    ORDER BY d.last_seen DESC NULLS LAST
  `, t, t);
  res.json({ devices: rows });
});

router.get('/:id', (req, res) => {
  const row = get('SELECT * FROM devices WHERE id = ?', req.params.id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json({ device: row });
});

const UpsertSchema = z.object({
  id: z.string().min(1).max(64),
  palm_id: z.string().nullish(),
  fw_version: z.string().nullish(),
});

router.post('/', (req, res) => {
  const parse = UpsertSchema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ error: 'invalid_payload', issues: parse.error.issues });
  const { id, palm_id, fw_version } = parse.data;
  run(`
    INSERT INTO devices (id, palm_id, fw_version, status)
    VALUES (?, ?, ?, 'unknown')
    ON CONFLICT(id) DO UPDATE SET
      palm_id = COALESCE(excluded.palm_id, devices.palm_id),
      fw_version = COALESCE(excluded.fw_version, devices.fw_version)
  `, id, palm_id ?? null, fw_version ?? null);
  res.json({ device: get('SELECT * FROM devices WHERE id = ?', id) });
});

router.patch('/:id', (req, res) => {
  const id = req.params.id;
  const { palm_id, fw_version } = req.body || {};
  run(
    'UPDATE devices SET palm_id = COALESCE(?, palm_id), fw_version = COALESCE(?, fw_version) WHERE id = ?',
    palm_id ?? null, fw_version ?? null, id
  );
  res.json({ device: get('SELECT * FROM devices WHERE id = ?', id) });
});

router.delete('/:id', (req, res) => {
  run('DELETE FROM devices WHERE id = ?', req.params.id);
  res.json({ ok: true });
});

export default router;
