// The daily pipeline: reading godfat's pages, checking godfat's data file,
// the wiki icons and the notifications to the owner.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseHTML } from 'linkedom';
import { parseEventList, parseTable, organize } from '../scripts/lib/godfat-html.js';
import { transform, eventHours } from '../scripts/lib/godfat-data.js';
import { buildIcons, missingIcons, iconUrls } from '../scripts/lib/wiki-icons.js';
import { findProblems, signature } from '../scripts/notify.js';
import { Differences, compareList, trackPending } from '../scripts/lib/compare.js';
import { lastOkOf } from '../scripts/lib/manual-check.js';

const fixtureHtml = fs.readFileSync(new URL('./fixtures/godfat-table.html', import.meta.url), 'utf8');

// --- godfat pages ----------------------------------------------------------------

test('godfat pages are read without a browser: cells, re-rolls, guaranteed, pools and banner list', () => {
  const { document } = parseHTML(fixtureHtml);
  const table = parseTable(document);
  const ev = organize({ id: 'x' }, [{ offset: 0, table }]);
  assert.ok(Object.keys(ev.raw).length >= 40);
  assert.ok(Object.keys(ev.guaranteed).length > 0);
  assert.ok(Object.keys(ev.alt).length > 0);
  assert.ok(ev.pools.rare.length > 10 && ev.pools.uber.length > 0);
  assert.equal(ev.raw['1A'].name, 'Mer-Cat');
  assert.ok(Object.values(ev.guaranteed).every((g) => /^\d+[AB]$/.test(g.dest)));
  const list = parseEventList(document);
  assert.equal(list.length, 18);
  assert.deepEqual(list[0], {
    id: '2026-07-24_1063',
    label: list[0].label,
    start: '2026-07-24',
    end: '2026-10-16',
    name: 'Get an Uber Rare Cat!! 100% Uber drop Rate in the PLATINUM CAPSULES!',
  });
});

test('the score colour is read as godfat computes it, also under an exclusive cat', () => {
  // Class pairs from a real page with highlighting=advanced.
  const cell = (key, classes) =>
    `<td class="position cat pick ${classes}" onclick="pick('${key}')"><span><a href="/?seed=1" title="x">Cat ${key}</a> <a href="/cats/${key.length}">i</a></span></td>`;
  const { document } = parseHTML(`<table><tr>
    ${cell('1A', 'minor_legend_fest major_exclusive')}
    ${cell('2A', 'major_legend_fest minor_uber')}
    ${cell('3A', 'major_uber_fest minor_uber')}
    ${cell('4A', 'minor_exclusive major_exclusive')}
    ${cell('5A', 'major_legend minor_legend')}
  </tr></table>`);
  const colors = Object.fromEntries(parseTable(document).cells.map((c) => [`${c.n}${c.track}`, c.colors]));
  assert.deepEqual(colors, {
    '1A': ['legend_fest'], // an exclusive cat on a lilac score: lilac, as the app says
    '2A': ['legend_fest'], // the minor class is the cat's rarity, not a score colour
    '3A': ['uber_fest'],
    '4A': ['exclusive'], // score colour rare, or hidden (default highlighting): never a legend colour
    '5A': ['legend'],
  });
});

test('cells are read in the markup godfat uses since 2026-11: pick(key, event)', () => {
  // A cell copied from bc.godfat.org/tracks on 2026-11-25 (title shortened), plus a re-roll and a guaranteed one.
  const cell = (key, extra = '') =>
    `<td rowspan="1" class="position cat pick minor_supa major_supa" onclick="pick('${key}', event)"> <span><a href="//bc.godfat.org/tracks?seed=2297487059&last=62&highlighting=advanced&count=300" title="*Sushi Cat | Fried Shrimp Cat">Sushi Cat</a> <a href="//bc.godfat.org/cats/62?seed=1532886853&highlighting=advanced&count=300">🐾</a></span>${extra} </td>`;
  const { document } = parseHTML(`<table><tr>${cell('1A')}${cell('3BR', ' -> 5A')}${cell('4AG', ' -> 15B')}</tr></table>`);
  const ev = organize({ id: 'x' }, [{ offset: 0, table: parseTable(document) }]);
  assert.deepEqual(ev.raw['1A'], { id: 62, name: 'Sushi Cat', dest: null, colors: ['supa'] });
  assert.equal(ev.alt['3B'].dest, '5A');
  assert.equal(ev.guaranteed['4A'].dest, '15B');
});

test('a godfat page without the expected parts is noticed, not misread', () => {
  const { document } = parseHTML('<html><body><p>Mantenimiento</p></body></html>');
  assert.equal(parseEventList(document), null);
  assert.equal(parseTable(document).cells.length, 0);
});

// --- godfat's data file ------------------------------------------------------------

const yamlLike = () => ({
  cats: {
    1: { name: ['Cat', 'Macho Cat'], rarity: 0 },
    10: { name: ['Rare A'], rarity: 2 },
    11: { name: ['Rare B'], rarity: 2 },
    20: { name: ['Super A'], rarity: 3 },
    30: { name: ['Uber A'], rarity: 4 },
    31: { name: ['Uber Never In Gacha'], rarity: 4 },
    40: { name: ['Legend A'], rarity: 5 },
  },
  gacha: {
    100: { cats: [10, 11, 20, 30, 40], series_id: 1 },
    101: { cats: [30, 40], series_id: 2 },
  },
  // In date order, like godfat's file.
  events: {
    '2026-09-01_100': { start_on: '2026-09-01', end_on: '2026-09-03', name: 'Old', id: 100, rare: 6970, supa: 2500, uber: 500 },
    '2026-10-01_100': { start_on: '2026-10-01', end_on: '2026-10-20', name: 'A', id: 100, rare: 6970, supa: 2500, uber: 500, legend: 30 },
    '2026-10-05_101': { start_on: '2026-10-05', end_on: '2030-01-01', name: 'Plat', id: 101, rare: 0, supa: 0, uber: 10000, platinum: 'platinum' },
    '2026-10-10_100': { start_on: '2026-10-10', end_on: '2026-10-25', name: 'A again', id: 100, rare: 6970, supa: 2500, uber: 500, guaranteed: true },
  },
});

// The game's event file (gatya.tsv) for the same banners: date, hour, end
// date, end hour, ..., type 1 (rare gacha), pool 1, then the 15 pool fields.
const tsvRow = (start, startHour, end, endHour, id) =>
  [start, startHour, end, endHour, 150600, 999999, 0, 0, 1, 1, id, 0, 0, 0, 0, 0, 6970, 0, 2500, 0, 500, 0, 30, 0, 'x'].join('\t');
const tsvLike = () =>
  ['[start]', tsvRow('20260901', '1100', '20260903', '1100', 100), tsvRow('20261001', '1100', '20261020', '1100', 100),
    tsvRow('20261005', '1100', '20300101', '1100', 101), tsvRow('20261010', '1200', '20261025', '1100', 100),
    // Other kinds of rows are ignored.
    ['20261001', '1100', '20261030', '000', 150600, 999999, 0, 0, 4, 1, 55, 0].join('\t'), '[end]'].join('\r\n');

test('the hours of the banners are read from the game\'s event file', () => {
  const hours = eventHours(tsvLike());
  assert.equal(hours.size, 4);
  assert.deepEqual(hours.get('2026-10-10_100'), { start: '12:00', end: '11:00', endDate: '2026-10-25' });
});

// 2026-11-25: the newest file (20261228.tsv) no longer listed the banners that
// started on 2026-11-20 and were still running; 20261127.tsv did.
test('several event files are read together, oldest first: a banner missing from the newest is still found', () => {
  const older = ['[start]', tsvRow('20261120', '1100', '20261127', '1100', 200), tsvRow('20261201', '1100', '20261210', '1100', 201), '[end]'].join('\r\n');
  const newest = ['[start]', tsvRow('20261201', '1200', '20261212', '1100', 201), '[end]'].join('\r\n');
  const hours = eventHours(older, newest);
  assert.deepEqual(hours.get('2026-11-20_200'), { start: '11:00', end: '11:00', endDate: '2026-11-27' });
  assert.deepEqual(hours.get('2026-12-01_201'), { start: '12:00', end: '11:00', endDate: '2026-12-12' }, 'the newest file wins');
});

test('the data file becomes compact banner data, with godfat\'s end dates', () => {
  const { data, errors, warnings } = transform(yamlLike(), { today: '2026-10-08', hours: eventHours(tsvLike()) });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.deepEqual(data.events.map((e) => e.id), ['2026-10-01_100', '2026-10-05_101', '2026-10-10_100'], 'past banners dropped');
  const first = data.events[0];
  assert.equal(first.end, '2026-10-10', 'a banner ends when the next one of its series starts');
  assert.equal(first.endTime, '12:00', '...at the hour that one starts');
  assert.deepEqual([data.events[2].startTime, data.events[2].endTime], ['12:00', '11:00']);
  assert.deepEqual([data.events[1].startTime, data.events[1].endTime], ['11:00', '11:00']);
  assert.equal(data.events[1].ticket, 'platinum');
  assert.equal(data.events[2].guaranteed, 11);
  assert.ok(data.cats[1] && data.cats[30], 'every cat of the gacha and the Normal/Special ones');
  assert.equal(data.cats[30].gacha, undefined);
});

test('gacha-rarity cats never in an English gacha come in as not rollable, with how to get them', () => {
  const raw = yamlLike();
  raw.cats[32] = { name: ['Uber Renamed'], rarity: 4 };
  raw.cats[33] = { name: ['Uber Without Text'], rarity: 4 };
  raw.cats[34] = { name: ['734_1'], rarity: 4 };
  raw.cats[35] = { name: ['ネコチーター'], rarity: 4 };
  const howToGet = {
    31: { name: 'Uber Never In Gacha', how: 'Se regala al comprar la tirada de 11.' },
    32: { name: 'Another Uber', how: 'Texto de otro gato.' },
  };
  const { data, warnings, notes } = transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()), howToGet });
  assert.deepEqual(warnings, []);
  assert.deepEqual(data.cats[31], { names: ['Uber Never In Gacha'], rarity: 4, gacha: false, how: 'Se regala al comprar la tirada de 11.' });
  // A text saved for another cat is never shown: the id may have changed hands.
  assert.deepEqual(data.cats[32], { names: ['Uber Renamed'], rarity: 4, gacha: false, how: null });
  assert.deepEqual(data.cats[33], { names: ['Uber Without Text'], rarity: 4, gacha: false, how: null });
  assert.ok(notes.some((n) => n.includes('Uber Renamed') && n.includes('Another Uber')));
  assert.ok(notes.some((n) => n.includes('Uber Without Text')));
  // Without an English name the cat is not out in the English game yet.
  assert.ok(!data.cats[34] && !data.cats[35]);
});

test('the saved reasons name the same cats as godfat', () => {
  const howToGet = JSON.parse(fs.readFileSync(new URL('../scripts/data/how-to-get.json', import.meta.url), 'utf8'));
  for (const [id, entry] of Object.entries(howToGet)) {
    assert.ok(/^\d+$/.test(id), id);
    assert.ok(entry.name && /[A-Za-z]/.test(entry.name), id);
    assert.ok(/^\S.*\.$/.test(entry.how) && entry.how.length < 160, `${id}: ${entry.how}`);
  }
});

test('anything unexpected in the data file is reported, never guessed', () => {
  const check = (mutate) => {
    const raw = yamlLike();
    mutate(raw);
    return transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()) });
  };
  // A banner the app cannot read is left out, said why, and the rest is kept.
  const leftOut = (result, id, reason) => {
    assert.deepEqual(result.errors, []);
    assert.ok(!result.data.events.some((e) => e.id === id), `${id} left out`);
    assert.match(result.data.skipped.find((s) => s.id === id)?.reason || '', reason);
    assert.match(result.warnings.join(), new RegExp(`${id}.*se ha dejado fuera`));
  };
  assert.match(check((r) => (r.events['2026-10-01_100'].new_mechanic = 1)).warnings.join(), /campos nuevos.*new_mechanic/);
  leftOut(check((r) => (r.events['2026-10-01_100'].rare = 9000)), '2026-10-01_100', /probabilidades no válidas/);
  assert.match(check((r) => (r.events['2026-10-01_100'].legend = 60)).warnings.join(), /no cuadra/);
  leftOut(check((r) => (r.events['2026-10-10_100'].step_up = true)), '2026-10-10_100', /garantizado y step-up/);
  leftOut(check((r) => (r.events['2026-10-01_100'].start_on = '2026-13-01')), '2026-10-01_100', /fechas no válidas/);
  assert.match(check((r) => (r.events['2026-10-05_101'].platinum = 'diamond')).warnings.join(), /ticket desconocido/);
  // A broken list of cats takes out both banners of that gacha: 2 of 3, too many.
  assert.match(check((r) => r.gacha[100].cats.push(999)).errors.join(), /más de la mitad.*faltan o no son de gacha.*999/s);
  assert.match(check((r) => delete r.gacha).errors.join(), /no tiene las secciones/);
  // Hours: a missing one is a note (11:00, the usual hour, changes no result);
  // an end date not matching the event file is a warning.
  const noFile = transform(yamlLike(), { today: '2026-10-08', hours: null });
  assert.match(noFile.notes.join(), /No se ha podido leer la hora de los banners/);
  assert.deepEqual(noFile.warnings, []);
  assert.ok(noFile.data.events.every((e) => e.startTime === '11:00' && e.endTime === '11:00'));
  const partial = eventHours(tsvLike());
  partial.delete('2026-10-05_101');
  const noHour = transform(yamlLike(), { today: '2026-10-08', hours: partial });
  assert.match(noHour.notes.join(), /Banner 2026-10-05_101: no se encuentra su hora de inicio/);
  assert.deepEqual(noHour.warnings, []);
  assert.match(check((r) => (r.events['2026-10-10_100'].end_on = '2026-10-26')).warnings.join(), /2026-10-10_100: la fecha de fin no coincide/);
  const stale = transform(yamlLike(), { today: '2026-10-24', hours: eventHours(tsvLike()) });
  assert.match(stale.warnings.join(), /No hay banners anunciados/);
});

// Deep audit, finding 4: one broken banner used to stop the whole update, so
// the site kept old data and missed every new banner.
test('one banner the app cannot read does not hold back the others', () => {
  const raw = yamlLike();
  raw.events['2026-10-10_100'].rare = -1;
  const { data, errors, warnings } = transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()) });
  assert.deepEqual(errors, [], 'the data is published');
  assert.deepEqual(data.events.map((e) => e.id), ['2026-10-01_100', '2026-10-05_101']);
  assert.deepEqual(data.skipped, [{ id: '2026-10-10_100', name: 'A again', start: '2026-10-10', end: '2026-10-25', reason: 'probabilidades no válidas (rare -1, supa 2500, uber 500)' }]);
  assert.match(warnings.join(), /Banner 2026-10-10_100: probabilidades no válidas.*se ha dejado fuera de la app/);
});

test('when most banners cannot be read, nothing is published: godfat may have changed its format', () => {
  const raw = yamlLike();
  for (const e of Object.values(raw.events)) delete e.name;
  const { errors } = transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()) });
  assert.match(errors.join('\n'), /Ningún banner se ha podido leer/);
  assert.match(errors.join('\n'), /falta el id o el nombre/);
});

// --- Wiki icons ----------------------------------------------------------------------

test('wiki icons are read from its file server, at the MD5 path of "<unit>_1.png" (unit = godfat id - 1)', () => {
  // Real URLs given by the wiki's API.
  assert.deepEqual(iconUrls(1), {
    thumb: 'https://static.wikitide.net/battlecatswiki/thumb/9/94/000_1.png/64px-000_1.png',
    original: 'https://static.wikitide.net/battlecatswiki/9/94/000_1.png',
  });
  assert.equal(iconUrls(730).original, 'https://static.wikitide.net/battlecatswiki/2/24/729_1.png');
});

const png = () => new Response(Buffer.from('PNG'), { headers: { 'content-type': 'image/png' } });
const html = (status) => new Response('<html>', { status, headers: { 'content-type': 'text/html' } });

test('icons are downloaded once, cached, and the cache is used if the wiki is down', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  const cacheDir = path.join(dir, 'cache');
  const outDir = path.join(dir, 'out');
  const calls = [];
  const wiki = async (url) => {
    calls.push(url);
    if (url === iconUrls(851).thumb) return png();
    if (url === iconUrls(730).thumb) return html(400); // small image: no thumbnail
    if (url === iconUrls(730).original) return png();
    return html(404); // 1000: no such file
  };
  try {
    const first = await buildIcons([730, 851, 1000], { cacheDir, outDir, userAgent: 'test', fetchImpl: wiki });
    assert.deepEqual(first.icons, [730, 851]);
    assert.deepEqual(first.warnings, ['La wiki no tiene el icono de 1 gatos (1000).']);
    assert.equal(first.wikiError, null, 'a file the wiki does not have is not a failure');
    assert.ok(fs.existsSync(path.join(outDir, '851.png')) && fs.existsSync(path.join(outDir, '730.png')));
    const before = calls.length;
    const down = async () => {
      throw new Error('sin conexión');
    };
    const second = await buildIcons([730, 851, 1000], { cacheDir, outDir, userAgent: 'test', fetchImpl: down });
    assert.deepEqual(second.icons, [730, 851], 'cached icons still published');
    assert.match(second.warnings.join(), /se publican los que ya había/);
    assert.equal(second.wikiError, 'sin conexión');
    assert.equal(calls.length, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('icons already published are reused, and the wiki is only asked for the rest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));
  const cacheDir = path.join(dir, 'cache');
  const outDir = path.join(dir, 'out');
  const site = 'https://owner.github.io/repo/';
  const asked = [];
  const fetchImpl = async (url) => {
    url = String(url);
    if (url === `${site}data/gacha.json`) return Response.json({ icons: [851, 852, 853] });
    if (url === `${site}icons/851.png` || url === `${site}icons/852.png`) return png();
    if (url === `${site}icons/853.png`) return html(404);
    asked.push(url);
    return html(403); // the wiki refuses the build server
  };
  try {
    const r = await buildIcons([851, 852, 853, 854], { cacheDir, outDir, userAgent: 'test', siteUrl: site, fetchImpl });
    assert.deepEqual(r.icons, [851, 852], 'published icons kept even though the wiki refuses');
    assert.match(r.wikiError, /^HTTP 403/);
    assert.match(r.warnings.join(), /1 iconos de la web publicada no se pudieron copiar/);
    assert.deepEqual(asked, [iconUrls(853).thumb], 'a refusing wiki is asked once, not once per icon');
    assert.ok(fs.existsSync(path.join(cacheDir, '852.png')), 'published icons go to the cache too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing icons need the owner if the wiki failed, or if their banner has started', () => {
  const data = {
    events: [
      { id: 'now', gacha: 100, start: '2026-10-01' },
      { id: 'later', gacha: 101, start: '2026-10-20' },
    ],
    gacha: { 100: [10, 11], 101: [11, 12] },
    cats: { 10: { names: ['Ten'] }, 11: { names: ['Eleven'] }, 12: { names: ['Twelve'] } },
    icons: [10],
  };
  assert.deepEqual(missingIcons(data, '2026-10-09', null).map((c) => c.id), [11], 'an upcoming cat may get its icon later');
  assert.match(missingIcons(data, '2026-10-09', null)[0].reason, /la wiki no tiene su icono/);
  const failed = missingIcons(data, '2026-10-09', 'HTTP 403');
  assert.deepEqual(failed.map((c) => c.id), [11, 12]);
  assert.match(failed[0].reason, /la wiki no respondió \(HTTP 403\)/);
  assert.deepEqual(missingIcons({ ...data, icons: [10, 11, 12] }, '2026-10-09', 'HTTP 403'), []);
});

// --- Notifications ---------------------------------------------------------------------

const ok = { BUILD_OUTCOME: 'success', DEPLOY_OUTCOME: 'success' };
const now = new Date('2026-10-10T06:00:00Z');

test('nothing to report when the data is fine and matches godfat', () => {
  const verify = { result: 'ok', lastOk: '2026-10-10T05:30:00Z', differences: [] };
  assert.deepEqual(findProblems(ok, { ok: true, warnings: [] }, verify, now), []);
});

test('every kind of problem is reported to the owner', () => {
  const build = { ok: true, warnings: ['Banner X: campos nuevos'] };
  const mismatch = { result: 'mismatch', seed: 5, banners: 3, rolls: 300, differences: [{ kind: 'Gato distinto en una casilla', count: 2, examples: ['a', 'b'] }] };
  const report = findProblems(ok, build, mismatch, now).join('\n');
  assert.match(report, /Avisos en los datos/);
  assert.match(report, /no coincide con bc\.godfat\.org/);
  assert.match(report, /Gato distinto en una casilla/);

  const failed = findProblems({ BUILD_OUTCOME: 'failure' }, { ok: false, errors: ['formato inesperado'] }, null, now).join();
  assert.match(failed, /No se han podido actualizar los datos.*formato inesperado/s);

  const deploy = findProblems({ ...ok, DEPLOY_OUTCOME: 'failure' }, { ok: true, warnings: [] }, { result: 'ok', lastOk: now.toISOString(), differences: [] }, now);
  assert.match(deploy.join(), /No se ha podido publicar/);

  const tests = findProblems({ TESTS_OUTCOME: 'failure', BUILD_OUTCOME: 'skipped' }, null, null, now);
  assert.equal(tests.length, 1, 'a failing test explains the rest, without follow-up noise');
  assert.match(tests[0], /Han fallado los tests/);
});

// The owner's rule (2026-11-25): an email only when the tool's results are at
// risk, or when a hiccup has not fixed itself in days.
test('what does not change any result never notifies: missing icons', () => {
  const iconsMissing = Array.from({ length: 12 }, (_, i) => ({ id: 900 + i, name: `Cat ${i}`, reason: 'la wiki no respondió (HTTP 403)' }));
  assert.deepEqual(findProblems(ok, { ok: true, warnings: [], notes: ['x'], iconsMissing }, { result: 'ok', lastOk: now.toISOString(), differences: [] }, now), []);
});

test('a failed download or deploy keeps correct data online: reported only once the site is days behind', () => {
  const fine = { result: 'ok', lastOk: now.toISOString(), differences: [] };
  const yesterday = { checkedAt: '2026-10-09T05:40:00Z' };
  const longAgo = { checkedAt: '2026-10-07T05:40:00Z' };
  const noData = { ok: false, errors: ['fetch failed'] };
  assert.deepEqual(findProblems({ BUILD_OUTCOME: 'failure' }, noData, null, now, yesterday), []);
  assert.match(findProblems({ BUILD_OUTCOME: 'failure' }, noData, null, now, longAgo).join(), /No se han podido actualizar.*del 2026-10-07.*fetch failed/s);
  assert.deepEqual(findProblems({ ...ok, DEPLOY_OUTCOME: 'failure' }, { ok: true, warnings: [] }, fine, now, yesterday), []);
  assert.match(findProblems({ ...ok, DEPLOY_OUTCOME: 'failure' }, { ok: true, warnings: [] }, fine, now, longAgo).join(), /No se ha podido publicar.*del 2026-10-07/s);
  // What puts the results at risk is never delayed.
  const mismatch = { result: 'mismatch', seed: 5, banners: 3, rolls: 300, differences: [{ kind: 'Gato distinto en una casilla', count: 1, examples: ['a'] }] };
  assert.match(findProblems(ok, { ok: true, warnings: [] }, mismatch, now, yesterday).join(), /no coincide/);
});

test('the same problem on another day, with another seed, is not a new email', () => {
  const day = (seed) => findProblems(ok, { ok: true, warnings: [] }, { result: 'mismatch', seed, banners: 3, rolls: 300, differences: [{ kind: 'Gato distinto en una casilla', count: seed, examples: [`ex ${seed}`] }] }, now);
  assert.equal(signature(day(5)), signature(day(77)));
  const withTests = findProblems({ TESTS_OUTCOME: 'failure' }, null, null, now);
  assert.notEqual(signature(day(5)), signature(withTests), 'a new kind of problem is');
});

// Since 2026-12-06 godfat blocks GitHub's runners (HTTP 403): the check is
// done by hand every 15 days, and the email on day 16 is the reminder.
test('godfat unreachable is tolerated while the manual check is in date; after 15 days, it is reported', () => {
  const recent = { result: 'unreachable', lastOk: '2026-09-25T07:00:00Z', error: 'HTTP 403' };
  assert.deepEqual(findProblems(ok, { ok: true, warnings: [] }, recent, now), []);
  const old = { result: 'unreachable', lastOk: '2026-09-23T05:00:00Z', error: 'HTTP 403' };
  const report = findProblems(ok, { ok: true, warnings: [] }, old, now).join();
  assert.match(report, /No se puede comprobar.*2026-09-23.*HTTP 403/s);
  assert.match(report, /comprobación manual/);
  assert.match(findProblems(ok, { ok: true, warnings: [] }, null, now).join(), /no llegó a ejecutarse/);
});

test('the last correct check is the newest one, from the daily run or by hand', () => {
  const at = '2026-12-08T19:00:00.000Z';
  const manual = { checkedAt: '2026-12-01T10:00:00.000Z' };
  assert.equal(lastOkOf('ok', at, { lastOk: '2026-11-30T00:00:00Z' }, manual), at);
  assert.equal(lastOkOf('unreachable', at, { lastOk: '2026-11-30T00:00:00Z' }, manual), manual.checkedAt);
  assert.equal(lastOkOf('unreachable', at, { lastOk: '2026-12-05T14:31:04.042Z' }, manual), '2026-12-05T14:31:04.042Z');
  assert.equal(lastOkOf('unreachable', at, null, manual), manual.checkedAt);
  assert.equal(lastOkOf('unreachable', at, { lastOk: '2026-12-05T14:31:04.042Z' }, null), '2026-12-05T14:31:04.042Z');
  assert.equal(lastOkOf('unreachable', at, null, null), null);
  // A mismatch has its own notice on the site; lastOk still says when it last matched.
  assert.equal(lastOkOf('mismatch', at, { lastOk: '2026-12-05T14:31:04.042Z' }, { checkedAt: '2026-12-07T00:00:00Z' }), '2026-12-07T00:00:00Z');
});

// The real case of 2026-10-16: godfat's page listed banners its open data
// only got 7 hours later. Nothing computed was different.
const webBanner = (id, start, end, name = `Banner ${id}`) => ({ id, start, end, name, label: `${start} ~ ${end}: ${name}` });
const dataBanner = (id, start, end, name = `Banner ${id}`) => ({ id, start, end, name });

test('a banner godfat lists before its open data has it is pending, not a difference', () => {
  const data = { events: [dataBanner('2026-10-15_1', '2026-10-15', '2026-10-22')] };
  const web = [webBanner('2026-10-15_1', '2026-10-15', '2026-10-22'), webBanner('2026-10-20_1004', '2026-10-20', '2026-10-27', 'Komori')];
  const diff = new Differences();
  const pending = compareList(diff, data, web, '2026-10-16');
  assert.deepEqual(diff.list, [], 'not a difference');
  assert.deepEqual(pending, [{ id: '2026-10-20_1004', name: 'Komori', start: '2026-10-20', end: '2026-10-27' }]);

  // Real differences in the list are still differences.
  const moved = new Differences();
  compareList(moved, data, [webBanner('2026-10-15_1', '2026-10-15', '2026-10-23')], '2026-10-16');
  assert.deepEqual(moved.list.map((d) => d.kind), ['Fechas distintas']);
  const gone = new Differences();
  assert.deepEqual(compareList(gone, data, [], '2026-10-16'), []);
  assert.deepEqual(gone.list.map((d) => d.kind), ['Banner de los datos que la web de godfat no muestra']);
});

// 2026-11-25: the data said «units!  With» and godfat's page, HTML, shows one space.
test('a banner name differing only in spaces is the same name; other changes are not', () => {
  const name = 'Capsules featuring Colossus Slayer units!  With Increasing Capsules!';
  const data = { events: [dataBanner('2026-12-11_772', '2026-12-11', '2026-12-14', name)] };
  const same = new Differences();
  compareList(same, data, [webBanner('2026-12-11_772', '2026-12-11', '2026-12-14', name.replace(/\s+/g, ' '))], '2026-11-25');
  assert.deepEqual(same.list, []);
  const renamed = new Differences();
  compareList(renamed, data, [webBanner('2026-12-11_772', '2026-12-11', '2026-12-14', 'Other name')], '2026-11-25');
  assert.deepEqual(renamed.list.map((d) => d.kind), ['Nombre de banner distinto']);
});

// 2026-11-26: godfat's page started marking each banner [P] Platinum, [L] Legend or
// [G] gacha; its open data did not change.
test("godfat's [P]/[L]/[G] mark before a banner name is not a different name", () => {
  const data = {
    events: [
      dataBanner('2026-11-27_1067', '2026-11-27', '2026-12-04', 'Akane Tounji added!'),
      dataBanner('2026-11-27_1087', '2026-11-27', '2026-12-04', 'PLATINUM CAPSULES!'),
      dataBanner('2026-10-16_1072', '2026-10-16', '2030-01-01', 'Legend Capsules!'),
    ],
  };
  const web = (names) => data.events.map((e, i) => webBanner(e.id, e.start, e.end, names[i]));
  const marked = new Differences();
  compareList(marked, data, web(['[G] Akane Tounji added!', '[P] PLATINUM CAPSULES!', '[L] Legend Capsules!']), '2026-11-30');
  assert.deepEqual(marked.list, []);
  const renamed = new Differences();
  compareList(renamed, data, web(['[G] Other name', '[P] PLATINUM CAPSULES!', 'Legend Capsules! [L]']), '2026-11-30');
  assert.deepEqual(renamed.list.map((d) => [d.kind, d.count]), [['Nombre de banner distinto', 2]]);
});

// 2026-12-01: godfat's open data gave each gacha a series name (gacha.N.name)
// and the page shows it before the banner's own: "[P] Platinum Capsules - ...".
test("godfat's series name before a banner name is not a different name", () => {
  const data = {
    events: [
      dataBanner('2026-11-30_1021', '2026-11-30', '2026-12-04', 'Raclesa added! Cosmic cuties!'),
      dataBanner('2026-11-27_1087', '2026-11-27', '2026-12-04', 'PLATINUM CAPSULES!'),
      dataBanner('2026-11-27_1067', '2026-11-27', '2026-12-04', 'Akane Tounji added!'),
    ],
  };
  const web = (names) => data.events.map((e, i) => webBanner(e.id, e.start, e.end, names[i]));
  const prefixed = new Differences();
  compareList(prefixed, data, web(['Galaxy Gals - Raclesa added! Cosmic cuties!', '[P] Platinum Capsules - PLATINUM CAPSULES!', 'Akane Tounji added!']), '2026-11-30');
  assert.deepEqual(prefixed.list, []);
  const renamed = new Differences();
  compareList(renamed, data, web(['Galaxy Gals - Other name', 'Platinum Capsules PLATINUM CAPSULES!', '[G] Akane Tounji added! - Extra']), '2026-11-30');
  assert.deepEqual(renamed.list.map((d) => [d.kind, d.count]), [['Nombre de banner distinto', 3]]);
});

// 2026-12-08: the page leaves out the tail the open data adds to some names
// ("Tap banner for info!", "★ With Increasing Capsules!").
test("godfat's page dropping the tail of a banner name is not a different name", () => {
  const data = {
    events: [
      dataBanner('2026-12-09_452', '2026-12-09', '2026-12-16', 'Floating has no hope against the AIR BUSTERS! Tap banner for info!'),
      dataBanner('2026-12-11_772', '2026-12-11', '2026-12-18', 'Capsules featuring Colossus Slayer units!  With Increasing Capsules!'),
    ],
  };
  const web = (names) => data.events.map((e, i) => webBanner(e.id, e.start, e.end, names[i]));
  const shortened = new Differences();
  compareList(shortened, data, web([
    '[S] AIR BUSTERS - Floating has no hope against the AIR BUSTERS!',
    '[S] Colossus Busters - Capsules featuring Colossus Slayer units!',
  ]), '2026-12-08');
  assert.deepEqual(shortened.list, []);
  const renamed = new Differences();
  compareList(renamed, data, web(['[S] AIR BUSTERS - Floating', '[S] Colossus Busters - Capsules featuring Colossus Slayer units! Extra']), '2026-12-08');
  assert.deepEqual(renamed.list.map((d) => [d.kind, d.count]), [['Nombre de banner distinto', 2]]);
});

test('a pending banner keeps the day it was first seen, from one check to the next', () => {
  const komori = { id: '2026-10-20_1004', name: 'Komori', start: '2026-10-20', end: '2026-10-27' };
  const lunos = { id: '2026-10-20_1070', name: 'Lunos', start: '2026-10-20', end: '2026-10-27' };
  const first = trackPending([komori], null, '2026-10-16');
  assert.deepEqual(first, [{ ...komori, since: '2026-10-16' }]);
  const second = trackPending([komori, lunos], first, '2026-10-17');
  assert.deepEqual(second.map((p) => [p.id, p.since]), [[komori.id, '2026-10-16'], [lunos.id, '2026-10-17']]);
  // Once in the data it is no longer pending; if it disappears again, it starts over.
  assert.deepEqual(trackPending([], second, '2026-10-18'), []);
  assert.equal(trackPending([komori], [], '2026-10-19')[0].since, '2026-10-19');
});

test('pending banners reach the owner only if they last 2 days or are about to start', () => {
  const at = new Date('2026-10-16T09:56:00Z');
  const verify = (pending) => ({ result: 'ok', lastOk: at.toISOString(), differences: [], pending });
  const komori = { id: '2026-10-20_1004', name: 'Komori', start: '2026-10-20', end: '2026-10-27', since: '2026-10-16' };
  // 2026-10-16 itself: 4 days before the banner starts, seen today. Nothing to do.
  assert.deepEqual(findProblems(ok, { ok: true, warnings: [] }, verify([komori]), at), []);
  // Still pending the next day: godfat may take a day.
  assert.deepEqual(findProblems(ok, { ok: true, warnings: [] }, verify([komori]), new Date('2026-10-17T12:46:00Z')), []);
  // Two days later it is not a delay any more.
  const late = findProblems(ok, { ok: true, warnings: [] }, verify([komori]), new Date('2026-10-18T05:30:00Z')).join();
  assert.match(late, /Faltan banners que godfat ya muestra.*2026-10-20_1004 «Komori».*desde el 2026-10-16/s);
  // Starting tomorrow (or already started): users plan it now.
  const soon = { ...komori, start: '2026-10-17' };
  assert.match(findProblems(ok, { ok: true, warnings: [] }, verify([soon]), at).join(), /Faltan banners que godfat ya muestra.*empieza el 2026-10-17/s);
  const started = { ...komori, start: '2026-10-15' };
  assert.match(findProblems(ok, { ok: true, warnings: [] }, verify([started]), at).join(), /Faltan banners/);
});

test('a route found not to be the cheapest by the daily exploration reaches the owner, with how to repeat it', () => {
  const verify = { result: 'ok', lastOk: now.toISOString(), differences: [] };
  assert.deepEqual(findProblems({ ...ok, OPTIMALITY_OUTCOME: 'success', OPTIMALITY_SEED: '38883732509' }, { ok: true, warnings: [] }, verify, now), []);
  const found = findProblems({ ...ok, OPTIMALITY_OUTCOME: 'failure', OPTIMALITY_SEED: '38883732509', OPTIMALITY_CASES: '3000' }, { ok: true, warnings: [] }, verify, now).join();
  assert.match(found, /Una ruta no es la más barata.*OPTIMALITY_SEED=38883732509 OPTIMALITY_CASES=3000 node --test test\/optimality\.test\.js/s);
  // Skipped (the tests failed first) is not a finding of its own.
  assert.doesNotMatch(findProblems({ ...ok, OPTIMALITY_OUTCOME: 'skipped' }, { ok: true, warnings: [] }, verify, now).join(), /más barata/);
});

test('a banner is a step-up only when its own data says so, whatever its name', () => {
  // Not every Busters event has the step-up (78 of 118 in godfat's data on 2026-10-13).
  const raw = yamlLike();
  const ev = raw.events['2026-10-01_100'];
  ev.name = 'Metal baddies? No sweat for the METAL BUSTERS!';
  assert.equal(transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()) }).data.events.find((e) => e.id === '2026-10-01_100').guaranteed, 0);
  ev.step_up = true;
  assert.equal(transform(raw, { today: '2026-10-08', hours: eventHours(tsvLike()) }).data.events.find((e) => e.id === '2026-10-01_100').guaranteed, 15);
});
