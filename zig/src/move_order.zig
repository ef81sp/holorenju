/// Move Ordering（候補手ソート）
///
/// Alpha-Beta剪定の効率向上のため、候補手を優先度順にソート。
/// Killer Moves、History Heuristic、静的評価を組み合わせ。
/// TS版 moveOrdering.ts に対応

const board_mod = @import("board.zig");
const move_gen = @import("move_gen.zig");
const position_eval = @import("position_eval.zig");
const threats_mod = @import("threats.zig");
const std = @import("std");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;
pub const Position = move_gen.Position;

// =============================================================================
// Killer Moves
// =============================================================================

const MAX_KILLER_MOVES: u8 = 2;
const MAX_DEPTH: u8 = 10;

pub const KillerMoves = struct {
    moves: [MAX_DEPTH][MAX_KILLER_MOVES]?Position,

    pub fn init() KillerMoves {
        return .{
            .moves = [_][MAX_KILLER_MOVES]?Position{[_]?Position{null} ** MAX_KILLER_MOVES} ** MAX_DEPTH,
        };
    }

    pub fn record(self: *KillerMoves, depth: u8, move: Position) void {
        if (depth >= MAX_DEPTH) return;

        // 既に記録されている場合はスキップ
        for (self.moves[depth]) |km| {
            if (km) |k| {
                if (k.row == move.row and k.col == move.col) return;
            }
        }

        // 新しい手を先頭に追加
        var i: u8 = MAX_KILLER_MOVES - 1;
        while (i > 0) : (i -= 1) {
            self.moves[depth][i] = self.moves[depth][i - 1];
        }
        self.moves[depth][0] = move;
    }

    pub fn get(self: *const KillerMoves, depth: u8) [MAX_KILLER_MOVES]?Position {
        if (depth >= MAX_DEPTH) return [_]?Position{null} ** MAX_KILLER_MOVES;
        return self.moves[depth];
    }
};

// =============================================================================
// History Heuristic
// =============================================================================

pub const HistoryTable = struct {
    table: [BOARD_SIZE][BOARD_SIZE]i32,

    pub fn init() HistoryTable {
        return .{
            .table = [_][BOARD_SIZE]i32{[_]i32{0} ** BOARD_SIZE} ** BOARD_SIZE,
        };
    }

    pub fn update(self: *HistoryTable, move: Position, depth: u8) void {
        self.table[move.row][move.col] += @as(i32, depth) * @as(i32, depth);
    }

    pub fn getScore(self: *const HistoryTable, move: Position) i32 {
        return self.table[move.row][move.col];
    }

    pub fn clear(self: *HistoryTable) void {
        self.table = [_][BOARD_SIZE]i32{[_]i32{0} ** BOARD_SIZE} ** BOARD_SIZE;
    }
};

// =============================================================================
// Move Ordering
// =============================================================================

/// `static_evals[i]` が未計算であることを表す番兵（evaluatePosition の値域外）
pub const NO_STATIC_EVAL: i32 = std.math.minInt(i32);

pub const SortMovesResult = struct {
    moves: move_gen.MoveList,
    precomputed_threats: ?threats_mod.ThreatInfo,
    /// `moves.items[i]` の静的評価 `evaluatePosition(cells, move, color, eval_options + precomputed_threats)`。
    /// ソート中に計算しなかった手（Lazy Evaluation の対象外・静的評価なし）は NO_STATIC_EVAL。
    /// ボーナス（TT/Killer/History 等）を含まない素の値なので、同じ盤面・手番・eval_options なら再利用できる。
    static_evals: [move_gen.MAX_MOVES]i32 = [_]i32{NO_STATIC_EVAL} ** move_gen.MAX_MOVES,
};

pub const MoveOrderingOptions = struct {
    tt_move: ?Position = null,
    killers: ?*const KillerMoves = null,
    depth: ?u8 = null,
    history: ?*const HistoryTable = null,
    counter_move: ?Position = null,
    use_static_eval: bool = true,
    eval_options: position_eval.EvalOptions = position_eval.DEFAULT_EVAL_OPTIONS,
    max_static_eval_count: ?u16 = null,
};

/// 候補手をソート
pub fn sortMoves(
    moves: *const move_gen.MoveList,
    cells: []Cell,
    color: Cell,
    options: MoveOrderingOptions,
) SortMovesResult {
    const n = moves.len;
    if (n <= 1) {
        return .{ .moves = moves.*, .precomputed_threats = null };
    }

    var score_buf: [move_gen.MAX_MOVES]f64 = undefined;
    var static_eval_done: [move_gen.MAX_MOVES]bool = undefined;
    var static_val: [move_gen.MAX_MOVES]i32 = undefined;
    var indices: [move_gen.MAX_MOVES]u16 = undefined;
    for (0..n) |i| {
        indices[i] = @intCast(i);
        score_buf[i] = 0;
        static_eval_done[i] = false;
    }

    // Killer Movesを取得
    var killer_moves: [MAX_KILLER_MOVES]?Position = [_]?Position{null} ** MAX_KILLER_MOVES;
    if (options.killers) |killers| {
        if (options.depth) |depth| {
            killer_moves = killers.get(depth);
        }
    }

    // 必須防御用の脅威情報を事前計算
    var precomputed_threats: ?threats_mod.ThreatInfo = null;
    var effective_eval_options = options.eval_options;
    if (options.use_static_eval and options.eval_options.enable_mandatory_defense and
        !options.eval_options.has_precomputed_threats)
    {
        const opponent_color = color.opposite();
        precomputed_threats = threats_mod.detectOpponentThreats(cells, opponent_color);
        effective_eval_options.has_precomputed_threats = true;
        effective_eval_options.precomputed_threats = precomputed_threats;
    }

    // === 第1パス: TT最善手 + Killer Moves + History でスコア付け ===
    for (0..n) |idx| {
        const move = moves.items[idx];
        var score_val: f64 = 0;

        // TT最善手
        if (options.tt_move) |tt| {
            if (move.row == tt.row and move.col == tt.col) {
                score_val += 1000000;
            }
        }

        // Killer Moves
        for (killer_moves, 0..) |km_opt, i| {
            if (km_opt) |km| {
                if (move.row == km.row and move.col == km.col) {
                    score_val += @as(f64, @floatFromInt(@as(i32, 100000) - @as(i32, @intCast(i)) * 10000));
                    break;
                }
            }
        }

        // Counter-move
        if (options.counter_move) |cm| {
            if (move.row == cm.row and move.col == cm.col) {
                score_val += 50000;
            }
        }

        // History Heuristic
        if (options.history) |history| {
            score_val += @floatFromInt(history.getScore(move));
        }

        score_buf[idx] = score_val;
    }

    // === 静的評価 ===
    if (options.use_static_eval) {
        const eval_count = options.max_static_eval_count orelse n;

        if (eval_count < n) {
            // Lazy Evaluation: 事前ソートして上位N手のみ評価
            sortIndicesByScore(indices[0..n], &score_buf);

            for (0..@min(eval_count, n)) |i| {
                const idx = indices[i];
                const move = moves.items[idx];
                static_val[idx] = position_eval.evaluatePositionRef(
                    cells,
                    move.row,
                    move.col,
                    color,
                    &effective_eval_options,
                );
                score_buf[idx] += @floatFromInt(static_val[idx]);
                static_eval_done[idx] = true;
            }
        } else {
            for (0..n) |idx| {
                const move = moves.items[idx];
                static_val[idx] = position_eval.evaluatePositionRef(
                    cells,
                    move.row,
                    move.col,
                    color,
                    &effective_eval_options,
                );
                score_buf[idx] += @floatFromInt(static_val[idx]);
                static_eval_done[idx] = true;
            }
        }
    }

    // Lazy Evaluation時、未評価の手に対しても必須防御チェック
    if (options.use_static_eval and effective_eval_options.enable_mandatory_defense and
        options.max_static_eval_count != null and (options.max_static_eval_count orelse n) < n)
    {
        if (precomputed_threats orelse effective_eval_options.precomputed_threats) |t| {
            const has_threats = t.open_fours.len > 0 or t.fours.len > 0 or t.open_threes.len > 0;

            if (has_threats) {
                const has_fours = t.open_fours.len > 0 or t.fours.len > 0;

                // 防御位置ビットマップ
                var defense_bitmap: [225]bool = [_]bool{false} ** 225;
                if (has_fours) {
                    for (0..t.open_fours.len) |i| {
                        defense_bitmap[@as(u16, t.open_fours.items[i].row) * 15 + t.open_fours.items[i].col] = true;
                    }
                    for (0..t.fours.len) |i| {
                        defense_bitmap[@as(u16, t.fours.items[i].row) * 15 + t.fours.items[i].col] = true;
                    }
                } else {
                    for (0..t.open_threes.len) |i| {
                        defense_bitmap[@as(u16, t.open_threes.items[i].row) * 15 + t.open_threes.items[i].col] = true;
                    }
                }

                for (0..n) |idx| {
                    const move = moves.items[idx];
                    if (defense_bitmap[@as(u16, move.row) * 15 + move.col]) continue;
                    if (has_fours or !static_eval_done[idx]) {
                        score_buf[idx] = -std.math.inf(f64);
                    }
                }
            }
        }
    }

    // スコア降順でソート
    sortIndicesByScore(indices[0..n], &score_buf);

    // -Infinityの手を除外し、ソート済み配列を構築
    var out: SortMovesResult = .{ .moves = move_gen.MoveList.init(), .precomputed_threats = precomputed_threats };
    for (0..n) |i| {
        const idx = indices[i];
        if (score_buf[idx] > -std.math.inf(f64)) {
            out.static_evals[out.moves.len] = if (static_eval_done[idx]) static_val[idx] else NO_STATIC_EVAL;
            out.moves.push(moves.items[idx]);
        }
    }

    // 有効な手がなければ全ての手を返す
    if (out.moves.len == 0) {
        for (0..n) |i| {
            const idx = indices[i];
            out.static_evals[out.moves.len] = if (static_eval_done[idx]) static_val[idx] else NO_STATIC_EVAL;
            out.moves.push(moves.items[idx]);
        }
    }

    return out;
}

/// ソート済み候補手を生成
pub fn generateSortedMoves(
    cells: []Cell,
    color: Cell,
    options: MoveOrderingOptions,
    skip_forbidden_check: bool,
) SortMovesResult {
    const moves = move_gen.generateMoves(cells, color, .{ .skip_forbidden_check = skip_forbidden_check });
    if (moves.len <= 1) {
        return .{ .moves = moves, .precomputed_threats = null };
    }
    return sortMoves(&moves, cells, color, options);
}

/// インデックス配列をスコア降順でソート（insertion sort — 候補手数は通常 < 100）
fn sortIndicesByScore(indices_slice: []u16, score_buf: *const [move_gen.MAX_MOVES]f64) void {
    const n = indices_slice.len;
    if (n <= 1) return;

    // Insertion sort
    var i: usize = 1;
    while (i < n) : (i += 1) {
        const key = indices_slice[i];
        const key_score = score_buf[key];
        var j: usize = i;
        while (j > 0 and score_buf[indices_slice[j - 1]] < key_score) : (j -= 1) {
            indices_slice[j] = indices_slice[j - 1];
        }
        indices_slice[j] = key;
    }
}

// === Tests ===

test "KillerMoves basic" {
    var killers = KillerMoves.init();
    killers.record(0, .{ .row = 7, .col = 7 });
    killers.record(0, .{ .row = 3, .col = 3 });

    const km = killers.get(0);
    try std.testing.expect(km[0] != null);
    try std.testing.expectEqual(km[0].?.row, 3);
    try std.testing.expectEqual(km[0].?.col, 3);
    try std.testing.expect(km[1] != null);
    try std.testing.expectEqual(km[1].?.row, 7);
    try std.testing.expectEqual(km[1].?.col, 7);
}

test "HistoryTable basic" {
    var history = HistoryTable.init();
    history.update(.{ .row = 7, .col = 7 }, 3);
    try std.testing.expectEqual(history.getScore(.{ .row = 7, .col = 7 }), 9);
    history.clear();
    try std.testing.expectEqual(history.getScore(.{ .row = 7, .col = 7 }), 0);
}

// #132 回帰: 黒番は skip_forbidden_check=true で候補を作るため、長連点も候補に入る。
// 修正前は getPatternScore が黒の 6 連を FIVE(100000) として返し、静的評価で
// 長連点が先頭に来ていた（探索直前に遅延禁手判定で捨てられるだけの無駄なソート）。
test "sortMoves: 黒の長連点が静的評価で先頭に来ない" {
    const ll = @import("line_lookup.zig");
    const bitboard = @import("bitboard.zig");
    ll.init();

    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // row 7 に BBB_BB（col 3,4,5 / 7,8）。col 6 を埋めると col 3..8 の 6 連＝長連。
    for ([_]usize{ 3, 4, 5, 7, 8 }) |c| cells[7 * BOARD_SIZE + c] = .black;
    bitboard.initFromCells(&cells);

    var moves_list = move_gen.MoveList.init();
    moves_list.push(.{ .row = 7, .col = 6 }); // 長連点
    moves_list.push(.{ .row = 6, .col = 6 });
    moves_list.push(.{ .row = 8, .col = 8 });

    const result = sortMoves(&moves_list, &cells, .black, .{
        .use_static_eval = true,
    });

    const first = result.moves.items[0];
    try std.testing.expect(!(first.row == 7 and first.col == 6));
}

test "sortMoves: TT move first" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    var moves_list = move_gen.MoveList.init();
    moves_list.push(.{ .row = 6, .col = 6 });
    moves_list.push(.{ .row = 8, .col = 8 });
    moves_list.push(.{ .row = 7, .col = 8 });

    const result = sortMoves(&moves_list, &cells, .white, .{
        .tt_move = .{ .row = 7, .col = 8 },
        .use_static_eval = false,
    });

    try std.testing.expectEqual(result.moves.items[0].row, 7);
    try std.testing.expectEqual(result.moves.items[0].col, 8);
}

test "sortMoves: static_evals は並べ替え後の手と対応し、計算した手は evaluatePosition と一致する" {
    const ll = @import("line_lookup.zig");
    const bitboard = @import("bitboard.zig");
    ll.init();

    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    for ([_]usize{ 6 * BOARD_SIZE + 6, 7 * BOARD_SIZE + 7, 7 * BOARD_SIZE + 8 }) |i| cells[i] = .black;
    for ([_]usize{ 8 * BOARD_SIZE + 8, 6 * BOARD_SIZE + 7 }) |i| cells[i] = .white;
    bitboard.initFromCells(&cells);

    const moves = move_gen.generateMoves(&cells, .white, .{});
    const opts = position_eval.FULL_EVAL_OPTIONS;
    // Lazy Evaluation あり（上位 3 手のみ計算）となし
    for ([_]?u16{ 3, null }) |max_count| {
        const result = sortMoves(&moves, &cells, .white, .{ .eval_options = opts, .max_static_eval_count = max_count });
        var evaluated: u16 = 0;
        for (0..result.moves.len) |i| {
            const v = result.static_evals[i];
            if (v == NO_STATIC_EVAL) continue;
            evaluated += 1;
            const m = result.moves.items[i];
            try std.testing.expectEqual(position_eval.evaluatePosition(&cells, m.row, m.col, .white, opts), v);
        }
        try std.testing.expectEqual(max_count orelse result.moves.len, evaluated);
    }
}
