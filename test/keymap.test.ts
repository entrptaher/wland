// lib/keymap.ts (reading an xkb keymap: char → key + level, modifier keys)
// and lib/keymaps.ts (the built-in layouts, layout detection).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EVDEV, parseKeymap } from '../lib/keymap.ts';
import { KEYMAP_LAYOUTS, layoutKeymap, matchLayout } from '../lib/keymaps.ts';

const usXkb = readFileSync(new URL('../core/src/us.xkb', import.meta.url), 'utf8');
const at = (info: ReturnType<typeof parseKeymap>, ch: string) => info.keys(ch).map((k) => [k.code, k.level]);
// packed modifier keys → { evdev: 'mask' + L for a lock }
const modTable = (mods: Uint32Array) => Object.fromEntries([...mods].map((m) => [m & 0xffff, `${(m >> 16) & 0xff}${m >> 24 ? 'L' : ''}`]));

test('keymap: us.xkb read — digits, Shift levels, letters with Caps Lock, its modifier keys as the core\'s built-in table (AltRight is Alt)', () => {
  const us = parseKeymap(usXkb);
  assert.deepEqual(at(us, '1'), [[2, 0]]);
  assert.deepEqual(at(us, '!'), [[2, 1]]);
  assert.deepEqual(at(us, '@'), [[3, 1]]);
  assert.deepEqual(at(us, '/'), [[53, 0]]);
  assert.deepEqual(at(us, '€'), [], 'XF86 keys are no keyboard\'s');
  assert.deepEqual(at(us, 'é'), []);
  assert.deepEqual(us.key('a', false), { code: 30, level: 0, caps: true });
  assert.deepEqual(us.key('a', true), { code: 30, level: 1, caps: true }, 'Caps Lock on: a takes Shift');
  assert.deepEqual(us.key('!', true), { code: 2, level: 1, caps: false }, 'Caps Lock leaves digits alone');
  assert.deepEqual(us.chars(16), ['q', 'Q']);
  assert.equal(us.keys('7').some((k) => k.code === 71), false, 'keypad keys left out');
  // core/src/compositor.zig us_key_mods, plus the keymap's virtual keys
  const t = modTable(us.mods);
  for (const [code, m] of Object.entries({ 42: '1', 54: '1', 29: '4', 97: '4', 56: '8', 100: '8', 125: '64', 126: '64', 58: '2L', 69: '16L' })) {
    assert.equal(t[code], m, `evdev ${code}`);
  }
  assert.equal(us.level3, 84, 'only the LVL3 key: US has no AltGr');
});

test('keymap: German — digit row, Shift levels, AltGr (AltRight → Mod5) level 3 and 4, dead keys type nothing by themselves, QWERTZ letters', () => {
  const de = parseKeymap(layoutKeymap('de'));
  const row = '1234567890ß';
  [...row].forEach((ch, i) => assert.deepEqual(at(de, ch)[0], [2 + i, 0], ch));
  [...'!"§$%&/()=?'].forEach((ch, i) => assert.deepEqual(at(de, ch)[0], [2 + i, 1], ch));
  assert.deepEqual(at(de, '@'), [[16, 2]]);
  assert.deepEqual(at(de, '€')[0], [18, 2]);
  assert.deepEqual(at(de, '{'), [[8, 2]]);
  assert.deepEqual(at(de, '\\'), [[12, 2]]);
  assert.deepEqual(at(de, '|')[0], [86, 2], 'on the ISO key (IntlBackslash)');
  assert.deepEqual(at(de, 'z'), [[21, 0]]);
  assert.deepEqual(at(de, 'y'), [[44, 0]]);
  assert.deepEqual(at(de, 'ö'), [[39, 0]]);
  assert.deepEqual(de.key('Ö', false), { code: 39, level: 1, caps: true });
  assert.deepEqual(de.chars(13).slice(0, 2), ['', ''], 'Equal is dead_acute / dead_grave');
  assert.deepEqual(de.chars(41).slice(0, 2), ['', '°'], 'Backquote: dead_circumflex, then °');
  assert.equal(de.level3, 100);
  const t = modTable(de.mods);
  assert.equal(t[100], '128', 'AltRight is ISO_Level3_Shift: Mod5');
  assert.equal(t[56], '8', 'AltLeft stays Alt');
  // no dead keys: the same keys type the accents themselves
  const nd = parseKeymap(layoutKeymap('de(nodeadkeys)'));
  assert.deepEqual(at(nd, '´')[0], [13, 0]);
});

test('keymap: French (AZERTY: digits at Shift), Russian (Cyrillic, AltRight still Alt), Colemak (Caps Lock is BackSpace: no lock key)', () => {
  const fr = parseKeymap(layoutKeymap('fr'));
  assert.deepEqual(at(fr, '&'), [[2, 0], [37, 3]]);
  assert.deepEqual(at(fr, '1'), [[2, 1]]);
  assert.deepEqual(at(fr, 'é'), [[3, 0]]);
  assert.deepEqual(at(fr, 'a')[0], [16, 0]);
  assert.deepEqual(at(fr, '@')[0], [11, 2]);
  const ru = parseKeymap(layoutKeymap('ru'));
  assert.deepEqual(at(ru, 'ф'), [[30, 0]]);
  assert.deepEqual(ru.key('Ф', true), { code: 30, level: 0, caps: true });
  assert.equal(modTable(ru.mods)[100], '8');
  const colemak = parseKeymap(layoutKeymap('us(colemak)'));
  assert.equal(modTable(colemak.mods)[58], undefined);
  assert.deepEqual(at(colemak, 'f')[0], [18, 0]);
});

test('keymaps: every built-in layout is a full keymap the reader takes (Shift and Control keys, a space); us is the core\'s us.xkb; unknown names throw', () => {
  assert.ok(Object.keys(KEYMAP_LAYOUTS).length >= 30);
  for (const name of Object.keys(KEYMAP_LAYOUTS)) {
    const text = layoutKeymap(name);
    assert.match(text, /^xkb_keymap \{\nxkb_keycodes /);
    assert.match(text, /\n\};\n*$/);
    const info = parseKeymap(text);
    const t = modTable(info.mods);
    assert.equal(t[42], '1', `${name}: Shift`);
    assert.equal(t[29], '4', `${name}: Control`);
    assert.deepEqual(at(info, ' ')[0], [57, 0], `${name}: space`);
    assert.equal(layoutKeymap(name), text, 'cached');
  }
  const us = parseKeymap(layoutKeymap('us')), core = parseKeymap(usXkb);
  assert.equal(layoutKeymap('us').replace(/\s+/g, ' '), usXkb.replace(/\s+/g, ' '));
  assert.deepEqual([...us.mods], [...core.mods]);
  assert.throws(() => layoutKeymap('xx'), /no built-in keyboard layout "xx"/);
  assert.throws(() => layoutKeymap('toString'), /no built-in/);
});

test('keymaps: matchLayout picks the built-in layout a browser layout map (code → unshifted character) agrees with most', () => {
  const mapOf = (name: string) => {
    const info = parseKeymap(layoutKeymap(name));
    const m = new Map<string, string>();
    for (const [code, evdev] of Object.entries(EVDEV)) {
      const ch = evdev !== undefined && /^(Key|Digit)|^(Minus|Equal|Bracket|Semicolon|Quote|Backquote|Backslash|Comma|Period|Slash|IntlBackslash)/.test(code) ? info.chars(evdev)[0] : '';
      if (ch) m.set(code, ch);
    }
    return m;
  };
  for (const name of ['us', 'de', 'fr', 'gb', 'ru', 'us(dvorak)', 'es', 'se', 'ch']) assert.equal(matchLayout(mapOf(name)), name, name);
  // a QWERTZ map that's only partly there still says German
  assert.equal(matchLayout(new Map([['KeyY', 'z'], ['KeyZ', 'y'], ['Semicolon', 'ö'], ['Quote', 'ä'], ['BracketLeft', 'ü']])), 'de');
  assert.equal(matchLayout(new Map()), null);
});
