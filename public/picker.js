/**
 * Multi-select combobox for target cats: type to filter (name or any other
 * form of the cat), tap or arrows + Enter to tick or untick one, Backspace to
 * remove the last one. Chosen cats stay in the list, ticked, and the list
 * keeps its place, so several can be chosen in a row and each tap shows its
 * effect where it happens. Pasting a comma/line separated list adds every
 * name it recognises. The selection is mirrored as a JSON array in a hidden
 * form input.
 *
 * Cats that never come out of a capsule are listed too, greyed and with the
 * reason under the name, so a search for them finds them; they can't be chosen.
 */
import { noRollReason } from './core/no-roll.js';

export class TargetPicker {
  static MAX_OPTIONS = 60;
  static RARITY = { normal: 'Normal', special: 'Especial', rare: 'Rare', super: 'Super', uber: 'Uber', legendary: 'Legend' };

  constructor(root) {
    this.root = root;
    this.input = root.querySelector('#picker-input');
    this.pop = root.querySelector('#picker-pop'); // the list and its bar
    this.list = root.querySelector('#picker-list');
    this.footCount = root.querySelector('#picker-foot-count');
    this.chips = root.querySelector('#picker-chips');
    this.selectedBox = root.querySelector('#picker-selected');
    this.count = root.querySelector('#picker-count');
    this.hidden = root.querySelector('input[type="hidden"]');
    this.status = root.querySelector('#picker-status');
    this.cats = [];
    this.byId = new Map(); // catalogue key -> cat
    this.byKey = new Map(); // normalised key, name or alias -> cat
    this.selected = [];
    this.options = [];
    this.active = -1;
    this.statusText = '';
    this.quiet = false; // true while focusing the box without opening the list
    this.closeTimer = 0;

    this.input.addEventListener('input', () => this.open());
    this.input.addEventListener('focus', () => {
      if (!this.quiet) this.open();
    });
    // A tap or click on the box always shows the list, also when the box
    // already has the focus and no focus event comes: after the page put the
    // cursor there, after Escape, or on phones, where tapping elsewhere does
    // not always take the focus away. Tapping the label clicks the box too.
    this.input.addEventListener('click', () => {
      if (this.pop.hidden) this.open();
    });
    this.input.addEventListener('blur', () => {
      this.closeTimer = setTimeout(() => this.close(), 120);
    });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('paste', (e) => this.onPaste(e));
    this.pop.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus
    document.addEventListener('mousedown', (e) => {
      if (!this.root.contains(e.target)) this.close();
    });
    this.list.addEventListener('click', (e) => {
      const li = e.target.closest('[data-i]');
      if (!li) return;
      this.active = Number(li.dataset.i);
      this.toggle(this.options[this.active]);
    });
    // "Listo" closes the list and clears the search, so it opens whole next
    // time; on phones it also puts the keyboard away.
    root.querySelector('#picker-done').addEventListener('click', () => {
      this.input.value = '';
      this.close();
      this.input.blur();
    });
    this.chips.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-name]');
      if (!btn) return;
      const i = this.selected.indexOf(btn.dataset.name);
      this.remove(btn.dataset.name);
      this.focusChip(i);
    });
    root.querySelector('#picker-clear').addEventListener('click', () => {
      this.clear();
      this.focusEmptyBox();
    });
  }

  static esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  static icon(cat) {
    return cat && cat.image
      ? `<img class="cat-icon" src="${TargetPicker.esc(cat.image)}" alt="" loading="lazy" width="28" height="28">`
      : '<span class="cat-icon"></span>';
  }

  static rarity(cat) {
    return `<span class="rarity ${cat.rarity}">${TargetPicker.RARITY[cat.rarity] || ''}</span>`;
  }

  /** A cat that can come out of a capsule, and so can be chosen. */
  static rollable(cat) {
    return !!cat && cat.gacha !== false;
  }

  static norm(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  /** Fills the list with the catalogue (see catalogOf) and restores the saved selection. */
  load(cats, updatedAt) {
    this.cats = cats;
    const names = new Map();
    for (const c of cats) names.set(c.name, (names.get(c.name) || 0) + 1);
    for (const c of cats) {
      c.label = names.get(c.name) > 1 ? `${c.name} (${TargetPicker.RARITY[c.rarity]})` : c.name;
      this.byId.set(c.key, c);
      this.byKey.set(TargetPicker.norm(c.key), c);
      // Typed or pasted names: if two cats share a name, the gacha one wins.
      const current = this.byKey.get(TargetPicker.norm(c.name));
      if (!current || (current.gacha === false && c.gacha !== false)) this.byKey.set(TargetPicker.norm(c.name), c);
      for (const a of c.aliases) if (!this.byKey.has(TargetPicker.norm(a))) this.byKey.set(TargetPicker.norm(a), c);
    }
    const date = updatedAt ? new Date(updatedAt).toLocaleDateString('es-ES') : '—';
    this.statusText = `${cats.length} gatos · datos del juego del ${date}`;
    // Restore the selection saved in the form (older versions stored plain text).
    let saved = [];
    try {
      saved = JSON.parse(this.hidden.value || '[]');
    } catch {
      saved = this.hidden.value.split(/[,\n]/);
    }
    this.selected = [];
    for (const entry of saved) {
      const cat = this.find(String(entry));
      if (TargetPicker.rollable(cat)) this.add(cat.key);
    }
    this.sync();
    // A list opened (or text typed) while loading gets its cats now.
    if (document.activeElement === this.input && (!this.pop.hidden || this.input.value.trim())) this.open();
  }

  fail() {
    this.statusText = 'No se pudo cargar la lista de gatos.';
    this.sync();
    if (!this.pop.hidden) this.open();
  }

  find(text) {
    // Earlier versions saved wiki page titles, e.g. "Fuma Kotaro (Uber Rare Cat)".
    const legacy = String(text).replace(/\s*\([^)]*\bCat\)\s*$/, '');
    return this.byKey.get(TargetPicker.norm(text)) || this.byKey.get(TargetPicker.norm(legacy)) || null;
  }

  /** Adds a cat by name (e.g. a legendary suggested by the results). */
  addByName(name) {
    const cat = this.find(name);
    if (!TargetPicker.rollable(cat)) return false;
    this.add(cat.key);
    this.sync();
    return true;
  }

  isSelected(name) {
    const cat = this.find(name);
    return !!cat && this.selected.includes(cat.key);
  }

  /** Catalogue keys (cat ids) of the chosen cats. */
  value() {
    return [...this.selected];
  }

  // Ranks catalogue entries for the typed text (chosen ones too: they show ticked).
  search(text) {
    const q = TargetPicker.norm(text);
    const results = [];
    for (const cat of this.cats) {
      if (!q) {
        results.push({ cat, score: 9, via: null });
        continue;
      }
      const name = TargetPicker.norm(cat.name);
      let score = null;
      let via = null;
      if (name === q) score = 0;
      else if (name.startsWith(q)) score = 1;
      else if (name.split(/[\s\-&.]+/).some((w) => w.startsWith(q))) score = 2;
      else if (name.includes(q)) score = 3;
      else {
        via = cat.aliases.find((a) => TargetPicker.norm(a).includes(q)) || null;
        if (via) score = TargetPicker.norm(via).startsWith(q) ? 4 : 5;
      }
      if (score !== null) results.push({ cat, score, via });
    }
    // Equal matches: gacha cats first (they are what people plan for), then A-Z.
    const gachaFirst = (r) => (r.cat.gacha === false ? 1 : 0);
    results.sort((a, b) => a.score - b.score || gachaFirst(a) - gachaFirst(b) || a.cat.name.localeCompare(b.cat.name));
    return results;
  }

  /** Shows the list for the typed text; `keep` keeps its scroll and highlighted row (after a tick). */
  open({ keep = false } = {}) {
    clearTimeout(this.closeTimer); // a quick blur and focus again must not close it
    if (this.pop.hidden) this.makeRoom();
    const scroll = this.list.scrollTop;
    const chosen = new Set(this.selected);
    const results = this.search(this.input.value);
    this.options = results.slice(0, TargetPicker.MAX_OPTIONS).map((r) => r.cat);
    if (!keep) this.active = this.input.value.trim() && this.options.length ? 0 : -1;
    const rows = results.slice(0, TargetPicker.MAX_OPTIONS).map((r, i) => {
      const c = r.cat;
      const img = TargetPicker.icon(c);
      const via = r.via ? `<small>también «${TargetPicker.esc(r.via)}»</small>` : '';
      if (!TargetPicker.rollable(c)) {
        // Greyed, without a box to tick, and the reason under the name.
        return `<li role="option" id="picker-opt-${i}" data-i="${i}" class="r-${c.rarity} no-roll" aria-selected="false" aria-disabled="true">
        <span class="opt-check" aria-hidden="true"></span>${img}<span class="opt-name">${TargetPicker.esc(c.label)}${via}<small class="no-roll-why">${TargetPicker.esc(noRollReason(c))}</small></span>${TargetPicker.rarity(c)}
      </li>`;
      }
      return `<li role="option" id="picker-opt-${i}" data-i="${i}" class="r-${c.rarity}" aria-selected="${chosen.has(c.key)}">
        <span class="opt-check" aria-hidden="true"></span>${img}<span class="opt-name">${TargetPicker.esc(c.label)}${via}</span>${TargetPicker.rarity(c)}
      </li>`;
    });
    const more = results.length - this.options.length;
    if (!rows.length) {
      const why = this.cats.length ? 'Ningún gato coincide.' : this.statusText || 'Cargando lista de gatos…';
      rows.push(`<li class="picker-empty">${TargetPicker.esc(why)}</li>`);
    }
    if (more > 0) rows.push(`<li class="picker-empty">${more} más… sigue escribiendo para filtrar.</li>`);
    this.list.innerHTML = rows.join('');
    this.pop.hidden = false;
    if (keep) this.list.scrollTop = scroll;
    this.input.setAttribute('aria-expanded', 'true');
    this.highlight(!keep);
  }

  /**
   * On touch screens the keyboard covers half the screen: once it is up, the
   * box moves to the top so the list has room under it.
   */
  makeRoom() {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    clearTimeout(this.roomTimer);
    this.roomTimer = setTimeout(() => {
      const box = this.input.closest('.picker-search');
      const top = box.getBoundingClientRect().top;
      if (this.pop.hidden || (top >= 0 && top < window.innerHeight * 0.15)) return;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }, 300);
  }

  close() {
    this.pop.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    this.active = -1;
  }

  /** Marks the row Enter acts on; `scroll` brings it into the list's view. */
  highlight(scroll = true) {
    for (const li of this.list.querySelectorAll('[role="option"]')) {
      const on = Number(li.dataset.i) === this.active;
      li.classList.toggle('active', on);
      if (on && scroll) li.scrollIntoView({ block: 'nearest' });
    }
    if (this.active >= 0) this.input.setAttribute('aria-activedescendant', `picker-opt-${this.active}`);
    else this.input.removeAttribute('aria-activedescendant');
  }

  onKey(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.pop.hidden) this.open();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      this.active = Math.max(0, Math.min(this.options.length - 1, this.active + step));
      this.highlight();
    } else if (e.key === 'Enter') {
      e.preventDefault(); // never submit the form from here
      if (this.pop.hidden) this.open();
      else if (this.options[this.active]) this.toggle(this.options[this.active]);
    } else if (e.key === 'Escape') {
      this.close();
    } else if (e.key === 'Backspace' && !this.input.value && this.selected.length) {
      this.remove(this.selected[this.selected.length - 1]);
    }
  }

  onPaste(e) {
    const text = e.clipboardData.getData('text');
    if (!/[,\n]/.test(text)) return;
    e.preventDefault();
    const missing = [];
    const noRoll = [];
    for (const part of text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
      const cat = this.find(part);
      if (TargetPicker.rollable(cat)) this.add(cat.key);
      else if (cat) noRoll.push(cat.label);
      else missing.push(part);
    }
    const message = [
      noRoll.length && `No salen en las tiradas: ${noRoll.join(', ')}`,
      missing.length && `No reconocidos: ${missing.join(', ')}`,
    ].filter(Boolean);
    this.sync(message.join(' · '));
    this.open();
  }

  /**
   * Ticks or unticks a cat. The list stays as it is, with the search text, to
   * go on choosing; with a mouse or keyboard the text gets selected, so typing
   * the next name replaces it (on touch screens that would pop up the
   * selection handles, so it is left alone there).
   */
  toggle(cat) {
    if (!TargetPicker.rollable(cat)) return;
    if (this.selected.includes(cat.key)) this.selected = this.selected.filter((k) => k !== cat.key);
    else this.add(cat.key);
    this.sync();
    this.open({ keep: true });
    if (this.input.value && window.matchMedia('(pointer: fine)').matches) this.input.select();
  }

  add(key) {
    if (!this.selected.includes(key)) this.selected.push(key);
  }

  remove(key) {
    this.selected = this.selected.filter((k) => k !== key);
    this.sync();
    if (!this.pop.hidden) this.open({ keep: true });
  }

  // After removing with ×, focus stays in the list (next ×, else the previous one)
  // so the dropdown does not pop open; with nothing left it goes as after
  // «Quitar todos».
  focusChip(i) {
    const buttons = this.chips.querySelectorAll('button.remove');
    const btn = buttons[Math.min(i, buttons.length - 1)];
    if (btn) btn.focus();
    else this.focusEmptyBox();
  }

  /**
   * With no cats left the chosen list and its buttons go away. The dropdown
   * stays closed until the box is tapped. With a mouse or keyboard the focus
   * moves to the box; on touch screens it is left alone, as focusing the box
   * would pop up the keyboard.
   */
  focusEmptyBox() {
    this.close();
    if (window.matchMedia('(pointer: fine)').matches) this.focusQuietly();
    else document.activeElement?.blur();
  }

  /** Focuses the search box without opening the dropdown. */
  focusQuietly(options) {
    this.quiet = true;
    this.input.focus(options);
    this.quiet = false;
  }

  /** Marks the box in red with `message` under it, until a cat is chosen. */
  showError(message) {
    this.input.classList.add('invalid');
    this.status.innerHTML = `<span class="bad">${TargetPicker.esc(message)}</span>`;
  }

  clear() {
    this.selected = [];
    this.sync();
  }

  sync(message = '') {
    this.hidden.value = JSON.stringify(this.selected);
    this.chips.innerHTML = this.selected
      .map((key) => {
        const cat = this.byId.get(key);
        const label = cat ? cat.label : key;
        return `<li>${TargetPicker.icon(cat)}<span class="sel-name" title="${TargetPicker.esc(label)}">${TargetPicker.esc(label)}</span>${cat ? TargetPicker.rarity(cat) : '<span></span>'}<button type="button" class="remove" data-name="${TargetPicker.esc(key)}" aria-label="Quitar ${TargetPicker.esc(label)}" title="Quitar">×</button></li>`;
      })
      .join('');
    const n = this.selected.length;
    this.selectedBox.hidden = n === 0;
    if (n) this.input.classList.remove('invalid');
    this.count.textContent = `${n} gato${n === 1 ? '' : 's'} elegido${n === 1 ? '' : 's'}`;
    this.footCount.textContent = n ? this.count.textContent : 'Ningún gato elegido todavía';
    this.status.innerHTML = message ? `<span class="bad">${TargetPicker.esc(message)}</span>` : TargetPicker.esc(this.statusText);
    // Whoever depends on the list (the analysis load) hears every change.
    this.root.dispatchEvent(new CustomEvent('targetschange', { bubbles: true }));
  }
}
