// wland/keymaps — built-in keyboard layouts as xkb keymaps, for
// EngineOptions.keymap / Engine.setKeymap (createWland and createHeadless
// pass it on). Its own entry point: the layouts (~150K of text, ~19K
// gzipped) reach a page only if it imports them.
//
//   import { layoutKeymap, detectLayout } from 'wland/keymaps';
//   createWland({ ..., keymap: layoutKeymap((await detectLayout()) ?? 'us') });
//   wland.engine.setKeymap(layoutKeymap('fr'));   // later: apps get it at once
//
// The texts are xkeyboard-config's, compiled by xkbcli (tools/gen_keymaps.py
// regenerates keymaps-data.ts), one group each.

import { BASE_HEADER, BASE_ITEMS, BASE_TRAILER, LAYOUTS } from './keymaps-data.ts';
import { EVDEV, parseKeymap, type KeymapInfo } from './keymap.ts';

/** The built-in layouts: xkb name (`layout` or `layout(variant)`, e.g.
 *  'de', 'us(dvorak)') → title. */
export const KEYMAP_LAYOUTS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(LAYOUTS).map(([name, l]) => [name, l.title])),
);

const texts = new Map<string, string>();

/** The xkb keymap text of a built-in layout (KEYMAP_LAYOUTS). 'us' is the
 *  core's own default. Throws for a name that isn't built in. */
export function layoutKeymap(name: string): string {
  let text = texts.get(name);
  if (text !== undefined) return text;
  const layout = Object.hasOwn(LAYOUTS, name) ? LAYOUTS[name] : undefined;
  if (!layout) throw new Error(`wland: no built-in keyboard layout ${JSON.stringify(name)}`);
  const out = [BASE_HEADER];
  let at = 0;
  for (const op of layout.ops) {
    if (typeof op === 'string') out.push(op);
    else if (op > 0) { for (let i = 0; i < op; i++) out.push(BASE_ITEMS[at + i]); at += op; }
    else at -= op;
  }
  out.push(BASE_TRAILER);
  text = out.join('');
  texts.set(name, text);
  return text;
}

/** What a browser keyboard's layout map (navigator.keyboard.getLayoutMap():
 *  KeyboardEvent.code → the character its key types unshifted) matches best
 *  among the built-in layouts: the one whose level-0 characters agree on the
 *  most keys, earlier in KEYMAP_LAYOUTS on a tie (so 'us' over its
 *  variants). Null for an empty map. */
export function matchLayout(map: ReadonlyMap<string, string> | Iterable<[string, string]>): string | null {
  const entries: [number, string][] = [];
  for (const [code, ch] of map instanceof Map ? map.entries() : map) {
    const evdev = EVDEV[code];
    if (evdev !== undefined && typeof ch === 'string' && ch) entries.push([evdev, ch.toLowerCase()]);
  }
  if (!entries.length) return null;
  let best: string | null = null, bestScore = -1;
  for (const name of Object.keys(LAYOUTS)) {
    const info = parsed(name);
    let score = 0;
    for (const [evdev, ch] of entries) if (info.chars(evdev)[0]?.toLowerCase() === ch) score++;
    if (score > bestScore) { best = name; bestScore = score; }
  }
  return best;
}

const infos = new Map<string, KeymapInfo>();
function parsed(name: string): KeymapInfo {
  let info = infos.get(name);
  if (!info) infos.set(name, info = parseKeymap(layoutKeymap(name)));
  return info;
}

/** The built-in layout matching the browser's keyboard (matchLayout over
 *  navigator.keyboard.getLayoutMap(): Chromium; it may need the page
 *  focused), or null where the browser doesn't tell (Firefox, Safari) or
 *  refuses. A guess: layouts that differ only in shifted or AltGr
 *  characters look alike. */
export async function detectLayout(): Promise<string | null> {
  const kb = (globalThis.navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } } | undefined)?.keyboard;
  if (!kb || typeof kb.getLayoutMap !== 'function') return null;
  try {
    return matchLayout(await kb.getLayoutMap());
  } catch {
    return null;
  }
}
