/// ミセ手を挟む追い詰めの探索（λ2 df-pn）
///
/// 攻め方（A）の手を「受け方（D）が手を抜けば A に四追いがある手」（五・四・三・ミセ手）
/// とし、D の受けを「A の四追いを消す手」に絞った AND/OR 木を、df-pn（証明数探索の
/// 深さ優先版）で読む。`vct.zig` は攻め手を四と三に限るので、ミセ手を挟む詰みを読めない。
///
/// 設計: docs/plans/dfpn-lambda2-2026-12-14.md
const bitboard = @import("bitboard.zig");
const board_mod = @import("board.zig");
const forbidden = @import("forbidden.zig");
const deadline = @import("deadline.zig");
const ll = @import("line_lookup.zig");
const quiescence = @import("quiescence.zig");
const threats = @import("threats.zig");
const vcf = @import("vcf.zig");
const vct = @import("vct.zig");
const zobrist = @import("zobrist.zig");
const std = @import("std");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;
const CELL_COUNT = board_mod.CELL_COUNT;
const DIRECTIONS = board_mod.DIRECTIONS;
const Position = threats.Position;
const TimeLimiter = vcf.TimeLimiter;

/// 脅威の判定に使う四追いの深さ
pub const VCF_DEPTH: u8 = 12;
/// 脅威の判定 1 回あたりの四追いのノード上限
pub const VCF_CHECK_NODES: u32 = 5000;
/// 受ける側の四追いの有無を見る深さ（見落とすと誤った証明になるので深く読む）
pub const DEFENDER_VCF_DEPTH: u8 = 30;
/// 攻め手（A の手）の数の既定の上限
pub const DEFAULT_MAX_ATTACKS: u8 = 20;

const INF: u32 = 1 << 30;
pub var WEIGHT_FOUR: u8 = 1;
pub var WEIGHT_THREE: u8 = 2;
pub var WEIGHT_MISE: u8 = 4;
/// 未列挙のミセ手の証明数（四・三の子がこれより重くなったら列挙する）。
/// H6 の証明: 2 で 2175 万ノード、4 で 3512 万、8 では 1.2 億で読み切れない（2026-12-15）
pub var LAZY_MISE_PN: u32 = 2;

/// 計測用の数（`dfpn_slow_test.zig` が表示する。探索の結果には使わない）
pub var stats = struct { mid: u64 = 0, gen_or: u64 = 0, gen_and: u64 = 0, or_children: u64 = 0, and_children: u64 = 0, and_replay_fail: u64 = 0, max_ply: u32 = 0, ply: u32 = 0, n_or_vcf: u64 = 0, n_d_vcf: u64 = 0, n_seq: u64 = 0, n_refind: u64 = 0, t_replay: u64 = 0, or_checks: u64 = 0, or_trips: u64 = 0, or_found: u64 = 0 }{};
const MAX_CHILDREN = 96;

pub const Status = enum { proven, disproven, unknown };

pub const MAX_PV = 64;

pub const Result = struct {
    status: Status,
    /// 根が A の番のときの初手（証明できたときだけ）
    first_move: ?Position = null,
    /// 主手順（根の手番から交互）
    pv: [MAX_PV]Position = undefined,
    pv_len: u8 = 0,
    nodes: u32 = 0,
};

// =============================================================================
// 盤面の操作
// =============================================================================

const Board = struct {
    cells: []Cell,
    hash: u64,

    fn place(self: *Board, idx: u8, color: Cell) void {
        const r = idx / BOARD_SIZE;
        const c = idx % BOARD_SIZE;
        self.cells[idx] = color;
        bitboard.placeStone(r, c, color);
        self.hash = zobrist.updateHash(self.hash, r, c, color);
    }

    fn remove(self: *Board, idx: u8, color: Cell) void {
        const r = idx / BOARD_SIZE;
        const c = idx % BOARD_SIZE;
        self.cells[idx] = .empty;
        bitboard.removeStone(r, c);
        self.hash = zobrist.updateHash(self.hash, r, c, color);
    }
};

fn cellIndex(p: Position) u8 {
    return @intCast(@as(u16, p.row) * BOARD_SIZE + p.col);
}

fn posOf(idx: u8) Position {
    return .{ .row = idx / BOARD_SIZE, .col = idx % BOARD_SIZE };
}

fn playable(cells: []Cell, idx: u8, color: Cell) bool {
    return forbidden.isPlayable(cells, idx / BOARD_SIZE, idx % BOARD_SIZE, color);
}

// =============================================================================
// 四追いの判定
// =============================================================================

const Ctx = struct {
    board: Board,
    attacker: Cell,
    limiter: *TimeLimiter,

    fn defender(self: *const Ctx) Cell {
        return self.attacker.opposite();
    }

    /// `color` に四追いがあるか。予算で打ち切られたら `null`
    fn hasVcf(self: *Ctx, color: Cell, depth: u8) ?bool {
        var lim = self.childLimiter();
        const found = vcf.hasVCF(self.board.cells, color, 0, &lim, depth);
        self.limiter.charge(lim.nodes);
        if (found) return true;
        if (lim.tripped) return null;
        return false;
    }

    fn vcfSequence(self: *Ctx, color: Cell) vcf.VCFSequenceResult {
        var lim = self.childLimiter();
        const r = vcf.findVCFSequenceWithParent(self.board.cells, color, VCF_DEPTH, 0, 0, &lim);
        self.limiter.charge(lim.nodes);
        return r;
    }

    fn childLimiter(self: *Ctx) TimeLimiter {
        const rem = self.limiter.remainingNodes();
        const cap = if (rem == 0) VCF_CHECK_NODES else @min(VCF_CHECK_NODES, rem);
        return self.limiter.child(0, cap);
    }
};

/// 見つけた四追いの手順を、いまの盤でそのまま打てるか（受けの候補を安く絞るため）
///
/// 手順の受けの点が変わる・受けで相手に五や四ができる・攻めの点が打てない、の
/// いずれかなら偽（その場合は改めて四追いを探す）。
fn replayVcf(b: *Board, color: Cell, seq: []const Position) bool {
    const opp = color.opposite();
    var placed: [MAX_PV]u8 = undefined;
    var placed_color: [MAX_PV]Cell = undefined;
    var n: usize = 0;
    var ok = false;
    var i: usize = 0;
    outer: while (i < seq.len) : (i += 2) {
        const a = cellIndex(seq[i]);
        if (b.cells[a] != .empty or !playable(b.cells, a, color)) break;
        b.place(a, color);
        placed[n] = a;
        placed_color[n] = color;
        n += 1;
        if (forbidden.checkFive(b.cells, seq[i].row, seq[i].col, color)) {
            ok = true;
            break;
        }
        // 受ける側に五点があれば、四を受けずに五を作る
        if (quiescence.hasFivePoint(b.cells, opp)) break;
        const dp = switch (quiescence.getFourDefensePosition(b.cells, seq[i].row, seq[i].col, color)) {
            .unstoppable => {
                ok = true;
                break :outer;
            },
            .not_four => break,
            .block => |p| p,
        };
        if (color == .white and forbidden.checkForbiddenMove(b.cells, dp.row, dp.col) != .none) {
            ok = true;
            break;
        }
        if (i + 1 >= seq.len) break;
        const expected = seq[i + 1];
        if (expected.row != dp.row or expected.col != dp.col) break;
        const d = cellIndex(dp);
        b.place(d, opp);
        placed[n] = d;
        placed_color[n] = opp;
        n += 1;
        if (forbidden.checkFive(b.cells, dp.row, dp.col, opp)) break;
        if (quiescence.createsFour(b.cells, dp.row, dp.col, opp)) break;
    }
    while (n > 0) {
        n -= 1;
        b.remove(placed[n], placed_color[n]);
    }
    return ok;
}

// =============================================================================
// 子の生成
// =============================================================================

const Terminal = enum { none, attacker_wins, attacker_loses };

const Children = struct {
    moves: [MAX_CHILDREN]u8 = undefined,
    /// 子の証明数（A の手）・反証数（D の手）の初期値。置換表に無い子に使う
    weights: [MAX_CHILDREN]u8 = undefined,
    count: u8 = 0,
    terminal: Terminal = .none,
    /// A の番: ミセ手（四でも三でもない脅威手）をまだ列挙していない
    mise_pending: bool = false,

    fn push(self: *Children, idx: u8, weight: u8) bool {
        if (self.count >= MAX_CHILDREN) return false;
        self.moves[self.count] = idx;
        self.weights[self.count] = weight;
        self.count += 1;
        return true;
    }
};

/// `idx` を含む 5 マスの窓のうち、`color` の石が `min_own` 個以上あり相手の石が無いものがあるか
const CellSet = std.bit_set.IntegerBitSet(CELL_COUNT);

/// `inLiveWindow(cells, i, color, min_own)` が真になる空点・石の集合をまとめて求める。
/// 各ラインの 5 マス窓のうち、相手の石がなく自分の石が `min_own` 個以上ある窓の全マス。
/// `bitboard.global_bb` が盤と同期していること（`Board.place/remove` が保つ）。
fn liveWindowSet(color: Cell, min_own: u8) CellSet {
    const own_lines = if (color == .black) &bitboard.global_bb.black else &bitboard.global_bb.white;
    const opp_lines = if (color == .black) &bitboard.global_bb.white else &bitboard.global_bb.black;
    var set = CellSet.initEmpty();
    for (0..bitboard.LINE_COUNT) |li| {
        const len: u8 = bitboard.LINE_LENGTHS[li];
        if (len < 5) continue;
        const own = own_lines[li];
        const opp = opp_lines[li];
        var s: u8 = 0;
        while (s + 5 <= len) : (s += 1) {
            const w: u16 = @as(u16, 0b11111) << @intCast(s);
            if (opp & w != 0) continue;
            if (@popCount(own & w) < min_own) continue;
            for (s..s + 5) |b| set.set(bitboard.LINE_CELLS[li][b]);
        }
    }
    return set;
}

fn inLiveWindow(cells: []const Cell, idx: u8, color: Cell, min_own: u8) bool {
    const r: i16 = idx / BOARD_SIZE;
    const c: i16 = idx % BOARD_SIZE;
    for (DIRECTIONS) |d| {
        var start: i16 = -4;
        while (start <= 0) : (start += 1) {
            var own: u8 = 0;
            var blocked = false;
            var k: i16 = 0;
            while (k < 5) : (k += 1) {
                const rr = r + (start + k) * d.dr;
                const cc = c + (start + k) * d.dc;
                if (!board_mod.isValid(rr, cc)) {
                    blocked = true;
                    break;
                }
                const cell = cells[@intCast(rr * BOARD_SIZE + cc)];
                if (cell == color) own += 1 else if (cell != .empty) {
                    blocked = true;
                    break;
                }
            }
            if (!blocked and own >= min_own) return true;
        }
    }
    return false;
}

/// A の番の子（A の脅威手）
fn genOr(ctx: *Ctx, out: *Children) void {
    const cells = ctx.board.cells;
    const a = ctx.attacker;
    const d = ctx.defender();
    if (quiescence.hasFivePoint(cells, a)) {
        out.terminal = .attacker_wins;
        return;
    }
    const dfp = quiescence.collectFivePoints(cells, d, 2);
    if (dfp.count >= 2) {
        out.terminal = .attacker_loses;
        return;
    }
    if (dfp.count == 1) {
        const p = dfp.cells[0];
        if (!playable(cells, p, a)) {
            out.terminal = .attacker_loses;
            return;
        }
        _ = out.push(p, 1);
        return;
    }
    // 四と三を先に列挙し、ミセ手（四追いの有無を調べる重い列挙）は要るまで遅らせる
    genOrThreats(ctx, out, .four_three);
    if (out.count == 0) {
        genOrThreats(ctx, out, .mise);
        if (out.count == 0) out.terminal = .attacker_loses;
    } else {
        out.mise_pending = true;
    }
}

const ThreatStage = enum { four_three, mise };

fn genOrThreats(ctx: *Ctx, out: *Children, stage: ThreatStage) void {
    const cells = ctx.board.cells;
    const a = ctx.attacker;
    const live = liveWindowSet(a, 2);
    var idx: u16 = 0;
    while (idx < CELL_COUNT) : (idx += 1) {
        const i: u8 = @intCast(idx);
        if (cells[i] != .empty) continue;
        if (!live.isSet(i)) continue;
        if (!playable(cells, i, a)) continue;
        ctx.board.place(i, a);
        // 受けの少ない脅威ほど証明しやすいので、証明数の初期値を軽くする（四 < 三 < ミセ手）
        const kind: enum { four, three, mise } = if (quiescence.hasFivePoint(cells, a))
            .four
        else if (vct.createsOpenThree(cells, i / BOARD_SIZE, i % BOARD_SIZE, a))
            .three
        else
            .mise;
        const kind_weight = switch (kind) {
            .four => WEIGHT_FOUR,
            .three => WEIGHT_THREE,
            .mise => WEIGHT_MISE,
        };
        var weight: u8 = 0;
        const want = switch (stage) {
            .four_three => kind != .mise,
            .mise => kind == .mise,
        };
        if (want) {
            if (kind == .four) {
                weight = kind_weight;
            } else {
                const n0 = ctx.limiter.nodes;
                const hh = ctx.hasVcf(a, VCF_DEPTH);
                stats.or_checks += 1;
                if (hh == null) stats.or_trips += 1;
                if (hh orelse false) {
                    stats.or_found += 1;
                    weight = kind_weight;
                }
                stats.n_or_vcf += ctx.limiter.nodes - n0;
            }
        }
        ctx.board.remove(i, a);
        if (weight != 0 and !out.push(i, weight)) break;
    }
}

fn genAnd(ctx: *Ctx, out: *Children) void {
    const cells = ctx.board.cells;
    const a = ctx.attacker;
    const d = ctx.defender();
    if (quiescence.hasFivePoint(cells, d)) {
        out.terminal = .attacker_loses;
        return;
    }
    const afp = quiescence.collectFivePoints(cells, a, 2);
    if (afp.count >= 2) {
        out.terminal = .attacker_wins;
        return;
    }
    if (afp.count == 1) {
        const p = afp.cells[0];
        if (!playable(cells, p, d)) {
            out.terminal = .attacker_wins;
            return;
        }
        _ = out.push(p, 1);
        return;
    }
    // D に四追いがあれば A の三・ミセ手より速い（予算切れも「ある」とみなす）
    const n0 = ctx.limiter.nodes;
    const dv = ctx.hasVcf(d, DEFENDER_VCF_DEPTH) orelse true;
    stats.n_d_vcf += ctx.limiter.nodes - n0;
    if (dv) {
        out.terminal = .attacker_loses;
        return;
    }
    const n1 = ctx.limiter.nodes;
    const seq = ctx.vcfSequence(a);
    stats.n_seq += ctx.limiter.nodes - n1;
    if (!seq.found) {
        out.terminal = .attacker_loses;
        return;
    }

    // 受けの候補は全空点。見つけた四追いの手順をそのまま打ち直せる手（大半）は安く除き、
    // 打ち直せない手だけ四追いを探し直す。窓で候補を絞ると、禁手の判定（三三の三が本物かを
    // 再帰的に見る）を通じて遠くの石が手順を壊す場合を取りこぼし、誤った証明になる。
    var idx: u16 = 0;
    while (idx < CELL_COUNT) : (idx += 1) {
        const i: u8 = @intCast(idx);
        if (cells[i] != .empty) continue;
        if (!playable(cells, i, d)) continue;
        ctx.board.place(i, d);
        const replay_ok = replayVcf(&ctx.board, a, seq.sequence[0..seq.len]);
        if (!replay_ok) stats.and_replay_fail += 1;
        const n2 = ctx.limiter.nodes;
        const still = replay_ok or (ctx.hasVcf(a, VCF_DEPTH) orelse false);
        stats.n_refind += ctx.limiter.nodes - n2;
        ctx.board.remove(i, d);
        if (still) continue;
        if (!out.push(i, 1)) {
            // 受けを列挙しきれない局面は詰みとしない（受けの漏れは誤った証明になる）
            out.terminal = .attacker_loses;
            out.count = 0;
            return;
        }
    }
    if (out.count == 0) out.terminal = .attacker_wins;
}

// =============================================================================
// 子の一覧の保存（df-pn は同じ節点に何度も入り直すので、重い生成を 1 回にする）
// =============================================================================

const CHILD_CACHE_BITS = 16;
const CHILD_CACHE_SIZE = 1 << CHILD_CACHE_BITS;
const ChildCacheEntry = struct {
    key: u64 = 0,
    generation: u32 = 0,
    children: Children = .{},
};
var g_child_cache: []ChildCacheEntry = &.{};

// =============================================================================
// 置換表
// =============================================================================

const TT_BITS = 20;
const TT_SIZE = 1 << TT_BITS;
const TTEntry = struct {
    key: u64 = 0,
    generation: u32 = 0,
    pn: u32 = 0,
    dn: u32 = 0,
    /// 残りの攻め手の数
    remaining: u8 = 0,
    /// A の番で証明できたときの手（セル番号 + 1。0 = なし。既定値を 0 にして、表が
    /// WASM のデータ領域に載らないようにする）
    best_plus1: u8 = 0,
};
const NO_MOVE: u8 = 255;
var g_tt: []TTEntry = &.{};

/// 置換表と子の一覧の保存は、初めて読むときに確保する（約 46MB。λ2 を使わない
/// ワーカー（対局の探索など）にメモリを持たせない）。世代が 0 の項目は空として扱うので、
/// 確保したばかりの中身を埋め直す必要はない（ゼロで埋めて世代を 0 にそろえる）。
fn ensureTables() bool {
    if (g_tt.len == 0) {
        const tt = std.heap.page_allocator.alloc(TTEntry, TT_SIZE) catch return false;
        @memset(std.mem.sliceAsBytes(tt), 0);
        g_tt = tt;
    }
    if (g_child_cache.len == 0) {
        const cc = std.heap.page_allocator.alloc(ChildCacheEntry, CHILD_CACHE_SIZE) catch return false;
        @memset(std.mem.sliceAsBytes(cc), 0);
        g_child_cache = cc;
    }
    return true;
}
var g_generation: u32 = 0;

const PnDn = struct { pn: u32, dn: u32 };

fn nodeKey(hash: u64, attacker: Cell) u64 {
    var h = hash;
    if (attacker == .white) h ^= 0x9E3779B97F4A7C15;
    h ^= h >> 31;
    h *%= 0x94D049BB133111EB;
    h ^= h >> 29;
    return h;
}

fn ttLookup(key: u64, remaining: u8) PnDn {
    return ttLookupOr(key, remaining, .{ .pn = 1, .dn = 1 });
}

fn ttLookupOr(key: u64, remaining: u8, default: PnDn) PnDn {
    const e = &g_tt[@intCast(key & (TT_SIZE - 1))];
    if (e.generation != g_generation or e.key != key) return default;
    // 証明は、より多く攻められるなら必ず成り立つ。反証は、より少ないなら必ず成り立つ
    if (e.pn == 0) return if (remaining >= e.remaining) .{ .pn = 0, .dn = INF } else default;
    if (e.dn == 0) return if (remaining <= e.remaining) .{ .pn = INF, .dn = 0 } else default;
    if (e.remaining != remaining) return default;
    return .{ .pn = e.pn, .dn = e.dn };
}

/// A の番の証明に使った手（置換表に残っていれば）
fn ttBest(key: u64) ?u8 {
    const e = &g_tt[@intCast(key & (TT_SIZE - 1))];
    if (e.generation != g_generation or e.key != key or e.pn != 0 or e.best_plus1 == 0) return null;
    return e.best_plus1 - 1;
}

fn ttStore(key: u64, remaining: u8, v: PnDn) void {
    ttStoreBest(key, remaining, v, NO_MOVE);
}

fn ttStoreBest(key: u64, remaining: u8, v: PnDn, best: u8) void {
    const e = &g_tt[@intCast(key & (TT_SIZE - 1))];
    // 同じ局面の確定した結果は、この残り深さにも当てはまるなら未確定の値で上書きしない。
    // 当てはまらない（より浅い深さの証明・より深い深さの反証）なら上書きする: 残すと親が
    // 子の値を読めず、同じ子を呼び続ける。
    if (e.generation == g_generation and e.key == key and v.pn != 0 and v.dn != 0) {
        if (e.pn == 0 and remaining >= e.remaining) return;
        if (e.dn == 0 and remaining <= e.remaining) return;
    }
    e.* = .{ .key = key, .generation = g_generation, .pn = v.pn, .dn = v.dn, .remaining = remaining, .best_plus1 = if (best == NO_MOVE) 0 else best + 1 };
}

// =============================================================================
// df-pn
// =============================================================================

fn satAdd(a: u32, b: u32) u32 {
    return @min(INF, a +| b);
}

fn getChildren(ctx: *Ctx, is_or: bool) *const Children {
    const key = nodeKey(ctx.board.hash, ctx.attacker);
    const slot = &g_child_cache[@intCast(key & (CHILD_CACHE_SIZE - 1))];
    if (slot.generation == g_generation and slot.key == key) return &slot.children;
    var ch = Children{};
    if (is_or) genOr(ctx, &ch) else genAnd(ctx, &ch);
    if (is_or) {
        stats.gen_or += 1;
        stats.or_children += ch.count;
    } else {
        stats.gen_and += 1;
        stats.and_children += ch.count;
    }
    // 予算切れで作った一覧は不完全かもしれないので覚えない（返すのは一時の値）
    slot.* = .{ .key = key, .generation = if (ctx.limiter.tripped) 0 else g_generation, .children = ch };
    return &slot.children;
}

/// 節点の (pn, dn) を子から集計する
const Summary = struct {
    v: PnDn,
    best: u8,
    /// 最良の子の次に良い値（OR は pn、AND は dn）
    second: u32,
    best_child: PnDn,
};

fn summarize(ctx: *Ctx, ch: *const Children, is_or: bool, child_remaining: u8) Summary {
    const mover = if (is_or) ctx.attacker else ctx.defender();
    var s = Summary{
        .v = if (is_or) .{ .pn = INF, .dn = 0 } else .{ .pn = 0, .dn = INF },
        .best = 0,
        .second = INF,
        .best_child = .{ .pn = INF, .dn = INF },
    };
    var best_val: u32 = INF + 1;
    for (ch.moves[0..ch.count], 0..) |m, i| {
        const r = m / BOARD_SIZE;
        const c = m % BOARD_SIZE;
        const child_key = nodeKey(zobrist.updateHash(ctx.board.hash, r, c, mover), ctx.attacker);
        const w = ch.weights[i];
        const v = ttLookupOr(child_key, child_remaining, if (is_or) .{ .pn = w, .dn = 1 } else .{ .pn = 1, .dn = w });
        const val = if (is_or) v.pn else v.dn;
        if (is_or) {
            s.v.pn = @min(s.v.pn, v.pn);
            s.v.dn = satAdd(s.v.dn, v.dn);
        } else {
            s.v.pn = satAdd(s.v.pn, v.pn);
            s.v.dn = @min(s.v.dn, v.dn);
        }
        if (val < best_val) {
            s.second = @min(s.second, best_val);
            best_val = val;
            s.best = @intCast(i);
            s.best_child = v;
        } else if (val < s.second) {
            s.second = val;
        }
    }
    return s;
}

fn terminalValue(t: Terminal) PnDn {
    return switch (t) {
        .attacker_wins => .{ .pn = 0, .dn = INF },
        .attacker_loses => .{ .pn = INF, .dn = 0 },
        .none => unreachable,
    };
}

/// 1+ε トリック（ε = 1/4）
fn epsThreshold(second: u32) u32 {
    if (second >= INF) return INF;
    return @min(INF, second + second / 4 + 1);
}

fn mid(ctx: *Ctx, is_or: bool, remaining: u8, th_pn: u32, th_dn: u32) void {
    const key = nodeKey(ctx.board.hash, ctx.attacker);
    ctx.limiter.bump();
    stats.mid += 1;
    stats.ply += 1;
    defer stats.ply -= 1;
    stats.max_ply = @max(stats.max_ply, stats.ply);
    if (is_or and remaining == 0) {
        ttStore(key, remaining, .{ .pn = INF, .dn = 0 });
        return;
    }
    const ch = getChildren(ctx, is_or);
    if (ctx.limiter.exceeded()) return;
    if (ch.terminal != .none) {
        ttStore(key, remaining, terminalValue(ch.terminal));
        return;
    }
    // 子の一覧はキャッシュの書き換えで動くことがあるので写しを持つ
    var children = ch.*;
    const child_remaining = if (is_or) remaining - 1 else remaining;
    const mover = if (is_or) ctx.attacker else ctx.defender();

    while (true) {
        var s = summarize(ctx, &children, is_or, child_remaining);
        if (children.mise_pending) {
            // 未列挙のミセ手をまとめて 1 つの子（証明数 LAZY_MISE_PN）として扱う
            if (s.v.pn > LAZY_MISE_PN or s.v.dn == 0) {
                expandMise(ctx, &children);
                continue;
            }
            s.v.dn = satAdd(s.v.dn, 1);
            s.second = @min(s.second, LAZY_MISE_PN);
        }
        if (s.v.pn >= th_pn or s.v.dn >= th_dn or s.v.pn == 0 or s.v.dn == 0) {
            // A の番の証明は、証明した手も残す（子の項目が上書きされても手順を取り出せるように）
            const best = if (is_or and s.v.pn == 0) children.moves[s.best] else NO_MOVE;
            ttStoreBest(key, remaining, s.v, best);
            return;
        }
        if (ctx.limiter.exceeded()) {
            ttStore(key, remaining, s.v);
            return;
        }
        var c_pn: u32 = undefined;
        var c_dn: u32 = undefined;
        if (is_or) {
            c_pn = @min(th_pn, epsThreshold(s.second));
            c_dn = satAdd(th_dn -| s.v.dn, s.best_child.dn);
        } else {
            c_dn = @min(th_dn, epsThreshold(s.second));
            c_pn = satAdd(th_pn -| s.v.pn, s.best_child.pn);
        }
        const m = children.moves[s.best];
        ctx.board.place(m, mover);
        mid(ctx, !is_or, child_remaining, c_pn, c_dn);
        ctx.board.remove(m, mover);
    }
}

/// 遅らせていたミセ手を列挙して子に加え、キャッシュも更新する
fn expandMise(ctx: *Ctx, children: *Children) void {
    genOrThreats(ctx, children, .mise);
    children.mise_pending = false;
    if (children.count == 0) children.terminal = .attacker_loses;
    const key = nodeKey(ctx.board.hash, ctx.attacker);
    const slot = &g_child_cache[@intCast(key & (CHILD_CACHE_SIZE - 1))];
    slot.* = .{ .key = key, .generation = if (ctx.limiter.tripped) 0 else g_generation, .children = children.* };
}

// =============================================================================
// エントリ
// =============================================================================

pub const SolveOptions = struct {
    max_nodes: u32 = 0,
    time_limit: u32 = 0,
    max_attacks: u8 = DEFAULT_MAX_ATTACKS,
};

/// `attacker` の詰みを読む。手番は石の数から決まる（黒は偶数個のとき）。
/// 根が A の番なら初手を探し、D の番なら直前の A の手が詰みかを調べる。
///
/// `cells` は探索中に書き換えて戻す。bitboard は `cells` から作り直す。
pub fn solve(cells: []Cell, attacker: Cell, opts: SolveOptions) Result {
    if (!ensureTables()) return .{ .status = .unknown };
    ll.init();
    bitboard.initFromCells(cells);
    g_generation +%= 1;
    if (g_generation == 0) g_generation = 1;
    vcf.ttSessionBegin();
    defer vcf.ttSessionEnd();
    // 受ける側の五点を厳密に扱う（「受けで D に四ができても A に四追いが残る」の判定がこれに依る）
    const saved_probe_flag = vcf.probe_ignores_single_defender_five;
    vcf.probe_ignores_single_defender_five = false;
    defer vcf.probe_ignores_single_defender_five = saved_probe_flag;

    var limiter = TimeLimiter{
        .start_time = deadline.nowMs(),
        .time_limit = opts.time_limit,
        .nodes = 0,
        .max_nodes = opts.max_nodes,
    };
    var ctx = Ctx{
        .board = .{ .cells = cells, .hash = zobrist.computeBoardHash(cells) },
        .attacker = attacker,
        .limiter = &limiter,
    };
    const is_or = sideToMove(cells) == attacker;
    mid(&ctx, is_or, opts.max_attacks, INF - 1, INF - 1);

    const v = ttLookup(nodeKey(ctx.board.hash, attacker), opts.max_attacks);
    var result = Result{
        .status = if (v.pn == 0) .proven else if (v.dn == 0) .disproven else .unknown,
        .nodes = limiter.nodes,
    };
    if (result.status == .proven) extractPv(&ctx, is_or, opts.max_attacks, &result);
    return result;
}

fn sideToMove(cells: []const Cell) Cell {
    var n: u16 = 0;
    for (cells) |c| {
        if (c != .empty) n += 1;
    }
    return if (n % 2 == 0) .black else .white;
}

/// 証明済みの木から主手順を拾う（A は証明できた子、D は最初の受け）
fn extractPv(ctx: *Ctx, root_is_or: bool, root_remaining: u8, result: *Result) void {
    var unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    const saved = ctx.limiter;
    ctx.limiter = &unlimited;
    defer ctx.limiter = saved;

    var is_or = root_is_or;
    var remaining = root_remaining;
    var played: [MAX_PV]u8 = undefined;
    var played_color: [MAX_PV]Cell = undefined;
    var n: u8 = 0;
    while (n < MAX_PV) {
        const ch = getChildren(ctx, is_or);
        if (ch.terminal == .attacker_wins and is_or) {
            // A に五がある: 五で終わる
            const fp = quiescence.collectFivePoints(ctx.board.cells, ctx.attacker, 1);
            if (fp.count > 0) {
                // 五は置かないので、戻す手（played）には数えない
                if (n == 0) result.first_move = posOf(fp.cells[0]);
                result.pv[n] = posOf(fp.cells[0]);
                result.pv_len = n + 1;
            }
            break;
        }
        if (ch.terminal != .none or ch.count == 0) break;
        const children = ch.*;
        const mover = if (is_or) ctx.attacker else ctx.defender();
        const child_remaining = if (is_or) remaining - 1 else remaining;
        var pick: ?u8 = null;
        if (is_or) pick = ttBest(nodeKey(ctx.board.hash, ctx.attacker));
        if (pick == null) {
            for (children.moves[0..children.count]) |m| {
                const r = m / BOARD_SIZE;
                const c = m % BOARD_SIZE;
                const v = ttLookup(nodeKey(zobrist.updateHash(ctx.board.hash, r, c, mover), ctx.attacker), child_remaining);
                if (v.pn == 0) {
                    pick = m;
                    break;
                }
            }
        }
        const m = pick orelse break;
        if (n == 0 and is_or) result.first_move = posOf(m);
        result.pv[n] = posOf(m);
        ctx.board.place(m, mover);
        played[n] = m;
        played_color[n] = mover;
        n += 1;
        is_or = !is_or;
        remaining = child_remaining;
    }
    result.pv_len = @max(result.pv_len, n);
    while (n > 0) {
        n -= 1;
        ctx.board.remove(played[n], played_color[n]);
    }
}

// =============================================================================
// テスト
// =============================================================================

const testing = std.testing;

pub fn setupKifu(cells: []Cell, kifu: []const u8) void {
    var it = std.mem.tokenizeScalar(u8, kifu, ' ');
    var n: u16 = 0;
    while (it.next()) |tok| {
        const p = kifuPos(tok);
        cells[@as(u16, p.row) * BOARD_SIZE + p.col] = if (n % 2 == 0) .black else .white;
        n += 1;
    }
    bitboard.initFromCells(cells);
}

pub fn kifuPos(tok: []const u8) Position {
    const num = std.fmt.parseInt(u8, tok[1..], 10) catch unreachable;
    return .{ .row = 15 - num, .col = tok[0] - 'A' };
}

test "四追いがあれば初手から証明する" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒: H8 I8 J8（横の三）と白 3 つ。黒番
    setupKifu(&cells, "H8 A1 I8 A3 J8 A5");
    const before = cells;
    const r = solve(&cells, .black, .{ .max_nodes = 100_000 });
    try testing.expectEqual(Status.proven, r.status);
    try testing.expect(r.first_move != null);
    try testing.expectEqualSlices(Cell, &before, &cells);
}

test "五があれば五を初手として返す" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, "H8 A1 I8 A3 J8 A5 K8 A7");
    const r = solve(&cells, .black, .{ .max_nodes = 100_000 });
    try testing.expectEqual(Status.proven, r.status);
    const fm = r.first_move orelse return error.TestUnexpectedResult;
    try testing.expect(fm.row == 7 and (fm.col == 6 or fm.col == 11));
    try testing.expectEqual(@as(u8, 1), r.pv_len);
}

test "石が少なく脅威の無い局面は反証する" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, "H8 I9");
    const r = solve(&cells, .black, .{ .max_nodes = 200_000 });
    try testing.expectEqual(Status.disproven, r.status);
}

/// `vct.zig` の `BLOCKING_THREE_KIFU`。黒 H6 は詰み（Rapfi: 黒の 21 手）、D6 は詰まない（白勝ち）。
pub const BLOCKING_THREE_KIFU = "H8 I9 H7 G8 G9 F10 E7 F8 F7 G7 E9 F9 E8 E6 D9 G6 D8 F6";

test "ミセ手を挟む詰み: H6 の後の手順の途中（白 B7 の後）を証明する" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_KIFU ++ " H6 H9 E10 E11 C8 G5 G4 B7");
    const before = cells;
    const r = solve(&cells, .black, .{ .max_nodes = 2_000_000, .max_attacks = 12 });
    try testing.expectEqual(Status.proven, r.status);
    try testing.expect(r.first_move != null);
    try testing.expectEqualSlices(Cell, &before, &cells);
}

test "ミセ手を挟む詰み: 止める三 D6 は小さな予算でも証明しない" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_KIFU ++ " D6");
    const r = solve(&cells, .black, .{ .max_nodes = 2_000_000, .max_attacks = 12 });
    try testing.expect(r.status != .proven);
}

test "受けの側に五点があれば、四追いの手順を打ち直せない" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の四追い: J8 で四（K8 で止め）… の代わりに単純な横の三 H8 I8 J8。白は縦に四つ（A1-A4）
    setupKifu(&cells, "H8 A1 I8 A2 J8 A3 B14 A4");
    var b = Board{ .cells = &cells, .hash = zobrist.computeBoardHash(&cells) };
    ll.init();
    const seq = [_]Position{ kifuPos("K8"), kifuPos("G8"), kifuPos("L8") };
    // 白に五点（A5）があるので、黒の四 K8 は受けられずに白の五で負ける
    try testing.expect(!replayVcf(&b, .black, &seq));
    const before = cells;
    // 白の四を除けば打ち直せる（K8 で活四）
    b.remove(cellIndex(kifuPos("A4")), .white);
    try testing.expect(replayVcf(&b, .black, &seq));
    b.place(cellIndex(kifuPos("A4")), .white);
    try testing.expectEqualSlices(Cell, &before, &cells);
}


test "liveWindowSet: 各点の inLiveWindow と一致する（乱数盤面）" {
    var prng = std.Random.DefaultPrng.init(0x5eed);
    const rnd = prng.random();
    for (0..300) |_| {
        var cells = [_]Cell{.empty} ** CELL_COUNT;
        const n = rnd.intRangeAtMost(u8, 0, 80);
        for (0..n) |_| {
            const idx = rnd.uintLessThan(u8, CELL_COUNT);
            cells[idx] = if (rnd.boolean()) .black else .white;
        }
        bitboard.initFromCells(&cells);
        for ([_]Cell{ .black, .white }) |color| {
            for ([_]u8{ 1, 2, 3 }) |min_own| {
                const set = liveWindowSet(color, min_own);
                for (0..CELL_COUNT) |i| {
                    try testing.expectEqual(inLiveWindow(&cells, @intCast(i), color, min_own), set.isSet(i));
                }
            }
        }
    }
}
