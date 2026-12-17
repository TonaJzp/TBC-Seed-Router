// The target picker of the form, on the page's own markup (no browser).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { parseHTML } from 'linkedom';
import { TargetPicker } from '../public/picker.js';
import { catalogOf } from '../public/core/planner.js';
import { gachaData } from './helpers.js';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

// The fixture data plus two cats that never come out of a capsule, as the
// build writes them since 2026-12-17.
const RYUICHI_HOW = 'Se regala al comprar la tirada de 11 en la Cápsula Rara durante la colaboración con River City Ransom.';
const withNonGacha = {
  ...gachaData,
  cats: {
    ...gachaData.cats,
    875: { names: ['Ryuichi', 'Ryuichi & Ryuji'], rarity: 4, gacha: false, how: RYUICHI_HOW },
    9001: { names: ['Uber Sin Texto'], rarity: 4, gacha: false, how: null },
  },
};

/** Runs `fn` with the page's globals: load() and sync() need a document and CustomEvent, open() a window. */
function withGlobals(document, CustomEvent, fn) {
  const saved = { CustomEvent: globalThis.CustomEvent };
  const proto = Object.getPrototypeOf(document.createElement('li'));
  const hadScroll = 'scrollIntoView' in proto;
  if (!hadScroll) proto.scrollIntoView = () => {};
  Object.assign(globalThis, { document, CustomEvent, window: { matchMedia: () => ({ matches: false }) } });
  try {
    return fn();
  } finally {
    delete globalThis.document;
    delete globalThis.window;
    globalThis.CustomEvent = saved.CustomEvent;
    if (!hadScroll) delete proto.scrollIntoView;
  }
}

/** A picker on index.html, with the catalogue loaded and `saved` as the stored selection. */
function pickerWith(saved = '', data = gachaData) {
  const { document, CustomEvent, Event } = parseHTML(html);
  return withGlobals(document, CustomEvent, () => {
    const picker = new TargetPicker(document.querySelector('#picker'));
    picker.Event = Event;
    picker.hidden.value = saved;
    picker.load(catalogOf(data), '2026-10-13T00:00:00Z');
    picker.run = (fn) => withGlobals(document, CustomEvent, () => fn(picker));
    return picker;
  });
}

test('cats that never come out of a capsule are listed, greyed, with the reason, and cannot be chosen', () => {
  const picker = pickerWith('', withNonGacha);
  picker.run((p) => {
    p.input.value = 'ryuichi';
    p.open();
  });
  const row = picker.list.querySelector('[role="option"]');
  assert.equal(row.getAttribute('aria-disabled'), 'true');
  assert.ok(row.classList.contains('no-roll'));
  assert.match(row.textContent, /Ryuichi/);
  assert.match(row.textContent, /No sale en las tiradas\. Se regala al comprar la tirada de 11/);
  // Neither a tap nor Enter chooses it.
  picker.run((p) => {
    row.dispatchEvent(new p.Event('click', { bubbles: true }));
    p.toggle(p.options[0]);
    p.onKey({ key: 'Enter', preventDefault() {} });
  });
  assert.deepEqual(picker.value(), []);
  assert.equal(picker.addByName('Ryuichi'), false);
});

test('a cat without a saved reason says only what is always true', () => {
  const picker = pickerWith('', withNonGacha);
  picker.run((p) => {
    p.input.value = 'Uber Sin Texto';
    p.open();
  });
  const small = picker.list.querySelector('[role="option"] small').textContent;
  assert.equal(small, 'No sale en las tiradas. No sale en ningún banner de la versión inglesa del juego.');
});

test('Normal and Special cats show the same kind of row, with the reason of their rarity', () => {
  const picker = pickerWith('', withNonGacha);
  picker.run((p) => {
    p.input.value = 'Actress Cat';
    p.open();
  });
  const row = picker.list.querySelector('[role="option"]');
  assert.equal(row.getAttribute('aria-disabled'), 'true');
  assert.match(row.querySelector('small').textContent, /^No sale en las tiradas\. Los gatos Especiales no salen en las cápsulas raras/);
});

test('cats that cannot be rolled are not restored from a saved selection nor added by pasting', () => {
  const saved = pickerWith(JSON.stringify(['875', 'Actress Cat', '851']), withNonGacha);
  assert.deepEqual(saved.value(), ['851']);
  const picker = pickerWith('', withNonGacha);
  picker.run((p) =>
    p.onPaste({ clipboardData: { getData: () => 'Ryuichi, Fuma Kotaro, Nadie' }, preventDefault() {} })
  );
  assert.deepEqual(picker.value(), ['851']);
  assert.match(picker.status.textContent, /No salen en las tiradas: Ryuichi/);
  assert.match(picker.status.textContent, /No reconocidos: Nadie/);
});

test('gacha cats still come first, and are chosen as before', () => {
  const picker = pickerWith('', withNonGacha);
  const names = picker.search('').map((r) => r.cat);
  const firstNoRoll = names.findIndex((c) => c.gacha === false);
  assert.ok(names.slice(firstNoRoll).every((c) => c.gacha === false));
  picker.run((p) => p.toggle(p.find('Fuma Kotaro')));
  assert.deepEqual(picker.value(), ['851']);
});

test('wiki page titles saved by earlier versions (or pasted) find their cat', () => {
  const picker = pickerWith();
  const keyOf = (text) => picker.find(text)?.key ?? null;
  assert.equal(keyOf('Fuma Kotaro'), '851');
  assert.equal(keyOf('Fuma Kotaro (Uber Rare Cat)'), '851');
  assert.equal(keyOf('Musashi Miyamoto (Legend Rare Cat)'), '449');
  assert.equal(keyOf('Mer-Cat (Rare Cat)'), '150');
  assert.equal(keyOf('  Lilith Cat (Uber Rare Cat)  '), '303');
  assert.equal(keyOf('Wargod Kotaro (Uber Rare Cat)'), '851', 'other forms too');
  // A real name that itself ends in «(Cat)» is found as it is, and with the suffix.
  assert.equal(keyOf('Shampoo (Cat)'), '600');
  assert.equal(keyOf('Shampoo (Cat) (Uber Rare Cat)'), '600');
  // Only a final «(… Cat)» is a wiki title suffix.
  assert.equal(keyOf('Fuma Kotaro (Uber)'), null);
  assert.equal(keyOf('Fuma Kotaro (Uber Rare Cat) x'), null);
  assert.equal(keyOf('Not a cat (Uber Rare Cat)'), null);
});

test('a selection stored by an earlier version as wiki titles is restored', () => {
  const plain = pickerWith('Fuma Kotaro (Uber Rare Cat)\nLilith Cat (Uber Rare Cat)');
  assert.deepEqual(plain.value(), ['851', '303']);
  const json = pickerWith(JSON.stringify(['Musashi Miyamoto (Legend Rare Cat)', '150']));
  assert.deepEqual(json.value(), ['449', '150']);
});
