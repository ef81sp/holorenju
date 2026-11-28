const std = @import("std");
const board = @import("board.zig");
const evaluate = @import("evaluate.zig");
const forbidden = @import("forbidden.zig");
const ft = @import("forced_win_tree.zig");
const jump_patterns = @import("jump_patterns.zig");
const incremental_eval = @import("incremental_eval.zig");
const patterns = @import("patterns.zig");
const prospect = @import("prospect.zig");
const quiescence = @import("quiescence.zig");
const search = @import("search.zig");
const position_eval = @import("position_eval.zig");
const scores_mod = @import("scores.zig");
const threats_mod = @import("threats.zig");
const tt_mod = @import("tt.zig");
const vcf = @import("vcf.zig");
const zobrist = @import("zobrist.zig");

export fn add(a: i32, b: i32) i32 {
    return a + b;
}

// Board exports
export fn boardInit() void {
    board.boardInit();
}
export fn boardGet(row: u8, col: u8) u8 {
    return board.boardGet(row, col);
}
export fn boardSet(row: u8, col: u8, value: u8) void {
    board.boardSet(row, col, value);
}
export fn countInDirection(row: u8, col: u8, dr: i8, dc: i8, color: u8) u16 {
    return board.countInDirection(row, col, dr, dc, color);
}
export fn analyzeDirection(row: u8, col: u8, dr: i8, dc: i8, color: u8) u32 {
    return board.analyzeDirection(row, col, dr, dc, color);
}

// Pattern exports
export fn evaluateDirectionScores(row: u8, col: u8, color: u8) i32 {
    return patterns.evaluateDirectionScores(row, col, color);
}
export fn wasmGetPatternScore(count: u8, end1: u8, end2: u8, color: u8) i32 {
    return patterns.wasmGetPatternScore(count, end1, end2, color);
}

// --- eval 重み実行時注入（bench 専用。重みごとリビルド不要にする） ---
//
// id 空間: 0-8 は legacy（scores.EvalParamId）、100〜100+PROSPECT_PARAM_COUNT-1 は
// 空点プロスペクト基底の重み（prospect.setProspectParam/getProspectParam、
// id-100 = offset = カテゴリ*2+手番か）。id>=100 は prospect 側にルーティングする。
const PROSPECT_PARAM_ID_BASE: u32 = 100;

export fn setEvalParam(id: u32, value: i32) void {
    if (id >= PROSPECT_PARAM_ID_BASE) {
        prospect.setProspectParam(id - PROSPECT_PARAM_ID_BASE, value);
        return;
    }
    scores_mod.setEvalParam(id, value);
}
export fn getEvalParam(id: u32) i32 {
    if (id >= PROSPECT_PARAM_ID_BASE) {
        return prospect.getProspectParam(id - PROSPECT_PARAM_ID_BASE);
    }
    return scores_mod.getEvalParam(id);
}
export fn resetEvalParams() void {
    scores_mod.resetEvalParams();
    prospect.resetProspectScores();
}
export fn getEvalParamName(id: u32) [*:0]const u8 {
    if (id >= PROSPECT_PARAM_ID_BASE) {
        return prospect.getProspectParamName(id - PROSPECT_PARAM_ID_BASE);
    }
    return scores_mod.getEvalParamName(id);
}

// --- 空点プロスペクト特徴ベクトル抽出（P3 の Texel 回帰用特徴ダンプ） ---

/// 特徴ベクトルバッファ（PROSPECT_PARAM_COUNT 個 × i32、リトルエンディアン）。
var prospect_feature_buffer: [prospect.PROSPECT_PARAM_COUNT * 4]u8 = .{0} ** (prospect.PROSPECT_PARAM_COUNT * 4);

export fn getProspectFeatureBuffer() [*]u8 {
    return &prospect_feature_buffer;
}

/// 現在の盤面(board_cells)について空点プロスペクト特徴ベクトルを抽出し、
/// getProspectFeatureBuffer() に little-endian i32 × PROSPECT_PARAM_COUNT で書き込む。
/// 返り値は要素数(PROSPECT_PARAM_COUNT)。
///
/// stm_is_perspective: 1=perspective手番、0=相手手番の2値のみ対応。
/// evaluate.EvalOptions.last_mover_is_perspective の unset（両手番平均）に相当する
/// stm は本 export では非対応（回帰時は教師局面ごとに手番既知が前提のため。
/// 必要なら stm_is_perspective=1/0 の2回呼び出しを呼び出し側で平均する）。
export fn extractProspectFeatures(perspective: u8, stm_is_perspective: u8) u32 {
    var features: [prospect.PROSPECT_PARAM_COUNT]i32 = undefined;
    prospect.extractFeatures(
        &board.board_cells,
        @enumFromInt(perspective),
        stm_is_perspective != 0,
        &features,
    );
    for (features, 0..) |val, i| {
        const bytes: [4]u8 = @bitCast(val);
        const base = i * 4;
        prospect_feature_buffer[base] = bytes[0];
        prospect_feature_buffer[base + 1] = bytes[1];
        prospect_feature_buffer[base + 2] = bytes[2];
        prospect_feature_buffer[base + 3] = bytes[3];
    }
    return prospect.PROSPECT_PARAM_COUNT;
}

// --- 空点プロスペクト内訳サマリ（指導対局モード=coach 用。docs/coach-mode/04 §3.1） ---

/// サマリ最大件数（全空点 = 15×15）。1件 = 5×i32 LE（row, col, catPersp, catOpp, score）。
///
/// 上位N切り詰めだと「両者に価値がある拮抗点」がネットスコア相殺で落ち、
/// coach の差分解説が相手の脅威を「消せた」と誤認する（2026-08-02）。
/// バッファは 225×5×4 = 4.5KB で固定コストとして許容。
const PROSPECT_SUMMARY_MAX: u32 = 225;
const PROSPECT_SUMMARY_FIELDS: u32 = 5;
var prospect_summary_buffer: [PROSPECT_SUMMARY_MAX * PROSPECT_SUMMARY_FIELDS * 4]u8 =
    .{0} ** (PROSPECT_SUMMARY_MAX * PROSPECT_SUMMARY_FIELDS * 4);

/// サマリバッファのポインタを返す（JS側からメモリ読み取り用）。
export fn getProspectSummaryBuffer() [*]u8 {
    return &prospect_summary_buffer;
}

/// 現在の盤面(board_cells)の空点プロスペクト内訳サマリを計算し、
/// getProspectSummaryBuffer() に 1件=5×i32 LE（row, col, catPersp, catOpp, score）で
/// 書き込む。返り値は書き込んだ件数。探索は伴わない（1局面1パス）。
///
/// perspective: 1=black, 2=white。stm: 0=perspective手番 / 1=相手手番 / 2=平均。
/// max_points: 取得する上位件数（PROSPECT_SUMMARY_MAX で上限クランプ）。
export fn getProspectSummary(perspective: u8, stm: u8, max_points: u32) u32 {
    const persp: board.Cell = switch (perspective) {
        1 => .black,
        2 => .white,
        else => return 0,
    };
    const stm_mode: prospect.StmMode = switch (stm) {
        0 => .perspective,
        1 => .opponent,
        else => .average,
    };
    const cap: usize = @min(@as(usize, max_points), PROSPECT_SUMMARY_MAX);

    var entries: [PROSPECT_SUMMARY_MAX]prospect.ProspectSummaryEntry = undefined;
    const n = prospect.computeProspectSummary(
        &board.board_cells,
        persp,
        stm_mode,
        entries[0..cap],
    );

    for (entries[0..n], 0..) |e, i| {
        const base = i * PROSPECT_SUMMARY_FIELDS * 4;
        writeI32LE(&prospect_summary_buffer, base + 0, e.row);
        writeI32LE(&prospect_summary_buffer, base + 4, e.col);
        writeI32LE(&prospect_summary_buffer, base + 8, e.cat_persp);
        writeI32LE(&prospect_summary_buffer, base + 12, e.cat_opp);
        writeI32LE(&prospect_summary_buffer, base + 16, e.score);
    }
    return @intCast(n);
}

fn writeI32LE(buf: []u8, offset: usize, value: i32) void {
    std.mem.writeInt(i32, buf[offset..][0..4], value, .little);
}

/// CellCat の総数（TS 側でカテゴリ名テーブルを構築する際のループ上限）。
export fn getProspectCategoryCount() u32 {
    return @intCast(prospect.CAT_COUNT);
}

/// CellCat（@intFromEnum）の正準名（null終端）。範囲外は空文字列。
/// SSoT: prospect.getProspectCategoryName（TS 側に名前を重複定義しない）。
export fn getProspectCategoryName(cat: u32) [*:0]const u8 {
    if (cat >= prospect.CAT_COUNT) return "";
    return prospect.getProspectCategoryName(@enumFromInt(cat));
}

export fn wasmGetPatternType(count: u8, end1: u8, end2: u8, color: u8) u8 {
    return patterns.wasmGetPatternType(count, end1, end2, color);
}

// === パリティテスト用 export（#21）===
// TS (renjuRules/patterns.ts, forbiddenMoves.ts) と Zig の連珠判定が一致することを
// CI で検証するためのオラクル。本番探索からは未使用。詳細: docs/plans/issue-21-forbidden-wasm.md
//
// 配置規約: 禁手判定は候補マスが「空き」の状態で呼ぶ（内部で黒を仮置きする）。
// パターン判定は候補マスに color を「配置済み」で呼ぶ（checkJumpFour が生 cells の
// 中心を same として読むため）。両規約を本関数内で吸収する。
//
// ビットレイアウト（u32）: dir d (0..3) が bit [d*6 .. d*6+5] を占有:
//   +0 four / +1 open4 / +2 open3 / +3 straightFour / +4 jumpFour / +5 jumpThree
// 禁手種別 (ForbiddenType 0..3, 黒のみ) は bit 24-25。
export fn classifyPointWasm(row: u8, col: u8, color: u8) u32 {
    const c: board.Cell = @enumFromInt(color);
    var bits: u32 = 0;

    // Phase A: 禁手（候補は空きのまま。黒のみ意味を持つ）
    if (color == 1) {
        const ftype = forbidden.checkForbiddenMove(&board.board_cells, row, col);
        bits |= @as(u32, @intFromEnum(ftype)) << 24;
    }

    // Phase B: パターン（候補を配置して評価し、最後に復元）
    const idx = @as(u16, row) * board.BOARD_SIZE + col;
    const original = board.board_cells[idx];
    board.board_cells[idx] = c;
    var dir: u8 = 0;
    while (dir < 4) : (dir += 1) {
        const op = jump_patterns.checkOpenPattern(&board.board_cells, row, col, dir, c);
        const sf = jump_patterns.checkStraightFour(&board.board_cells, row, col, dir, c);
        const jf = jump_patterns.checkJumpFour(&board.board_cells, row, col, dir, c);
        const jt = jump_patterns.checkJumpThree(&board.board_cells, row, col, dir, c);
        const b: u5 = @intCast(dir * 6);
        bits |= @as(u32, @intFromBool(op.four)) << b;
        bits |= @as(u32, @intFromBool(op.open4)) << (b + 1);
        bits |= @as(u32, @intFromBool(op.open3)) << (b + 2);
        bits |= @as(u32, @intFromBool(sf)) << (b + 3);
        bits |= @as(u32, @intFromBool(jf)) << (b + 4);
        bits |= @as(u32, @intFromBool(jt)) << (b + 5);
    }
    board.board_cells[idx] = original;
    return bits;
}

// 飛び三の達四点（0..1点）を返す。pack: bit0=found, bit8-15=row, bit16-23=col。
// getLine が中心を内部設定するため配置非依存。
export fn getJumpThreeStraightFourPointsWasm(row: u8, col: u8, dir_index: u8, color: u8) u32 {
    const c: board.Cell = @enumFromInt(color);
    const r = jump_patterns.getJumpThreeStraightFourPoints(&board.board_cells, row, col, dir_index, c);
    if (!r.found) return 0;
    return 1 | (@as(u32, r.point.row) << 8) | (@as(u32, r.point.col) << 16);
}

// Evaluate exports
export fn evaluateBoard(perspective: u8, options_flags: u32) i32 {
    return evaluate.evaluateBoard(perspective, options_flags);
}

// Search exports
/// 探索結果バッファ（WASM メモリ上）
/// [0]: row, [1]: col, [2..5]: score (i32 LE), [6]: completedDepth, [7]: candidateCount
/// [8..67]: 候補手リスト（最大10手、各6バイト: row(1) + col(1) + score(4)。書くのは最大 `search.TOP_CANDIDATES` 件）
/// [68]: exact_mask（bit i = 候補 i が真値。`exact_top_k == 0` なら 0。設計メモ review-multipv §2.4）
var result_buffer: [128]u8 = .{0} ** 128;

/// 候補領域（8 + 6 × TOP_CANDIDATES）が [68] の exact_mask と衝突しないことをコンパイル時に守る
const RESULT_EXACT_MASK_OFFSET: usize = 68;
comptime {
    std.debug.assert(8 + @as(usize, search.TOP_CANDIDATES) * 6 <= RESULT_EXACT_MASK_OFFSET);
    std.debug.assert(RESULT_EXACT_MASK_OFFSET < result_buffer.len);
}

/// 結果バッファのポインタを返す（JS側からメモリ読み取り用）
export fn getResultBuffer() [*]u8 {
    return &result_buffer;
}

/// findBestMove の `eval_options_flags` から葉評価（盤面評価）オプションを組み立てる。
/// `quiescenceTraceWasm` も同じデコードを共有する（SSoT）。
///
/// bits 9-16: 葉評価 single_four_penalty_multiplier
///   0   = 未指定 → デフォルト 100（ペナルティなし）
///   255 = センチネル → 0（完全ペナルティ）
///   1-254 = そのまま使用
/// bit 17: enable_leaf_mise
/// bit 18: eval_basis (0=legacy, 1=prospect)
fn boardEvalOptionsFromFlags(eval_options_flags: u32) evaluate.EvalOptions {
    const leaf_multiplier_raw: u8 = @intCast((eval_options_flags >> 9) & 0xFF);
    const leaf_multiplier: i32 = switch (leaf_multiplier_raw) {
        0 => 100,
        255 => 0,
        else => @as(i32, leaf_multiplier_raw),
    };
    const enable_leaf_mise = ((eval_options_flags >> 17) & 1) != 0;
    const eval_basis: evaluate.EvalBasis = if (((eval_options_flags >> 18) & 1) != 0) .prospect else .legacy;

    return .{
        .enable_leaf_mise = enable_leaf_mise,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = leaf_multiplier,
        .connectivity_bonus = scores_mod.CONNECTIVITY_BONUS,
        .eval_basis = eval_basis,
    };
}

/// 最善手を探索し、結果を result_buffer に書き込む
///
/// パラメータ:
///   color: 1=black, 2=white
///   max_depth: 探索深度
///   time_limit_ms: 時間制限（ミリ秒）、0=無制限
///   max_nodes: ノード数上限、0=無制限
///   absolute_time_limit_ms: 絶対時間制限（0=デフォルト10秒）
///   aspiration_mode: 0=固定[75], 1=[75,200,500]
///   exact_top_k: root の上位 K 手を真値にする（0=従来どおり。振り返り用。設計メモ review-multipv §2.4）
///   forced_row / forced_col: 必ず真値で返す手（255=なし）。exact_top_k == 0 のときは無視
///
/// 末尾 3 引数は後付け。wasm の JS 呼び出しでは不足引数が 0 になるので既存呼び出しは
/// `exact_top_k = 0` として従来どおり動く（forced_row = 0 も無視される）。
export fn findBestMove(color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32, absolute_time_limit_ms: u32, aspiration_mode: u8, eval_options_flags: u32, exact_top_k: u8, forced_row: u8, forced_col: u8) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            writeResult(15, 15, 0, 0, null, 0, 0);
            return;
        },
    };

    const forced_move: ?threats_mod.Position = if (exact_top_k > 0 and forced_row < board.BOARD_SIZE and forced_col < board.BOARD_SIZE)
        .{ .row = forced_row, .col = forced_col }
    else
        null;

    const cells = &board.board_cells;
    // bits 0-8: position_eval.EvalOptions（手の評価・ムーブオーダリング用）
    const eval_options = if (eval_options_flags == 0)
        position_eval.DEFAULT_EVAL_OPTIONS
    else
        position_eval.decodeEvalOptions(eval_options_flags);

    const board_eval_options = boardEvalOptionsFromFlags(eval_options_flags);

    // 絶対時間制限の既定 10 秒は時間モードのみ。決定的モード（setDeterministicMode）では
    // 0 = 安全弁なし（ベンチは 0 を渡す）。>0 を渡せば安全弁として有効（設計メモ §2.6）。
    const absolute_time_limit: u32 = if (absolute_time_limit_ms == 0 and !budget_mod.deterministic_mode)
        10000
    else
        absolute_time_limit_ms;

    const result = search.findBestMoveIterative(cells, cell_color, .{
        .max_depth = max_depth,
        .time_limit = time_limit_ms,
        .max_nodes = max_nodes,
        .absolute_time_limit = absolute_time_limit,
        .aspiration_mode = aspiration_mode,
        .exact_top_k = exact_top_k,
        .forced_move = forced_move,
        .eval_options = eval_options,
        .board_eval_options = board_eval_options,
    });

    writeResult(result.position.row, result.position.col, result.score, result.completed_depth, &result.top_candidates, result.top_candidate_count, result.exact_mask);
    writeStats(result.stats);
}

/// 探索統計バッファ（`STATS_FIELD_COUNT` フィールド × u32 LE。現行 23 × 4 = 92 バイト）
///
/// レイアウトは **append-only**（先頭 48 バイト＝12 フィールドは旧 wasm と同一）。
/// リーダー（TS: bridge worker / gate0-bench readStats / searchEngine）は
/// `getSearchFeatures()` bit1（FEATURE_EXTENDED_STATS）で拡張フィールドの存在を判定し、
/// 旧 wasm では 48 バイトを越えて読まないこと（越えると隣接メモリを黙って読む）。
///
/// | offset | field                 |
/// | ------ | --------------------- |
/// | 0      | nodes                 |
/// | 4      | tt_hits               |
/// | 8      | tt_cutoffs            |
/// | 12     | beta_cutoffs          |
/// | 16     | null_move_trials      |
/// | 20     | null_move_cutoffs     |
/// | 24     | futility_prunes       |
/// | 28     | threat_extensions     |
/// | 32     | lmr_trials            |
/// | 36     | lmr_researches        |
/// | 40     | q_search_nodes        |
/// | 44     | threat_probe_cutoffs  |
/// | 48     | pre_search_nodes      | (bit1)
/// | 52     | probe_nodes           | (bit1)
/// | 56     | absolute_deadline_hit | (bit1)
/// | 60     | probe_calls           | (getStatsBufferLength() >= 68)
/// | 64     | probe_cap_hits        | (getStatsBufferLength() >= 68)
/// | 68     | walkin_checks         | (getStatsBufferLength() >= 84)
/// | 72     | walkin_switches       | (getStatsBufferLength() >= 84)
/// | 76     | walkin_skipped        | (getStatsBufferLength() >= 84)
/// | 80     | walkin_nodes          | (getStatsBufferLength() >= 84)
/// | 84     | walkin_fired          | (getStatsBufferLength() >= 92)
/// | 88     | walkin_vct_nodes      | (getStatsBufferLength() >= 92)
pub const STATS_FIELD_COUNT: usize = 23;
var stats_buffer: [STATS_FIELD_COUNT * 4]u8 = .{0} ** (STATS_FIELD_COUNT * 4);

export fn getStatsBuffer() [*]u8 {
    return &stats_buffer;
}

/// stats バッファの長さ（バイト）。リーダーが features bit の代わりに使ってもよい。
export fn getStatsBufferLength() u32 {
    return STATS_FIELD_COUNT * 4;
}

fn writeStats(stats: minimax.SearchStats) void {
    const fields = [STATS_FIELD_COUNT]u32{
        stats.nodes,
        stats.tt_hits,
        stats.tt_cutoffs,
        stats.beta_cutoffs,
        stats.null_move_trials,
        stats.null_move_cutoffs,
        stats.futility_prunes,
        stats.threat_extensions,
        stats.lmr_trials,
        stats.lmr_researches,
        stats.q_search_nodes,
        stats.threat_probe_cutoffs,
        stats.pre_search_nodes,
        stats.probe_nodes,
        stats.absolute_deadline_hit,
        stats.probe_calls,
        stats.probe_cap_hits,
        stats.walkin_checks,
        stats.walkin_switches,
        stats.walkin_skipped,
        stats.walkin_nodes,
        stats.walkin_fired,
        stats.walkin_vct_nodes,
    };
    for (fields, 0..) |val, i| {
        const bytes: [4]u8 = @bitCast(val);
        const base = i * 4;
        stats_buffer[base] = bytes[0];
        stats_buffer[base + 1] = bytes[1];
        stats_buffer[base + 2] = bytes[2];
        stats_buffer[base + 3] = bytes[3];
    }
}

/// TT をクリア
export fn ttClear() void {
    tt_mod.global_tt.clear();
}

const minimax = @import("minimax.zig");
const budget_mod = @import("budget.zig");

/// threatProbe の実行時トグル（Gate 0 計測用。既定 true=有効、既存挙動不変）。
export fn setThreatProbeEnabled(enabled: u8) void {
    minimax.threat_probe_enabled = enabled != 0;
}

/// 決定的探索モードのトグル（ベンチ `--fixed-nodes` 用。既定 false=時間モード、既存挙動不変）。
///
/// true にすると findBestMove は壁時計を一切見ず、時間で縛っていた子探索（事前探索の
/// VCF/VCT、降格判定の VCF、脅威プローブの VCT）をノード予算に置き換え、それらの消費を
/// stats.nodes に計上する。詳細: docs/plans/bench-fixed-nodes-2026-09-06.md、budget.zig。
export fn setDeterministicMode(enabled: u8) void {
    budget_mod.deterministic_mode = enabled != 0;
}

/// 現在の決定的モード設定（往復確認用）
export fn getDeterministicMode() u8 {
    return if (budget_mod.deterministic_mode) 1 else 0;
}

/// この wasm が持つ探索機能のビット集合（TS 側の対応判定用）
///   bit0: setDeterministicMode 対応
///   bit1: stats バッファ拡張（pre_search_nodes / probe_nodes / absolute_deadline_hit、60 バイト）
export fn getSearchFeatures() u32 {
    return budget_mod.searchFeatures();
}

/// aspiration window fail による再探索回数を返す（Gate 0 計測用）。
/// search.findBestMoveIterative の開始時にリセットされるため、直前の
/// findBestMove 呼び出し1回分の値になる。stats_buffer とは独立の export
/// （旧 wasm リーダーとの互換のため既存バッファの先頭 48 バイトには含めない）。
export fn getAspirationResearchCount() u32 {
    return search.aspiration_research_count;
}

// ─── PV抽出 ─────────────────────────────────────────

/// PV バッファ
/// [0]: pv_length
/// [1..]: (row, col) ペアの配列。最大31手
var pv_buffer: [64]u8 = .{0} ** 64;

export fn getResultPVBuffer() [*]u8 {
    return &pv_buffer;
}

/// 指定位置から TT の bestMove チェインを辿って PV を抽出
/// 呼び出し前に findBestMove が完了していること（TT にデータがある）
///
/// TT エントリの score_type（exact/lower_bound/upper_bound）によらず
/// best_move が記録されていればPVとして辿る。PVS+Aspiration Windows では
/// PV ライン上のノードも lower_bound/upper_bound で保存されることが多いため。
export fn extractPV(best_row: u8, best_col: u8, color: u8, max_len: u8) void {
    const cells = &board.board_cells;
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            pv_buffer[0] = 0;
            return;
        },
    };

    const effective_max: u8 = if (max_len > 31) 31 else max_len;
    var pv_len: u8 = 0;

    // 最初の手を書き込む
    const first_idx = @as(u16, best_row) * board.BOARD_SIZE + best_col;
    if (cells[first_idx] != .empty) {
        pv_buffer[0] = 0;
        return;
    }
    pv_buffer[1] = best_row;
    pv_buffer[2] = best_col;
    pv_len = 1;

    // 盤面に石を置いてハッシュを更新しながら TT を辿る
    cells[first_idx] = cell_color;
    var current_hash = zobrist.computeBoardHash(cells);
    var current_color = cell_color.opposite();

    var i: u8 = 1;
    while (i < effective_max) : (i += 1) {
        const entry = tt_mod.global_tt.probe(current_hash);
        if (entry == null) break;

        const best_move = entry.?.getBestMove();
        if (best_move == null) break;
        const move = best_move.?;

        // 盤面の有効性チェック
        const idx = @as(u16, move.row) * board.BOARD_SIZE + move.col;
        if (cells[idx] != .empty) break;

        // 脅威検証: 相手の脅威を無視する手は防御手に差し替え、防御不可なら打ち切り
        const validated = validatePVMove(cells, move.row, move.col, current_color) orelse break;

        // PVに追加（差し替え済みの手を使用）
        pv_buffer[1 + pv_len * 2] = validated.row;
        pv_buffer[1 + pv_len * 2 + 1] = validated.col;
        pv_len += 1;

        // 盤面更新（差し替え後の位置を使用）
        const validated_idx = @as(u16, validated.row) * board.BOARD_SIZE + validated.col;
        cells[validated_idx] = current_color;
        current_hash = zobrist.updateHash(current_hash, validated.row, validated.col, current_color);
        current_color = current_color.opposite();
    }

    pv_buffer[0] = pv_len;

    // 盤面を元に戻す（最初の手 + TT辿り分）
    cells[first_idx] = .empty;
    var j: u8 = 1;
    while (j < pv_len) : (j += 1) {
        const r = pv_buffer[1 + j * 2];
        const c = pv_buffer[1 + j * 2 + 1];
        cells[@as(u16, r) * board.BOARD_SIZE + c] = .empty;
    }
}

const PVMove = struct { row: u8, col: u8 };

/// PV手の検証と必要に応じた差し替え
/// 五連が作れるか、相手の脅威を適切に処理しているかを検証。
/// TT手が脅威を止めない場合、止め四なら防御手に差し替え、防御不可なら null を返す。
fn validatePVMove(cells: []board.Cell, row: u8, col: u8, color: board.Cell) ?PVMove {
    // 五連が作れるなら常にOK
    cells[@as(u16, row) * board.BOARD_SIZE + col] = color;
    const is_five = forbidden.checkFive(cells, row, col, color);
    cells[@as(u16, row) * board.BOARD_SIZE + col] = .empty;
    if (is_five) return .{ .row = row, .col = col };

    const opponent = color.opposite();
    const threats = threats_mod.detectOpponentThreatsFromCells(cells, opponent);

    // 相手の活四がある場合: 防御不可（打ち切り）
    if (threats.open_fours.len > 0) {
        if (threats.open_fours.contains(row, col)) return .{ .row = row, .col = col };
        return null;
    }

    // 相手の止め四がある場合: TT手が防御していなければ防御手に差し替え
    if (threats.fours.len > 0) {
        if (threats.fours.contains(row, col)) return .{ .row = row, .col = col };
        // 防御位置が1つなら差し替え（複数四は防御不可）
        if (threats.fours.len == 1) {
            const defense = threats.fours.items[0];
            // 差し替え先が空いていることを確認
            if (cells[@as(u16, defense.row) * board.BOARD_SIZE + defense.col] == .empty) {
                return .{ .row = defense.row, .col = defense.col };
            }
        }
        return null;
    }

    // 相手の活三がある場合
    if (threats.open_threes.len > 0) {
        if (threats.open_threes.contains(row, col)) return .{ .row = row, .col = col };
        return null;
    }

    return .{ .row = row, .col = col };
}

// ─── VCF Sequence ──────────────────────────────────────

/// VCF手順バッファ
/// [0]: found (0 or 1)
/// [1]: sequence length
/// [2]: isForbiddenTrap (0 or 1)
/// [3..N*2+2]: row, col pairs
var vcf_seq_buffer: [256]u8 = .{0} ** 256;

export fn getVCFSequenceBuffer() [*]u8 {
    return &vcf_seq_buffer;
}

/// VCF手順全体を探索し結果を vcf_seq_buffer に書き込む
export fn findVCFSequenceWasm(color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            vcf_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    const result = vcf.findVCFSequence(cells, cell_color, max_depth, time_limit_ms, max_nodes);

    vcf_seq_buffer[0] = if (result.found) 1 else 0;
    vcf_seq_buffer[1] = result.len;
    vcf_seq_buffer[2] = if (result.is_forbidden_trap) 1 else 0;

    if (result.found) {
        for (0..result.len) |i| {
            vcf_seq_buffer[3 + i * 2] = result.sequence[i].row;
            vcf_seq_buffer[3 + i * 2 + 1] = result.sequence[i].col;
        }
    }
}

/// 指定初手からのVCF手順を探索し結果を vcf_seq_buffer に書き込む
export fn findVCFSequenceFromFirstMoveWasm(row: u8, col: u8, color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            vcf_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    const first_move = threats_mod.Position{ .row = row, .col = col };
    const result = vcf.findVCFSequenceFromFirstMove(cells, first_move, cell_color, max_depth, time_limit_ms, max_nodes);

    vcf_seq_buffer[0] = if (result.found) 1 else 0;
    vcf_seq_buffer[1] = result.len;
    vcf_seq_buffer[2] = if (result.is_forbidden_trap) 1 else 0;

    if (result.found) {
        for (0..result.len) |i| {
            vcf_seq_buffer[3 + i * 2] = result.sequence[i].row;
            vcf_seq_buffer[3 + i * 2 + 1] = result.sequence[i].col;
        }
    }
}

// ─── 詰み木シリアライズ（#22 共通） ──────────────────────

/// 直列化スクラッチ（compact 済みの木の格納先）。表示用途の上限。
const MAX_SER_NODES: u16 = 1024;
const MAX_SER_DEFENSES: u16 = 2048;
var serialize_nodes: [MAX_SER_NODES]ft.TreeNode = undefined;
var serialize_defenses: [MAX_SER_DEFENSES]ft.TreeDefense = undefined;

/// 詰み木（アリーナ＋root）を buffer の start 位置から直列化する。
///
/// ワイヤ形式（little-endian u16）:
///   [start]      node_count    (u16 LE)
///   [start+2]    defense_count (u16 LE)
///   [start+4]    node_count × { row:u8, col:u8, defense_start:u16 LE, defense_count:u16 LE }  (6B)
///   [...]        defense_count × { row:u8, col:u8, child_node:u16 LE }                        (4B)
///   node[0] = root。child_node == 0xFFFF は終端（継続なし）。
///   node_count == 0 は木なし（TS 側は sequence から線形木を合成する）。
/// 直近に書き出した詰み木の健全性（issue #122 レバー4）
///
/// どちらも「詰み判定は壊れないが表示の受け分岐が欠ける」種類の劣化。
/// バッファ形式を変えずに読めるよう getter で露出する。
var last_tree_overflow: bool = false;
var last_tree_defense_truncated: bool = false;

/// アリーナのノード/受け上限を超えて枝が terminal に倒れたか
export fn getLastForcedWinTreeOverflow() u8 {
    return if (last_tree_overflow) 1 else 0;
}

/// 1ノードの受けが `ft.MAX_DEFENSES_PER_NODE` を超えて切り捨てられたか
export fn getLastForcedWinTreeDefenseTruncated() u8 {
    return if (last_tree_defense_truncated) 1 else 0;
}

fn writeForcedWinTree(buffer: []u8, start: usize, arena: *const ft.Arena, root: u16) void {
    last_tree_overflow = arena.overflow;
    last_tree_defense_truncated = arena.defense_truncated;
    const r = ft.serializeCompact(arena, root, serialize_nodes[0..], serialize_defenses[0..]);
    std.mem.writeInt(u16, buffer[start..][0..2], r.node_count, .little);
    std.mem.writeInt(u16, buffer[start + 2 ..][0..2], r.defense_count, .little);
    var pos: usize = start + 4;
    for (0..r.node_count) |i| {
        const n = serialize_nodes[i];
        buffer[pos] = n.attacker.row;
        buffer[pos + 1] = n.attacker.col;
        std.mem.writeInt(u16, buffer[pos + 2 ..][0..2], n.defense_start, .little);
        std.mem.writeInt(u16, buffer[pos + 4 ..][0..2], n.defense_count, .little);
        pos += 6;
    }
    for (0..r.defense_count) |i| {
        const d = serialize_defenses[i];
        buffer[pos] = d.defender.row;
        buffer[pos + 1] = d.defender.col;
        std.mem.writeInt(u16, buffer[pos + 2 ..][0..2], d.child_node, .little);
        pos += 4;
    }
}

// ─── Mise-VCF Sequence ──────────────────────────────────

const mise_vcf = @import("mise_vcf.zig");

/// Mise-VCF手順バッファ（VCT同様、詰み木を含むため大きめ）
/// フォーマットは vct_seq_buffer と同一（writeVCTResult / writeForcedWinTree 参照）:
/// [0] found, [1] seq_len, [2] isForbiddenTrap, [3..] sequence row/col ペア,
/// その後 writeForcedWinTree の木セクション。
var mise_vcf_seq_buffer: [16384]u8 = .{0} ** 16384;

export fn getMiseVCFSequenceBuffer() [*]u8 {
    return &mise_vcf_seq_buffer;
}

/// Mise-VCF手順を探索し結果を mise_vcf_seq_buffer に書き込む
export fn findMiseVCFSequenceWasm(color: u8, time_limit_ms: u32, max_nodes: u32, collect_branches: u8) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            mise_vcf_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    const result = mise_vcf.findMiseVCFSequence(cells, cell_color, time_limit_ms, max_nodes, collect_branches != 0);

    mise_vcf_seq_buffer[0] = if (result.found) 1 else 0;
    mise_vcf_seq_buffer[1] = result.len;
    mise_vcf_seq_buffer[2] = if (result.is_forbidden_trap) 1 else 0;

    if (result.found) {
        for (0..result.len) |i| {
            mise_vcf_seq_buffer[3 + i * 2] = result.sequence[i].row;
            mise_vcf_seq_buffer[3 + i * 2 + 1] = result.sequence[i].col;
        }

        // 詰み木（VCT と同一フォーマット、writeForcedWinTree 参照）
        const offset = 3 + @as(usize, result.len) * 2;
        writeForcedWinTree(mise_vcf_seq_buffer[0..], offset, &mise_vcf.g_tree_arena, result.tree_root);
    }
}

// ─── VCT Sequence ──────────────────────────────────────

const vct = @import("vct.zig");

/// VCT手順バッファ（詰み木を含むため大きめ）
/// [0]: found (0 or 1)
/// [1]: seq_len
/// [2]: isForbiddenTrap (0 or 1)
/// [3..3+seq_len*2]: row,col pairs (メインPV = 木の defenses[0] 連鎖)
/// offset = 3 + seq_len * 2 以降: writeForcedWinTree の木セクション
///   [offset] node_count(u16 LE), [offset+2] defense_count(u16 LE),
///   nodes(各6B), defenses(各4B)。詳細は writeForcedWinTree 参照。
var vct_seq_buffer: [16384]u8 = .{0} ** 16384;

export fn getVCTSequenceBuffer() [*]u8 {
    return &vct_seq_buffer;
}

/// VCTSequenceResult をバッファにシリアライズ
fn writeVCTResult(result: vct.VCTSequenceResult) void {
    vct_seq_buffer[0] = if (result.found) 1 else 0;
    vct_seq_buffer[1] = result.len;
    vct_seq_buffer[2] = if (result.is_forbidden_trap) 1 else 0;

    if (result.found) {
        for (0..result.len) |i| {
            vct_seq_buffer[3 + i * 2] = result.sequence[i].row;
            vct_seq_buffer[3 + i * 2 + 1] = result.sequence[i].col;
        }

        // 詰み木（writeForcedWinTree 参照）
        const offset = 3 + @as(usize, result.len) * 2;
        writeForcedWinTree(vct_seq_buffer[0..], offset, &vct.g_tree_arena, result.tree_root);
    }
}

/// VCT手順を探索し結果を vct_seq_buffer に書き込む
export fn findVCTSequenceWasm(color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32, collect_branches: u8) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            vct_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    // 攻めの追い詰め手順提示（自分の forcedWin 検出）なので lenient（main 挙動）。
    // 相手の被詰み判定には findVCTSequenceStrictWasm を使うこと。
    const result = vct.findVCTSequence(cells, cell_color, max_depth, time_limit_ms, max_nodes, collect_branches != 0, .lenient);
    writeVCTResult(result);
}

/// VCT手順を探索し結果を vct_seq_buffer に書き込む（被詰み判定専用・strict）
///
/// 相手（防御側）がカウンターフォーでテンポを奪い返せる手順は「幻の被詰み」として
/// 棄却する。review の checkForcedLoss（自分の着手が相手の VCT を許したか）専用。
/// 自分の forcedWin 検出（攻め）には使わないこと（真正VCTまで棄却され弱体化する）。
export fn findVCTSequenceStrictWasm(color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32, collect_branches: u8) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            vct_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    const result = vct.findVCTSequence(cells, cell_color, max_depth, time_limit_ms, max_nodes, collect_branches != 0, .strict);
    writeVCTResult(result);
}

/// 指定初手からのVCT手順を探索
export fn findVCTSequenceFromFirstMoveWasm(row: u8, col: u8, color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32, collect_branches: u8) void {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => {
            vct_seq_buffer[0] = 0;
            return;
        },
    };

    const cells = &board.board_cells;
    const first_move = threats_mod.Position{ .row = row, .col = col };
    const result = vct.findVCTSequenceFromFirstMove(cells, first_move, cell_color, max_depth, time_limit_ms, max_nodes, collect_branches != 0);
    writeVCTResult(result);
}

/// 指定手がVCT開始手として有効かチェック
export fn isVCTFirstMoveWasm(row: u8, col: u8, color: u8, max_depth: u8, time_limit_ms: u32, max_nodes: u32) u8 {
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => return 0,
    };

    const cells = &board.board_cells;
    const move = threats_mod.Position{ .row = row, .col = col };
    return if (vct.isVCTFirstMove(cells, move, cell_color, max_depth, time_limit_ms, max_nodes)) 1 else 0;
}

fn writeResult(row: u8, col: u8, score: i32, completed_depth: u8, top_candidates: ?*const [search.TOP_CANDIDATES]minimax.MoveScoreEntry, top_candidate_count: u8, exact_mask: u8) void {
    result_buffer[0] = row;
    result_buffer[1] = col;
    const score_bytes: [4]u8 = @bitCast(score);
    result_buffer[2] = score_bytes[0];
    result_buffer[3] = score_bytes[1];
    result_buffer[4] = score_bytes[2];
    result_buffer[5] = score_bytes[3];
    result_buffer[6] = completed_depth;
    result_buffer[7] = top_candidate_count;
    result_buffer[RESULT_EXACT_MASK_OFFSET] = exact_mask;

    // 候補手リスト: offset 8 から、各6バイト（row + col + score_i32_le）
    if (top_candidates) |candidates| {
        for (0..@min(top_candidate_count, search.TOP_CANDIDATES)) |i| {
            const base = 8 + i * 6;
            result_buffer[base] = candidates[i].move.row;
            result_buffer[base + 1] = candidates[i].move.col;
            const c_score_bytes: [4]u8 = @bitCast(candidates[i].score);
            result_buffer[base + 2] = c_score_bytes[0];
            result_buffer[base + 3] = c_score_bytes[1];
            result_buffer[base + 4] = c_score_bytes[2];
            result_buffer[base + 5] = c_score_bytes[3];
        }
    }
}

// --- Quiescence 診断トレース（quiescence.zig の q_trace） ---

/// トレース結果バッファ（固定レイアウト・リトルエンディアン）
///
/// | offset | field                                          |
/// | ------ | ---------------------------------------------- |
/// | 0      | value (i32)                                    |
/// | 4      | standpat_root (i32)                            |
/// | 8      | pv_len (u32)                                   |
/// | 12     | cut (u32; quiescence.QCut の @intFromEnum)     |
/// | 16     | pv: MAX_Q_PV_LEN × (row u32, col u32)          |
/// | 96     | standpats: (MAX_Q_PV_LEN+1) × i32              |
/// 合計 140 バイト（MAX_Q_PV_LEN = 10）。pv_len を越える pv / standpats は 0 埋め。
const Q_TRACE_PV_OFFSET: usize = 16;
const Q_TRACE_STANDPATS_OFFSET: usize = Q_TRACE_PV_OFFSET + @as(usize, quiescence.MAX_Q_PV_LEN) * 8;
const Q_TRACE_BUFFER_LEN: usize = Q_TRACE_STANDPATS_OFFSET + (@as(usize, quiescence.MAX_Q_PV_LEN) + 1) * 4;
var q_trace_buffer: [Q_TRACE_BUFFER_LEN]u8 = .{0} ** Q_TRACE_BUFFER_LEN;

export fn getQTraceBuffer() [*]u8 {
    return &q_trace_buffer;
}

/// 現在の盤面（board_cells）で `color` 手番の静止探索を 1 回トレース付きで走らせ、
/// 結果を `getQTraceBuffer()` に書く。挙動観測用（TT は使わない・探索 stats には触らない）。
///
/// - `last_row = 255` で last_move なし（相手の直前手が四なら受けを強制するため必要）
/// - `eval_options_flags` は findBestMove と同じデコード（葉評価部分のみ使用）
/// - `q_depth` は MAX_QUIESCENCE_DEPTH に丸める
/// - color が不正なら全 0 を書く
export fn quiescenceTraceWasm(color: u8, last_row: u8, last_col: u8, eval_options_flags: u32, q_depth: u8) void {
    @memset(&q_trace_buffer, 0);
    const cell_color: board.Cell = switch (color) {
        1 => .black,
        2 => .white,
        else => return,
    };
    const last_move: ?threats_mod.Position = if (last_row < board.BOARD_SIZE and last_col < board.BOARD_SIZE)
        .{ .row = last_row, .col = last_col }
    else
        null;

    const cells = &board.board_cells;
    const board_eval_options = boardEvalOptionsFromFlags(eval_options_flags);
    incremental_eval.initFromBoard(cells, .{
        .connectivity_bonus = board_eval_options.connectivity_bonus,
        .single_four_penalty_multiplier = board_eval_options.single_four_penalty_multiplier,
        .eval_basis = board_eval_options.eval_basis,
    });

    var stats = quiescence.QSearchStats{};
    var timeout_flag = false;
    var node_counter: u32 = 0;
    _ = quiescence.quiescenceSearchTraced(
        cells,
        zobrist.computeBoardHash(cells),
        true,
        cell_color,
        -scores_mod.INFINITY,
        scores_mod.INFINITY,
        last_move,
        board_eval_options,
        q_depth,
        &stats,
        .{ .node_counter = &node_counter, .no_time_limit = true, .timeout_flag = &timeout_flag },
        &tt_mod.global_tt,
    );

    const t = quiescence.q_trace;
    std.mem.writeInt(i32, q_trace_buffer[0..4], t.value, .little);
    std.mem.writeInt(i32, q_trace_buffer[4..8], t.standpat_root, .little);
    std.mem.writeInt(u32, q_trace_buffer[8..12], t.pv_len, .little);
    std.mem.writeInt(u32, q_trace_buffer[12..16], @intFromEnum(t.cut), .little);
    for (0..t.pv_len) |i| {
        const base = Q_TRACE_PV_OFFSET + i * 8;
        std.mem.writeInt(u32, q_trace_buffer[base..][0..4], t.pv[i].row, .little);
        std.mem.writeInt(u32, q_trace_buffer[base + 4 ..][0..4], t.pv[i].col, .little);
    }
    for (0..@as(usize, t.pv_len) + 1) |i| {
        const base = Q_TRACE_STANDPATS_OFFSET + i * 4;
        std.mem.writeInt(i32, q_trace_buffer[base..][0..4], t.standpats[i], .little);
    }
}
