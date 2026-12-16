/// Minimax探索コア（TT/Move Ordering統合版）
///
/// Alpha-Beta + NMP/LMR/Futility/PVS/Threat Extension
/// TS版 minimaxCore.ts に対応
const bitboard = @import("bitboard.zig");
const board_mod = @import("board.zig");
const deadline = @import("deadline.zig");
const budget_mod = @import("budget.zig");
const evaluate = @import("evaluate.zig");
const forbidden = @import("forbidden.zig");
const incremental_eval = @import("incremental_eval.zig");
const move_gen = @import("move_gen.zig");
const move_order = @import("move_order.zig");
const position_eval = @import("position_eval.zig");
const quiescence = @import("quiescence.zig");
const scores = @import("scores.zig");
const tt_mod = @import("tt.zig");
const vcf_mod = @import("vcf.zig");
const vct_mod = @import("vct.zig");
const zobrist = @import("zobrist.zig");
const std = @import("std");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;
const DIRECTIONS = board_mod.DIRECTIONS;

pub const Position = @import("threats.zig").Position;

// =============================================================================
// 探索テクニック定数（TS版 techniques.ts に対応）
// =============================================================================

/// LMRを適用する候補手のインデックス閾値
const LMR_MOVE_THRESHOLD: u16 = 3;

/// LMRを適用する最小探索深度
const LMR_MIN_DEPTH: u8 = 3;

/// LMR フォールバック削減量
const LMR_REDUCTION: u8 = 1;

/// 非生産的四に対するLMR追加リダクション量
const LMR_PLAIN_FOUR_EXTRA_REDUCTION: u8 = 1;

/// NMP を適用する最小探索深度
const NMP_MIN_DEPTH: u8 = 3;

/// NMP による探索深度の削減量（動的: 深いほど積極的に刈る、R=3上限）
fn calcNmpReduction(depth: u8) u8 {
    // depth 3-5: R=2, depth 6+: R=3
    return @min(3, 2 + (depth -| 3) / 3);
}

/// 最大延長回数
const MAX_EXTENSIONS: u8 = 1;

/// Futility マージン（自分の手番）
const FUTILITY_MARGINS_SELF = [4]i32{ 0, 1000, 200, 1000 };

/// Futility マージン（相手の手番）
const FUTILITY_MARGINS_OPPONENT = [4]i32{ 0, 4100, 1300, 3000 };

/// LMR 対数テーブル（comptime生成）
const LMR_TABLE = blk: {
    const max_depth = 16;
    const max_moves = 32;
    var table: [max_depth][max_moves]u8 = undefined;
    for (0..max_depth) |d| {
        for (0..max_moves) |m| {
            if (d < 3 or m < 3) {
                table[d][m] = 0;
            } else {
                const log_d = @log(@as(f64, @floatFromInt(d)));
                const log_m = @log(@as(f64, @floatFromInt(m)));
                const val: i32 = @intFromFloat(@max(1.0, @floor(0.5 * log_d * log_m)));
                table[d][m] = @intCast(@max(1, val));
            }
        }
    }
    break :blk table;
};

fn getLMRReduction(depth: u8, move_index: u16) u8 {
    const d = @min(depth, 15);
    const m: u8 = @intCast(@min(move_index, 31));
    return LMR_TABLE[d][m];
}

// =============================================================================
// 探索コンテキスト
// =============================================================================

/// Counter-move テーブル: [row][col] => ?Position
pub const CounterMoveTable = [BOARD_SIZE][BOARD_SIZE]?Position;

pub fn initCounterMoveTable() CounterMoveTable {
    return [_][BOARD_SIZE]?Position{[_]?Position{null} ** BOARD_SIZE} ** BOARD_SIZE;
}

/// 探索統計
pub const SearchStats = struct {
    nodes: u32 = 0,
    tt_hits: u32 = 0,
    tt_cutoffs: u32 = 0,
    beta_cutoffs: u32 = 0,
    null_move_trials: u32 = 0,
    null_move_cutoffs: u32 = 0,
    futility_prunes: u32 = 0,
    threat_extensions: u32 = 0,
    lmr_trials: u32 = 0,
    lmr_researches: u32 = 0,
    q_search_nodes: u32 = 0,
    threat_probe_cutoffs: u32 = 0,
    // --- 以下は stats バッファ拡張（getSearchFeatures bit1。append-only） ---
    /// 事前探索（VCF / 相手 VCF / ミセ VCF / VCT）の消費ノード。両モードで記録。
    /// `nodes` への加算は決定的モードのみ。
    pre_search_nodes: u32 = 0,
    /// 脅威プローブ（VCF + VCT）の消費ノード。両モードで記録。
    /// `nodes` への加算は決定的モードのみ。
    probe_nodes: u32 = 0,
    /// 絶対デッドライン（安全弁）が発火したか（0/1）。
    absolute_deadline_hit: u32 = 0,
    /// 脅威プローブ（`threatProbe`）の呼び出し回数。両モードで記録。
    probe_calls: u32 = 0,
    /// 脅威プローブの VCT 探索が上限（時間 or ノード）に当たって打ち切られた回数。
    /// 判定は VCT 子 limiter の `tripped`（探索中に `exceeded()` が true を返した）。
    /// VCF 部分は数えない。較正用（設計メモ bench-fixed-nodes §2.3）。
    probe_cap_hits: u32 = 0,
    // --- 根の最善手の「自ら追い詰めに入る手」検証（search.zig `avoidWalkInIfNeeded`。
    //     設計メモ opp-vct-walkin-2026-09-12 §5.4。append-only、+68〜+80 と +84〜+88） ---
    /// 検証した候補数（最善手 + 代替候補。最大 `search.WALKIN_MAX_CHECKS`）
    walkin_checks: u32 = 0,
    /// 最善手を安全な代替候補に切り替えた回数（0/1）
    walkin_switches: u32 = 0,
    /// 最善手の検証が判定不能だった回数（0/1）。予約予算が無い／尽きていて走れなかったか、
    /// 走ったが上限に当たって「なし」で終わった（= tripped。較正用の到達率）。
    /// 発火後に再探索の時間が足りなかった件は数えない（`walkin_fired == 1 and walkin_switches == 0`
    /// で分かる）
    walkin_skipped: u32 = 0,
    /// 除外再探索（最善手を除外した根の再探索）の消費ノード。主探索と同じ経路なので
    /// 両モードで `nodes` に含まれる
    walkin_nodes: u32 = 0,
    /// 最善手が「自ら追い詰めに入る手」と判定された回数（0/1。= 除外再探索が始まった）
    walkin_fired: u32 = 0,
    /// 検証（相手の VCT 探索）の消費ノード。両モードで記録。`nodes` への加算は決定的モードのみ
    walkin_vct_nodes: u32 = 0,
};

/// 探索コンテキスト
pub const SearchContext = struct {
    tt: *tt_mod.TranspositionTable,
    history: *move_order.HistoryTable,
    killers: *move_order.KillerMoves,
    counter_moves: *CounterMoveTable,
    stats: SearchStats,
    eval_options: position_eval.EvalOptions,
    board_eval_options: evaluate.EvalOptions,

    /// 探索停止タイムスタンプ（deadline ベース）
    deadline: u32 = 0,
    timeout_flag: bool = false,
    /// ノード数上限
    max_nodes: u32 = 0, // 0 = 無制限
    node_count_exceeded: bool = false,
    /// 絶対時間制限
    absolute_deadline: u32 = 0,
    absolute_deadline_exceeded: bool = false,

    /// 時間制限なしモード
    no_time_limit: bool = false,

    /// 予算ポリシー（決定的モード / 時間モード）。`findBestMoveIterative` が一度だけ導出して渡す。
    budget: budget_mod.BudgetPolicy = budget_mod.BudgetPolicy.TIME_MODE,

    /// 根の除外集合（セル index のビット集合）。`findBestMoveWithTT` の根の手ループだけが見る
    /// （深さ > 0 のノードには影響しない）。`search.avoidWalkInIfNeeded` が「最善手を除いた
    /// 再探索」に使う（設計メモ opp-vct-walkin §5.3 v3）。通常は空。
    root_excluded: std.bit_set.IntegerBitSet(board_mod.CELL_COUNT) = std.bit_set.IntegerBitSet(board_mod.CELL_COUNT).initEmpty(),

    /// 根の「反撃の四」の集合（セル index のビット集合）。相手に活三があるとき、受け点ではない
    /// 自分の四を根に残す（`search.findBestMoveIterative`）。これらの手は `searchRootMove` で
    /// 直後の脅威プローブを厳密にする（受ける側＝自分の五点を無視しない）。緩いままだと、
    /// 相手の VCT が自分の四を無視して成立し、反撃の四がすべて負けに見える。通常は空。
    root_counter_fours: std.bit_set.IntegerBitSet(board_mod.CELL_COUNT) = std.bit_set.IntegerBitSet(board_mod.CELL_COUNT).initEmpty(),
    /// 脅威プローブを厳密にするノードのハッシュ（0 = なし）。`searchRootMove` が反撃の四の子だけに立てる。
    strict_probe_hash: u64 = 0,

    /// 探索打ち切り（時間切れ/ノード上限/絶対時間制限）が発生しているか
    pub inline fn isAborted(self: *const SearchContext) bool {
        return self.timeout_flag or self.node_count_exceeded or self.absolute_deadline_exceeded;
    }

    pub fn init(
        tt: *tt_mod.TranspositionTable,
        history: *move_order.HistoryTable,
        killers: *move_order.KillerMoves,
        counter_moves: *CounterMoveTable,
        eval_options: position_eval.EvalOptions,
        board_eval_options: evaluate.EvalOptions,
    ) SearchContext {
        return .{
            .tt = tt,
            .history = history,
            .killers = killers,
            .counter_moves = counter_moves,
            .stats = .{},
            .eval_options = eval_options,
            .board_eval_options = board_eval_options,
        };
    }
};

// =============================================================================
// Threat Extension: 四三判定
// =============================================================================

/// analyzeFourAndThree: 四と活三の有無を分析（石配置済み前提）
///
/// 五の判定は `forbidden.isFiveLength`（SSoT・#125）。黒はちょうど 5 連、白は 5 連以上。
/// 黒の長連（`forbidden.isOverlineLength`）は禁手なので五でも四でもなく、
/// **その着手自体が打てない**ため全フィールド false を返す（#132）。
///
/// 五と長連が同時に成立する黒の着手は**五が優先**（連珠ルール）。方向順に依存して
/// 結果が変わらないよう、長連を見つけても即 return せず全方向をスキャンしてから
/// 判定する。これは主探索の遅延禁手判定（`checkFive` を先に見て、五なら禁手判定を
/// スキップする）と同じ優先順位。
///
/// ⚠️ 現状の消費者（`isThreatExtensionCandidate` / LMR 調整 / `demotePlainFourIfNeeded`）は
/// いずれも `has_four` と `has_open_three` しか見ないため、黒長連での all-false 化は
/// **挙動としては no-op**（禁手手は主探索では遅延禁手判定で先に捨てられ、ここには届かない）。
/// あくまで構造体の契約（「has_five は五である」）を正しくするための変更。
pub fn analyzeFourAndThree(cells: []const Cell, row: u8, col: u8, color: Cell) struct { has_five: bool, has_four: bool, has_open_three: bool } {
    const jp = @import("jump_patterns.zig");
    var has_four = false;
    var has_open_three = false;
    var has_overline = false;

    for (DIRECTIONS, 0..) |dir, i| {
        const result = board_mod.analyzeDirectionOnCells(cells, row, col, dir.dr, dir.dc, color);

        // 五は長連より優先。1 方向でも五があればその時点で確定。
        if (forbidden.isFiveLength(result.count, color)) {
            return .{ .has_five = true, .has_four = false, .has_open_three = false };
        }

        // 黒の長連＝禁手。他方向に五がないか見終わるまで判定は保留する。
        if (forbidden.isOverlineLength(result.count, color)) {
            has_overline = true;
            continue;
        }

        // 四チェック
        if (result.count == 4 and (result.end1 == .empty or result.end2 == .empty)) {
            has_four = true;
        }

        // 跳び四チェック
        const dir_index = jp.DIRECTION_INDICES[i];
        if (!has_four and result.count != 4 and jp.checkJumpFour(cells, row, col, dir_index, color)) {
            has_four = true;
        }

        // 活三チェック
        if (result.count == 3 and result.end1 == .empty and result.end2 == .empty) {
            has_open_three = true;
        }
    }

    // 五が無く長連がある＝禁手。着手不可なので脅威として扱わない。
    if (has_overline) {
        return .{ .has_five = false, .has_four = false, .has_open_three = false };
    }

    return .{ .has_five = false, .has_four = has_four, .has_open_three = has_open_three };
}

/// Threat Extension の候補かどうか判定（自分の四三）
fn isThreatExtensionCandidate(cells: []const Cell, row: u8, col: u8, color: Cell) bool {
    const r = analyzeFourAndThree(cells, row, col, color);
    return !r.has_five and r.has_four and r.has_open_three;
}

// =============================================================================
// Threat Probe（脅威プローブ）
// =============================================================================

/// threatProbe の実行時トグル（Gate 0 計測用）。
/// probe 込み NPS は eval 退行を隠すため、probe 無効構成で NPS/time-to-depth を
/// 測る必要がある（docs/plans/eval-basis-prospect-2026-07-13.md §5 Gate 0）。
/// 既定 true なので既存の探索挙動・commit-bench 互換は不変。
pub var threat_probe_enabled: bool = true;

/// 脅威プローブの壁時計予算（ms）。時間モードのみ有効。
///
/// VCT は 50 → 25 ms（2026-09-09、docs/plans/strength-screen-2026-09-08.md §6.3〜6.4）:
/// プローブは主探索ノードの 8 割を食うため上限を半分にすると主探索が深くなり
/// （平均深さ 6.13 → 6.51）、時間モード v1 1,200 局で +27.6 [+12.4, +42.8]。
/// 上限到達率は 18.4% → 24.2%（ベンチ機 jobs=5 での値。壁時計なので遅い端末では到達率が上がる）。
/// VCF の 20 ms は据え置き。振り返り解析（timeLimit 5,000/15,000）も時間モード扱いなので同じ 25 ms が効く。
const PROBE_VCF_TIME_LIMIT: u32 = 20;
const PROBE_VCT_TIME_LIMIT: u32 = 25;

/// 脅威プローブ VCT のノード予算（決定的モード・時間モード共通。解析の `no_time_limit` は無制限）
///
/// 2026-11-19: 時間モードにも同じノード予算を掛ける（従来は `PROBE_VCT_TIME_LIMIT` のみ）。
/// プローブは探索時間の大半を占めるので、上限が時間だけだと、コードを速くしても上限に当たる
/// プローブは同じ 25 ms を使い切って仕事量が増えるだけで、思考時間が縮まない。仕事量で切れば
/// 端末の速さによらず同じ読みになり、速い端末ほど早く返る。値は時間 25 ms と到達率で対応づけた
/// 較正済みの 3k をそのまま使う（下記）。時間上限は遅い端末向けの安全弁として残す。
/// hard 400 局面の実測（持ち時間 10 秒）: 平均思考時間 2,994 → 893 ms、8 秒以上の手 87 → 2、
/// 深さ 7 完了 179 → 238。
///
/// 設計メモ docs/plans/bench-fixed-nodes-2026-09-06.md §2.1/§2.3。時間定数の隣に置く。
/// §7.13 で較正済み（2026-09-07）: 時間モードのプローブ上限到達率 18.8%（平均 2,009 ノード）
/// に一致する値（§7.8〜7.9。2k は到達率過大、20k は「高価なプローブを切って安いものを
/// 多数回す」配分が崩れ −60 Elo）。VCF は両モードとも既存の 100/200 ノード。
///
/// 2026-09-09: 時間上限 25 ms（到達率 24.2%）に合わせて 6k → 3k（固定 3k の到達率 25.4%、
/// strength-screen-2026-09-08.md §6.3）。固定 764 局で 6k に対し +35.6 [+15.3, +56.2]。
pub const PROBE_VCT_NODES: u32 = 3000;

/// 深度適応型バジェット（TS版 threatProbe.ts の getThreatBudget に対応）
const ThreatBudget = struct {
    vcf_depth: u8,
    vcf_nodes: u32,
    vct_depth: u8,
    vct_nodes: u32,
    /// 壁時計予算（ms）。0 = 時間で縛らない
    vcf_time: u32,
    vct_time: u32,
};

/// **issue #119 注意: `vct_nodes = 0` は「旧挙動の維持」ではなく意図的な緩和**
///
/// #119 以前、VCT 経路は攻め手をノードとして計上していなかったが、`limiter` を
/// 共有する VCF 経路（`classifyOpponentThreat(.root)` のフル深度 `hasVCF` や
/// `hasVCT` 冒頭の `hasVCF` など）ではノードが進んでいたため、旧 `vct_nodes = 500`
/// は**部分的に効く上限**で、実際しばしば食い潰されていた。
///
/// #119 で攻め手も計上するようになると 500 は全域で効く上限になり、
/// 41,442 ノード級の真正 VCT でも届かなくなる＝対局 CPU の挙動が大きく変わる。
/// #119 の目的は振り返りフォールバックの予算を効かせることなので、ここでは
/// `vct_nodes = 0`（`max_nodes` 無効）にして**ノード制限を外す**。
///
/// つまり対局側の VCT プローブは `threatProbe` の 50ms（解析モードでは無制限）
/// だけで縛られる形になり、**旧実装より深く探せる（＝挙動は変わる）**。
/// あわせて攻め手ごとに `exceeded()` を見るようになったので 50ms の粒度も細かくなり、
/// 手順長の α カットも非収集モード＝対局経路に効く。
/// 予算値は当初未較正（#137）。2026-09-09 に VCT を 25 ms へ較正（上の定数コメント参照）。
///
/// `vcf_nodes` は `vcf.zig` が元から計上していた実効値。こちらは据え置き。
///
/// **決定的モード**（`policy.deterministic`）では時間を 0 にし、VCT に `policy.probe_vct_nodes`
/// のノード予算を与える（設計メモ bench-fixed-nodes §2.3）。**時間モード**は時間上限と
/// 同じノード予算の両方で縛る（先に当たったほうで打ち切り）。`no_time_limit`（解析）は
/// 従来どおり時間 0・VCT ノード無制限。
fn getThreatBudget(minimax_depth: u8, no_time_limit: bool, policy: budget_mod.BudgetPolicy) ThreatBudget {
    const timed = !no_time_limit and !policy.deterministic;
    const vcf_time: u32 = if (timed) PROBE_VCF_TIME_LIMIT else 0;
    const vct_time: u32 = if (timed) PROBE_VCT_TIME_LIMIT else 0;
    // 解析（`no_time_limit` かつ非決定的）だけはノード無制限
    const vct_nodes: u32 = if (timed or policy.deterministic) policy.probe_vct_nodes else 0;
    if (minimax_depth >= 4) {
        return .{ .vcf_depth = 8, .vcf_nodes = 200, .vct_depth = 4, .vct_nodes = vct_nodes, .vcf_time = vcf_time, .vct_time = vct_time };
    }
    // depth 3
    return .{ .vcf_depth = 6, .vcf_nodes = 100, .vct_depth = 0, .vct_nodes = vct_nodes, .vcf_time = vcf_time, .vct_time = vct_time };
}

/// 脅威プローブの結果
const ThreatProbeResult = struct {
    move: ?Position,
    /// プローブ（VCF + VCT）が消費したノード数
    nodes: u32,
    /// VCT 探索が上限（時間 or ノード）で打ち切られたか（VCT 子 limiter の `tripped`）
    vct_cap_hit: bool = false,
    /// 時間の上限で打ち切られたか（ノード上限での打ち切りは含まない）。時間で切れた
    /// 「見つからない」は、残り時間しだいで変わるのでキャッシュしない
    time_cut: bool = false,
};

/// 時間の上限で打ち切られたか（ノード上限に達していれば、ノードでの打ち切りとみなす）
fn cutByTime(limiter: *const vcf_mod.TimeLimiter) bool {
    return limiter.tripped and !(limiter.max_nodes > 0 and limiter.nodes >= limiter.max_nodes);
}

// =============================================================================
// 脅威プローブのキャッシュ
//
// 反復深化と再探索で、同じ局面を同じ予算で何度もプローブする（決定的モード 4 局で
// プローブの 38%、プローブノードの 63% が同じキーの再実行で、結果はすべて初回と一致）。
// プローブの結果は盤・手番・予算の段（depth 3 / 4 以上）・防御ノードかどうかで決まる。
// 予算の方針（時間・決定的）は探索 1 回の間は変わらないので、探索ごとに世代を進めて
// 前の探索のエントリを無効にする。有効にするのは `findBestMoveIterative` の間だけ。
// =============================================================================

const PROBE_CACHE_SIZE: usize = 1 << 16;

const ProbeCacheEntry = struct {
    key: u64 = 0,
    generation: u32 = 0,
    result: ThreatProbeResult = .{ .move = null, .nodes = 0 },
};

var probe_cache: [PROBE_CACHE_SIZE]ProbeCacheEntry = [_]ProbeCacheEntry{.{}} ** PROBE_CACHE_SIZE;
var probe_cache_generation: u32 = 0;
/// `findBestMoveIterative` の間だけ true（ほかの入口では予算の方針が揃う保証がない）
pub var probe_cache_active: bool = false;

/// 新しい探索の開始。前の探索のエントリを無効にする（世代 0 は「空」に使う）
pub fn newProbeCacheGeneration() void {
    probe_cache_generation +%= 1;
    if (probe_cache_generation == 0) probe_cache_generation = 1;
}

fn probeCacheKey(hash: u64, is_maximizing: bool, depth: u8) u64 {
    return hash ^
        (if (is_maximizing) @as(u64, 0x9E3779B97F4A7C15) else 0) ^
        (if (depth >= 4) @as(u64, 0xC2B2AE3D27D4EB4F) else 0);
}

/// 脅威プローブ: 手番側のVCF/VCTをチェック
/// VCF/VCTが見つかれば初手を返す
///
/// 消費ノードは `result.nodes` で返す（呼び出し側が `stats.probe_nodes` と、
/// 決定的モードでは `stats.nodes` にも計上する。設計メモ bench-fixed-nodes §2.3）。
fn threatProbe(
    cells: []Cell,
    color: Cell,
    minimax_depth: u8,
    no_time_limit: bool,
    // 防御ノード（相手の被詰み判定）では strict 耐性検証で偽の追い詰め
    // （幻の被詰み）を棄却する。攻めノードは lenient で真正VCTを取りこぼさない。
    defensive: bool,
    /// メイン探索の締切（絶対時刻 ms、0 = 無制限）。プローブはこの残り時間を超えない
    /// （issue #147 B）。
    search_deadline: u32,
    policy: budget_mod.BudgetPolicy,
    /// true なら受ける側の五点が 1 つのときの制限も守る（根の反撃の四の直後。`SearchContext.root_counter_fours`）
    strict_single_five: bool,
) ThreatProbeResult {
    const budget = getThreatBudget(minimax_depth, no_time_limit, policy);

    // プローブの中だけ、受ける側の五点が 1 つのときの VCF の制限を外す（理由は vcf.zig の変数の説明）
    const prev_ignore = vcf_mod.probe_ignores_single_defender_five;
    vcf_mod.probe_ignores_single_defender_five = !strict_single_five;
    defer vcf_mod.probe_ignores_single_defender_five = prev_ignore;

    // プローブの親＝メイン探索の残り時間。プローブ独自の PROBE_VCF_TIME_LIMIT / PROBE_VCT_TIME_LIMIT は
    // 親の残りとの min を取る（`TimeLimiter.child` が SSoT）。
    // 子 limiter は段ごとに 1 回だけ作り（時計読みを増やさない）、そのまま探索の限界として
    // 渡して消費を親へ charge する。`parent.nodes` が VCF + VCT の合計になる。
    var parent = vcf_mod.TimeLimiter.untilDeadline(if (no_time_limit) 0 else search_deadline);

    // VCF探索（軽量・常にチェック）。VCFは受け一意で偽陽性が出にくいため常に lenient。
    var vcf_budget = parent.child(budget.vcf_time, budget.vcf_nodes);
    if (vcf_budget.exceeded()) return .{ .move = null, .nodes = parent.nodes, .time_cut = cutByTime(&vcf_budget) };
    const vcf_move = vcf_mod.findVCFMoveWithLimiter(cells, color, budget.vcf_depth, &vcf_budget);
    parent.charge(vcf_budget.nodes);
    if (vcf_move) |m| return .{ .move = m, .nodes = parent.nodes };
    const vcf_time_cut = cutByTime(&vcf_budget);

    // VCT探索（予算が許す場合のみ）
    if (budget.vct_depth > 0) {
        var vct_budget = parent.child(budget.vct_time, budget.vct_nodes);
        if (vct_budget.exceeded()) return .{ .move = null, .nodes = parent.nodes, .time_cut = true };
        const vct_move = vct_mod.findVCTMoveWithLimiter(
            cells,
            color,
            budget.vct_depth,
            &vct_budget,
            if (defensive) .strict else .lenient,
        );
        parent.charge(vct_budget.nodes);
        if (vct_move) |m| return .{ .move = m, .nodes = parent.nodes, .vct_cap_hit = vct_budget.tripped };
        return .{ .move = null, .nodes = parent.nodes, .vct_cap_hit = vct_budget.tripped, .time_cut = vcf_time_cut or cutByTime(&vct_budget) };
    }

    return .{ .move = null, .nodes = parent.nodes, .time_cut = vcf_time_cut };
}

/// `threatProbe` をキャッシュ越しに呼ぶ。命中しても消費ノードは初回と同じ値を返す
/// （決定的モードのノード計上を変えないため）。
fn cachedThreatProbe(
    cells: []Cell,
    hash: u64,
    is_maximizing: bool,
    color: Cell,
    minimax_depth: u8,
    no_time_limit: bool,
    search_deadline: u32,
    policy: budget_mod.BudgetPolicy,
    strict_single_five: bool,
) ThreatProbeResult {
    if (!probe_cache_active) {
        return threatProbe(cells, color, minimax_depth, no_time_limit, !is_maximizing, search_deadline, policy, strict_single_five);
    }
    const key = probeCacheKey(hash, is_maximizing, minimax_depth) ^
        (if (strict_single_five) @as(u64, 0x165667B19E3779F9) else 0);
    const slot = &probe_cache[@as(usize, @truncate(key & (PROBE_CACHE_SIZE - 1)))];
    if (slot.generation == probe_cache_generation and slot.key == key) {
        return slot.result;
    }
    const result = threatProbe(cells, color, minimax_depth, no_time_limit, !is_maximizing, search_deadline, policy, strict_single_five);
    if (result.move != null or !result.time_cut) {
        slot.* = .{ .key = key, .generation = probe_cache_generation, .result = result };
    }
    return result;
}

// =============================================================================
// Minimax探索本体
// =============================================================================

/// 打ち切り時の静的評価に使う EvalOptions を返す。
///
/// eval_basis==.prospect のときのみ、その場の手番（is_maximizing）から
/// last_mover_is_perspective を上書きする（prospect は stm 供給が仕様のため）。
/// legacy のときは ctx.board_eval_options を無変更で返す — legacy パスの
/// 挙動・Elo を一切変えないため（TEMPO 割引が新たに発火してはならない）。
///
/// **stm 供給ルールの非対称性（quiescence.zig と対比）**: quiescence.zig の
/// quiescenceSearch は legacy/prospect どちらでも常時 is_maximizing から
/// last_mover_is_perspective を導出する（既存挙動・変更なし）。一方この
/// abortEvalOptions は **prospect のみ** stm を供給し、legacy は常に
/// ctx.board_eval_options（既定 .unset）のまま――legacy の TEMPO 割引を
/// minimax の abort 経路で新規発火させないための P1 実装決定。同じ「静的評価」
/// でも呼び出し元（minimax の abort 分岐 / quiescence の stand-pat）で stm 供給
/// ルールが異なる点に注意。
fn abortEvalOptions(ctx: *SearchContext, is_maximizing: bool) evaluate.EvalOptions {
    if (ctx.board_eval_options.eval_basis != .prospect) return ctx.board_eval_options;
    var opts = ctx.board_eval_options;
    // is_maximizing=true  → 現在手番は perspective → 最後の着手は相手 → .no
    // is_maximizing=false → 現在手番は相手         → 最後の着手は perspective → .yes
    opts.last_mover_is_perspective = if (is_maximizing) .no else .yes;
    return opts;
}

/// SearchContext から quiescence の打ち切り制御を構築する。
/// 制限のセマンティクス（deadline/ノード予算の意味）の SSoT は SearchContext 側にあり、
/// フィールド転記をここに一本化して呼び出し側とのドリフトを防ぐ。
fn qLimitsFrom(ctx: *SearchContext) quiescence.QLimits {
    return .{
        .node_counter = &ctx.stats.nodes,
        .max_nodes = ctx.max_nodes,
        .deadline = ctx.deadline,
        .absolute_deadline = ctx.absolute_deadline,
        .no_time_limit = ctx.no_time_limit,
        .timeout_flag = &ctx.timeout_flag,
    };
}

/// Futility Pruning 用の静的評価。ソート時に同じ盤面・手番・eval_options で計算済みの値
/// （`cached`、未計算なら NO_STATIC_EVAL）があればそれを再利用する。
fn futilityStaticEval(
    cells: []Cell,
    move: Position,
    color: Cell,
    options: *const position_eval.EvalOptions,
    cached: i32,
) i32 {
    if (cached != move_order.NO_STATIC_EVAL) {
        // 再利用値が計算し直した値と一致することを Debug（テスト）で確かめる
        if (std.debug.runtime_safety) {
            std.debug.assert(cached == position_eval.evaluatePositionRef(cells, move.row, move.col, color, options));
        }
        return cached;
    }
    return position_eval.evaluatePositionRef(cells, move.row, move.col, color, options);
}

/// Minimax探索（TT/Move Ordering統合版）
pub fn minimaxWithTT(
    cells: []Cell,
    hash: u64,
    depth: u8,
    is_maximizing: bool,
    perspective: Cell,
    alpha_init: i32,
    beta_init: i32,
    last_move: ?Position,
    ctx: *SearchContext,
    allow_null_move: bool,
    extensions: u8,
) i32 {
    ctx.stats.nodes += 1;

    // ノード数上限チェック
    if (!ctx.node_count_exceeded and ctx.max_nodes > 0 and ctx.stats.nodes >= ctx.max_nodes) {
        ctx.node_count_exceeded = true;
    }

    // 時間制限チェック（一定ノード数ごと）
    if (!ctx.no_time_limit and ctx.stats.nodes % 4 == 0) {
        if (!ctx.timeout_flag and ctx.deadline > 0) {
            const now = getTimestampMs();
            if (now >= ctx.deadline) {
                ctx.timeout_flag = true;
            }
            if (!ctx.absolute_deadline_exceeded and ctx.absolute_deadline > 0 and now >= ctx.absolute_deadline) {
                ctx.absolute_deadline_exceeded = true;
            }
        }
    } else if (ctx.no_time_limit and ctx.absolute_deadline > 0 and ctx.stats.nodes % 4 == 0) {
        // 決定的モードの安全弁（設計メモ bench-fixed-nodes §2.6）: 時間を見ないモードでも
        // `absolute_time_limit > 0` が渡されていれば絶対デッドラインだけは守る。
        // 時間モード / 従来の `no_time_limit`（absolute_deadline = 0）ではこの枝に入らない。
        if (!ctx.absolute_deadline_exceeded and getTimestampMs() >= ctx.absolute_deadline) {
            ctx.absolute_deadline_exceeded = true;
        }
    }

    // タイムアウト/ノード上限時は静的評価を返す（インクリメンタル評価を使用）
    if (ctx.isAborted()) {
        return incremental_eval.getEvaluation(cells, perspective, abortEvalOptions(ctx, is_maximizing));
    }

    // 現在の手番を決定
    const current_color = if (is_maximizing) perspective else perspective.opposite();
    const last_move_color = current_color.opposite();

    var alpha = alpha_init;
    var beta = beta_init;

    // 終端条件チェック（最後の手で五連完成）
    if (last_move) |lm| {
        if (forbidden.checkFive(cells, lm.row, lm.col, last_move_color)) {
            if (last_move_color == perspective) {
                return scores.FIVE;
            }
            return -scores.FIVE;
        }
    }

    // TTプローブ
    const tt_entry = ctx.tt.probe(hash);
    var tt_move: ?Position = null;

    if (tt_entry) |entry| {
        if (entry.depth >= @as(i8, @intCast(depth))) {
            ctx.stats.tt_hits += 1;

            switch (entry.score_type) {
                .exact => {
                    ctx.stats.tt_cutoffs += 1;
                    return entry.score;
                },
                .lower_bound => {
                    alpha = @max(alpha, entry.score);
                },
                .upper_bound => {
                    beta = @min(beta, entry.score);
                },
            }

            if (alpha >= beta) {
                ctx.stats.tt_cutoffs += 1;
                return entry.score;
            }

            tt_move = entry.getBestMove();
        } else {
            tt_move = entry.getBestMove();
        }
    }
    // EXACT の判定は、TT の bound で狭めた後の窓で行う。狭めた窓で全子が fail-low
    // （fail-high）した値は上限（下限）にすぎず、元の窓と比べると真値として保存してしまう。
    const alpha_window = alpha;
    const beta_window = beta;

    // =========================================================================
    // Threat Probe: 手番側のVCFをチェック
    // VCFがあれば勝ちスコア(FIVE-1)でカットオフ
    // =========================================================================
    if (threat_probe_enabled and depth >= 3) {
        // !is_maximizing = 相手手番ノード = 自分の被詰み判定 → strict で幻を棄却。
        const probe = cachedThreatProbe(
            cells,
            hash,
            is_maximizing,
            current_color,
            depth,
            ctx.no_time_limit,
            ctx.deadline,
            ctx.budget,
            ctx.strict_probe_hash != 0 and hash == ctx.strict_probe_hash,
        );
        // プローブの消費ノードを計上（設計メモ bench-fixed-nodes §2.3/§2.4）。
        // `nodes` への加算は決定的モードのみ（時間モードでは max_nodes 到達が早まり製品挙動が変わる）。
        ctx.stats.probe_nodes +|= probe.nodes;
        ctx.stats.probe_calls +|= 1;
        if (probe.vct_cap_hit) ctx.stats.probe_cap_hits +|= 1;
        if (ctx.budget.deterministic) {
            ctx.stats.nodes +|= probe.nodes;
            if (!ctx.node_count_exceeded and ctx.max_nodes > 0 and ctx.stats.nodes >= ctx.max_nodes) {
                ctx.node_count_exceeded = true;
            }
        }
        if (probe.move) |threat_move| {
            ctx.stats.threat_probe_cutoffs += 1;
            // FIVE - 1: threatProbe による追詰検出マーカー
            const threat_score = scores.FIVE - 1;
            const score = if (is_maximizing) threat_score else -threat_score;
            ctx.tt.store(hash, score, @intCast(depth), .exact, threat_move);
            return score;
        }
    }

    // 探索深度が0になった場合はQuiescence Search
    if (depth == 0) {
        var q_stats = quiescence.QSearchStats{};
        const score = quiescence.quiescenceSearch(
            cells,
            hash,
            is_maximizing,
            perspective,
            alpha,
            beta,
            last_move,
            ctx.board_eval_options,
            quiescence.MAX_QUIESCENCE_DEPTH,
            0,
            &q_stats,
            qLimitsFrom(ctx),
            ctx.tt,
        );
        ctx.stats.q_search_nodes += q_stats.q_search_nodes;
        return score;
    }

    // Null Move Pruning (NMP)
    if (ctx.eval_options.enable_counter_four and // NMP有効化フラグとして再利用
        allow_null_move and
        depth >= NMP_MIN_DEPTH and
        !quiescence.hasFivePoint(cells, current_color.opposite()))
    {
        ctx.stats.null_move_trials += 1;
        const nmp_r = calcNmpReduction(depth);
        const nmp_depth = if (depth > 1 + nmp_r) depth - 1 - nmp_r else 0;
        const nmp_score = minimaxWithTT(
            cells,
            hash,
            nmp_depth,
            !is_maximizing,
            perspective,
            alpha,
            beta,
            null, // NMPでは手を打たない
            ctx,
            false, // 連続NMP防止
            extensions,
        );
        // NMP子探索中の打ち切り検出: nmp_score には static eval が混入している可能性があり、
        // 偽の beta-cutoff で汚染値を返さないよう、冒頭の早期 latch と同じ形で静的評価に落とす。
        if (ctx.isAborted()) {
            return incremental_eval.getEvaluation(cells, perspective, abortEvalOptions(ctx, is_maximizing));
        }
        if (if (is_maximizing) nmp_score >= beta else nmp_score <= alpha) {
            ctx.stats.null_move_cutoffs += 1;
            return nmp_score;
        }
    }

    // ソート済み候補手生成
    const use_static_eval = depth > 1 or ctx.eval_options.enable_mandatory_defense;
    const max_static_eval_count: ?u16 = if (depth >= 4) 3 else if (depth >= 3) 5 else 8;
    const is_black_turn = current_color == .black;

    // Counter-move取得
    const counter_move = if (last_move) |lm| ctx.counter_moves[lm.row][lm.col] else null;

    const sort_result = move_order.generateSortedMoves(
        cells,
        current_color,
        .{
            .tt_move = tt_move,
            .killers = ctx.killers,
            .depth = depth,
            .history = ctx.history,
            .counter_move = counter_move,
            .use_static_eval = use_static_eval,
            .eval_options = ctx.eval_options,
            .max_static_eval_count = max_static_eval_count,
        },
        is_black_turn, // 黒番は禁手判定を遅延
    );
    const moves = &sort_result.moves;

    if (moves.len == 0) {
        return 0;
    }

    // Futility 用の静的評価オプション。相手の脅威は着手前の盤だけで決まり、ノード内の
    // 全候補で同じ。候補生成で計算済みのものを渡す（渡さないと候補ごとに盤全体を走査し直す）。
    var futility_eval_options = ctx.eval_options;
    if (sort_result.precomputed_threats) |t| {
        futility_eval_options.has_precomputed_threats = true;
        futility_eval_options.precomputed_threats = t;
    }

    var best_move: ?Position = null;
    var best_score: i32 = if (is_maximizing) -scores.INFINITY else scores.INFINITY;
    var score_type: tt_mod.ScoreType = if (is_maximizing) .upper_bound else .lower_bound;
    // 打ち切りフラグ: abort 後に不完全スコアを TT に書かないために使う
    var aborted = false;

    var move_index: u16 = 0;
    while (move_index < moves.len) : (move_index += 1) {
        const move = moves.items[move_index];

        // 遅延禁手判定（黒番の場合）
        if (is_black_turn) {
            if (!forbidden.checkFive(cells, move.row, move.col, .black)) {
                const forbidden_result = forbidden.checkForbiddenMove(cells, move.row, move.col);
                if (forbidden_result != .none) {
                    continue;
                }
            }
        }

        // Futility Pruning（depth 1-3 の非戦術手をスキップ）
        if (ctx.eval_options.enable_single_four_penalty and // Futility有効化フラグとして再利用
            depth >= 1 and depth <= 3 and
            move_index > 0 and
            best_score > -scores.FIVE + 5000 and
            best_score < scores.FIVE - 5000)
        {
            const futility_margins = if (is_maximizing) FUTILITY_MARGINS_SELF else FUTILITY_MARGINS_OPPONENT;
            const futility_margin = futility_margins[depth];
            const static_eval = futilityStaticEval(cells, move, current_color, &futility_eval_options, sort_result.static_evals[move_index]);
            // static_eval は手番側（current_color）から見た手の価値。相手番（最小化）では
            // 相手にとって弱い手（-static_eval が大きい＝自分に有利なまま）を刈る。
            // 以前は static_eval - margin >= beta で、相手に強い手（五連まで）を刈っていた。
            if (if (is_maximizing) static_eval + futility_margin <= alpha else -static_eval - futility_margin >= beta) {
                ctx.stats.futility_prunes += 1;
                continue;
            }
        }

        const can_apply_lmr = move_index >= LMR_MOVE_THRESHOLD and
            depth >= LMR_MIN_DEPTH and
            best_score > -scores.FIVE + 1000;

        // 石を配置（cells, bitboard, incremental eval_state を同期更新）
        incremental_eval.placeStone(cells, move.row, move.col, current_color);
        const new_hash = zobrist.updateHash(hash, move.row, move.col, current_color);

        // Threat Extension: 四三成立時に探索を1手延長
        var extension: u8 = 0;
        if (extensions < MAX_EXTENSIONS and isThreatExtensionCandidate(cells, move.row, move.col, current_color)) {
            extension = 1;
            ctx.stats.threat_extensions += 1;
        }

        const new_extensions = extensions + extension;
        const effective_depth = depth - 1 + extension;

        // 戦術パターン判定（LMR調整用）
        var is_plain_four = false;
        var is_open_three_move = false;
        if (move_index >= 1 and depth >= LMR_MIN_DEPTH) {
            const ft = analyzeFourAndThree(cells, move.row, move.col, current_color);
            is_plain_four = !ft.has_five and ft.has_four and !ft.has_open_three;
            is_open_three_move = !ft.has_five and ft.has_open_three;
        }

        var score: i32 = 0;

        // PVS + LMR
        if (move_index == 0) {
            // PV手: フルウィンドウ
            score = minimaxWithTT(
                cells,
                new_hash,
                effective_depth,
                !is_maximizing,
                perspective,
                alpha,
                beta,
                move,
                ctx,
                true,
                new_extensions,
            );
        } else if ((can_apply_lmr and !is_open_three_move) or is_plain_four) {
            // LMR + PVS
            const base_reduction = getLMRReduction(effective_depth, move_index);
            const reduction = if (is_plain_four) base_reduction + LMR_PLAIN_FOUR_EXTRA_REDUCTION else base_reduction;

            ctx.stats.lmr_trials += 1;

            if (is_maximizing) {
                score = lmrPvsMaximizing(cells, new_hash, effective_depth, reduction, perspective, alpha, beta, move, ctx, new_extensions);
            } else {
                score = lmrPvsMinimizing(cells, new_hash, effective_depth, reduction, perspective, alpha, beta, move, ctx, new_extensions);
            }
        } else {
            // 非LMR手: Null Window
            if (is_maximizing) {
                score = minimaxWithTT(cells, new_hash, effective_depth, false, perspective, alpha, alpha + 1, move, ctx, true, new_extensions);
                if (score > alpha and score < beta) {
                    score = minimaxWithTT(cells, new_hash, effective_depth, false, perspective, alpha, beta, move, ctx, true, new_extensions);
                }
            } else {
                score = minimaxWithTT(cells, new_hash, effective_depth, true, perspective, beta - 1, beta, move, ctx, true, new_extensions);
                if (score < beta and score > alpha) {
                    score = minimaxWithTT(cells, new_hash, effective_depth, true, perspective, alpha, beta, move, ctx, true, new_extensions);
                }
            }
        }

        // 石を元に戻す
        incremental_eval.removeStone(cells, move.row, move.col);

        // 打ち切り検出: 子の再帰中に abort が発生した場合、子の子孫が static eval を
        // 返しているため子スコアが汚染されている（間接汚染）。そのスコアを best_score に
        // 取り込む前に脱出し、上位への汚染伝播を防ぐ。
        // quiescence.zig の同等箇所（"打ち切り（ノード予算/時間切れ）が起きたら…"）と同じ意味論。
        if (ctx.isAborted()) {
            aborted = true;
            break;
        }

        // スコア更新
        if (is_maximizing) {
            if (score > best_score) {
                best_score = score;
                best_move = move;
            }
            alpha = @max(alpha, score);
        } else {
            if (score < best_score) {
                best_score = score;
                best_move = move;
            }
            beta = @min(beta, score);
        }

        // 剪定チェック
        if (beta <= alpha) {
            ctx.stats.beta_cutoffs += 1;
            ctx.killers.record(depth, move);
            ctx.history.update(move, depth);
            // Counter-move記録
            if (last_move) |lm| {
                ctx.counter_moves[lm.row][lm.col] = move;
            }
            score_type = if (is_maximizing) .lower_bound else .upper_bound;
            break;
        }
    }

    // 打ち切り時は不完全な best_score を TT に書かない（TT汚染防止）。
    // static eval が混入したスコアをフル depth クレジット付きで保存すると、
    // 後続探索で exact cutoff として誤用される。quiescence.zig の同等処理と揃える。
    if (aborted) {
        // 1手も完了せず best_score が初期値のままなら static eval にフォールバック
        if (best_score == scores.INFINITY or best_score == -scores.INFINITY) {
            return incremental_eval.getEvaluation(cells, perspective, abortEvalOptions(ctx, is_maximizing));
        }
        return best_score;
    }

    // 1 手も探索できなかった（候補がすべて黒の禁手: 必須防御で受け点 1 つに絞られ、
    // その点が禁手など）＝手番側の負け。±INFINITY を返すと、親で打ち切り時の
    // 「1 手も完了していない」判定に誤って当たり、TT にも残る。
    if (best_move == null and (best_score == scores.INFINITY or best_score == -scores.INFINITY)) {
        const lost: i32 = if (is_maximizing) -scores.FIVE else scores.FIVE;
        ctx.tt.store(hash, lost, @intCast(depth), .exact, null);
        return lost;
    }

    // スコアタイプを決定
    if (beta > alpha) {
        if (is_maximizing and best_score > alpha_window) {
            score_type = .exact;
        } else if (!is_maximizing and best_score < beta_window) {
            score_type = .exact;
        }
    }

    // TTに保存
    ctx.tt.store(hash, best_score, @intCast(depth), score_type, best_move);

    return best_score;
}

// =============================================================================
// LMR + PVS ヘルパー
// =============================================================================

fn lmrPvsMaximizing(
    cells: []Cell,
    new_hash: u64,
    effective_depth: u8,
    reduction: u8,
    perspective: Cell,
    alpha: i32,
    beta: i32,
    move: Position,
    ctx: *SearchContext,
    new_extensions: u8,
) i32 {
    const reduced_depth = if (effective_depth > reduction) effective_depth - reduction else 0;
    // LMR + Null Window
    var score = minimaxWithTT(cells, new_hash, reduced_depth, false, perspective, alpha, alpha + 1, move, ctx, true, new_extensions);
    if (score > alpha) {
        ctx.stats.lmr_researches += 1;
        // Null Window 再探索（フル深度）
        score = minimaxWithTT(cells, new_hash, effective_depth, false, perspective, alpha, alpha + 1, move, ctx, true, new_extensions);
        if (score > alpha and score < beta) {
            // フル再探索（PVノード）
            score = minimaxWithTT(cells, new_hash, effective_depth, false, perspective, alpha, beta, move, ctx, true, new_extensions);
        }
    }
    return score;
}

fn lmrPvsMinimizing(
    cells: []Cell,
    new_hash: u64,
    effective_depth: u8,
    reduction: u8,
    perspective: Cell,
    alpha: i32,
    beta: i32,
    move: Position,
    ctx: *SearchContext,
    new_extensions: u8,
) i32 {
    const reduced_depth = if (effective_depth > reduction) effective_depth - reduction else 0;
    // LMR + Null Window
    var score = minimaxWithTT(cells, new_hash, reduced_depth, true, perspective, beta - 1, beta, move, ctx, true, new_extensions);
    if (score < beta) {
        ctx.stats.lmr_researches += 1;
        // Null Window 再探索（フル深度）
        score = minimaxWithTT(cells, new_hash, effective_depth, true, perspective, beta - 1, beta, move, ctx, true, new_extensions);
        if (score < beta and score > alpha) {
            // フル再探索（PVノード）
            score = minimaxWithTT(cells, new_hash, effective_depth, true, perspective, alpha, beta, move, ctx, true, new_extensions);
        }
    }
    return score;
}

// =============================================================================
// findBestMoveWithTT（ルート探索）
// =============================================================================

/// 候補手のスコア情報
pub const MoveScoreEntry = struct {
    move: Position,
    score: i32,
    /// root の窓 (alpha, beta) の内側に収まった真値か。false は fail-low/high の境界値
    /// （設計メモ review-multipv-2026-09-06 §2.1）。
    exact: bool = false,
};

/// ルート探索結果
pub const MinimaxResult = struct {
    position: Position,
    score: i32,
    candidates: [move_gen.MAX_MOVES]MoveScoreEntry = undefined,
    candidate_count: u16 = 0,
    /// 打ち切られた深さで、読み終えた手の中に初手（前の深さの最善）を上回る手があった。
    /// `position` / `score` はその手（`partialBestIndex`）。打ち切られていなければ false
    partial_better: bool = false,
};

/// 打ち切られた深さの根の結果から、採ってよい手の添字を返す。
/// `entries[0..clean_count]` は打ち切り前に読み終えた手（探索順。`entries[0]` は前の深さの最善）。
/// 初手を読み終え、後の手が初手と窓の下限 `alpha_init` の両方を上回るとき、その中で最大の手を返す
/// （その値は下界なので、この深さでは初手より良いと言える）。
fn partialBestIndex(entries: []const MoveScoreEntry, clean_count: usize, alpha_init: i32) ?usize {
    if (clean_count < 2) return null;
    var best: usize = 0;
    for (1..clean_count) |i| {
        if (entries[i].score > entries[best].score) best = i;
    }
    if (best == 0 or entries[best].score <= alpha_init) return null;
    return best;
}

/// Aspiration Windowsの段階的拡大幅
pub const ASPIRATION_WIDTHS = [3]i32{ 75, 200, 500 };

/// 最善手を探索（TT統合版）
pub fn findBestMoveWithTT(
    cells: []Cell,
    color: Cell,
    depth: u8,
    ctx: *SearchContext,
    aspiration_prev_score: ?i32,
    aspiration_window_size: i32,
    restricted_moves: ?*const move_gen.MoveList,
) MinimaxResult {
    const hash = zobrist.computeBoardHash(cells);

    // TTからの前回の最善手を取得
    const tt_entry = ctx.tt.probe(hash);
    const tt_move = if (tt_entry) |e| e.getBestMove() else null;

    // 候補手生成
    var moves: move_gen.MoveList = undefined;
    if (restricted_moves) |rm| {
        moves = rm.*;
    } else {
        const sort_result = move_order.generateSortedMoves(
            cells,
            color,
            .{
                .tt_move = tt_move,
                .killers = ctx.killers,
                .depth = depth,
                .history = ctx.history,
                .use_static_eval = true,
                .eval_options = ctx.eval_options,
            },
            false,
        );
        moves = sort_result.moves;
    }

    if (moves.len == 0) {
        return .{
            .position = .{ .row = 7, .col = 7 },
            .score = 0,
        };
    }

    if (moves.len == 1) {
        const m = moves.items[0];
        const score = position_eval.evaluatePosition(cells, m.row, m.col, color, ctx.eval_options);
        var result = MinimaxResult{
            .position = m,
            .score = score,
        };
        result.candidates[0] = .{ .move = m, .score = score };
        result.candidate_count = 1;
        return result;
    }

    var move_scores: [move_gen.MAX_MOVES]MoveScoreEntry = undefined;
    var move_score_count: u16 = 0;
    // 打ち切り前に読み終えた手の数（`move_scores` の先頭から）
    var clean_count: u16 = 0;

    // Aspiration Windows
    const window_size = aspiration_window_size;
    var alpha: i32 = if (aspiration_prev_score) |prev| prev - window_size else -scores.INFINITY;
    const beta: i32 = if (aspiration_prev_score) |prev| prev + window_size else scores.INFINITY;

    for (0..moves.len) |mi| {
        const move = moves.items[mi];
        // 根の除外集合（`avoidWalkInIfNeeded` の除外再探索）
        if (ctx.root_excluded.isSet(@as(u16, move.row) * BOARD_SIZE + move.col)) continue;

        // タイムアウトチェック
        if (ctx.isAborted()) {
            break;
        }

        const alpha_before = alpha;
        const score = searchRootMove(cells, hash, move, color, depth, alpha, beta, ctx);

        // 窓の内側に収まった値だけが真値（打ち切り時は静的評価が混ざるので立てない）
        const exact = !ctx.isAborted() and alpha_before < score and score < beta;
        move_scores[move_score_count] = .{ .move = move, .score = score, .exact = exact };
        move_score_count += 1;
        if (!ctx.isAborted()) clean_count = move_score_count;
        alpha = @max(alpha, score);
    }

    const alpha_init: i32 = if (aspiration_prev_score) |prev| prev - window_size else -scores.INFINITY;
    const partial: ?MoveScoreEntry = if (ctx.isAborted())
        (if (partialBestIndex(move_scores[0..move_score_count], clean_count, alpha_init)) |i| move_scores[i] else null)
    else
        null;

    // スコア降順ソート
    sortMoveScores(move_scores[0..move_score_count]);

    if (move_score_count == 0) {
        return .{
            .position = .{ .row = 7, .col = 7 },
            .score = 0,
        };
    }

    var result = MinimaxResult{
        .position = move_scores[0].move,
        .score = move_scores[0].score,
        .candidate_count = move_score_count,
    };
    @memcpy(result.candidates[0..move_score_count], move_scores[0..move_score_count]);
    if (partial) |pe| {
        result.position = pe.move;
        result.score = pe.score;
        result.partial_better = true;
    }
    return result;
}

/// root の 1 手を探索する（配置 → `minimaxWithTT(depth − 1)` → 除去）
///
/// `findBestMoveWithTT` の root ループと `search.refineTopCandidates` の再探索が共用する
/// （設計メモ review-multipv-2026-09-06 §2.3）。副作用は `ctx`（stats / TT / 打ち切りフラグ）
/// 経由のみ。`ctx.isAborted()` の前置チェックは呼び出し側の責務。
pub fn searchRootMove(
    cells: []Cell,
    hash: u64,
    move: Position,
    color: Cell,
    depth: u8,
    alpha: i32,
    beta: i32,
    ctx: *SearchContext,
) i32 {
    // 石を配置（cells, bitboard, incremental eval_state を同期更新）
    incremental_eval.placeStone(cells, move.row, move.col, color);
    const new_hash = zobrist.updateHash(hash, move.row, move.col, color);

    // 反撃の四: 直後のプローブを厳密にする（`root_counter_fours` の説明）
    const prev_strict = ctx.strict_probe_hash;
    if (ctx.root_counter_fours.isSet(@as(u16, move.row) * BOARD_SIZE + move.col)) ctx.strict_probe_hash = new_hash;
    defer ctx.strict_probe_hash = prev_strict;

    const score = minimaxWithTT(
        cells,
        new_hash,
        depth - 1,
        false,
        color,
        alpha,
        beta,
        move,
        ctx,
        true,
        0,
    );

    // 石を除去
    incremental_eval.removeStone(cells, move.row, move.col);
    return score;
}

/// MoveScoreEntryをスコア降順でソート
fn sortMoveScores(entries: []MoveScoreEntry) void {
    if (entries.len <= 1) return;

    // Insertion sort
    var i: usize = 1;
    while (i < entries.len) : (i += 1) {
        const key = entries[i];
        var j: usize = i;
        while (j > 0 and entries[j - 1].score < key.score) : (j -= 1) {
            entries[j] = entries[j - 1];
        }
        entries[j] = key;
    }
}

// =============================================================================
// タイムスタンプ取得（WASM用）
// =============================================================================

/// 壁時計（ms）。時計の SSoT は `deadline.nowMs`（ネイティブテストでは擬似時計）。
fn getTimestampMs() u32 {
    return deadline.nowMs();
}

// === Tests ===

const testing = std.testing;

test "threatProbe: メイン探索の残り時間を超えない（issue #147 B）" {
    // 黒の四連（VCF 即検出）。プローブ独自の 20ms 予算があっても、
    // 親（メイン探索）の締切を過ぎていれば探索せず null を返す。
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    deadline.clear();
    deadline.test_now_ms = 1000;
    defer deadline.test_now_ms = 0;

    // 親に余裕がある（締切 1200ms、現在 1000ms）→ 従来どおり検出する
    try testing.expect(threatProbe(&cells, .black, 4, false, false, 1200, budget_mod.BudgetPolicy.TIME_MODE, false).move != null);

    // 親の締切を過ぎている（締切 900ms、現在 1000ms）→ プローブは走らない
    try testing.expect(threatProbe(&cells, .black, 4, false, false, 900, budget_mod.BudgetPolicy.TIME_MODE, false).move == null);

    // 締切 0（無制限）は従来どおり
    try testing.expect(threatProbe(&cells, .black, 4, false, false, 0, budget_mod.BudgetPolicy.TIME_MODE, false).move != null);
}

test "threatProbe: 消費ノードを返す（bench-fixed-nodes §2.3）" {
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    deadline.clear();
    // 時間モード（解析 = no_time_limit）でも決定的モードでも、VCF 即検出は 1 ノード以上消費する
    const timed = threatProbe(&cells, .black, 4, true, false, 0, budget_mod.BudgetPolicy.TIME_MODE, false);
    try testing.expect(timed.move != null);
    try testing.expect(timed.nodes > 0);
    const det = threatProbe(&cells, .black, 4, true, false, 0, budget_mod.BudgetPolicy.DETERMINISTIC, false);
    try testing.expect(det.move != null);
    try testing.expectEqual(timed.nodes, det.nodes);
}

test "probe_calls: プローブが走る局面で threatProbe の呼び出し回数が記録される" {
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 黒の活四: threatProbe（depth>=3）が VCF を即検出する局面
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };
    tt.clear();
    const board_eval_options = evaluate.EvalOptions{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    };
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = SearchContext.init(&tt, &history, &killers, &counter_moves, position_eval.DEFAULT_EVAL_OPTIONS, board_eval_options);
    ctx.no_time_limit = true;
    _ = minimaxWithTT(&cells, 0, 3, true, .black, -scores.INFINITY, scores.INFINITY, null, &ctx, true, 0);
    try testing.expect(ctx.stats.probe_calls > 0);
    try testing.expect(ctx.stats.threat_probe_cutoffs > 0);
    // VCF 即検出なので VCT は走らず、上限到達は 0
    try testing.expectEqual(@as(u32, 0), ctx.stats.probe_cap_hits);
}

test "probe_cap_hits: 決定的モードで probe_vct_nodes を極小にすると VCT の上限到達が数えられる" {
    // vct.zig「四で相手の活三を潰してから三で追う手順は成立する」の局面:
    // 白に VCF はなく VCT がある → プローブは VCT 探索まで進む。
    // 置換表を使うとこの局面の VCT 段は数ノードで終わるので、上限で打ち切る仕組みの
    // 検査には置換表なしの消費量を使う。
    vcf_mod.tt_enabled = false;
    defer vcf_mod.tt_enabled = true;
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[7 * BOARD_SIZE + 6] = .white;
    cells[10 * BOARD_SIZE + 5] = .white;
    cells[10 * BOARD_SIZE + 6] = .white;
    cells[11 * BOARD_SIZE + 7] = .white;
    cells[12 * BOARD_SIZE + 7] = .white;
    cells[7 * BOARD_SIZE + 3] = .black;
    cells[4 * BOARD_SIZE + 4] = .black;
    cells[5 * BOARD_SIZE + 5] = .black;
    cells[6 * BOARD_SIZE + 6] = .black;

    deadline.clear();

    // 無制限（probe_vct_nodes = 0、時間 0）: 上限には当たらない
    var unlimited = budget_mod.BudgetPolicy.DETERMINISTIC;
    unlimited.probe_vct_nodes = 0;
    const full = threatProbe(&cells, .white, 4, true, false, 0, unlimited, false);
    try testing.expect(!full.vct_cap_hit);
    try testing.expect(full.nodes > 5);

    // 極小予算（5 ノード）: VCT 探索が上限で打ち切られる
    var tiny = budget_mod.BudgetPolicy.DETERMINISTIC;
    tiny.probe_vct_nodes = 5;
    const capped = threatProbe(&cells, .white, 4, true, false, 0, tiny, false);
    try testing.expect(capped.move == null);
    try testing.expect(capped.vct_cap_hit);

    // minimax 経由でも stats に乗る
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });
    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };
    tt.clear();
    const board_eval_options = evaluate.EvalOptions{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    };
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = SearchContext.init(&tt, &history, &killers, &counter_moves, position_eval.DEFAULT_EVAL_OPTIONS, board_eval_options);
    ctx.no_time_limit = true;
    ctx.budget = tiny;
    _ = minimaxWithTT(&cells, 0, 4, true, .white, -scores.INFINITY, scores.INFINITY, null, &ctx, true, 0);
    try testing.expect(ctx.stats.probe_calls > 0);
    try testing.expect(ctx.stats.probe_cap_hits > 0);
    try testing.expect(ctx.stats.probe_cap_hits <= ctx.stats.probe_calls);
}

test "getThreatBudget: 決定的モードは時間 0・VCT ノード予算あり、時間モードは時間上限＋同じ VCT ノード予算、解析は無制限" {
    const t = getThreatBudget(4, false, budget_mod.BudgetPolicy.TIME_MODE);
    try testing.expectEqual(PROBE_VCF_TIME_LIMIT, t.vcf_time);
    try testing.expectEqual(PROBE_VCT_TIME_LIMIT, t.vct_time);
    try testing.expectEqual(PROBE_VCT_NODES, t.vct_nodes);
    try testing.expectEqual(@as(u32, 200), t.vcf_nodes);

    const a = getThreatBudget(4, true, budget_mod.BudgetPolicy.TIME_MODE);
    try testing.expectEqual(@as(u32, 0), a.vcf_time);
    try testing.expectEqual(@as(u32, 0), a.vct_time);
    try testing.expectEqual(@as(u32, 0), a.vct_nodes);

    const d = getThreatBudget(4, true, budget_mod.BudgetPolicy.DETERMINISTIC);
    try testing.expectEqual(@as(u32, 0), d.vcf_time);
    try testing.expectEqual(@as(u32, 0), d.vct_time);
    try testing.expectEqual(PROBE_VCT_NODES, d.vct_nodes);
    try testing.expectEqual(@as(u32, 200), d.vcf_nodes);
    // depth 3 は VCT なし
    try testing.expectEqual(@as(u8, 0), getThreatBudget(3, true, budget_mod.BudgetPolicy.DETERMINISTIC).vct_depth);
}

test "threat_probe_enabled=false: threatProbeによるcutoffが発生しない（深さ3以上、VCFがある局面）" {
    defer threat_probe_enabled = true;

    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 黒の活四: (7,4)(7,5)(7,6)(7,7)。threatProbeのVCF検出が確実に発火する局面
    // （findVCFMove: immediate five と同一フィクスチャ）。
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };

    const board_eval_options = evaluate.EvalOptions{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    };

    threat_probe_enabled = true;
    {
        tt.clear();
        var history = move_order.HistoryTable.init();
        var killers = move_order.KillerMoves.init();
        var counter_moves = initCounterMoveTable();
        var ctx = SearchContext.init(&tt, &history, &killers, &counter_moves, position_eval.DEFAULT_EVAL_OPTIONS, board_eval_options);
        ctx.no_time_limit = true;
        _ = minimaxWithTT(&cells, 0, 3, true, .black, -scores.INFINITY, scores.INFINITY, null, &ctx, true, 0);
        try testing.expect(ctx.stats.threat_probe_cutoffs > 0);
    }

    threat_probe_enabled = false;
    {
        tt.clear();
        var history = move_order.HistoryTable.init();
        var killers = move_order.KillerMoves.init();
        var counter_moves = initCounterMoveTable();
        var ctx = SearchContext.init(&tt, &history, &killers, &counter_moves, position_eval.DEFAULT_EVAL_OPTIONS, board_eval_options);
        ctx.no_time_limit = true;
        _ = minimaxWithTT(&cells, 0, 3, true, .black, -scores.INFINITY, scores.INFINITY, null, &ctx, true, 0);
        try testing.expectEqual(@as(u32, 0), ctx.stats.threat_probe_cutoffs);
    }
}

test "minimaxWithTT basic: empty board" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 天元に黒石
    cells[7 * BOARD_SIZE + 7] = .black;

    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };
    tt.clear();

    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();

    var ctx = SearchContext.init(
        &tt,
        &history,
        &killers,
        &counter_moves,
        position_eval.DEFAULT_EVAL_OPTIONS,
        .{
            .enable_leaf_mise = false,
            .last_mover_is_perspective = .unset,
            .single_four_penalty_multiplier = 100,
            .connectivity_bonus = scores.CONNECTIVITY_BONUS,
        },
    );
    ctx.no_time_limit = true;

    const score = minimaxWithTT(
        &cells,
        0,
        1,
        true,
        .black,
        -scores.INFINITY,
        scores.INFINITY,
        Position{ .row = 7, .col = 7 },
        &ctx,
        true,
        0,
    );
    // 深さ1の探索は何らかのスコアを返す
    _ = score;
    try testing.expect(ctx.stats.nodes > 0);
}

test "findBestMoveWithTT basic" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .white;

    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };
    tt.clear();

    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();

    var ctx = SearchContext.init(
        &tt,
        &history,
        &killers,
        &counter_moves,
        position_eval.DEFAULT_EVAL_OPTIONS,
        .{
            .enable_leaf_mise = false,
            .last_mover_is_perspective = .unset,
            .single_four_penalty_multiplier = 100,
            .connectivity_bonus = scores.CONNECTIVITY_BONUS,
        },
    );
    ctx.no_time_limit = true;

    const result = findBestMoveWithTT(&cells, .black, 2, &ctx, null, ASPIRATION_WIDTHS[0], null);
    // 何らかの有効な位置を返すこと
    try testing.expect(result.position.row < BOARD_SIZE);
    try testing.expect(result.position.col < BOARD_SIZE);
    try testing.expect(result.candidate_count > 0);
}

test "LMR table values" {
    // depth=3, moveIndex=3 → 最低1
    try testing.expect(getLMRReduction(3, 3) >= 1);
    // depth=0 → 0
    try testing.expectEqual(getLMRReduction(0, 5), 0);
    // moveIndex=0 → 0
    try testing.expectEqual(getLMRReduction(5, 0), 0);
}

// #132: analyzeFourAndThree の五判定を forbidden.isFiveLength に揃えた回帰テスト
test "analyzeFourAndThree: 黒の長連は五でも四でもない" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells: [CELL_COUNT]Cell = [_]Cell{.empty} ** CELL_COUNT;

    // 横に黒 6 連（col 3..8、着手点は col 7）＝長連
    for (3..9) |c| cells[7 * BOARD_SIZE + c] = .black;
    // 同じ着手点に縦の活三（row 6,7,8 で両端空き）も作っておく
    cells[6 * BOARD_SIZE + 7] = .black;
    cells[8 * BOARD_SIZE + 7] = .black;

    const r = analyzeFourAndThree(&cells, 7, 7, .black);
    try testing.expect(!r.has_five);
    try testing.expect(!r.has_four);
    try testing.expect(!r.has_open_three);
}

// #132 レビュー指摘: 五と長連が同居する黒の着手は、方向順に関係なく五が優先される
// （主探索の遅延禁手判定 checkFive → checkForbiddenMove と同じ順位）。
test "analyzeFourAndThree: 五と長連が同居する黒は方向順に関係なく五" {
    const CELL_COUNT = board_mod.CELL_COUNT;

    // (a) 横（先に走査される方向）に長連・縦に五
    {
        var cells: [CELL_COUNT]Cell = [_]Cell{.empty} ** CELL_COUNT;
        for (3..9) |c| cells[7 * BOARD_SIZE + c] = .black; // 横 6 連
        for (3..7) |r| cells[r * BOARD_SIZE + 7] = .black; // 縦: row 3..6 + 着手点 7 = 5 連
        const r = analyzeFourAndThree(&cells, 7, 7, .black);
        try testing.expect(r.has_five);
    }

    // (b) 縦に長連・横に五（(a) と方向を入れ替えても同じ結論）
    {
        var cells: [CELL_COUNT]Cell = [_]Cell{.empty} ** CELL_COUNT;
        for (3..9) |r| cells[r * BOARD_SIZE + 7] = .black; // 縦 6 連
        for (3..7) |c| cells[7 * BOARD_SIZE + c] = .black; // 横: col 3..6 + 着手点 7 = 5 連
        const r = analyzeFourAndThree(&cells, 7, 7, .black);
        try testing.expect(r.has_five);
    }
}

test "analyzeFourAndThree: 白の長連は五・黒のちょうど五は五" {
    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells: [CELL_COUNT]Cell = [_]Cell{.empty} ** CELL_COUNT;

    // 白 6 連
    for (3..9) |c| cells[7 * BOARD_SIZE + c] = .white;
    const w = analyzeFourAndThree(&cells, 7, 7, .white);
    try testing.expect(w.has_five);

    // 黒ちょうど 5 連
    @memset(&cells, .empty);
    for (3..8) |c| cells[7 * BOARD_SIZE + c] = .black;
    const b = analyzeFourAndThree(&cells, 7, 7, .black);
    try testing.expect(b.has_five);
}

/// 序盤の均衡局面（minimax テスト用）。
/// 黒白が互い違いに散在し VCF/VCT がすぐには成立しない構造にする。
/// threat probe が早期に切らないため depth 3 探索で多数のノードが展開される。
fn setupMinimaxTacticalPosition(cells: *[board_mod.CELL_COUNT]Cell) void {
    @memset(cells, .empty);
    // 黒白が交互に配置された序盤局面 (天元周辺)。
    // initFromBoard 呼び出し元が bitboard/ll の初期化も行うため、ここでは cells の値設定のみ。
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .white;
    cells[8 * BOARD_SIZE + 7] = .white;
    cells[8 * BOARD_SIZE + 8] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 6] = .white;
}

test "minimaxWithTT: ノード上限到達後は不完全スコアをTTに保存しない" {
    const ll = @import("line_lookup.zig");
    ll.init();

    const CELL_COUNT = board_mod.CELL_COUNT;
    var cells: [CELL_COUNT]Cell = undefined;
    setupMinimaxTacticalPosition(&cells);
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{
        .entries = &tt_mod.global_tt_storage,
        .current_generation = 0,
    };

    // 共通のコンテキスト設定
    const eval_opts = position_eval.DEFAULT_EVAL_OPTIONS;
    const board_eval_opts = evaluate.EvalOptions{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    };

    // --- (a) 無制限で depth 3 探索: 総ノード数を測定 ---
    tt.clear();
    var history_full = move_order.HistoryTable.init();
    var killers_full = move_order.KillerMoves.init();
    var counter_moves_full = initCounterMoveTable();
    var ctx_full = SearchContext.init(&tt, &history_full, &killers_full, &counter_moves_full, eval_opts, board_eval_opts);
    ctx_full.no_time_limit = true;

    const root_hash = zobrist.computeBoardHash(&cells);
    _ = minimaxWithTT(
        &cells,
        root_hash,
        3,
        true,
        .black,
        -scores.INFINITY,
        scores.INFINITY,
        null,
        &ctx_full,
        true,
        0,
    );
    const full_nodes = ctx_full.stats.nodes;
    // 前提: 戦術局面で十分なノードを展開している（少なすぎると打ち切り経路を踏まない）
    try testing.expect(full_nodes > 50);

    // --- (b) ノード上限 = 全体の 1/4 で再探索: abort が確実に起きる ---
    tt.clear();
    var history_cap = move_order.HistoryTable.init();
    var killers_cap = move_order.KillerMoves.init();
    var counter_moves_cap = initCounterMoveTable();
    var ctx_cap = SearchContext.init(&tt, &history_cap, &killers_cap, &counter_moves_cap, eval_opts, board_eval_opts);
    ctx_cap.no_time_limit = true;
    ctx_cap.max_nodes = full_nodes / 4;

    _ = minimaxWithTT(
        &cells,
        root_hash,
        3,
        true,
        .black,
        -scores.INFINITY,
        scores.INFINITY,
        null,
        &ctx_cap,
        true,
        0,
    );

    // ノード上限に達したことを確認
    try testing.expect(ctx_cap.node_count_exceeded);

    // ルート局面の TT エントリが存在しないこと（不完全スコアが保存されていない）。
    // abort 後は store をスキップするため、クリア後のエントリは null のまま。
    const entry = tt.probe(root_hash);
    try testing.expect(entry == null);
}

/// 探索の不具合の回帰テスト用: 既定の設定でコンテキストを作る
fn regressionContext(
    tt: *tt_mod.TranspositionTable,
    history: *move_order.HistoryTable,
    killers: *move_order.KillerMoves,
    counter_moves: *CounterMoveTable,
) SearchContext {
    var ctx = SearchContext.init(tt, history, killers, counter_moves, position_eval.decodeEvalOptions(0x1FF), .{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    });
    ctx.no_time_limit = true;
    return ctx;
}

/// 白の跳び四（E5 F5 _ H5 I5。G5 は黒の三三＝禁手で受けられない）と黒の石（G6 G7 H6 I7）。
/// 黒番で、黒は受けられずに負け。
fn setupUnblockableSplitFour(cells: []Cell) void {
    const N = BOARD_SIZE;
    @memset(cells, .empty);
    for ([_][2]u8{ .{ 10, 4 }, .{ 10, 5 }, .{ 10, 7 }, .{ 10, 8 }, .{ 3, 3 } }) |p| cells[@as(usize, p[0]) * N + p[1]] = .white;
    for ([_][2]u8{ .{ 8, 6 }, .{ 9, 6 }, .{ 9, 7 }, .{ 8, 8 } }) |p| cells[@as(usize, p[0]) * N + p[1]] = .black;
    incremental_eval.initFromBoard(cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });
}

test "minimaxWithTT: 相手番の Futility Pruning で相手の五連の手を刈らない" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    setupUnblockableSplitFour(&cells);
    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 0 };
    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = regressionContext(&tt, &history, &killers, &counter_moves);
    ctx.eval_options.enable_mandatory_defense = false;
    const score = minimaxWithTT(&cells, zobrist.computeBoardHash(&cells), 3, true, .black, -1000, 1000, .{ .row = 10, .col = 8 }, &ctx, true, 0);
    // 黒の負け。以前は白の五連（G5）を刈り、黒の大幅有利（+33893）と評価していた
    try testing.expect(score <= -1000);
}

test "minimaxWithTT: 打てる手が無い（受け点が黒の禁手）ときは ±INFINITY でなく負けを返す" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells: [board_mod.CELL_COUNT]Cell = undefined;
    setupUnblockableSplitFour(&cells);
    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 0 };
    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = regressionContext(&tt, &history, &killers, &counter_moves);
    const score = minimaxWithTT(&cells, zobrist.computeBoardHash(&cells), 3, true, .black, -1000, 1000, .{ .row = 10, .col = 8 }, &ctx, true, 0);
    try testing.expect(score > -scores.INFINITY);
    try testing.expect(score <= -1000);
}

test "minimaxWithTT: TT の下限で窓を狭めて fail-low した値は EXACT として保存しない" {
    const ll = @import("line_lookup.zig");
    ll.init();
    const N = BOARD_SIZE;
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    cells[7 * N + 7] = .black;
    cells[7 * N + 8] = .white;
    cells[8 * N + 8] = .black;
    cells[6 * N + 6] = .white;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });
    const hash = zobrist.computeBoardHash(&cells);
    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 1 };

    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = regressionContext(&tt, &history, &killers, &counter_moves);
    const value = minimaxWithTT(&cells, hash, 2, true, .black, -scores.INFINITY, scores.INFINITY, null, &ctx, false, 0);

    // 真値より高い下限を置く（全子が fail-low する）
    tt.clear();
    history = move_order.HistoryTable.init();
    killers = move_order.KillerMoves.init();
    counter_moves = initCounterMoveTable();
    var ctx2 = regressionContext(&tt, &history, &killers, &counter_moves);
    const bound = value + 300;
    tt.store(hash, bound, 2, .lower_bound, null);
    _ = minimaxWithTT(&cells, hash, 2, true, .black, -scores.INFINITY, scores.INFINITY, null, &ctx2, false, 0);
    const entry = tt.probe(hash).?;
    try testing.expect(entry.score_type != .exact or entry.score >= bound);
}

fn ownFiveTestContext(tt: *tt_mod.TranspositionTable, history: *move_order.HistoryTable, killers: *move_order.KillerMoves, counter_moves: *[BOARD_SIZE][BOARD_SIZE]?Position) SearchContext {
    var ctx = SearchContext.init(tt, history, killers, counter_moves, position_eval.DEFAULT_EVAL_OPTIONS, .{
        .enable_leaf_mise = false,
        .last_mover_is_perspective = .unset,
        .single_four_penalty_multiplier = 100,
        .connectivity_bonus = scores.CONNECTIVITY_BONUS,
    });
    ctx.no_time_limit = true;
    return ctx;
}

test "minimaxWithTT 深さ0: 手番側に止め四があれば五（静止探索は自分の五を指さない）" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 黒 E8 F8 G8 H8（D8 は白で止め四、I8 が空き）、白の直前手は離れた点
    for (4..8) |c| cells[7 * BOARD_SIZE + c] = .black;
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[2 * BOARD_SIZE + 2] = .white;
    cells[12 * BOARD_SIZE + 12] = .white;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 0 };
    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = ownFiveTestContext(&tt, &history, &killers, &counter_moves);

    const hash = zobrist.computeBoardHash(&cells);
    const score = minimaxWithTT(&cells, hash, 0, true, .black, -scores.INFINITY, scores.INFINITY, .{ .row = 12, .col = 12 }, &ctx, true, 0);
    try testing.expectEqual(scores.FIVE, score);
}

test "hasFivePoint: 跳び四・止め四を見つけ、三や黒の長連になる点は五点としない" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 白の跳び四 B?: C5 D5 _ F5 G5
    cells[4 * BOARD_SIZE + 2] = .white;
    cells[4 * BOARD_SIZE + 3] = .white;
    cells[4 * BOARD_SIZE + 5] = .white;
    cells[4 * BOARD_SIZE + 6] = .white;
    // 黒の三（五点なし）
    cells[10 * BOARD_SIZE + 5] = .black;
    cells[10 * BOARD_SIZE + 6] = .black;
    cells[10 * BOARD_SIZE + 7] = .black;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });
    try testing.expect(quiescence.hasFivePoint(&cells, .white));
    try testing.expect(!quiescence.hasFivePoint(&cells, .black));

    // 黒 B12 C12 D12 E12 _ G12（A12 は白）: F12 は長連になるので五点ではない
    for ([_]u8{ 1, 2, 3, 4, 6 }) |c| cells[11 * BOARD_SIZE + c] = .black;
    cells[11 * BOARD_SIZE + 0] = .white;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });
    try testing.expect(!quiescence.hasFivePoint(&cells, .black));
}

test "minimaxWithTT 深さ0: 白の四四を黒が 1 つ受けても、残る五点で白の勝ち" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 白 E8 F8 G8 H8・H5 H6 H7（H8 で四四）、黒 D8 H4 と離れた石
    for (4..8) |c| cells[7 * BOARD_SIZE + c] = .white;
    for (4..7) |r| cells[r * BOARD_SIZE + 7] = .white;
    cells[7 * BOARD_SIZE + 3] = .black;
    cells[3 * BOARD_SIZE + 7] = .black;
    for ([_]u16{ 12 * BOARD_SIZE + 12, 1 * BOARD_SIZE + 1, 13 * BOARD_SIZE + 1 }) |i| cells[i] = .black;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 0 };
    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = ownFiveTestContext(&tt, &history, &killers, &counter_moves);

    // 白 H8 の直後、黒番・深さ 0（白の視点）
    const hash = zobrist.computeBoardHash(&cells);
    const score = minimaxWithTT(&cells, hash, 0, false, .white, -scores.INFINITY, scores.INFINITY, .{ .row = 7, .col = 7 }, &ctx, true, 0);
    try testing.expectEqual(scores.FIVE, score);
}

test "minimaxWithTT 深さ0: 相手の活四を前にした手番は負け（stand-pat で逃げない）" {
    const ll = @import("line_lookup.zig");
    ll.init();
    var cells = [_]Cell{.empty} ** board_mod.CELL_COUNT;
    // 白 E8-H8 の活四、黒は離れた石だけ
    for (4..8) |c| cells[7 * BOARD_SIZE + c] = .white;
    for ([_]u16{ 12 * BOARD_SIZE + 12, 1 * BOARD_SIZE + 1, 13 * BOARD_SIZE + 1, 2 * BOARD_SIZE + 12 }) |i| cells[i] = .black;
    incremental_eval.initFromBoard(&cells, .{ .connectivity_bonus = scores.CONNECTIVITY_BONUS, .single_four_penalty_multiplier = 100 });

    var tt = tt_mod.TranspositionTable{ .entries = &tt_mod.global_tt_storage, .current_generation = 0 };
    tt.clear();
    var history = move_order.HistoryTable.init();
    var killers = move_order.KillerMoves.init();
    var counter_moves = initCounterMoveTable();
    var ctx = ownFiveTestContext(&tt, &history, &killers, &counter_moves);

    const hash = zobrist.computeBoardHash(&cells);
    const score = minimaxWithTT(&cells, hash, 0, false, .white, -scores.INFINITY, scores.INFINITY, .{ .row = 7, .col = 7 }, &ctx, true, 0);
    try testing.expectEqual(scores.FIVE, score);
}

test "partialBestIndex: 初手（前の深さの最善）が終わり、後の手がそれを上回れば後の手を選ぶ" {
    const p = Position{ .row = 0, .col = 0 };
    const q = Position{ .row = 0, .col = 1 };
    const r = Position{ .row = 0, .col = 2 };
    const entries = [_]MoveScoreEntry{
        .{ .move = p, .score = 100 },
        .{ .move = q, .score = 50 },
        .{ .move = r, .score = 180 },
    };
    try std.testing.expectEqual(@as(?usize, 2), partialBestIndex(&entries, 3, -scores.INFINITY));
}

test "partialBestIndex: 打ち切り中の手（clean でない手）は選ばない" {
    const p = Position{ .row = 0, .col = 0 };
    const q = Position{ .row = 0, .col = 1 };
    const entries = [_]MoveScoreEntry{
        .{ .move = p, .score = 100 },
        .{ .move = q, .score = 900 },
    };
    try std.testing.expectEqual(@as(?usize, null), partialBestIndex(&entries, 1, -scores.INFINITY));
}

test "partialBestIndex: 初手を上回らない、または窓の下限以下（上界でしかない）なら選ばない" {
    const p = Position{ .row = 0, .col = 0 };
    const q = Position{ .row = 0, .col = 1 };
    const tie = [_]MoveScoreEntry{ .{ .move = p, .score = 100 }, .{ .move = q, .score = 100 } };
    try std.testing.expectEqual(@as(?usize, null), partialBestIndex(&tie, 2, -scores.INFINITY));
    // 窓 (200, …) で両方 fail-low: 値は上界なので比べられない
    const low = [_]MoveScoreEntry{ .{ .move = p, .score = 120 }, .{ .move = q, .score = 190 } };
    try std.testing.expectEqual(@as(?usize, null), partialBestIndex(&low, 2, 200));
    try std.testing.expectEqual(@as(?usize, null), partialBestIndex(&low, 0, -scores.INFINITY));
}
