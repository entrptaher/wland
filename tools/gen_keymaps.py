#!/usr/bin/env python3
"""Generate lib/keymaps-data.ts (wland's built-in keyboard layouts) and
lib/keysyms-data.ts (keysym names → characters).

Each layout is compiled with `xkbcli compile-keymap` (libxkbcommon-utils)
against the system's xkeyboard-config, the way core/src/us.xkb was made.
Every layout shares the US keymap's xkb_types and xkb_compatibility (checked
here) and differs from it in xkb_keycodes only by aliases, which compiled
symbols never use: so a layout is stored as its xkb_symbols section alone,
diffed against us.xkb's key by key (lib/keymap.ts `layoutKeymap` puts it
back after us.xkb's header; lib/keymaps.ts). Also emitted: the keysym names the layouts use
→ the character each types (libxkbcommon's xkb_keysym_to_utf32), for
lib/keymap.ts's char → key tables.

    python3 tools/gen_keymaps.py      # after a layout list change

Checks, for every layout: the rebuilt keymap compiles to what xkbcli's own
text does (keycode aliases aside), and us rebuilds core/src/us.xkb exactly.
Literal key items are stored without their alignment padding.
"""
import ctypes
import difflib
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
US_XKB = os.path.join(ROOT, 'core', 'src', 'us.xkb')
OUT = os.path.join(ROOT, 'lib', 'keymaps-data.ts')
OUT_SYMS = os.path.join(ROOT, 'lib', 'keysyms-data.ts')

# name → (xkb layout, variant, title). Names are xkb's: layout or
# layout(variant).
LAYOUTS = [
    ('us', 'us', '', 'English (US)'),
    ('us(intl)', 'us', 'intl', 'English (US, intl., with dead keys)'),
    ('us(altgr-intl)', 'us', 'altgr-intl', 'English (intl., with AltGr dead keys)'),
    ('us(dvorak)', 'us', 'dvorak', 'English (Dvorak)'),
    ('us(colemak)', 'us', 'colemak', 'English (Colemak)'),
    ('gb', 'gb', '', 'English (UK)'),
    ('de', 'de', '', 'German'),
    ('de(nodeadkeys)', 'de', 'nodeadkeys', 'German (no dead keys)'),
    ('ch', 'ch', '', 'German (Switzerland)'),
    ('ch(fr)', 'ch', 'fr', 'French (Switzerland)'),
    ('fr', 'fr', '', 'French'),
    ('be', 'be', '', 'Belgian'),
    ('ca', 'ca', '', 'French (Canada)'),
    ('nl', 'nl', '', 'Dutch'),
    ('it', 'it', '', 'Italian'),
    ('es', 'es', '', 'Spanish'),
    ('latam', 'latam', '', 'Spanish (Latin American)'),
    ('pt', 'pt', '', 'Portuguese'),
    ('br', 'br', '', 'Portuguese (Brazil)'),
    ('se', 'se', '', 'Swedish'),
    ('no', 'no', '', 'Norwegian'),
    ('dk', 'dk', '', 'Danish'),
    ('fi', 'fi', '', 'Finnish'),
    ('pl', 'pl', '', 'Polish'),
    ('cz', 'cz', '', 'Czech'),
    ('sk', 'sk', '', 'Slovak'),
    ('hu', 'hu', '', 'Hungarian'),
    ('ro', 'ro', '', 'Romanian'),
    ('tr', 'tr', '', 'Turkish'),
    ('gr', 'gr', '', 'Greek'),
    ('ru', 'ru', '', 'Russian'),
    ('ua', 'ua', '', 'Ukrainian'),
]


def compile_keymap(layout, variant):
    args = ['xkbcli', 'compile-keymap', '--layout', layout]
    if variant:
        args += ['--variant', variant]
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def compile_text(text):
    """text through xkbcli, keycode aliases left out (us.xkb's header has
    the qwerty ones; compiled symbols never name an alias)"""
    out = subprocess.run(['xkbcli', 'compile-keymap', '--keymap', '-'], input=text,
                         check=True, capture_output=True, text=True).stdout
    return re.sub(r'xkb_keycodes "[^"]*"|\talias [^\n]*\n', '', out)


def split(text):
    """header (up to xkb_symbols), body (the xkb_symbols section's lines),
    trailer (after it)."""
    i = text.index('xkb_symbols ')
    j = text.rindex('};\n\n};')  # the symbols section's close, then the keymap's
    return text[:i], text[i:j], text[j:]


def shared(header):
    """the part of a header every layout must share: types + compat"""
    return header[header.index('xkb_types '):]


# a symbols section's items: one per key (`key <X> {...};`, one or more
# lines), the rest line by line
ITEM = re.compile(r'\tkey <[^>]+>\s*\{(?:[^\n]*\};\n|\n(?:\t\t[^\n]*\n)*\t\};\n)|[^\n]*\n')


def items(body):
    out = []
    pos = 0
    while pos < len(body):
        m = ITEM.match(body, pos)
        assert m and m.end() > pos, body[pos:pos + 80]
        out.append(m.group(0))
        pos = m.end()
    return out


def squeeze(item):
    """an item without its alignment padding (xkb reads any whitespace)"""
    return re.sub(r'(?<=\S)[ \t]+', ' ', item)


def diff(base, mine):
    """ops: a number n > 0 copies the next n base items, n < 0 skips -n,
    a string is literal (one or more items, squeezed)"""
    ops = []
    sm = difflib.SequenceMatcher(None, base, mine, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            ops.append(i2 - i1)
            continue
        if i2 > i1:
            ops.append(-(i2 - i1))
        if j2 > j1:
            lit = ''.join(squeeze(x) for x in mine[j1:j2])
            if ops and isinstance(ops[-1], str):
                ops[-1] += lit
            else:
                ops.append(lit)
    return ops


def patch(base, ops):
    out = []
    at = 0
    for op in ops:
        if isinstance(op, str):
            out.append(op)
        elif op > 0:
            out.extend(base[at:at + op])
            at += op
        else:
            at -= op
    return ''.join(out)


SYMS = re.compile(r'\[([^\]]*)\]')


def keysym_names(body):
    names = set()
    for m in SYMS.finditer(body):
        for n in m.group(1).split(','):
            n = n.strip()
            if n:
                names.add(n)
    return names


def main():
    xkb = ctypes.CDLL('libxkbcommon.so.0')
    xkb.xkb_keysym_from_name.restype = ctypes.c_uint32
    xkb.xkb_keysym_from_name.argtypes = [ctypes.c_char_p, ctypes.c_int]
    xkb.xkb_keysym_to_utf32.restype = ctypes.c_uint32
    xkb.xkb_keysym_to_utf32.argtypes = [ctypes.c_uint32]

    us = open(US_XKB).read()
    us_header, us_body, us_trailer = split(us)
    base = items(us_body)
    assert ''.join(base) == us_body

    layouts = {}
    names = set()
    for name, layout, variant, title in LAYOUTS:
        text = compile_keymap(layout, variant)
        header, body, trailer = split(text)
        if shared(header) != shared(us_header):
            sys.exit(f'{name}: xkb_types/xkb_compatibility differ from us.xkb')
        if trailer != us_trailer:
            sys.exit(f'{name}: unexpected text after xkb_symbols')
        mine = items(body)
        ops = diff(base, mine)
        rebuilt = patch(base, ops)
        if re.sub(r'\s+', ' ', rebuilt) != re.sub(r'\s+', ' ', body):
            sys.exit(f'{name}: diff does not rebuild')
        # and it compiles to the same keymap as xkbcli's own text
        if compile_text(us_header + rebuilt + us_trailer) != compile_text(text):
            sys.exit(f'{name}: the rebuilt keymap compiles differently')
        if name == 'us' and us_header + patch(base, ops) + us_trailer != us:
            sys.exit('us: does not rebuild core/src/us.xkb')
        layouts[name] = {'title': title, 'ops': ops}
        names |= keysym_names(body)

    chars = {}
    for n in sorted(names):
        if len(n) == 1 or re.fullmatch(r'U[0-9A-Fa-f]{4,6}', n):
            continue  # lib/keymap.ts reads these itself
        sym = xkb.xkb_keysym_from_name(n.encode(), 0)
        cp = xkb.xkb_keysym_to_utf32(sym) if sym else 0
        # printable only: controls (BackSpace, Return, Tab…) are keys, not text
        if cp >= 0x20 and cp != 0x7f:
            chars[n] = cp

    # the base squeezed too: a layout copies its items from here
    sq_header = ''.join(squeeze(l) for l in us_header.splitlines(True))
    sq_base = [squeeze(x) for x in base]
    for name, l in layouts.items():
        if compile_text(sq_header + patch(sq_base, l['ops']) + us_trailer) != compile_text(compile_keymap(*next((a, b) for n, a, b, _ in LAYOUTS if n == name))):
            sys.exit(f'{name}: the squeezed rebuild compiles differently')

    with open(OUT, 'w') as f:
        f.write('// Generated by tools/gen_keymaps.py from xkeyboard-config (xkbcli\n')
        f.write('// compile-keymap) — do not edit. lib/keymaps.ts reads it.\n\n')
        f.write('/** core/src/us.xkb without its alignment padding: everything before\n')
        f.write(' *  xkb_symbols, the symbols section\'s items (a key each, or a line),\n')
        f.write(' *  what follows them. */\n')
        f.write(f'export const BASE_HEADER: string = {json.dumps(sq_header)};\n')
        f.write(f'export const BASE_ITEMS: string[] = {json.dumps(sq_base)};\n')
        f.write(f'export const BASE_TRAILER: string = {json.dumps(us_trailer)};\n\n')
        f.write('/** Built-in layouts: their xkb_symbols section as a diff against the\n')
        f.write(' *  base\'s (n > 0: copy the next n items, n < 0: skip −n, a string:\n')
        f.write(' *  literal). */\n')
        f.write('export const LAYOUTS: Record<string, { title: string; ops: (number | string)[] }> = {\n')
        for name, l in layouts.items():
            f.write(f'  {json.dumps(name)}: {{ title: {json.dumps(l["title"])}, ops: {json.dumps(l["ops"], ensure_ascii=False)} }},\n')
        f.write('};\n')
    with open(OUT_SYMS, 'w') as f:
        f.write('// Generated by tools/gen_keymaps.py (libxkbcommon\'s keysym table) — do\n')
        f.write('// not edit. lib/keymap.ts reads it.\n\n')
        f.write('/** The keysym names the built-in layouts use → the character each\n')
        f.write(' *  types, `name:hex` space-separated (names of one character and Uxxxx\n')
        f.write(' *  are left out: they say it themselves; so are controls). */\n')
        f.write('export const KEYSYM_CHARS: string = ')
        f.write(json.dumps(' '.join(f'{n}:{cp:x}' for n, cp in chars.items())))
        f.write(';\n')
    for p in (OUT, OUT_SYMS):
        print(f'{p}: {os.path.getsize(p)} bytes')
    print(f'{len(layouts)} layouts, {len(chars)} keysyms')


main()
