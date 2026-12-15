/// λ2 df-pn の重いテスト（数千万ノード）。`zig build test-slow` で実行する。
const std = @import("std");
const board_mod = @import("board.zig");
const dfpn = @import("dfpn.zig");

const Cell = board_mod.Cell;
const testing = std.testing;

fn run(kifu: []const u8, max_nodes: u32) dfpn.Result {
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    dfpn.setupKifu(&cells, kifu);
    dfpn.stats = .{};
    var t = std.time.Timer.start() catch unreachable;
    const r = dfpn.solve(&cells, .black, .{ .max_nodes = max_nodes, .max_attacks = 12 });
    std.debug.print("\n{s}: {s} nodes={d} ms={d} mid={d} pv=", .{ kifu[kifu.len - 6 ..], @tagName(r.status), r.nodes, t.read() / 1_000_000, dfpn.stats.mid });
    const st = dfpn.stats;
    std.debug.print(" or_vcf={d} d_vcf={d} seq={d} refind={d} gen_or={d} gen_and={d} chk={d} trip={d} found={d} ", .{ st.n_or_vcf, st.n_d_vcf, st.n_seq, st.n_refind, st.gen_or, st.gen_and, st.or_checks, st.or_trips, st.or_found });
    for (r.pv[0..r.pv_len]) |p| std.debug.print("{c}{d} ", .{ 'A' + p.col, 15 - p.row });
    return r;
}

test "ミセ手を挟む詰み: 黒 H6 は詰み（Rapfi: 黒の 21 手）" {
    const r = run(dfpn.BLOCKING_THREE_KIFU ++ " H6", 100_000_000);
    try testing.expectEqual(dfpn.Status.proven, r.status);
}

test "ミセ手を挟む詰み: 黒 D6 は詰まない（Rapfi: 白勝ち）" {
    const r = run(dfpn.BLOCKING_THREE_KIFU ++ " D6", 100_000_000);
    try testing.expect(r.status != .proven);
}

test "ミセ手を挟む詰み: H6 H9 E10 E11 C8 の後（白の受け 6 通り）を証明する" {
    const r = run(dfpn.BLOCKING_THREE_KIFU ++ " H6 H9 E10 E11 C8", 20_000_000);
    try testing.expectEqual(dfpn.Status.proven, r.status);
}

