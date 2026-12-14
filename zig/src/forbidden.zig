// 連珠ルール判定モジュール（禁手専用ではない）
//
// 収録: `checkFive` / `checkOverline` / `isFiveLength`（五・長連）と
// `checkForbiddenMove`（黒の三三・四四・長連）。
//
// - **禁手判定は Zig 単一ソース**。TS 側の実装は #43 で物理削除済みで、
//   TS からは `src/logic/cpu/wasm/forbiddenAdapter.ts`（forbidden.wasm）経由で使う。
// - ⚠️ **五・長連の判定だけは TS にも実装がある**（`src/logic/renjuRules/core.ts` の
//   `checkFive` / `isFiveLength` / `checkOverline`）。片方だけ変更するとサイレントに
//   食い違う（#19 / #125 で実害）。両方を直し、パリティテスト
//   `src/logic/renjuRules/checkFiveParity.wasm.test.ts` が緑か確認すること。
const board_mod = @import("board.zig");
const jp = @import("jump_patterns.zig");
const std = @import("std");
const builtin = @import("builtin");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;

/// 4方向のペアインデックス（renjuRules の DIRECTION_PAIRS に対応）
/// [縦(0), 横(2), 斜め右(1), 斜め左(3)] — dirIndex の値
const DIRECTION_PAIR_INDICES = [4]u8{ 0, 2, 1, 3 };

/// 四四判定用の4方向ベクトル（縦, 横, ↘, ↙）
const FOUR_DIRECTION_VECTORS = [4]struct { dr: i8, dc: i8 }{
    .{ .dr = 1, .dc = 0 }, // 縦
    .{ .dr = 0, .dc = 1 }, // 横
    .{ .dr = 1, .dc = 1 }, // 斜め↘
    .{ .dr = 1, .dc = -1 }, // 斜め↙
};

/// 禁手の種類
pub const ForbiddenType = enum(u8) {
    none = 0,
    overline = 1,
    double_four = 2,
    double_three = 3,
};

/// 禁手判定の再帰コンテキスト
/// 循環参照検出とキャッシュ用
///
/// キャッシュは盤ごとに持つ。ウソの三の検証は石を仮置きした盤で達四点を判定するので、
/// 仮置きの深さ（`depth`）ごとに盤が違う。深い盤での判定を浅い盤で使い回すと誤る
/// （H8 と J8 を置いた盤で四四の点を、H8 だけの盤でも禁手とみなし、三三を見逃した）。
/// 仮置きのたびに、その深さのキャッシュを空にする。
const ForbiddenContext = struct {
    /// キャッシュを持つ仮置きの深さの上限（これより深い盤ではキャッシュしない）
    const MAX_CACHED_DEPTH = 8;

    /// 現在判定中のマス（循環参照検出）。`in_progress_ready` が false の間は未初期化
    /// （根の判定は仮置きに入るまで参照しないので、`enter` で初めて空にする）
    in_progress: [225]bool = undefined,
    in_progress_ready: bool = false,
    /// 根（判定を頼まれた点）。遅延初期化時に判定中として立てる
    root: u16 = 0,
    /// 仮置きの深さ（0 = 判定を頼まれた盤）
    depth: u8 = 0,
    /// 深さごとのキャッシュ: 0=未計算, 1=禁手でない, 2=禁手。深さ 1 以降は `enter` で
    /// 空にしてから使うので、初期化しない（禁手判定は頻繁に呼ばれる）
    cache: [MAX_CACHED_DEPTH][225]u8 = undefined,

    fn init() ForbiddenContext {
        var ctx = ForbiddenContext{ .in_progress_ready = true };
        ctx.in_progress = [_]bool{false} ** 225;
        ctx.cache[0] = [_]u8{0} ** 225;
        return ctx;
    }

    /// 石を仮置きした盤に入る（その深さのキャッシュを空にする）
    fn enter(self: *ForbiddenContext) void {
        if (!self.in_progress_ready) {
            self.in_progress = [_]bool{false} ** 225;
            self.in_progress[self.root] = true;
            self.in_progress_ready = true;
        }
        self.depth += 1;
        if (self.depth < MAX_CACHED_DEPTH) self.cache[self.depth] = [_]u8{0} ** 225;
    }

    fn leave(self: *ForbiddenContext) void {
        self.depth -= 1;
    }

    fn cached(self: *ForbiddenContext, key: u16) u8 {
        return if (self.depth < MAX_CACHED_DEPTH) self.cache[self.depth][key] else 0;
    }

    fn store(self: *ForbiddenContext, key: u16, value: u8) void {
        if (self.depth < MAX_CACHED_DEPTH) self.cache[self.depth][key] = value;
    }
};

/// 連の長さが「五」かどうか（色別の連珠ルール）
///
/// - 黒: ちょうど 5（6 以上は長連＝禁手なので五ではない）
/// - 白: 5 以上（白に長連の制限は無い＝長連も勝ち）
///
/// 「五」の定義の SSoT（issue #125）。`checkFive` と `threats.collectLineFivePoints`
/// はこの述語を経由すること。TS 側の SSoT は `src/logic/renjuRules/core.ts` の
/// `isFiveLength`。
///
/// `.empty` を渡された場合は false（`else` で白扱いすると、空点を数える
/// `getLineLength(.empty)` が空盤でも五を返してしまうため）。
pub fn isFiveLength(length: u8, color: Cell) bool {
    return if (color == .white) length >= 5 else length == 5;
}

/// 連の長さが「長連」かどうか（色別の連珠ルール）
///
/// - 黒: 6 以上（＝禁手。五でも四でもない）
/// - 白: 常に false（白に長連の制限は無い。6 連以上は `isFiveLength` で五になる）
///
/// `isFiveLength` の対となる述語（issue #132）。評価・move ordering・プロスペクトが
/// 「黒の長連」を弾く箇所はこの述語を経由すること。TS 側の SSoT は
/// `src/logic/renjuRules/core.ts` の `isOverlineLength`。
///
/// `.empty` は黒扱いになるが、呼び出し元は必ず実際の石の色を渡す
/// （`isFiveLength` と同じく空点を数える経路では使わない）。
pub fn isOverlineLength(length: u8, color: Cell) bool {
    return color != .white and length >= 6;
}

/// 五連をチェック（白は長連＝6連以上も五）
pub fn checkFive(cells: []const Cell, row: u8, col: u8, color: Cell) bool {
    // `.empty` は「石の色」ではない。getLineLength は空点も数えるので、
    // ガードしないと空マスが 5 つ並んだだけで五になってしまう。
    if (color == .empty) return false;
    for (DIRECTION_PAIR_INDICES) |dir_index| {
        if (isFiveLength(jp.getLineLength(cells, row, col, dir_index, color), color)) return true;
    }
    return false;
}

/// 長連（6個以上）をチェック��黒のみ）
pub fn checkOverline(cells: []const Cell, row: u8, col: u8) bool {
    for (DIRECTION_PAIR_INDICES) |dir_index| {
        if (jp.getLineLength(cells, row, col, dir_index, .black) >= 6) return true;
    }
    return false;
}

/// 配置点を通る 1 方向の 11 マス窓（bit k = offset k-5）。配置点（bit 5）は黒として扱い、
/// 盤外は black / empty とも 0。
const LineWindow = struct { black: u16, empty: u16 };

/// `FOUR_DIRECTION_VECTORS[d]` の正方向・負方向に当たる `jp.DIRECTIONS_8` の番号
const FOUR_DIR_POS8 = [4]u8{ 4, 2, 3, 5 };
const FOUR_DIR_NEG8 = [4]u8{ 0, 6, 7, 1 };

/// `FOUR_DIRECTION_VECTORS[d]` 方向の窓を読む（盤端までの歩数を表で引き、範囲内だけ読む）
fn readLineWindow(cells: []const Cell, row: u8, col: u8, comptime d: usize) LineWindow {
    const dir = FOUR_DIRECTION_VECTORS[d];
    const stride: i16 = comptime @as(i16, dir.dr) * BOARD_SIZE + dir.dc;
    comptime std.debug.assert(jp.STRIDE_8[FOUR_DIR_POS8[d]] == stride and jp.STRIDE_8[FOUR_DIR_NEG8[d]] == -stride);
    const base: i16 = @as(i16, row) * BOARD_SIZE + col;
    const steps = &jp.EDGE_STEPS_8[@intCast(base)];
    const pos_steps = steps[FOUR_DIR_POS8[d]];
    const neg_steps = steps[FOUR_DIR_NEG8[d]];
    var black: u16 = 1 << 5;
    var empty: u16 = 0;
    inline for (0..11) |k| {
        if (k != 5) {
            const offset: i16 = @as(i16, k) - 5;
            const inside = if (offset > 0) pos_steps >= offset else neg_steps >= -offset;
            if (inside) {
                const cell = cells[@intCast(base + offset * stride)];
                black |= @as(u16, @intFromBool(cell == .black)) << k;
                empty |= @as(u16, @intFromBool(cell == .empty)) << k;
            }
        }
    }
    return .{ .black = black, .empty = empty };
}

/// `FOUR_DIRECTION_VECTORS[d]` に当たる `bitboard.CELL_LINES` の方向（0=横, 1=縦, 2=右下, 3=右上）。
/// どちらもライン上のビット位置が `FOUR_DIRECTION_VECTORS[d]` の正方向に増える
const BITBOARD_DIR = [4]usize{ 1, 0, 2, 3 };

/// `readLineWindow` のビットボード版（盤とビットボードが一致しているときだけ使う。配置点は空点）
fn readLineWindowFromBitboard(row: u8, col: u8, comptime d: usize) LineWindow {
    const info = bitboard.CELL_LINES[@as(usize, row) * BOARD_SIZE + col][BITBOARD_DIR[d]];
    const len: u5 = bitboard.LINE_LENGTHS[info.line_index];
    const black_line: u32 = bitboard.global_bb.black[info.line_index];
    const white_line: u32 = bitboard.global_bb.white[info.line_index];
    const empty_line: u32 = ((@as(u32, 1) << len) - 1) & ~(black_line | white_line);
    // ライン上の位置 p は窓の bit p - bit_pos + 5（左に 5 マスの余白を付けて切り出す）
    const black: u16 = @intCast(((black_line << 5) >> info.bit_pos) & 0x7FF);
    const empty: u16 = @intCast(((empty_line << 5) >> info.bit_pos) & 0x7FF);
    return .{ .black = black | (1 << 5), .empty = empty & ~@as(u16, 1 << 5) };
}

/// 指定方向の「異なる4石セットの真の四」を数える
///
/// 配置点 (row, col) を含む 5-cell ウィンドウを 5個 (start offset = -4..0) 列挙し、
/// 各ウィンドウが「自色4石 + 空き1マス、相手石・盤外なし」を満たすかチェックする。
/// 該当ウィンドウについて:
/// - 4石位置の bitmask で重複排除（同じ4石セットは1つの四として扱う）
/// - 完成形が長連 (overline) にならないか検証（隣接マス start-1 / start+5 が黒でない）
///
/// 既存の `checkOpenPattern.four` / `checkJumpFour` は方向ごとに bool しか返さず、
/// 同方向に4石セットが異なる複数の四（飛び四×2 や 連続四＋飛び四）を区別できないため
/// ここでは独自に 5-cell ウィンドウ列挙する（Issue #19）。
///
/// 盤は offset -5..5 の 11 マスを 1 回だけ読んでビット列にし、窓はビット演算で判定する
/// （窓ごとにセルを読み直す旧実装 `countDistinctFoursInDirectionReference` と結果は同一。
/// 一致は乱数局面のテストで固定）。配置点以外の黒が窓内に 3 個未満なら四は作れないので 0。
///
/// stack 上の固定配列で dedupe するため alloc-free。
fn countDistinctFoursInDirection(
    cells: []const Cell,
    row: u8,
    col: u8,
    dr: i8,
    dc: i8,
) u8 {
    // bit k = offset k-5。配置点（offset 0 = bit 5）は黒として扱う。盤外は black/empty とも 0。
    var black: u16 = 1 << 5;
    var empty: u16 = 0;
    inline for (0..11) |k| {
        if (k != 5) {
            const offset: i32 = @as(i32, k) - 5;
            const r: i32 = @as(i32, row) + offset * @as(i32, dr);
            const c: i32 = @as(i32, col) + offset * @as(i32, dc);
            if (r >= 0 and r < BOARD_SIZE and c >= 0 and c < BOARD_SIZE) {
                const cell = cells[@intCast(r * BOARD_SIZE + c)];
                black |= @as(u16, @intFromBool(cell == .black)) << k;
                empty |= @as(u16, @intFromBool(cell == .empty)) << k;
            }
        }
    }
    return countDistinctFoursInWindow(.{ .black = black, .empty = empty });
}

/// `countDistinctFoursInDirection` の窓版（窓は `readLineWindow` と同じ並び）
fn countDistinctFoursInWindow(w: LineWindow) u8 {
    const black = w.black;
    const empty = w.empty;
    // 四の窓（offset -4..4 = bit 1..9）に配置点以外の黒が 3 個以上必要
    if (@popCount(black & 0b01111011110) < 3) return 0;

    var masks: [5]u16 = undefined;
    var is_real: [5]bool = undefined;
    var mask_count: u8 = 0;

    // start offset s（-4..0）の窓 = bit s+5 .. s+9
    inline for (1..6) |lo| {
        const window: u16 = 0x1F << lo;
        const stones = black & window;
        if (@popCount(stones) == 4 and @popCount(empty & window) == 1) {
            // 完成形の長連チェック: 窓の外側の隣（bit lo-1, lo+5）が黒なら長連（ウソの四）
            const window_is_real = black & ((1 << (lo - 1)) | (1 << (lo + 5))) == 0;
            var found = false;
            var k: u8 = 0;
            while (k < mask_count) : (k += 1) {
                if (masks[k] == stones) {
                    if (window_is_real) is_real[k] = true;
                    found = true;
                    break;
                }
            }
            if (!found) {
                masks[mask_count] = stones;
                is_real[mask_count] = window_is_real;
                mask_count += 1;
            }
        }
    }

    var real_count: u8 = 0;
    var k: u8 = 0;
    while (k < mask_count) : (k += 1) {
        if (is_real[k]) real_count += 1;
    }
    return real_count;
}

/// 四四をチェック（2つ以上の真の四ができるか）
/// 同方向に 4石セットが異なる複数の四が成立する場合もそれぞれカウントする。
/// 連続四・飛び四を区別せず、5-cell ウィンドウ列挙で統一的に判定する。
fn checkDoubleFour(cells: []const Cell, row: u8, col: u8) bool {
    var total: u8 = 0;
    for (FOUR_DIRECTION_VECTORS) |dir| {
        total += countDistinctFoursInDirection(cells, row, col, dir.dr, dir.dc);
        if (total >= 2) return true;
    }
    return false;
}

/// 三が「本物の三」かどうかを検証
/// 達四点のいずれかが禁点でなく、かつ達四になるなら有効
fn isValidThreeConsecutive(
    comptime mode: Mode,
    cells: []Cell,
    row: u8,
    col: u8,
    dir_index: u8,
    ctx: *ForbiddenContext,
) bool {
    const sfp = jp.getConsecutiveThreeStraightFourPoints(cells, row, col, dir_index, .black);
    if (sfp.count == 0) return false;

    // 元の位置に黒石を仮置き
    const orig_idx = @as(u16, row) * BOARD_SIZE + col;
    const original = cells[orig_idx];
    cells[orig_idx] = .black;
    ctx.enter();
    defer ctx.leave();

    var valid = false;
    var i: u8 = 0;
    while (i < sfp.count) : (i += 1) {
        const p = sfp.points[i];
        // 達四点が禁点でないかチェック
        const forbidden = checkForbiddenMoveRecursive(mode, cells, p.row, p.col, ctx);
        if (forbidden != .none) continue;
        // 達四判定
        if (jp.checkStraightFour(cells, p.row, p.col, dir_index, .black)) {
            valid = true;
            break;
        }
    }

    // 復元
    cells[orig_idx] = original;
    return valid;
}

/// 跳び三が「本物の三」かどうかを検証
fn isValidThreeJump(
    comptime mode: Mode,
    cells: []Cell,
    row: u8,
    col: u8,
    dir_index: u8,
    ctx: *ForbiddenContext,
) bool {
    const sfp = jp.getJumpThreeStraightFourPoints(cells, row, col, dir_index, .black);
    if (!sfp.found) return false;

    // 元の位置に黒石を仮置き
    const orig_idx = @as(u16, row) * BOARD_SIZE + col;
    const original = cells[orig_idx];
    cells[orig_idx] = .black;
    ctx.enter();
    defer ctx.leave();

    const p = sfp.point;
    // 達四点が禁点でないかチェック
    const forbidden = checkForbiddenMoveRecursive(mode, cells, p.row, p.col, ctx);
    var valid = false;
    if (forbidden == .none) {
        valid = jp.checkStraightFour(cells, p.row, p.col, dir_index, .black);
    }

    // 復元
    cells[orig_idx] = original;
    return valid;
}

/// 禁手判定の実装の選択。`.window` が本番（方向ごとの 11 マス窓を 1 回だけ読んでビット演算で
/// 判定する）。`.reference` は窓化する前の実装で、一致の確認（テスト・安全検査つきビルド）にだけ使う。
const Mode = enum { window, reference };

/// 方向ごとの三・四の分類（三三の判定で使う）
const DirectionShape = struct {
    /// 四（連続四 `checkOpenPattern.four` または跳び四 `checkJumpFour`）
    four: bool,
    /// 連続の活三（`checkOpenPattern.open3`）
    open3: bool,
    /// 跳び三（`checkJumpThree`）
    jump3: bool,
};

/// 方向ごとの三・四の分類（`jp` のセル走査版）
fn directionShapeReference(cells: []const Cell, row: u8, col: u8, dir_index: u8) DirectionShape {
    const pattern = jp.checkOpenPattern(cells, row, col, dir_index, .black);
    return .{
        .four = pattern.four or jp.checkJumpFour(cells, row, col, dir_index, .black),
        .open3 = pattern.open3,
        .jump3 = jp.checkJumpThree(cells, row, col, dir_index, .black),
    };
}

/// 窓の offset（-5..5）を窓のビットにする
fn offsetBits(comptime offsets: []const i8) u16 {
    var bits: u16 = 0;
    for (offsets) |o| bits |= @as(u16, 1) << @intCast(@as(i8, 5) + o);
    return bits;
}

/// 窓のパターン（`black` の位置がすべて黒、`empty` の位置がすべて空）
const WindowPattern = struct { black: u16, empty: u16 };

fn pat(comptime black: []const i8, comptime empty: []const i8) WindowPattern {
    return .{ .black = offsetBits(black), .empty = offsetBits(empty) };
}

/// `jp.checkJumpThree` のパターン（同関数の 6 個の if を offset のまま写したもの）
const JUMP_THREE_PATTERNS = [_]WindowPattern{
    // ・●●・●・
    pat(&.{ -3, -2 }, &.{ -4, -1, 1 }),
    pat(&.{ -1, 2 }, &.{ -2, 1, 3 }),
    pat(&.{ 1, 3 }, &.{ -1, 2, 4 }),
    // ・●・●●・
    pat(&.{ -3, -1 }, &.{ -4, -2, 1 }),
    pat(&.{ -2, 1 }, &.{ -3, -1, 2 }),
    pat(&.{ 2, 3 }, &.{ -1, 1, 4 }),
};

fn matchesAny(w: LineWindow, comptime patterns: []const WindowPattern) bool {
    inline for (patterns) |p| {
        if (w.black & p.black == p.black and w.empty & p.empty == p.empty) return true;
    }
    return false;
}

/// 配置点を通る黒の連の長さ（窓の中で数える。両側とも 5 で頭打ちなので 6 以上は「6 以上」の意味）
fn runThroughCenter(w: LineWindow) u8 {
    const up: u8 = @ctz(~(w.black >> 6));
    const down: u8 = @clz(~(w.black << 11));
    return 1 + up + down;
}

/// 方向ごとの三・四の分類（窓版）。`jp` の 3 関数は配置点から ±5 マスまでしか見ず、どの形も
/// 左右対称なので窓の向きによらない（一致は乱数局面のテストで固定）
fn directionShape(w: LineWindow) DirectionShape {
    const run = RunEnds.of(w);
    return .{
        .four = run.isFour() or hasJumpFour(w),
        .open3 = run.isOpenThree(),
        .jump3 = matchesAny(w, &JUMP_THREE_PATTERNS),
    };
}

/// 配置点を通る黒の連の長さと、その両外側の隣が空点か（`jp.checkOpenPattern` の窓版）
const RunEnds = struct {
    total: u8,
    end_up: bool,
    end_down: bool,

    fn of(w: LineWindow) RunEnds {
        const up: u8 = @ctz(~(w.black >> 6));
        const down: u8 = @clz(~(w.black << 11));
        // 連が窓の端まで届くときは total >= 6 なので、隣は見なくてよい
        return .{
            .total = 1 + up + down,
            .end_up = up < 5 and (w.empty >> @intCast(6 + up)) & 1 != 0,
            .end_down = down < 5 and (w.empty >> @intCast(4 - down)) & 1 != 0,
        };
    }

    /// 連続四（`checkOpenPattern.four`）
    fn isFour(self: RunEnds) bool {
        return self.total == 4 and (self.end_up or self.end_down);
    }

    /// 連続の活三（`checkOpenPattern.open3`）
    fn isOpenThree(self: RunEnds) bool {
        return self.total == 3 and self.end_up and self.end_down;
    }
};

/// 跳び四（`jp.checkJumpFour`）: 配置点を含む 5 マス窓のどれかが、黒 4 個と、両端でない位置の
/// 空点 1 個からなる（同関数の 12 個の形 ●●●・● / ●●・●● / ●・●●● × 配置点の位置と同じ）
fn hasJumpFour(w: LineWindow) bool {
    // 窓（offset -4..4）に配置点以外の黒が 3 個以上必要
    if (@popCount(w.black & 0b01111011110) < 3) return false;
    inline for (1..6) |lo| {
        const missing = (@as(u16, 0x1F) << lo) & ~w.black;
        const interior: u16 = @as(u16, 0x0E) << lo;
        if (@popCount(missing) == 1 and missing & interior != 0 and w.empty & missing != 0) return true;
    }
    return false;
}

/// 方向ごとの三の種類（三三の判定で数える分類）
const ThreeKind = enum { none, consecutive, jump };

/// 分類から三の種類を決める（四の方向は三ではない。連続三があれば跳び三は見ない）
fn threeKindOfShape(shape: DirectionShape) ThreeKind {
    if (shape.four) return .none;
    if (shape.open3) return .consecutive;
    if (shape.jump3) return .jump;
    return .none;
}

/// `threeKindOfShape(directionShape(w))` と同じ結果を、要る分類だけ計算して返す
fn threeKindOfWindow(w: LineWindow) ThreeKind {
    const run = RunEnds.of(w);
    if (run.isFour() or hasJumpFour(w)) return .none;
    if (run.isOpenThree()) return .consecutive;
    if (matchesAny(w, &JUMP_THREE_PATTERNS)) return .jump;
    return .none;
}

/// `mayBeThree` の表: 窓の offset -4..4（bit 1..9）を 9 ビットにした値ごとの結果
const MAY_BE_THREE: [512]bool = blk: {
    @setEvalBranchQuota(20_000);
    var table: [512]bool = undefined;
    for (0..512) |bits| {
        const others = bits & ~@as(usize, 1 << 4);
        var hit = false;
        for (0..5) |lo| {
            if (@popCount(others & (@as(usize, 0x1F) << lo)) >= 2) hit = true;
        }
        table[bits] = hit;
    }
    break :blk table;
};

/// 三（連続三・跳び三）の必要条件: 配置点を含む 5 マス窓のどれかに、配置点以外の黒が 2 個以上
fn mayBeThree(w: LineWindow) bool {
    return MAY_BE_THREE[(w.black >> 1) & 0x1FF];
}

/// `DIRECTION_PAIR_INDICES` の dir_index（jp の方向）→ `FOUR_DIRECTION_VECTORS` の窓の番号
/// （0=縦→0, 1=右上/左下→3, 2=横→1, 3=右下→2）
const WINDOW_OF_DIR_INDEX = [4]u8{ 0, 3, 1, 2 };

/// 三三をチェック（2つ以上の有効な活三ができるか）
fn checkDoubleThree(
    comptime mode: Mode,
    cells: []Cell,
    row: u8,
    col: u8,
    ctx: *ForbiddenContext,
    windows: *const [4]LineWindow,
) bool {
    const ThreeInfo = struct {
        dir_index: u8,
        is_jump: bool,
    };
    var threes: [4]ThreeInfo = undefined;
    var three_count: u8 = 0;

    if (mode == .window) {
        // 三になり得る方向が 2 つ未満なら三三はない
        var candidates: u8 = 0;
        inline for (windows) |w| candidates += @intFromBool(mayBeThree(w));
        if (candidates < 2) return false;
    }

    for (DIRECTION_PAIR_INDICES) |dir_index| {
        // この方向が四なら三ではない。連続三がなければ跳び三を見る
        const kind = switch (mode) {
            .window => blk: {
                const w = windows[WINDOW_OF_DIR_INDEX[dir_index]];
                if (!mayBeThree(w)) continue;
                break :blk threeKindOfWindow(w);
            },
            .reference => threeKindOfShape(directionShapeReference(cells, row, col, dir_index)),
        };
        switch (kind) {
            .none => {},
            .consecutive, .jump => {
                threes[three_count] = .{ .dir_index = dir_index, .is_jump = kind == .jump };
                three_count += 1;
            },
        }
    }

    if (three_count < 2) return false;

    // ウソの三を除外して有効な三をカウント
    var valid_count: u8 = 0;
    var i: u8 = 0;
    while (i < three_count) : (i += 1) {
        const three = threes[i];
        const valid = if (three.is_jump)
            isValidThreeJump(mode, cells, row, col, three.dir_index, ctx)
        else
            isValidThreeConsecutive(mode, cells, row, col, three.dir_index, ctx);
        if (valid) {
            valid_count += 1;
            if (valid_count >= 2) return true;
        }
    }

    return false;
}

/// 再帰的な禁手判定（循環参照検出付き）
fn checkForbiddenMoveRecursive(comptime mode: Mode, cells: []Cell, row: u8, col: u8, ctx: *ForbiddenContext) ForbiddenType {
    const key = @as(u16, row) * BOARD_SIZE + col;

    // 循環参照検出
    if (ctx.in_progress[key]) return .none;

    // キャッシュ確認
    const hit = ctx.cached(key);
    if (hit != 0) {
        return if (hit == 1) .none else .double_three;
    }

    // 空でなければスキップ
    if (cells[key] != .empty) return .none;

    // 判定中としてマーク
    ctx.in_progress[key] = true;

    const result = checkForbiddenMoveInternal(mode, cells, row, col, ctx);

    ctx.in_progress[key] = false;
    ctx.store(key, if (result == .none) 1 else 2);

    return result;
}

/// 禁手判定の内部実装
fn checkForbiddenMoveInternal(comptime mode: Mode, cells: []Cell, row: u8, col: u8, ctx: *ForbiddenContext) ForbiddenType {
    switch (mode) {
        .reference => {
            // 五連ができる手は禁手ではない
            if (checkFive(cells, row, col, .black)) return .none;
            // 長連チェック
            if (checkOverline(cells, row, col)) return .overline;
            // 四四チェック
            if (checkDoubleFour(cells, row, col)) return .double_four;
            // 三三チェック
            if (checkDoubleThree(.reference, cells, row, col, ctx, undefined)) return .double_three;
            return .none;
        },
        .window => {
            // 4 方向の窓を 1 回ずつ読み、五・長連・四四・三三の判定で使い回す
            var windows: [4]LineWindow = undefined;
            inline for (0..4) |d| windows[d] = readLineWindow(cells, row, col, d);
            return checkForbiddenMoveByWindows(cells, row, col, ctx, &windows);
        },
    }
}

/// 窓を読んだ後の禁手判定（`checkForbiddenMoveInternal(.window, ...)` の本体）
fn checkForbiddenMoveByWindows(cells: []Cell, row: u8, col: u8, ctx: *ForbiddenContext, windows: *const [4]LineWindow) ForbiddenType {
    // 五連ができる手は禁手ではない（どの方向かに五があれば、ほかの方向の長連より優先）
    var overline = false;
    inline for (windows) |w| {
        const len = runThroughCenter(w);
        if (len == 5) return .none;
        if (len >= 6) overline = true;
    }
    if (overline) return .overline;

    // 四四チェック
    var fours: u8 = 0;
    inline for (windows) |w| {
        fours += countDistinctFoursInWindow(w);
        if (fours >= 2) return .double_four;
    }

    // 三三チェック
    if (checkDoubleThree(.window, cells, row, col, ctx, windows)) return .double_three;
    return .none;
}

/// 探索の間だけ true。ビットボード（`line_lookup`）が盤と同期しているときに限り、
/// 四も三三も作り得ない点を本判定の前に `.none` と返す（探索中の呼び出しの約 4 割）。
/// メインスレッド用の thin wasm などビットボードを持たない呼び出しでは false のまま。
pub var search_prefilter: bool = false;
const ll_prefilter = @import("line_lookup.zig");
const bitboard = @import("bitboard.zig");

/// 禁手判定（公開API）
pub fn checkForbiddenMove(cells: []Cell, row: u8, col: u8) ForbiddenType {
    if (search_prefilter and cells[@as(u16, row) * BOARD_SIZE + col] == .empty and
        !ll_prefilter.mayCreateFour(row, col, .black) and
        !ll_prefilter.mayCreateDoubleThree(row, col, .black))
    {
        // 足切りは必要条件。安全検査つきビルド（テスト）では本判定と一致することを確かめる
        if (std.debug.runtime_safety) {
            var check = ForbiddenContext.init();
            std.debug.assert(checkForbiddenMoveRecursive(.reference, cells, row, col, &check) == .none);
        }
        return .none;
    }
    if (std.debug.runtime_safety) {
        // 窓版は旧実装（セル走査）と一致すること
        var check = ForbiddenContext.init();
        const want = checkForbiddenMoveRecursive(.reference, cells, row, col, &check);
        std.debug.assert(checkForbiddenMoveRoot(cells, row, col, search_prefilter) == want);
    }
    return checkForbiddenMoveRoot(cells, row, col, search_prefilter);
}

/// 根（判定を頼まれた点）の判定。`checkForbiddenMoveRecursive` を深さ 0 で呼ぶのと同じ結果になる:
/// 深さ 0 の判定は根だけなので、キャッシュは常に未計算で、書いても読む者がいない。循環参照検出の
/// `in_progress` は仮置き（三の検証）に入るまで読まれないので、初期化を `enter` まで遅らせる
/// （ほとんどの呼び出しは五・長連・四四・三が 2 方向未満のどれかで終わり、450 バイトの初期化が無駄になる）。
///
/// `bitboard_synced` のときは根の窓を盤でなくビットボードから切り出す（仮置きの先の盤は
/// ビットボードと一致しないので、再帰の中は盤から読む）。
fn checkForbiddenMoveRoot(cells: []Cell, row: u8, col: u8, bitboard_synced: bool) ForbiddenType {
    const key = @as(u16, row) * BOARD_SIZE + col;
    if (cells[key] != .empty) return .none;
    var ctx = ForbiddenContext{ .root = key };
    var windows: [4]LineWindow = undefined;
    if (bitboard_synced) {
        inline for (0..4) |d| {
            windows[d] = readLineWindowFromBitboard(row, col, d);
            if (std.debug.runtime_safety) std.debug.assert(std.meta.eql(windows[d], readLineWindow(cells, row, col, d)));
        }
    } else {
        inline for (0..4) |d| windows[d] = readLineWindow(cells, row, col, d);
    }
    return checkForbiddenMoveByWindows(cells, row, col, &ctx, &windows);
}

/// その空点に `color` が実際に着手できるか（「打てる点か」の SSoT）
///
/// - 白: 禁手が無いので常に打てる。
/// - 黒: 五連ができる点は禁手に優先して合法。それ以外は三三・四四・長連なら打てない。
///
/// `checkForbiddenMoveInternal` 自身も五連を `.none` に落とすので `checkFive` を
/// 先に見なくても結果は同じだが、重い禁手判定を短絡できるので順序はこのまま
/// （`move_gen.zig` の黒番候補フィルタが以前から使っている順序）。
///
/// **対象が空点のうちに呼ぶこと**（`checkForbiddenMove` は空でないマスに `.none` を返す）。
///
/// 呼び出し元: `move_gen.generateMoves`（候補生成）/ `vct.blockIsPlayable`（issue #146）/
/// `quiescence.forcedBlockOrLoss`・`quiescence.generateTacticalMoves`（issue #142）。
pub fn isPlayable(cells: []Cell, row: u8, col: u8, color: Cell) bool {
    if (color != .black) return true;
    if (checkFive(cells, row, col, .black)) return true;
    return checkForbiddenMove(cells, row, col) == .none;
}

// === Zig unit tests ===

test "checkFive: 5連検出" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    // (7,8) に置くと5連
    try std.testing.expect(checkFive(&cells, 7, 8, .black));
    // (7,3) に置くと 5連 (7,3-7)
    try std.testing.expect(checkFive(&cells, 7, 3, .black));
    // (7,9) に置いても5連にならない（4+1=5ではなく、離れている）
    try std.testing.expect(!checkFive(&cells, 7, 9, .black));
}

// #125: 白に長連禁手はないので、白の 6 連以上は五（＝勝ち）。黒はちょうど 5 のみ。
test "checkFive: 白の長連（6連以上）は五" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 白 6 連（col 4..9）のうち col 9 が最後の着手
    var c: u8 = 4;
    while (c <= 8) : (c += 1) cells[7 * BOARD_SIZE + c] = .white;
    cells[7 * BOARD_SIZE + 9] = .white;
    try std.testing.expect(checkFive(&cells, 7, 9, .white));

    // 同形の黒は長連なので五ではない
    var black_cells = [_]Cell{.empty} ** CELL_COUNT;
    var bc: u8 = 4;
    while (bc <= 9) : (bc += 1) black_cells[7 * BOARD_SIZE + bc] = .black;
    try std.testing.expect(!checkFive(&black_cells, 7, 9, .black));
}

test "isFiveLength: 色ごとの五の定義（.empty は常に false 側）" {
    try std.testing.expect(!isFiveLength(4, .black));
    try std.testing.expect(isFiveLength(5, .black));
    try std.testing.expect(!isFiveLength(6, .black));

    try std.testing.expect(!isFiveLength(4, .white));
    try std.testing.expect(isFiveLength(5, .white));
    try std.testing.expect(isFiveLength(6, .white));

    // .empty は石の色ではない。白扱い（>= 5）で拾わないこと
    try std.testing.expect(!isFiveLength(6, .empty));
    try std.testing.expect(!isFiveLength(7, .empty));
}

test "checkFive: .empty は空盤でも五にならない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    const cells = [_]Cell{.empty} ** CELL_COUNT;
    try std.testing.expect(!checkFive(&cells, 7, 7, .empty));
}

test "checkFive: #125 実測例 白 _WWWW_W のギャップを埋めると五" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // col2..5 白, col6 空, col7 白
    for ([_]u8{ 2, 3, 4, 5, 7 }) |c| cells[7 * BOARD_SIZE + c] = .white;
    // col6 に白を置くと col2..7 の 6 連
    cells[7 * BOARD_SIZE + 6] = .white;
    try std.testing.expect(checkFive(&cells, 7, 6, .white));
}

test "checkOverline: ���連検出" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 3] = .black;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    // (7,8) に置くと6連
    try std.testing.expect(checkOverline(&cells, 7, 8));
}

test "checkForbiddenMove: 長連禁" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 3] = .black;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 8), .overline);
}

test "checkForbiddenMove: 四四禁" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 横: (7,4),(7,5),(7,6) + 縦: (5,7),(6,7),(8,7) → (7,7)で四四
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[5 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    cells[8 * BOARD_SIZE + 7] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 7), .double_four);
}

// Issue #19 リグレッション: 同方向に 2つの異なる飛び四 (D_FGH と FGH_J) が成立
test "checkForbiddenMove: 同方向の2つの飛び四で四四禁" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // row=5 に col 3(D), 5(F), 7(H), 9(J) を黒、col 6(G) に置く
    // 配置後 row 5: ・・・●・●・●・●・・・・・
    // 飛び四 1: {3,5,6,7} (gap=4) → 5石(3..7)
    // 飛び四 2: {5,6,7,9} (gap=8) → 5石(5..9)
    // 異なる4石セットの真の四が同方向に2つ → 四四禁
    cells[5 * BOARD_SIZE + 3] = .black; // D
    cells[5 * BOARD_SIZE + 5] = .black; // F
    cells[5 * BOARD_SIZE + 7] = .black; // H
    cells[5 * BOARD_SIZE + 9] = .black; // J
    try std.testing.expectEqual(checkForbiddenMove(&cells, 5, 6), .double_four);
}

// 完成形が長連になる「ウソの四」は四四にカウントしない
test "checkForbiddenMove: XXXX_X 配置はウソの四を含むため四四ではない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // row=7 に cols 4,5,6 黒、col 7 placed、col 9 黒（col 8 空き）
    // 連続四 {4,5,6,7}: gap=3→真の5、gap=8→col 9 が黒で長連 → 真
    // 飛び四 {5,6,7,9}: gap=8 のみ、col 4 が黒で長連 → ウソ
    // 真の四は1つだけ → 四四ではない
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 9] = .black;
    const result = checkForbiddenMove(&cells, 7, 7);
    // 長連にはならない (cols 4..7 = 4石 + col 9 で 5石、空 col 8 が間にあるので連続5ではない)
    // 四四でもない (真の四1つだけ)
    try std.testing.expect(result != .double_four);
    try std.testing.expect(result != .overline);
}

test "checkForbiddenMove: 三三禁" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 横: (7,5),(7,6) + 縦: (5,7),(6,7) → (7,7) で両方向に活三（両端空き）= 三三
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[5 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 7), .double_three);
}

test "checkForbiddenMove: 深い仮置きの盤での判定を浅い盤で使い回さない（三三の見逃し）" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒 I8 K8 H7 H5 I7 G5 K7 L6。H8 は横の跳び三（達四点 J8）と縦の跳び三（達四点 H6）の三三。
    // H6 は H8 だけを置いた盤では四三で禁手でないが、H8 と J8 を置いた盤では四四になる。
    // J8 の判定の中で記録した「H6 は禁手」を、縦の三の検証（H8 だけの盤）に流用していた。
    const stones = [_][2]u8{
        .{ 7, 8 }, .{ 7, 10 }, .{ 8, 7 },  .{ 10, 7 },
        .{ 8, 8 }, .{ 10, 6 }, .{ 8, 10 }, .{ 9, 11 },
    };
    for (stones) |s| cells[@as(usize, s[0]) * BOARD_SIZE + s[1]] = .black;
    try std.testing.expectEqual(ForbiddenType.double_three, checkForbiddenMove(&cells, 7, 7));
}

test "checkForbiddenMove: 盤端付近の三三禁（例外・誤判定なし）" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 横: (1,2),(1,3) + 斜め: (3,2),(2,3) → (1,4) で両方向に活三 = 三三。盤端でも走ること。
    cells[1 * BOARD_SIZE + 2] = .black;
    cells[1 * BOARD_SIZE + 3] = .black;
    cells[3 * BOARD_SIZE + 2] = .black;
    cells[2 * BOARD_SIZE + 3] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 1, 4), .double_three);
}

test "checkForbiddenMove: 単独の活三は禁手ではない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 横の活三のみ → 三三ではない（none）
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 7), .none);
}

test "checkForbiddenMove: 五連は禁手ではない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 8), .none);
}

test "checkForbiddenMove: 空でないマスは禁手でない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;
    try std.testing.expectEqual(checkForbiddenMove(&cells, 7, 7), .none);
}

/// テスト用: セルを窓ごとに読み直す旧実装（`countDistinctFoursInDirection` との一致を乱数局面で確かめる）
/// 以下は旧実装の説明。
///
/// 指定方向の「異なる4石セットの真の四」を数える
///
/// 配置点 (row, col) を含む 5-cell ウィンドウを 5個 (start offset = -4..0) 列挙し、
/// 各ウィンドウが「自色4石 + 空き1マス、相手石・盤外なし」を満たすかチェックする。
/// 該当ウィンドウについて:
/// - 4石位置の bitmask で重複排除（同じ4石セットは1つの四として扱う）
/// - 完成形が長連 (overline) にならないか検証（隣接マス start-1 / start+5 が黒でない）
///
/// 既存の `checkOpenPattern.four` / `checkJumpFour` は方向ごとに bool しか返さず、
/// 同方向に4石セットが異なる複数の四（飛び四×2 や 連続四＋飛び四）を区別できないため
/// ここでは独自に 5-cell ウィンドウ列挙する（Issue #19）。
///
/// 仕様 SSoT: src/logic/renjuRules/forbiddenMoves.ts の countDistinctFoursInDirection と同期させること。
///
/// stack 上の固定配列で dedupe するため alloc-free。
fn countDistinctFoursInDirectionReference(
    cells: []const Cell,
    row: u8,
    col: u8,
    dr: i8,
    dc: i8,
) u8 {
    // 同一 stone set の bitmask が複数 window から出現する可能性があるため、
    // dedupe しつつ「いずれかの window が真の四（長連にならない）」かを記録する。
    var masks: [5]u16 = undefined;
    var is_real: [5]bool = undefined;
    var mask_count: u8 = 0;

    var start: i32 = -4;
    while (start <= 0) : (start += 1) {
        var stone_mask: u16 = 0;
        var stone_count: u8 = 0;
        var empty_count: u8 = 0;
        var window_valid = true;

        var i: u8 = 0;
        while (i < 5) : (i += 1) {
            const offset: i32 = start + @as(i32, i);
            const r: i32 = @as(i32, row) + offset * @as(i32, dr);
            const c: i32 = @as(i32, col) + offset * @as(i32, dc);
            if (r < 0 or r >= BOARD_SIZE or c < 0 or c >= BOARD_SIZE) {
                window_valid = false;
                break;
            }
            const idx: usize = @intCast(r * BOARD_SIZE + c);
            const cell: Cell = if (offset == 0) .black else cells[idx];
            if (cell == .black) {
                stone_mask |= (@as(u16, 1) << @intCast(offset + 4));
                stone_count += 1;
            } else if (cell == .empty) {
                empty_count += 1;
            } else {
                window_valid = false;
                break;
            }
        }

        if (!window_valid or stone_count != 4 or empty_count != 1) continue;

        // 完成形の長連チェック: 完成後の 5石は [start, start+4]、
        // 隣接マス (start-1, start+5) が黒なら長連 (ウソの四)
        const before_r: i32 = @as(i32, row) + (start - 1) * @as(i32, dr);
        const before_c: i32 = @as(i32, col) + (start - 1) * @as(i32, dc);
        const after_r: i32 = @as(i32, row) + (start + 5) * @as(i32, dr);
        const after_c: i32 = @as(i32, col) + (start + 5) * @as(i32, dc);
        const before_is_black = before_r >= 0 and before_r < BOARD_SIZE and
            before_c >= 0 and before_c < BOARD_SIZE and
            cells[@as(usize, @intCast(before_r * BOARD_SIZE + before_c))] == .black;
        const after_is_black = after_r >= 0 and after_r < BOARD_SIZE and
            after_c >= 0 and after_c < BOARD_SIZE and
            cells[@as(usize, @intCast(after_r * BOARD_SIZE + after_c))] == .black;
        const window_is_real = !before_is_black and !after_is_black;

        // dedupe: 同じ stone_mask が既にあれば、real 判定を OR 更新
        var found = false;
        var k: u8 = 0;
        while (k < mask_count) : (k += 1) {
            if (masks[k] == stone_mask) {
                if (window_is_real) is_real[k] = true;
                found = true;
                break;
            }
        }
        if (!found) {
            masks[mask_count] = stone_mask;
            is_real[mask_count] = window_is_real;
            mask_count += 1;
        }
    }

    var real_count: u8 = 0;
    var k: u8 = 0;
    while (k < mask_count) : (k += 1) {
        if (is_real[k]) real_count += 1;
    }
    return real_count;
}

test "countDistinctFoursInDirection: ビット化は旧実装（窓ごとのセル走査）と完全一致（乱数局面の全点・全方向）" {
    var prng = std.Random.DefaultPrng.init(0xd0b1_e4f4);
    const rand = prng.random();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    var nonzero: u32 = 0;
    for (0..2000) |_| {
        // 黒多めの密な局面（四・長連・盤端が頻出する）
        const density = rand.intRangeAtMost(u8, 20, 70);
        for (&cells) |*c| {
            const x = rand.uintLessThan(u8, 100);
            c.* = if (x < density) .black else if (x < density + density / 2) .white else .empty;
        }
        for (0..BOARD_SIZE) |r| {
            for (0..BOARD_SIZE) |c| {
                for (FOUR_DIRECTION_VECTORS) |dir| {
                    const want = countDistinctFoursInDirectionReference(&cells, @intCast(r), @intCast(c), dir.dr, dir.dc);
                    const got = countDistinctFoursInDirection(&cells, @intCast(r), @intCast(c), dir.dr, dir.dc);
                    try std.testing.expectEqual(want, got);
                    if (got > 0) nonzero += 1;
                }
            }
        }
    }
    try std.testing.expect(nonzero > 10000);
}

/// 乱数局面（黒多めの密な盤。禁手・盤端が頻出する）
fn randomForbiddenBoard(rand: std.Random, cells: *[board_mod.CELL_COUNT]Cell) void {
    const density = rand.intRangeAtMost(u8, 10, 60);
    for (cells) |*c| {
        const x = rand.uintLessThan(u8, 100);
        c.* = if (x < density) .black else if (x < density + density / 3) .white else .empty;
    }
}

test "directionShape: 窓版は jp のセル走査（checkOpenPattern / checkJumpFour / checkJumpThree）と完全一致" {
    var prng = std.Random.DefaultPrng.init(0x5a_be_3e);
    const rand = prng.random();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    var threes: u32 = 0;
    var fours: u32 = 0;
    for (0..1500) |_| {
        randomForbiddenBoard(rand, &cells);
        for (0..BOARD_SIZE) |r| {
            for (0..BOARD_SIZE) |c| {
                const idx = r * BOARD_SIZE + c;
                if (cells[idx] != .empty) continue;
                var windows: [4]LineWindow = undefined;
                inline for (0..4) |d| windows[d] = readLineWindow(&cells, @intCast(r), @intCast(c), d);
                for (DIRECTION_PAIR_INDICES) |dir_index| {
                    const want = directionShapeReference(&cells, @intCast(r), @intCast(c), dir_index);
                    const w = windows[WINDOW_OF_DIR_INDEX[dir_index]];
                    const got = directionShape(w);
                    try std.testing.expectEqual(want, got);
                    try std.testing.expectEqual(threeKindOfShape(want), threeKindOfWindow(w));
                    // 三の必要条件は三を取りこぼさない
                    if (want.open3 or want.jump3) try std.testing.expect(mayBeThree(w));
                    if (want.open3 or want.jump3) threes += 1;
                    if (want.four) fours += 1;
                }
            }
        }
    }
    try std.testing.expect(threes > 10000);
    try std.testing.expect(fours > 10000);
}

test "readLineWindow: 窓から数えた五・長連・四の数はセル走査の旧実装と完全一致" {
    var prng = std.Random.DefaultPrng.init(0x3ead_1e);
    const rand = prng.random();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    var fives: u32 = 0;
    var overlines: u32 = 0;
    for (0..1500) |_| {
        randomForbiddenBoard(rand, &cells);
        for (0..BOARD_SIZE) |r| {
            for (0..BOARD_SIZE) |c| {
                const idx = r * BOARD_SIZE + c;
                if (cells[idx] != .empty) continue;
                const row: u8 = @intCast(r);
                const col: u8 = @intCast(c);
                var any_five = false;
                var any_overline = false;
                inline for (0..4) |d| {
                    const w = readLineWindow(&cells, row, col, d);
                    const dir = FOUR_DIRECTION_VECTORS[d];
                    try std.testing.expectEqual(
                        countDistinctFoursInDirectionReference(&cells, row, col, dir.dr, dir.dc),
                        countDistinctFoursInWindow(w),
                    );
                    const len = runThroughCenter(w);
                    if (len == 5) any_five = true;
                    if (len >= 6) any_overline = true;
                }
                try std.testing.expectEqual(checkFive(&cells, row, col, .black), any_five);
                try std.testing.expectEqual(checkOverline(&cells, row, col), any_overline);
                if (any_five) fives += 1;
                if (any_overline) overlines += 1;
            }
        }
    }
    try std.testing.expect(fives > 10000);
    try std.testing.expect(overlines > 10000);
}

test "checkForbiddenMove: 窓版は旧実装（セル走査）と完全一致（乱数局面の全空点。三三の検証の再帰を含む）" {
    var prng = std.Random.DefaultPrng.init(0xf0b1_dd3);
    const rand = prng.random();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    var counts = [_]u32{0} ** 4;
    for (0..1500) |_| {
        randomForbiddenBoard(rand, &cells);
        for (0..BOARD_SIZE) |r| {
            for (0..BOARD_SIZE) |c| {
                if (cells[r * BOARD_SIZE + c] != .empty) continue;
                var ref_ctx = ForbiddenContext.init();
                const want = checkForbiddenMoveRecursive(.reference, &cells, @intCast(r), @intCast(c), &ref_ctx);
                const got = checkForbiddenMoveRoot(&cells, @intCast(r), @intCast(c), false);
                try std.testing.expectEqual(want, got);
                counts[@intFromEnum(got)] += 1;
            }
        }
    }
    // 禁手の種類がどれも十分出ている（空振りのテストになっていない）
    for (counts[1..]) |n| try std.testing.expect(n > 1000);
}

test "readLineWindowFromBitboard: ビットボード版は盤から読む窓と完全一致（乱数局面の全空点・全方向）" {
    var prng = std.Random.DefaultPrng.init(0xb17_b0a4d);
    const rand = prng.random();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    for (0..1000) |_| {
        randomForbiddenBoard(rand, &cells);
        bitboard.initFromCells(&cells);
        for (0..BOARD_SIZE) |r| {
            for (0..BOARD_SIZE) |c| {
                if (cells[r * BOARD_SIZE + c] != .empty) continue;
                inline for (0..4) |d| {
                    try std.testing.expectEqual(
                        readLineWindow(&cells, @intCast(r), @intCast(c), d),
                        readLineWindowFromBitboard(@intCast(r), @intCast(c), d),
                    );
                }
                try std.testing.expectEqual(
                    checkForbiddenMoveRoot(&cells, @intCast(r), @intCast(c), false),
                    checkForbiddenMoveRoot(&cells, @intCast(r), @intCast(c), true),
                );
            }
        }
    }
}
