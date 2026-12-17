import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, makeSim, loadEvents } from './helpers.js';
import { diagnose, explore } from '../public/core/diagnostics.js';
import { optimizeRoutes, prepareContext } from '../public/core/optimizer.js';
import { describeUnavailable } from '../public/core/unavailable.js';
import { matchIds } from '../public/core/planner.js';
import { buildSequence } from '../public/core/rng.js';

const META = { seed: 1234567 };
const someUbers = (n) => {
  const names = new Set();
  for (const ev of makeSim().events) for (const id of ev.pools.uber) names.add(ev.names[id]);
  return [...names].slice(0, n);
};
// Replaces one cell with a made-up cat that appears nowhere else.
const fake = (ev, key, id, name) => {
  ev.raw[key] = { ...ev.raw[key], id, name };
  ev.names[id] = name;
};
const text = (item) => [item.headline, ...item.details, item.fix].join(' ');

test('protected cells never block the way: routes roll over them', () => {
  const targets = someUbers(3);
  const { ctx } = plan(targets, { inventory: { food: 1e5 }, protect: { avoidLegendFest: true } });
  ctx.sim.legendColors.set('2A', new Set(['legend_fest']));
  ctx.sim.legendColors.set('2B', new Set(['legend_fest']));
  const routes = optimizeRoutes(ctx);
  assert.ok(routes.every((r) => r.found && r.complete), 'lilac cells on 2A and 2B do not stop the plan');
  assert.deepEqual(diagnose(ctx, routes, META), []);
});

test('every route lists the legend cells it rolls on, protected or not, with the legendaries available there', () => {
  for (const protect of [{}, { avoidLegend: true, avoidLegendFest: true }]) {
    const { ctx } = plan(someUbers(2), { inventory: { food: 1e5 }, protect });
    ctx.doubleLegend = true; // lilac cells count as legend cells
    ctx.sim.legendColors.set('2A', new Set(['legend_fest']));
    const routes = optimizeRoutes(ctx);
    for (const r of routes) {
      const rolledOn2A = r.steps.some((s) => s.cats.some((c) => c.cell === '2A'));
      const flagged = r.legendCells.find((c) => c.key === '2A');
      assert.equal(!!flagged, rolledOn2A, `${r.label}: 2A flagged iff the route rolls on it`);
      if (flagged) {
        assert.equal(flagged.color, 'lila');
        assert.ok(Array.isArray(flagged.legends));
        assert.ok(flagged.got.name);
      }
    }
  }
});

test('a legendary target counts on its (protected) cell; banners without legendaries give no legend there', () => {
  const sim = makeSim();
  const cells = [...sim.legendColors.keys()];
  const withLegend = cells.map((k) => ({ k, legends: sim.legendsAt(parseInt(k, 10), k.at(-1)) })).find((c) => c.legends.length);
  assert.ok(withLegend, 'fixture has a purple cell that gives a legendary in some banner');
  for (const l of withLegend.legends) {
    const ev = sim.events.find((e) => e.id === l.eventId);
    assert.equal(ev.rarityOf.get(l.id), 'legendary');
  }
  const noLegend = sim.events.filter((e) => !withLegend.legends.some((l) => l.eventId === e.id));
  for (const ev of noLegend) assert.notEqual(ev.rarityOf.get(ev.raw[withLegend.k].id), 'legendary');

  const { ctx, routes } = plan([withLegend.legends[0].name], { inventory: { food: 1e6 }, protect: { avoidLegend: true } });
  assert.ok(routes[0].complete, 'the legendary itself is obtained on the protected cell');
  const cell = routes[0].legendCells.find((c) => c.key === withLegend.k);
  assert.equal(cell.got.rarity, 'legendary');
  assert.deepEqual(diagnose(ctx, routes, META), []);
});

// A made-up non-legendary cat placed on a purple cell of a banner that gives
// no legendary there (as an uber would be), and nowhere else.
function catOnPurpleCell() {
  const events = loadEvents();
  const sim = makeSim(loadEvents());
  const key = [...sim.legendColors.keys()].find((k) => sim.legendColors.get(k).has('legend'));
  // In this banner the purple cell now holds a normal (non-legendary) cat, as in
  // banners without legendaries.
  const ev = events[0];
  fake(ev, key, 990010, 'Gato Morado');
  return { events, key, name: 'Gato Morado' };
}

test('a cat that only appears on protected cells says so and names those cells', () => {
  const { events, key, name } = catOnPurpleCell();
  const free = plan([name], { events: JSON.parse(JSON.stringify(events)), inventory: { food: 1e6 } });
  assert.ok(free.routes[0].complete, 'without protection the route gets it on the purple cell');
  const { ctx, routes } = plan([name], { events, inventory: { food: 1e6 }, protect: { avoidLegend: true } });
  assert.ok(!routes[0].found || !routes[0].complete);
  const [item] = diagnose(ctx, routes, META);
  assert.match(item.headline, /Con la protección de casillas moradas, Gato Morado no se puede conseguir: solo sale en casillas protegidas/);
  assert.ok(text(item).includes(`${key} (morada)`));
  assert.match(text(item), /las rutas pueden pasar por ellas, pero un gato objetivo que salga ahí no cuenta/);
});

test('two targets that exclude each other are reported as a conflict, with where each one is', () => {
  const events = loadEvents();
  const early = events.find((e) => e.end === '2026-10-16');
  const late = events.find((e) => e.start === '2026-10-16');
  fake(early, '8A', 990001, 'Gato Temprano');
  fake(late, '5A', 990002, 'Gato Tardío');
  const { ctx, routes } = plan(['Gato Temprano', 'Gato Tardío'], { events, inventory: { food: 1e6 } });
  const items = diagnose(ctx, routes, META);
  assert.equal(items.length, 1);
  assert.match(items[0].headline, /no se puede conseguir en la misma ruta que/);
  assert.match(text(items[0]), /Gato Temprano solo sale en: .*8A/);
  assert.match(text(items[0]), /Gato Tardío solo sale en: .*5A/);
  assert.match(text(items[0]), /no puede volver a una fila anterior/);
});

test('cells only reachable through banners that start too late are blamed on the dates', () => {
  const events = loadEvents();
  const std = events.find((e) => !e.hasGuaranteed && e.end === '2026-10-16');
  fake(std, '13A', 990003, 'Gato Detrás');
  const { ctx, routes } = plan(['Gato Detrás'], { events, inventory: { food: 1e6 } });
  const [item] = diagnose(ctx, routes, META);
  assert.match(item.headline, /fechas de los banners impiden llegar/);
  assert.match(text(item), /En 11A sale siempre el mismo rare que en 10A/, 'explains the forced track switch');
});

test('a cell no sequence of rolls can reach is explained as such', () => {
  const events = loadEvents();
  fake(events[0], '1B', 990004, 'Gato Imposible'); // every plan starts at 1A
  const { ctx, routes } = plan(['Gato Imposible'], { events, inventory: { food: 1e6 } });
  const [item] = diagnose(ctx, routes, META);
  assert.match(item.headline, /Ninguna combinación de tiros llega/);
  assert.match(text(item), /1B/);
});

test('the explorer covers what the optimizer can reach and records protected cells', () => {
  const sim = makeSim();
  const ctx = prepareContext({
    sim, events: sim.events, targets: [], inventory: { lastCat: 0 }, protect: {}, from: '2026-10-16', to: '2026-10-20',
  });
  const all = explore(ctx, {});
  const blocked = explore(ctx, { avoidLegend: true });
  assert.ok(all.obtained.size > 50);
  assert.ok(all.maxRow > 150);
  assert.ok(blocked.blocked.size > 0, 'protected cells are recorded when they stop a roll');
});

// An explanation may only call something impossible if the search that would
// have found it ran to the end (deep audit, finding 2).
const IMPOSSIBLE = /no se puede conseguir|ninguna combinación|no a la vez que|solo sale en casillas protegidas|impiden llegar/i;

test('when the search was cut, a cat it did not get is not called impossible', () => {
  const { ctx } = plan(someUbers(8), { inventory: { tickets: 0, food: 100000 } });
  const cut = { ...ctx, maxStates: 200 };
  const routes = optimizeRoutes(cut);
  const recommended = routes.find((r) => r.recommended);
  assert.ok(recommended.exhausted, 'fixture: the search is cut');
  const missing = recommended.targets.filter((t) => !t.obtained).map((t) => t.query);
  assert.ok(missing.length > 0, 'fixture: some cat is missing');
  const items = diagnose(cut, routes, META);
  for (const item of items) assert.doesNotMatch(text(item), IMPOSSIBLE, item.headline);
  const told = items.flatMap((i) => i.targets);
  for (const name of missing) assert.ok(told.some((t) => t.includes(name)), `${name} is explained`);
  assert.match(items.map(text).join(' '), /se cortó antes de comprobar/);
});

test('a pair check that was cut is not a conflict', () => {
  const events = loadEvents();
  const early = events.find((e) => e.end === '2026-10-16');
  const late = events.find((e) => e.start === '2026-10-16');
  fake(early, '8A', 990001, 'Gato Temprano');
  fake(late, '5A', 990002, 'Gato Tardío');
  const { ctx, routes } = plan(['Gato Temprano', 'Gato Tardío'], { events, inventory: { food: 1e6 } });
  // The main search ended (it proved the two cannot go together); only the
  // checks done to explain it are cut.
  const items = diagnose({ ...ctx, maxStates: 1 }, routes, META);
  assert.equal(items.length, 1);
  assert.doesNotMatch(text(items[0]), /no se puede conseguir en la misma ruta que/);
  assert.doesNotMatch(text(items[0]), /por separado sí hay ruta/);
  assert.match(text(items[0]), /no se ha podido comprobar/);
});

test('Rare Tickets do not slow down the check of two cats together: it gives the same answer without them', () => {
  const events = loadEvents();
  const early = events.find((e) => e.end === '2026-10-16');
  const late = events.find((e) => e.start === '2026-10-16');
  fake(early, '8A', 990001, 'Gato Temprano');
  fake(late, '5A', 990002, 'Gato Tardío');
  // With 60 tickets each count of tickets left was a state of its own: the
  // check needed ~20 times the states and, past 5000, said it could not tell.
  const items = (tickets) => {
    const { ctx, routes } = plan(['Gato Temprano', 'Gato Tardío'], { events, inventory: { tickets, food: 1e6 } });
    return diagnose({ ...ctx, maxStates: 5000 }, routes, META);
  };
  const withTickets = items(60);
  assert.equal(withTickets.length, 1);
  assert.match(text(withTickets[0]), /no se puede conseguir en la misma ruta que/);
  assert.doesNotMatch(text(withTickets[0]), /no se ha podido comprobar/);
  assert.deepEqual(withTickets, items(0));
});

test('when the reachable cells could not all be explored, no cell is called unreachable', () => {
  const events = loadEvents();
  fake(events[0], '1B', 990004, 'Gato Imposible');
  const { ctx, routes } = plan(['Gato Imposible'], { events, inventory: { food: 1e6 } });
  const items = diagnose({ ...ctx, maxExploreStates: 5 }, routes, META);
  for (const item of items) assert.doesNotMatch(text(item), IMPOSSIBLE, item.headline);
  assert.match(items.map(text).join(' '), /demasiadas combinaciones/);
  assert.match(items.map(text).join(' '), /1B/, 'still says where the cat is');
});

test('a search cut before it found any route says so, and calls nothing impossible', () => {
  const events = loadEvents();
  fake(events[0], '40A', 990005, 'Gato Lejano');
  const { ctx } = plan(['Gato Lejano'], { events, inventory: { food: 1e6 } });
  const cut = { ...ctx, maxStates: 50 };
  const routes = optimizeRoutes(cut);
  assert.ok(routes.length > 0 && routes.every((r) => !r.found), 'fixture: the cut search finds no route');
  assert.ok(routes.every((r) => r.exhausted), 'each route says its search was cut');
  const items = diagnose(cut, routes, META);
  const all = items.map(text).join(' ');
  for (const item of items) assert.doesNotMatch(text(item), IMPOSSIBLE, item.headline);
  assert.doesNotMatch(all, /por separado sí hay ruta|los demás objetivos|La ruta mostrada/);
  assert.match(all, /se cortó/);
  assert.match(all, /40A/, 'still says where the cat is');
  assert.ok(items.some((i) => i.targets.includes('Gato Lejano')), 'the cat is explained');
  // The whole search finds it.
  const whole = optimizeRoutes({ ...ctx });
  assert.ok(whole[0].found && whole[0].complete, 'fixture: a route exists');
});

test('when the search beyond your Cat Food was cut, nothing over budget is ruled out', () => {
  const events = loadEvents();
  fake(events[0], '40A', 990006, 'Gato Caro');
  // No Cat Food: within budget the search ends at once (nothing is affordable);
  // the search beyond the budget is the one that gets cut.
  const { ctx } = plan(['Gato Caro'], { events, inventory: { tickets: 0, food: 0 } });
  const cut = { ...ctx, maxStates: 50 };
  const routes = optimizeRoutes(cut);
  assert.ok(routes.every((r) => !r.found), 'fixture: no route');
  assert.ok(routes.every((r) => r.exhausted), 'the cut search beyond the budget is said');
  assert.ok(routes.every((r) => !/Ningún gato objetivo es alcanzable/.test(r.reason)), 'not called unreachable');
  const items = diagnose(cut, routes, META);
  for (const item of items) assert.doesNotMatch(text(item), IMPOSSIBLE, item.headline);
  assert.doesNotMatch(items.map(text).join(' '), /por separado sí hay ruta/);
  // The whole search finds it, over budget.
  const whole = optimizeRoutes({ ...ctx });
  assert.ok(whole[0].found && whole[0].complete && whole[0].overBudget, 'fixture: a route exists over budget');
});

test('nothing to explain when the recommended route gets every target', () => {
  const { ctx, routes } = plan(someUbers(2), { inventory: { food: 1e6 } });
  assert.ok(routes[0].complete);
  assert.deepEqual(diagnose(ctx, routes, META), []);
});

// --- Targets that can't enter the plan ---------------------------------------

const ENV = (overrides = {}) => ({
  seed: 1,
  input: { from: '2026-10-08', to: '2026-10-12', rolls: 200 },
  start: { n: 1, track: 'A' },
  events: [],
  upcoming: [],
  matchIds,
  tablesFor: () => [],
  ...overrides,
});
const FUMA = { query: 'Fuma Kotaro', reason: 'notInBanners', match: { name: 'Fuma Kotaro', godfatId: 851, aliases: [], inCatalog: true } };

test('a cat outside the date range says which banner has it and how to change the dates', () => {
  const later = { id: 'later', name: 'Banner Futuro', start: '2026-10-20', end: '2026-10-24', names: { 851: 'Fuma Kotaro' }, raw: {} };
  const [item] = describeUnavailable([FUMA], ENV({ upcoming: [later], tablesFor: () => [later] }));
  assert.match(item.headline, /no está en ningún banner entre el 08\/10\/2026 y el 12\/10\/2026/);
  assert.match(text(item), /Sí sale en: «Banner Futuro» \(20\/10–24\/10\)/);
  assert.match(item.fix, /Pon «Hasta» en el 20\/10\/2026 o después/);
});

test('a cat only in Platinum/Legend banners is told apart', () => {
  const plat = { id: 'p', name: 'Get an Uber Rare Cat!! PLATINUM CAPSULES!', start: '2026-10-20', end: '2030-01-01', ticket: 'platinum', names: { 851: 'Fuma Kotaro' }, raw: {} };
  const [item] = describeUnavailable([FUMA], ENV({ upcoming: [plat], tablesFor: () => [plat] }));
  assert.match(text(item), /tickets Platinum\/Legend/);
});

test('a cat in no upcoming banner at all says so', () => {
  const other = { id: 'o', name: 'Otro', start: '2026-10-20', end: '2026-10-24', names: { 1: 'Tin Cat' }, raw: {} };
  const [item] = describeUnavailable([FUMA], ENV({ upcoming: [other], tablesFor: () => [other] }));
  assert.match(text(item), /ningún banner anunciado lo incluye/);
});

test('a cat beyond the analysed rolls says in which row it first appears', () => {
  const ev = { id: 'e', name: 'Banner', start: '2026-10-08', end: '2026-10-12', names: { 7: 'Gato Lejano' }, raw: {} };
  const deep = { ...ev, raw: { '450A': { id: 7 }, '312B': { id: 7 } } };
  const [item] = describeUnavailable(
    [{ query: 'Gato Lejano', reason: 'notInRolls', ids: [7] }],
    ENV({ events: [ev], tablesFor: () => [deep] })
  );
  assert.match(item.headline, /aparece por primera vez en la fila 312/);
  assert.match(item.fix, /a 330 o más/);
  // godfat shows 300 rows at most: the link starts the table at 312B, shown there as 1A.
  const url = new URL(item.links[0].url);
  assert.equal(url.searchParams.get('seed'), String(buildSequence(1, 312)[2 * 312 - 1]));
  assert.equal(url.hash, '#N1A');
  assert.match(item.links[0].label, /^312B \(1A en godfat\)/);
});

test('from a later start, rows behind it are ignored and the rolls to raise count from it', () => {
  const ev = { id: 'e', name: 'Banner', start: '2026-10-08', end: '2026-10-12', names: { 7: 'Gato Lejano' }, raw: {} };
  const deep = { ...ev, raw: { '50A': { id: 7 }, '312B': { id: 7 } } };
  const [item] = describeUnavailable(
    [{ query: 'Gato Lejano', reason: 'notInRolls', ids: [7] }],
    ENV({ start: { n: 100, track: 'A' }, events: [ev], tablesFor: () => [deep] })
  );
  assert.match(item.headline, /aparece por primera vez en la fila 312/, '50A is behind the start');
  assert.match(text(item), /filas revisadas de tu semilla desde 100A/);
  assert.match(item.fix, /a 230 o más/, 'rows 100 to 312, plus a margin');
});

test('a non-gacha cat is explained with the same reason the picker shows', () => {
  const [item] = describeUnavailable([{ query: 'Cat', reason: 'notGacha', rarity: 'normal' }], ENV());
  assert.match(item.headline, /Cat no sale en las tiradas/);
  assert.match(text(item), /Los gatos Normales no salen en las cápsulas raras/);
  const how = 'Se regala al comprar la tirada de 11 en la Cápsula Rara durante la colaboración con River City Ransom.';
  const [ryuichi] = describeUnavailable([{ query: 'Ryuichi', reason: 'notGacha', rarity: 'uber', how }], ENV());
  assert.match(ryuichi.headline, /Ryuichi no sale en las tiradas/);
  assert.deepEqual(ryuichi.details, [how]);
  const [unknown] = describeUnavailable([{ query: 'X', reason: 'notGacha', rarity: 'uber', how: null }], ENV());
  assert.deepEqual(unknown.details, ['No sale en ningún banner de la versión inglesa del juego.']);
});
