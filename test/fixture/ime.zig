// SPDX-FileCopyrightText: 2026 Pooya Parsa <pooya@pi0.io>
// SPDX-License-Identifier: MPL-2.0

//! `ime [--preedit TEXT] [--hold MS] [--timeout MS] TEXT`: an input method
//! (zwp_input_method_v2) shaped like Hex's live typing, the app it stands in
//! for: it takes the seat's input method, waits until a focused text input
//! activates it, shows the preedit (set_preedit_string + commit), then
//! commits TEXT (an empty preedit + commit_string + commit, serial = the
//! dones seen), holds the input method MS more, and destroys it. It prints
//! what the compositor told it, one line each:
//!   activate · deactivate · done N · surrounding_text 'T' C A ·
//!   text_change_cause N · content_type H P · unavailable · committed
//! Exit 0 once committed, 3 when unavailable, 4 when nothing activated it
//! within --timeout (default 10000 ms), 1 without the global.

const std = @import("std");
const wl = @import("wl.zig");

const Ctx = struct {
    pending_active: ?bool = null,
    active: bool = false,
    dones: u32 = 0,
    unavailable: bool = false,

    pub fn onEvent(ctx: *Ctx, ev: wl.Event) void {
        if (ev.is("zwp_input_method_v2", "activate")) {
            ctx.pending_active = true;
            wl.print("activate", .{});
        } else if (ev.is("zwp_input_method_v2", "deactivate")) {
            ctx.pending_active = false;
            wl.print("deactivate", .{});
        } else if (ev.is("zwp_input_method_v2", "surrounding_text")) {
            wl.print("surrounding_text '{s}' {d} {d}", .{ ev.str(0), ev.uint(1), ev.uint(2) });
        } else if (ev.is("zwp_input_method_v2", "text_change_cause")) {
            wl.print("text_change_cause {d}", .{ev.uint(0)});
        } else if (ev.is("zwp_input_method_v2", "content_type")) {
            wl.print("content_type {d} {d}", .{ ev.uint(0), ev.uint(1) });
        } else if (ev.is("zwp_input_method_v2", "done")) {
            ctx.dones +%= 1;
            if (ctx.pending_active) |a| ctx.active = a;
            ctx.pending_active = null;
            wl.print("done {d}", .{ctx.dones});
        } else if (ev.is("zwp_input_method_v2", "unavailable")) {
            ctx.unavailable = true;
            wl.print("unavailable", .{});
        }
    }
};

pub fn run(gpa: std.mem.Allocator, env: *const std.process.Environ.Map, args: []const []const u8) !void {
    var preedit: ?[]const u8 = null;
    var hold_ms: u64 = 0;
    var timeout_ms: u64 = 10000;
    var text: ?[]const u8 = null;
    var i: usize = 0;
    while (i < args.len) : (i += 1) {
        const a = args[i];
        if (std.mem.eql(u8, a, "--preedit") and i + 1 < args.len) {
            i += 1;
            preedit = args[i];
        } else if (std.mem.eql(u8, a, "--hold") and i + 1 < args.len) {
            i += 1;
            hold_ms = std.fmt.parseInt(u64, args[i], 10) catch wl.fail("bad --hold", .{});
        } else if (std.mem.eql(u8, a, "--timeout") and i + 1 < args.len) {
            i += 1;
            timeout_ms = std.fmt.parseInt(u64, args[i], 10) catch wl.fail("bad --timeout", .{});
        } else text = a;
    }
    const commit_text = text orelse wl.fail("usage: wland-fixture ime [--preedit TEXT] [--hold MS] [--timeout MS] TEXT", .{});

    var ctx: Ctx = .{};
    const c = try wl.Client.connect(gpa, env);
    c.start(&ctx);
    const seat = c.mustBind("wl_seat", 1);
    const manager = c.bind("zwp_input_method_manager_v2", 1);
    if (manager == 0) {
        wl.print("no zwp_input_method_manager_v2", .{});
        std.process.exit(1);
    }
    const method = c.new("zwp_input_method_v2");
    c.send(manager, "zwp_input_method_manager_v2", "get_input_method", &.{ .{ .object = seat }, .{ .new_id = method } });
    c.roundtrip(&ctx);
    if (ctx.unavailable) std.process.exit(3);

    const deadline = wl.nowMs() + timeout_ms;
    while (!ctx.active and !ctx.unavailable) {
        const now = wl.nowMs();
        if (now >= deadline) {
            wl.print("not activated", .{});
            std.process.exit(4);
        }
        if (!c.dispatch(&ctx, @intCast(@min(deadline - now, 1000)))) std.process.exit(4);
    }
    if (ctx.unavailable) std.process.exit(3);

    if (preedit) |p| {
        const n: i32 = @intCast(p.len);
        c.send(method, "zwp_input_method_v2", "set_preedit_string", &.{ .{ .string = p }, .{ .int = n }, .{ .int = n } });
        c.send(method, "zwp_input_method_v2", "commit", &.{.{ .uint = ctx.dones }});
        c.roundtrip(&ctx);
    }
    c.send(method, "zwp_input_method_v2", "set_preedit_string", &.{ .{ .string = "" }, .{ .int = 0 }, .{ .int = 0 } });
    c.send(method, "zwp_input_method_v2", "commit_string", &.{.{ .string = commit_text }});
    c.send(method, "zwp_input_method_v2", "commit", &.{.{ .uint = ctx.dones }});
    c.roundtrip(&ctx);
    wl.print("committed", .{});

    const hold_until = wl.nowMs() + hold_ms;
    while (wl.nowMs() < hold_until) {
        if (!c.dispatch(&ctx, @intCast(@min(hold_until - wl.nowMs(), 1000)))) break;
    }
    c.destroy(method, "zwp_input_method_v2");
    c.destroy(manager, "zwp_input_method_manager_v2");
    c.roundtrip(&ctx);
}
