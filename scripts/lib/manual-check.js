// Since 2026-12-06 bc.godfat.org (behind Cloudflare) answers HTTP 403 to
// GitHub's runners, so the daily run cannot compare the app with it. The owner
// runs the same check by hand every 15 days from a computer godfat lets in
// (`node scripts/verify-godfat.js --manual`): when everything matches it is
// recorded in checks/manual-check.json, committed, and the daily run counts it
// as the last correct check.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MANUAL_CHECK = path.join(ROOT, 'checks', 'manual-check.json');

/** The last check by hand that matched, or null. */
export function readManualCheck(file = MANUAL_CHECK) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** When the app last matched godfat: today if it does, else the newest of the last daily and the last manual check. */
export function lastOkOf(result, checkedAt, previous, manual) {
  if (result === 'ok') return checkedAt;
  const known = [previous?.lastOk, manual?.checkedAt].filter((iso) => iso && !Number.isNaN(Date.parse(iso)));
  if (!known.length) return null;
  return known.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}
