// A real libwayland-client app on the real wlandr (`--profile session`, the
// compositor hosted in the relay), and a viewer that names a surface the app
// destroyed a moment before — a GTK tooltip under the page's pointer: the
// page still drew it when its pointer_enter left. An enter naming that id
// (delete_id already gave it back) is "unknown object" to libwayland-client:
// wl_display_read_events fails with EINVAL and a GTK app exits ("Error
// reading events from display: Invalid argument"). The app here is python3's
// ctypes over libwayland-client.so.0; the test is skipped without them.
// Needs `zig build` (zig-out/bin/wlandr). WLANDR_BIN runs another build of
// wlandr (a build without the fix fails this test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';

const WLANDR = process.env.WLANDR_BIN ?? fileURLToPath(new URL('../zig-out/bin/wlandr', import.meta.url));

/** The app: wl_compositor, wl_seat, a wl_pointer (enter counted), a surface
 *  made and destroyed (a roundtrip after: delete_id is in), then on "go" three
 *  roundtrips (ERROR <errno text> if one fails), then a second surface (its id
 *  printed) and, on "go", the enters it got. */
const APP = `
import ctypes, os, sys
wl = ctypes.CDLL('libwayland-client.so.0', use_errno=True)
P, U, I = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int32
wl.wl_display_connect.restype = P
wl.wl_display_connect.argtypes = [ctypes.c_char_p]
wl.wl_display_roundtrip.argtypes = [P]
wl.wl_proxy_marshal_flags.restype = P
wl.wl_proxy_add_listener.argtypes = [P, P, P]
wl.wl_proxy_get_id.restype = U
wl.wl_proxy_get_id.argtypes = [P]
iface = lambda n: ctypes.addressof(ctypes.c_char.in_dll(wl, n))
def marshal(proxy, opcode, interface, version, flags, *args):
    return wl.wl_proxy_marshal_flags(P(proxy), U(opcode), P(interface), U(version), U(flags), *args)
def roundtrip():
    if wl.wl_display_roundtrip(P(d)) < 0:
        print('ERROR ' + os.strerror(ctypes.get_errno()), flush=True)
        sys.exit(1)
d = wl.wl_display_connect(None)
if not d:
    print('ERROR no compositor', flush=True)
    sys.exit(2)
found = {}
GLOBAL = ctypes.CFUNCTYPE(None, P, P, U, ctypes.c_char_p, U)
NONE = ctypes.CFUNCTYPE(None)
def on_global(data, reg, name, interface, version):
    i = interface.decode()
    if i in ('wl_compositor', 'wl_seat') and i not in found:
        v = min(version, 4 if i == 'wl_compositor' else 5)
        found[i] = marshal(reg, 0, iface(i + '_interface'), v, 0, U(name), ctypes.c_char_p(interface), U(v), P(None))
keep = [GLOBAL(on_global), NONE(lambda: None)]
registry = marshal(d, 1, iface('wl_registry_interface'), 1, 0, P(None))
reg_listener = (P * 2)(ctypes.cast(keep[0], P), ctypes.cast(keep[1], P))
wl.wl_proxy_add_listener(P(registry), reg_listener, None)
roundtrip()
enters = []
ENTER = ctypes.CFUNCTYPE(None, P, P, U, P, I, I)
keep.append(ENTER(lambda data, ptr, serial, surface, x, y: enters.append(wl.wl_proxy_get_id(P(surface)) if surface else 0)))
pointer = marshal(found['wl_seat'], 0, iface('wl_pointer_interface'), 5, 0, P(None))
ptr_listener = (P * 11)(*([ctypes.cast(keep[-1], P)] + [ctypes.cast(keep[1], P)] * 10))
wl.wl_proxy_add_listener(P(pointer), ptr_listener, None)
surface = marshal(found['wl_compositor'], 0, iface('wl_surface_interface'), 4, 0, P(None))
roundtrip()
sid = wl.wl_proxy_get_id(P(surface))
marshal(surface, 0, None, 4, 1)  # wl_surface.destroy (WL_MARSHAL_FLAG_DESTROY)
roundtrip()  # its delete_id: the id is free in the client's map
print('DESTROYED %d' % sid, flush=True)
sys.stdin.readline()
for _ in range(3):
    roundtrip()
second = marshal(found['wl_compositor'], 0, iface('wl_surface_interface'), 4, 0, P(None))
roundtrip()
print('SURFACE %d' % wl.wl_proxy_get_id(P(second)), flush=True)
sys.stdin.readline()
for _ in range(3):
    roundtrip()
print('ENTERS ' + ' '.join(str(e) for e in enters), flush=True)
`;

function hasLibwayland(): boolean {
  try {
    execFileSync('python3', ['-c', "import ctypes; ctypes.CDLL('libwayland-client.so.0')"], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

/** One CALL record on the session link: op, then u32 words. */
function call(op: number, ...words: number[]): Buffer {
  const body = Buffer.alloc(words.length * 4);
  words.forEach((w, i) => body.writeUInt32LE(w >>> 0, i * 4));
  const frame = Buffer.alloc(7);
  frame[0] = 0x0f;
  frame.writeUInt16LE(op, 1);
  frame.writeUInt32LE(body.length, 3);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(frame.length + body.length);
  return Buffer.concat([head, frame, body]);
}

const skip = !existsSync(WLANDR) ? `no ${WLANDR} (zig build)` : !hasLibwayland() ? 'no python3 with libwayland-client.so.0' : false;

test('a viewer\'s pointer_enter naming a surface the app destroyed (its delete_id sent) never reaches a libwayland-client app: it reads every event, and a live surface still gets its enter', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wland-enter-'));
  const relay = spawn(WLANDR, ['--link', 'fd:3', '--profile', 'session', '--display', 'wayland-enter'], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_RUNTIME_DIR: dir },
  });
  const link = relay.stdio[3] as Duplex;
  link.on('data', () => { /* the scene: drained, never read */ });
  link.on('error', () => {});
  let log = '';
  let app: ReturnType<typeof spawn> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      relay.stderr!.on('data', (c: Buffer) => { log += c; if (/wayland socket: \S+\n/.test(log)) resolve(); });
      relay.once('exit', (code) => reject(new Error(`wlandr exited (${code}): ${log}`)));
      setTimeout(() => reject(new Error(`no wayland socket in 10 s: ${log}`)), 10000).unref();
    });
    link.write(call(1, 1, 120, 0, 0)); // init: scale 1 (120ths), client decorations, the built-in keymap
    const child = spawn('python3', ['-c', APP], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, XDG_RUNTIME_DIR: dir, WAYLAND_DISPLAY: 'wayland-enter' } });
    app = child;
    let out = '';
    child.stdout!.on('data', (c: Buffer) => { out += c; });
    child.stderr!.on('data', (c: Buffer) => { out += c; });
    const line = async (re: RegExp) => {
      for (const end = Date.now() + 10000; !re.test(out);) {
        if (Date.now() > end || child.exitCode !== null) assert.fail(`the app: ${out || '(nothing)'}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      return re.exec(out)!;
    };
    const conn = 1; // the relay's first app
    const gone = Number((await line(/DESTROYED (\d+)\n/))[1]);
    link.write(call(6, conn, gone, 256, 256)); // pointer_enter on the destroyed surface
    await new Promise((r) => setTimeout(r, 300));
    child.stdin!.write('go\n');
    const live = Number((await line(/SURFACE (\d+)\n|ERROR [^\n]*\n/))[1]);
    assert.ok(live, `the app could not read its events: ${out}`);
    link.write(call(6, conn, live, 256, 256)); // the control: a live surface gets its enter
    await new Promise((r) => setTimeout(r, 300));
    child.stdin!.write('go\n');
    const enters = (await line(/ENTERS ([\d ]*)\n/))[1].trim().split(' ').filter(Boolean).map(Number);
    assert.deepEqual(enters, [live], 'one enter, the live surface\'s');
  } finally {
    app?.kill();
    link.destroy();
    relay.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
