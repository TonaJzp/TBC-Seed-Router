// Daily check of the app against bc.godfat.org: for a random seed, every
// upcoming banner and everything godfat draws in its table (cats, legend
// colours, re-rolls of duplicates, guaranteed and re-rolled guaranteed draws,
// where each one leads) plus the banner list and dates, compared one by one
// with what the app computes from godfat's open data. Nothing is assumed: any
// difference is reported.
//
//   node scripts/verify-godfat.js [--seed N] [--rolls 300] [--previous <status.json URL>] [--manual]
//
// Writes public/data/status.json (shown by the site) and
// .cache/verify-report.json (used by the notifier). With --manual (the check
// by hand, see lib/manual-check.js) a full match is also recorded in
// checks/manual-check.json. Exit code: 0 everything matches, 1 differences
// found, 2 godfat could not be read.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildEvents } from '../public/core/gacha.js';
import { Simulator } from '../public/core/simulator.js';
import { parseEventList, parseTable, organize, pageUrl, fetchDocument } from './lib/godfat-html.js';
import { USER_AGENT } from './lib/identity.js';
import { MANUAL_CHECK, readManualCheck, lastOkOf } from './lib/manual-check.js';
import { Differences, compareList, trackPending, compareBanner, compareEdgeReroll, aboveOf } from './lib/compare.js';
import { godfatLink, GODFAT_MAX_ROWS } from '../public/core/godfat-link.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data', 'gacha.json');
const STATUS = path.join(ROOT, 'public', 'data', 'status.json');
const REPORT = path.join(ROOT, '.cache', 'verify-report.json');
const PAUSE_MS = 1500; // between godfat pages: one visitor's pace

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const seed = Number(arg('--seed')) || 1 + Math.floor(Math.random() * 0xfffffffe);
  const rolls = Number(arg('--rolls')) || 300;
  const today = new Date().toISOString().slice(0, 10);
  const previous = await loadPrevious(arg('--previous'));
  const diff = new Differences();
  let banners = 0;
  let cells = 0;
  let result;
  let error = null;
  let pending = [];

  try {
    const home = await fetchDocument(pageUrl(seed), { userAgent: USER_AGENT });
    const webEvents = parseEventList(home);
    if (!webEvents) throw new Error('la página de godfat no tiene la lista de banners (¿ha cambiado su diseño?)');
    pending = trackPending(compareList(diff, data, webEvents, today), previous?.pending, today);

    const ours = new Map(data.events.map((e) => [e.id, e]));
    const planned = webEvents.map((w) => ours.get(w.id)).filter((e) => e && !e.ticket);
    const events = buildEvents(data, planned, seed, rolls);
    const sim = new Simulator(seed, events, rolls);
    for (const ev of events) {
      await sleep(PAUSE_MS);
      // Advanced highlighting keeps the score colour of exclusive cats visible.
      const page = pageUrl(seed, { event: ev.id, count: String(rolls), highlighting: 'advanced' });
      const doc = await fetchDocument(page, { userAgent: USER_AGENT });
      const table = parseTable(doc);
      if (!table.cells.length) throw new Error(`godfat no mostró la tabla del banner «${ev.name}» (¿ha cambiado su diseño?)`);
      const edges = [];
      cells += compareBanner(diff, organize({ id: ev.id }, [{ offset: 0, table }]), ev, sim, rolls, edges);
      if (edges.length) {
        // Re-rolls whose next roll falls beyond godfat's table: it does not draw
        // them there, so each one is checked on the table godfat opens at the
        // cell above it, computed here with rows to spare.
        const [wide] = buildEvents(data, [ours.get(ev.id)], seed, rolls + 20);
        for (const key of edges) {
          await sleep(PAUSE_MS);
          const link = new URL(godfatLink({ seed, eventId: ev.id, key: aboveOf(key), untilRow: GODFAT_MAX_ROWS + 1 }).url);
          link.hash = '';
          link.searchParams.set('highlighting', 'advanced');
          const edgeDoc = await fetchDocument(link.href, { userAgent: USER_AGENT });
          cells += compareEdgeReroll(diff, organize({ id: ev.id }, [{ offset: 0, table: parseTable(edgeDoc) }]), ev, key, wide);
        }
      }
      banners++;
    }
    result = diff.list.length ? 'mismatch' : 'ok';
  } catch (err) {
    result = 'unreachable';
    error = err.message;
  }

  const checkedAt = new Date().toISOString();
  const status = {
    checkedAt,
    result,
    seed,
    rolls,
    banners,
    cells,
    dataCommit: data.source.commit,
    lastOk: lastOkOf(result, checkedAt, previous, readManualCheck()),
    problems: diff.list.map((d) => ({ kind: d.kind, count: d.count })),
    // Banners godfat lists and its open data does not have yet (the site says so).
    pending,
  };
  fs.writeFileSync(STATUS, JSON.stringify(status));
  if (process.argv.includes('--manual') && result === 'ok') {
    fs.mkdirSync(path.dirname(MANUAL_CHECK), { recursive: true });
    const record = { checkedAt, seed, rolls, banners, cells, dataCommit: data.source.commit };
    fs.writeFileSync(MANUAL_CHECK, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`Comprobación manual guardada en ${path.relative(ROOT, MANUAL_CHECK)}: súbela a main para que cuente.`);
  }
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, JSON.stringify({ ...status, error, differences: diff.list }, null, 2));

  if (pending.length) {
    console.log(`Banners que godfat muestra y sus datos abiertos aún no tienen (${pending.length}):`);
    for (const p of pending) console.log(`  ${p.id} «${p.name}», desde el ${p.start} (pendiente desde el ${p.since})`);
  }
  if (result === 'ok') console.log(`Todo coincide: semilla ${seed}, ${banners} banners, ${cells} casillas comparadas con bc.godfat.org.`);
  else if (result === 'unreachable') console.error(`No se pudo verificar contra godfat: ${error}`);
  else {
    console.error(`Diferencias con bc.godfat.org (semilla ${seed}):`);
    for (const d of diff.list) console.error(`  ${d.kind}: ${d.count}\n    ${d.examples.join('\n    ')}`);
  }
  process.exitCode = { ok: 0, mismatch: 1, unreachable: 2 }[result];
}

/** The status published by the previous run, to remember the last successful check. */
async function loadPrevious(url) {
  try {
    if (url) return await (await fetch(url, { headers: { 'User-Agent': USER_AGENT } })).json();
    return JSON.parse(fs.readFileSync(STATUS, 'utf8'));
  } catch {
    return null;
  }
}

main();
