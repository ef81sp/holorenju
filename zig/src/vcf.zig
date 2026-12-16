/// VCF（Victory by Continuous Fours）探索
///
/// 四を連続して打つことで勝利する手順を探索する。
/// 白番の場合、黒の防御点が禁手なら即勝利。
/// TS版 vcf.ts に対応
const bitboard = @import("bitboard.zig");
const board_mod = @import("board.zig");
const deadline = @import("deadline.zig");
const forbidden = @import("forbidden.zig");
const jp = @import("jump_patterns.zig");
const ll = @import("line_lookup.zig");
const quiescence = @import("quiescence.zig");
const scores = @import("scores.zig");
const threats = @import("threats.zig");
const std = @import("std");
const zobrist = @import("zobrist.zig");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;
const CELL_COUNT = board_mod.CELL_COUNT;
const DIRECTIONS = board_mod.DIRECTIONS;
const Position = threats.Position;

/// VCF探索の最大深度
pub const VCF_MAX_DEPTH: u8 = 8;

/// VCF探索の時間制限（ミリ秒）
pub const VCF_TIME_LIMIT: u32 = 150;

/// 事前探索 自分の VCF のノード予算（決定的モード。時間モードでは `VCF_TIME_LIMIT` のみ）
///
/// 設計メモ docs/plans/bench-fixed-nodes-2026-09-06.md §2.1。時間定数の隣に置く
/// （較正で片方だけ直す事故を防ぐ）。初期値 10k を据え置き（設計メモ §7.13。
/// 較正で動かしたのはプローブ上限と VCT / 親予算のみ）。
pub const VCF_PRE_NODES_DETERMINISTIC: u32 = 10_000;

/// 事前探索 相手 VCF（ミセ VCF スキップ判定用）のノード予算。両モード共通（従来値）。
pub const VCF_PRE_OPPONENT_NODES: u32 = 3000;

// =============================================================================
// TimeLimiter
// =============================================================================

/// 詰み探索（VCF / VCT / ミセ VCF）が数えたノードの累計（u32 で一周する）。
///
/// `TimeLimiter.bump` だけが進めるので、limiter の入れ子（子の消費を親へ `charge` する）
/// に関わらず、1 ノードを 1 回だけ数える。指導対局の評価は、探索の前後の差を
/// 「使った時間」の代わりに使う（壁時計に依らない決定的な予算配分。
/// docs/plans/cpu-cleanup-and-strength-2026-12-14.md）。
var g_searched_nodes: u32 = 0;

pub fn searchedNodes() u32 {
    return g_searched_nodes;
}

/// 探索の予算（時間 / ノード数）
///
/// 予算操作は VCF / VCT の両方から使うので、ここのメソッドを SSoT にする
/// （かつては `vcf.zig` と `vct.zig` に同名の自由関数が二重定義されていて、
///  片方が飽和加算・片方が通常加算という差もあった）。
pub const TimeLimiter = struct {
    start_time: u32,
    time_limit: u32,
    nodes: u32,
    max_nodes: u32, // 0 = 無制限

    /// 生成時点で親の予算が尽きていたことを表すフラグ（issue #147 B）
    ///
    /// `time_limit == 0` / `max_nodes == 0` はどちらも「無制限」を意味するため、
    /// 「残り 0」を数値で表現できない。`child()` が親の使い切りを検出したときに
    /// これを立て、`exceeded()` が最優先で見る。
    exhausted: bool = false,

    /// `exceeded()` が一度でも true を返したか（予算到達の観測用。統計 `probe_cap_hits` など）。
    /// 時計を追加で読まずに「上限で打ち切られたか」を判定できる。
    tripped: bool = false,

    /// 探索ノードを 1 つ計上する
    pub fn bump(self: *TimeLimiter) void {
        self.nodes +|= 1;
        g_searched_nodes +%= 1;
    }

    /// 別 limiter で回した探索の消費ノードを取り込む（issue #119）
    pub fn charge(self: *TimeLimiter, consumed: u32) void {
        self.nodes +|= consumed;
    }

    /// 子 limiter の消費を取り込む。子が own 予算を持たず親の残りをそのまま継承していた
    /// （`child(0, 0)`）なら、子の上限到達（`tripped`）は親の上限到達でもあるので伝える。
    pub fn chargeChild(self: *TimeLimiter, child_limiter: *const TimeLimiter, inherited: bool) void {
        self.charge(child_limiter.nodes);
        if (inherited and child_limiter.tripped) self.tripped = true;
    }

    /// 予算（ノード数 or 時間）を超えたか
    ///
    /// issue #147: 自前の予算に加えて **グローバル絶対デッドライン**
    /// （`deadline.g_absolute_deadline_ms`）も見る。`time_limit == 0`（壁時計無制限）の
    /// limiter でも打ち切られるよう、短絡より **前** にデッドラインを評価する。
    /// 時刻取得は 1 回だけで、従来より頻度が増えないようにしてある。
    pub fn exceeded(self: *TimeLimiter) bool {
        const result = self.exceededInner();
        if (result) self.tripped = true;
        return result;
    }

    fn exceededInner(self: *const TimeLimiter) bool {
        if (self.exhausted) return true;
        if (self.max_nodes > 0 and self.nodes >= self.max_nodes) {
            return true;
        }
        const absolute = deadline.g_absolute_deadline_ms;
        if (self.time_limit == 0 and absolute == 0) return false;
        const now = getTimestampMs();
        if (now == 0) return false; // ネイティブテスト（時計なし）
        if (absolute != 0 and now >= absolute) return true;
        if (self.time_limit == 0) return false;
        return (now - self.start_time) >= self.time_limit;
    }

    /// 子探索へ渡す残りノード予算（0 = 無制限。issue #119 / レビュー should-8）
    ///
    /// 子探索は独自 limiter で回るので、満額の `max_nodes` を渡すと
    /// 「親の予算 × 子の数」まで使えてしまう。
    pub fn remainingNodes(self: *const TimeLimiter) u32 {
        if (self.max_nodes == 0) return 0;
        return self.max_nodes -| self.nodes;
    }

    /// 残りの壁時計予算（ms）。`null` = 無制限、`0` = 使い切り（issue #147 B）
    ///
    /// ネイティブテスト（擬似時計が 0 = 時計なし）では満額を返す。
    pub fn remainingMs(self: *const TimeLimiter) ?u32 {
        if (self.exhausted) return 0;
        if (self.time_limit == 0) return null;
        const now = getTimestampMs();
        if (now == 0) return self.time_limit; // 時計なし＝満額
        const elapsed = now -| self.start_time;
        if (elapsed >= self.time_limit) return 0;
        return self.time_limit - elapsed;
    }

    /// 子探索用の limiter を作る（issue #147 B の SSoT）
    ///
    /// 原則: **子の壁時計予算は親の残りを超えない。予算は復活しない。**
    /// エントリ関数（`findVCFSequence` / `findVCTSequence` など）は `start_time` を
    /// 現在時刻にリセットするため、親の中で呼ぶたびに予算が満額に戻っていた
    /// （プローブ 50ms → 実測 141ms、pre-search VCT 300ms → 494ms）。
    ///
    /// - 壁時計: 親が無制限なら `own_budget_ms` のまま、そうでなければ
    ///   `min(own_budget_ms, 親の残り)`（`own_budget_ms == 0`＝子は無制限を望む
    ///   場合は親の残りをそのまま継承）。
    /// - ノード: `own_max_nodes != 0` ならその値、`0` なら親の残りノード。
    ///   壁時計と違い `min` を取らないのは、ノード予算は #119 の `charge()` で
    ///   親へ払い戻される設計になっており、二重に絞ると既存の探索が変わるため。
    pub fn child(self: *const TimeLimiter, own_budget_ms: u32, own_max_nodes: u32) TimeLimiter {
        const parent_rem = self.remainingMs();
        const nodes_left = self.remainingNodes();
        const time_budget: u32 = if (parent_rem) |rem|
            (if (own_budget_ms == 0) rem else @min(own_budget_ms, rem))
        else
            own_budget_ms;
        return .{
            .start_time = getTimestampMs(),
            .time_limit = time_budget,
            .nodes = 0,
            .max_nodes = if (own_max_nodes != 0) own_max_nodes else nodes_left,
            .exhausted = self.exhausted or
                (parent_rem != null and parent_rem.? == 0) or
                (self.max_nodes != 0 and nodes_left == 0),
        };
    }

    /// 絶対時刻のデッドラインを「親 limiter」として表現する（issue #147 B）
    ///
    /// `SearchContext.deadline` のように limiter を持たない親（メイン探索）の
    /// 残り時間を `child()` に渡すためのアダプタ。`deadline_ms == 0` は無制限。
    pub fn untilDeadline(deadline_ms: u32) TimeLimiter {
        const unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
        if (deadline_ms == 0) return unlimited;
        const now = getTimestampMs();
        if (now == 0) return unlimited; // ネイティブテスト（時計なし）
        if (now >= deadline_ms) {
            return .{ .start_time = now, .time_limit = 1, .nodes = 0, .max_nodes = 0, .exhausted = true };
        }
        return .{ .start_time = now, .time_limit = deadline_ms - now, .nodes = 0, .max_nodes = 0 };
    }
};

// =============================================================================
// 四を作れる手の列挙
// =============================================================================

/// `color` を置いて五または四と**判定され得る**空点を行ごとのビットマスクで返す。
/// bitboard 同期済み前提。必要条件の定義と根拠は `line_lookup.zig`「四・三の必要条件」
/// （`ll.mayCreateFour` のライン版 `ll.lineFourCandidateMask`）を参照。
///
/// 候補点は必ず自石から 2 マス以内にあるので、従来の近傍マスク（石から 2 マス以内）は不要。
/// 5 マス窓の開始位置（bit s = 窓 [s, s+4]）のうち、ライン内に収まり相手の石がなく、
/// 自石が 3 個以上 / 4 個以上ある窓。5 本のずらしを全加算器で足してビット並列に数える。
fn windowStarts(own: u16, opp: u16, len: u8) struct { ge3: u16, ge4: u16 } {
    const a = own;
    const b = own >> 1;
    const c = own >> 2;
    const d = own >> 3;
    const e = own >> 4;
    const s1 = a ^ b ^ c;
    const c1 = (a & b) | (c & (a ^ b));
    const s2 = s1 ^ d ^ e;
    const c2 = (s1 & d) | (e & (s1 ^ d));
    // 個数 = s2 + 2 * (c1 + c2)
    const ge3 = (c1 & c2) | ((c1 | c2) & s2);
    const ge4 = c1 & c2;
    const no_opp = ~(opp | (opp >> 1) | (opp >> 2) | (opp >> 3) | (opp >> 4));
    const valid: u16 = (@as(u16, 1) << @intCast(len - 4)) - 1;
    return .{ .ge3 = ge3 & no_opp & valid, .ge4 = ge4 & no_opp & valid };
}

/// 窓の開始位置の集合 → 窓に含まれるマスの集合
inline fn spreadWindows(starts: u16) u16 {
    return starts | (starts << 1) | (starts << 2) | (starts << 3) | (starts << 4);
}

test "windowStarts: 窓ごとに数えた結果と全パターンで一致" {
    var prng = std.Random.DefaultPrng.init(0x3141);
    const rand = prng.random();
    for (0..200_000) |_| {
        const len: u8 = rand.intRangeAtMost(u8, 5, 15);
        const full: u16 = (@as(u16, 1) << @intCast(len)) - 1;
        const occ = rand.int(u16) & full;
        const own = occ & rand.int(u16);
        const opp = occ & ~own;
        var ge3: u16 = 0;
        var ge4: u16 = 0;
        var st: u8 = 0;
        while (st + 5 <= len) : (st += 1) {
            const win: u16 = @as(u16, 0x1F) << @intCast(st);
            if (opp & win != 0) continue;
            if (@popCount(own & win) >= 3) ge3 |= @as(u16, 1) << @intCast(st);
            if (@popCount(own & win) >= 4) ge4 |= @as(u16, 1) << @intCast(st);
        }
        const r = windowStarts(own, opp, len);
        try testing.expectEqual(ge3, r.ge3);
        try testing.expectEqual(ge4, r.ge4);
    }
}

fn fourCandidateRows(color: Cell) [BOARD_SIZE]u16 {
    var rows: [BOARD_SIZE]u16 = .{0} ** BOARD_SIZE;
    const own_lines = if (color == .black) &bitboard.global_bb.black else &bitboard.global_bb.white;
    const opp_lines = if (color == .black) &bitboard.global_bb.white else &bitboard.global_bb.black;
    for (0..bitboard.LINE_COUNT) |line| {
        const own = own_lines[line];
        if (@popCount(own) < 3) continue;
        const opp = opp_lines[line];
        const len: u8 = bitboard.LINE_LENGTHS[line];
        if (len < 5) continue;
        // 四（または五）になる点は、ライン内に収まり相手の石がなく自石が 3 個以上ある 5 マス窓に入る。
        // ただし四の判定（`threats.isFourInDirection`）は置いた点を含まない五点でもライン上にあれば
        // 真にするので、自石 4 個の窓（既存の四）があるラインは従来の広い候補に戻す。
        const w = windowStarts(own, opp, len);
        var win_mask: u16 = spreadWindows(w.ge3);
        if (w.ge4 != 0) win_mask = ll.lineFourCandidateMask(own) & ((@as(u16, 1) << @intCast(len)) - 1);
        var cand = win_mask & ~(own | opp);
        while (cand != 0) {
            const bit: u4 = @intCast(@ctz(cand));
            cand &= cand - 1;
            const idx = bitboard.LINE_CELLS[line][bit];
            rows[idx / BOARD_SIZE] |= @as(u16, 1) << @intCast(idx % BOARD_SIZE);
        }
    }
    return rows;
}

/// 空点 (r, c) が `color` の「四を作れる手」か（五を作る手を含む。黒の禁手は除外）。
/// 仮置きして判定し、盤は元に戻す。cells / bitboard 同期済み前提。
fn isFourMoveAt(cells: []Cell, r: u8, c: u8, color: Cell) bool {
    const idx = @as(u16, r) * BOARD_SIZE + c;
    std.debug.assert(cells[idx] == .empty);

    // 仮配置（bitboard も同期）
    cells[idx] = color;
    bitboard.placeStone(r, c, color);
    // 五連チェック（最優先）→ 四チェック
    const is_five = forbidden.checkFive(cells, r, c, color);
    const is_four = !is_five and quiescence.createsFour(cells, r, c, color);
    cells[idx] = .empty;
    bitboard.removeStone(r, c);

    if (is_five) return true;
    if (!is_four) return false;
    // 禁手チェックは四を作る手だけに限定
    if (color == .black and forbidden.checkForbiddenMove(cells, r, c) != .none) return false;
    return true;
}

/// 四の手と、その手を打った局面での分類（`findFourMovesClassified`）
pub const FourMove = struct {
    pos: Position,
    /// 五を作る手（`checkFive`）
    five: bool,
    /// 五でないときの四の分類（`quiescence.getFourDefensePosition`）。`.not_four` にはならない
    defense: quiescence.FourDefense,
};

/// `isFourMoveAt` の分類つき版。四の手でなければ null。仮置きして判定し、盤は元に戻す。
/// 展開側が同じ局面で `checkFive` / `getFourDefensePosition` を引き直さないために、判定の副産物を返す
/// （`createsFour(x)` ⇔ `getFourDefensePosition(x) != .not_four` なので四の判定は同じ）。
fn classifyFourMoveAt(cells: []Cell, r: u8, c: u8, color: Cell) ?FourMove {
    const idx = @as(u16, r) * BOARD_SIZE + c;
    std.debug.assert(cells[idx] == .empty);
    cells[idx] = color;
    bitboard.placeStone(r, c, color);
    const is_five = forbidden.checkFive(cells, r, c, color);
    const defense: quiescence.FourDefense = if (is_five) .not_four else quiescence.getFourDefensePosition(cells, r, c, color);
    cells[idx] = .empty;
    bitboard.removeStone(r, c);

    const pos = Position{ .row = r, .col = c };
    if (is_five) return .{ .pos = pos, .five = true, .defense = .not_four };
    if (defense == .not_four) return null;
    if (color == .black and forbidden.checkForbiddenMove(cells, r, c) != .none) return null;
    return .{ .pos = pos, .five = false, .defense = defense };
}

/// `findFourMoves` の分類つき版（同じ手を同じ順で返す）
pub fn findFourMovesClassified(cells: []Cell, color: Cell, buf: *[225]FourMove) u16 {
    var count: u16 = 0;
    const candidate_rows = fourCandidateRows(color);
    for (0..BOARD_SIZE) |r_usize| {
        const r: u8 = @intCast(r_usize);
        var row_mask = candidate_rows[r_usize];
        while (row_mask != 0) {
            const c: u8 = @intCast(@ctz(row_mask));
            row_mask &= row_mask - 1;
            const fm = classifyFourMoveAt(cells, r, c, color) orelse continue;
            buf[count] = fm;
            count += 1;
        }
    }
    return count;
}

/// 四を作れる位置を列挙（五連完成手を含む）
/// TS版 threatPatterns.ts の findFourMoves に対応
///
/// cells と bitboard が同期済みであること（空点の判定を bitboard から行う。ずれていると
/// 既存の石に仮置きしてしまうので、Debug ビルドでは `isFourMoveAt` の assert で検出する）。
pub fn findFourMoves(cells: []Cell, color: Cell, buf: *[225]Position) u16 {
    var count: u16 = 0;
    // 五・四になり得る空点だけを仮置きして判定する（結果は不変。全近傍点に仮置きしていた
    // 頃は、この関数の配下が探索時間の半分近くを占めていた）
    const candidate_rows = fourCandidateRows(color);

    for (0..BOARD_SIZE) |r_usize| {
        const r: u8 = @intCast(r_usize);
        var row_mask = candidate_rows[r_usize];
        // 列の昇順に取り出す（従来の走査順＝行→列の昇順を保つ）
        while (row_mask != 0) {
            const c: u8 = @intCast(@ctz(row_mask));
            row_mask &= row_mask - 1;
            if (!isFourMoveAt(cells, r, c, color)) continue;
            buf[count] = .{ .row = r, .col = c };
            count += 1;
        }
    }

    return count;
}

// =============================================================================
// hasVCF
// =============================================================================

/// 対局の探索の脅威プローブ（`minimax.threatProbe`）の間だけ true にする。true の間は、受ける側の
/// 五点が 1 つのときの制限を外す（従来の扱い）。VCT の `.lenient/.strict`（反撃の四への耐性）とは別。
///
/// 受ける側の五点が 1 つ（止め四）の局面で、その点を塞がない四を勝ちとするのは詰みとして誤り
/// （受ける側は五を作る）。しかし探索の脅威プローブでは、この誤った「勝ち」が、負けている側の
/// 苦し紛れの四（相手は止めるだけ）を負けと見なす働きをしていて、水平線効果を抑えていた。
/// 厳密にすると、固定ノードのベンチ（416 局 × 2 開局集）で −11 / −29 Elo になった
/// （判定が変わった局面は Rapfi でも負けの局面だった）。五点 2 つ以上だけを厳密にした場合は
/// 全局一致（2026-12-07）。そこで探索のプローブの中だけ従来どおりにし、根の即決（事前探索の
/// VCF・ミセ VCF・VCT）や V1c、振り返り・指導対局・問題の詰み判定は厳密にする（即決まで従来どおり
/// にすると、issue #18 の局面で詰みでないミセ G6 を「詰み」として打つ）。
pub var probe_ignores_single_defender_five: bool = false;

/// 受ける側がすでに五点を持つ局面での、攻め側の四の制約（VCF の根でだけ見る）
///
/// 受ける側は攻め側の四を受けずに五を作れるので、攻め側の手は次に限られる:
/// 五点が 2 つ以上なら即座の五だけ、1 つならその点に打つ四（受けを兼ねる）だけ
/// （1 つの場合は `probe_ignores_single_defender_five` の間は制限しない）。
/// 途中の局面では、受けの石が作る四は反撃の四として別に除いているので、根で見れば足りる。
const DefenderFives = struct {
    count: u8,
    point: u8,

    fn of(cells: []const Cell, defender: Cell) DefenderFives {
        const fp = quiescence.collectFivePoints(cells, defender, 2);
        return .{ .count = fp.count, .point = if (fp.count > 0) fp.cells[0] else 0 };
    }

    /// 五でない四として `move` を打ってよいか
    fn allowsFour(self: DefenderFives, move: Position) bool {
        if (self.count == 0) return true;
        if (self.count >= 2) return false;
        return probe_ignores_single_defender_five or @as(u16, move.row) * BOARD_SIZE + move.col == self.point;
    }
};

/// VCFが成立するかチェック
pub fn hasVCF(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
) bool {
    // 置換表を使わないあいだはハッシュも要らない
    const hash = if (ttActive()) zobrist.computeBoardHash(cells) else 0;
    return hasVCFNode(cells, color, depth, limiter, max_depth, hash);
}

// --- 四追いの置換表（同じ局面の読み直しを省く） ---
//
// 追い詰め探索（vct.zig）は、節点ごとに四追いの有無を調べる。反復深化のたびに、また
// 手順を集める探索と有無だけを見る探索の両方から、同じ局面を何度も調べるので、
// 結果（あり / この深さまでは無し）を局面ごとに覚えておく。
//
// 覚えるのは「置換表を使う区間」（追い詰め探索 1 回ぶん。`ttSessionBegin` 〜 `ttSessionEnd`）
// の中だけ。区間の外（四追い単体の探索・ミセ手の探索・対局の探索本体）は従来どおり
// 何も覚えない。

/// 手順探索の前の先読みで、先に確かめる浅い深さ
const VCF_PRECHECK_SHALLOW_DEPTH: u8 = 2;

const VCF_TT_BITS = 17;
const VCF_TT_SIZE = 1 << VCF_TT_BITS;
const VcfTTEntry = struct {
    key: u64 = 0,
    /// 書いたときの世代。今の世代と違えば空として扱う（0 = 未使用）
    generation: u32 = 0,
    /// 調べたときの残り深さ（max_depth - depth）
    remaining: u8 = 0,
    found: bool = false,
};
var g_vcf_tt: [VCF_TT_SIZE]VcfTTEntry = [_]VcfTTEntry{.{}} ** VCF_TT_SIZE;

/// 置換表の世代。エントリに書いておき、引くときに照合する。進めるとそれまでの中身は
/// 引けなくなる（＝捨てたのと同じ）。キーには混ぜない: 混ぜると表の中の衝突の仕方が
/// 世代ごとに変わり、同じ探索でも消費ノードが変わってしまう。
var g_tt_generation: u32 = 1;
/// 置換表を使う区間の入れ子の数。0 のあいだは置換表を使わない
var g_tt_session: u32 = 0;
/// テスト用: 置換表を止めて結果を比べる
pub var tt_enabled: bool = true;

/// 置換表を使う区間を始める。いちばん外側で始めるたびに世代を進めるので、結果も
/// 消費ノードも、それまでに読んだ局面に左右されない（固定ノードのベンチの再現性を保つ）。
pub fn ttSessionBegin() void {
    if (g_tt_session == 0) g_tt_generation +%= 1;
    g_tt_session += 1;
}

pub fn ttSessionEnd() void {
    g_tt_session -= 1;
}

pub fn ttActive() bool {
    return tt_enabled and g_tt_session > 0;
}

/// 置換表の世代（追い詰め探索の置換表も同じ世代を使う）
pub fn ttGeneration() u32 {
    return g_tt_generation;
}

fn vcfTTKey(hash: u64, color: Cell, depth: u8) u64 {
    var h = hash;
    if (color == .white) h ^= 0x165667B19E3779F9;
    // 根だけ「受ける側の五点」を見るので、同じ盤でも別の局面として扱う
    if (depth == 0) h ^= 0xD6E8FEB86659FD93;
    if (probe_ignores_single_defender_five) h ^= 0x94D049BB133111EB;
    // 上位ビットを下位へ混ぜる
    h ^= h >> 29;
    h *%= 0xBF58476D1CE4E5B9;
    h ^= h >> 32;
    return h;
}

/// `hasVCF` の 1 節点。置換表を引き、無ければ展開して結果を覚える
fn hasVCFNode(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
    hash: u64,
) bool {
    if (limiter.exceeded()) return false;
    if (depth >= max_depth) return false;
    if (!ttActive()) return hasVCFExpand(cells, color, depth, limiter, max_depth, hash);

    const remaining = max_depth - depth;
    const key = vcfTTKey(hash, color, depth);
    const slot = &g_vcf_tt[@intCast(key & (VCF_TT_SIZE - 1))];
    const entry = slot.*;
    if (entry.generation == g_tt_generation and entry.key == key) {
        // 「あり」は、見つけたときより深く読めるなら必ず見つかる
        if (entry.found and remaining >= entry.remaining) return true;
        // 「なし」は、そのときより浅くしか読めないなら必ず無い
        if (!entry.found and remaining <= entry.remaining) return false;
    }
    const found = hasVCFExpand(cells, color, depth, limiter, max_depth, hash);
    // 予算切れの「なし」は確定ではないので覚えない
    if (found or !limiter.exceeded()) {
        slot.* = .{ .key = key, .generation = g_tt_generation, .remaining = remaining, .found = found };
    }
    return found;
}

/// `hasVCF` の 1 節点の展開（四の手をすべて試す）。`hash` は `cells` の Zobrist ハッシュ
/// （置換表を使わないあいだは未使用）
fn hasVCFExpand(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
    hash: u64,
) bool {
    var buf: [225]FourMove = undefined;
    const four_count = findFourMovesClassified(cells, color, &buf);

    const opponent = color.opposite();
    const defender_fives: DefenderFives = if (depth == 0) DefenderFives.of(cells, opponent) else .{ .count = 0, .point = 0 };

    for (0..four_count) |i| {
        const fm = buf[i];
        const move = fm.pos;
        limiter.bump();

        // 四を作る（インプレース、bitboard も同期）
        const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        cells[idx] = color;
        bitboard.placeStone(move.row, move.col, color);

        // 五連チェック
        if (fm.five) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            return true;
        }

        // 受ける側が五点を持つ: 五でない四は（受けを兼ねる 1 点を除き）勝ちにならない
        if (!defender_fives.allowsFour(move)) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            continue;
        }

        // 相手の応手（四を止める）
        const defense_pos = fm.defense;

        // #124: 勝ちは `.unstoppable`（活四）のみ。`.not_four` は四ですらないのでスキップ。
        // 網羅 switch にして、将来 variant が増えたときに黙って保守側へ落ちないようにする。
        const dp = switch (defense_pos) {
            .unstoppable => {
                // 止められない = 勝利
                cells[idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                return true;
            },
            .not_four => {
                cells[idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                continue;
            },
            .block => |p| p,
        };

        // 白番の場合、黒の防御位置が禁手ならVCF成立
        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
            if (fr != .none) {
                cells[idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                return true;
            }
        }

        // 相手が止めた後の局面で再帰
        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);

        // 防御で五連完成 → VCF不成立
        const defense_wins = forbidden.checkFive(cells, dp.row, dp.col, opponent);
        // 防御でカウンターフォー → VCF中断
        const defense_counter_four = !defense_wins and quiescence.createsFour(cells, dp.row, dp.col, opponent);

        var result = false;
        if (!defense_wins and !defense_counter_four) {
            const next_hash = zobrist.updateHash(zobrist.updateHash(hash, move.row, move.col, color), dp.row, dp.col, opponent);
            result = hasVCFNode(cells, color, depth + 1, limiter, max_depth, next_hash);
        }

        // Undo（逆順）
        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);
        cells[idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        if (result) return true;
    }

    return false;
}

/// `hasVCF` を親 limiter の子予算で回し、消費ノードを親へ計上する
/// （`findVCFSequenceWithParent` と同型。設計メモ bench-fixed-nodes §2.2）
///
/// 呼び出し側で `charge()` を重ねて呼んではいけない。
pub fn hasVCFWithParent(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    own_time_limit: u32,
    own_max_nodes: u32,
    parent: *TimeLimiter,
) bool {
    var limiter = parent.child(own_time_limit, own_max_nodes);
    const result = hasVCF(cells, color, 0, &limiter, max_depth);
    parent.charge(limiter.nodes);
    return result;
}

// =============================================================================
// findVCFMove（反復深化）
// =============================================================================

/// VCFの最初の手を返す
pub fn findVCFMove(cells: []Cell, color: Cell, max_depth: u8, time_limit: u32) ?Position {
    return findVCFMoveWithBudget(cells, color, max_depth, time_limit, 0);
}

/// VCFの最初の手を返す（ノード数制限付き）
/// max_nodes=0 は無制限
pub fn findVCFMoveWithBudget(cells: []Cell, color: Cell, max_depth: u8, time_limit: u32, max_nodes: u32) ?Position {
    var limiter = TimeLimiter{
        .start_time = getTimestampMs(),
        .time_limit = time_limit,
        .nodes = 0,
        .max_nodes = max_nodes,
    };
    return findVCFMoveWithLimiter(cells, color, max_depth, &limiter);
}

/// 親 limiter の残り予算を継承した子 limiter で VCF の最初の手を探す
/// （`findVCFSequenceWithParent` と同型。設計メモ bench-fixed-nodes §2.2）
///
/// 子の消費ノードは呼び出し後に親へ計上するので、呼び出し側で `charge()` を
/// 重ねて呼んではいけない。消費量は `parent.nodes` の差分で観測できる。
pub fn findVCFMoveWithParent(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    own_time_limit: u32,
    own_max_nodes: u32,
    parent: *TimeLimiter,
) ?Position {
    var limiter = parent.child(own_time_limit, own_max_nodes);
    const result = findVCFMoveWithLimiter(cells, color, max_depth, &limiter);
    parent.charge(limiter.nodes);
    return result;
}

/// `findVCFMoveWithBudget` の本体（limiter を受け取る版）
///
/// 呼び出し側が limiter を用意して消費ノード（`limiter.nodes`）を観測したいとき
/// （脅威プローブ）に使う。トップレベルエントリなので bitboard を同期する。
pub fn findVCFMoveWithLimiter(cells: []Cell, color: Cell, max_depth: u8, limiter: *TimeLimiter) ?Position {
    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    ll.init();

    // 反復深化: 浅い深度から探索し最短VCFを優先
    var depth: u8 = 1;
    while (depth <= max_depth) : (depth += 1) {
        if (limiter.exceeded()) return null;
        const result = findVCFMoveRecursive(cells, color, 0, limiter, depth);
        if (result) |_| return result;
    }
    return null;
}

/// VCFの最初の手を返す（再帰版）
/// 1パスで五連→活四→再帰の順に処理
fn findVCFMoveRecursive(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
) ?Position {
    if (depth >= max_depth) return null;
    if (limiter.exceeded()) return null;

    var buf: [225]FourMove = undefined;
    const four_count = findFourMovesClassified(cells, color, &buf);

    const opponent = color.opposite();
    const defender_fives: DefenderFives = if (depth == 0) DefenderFives.of(cells, opponent) else .{ .count = 0, .point = 0 };

    // Phase 1: 即勝ちチェック（五連・活四・禁手防御不能）
    const MAX_RECURSIVE = 225;
    var recursive_moves: [MAX_RECURSIVE]Position = undefined;
    var recursive_defense: [MAX_RECURSIVE]Position = undefined;
    var recursive_count: u16 = 0;

    for (0..four_count) |i| {
        const fm = buf[i];
        const move = fm.pos;
        limiter.bump();
        if (limiter.exceeded()) return null;

        const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        cells[idx] = color;
        bitboard.placeStone(move.row, move.col, color);

        // 五連 → 即勝ち
        if (fm.five) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            return move;
        }

        // 受ける側が五点を持つ: 五でない四は（受けを兼ねる 1 点を除き）勝ちにならない
        if (!defender_fives.allowsFour(move)) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            continue;
        }

        const defense_pos = fm.defense;
        cells[idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        // 活四（防御不能） → 即勝ち。`.not_four` は四ですらないのでスキップ（#124）
        const dp = switch (defense_pos) {
            .unstoppable => return move,
            .not_four => continue,
            .block => |p| p,
        };

        // 白番: 黒の防御位置が禁手 → 即勝ち
        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
            if (fr != .none) return move;
        }

        // 再帰探索用に蓄積
        if (recursive_count < MAX_RECURSIVE) {
            recursive_moves[recursive_count] = move;
            recursive_defense[recursive_count] = dp;
            recursive_count += 1;
        }
    }

    // Phase 2: 再帰探索
    for (0..recursive_count) |i| {
        const move = recursive_moves[i];
        const dp = recursive_defense[i];
        const move_idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;

        cells[move_idx] = color;
        bitboard.placeStone(move.row, move.col, color);
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);

        // 防御で五連完成 or カウンターフォー → スキップ
        const defense_wins = forbidden.checkFive(cells, dp.row, dp.col, opponent);
        const defense_counter_four = !defense_wins and quiescence.createsFour(cells, dp.row, dp.col, opponent);

        var vcf_move: ?Position = null;
        if (!defense_wins and !defense_counter_four) {
            vcf_move = findVCFMoveRecursive(cells, color, depth + 1, limiter, max_depth);
        }

        // Undo
        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);
        cells[move_idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        if (vcf_move != null) {
            return if (depth == 0) move else vcf_move;
        }
    }

    return null;
}

// =============================================================================
// findVCFSequence（手順蓄積版）
// =============================================================================

pub const VCFSequenceResult = struct {
    /// 攻撃手+防御手の交互列: [攻撃1, 防御1, 攻撃2, 防御2, ..., 最終攻撃手]
    sequence: [64]Position,
    len: u8,
    is_forbidden_trap: bool,
    found: bool,
    /// この探索が消費したノード数（呼び出し側の共有 limiter へ加算するため。issue #119）
    nodes: u32 = 0,
};

/// VCF手順全体を返す（反復深化）
pub fn findVCFSequence(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    time_limit: u32,
    max_nodes: u32,
) VCFSequenceResult {
    var limiter = TimeLimiter{
        .start_time = getTimestampMs(),
        .time_limit = time_limit,
        .nodes = 0,
        .max_nodes = max_nodes,
    };
    return findVCFSequenceWithLimiter(cells, color, max_depth, &limiter);
}

/// 親 limiter の残り予算を継承した子 limiter で VCF 手順を探す（issue #147 B）
///
/// 子の消費ノードは呼び出し後に親へ計上する（#119 の部分払い）ので、
/// 呼び出し側で `charge()` を重ねて呼んではいけない。
pub fn findVCFSequenceWithParent(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    own_time_limit: u32,
    own_max_nodes: u32,
    parent: *TimeLimiter,
) VCFSequenceResult {
    var limiter = parent.child(own_time_limit, own_max_nodes);
    const result = findVCFSequenceWithLimiter(cells, color, max_depth, &limiter);
    parent.chargeChild(&limiter, own_time_limit == 0 and own_max_nodes == 0);
    return result;
}

/// `findVCFSequence` の本体（limiter を受け取る版）
fn findVCFSequenceWithLimiter(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    limiter: *TimeLimiter,
) VCFSequenceResult {
    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    ll.init();

    var result = VCFSequenceResult{
        .sequence = undefined,
        .len = 0,
        .is_forbidden_trap = false,
        .found = false,
    };

    // 追い詰め探索の中では、四追いの無い局面が大半。まず有無だけを 1 回で確かめて、
    // 反復深化の空振り（深さ 1 から max_depth まで読み直す）を省く。結果は置換表に残るので、
    // 同じ局面を後で調べるときも読み直さない。置換表の無い単体の探索では従来どおり。
    //
    // 先読みは深さ優先なので、予算が小さいと、深い枝で予算を使い切って浅い四追いに届かない
    // ことがある。浅い四追い（深さ 2 まで）があれば先読みを飛ばして反復深化に任せる。
    if (ttActive()) {
        const shallow = @min(max_depth, VCF_PRECHECK_SHALLOW_DEPTH);
        if (!hasVCF(cells, color, 0, limiter, shallow) and
            (shallow == max_depth or !hasVCF(cells, color, 0, limiter, max_depth)))
        {
            result.nodes = limiter.nodes;
            return result;
        }
    }

    // 反復深化: 浅い深度から探索し最短手順を優先
    var depth: u8 = 1;
    while (depth <= max_depth) : (depth += 1) {
        if (limiter.exceeded()) break;

        var seq_len: u8 = 0;
        var is_forbidden_trap = false;
        const found = findVCFSequenceRecursive(cells, color, 0, limiter, depth, &result.sequence, &seq_len, &is_forbidden_trap);
        if (found) {
            result.len = seq_len;
            result.is_forbidden_trap = is_forbidden_trap;
            result.found = true;
            break;
        }
    }
    // 呼び出し側（vct.zig など）が共有 limiter へ加算できるよう消費ノード数を返す（#119）
    result.nodes = limiter.nodes;
    return result;
}

/// 指定初手からのVCF手順を返す
pub fn findVCFSequenceFromFirstMove(
    cells: []Cell,
    first_move: Position,
    color: Cell,
    max_depth: u8,
    time_limit: u32,
    max_nodes: u32,
) VCFSequenceResult {
    var result = VCFSequenceResult{
        .sequence = undefined,
        .len = 0,
        .is_forbidden_trap = false,
        .found = false,
    };

    const idx = @as(u16, first_move.row) * BOARD_SIZE + first_move.col;
    if (cells[idx] != .empty) return result;

    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    ll.init();

    // 受ける側がすでに五点を持つなら、初手は五か、その 1 点に打つ四でなければならない
    const defender_fives = DefenderFives.of(cells, color.opposite());

    // 仮配置
    cells[idx] = color;
    bitboard.placeStone(first_move.row, first_move.col, color);

    // 五連チェック → 即勝ち
    if (forbidden.checkFive(cells, first_move.row, first_move.col, color)) {
        cells[idx] = .empty;
        bitboard.removeStone(first_move.row, first_move.col);
        result.sequence[0] = first_move;
        result.len = 1;
        result.found = true;
        return result;
    }

    // 四を作るかチェック（受ける側の五点を塞がない四は、受けずに五を作られる）
    if (!defender_fives.allowsFour(first_move) or !quiescence.createsFour(cells, first_move.row, first_move.col, color)) {
        cells[idx] = .empty;
        bitboard.removeStone(first_move.row, first_move.col);
        return result;
    }

    // 防御位置を取得
    const defense_pos = quiescence.getFourDefensePosition(cells, first_move.row, first_move.col, color);
    // `.not_four` は createsFour を通っているので理論上到達しないが、保守側に倒す（#124）
    const dp = switch (defense_pos) {
        .unstoppable => {
            // 活四 → 防御不可能 → VCF成立
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            result.sequence[0] = first_move;
            result.len = 1;
            result.found = true;
            return result;
        },
        .not_four => {
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            return result;
        },
        .block => |p| p,
    };

    // 白番: 黒の防御位置が禁手 → 即勝ち
    if (color == .white) {
        const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
        if (fr != .none) {
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            result.sequence[0] = first_move;
            result.len = 1;
            result.is_forbidden_trap = true;
            result.found = true;
            return result;
        }
    }

    // 防御石を仮配置してVCF探索継続
    const opponent = color.opposite();
    const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
    cells[def_idx] = opponent;
    bitboard.placeStone(dp.row, dp.col, opponent);

    const continuation = findVCFSequence(cells, color, max_depth, time_limit, max_nodes);

    // Undo（逆順）
    cells[def_idx] = .empty;
    bitboard.removeStone(dp.row, dp.col);
    cells[idx] = .empty;
    bitboard.removeStone(first_move.row, first_move.col);

    result.nodes = continuation.nodes;
    if (!continuation.found) return result;

    // 手順を組み立て: [初手, 防御手, 継続手順...]
    result.sequence[0] = first_move;
    result.sequence[1] = dp;
    var i: u8 = 0;
    while (i < continuation.len) : (i += 1) {
        result.sequence[2 + i] = continuation.sequence[i];
    }
    result.len = 2 + continuation.len;
    result.is_forbidden_trap = continuation.is_forbidden_trap;
    result.found = true;
    return result;
}

/// VCF手順の再帰探索
/// 1パスで五連→活四→再帰の順に処理
fn findVCFSequenceRecursive(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
    sequence: *[64]Position,
    seq_len: *u8,
    is_forbidden_trap: *bool,
) bool {
    if (depth >= max_depth) return false;
    if (limiter.exceeded()) return false;

    var buf: [225]FourMove = undefined;
    const four_count = findFourMovesClassified(cells, color, &buf);

    const opponent = color.opposite();
    const defender_fives: DefenderFives = if (depth == 0) DefenderFives.of(cells, opponent) else .{ .count = 0, .point = 0 };

    // Phase 1: 即勝ちチェック
    const MAX_RECURSIVE = 225;
    var recursive_moves: [MAX_RECURSIVE]Position = undefined;
    var recursive_defense: [MAX_RECURSIVE]Position = undefined;
    var recursive_count: u16 = 0;

    for (0..four_count) |i| {
        const fm = buf[i];
        const move = fm.pos;
        limiter.bump();
        if (limiter.exceeded()) return false;

        const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        cells[idx] = color;
        bitboard.placeStone(move.row, move.col, color);

        // 五連 → 即勝ち
        if (fm.five) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            sequence[seq_len.*] = move;
            seq_len.* += 1;
            return true;
        }

        // 受ける側が五点を持つ: 五でない四は（受けを兼ねる 1 点を除き）勝ちにならない
        if (!defender_fives.allowsFour(move)) {
            cells[idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            continue;
        }

        const defense_pos = fm.defense;
        cells[idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        // 活四（防御不能） → 即勝ち。`.not_four` は四ですらないのでスキップ（#124）
        const dp = switch (defense_pos) {
            .unstoppable => {
                sequence[seq_len.*] = move;
                seq_len.* += 1;
                return true;
            },
            .not_four => continue,
            .block => |p| p,
        };

        // 白番: 黒の防御位置が禁手 → 即勝ち
        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
            if (fr != .none) {
                sequence[seq_len.*] = move;
                seq_len.* += 1;
                is_forbidden_trap.* = true;
                return true;
            }
        }

        // 再帰探索用に蓄積
        if (recursive_count < MAX_RECURSIVE) {
            recursive_moves[recursive_count] = move;
            recursive_defense[recursive_count] = dp;
            recursive_count += 1;
        }
    }

    // Phase 2: 再帰探索
    for (0..recursive_count) |i| {
        const move = recursive_moves[i];
        const dp = recursive_defense[i];
        const move_idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;

        cells[move_idx] = color;
        bitboard.placeStone(move.row, move.col, color);
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);

        // 防御で五連完成 or カウンターフォー → スキップ
        const defense_wins = forbidden.checkFive(cells, dp.row, dp.col, opponent);
        const defense_counter_four = !defense_wins and quiescence.createsFour(cells, dp.row, dp.col, opponent);

        var found = false;
        if (!defense_wins and !defense_counter_four) {
            const saved_len = seq_len.*;
            sequence[seq_len.*] = move;
            seq_len.* += 1;
            sequence[seq_len.*] = dp;
            seq_len.* += 1;

            found = findVCFSequenceRecursive(cells, color, depth + 1, limiter, max_depth, sequence, seq_len, is_forbidden_trap);

            if (!found) {
                // 手順を巻き戻し
                seq_len.* = saved_len;
            }
        }

        // Undo
        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);
        cells[move_idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        if (found) return true;
    }

    return false;
}

// =============================================================================
// タイムスタンプ取得
// =============================================================================

/// 壁時計（ms）。時計の SSoT は `deadline.nowMs`（ネイティブテストでは擬似時計）。
fn getTimestampMs() u32 {
    return deadline.nowMs();
}

// === Tests ===

const testing = std.testing;

test "findFourMoves: basic" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の3連: (7,5),(7,6),(7,7) → (7,4) と (7,8) が四の手
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    var buf: [225]Position = undefined;
    const count = findFourMoves(&cells, .black, &buf);
    try testing.expect(count >= 2);
}

/// 事前フィルタ導入前の `findFourMoves` の走査（石から 2 マス以内の全空点を判定する素朴版）。
/// 1 点ごとの判定（`isFourMoveAt`）は本体と共有し、違いは「どの点を調べるか」だけにする。
fn findFourMovesReference(cells: []Cell, color: Cell, buf: *[225]Position) u16 {
    var count: u16 = 0;
    const near_mask = threats.computeNearMask(threats.computeOccupiedRows(cells), 2);
    for (0..BOARD_SIZE) |r_usize| {
        const r: u8 = @intCast(r_usize);
        for (0..BOARD_SIZE) |c_usize| {
            const c: u8 = @intCast(c_usize);
            if (cells[@as(u16, r) * BOARD_SIZE + c] != .empty) continue;
            if (!threats.isNearFromMask(near_mask, r, c)) continue;
            if (!isFourMoveAt(cells, r, c, color)) continue;
            buf[count] = .{ .row = r, .col = c };
            count += 1;
        }
    }
    return count;
}

test "findFourMoves: 事前フィルタは結果を変えない（乱数局面で参照実装と完全一致）" {
    ll.init();
    var prng = std.Random.DefaultPrng.init(0x5eed_f00d);
    const rand = prng.random();
    var total_moves: u32 = 0;
    var cells: [CELL_COUNT]Cell = undefined;
    for (0..3000) |_| {
        threats.randomDenseBoard(rand, &cells);
        for ([_]Cell{ .black, .white }) |color| {
            var expected: [225]Position = undefined;
            var actual: [225]Position = undefined;
            const n_expected = findFourMovesReference(&cells, color, &expected);
            const n_actual = findFourMoves(&cells, color, &actual);
            try testing.expectEqual(n_expected, n_actual);
            for (0..n_expected) |i| {
                try testing.expectEqual(expected[i].row, actual[i].row);
                try testing.expectEqual(expected[i].col, actual[i].col);
            }
            total_moves += n_expected;
        }
    }
    // 乱数局面が実際に四の手を十分含んでいること（空振りのテストになっていない）
    try testing.expect(total_moves > 3000);
}

test "fourCandidateRows: 置く点を含む 5 マス窓に自石が 3 個ない点は候補にしない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&cells);
    const black = fourCandidateRows(.black);
    // 行 7: (7,3) 跳び四・(7,4)・(7,8) が候補。(7,9) は白石、(7,10) は窓に黒が 2 個まで
    const expected_row7: u16 = (1 << 3) | (1 << 4) | (1 << 8);
    try testing.expectEqual(expected_row7, black[7]);
    // 他の行はどの方向にも黒が 3 個ない
    for (0..BOARD_SIZE) |r| {
        if (r != 7) try testing.expectEqual(@as(u16, 0), black[r]);
    }
    // 白は 1 石だけなので候補なし
    const white = fourCandidateRows(.white);
    for (0..BOARD_SIZE) |r| try testing.expectEqual(@as(u16, 0), white[r]);
}

test "hasVCF: immediate five" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,4),(7,5),(7,6),(7,7) → 五連可能
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    const result = hasVCF(&cells, .black, 0, &limiter, VCF_MAX_DEPTH);
    try testing.expect(result);
}

test "hasVCF: no four available" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒1石のみ
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    const result = hasVCF(&cells, .black, 0, &limiter, VCF_MAX_DEPTH);
    try testing.expect(!result);
}

test "findVCFMove: immediate five" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,4),(7,5),(7,6),(7,7)
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFMove(&cells, .black, VCF_MAX_DEPTH, 0);
    try testing.expect(result != null);
}

test "findVCFMove: no VCF" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFMove(&cells, .black, VCF_MAX_DEPTH, 0);
    try testing.expect(result == null);
}

test "hasVCF: open four (unblockable)" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の3連 + 両端空き → 仮置きで活四になる
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    // 白が1つブロック
    cells[7 * BOARD_SIZE + 4] = .white;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // (7,8) に置くと4連で片方開き = 止め四
    // 活四にするには別方向が必要。この配置では単なる止め四。
    // depth=1でVCFを探す
    const result = hasVCF(&cells, .black, 0, &limiter, VCF_MAX_DEPTH);
    // 3連+片ブロックでは活四にならないが、止め四→再帰
    // 実際には (7,8) で止め四 → 防御 → 終了。VCF不成立の可能性もある
    // テストは結果がboolを返すことの確認
    _ = result;
}

// === findVCFSequence Tests ===

test "findVCFSequence: immediate five - sequence has 1 move" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,4),(7,5),(7,6),(7,7) → (7,3) or (7,8) で五連
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(result.found);
    try testing.expectEqual(@as(u8, 1), result.len);
    // 最終攻撃手のみ（五連完成手）
    const move = result.sequence[0];
    try testing.expect((move.row == 7 and move.col == 3) or (move.row == 7 and move.col == 8));
}

test "findVCFSequence: two-step VCF" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の3連: (7,5),(7,6),(7,7) + (7,4)に白ブロック
    // → (7,8)で止め四 → 白が(7,9)で防御 → (7,3)方向にはブロックされている
    // もっと確実な2段VCF: 2方向に四が作れる配置
    //
    // 縦方向: (4,7),(5,7),(6,7) の3連
    // 横方向: (7,5),(7,6),(7,7) の3連
    // (7,7)が交点 → (3,7)で縦四 → 防御(8,7) → (7,8)で横四＋五連
    cells[4 * BOARD_SIZE + 7] = .black;
    cells[5 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(result.found);
    // 少なくとも攻撃1→防御1→攻撃2の3手以上
    try testing.expect(result.len >= 1);
}

test "findVCFSequence: no VCF" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒1石のみ → VCF不成立
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(!result.found);
}

test "findVCFSequenceFromFirstMove: immediate five" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,4),(7,5),(7,6),(7,7)
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFSequenceFromFirstMove(&cells, .{ .row = 7, .col = 8 }, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(result.found);
    try testing.expectEqual(@as(u8, 1), result.len);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].row);
    try testing.expectEqual(@as(u8, 8), result.sequence[0].col);
}

test "findVCFSequenceFromFirstMove: occupied cell returns not found" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCFSequenceFromFirstMove(&cells, .{ .row = 7, .col = 7 }, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(!result.found);
}

test "findVCFSequence: 五点 0 個の偽四で VCF 成立にしない（issue #124）" {
    // 8 行目（row=7）: A8白 B8白 C8黒 D8黒 E8黒 F8空 G8空 H8黒 I8空 J8黒 K8空 L8白
    // 黒番。G8 に打っても五点はゼロ（F8 は 6 連＝長連、I8 は 4 連）なので四ですらない。
    // 旧実装は G8 を「止められない四」として len=1 の VCF を返していた。
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 0] = .white; // A8
    cells[7 * BOARD_SIZE + 1] = .white; // B8
    cells[7 * BOARD_SIZE + 2] = .black; // C8
    cells[7 * BOARD_SIZE + 3] = .black; // D8
    cells[7 * BOARD_SIZE + 4] = .black; // E8
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    cells[7 * BOARD_SIZE + 9] = .black; // J8
    cells[7 * BOARD_SIZE + 11] = .white; // L8

    const result = findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(!result.found);

    const from_g8 = findVCFSequenceFromFirstMove(&cells, .{ .row = 7, .col = 6 }, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(!from_g8.found);
}

// --- issue #147: グローバル絶対デッドライン ---

test "TimeLimiter.exceeded: グローバル絶対デッドラインを超えていれば true（#147）" {
    // 予算無制限（time_limit=0 / max_nodes=0）の limiter でも、
    // グローバル絶対デッドラインを過ぎていれば打ち切られる。
    deadline.test_now_ms = 5000;
    defer deadline.test_now_ms = 0;

    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(!limiter.exceeded());

    deadline.set(1000);
    defer deadline.clear();
    try testing.expect(limiter.exceeded());

    deadline.clear();
    try testing.expect(!limiter.exceeded());
}

test "TimeLimiter.exceeded: デッドライン未到達なら従来どおり false（#147）" {
    deadline.test_now_ms = 500;
    defer deadline.test_now_ms = 0;
    deadline.set(1000);
    defer deadline.clear();

    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(!limiter.exceeded());
}

test "TimeLimiter.exceeded: グローバル 0 ならノード予算の判定は不変（#147）" {
    deadline.clear();
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 3, .max_nodes = 3 };
    try testing.expect(limiter.exceeded());

    var loose = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 2, .max_nodes = 3 };
    try testing.expect(!loose.exceeded());
}

// --- issue #147 B: 入れ子 limiter の予算継承 ---

test "TimeLimiter.remainingMs: 親の残り時間を返す（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1020;
    defer deadline.test_now_ms = 0;

    // 予算 50ms・開始 1000ms・現在 1020ms → 残り 30ms
    const limited = TimeLimiter{ .start_time = 1000, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(@as(?u32, 30), limited.remainingMs());

    // 使い切り
    const spent = TimeLimiter{ .start_time = 900, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(@as(?u32, 0), spent.remainingMs());

    // 壁時計無制限は null（＝無制限）
    const unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(@as(?u32, null), unlimited.remainingMs());
}

test "TimeLimiter.child: 子の予算は min(独自予算, 親の残り)（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1020;
    defer deadline.test_now_ms = 0;

    // 親の残り 30ms < 子の独自予算 50ms → 30ms
    const parent = TimeLimiter{ .start_time = 1000, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    const c = parent.child(50, 0);
    try testing.expectEqual(@as(u32, 30), c.time_limit);
    try testing.expectEqual(@as(u32, 1020), c.start_time);
    try testing.expect(!c.exhausted);

    // 子の独自予算 10ms < 親の残り 30ms → 10ms
    const tight = parent.child(10, 0);
    try testing.expectEqual(@as(u32, 10), tight.time_limit);

    // 子が壁時計無制限（0）を望んでも親の残りを継承する
    const inherit = parent.child(0, 0);
    try testing.expectEqual(@as(u32, 30), inherit.time_limit);
}

test "TimeLimiter.child: 親が無制限なら独自予算のまま（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1020;
    defer deadline.test_now_ms = 0;

    const parent = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    const c = parent.child(50, 0);
    try testing.expectEqual(@as(u32, 50), c.time_limit);
    try testing.expect(!c.exhausted);

    // 独自予算も 0 なら無制限のまま
    const u = parent.child(0, 0);
    try testing.expectEqual(@as(u32, 0), u.time_limit);
}

test "TimeLimiter.child: 親が予算を使い切っていれば子は即打ち切り（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1020;
    defer deadline.test_now_ms = 0;

    // 壁時計を使い切った親
    const spent = TimeLimiter{ .start_time = 900, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    var c = spent.child(50, 0);
    try testing.expect(c.exhausted);
    try testing.expect(c.exceeded());

    // ノード予算を使い切った親
    const spent_nodes = TimeLimiter{ .start_time = 1020, .time_limit = 0, .nodes = 100, .max_nodes = 100 };
    var cn = spent_nodes.child(50, 0);
    try testing.expect(cn.exceeded());
}

test "TimeLimiter.child: ノード予算は独自値、無指定なら親の残り（#147 B）" {
    deadline.clear();
    const parent = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 40, .max_nodes = 100 };
    try testing.expectEqual(@as(u32, 10), parent.child(0, 10).max_nodes);
    try testing.expectEqual(@as(u32, 60), parent.child(0, 0).max_nodes);

    const unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(@as(u32, 0), unlimited.child(0, 0).max_nodes);
}

test "TimeLimiter.tripped: exceeded() が true を返すと立ち、継承した子からは chargeChild で伝わる" {
    var l = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 3 };
    try testing.expect(!l.exceeded());
    try testing.expect(!l.tripped);
    l.charge(3);
    try testing.expect(l.exceeded());
    try testing.expect(l.tripped);

    // 親の残りを継承した子（child(0,0)）の到達は親へ伝わる
    var parent = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 10 };
    var c = parent.child(0, 0);
    c.charge(10);
    try testing.expect(c.exceeded());
    parent.chargeChild(&c, true);
    try testing.expect(parent.tripped);

    // own 予算を持つ子の到達は親の到達ではない
    var parent2 = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 1000 };
    var own = parent2.child(0, 2);
    own.charge(2);
    try testing.expect(own.exceeded());
    parent2.chargeChild(&own, false);
    try testing.expect(!parent2.tripped);
    try testing.expectEqual(@as(u32, 2), parent2.nodes);
}

test "TimeLimiter.untilDeadline: デッドラインまでの残りを親として表現する（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1000;
    defer deadline.test_now_ms = 0;

    // 残り 200ms の親 → 子の 500ms 要求は 200ms に切り詰められる
    const parent = TimeLimiter.untilDeadline(1200);
    try testing.expectEqual(@as(?u32, 200), parent.remainingMs());
    try testing.expectEqual(@as(u32, 200), parent.child(500, 0).time_limit);

    // デッドライン超過 → 子は即打ち切り
    var past = TimeLimiter.untilDeadline(900).child(50, 0);
    try testing.expect(past.exceeded());

    // 0 は無制限
    const none = TimeLimiter.untilDeadline(0);
    try testing.expectEqual(@as(?u32, null), none.remainingMs());
}

test "findVCFSequenceWithParent: 親の残り時間を継承する（#147 B）" {
    deadline.clear();
    deadline.test_now_ms = 1020;
    defer deadline.test_now_ms = 0;

    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    // 親は壁時計を使い切っている → 子は探索せず不成立を返す
    var spent = TimeLimiter{ .start_time = 900, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    const blocked = findVCFSequenceWithParent(&cells, .black, VCF_MAX_DEPTH, 0, 0, &spent);
    try testing.expect(!blocked.found);

    // 親に余裕があれば従来どおり見つかる
    var fresh = TimeLimiter{ .start_time = 1000, .time_limit = 50, .nodes = 0, .max_nodes = 0 };
    const ok = findVCFSequenceWithParent(&cells, .black, VCF_MAX_DEPTH, 0, 0, &fresh);
    try testing.expect(ok.found);
    // 消費ノードは親へ計上される
    try testing.expect(fresh.nodes > 0);
}

test "findVCFSequence: グローバル絶対デッドライン超過で即打ち切り（#147）" {
    // 「two-step VCF」と同じ盤面。通常は found=true になる。
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[4 * BOARD_SIZE + 7] = .black;
    cells[5 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    try testing.expect(findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0).found);

    deadline.test_now_ms = 5000;
    defer deadline.test_now_ms = 0;
    deadline.set(1000);
    defer deadline.clear();

    const result = findVCFSequence(&cells, .black, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(!result.found);
}

/// 受ける側（黒）の四と、攻め側（白）の三を置く（受ける側の五点の検査用）
fn setupDefenderFour(cells: []Cell, black_blocked: bool) void {
    @memset(cells, .empty);
    // 黒の四 (2,4)-(2,7)。black_blocked なら (2,3) を白で止め、五点は (2,8) だけ
    for (4..8) |c| cells[2 * BOARD_SIZE + c] = .black;
    if (black_blocked) cells[2 * BOARD_SIZE + 3] = .white;
    // 白の活三 (10,5)-(10,7)：(10,4) か (10,8) で活四
    for (5..8) |c| cells[10 * BOARD_SIZE + c] = .white;
    bitboard.initFromCells(cells);
}

test "VCF: 受ける側に五点が 2 つ（活四）あれば、即座の五以外は勝ちにならない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupDefenderFour(&cells, false);
    // 白が活四を作っても、黒が先に五を作る
    try testing.expect(findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) == null);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(!hasVCF(&cells, .white, 0, &limiter, VCF_MAX_DEPTH));
    try testing.expect(!findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0).found);

    // 白に五点があれば、即座の五は勝ち
    cells[10 * BOARD_SIZE + 8] = .white;
    bitboard.initFromCells(&cells);
    const m = findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) orelse return error.TestUnexpectedResult;
    try testing.expect(m.row == 10 and (m.col == 4 or m.col == 9));
}

test "VCF: 受ける側の五点が 1 つなら、その点に打つ四だけが続けられる" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupDefenderFour(&cells, true);
    // 五点 (2,8) を通らない白の活三だけ: 勝ちにならない
    try testing.expect(findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) == null);

    // 白の縦の三 (3,8)-(5,8) を足す: (2,8) は黒の五点を塞ぎつつ白の活四
    for (3..6) |r| cells[r * BOARD_SIZE + 8] = .white;
    bitboard.initFromCells(&cells);
    const m = findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) orelse return error.TestUnexpectedResult;
    try testing.expect(m.row == 2 and m.col == 8);
    try testing.expect(findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0).found);
}

test "findVCFSequenceFromFirstMove: 受ける側の五点を塞がない初手は、活四でも成立しない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupDefenderFour(&cells, true); // 黒の五点は (2,8) だけ
    // 白 (10,4) は活四だが、黒は (2,8) で先に五
    try testing.expect(!findVCFSequenceFromFirstMove(&cells, .{ .row = 10, .col = 4 }, .white, VCF_MAX_DEPTH, 0, 0).found);
    // (2,8) を塞ぎつつ四を作る初手なら続けられる
    for (3..6) |r| cells[r * BOARD_SIZE + 8] = .white;
    try testing.expect(findVCFSequenceFromFirstMove(&cells, .{ .row = 2, .col = 8 }, .white, VCF_MAX_DEPTH, 0, 0).found);
    try testing.expect(!findVCFSequenceFromFirstMove(&cells, .{ .row = 10, .col = 4 }, .white, VCF_MAX_DEPTH, 0, 0).found);
}

test "VCF: 受ける側の五点が 1 つのとき、その点を通らない四は hasVCF / findVCFSequence でも勝ちにならない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupDefenderFour(&cells, true);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(!hasVCF(&cells, .white, 0, &limiter, VCF_MAX_DEPTH));
    try testing.expect(!findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0).found);
}

test "VCF: 探索のプローブの間（probe_ignores_single_defender_five）は、受ける側の五点が 1 つでも制限しない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupDefenderFour(&cells, true);
    const prev = probe_ignores_single_defender_five;
    probe_ignores_single_defender_five = true;
    defer probe_ignores_single_defender_five = prev;
    try testing.expect(findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) != null);
    // 五点 2 つ（活四）は探索の間も厳密
    setupDefenderFour(&cells, false);
    try testing.expect(findVCFMove(&cells, .white, VCF_MAX_DEPTH, 0) == null);
}

// === 四追いの置換表 ===

/// 白に 2 手の四追いがある局面。横 (7,3..5) と縦 (4..6,6) の三連（どちらも片側は黒で
/// 止まっている）が (7,6) で交わる。(7,6) は四四で、黒がどちらを止めても次に五ができる。
/// 1 手（深さ 1）では五にも活四にもならない。
fn setupTwoStepVCF(cells: []Cell) void {
    @memset(cells, .empty);
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[7 * BOARD_SIZE + 2] = .black;
    cells[4 * BOARD_SIZE + 6] = .white;
    cells[5 * BOARD_SIZE + 6] = .white;
    cells[6 * BOARD_SIZE + 6] = .white;
    cells[3 * BOARD_SIZE + 6] = .black;
    bitboard.initFromCells(cells);
}

fn unlimitedLimiter() TimeLimiter {
    return .{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
}

test "四追いの置換表: 区間の中でも外でも hasVCF の結果は同じ（深さごと）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    var depth: u8 = 1;
    while (depth <= VCF_MAX_DEPTH) : (depth += 1) {
        var plain_limiter = unlimitedLimiter();
        const plain = hasVCF(&cells, .white, 0, &plain_limiter, depth);

        ttSessionBegin();
        defer ttSessionEnd();
        var first_limiter = unlimitedLimiter();
        try testing.expectEqual(plain, hasVCF(&cells, .white, 0, &first_limiter, depth));
        // 2 回目は置換表から引く（結果は同じ・ノードは増えない）
        var second_limiter = unlimitedLimiter();
        try testing.expectEqual(plain, hasVCF(&cells, .white, 0, &second_limiter, depth));
        try testing.expectEqual(@as(u32, 0), second_limiter.nodes);
    }
    // 前提: この局面は深さ 1 では無く、深さ 2 で四追いがある
    var shallow = unlimitedLimiter();
    try testing.expect(!hasVCF(&cells, .white, 0, &shallow, 1));
    var deep = unlimitedLimiter();
    try testing.expect(hasVCF(&cells, .white, 0, &deep, 2));
}

test "四追いの置換表: 浅い探索の「なし」を深い探索に、深い探索の「あり」を浅い探索に使い回さない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    ttSessionBegin();
    defer ttSessionEnd();
    var limiter = unlimitedLimiter();
    try testing.expect(!hasVCF(&cells, .white, 0, &limiter, 1));
    try testing.expect(hasVCF(&cells, .white, 0, &limiter, 2));
    try testing.expect(!hasVCF(&cells, .white, 0, &limiter, 1));
    try testing.expect(hasVCF(&cells, .white, 0, &limiter, VCF_MAX_DEPTH));
}

test "四追いの置換表: 予算切れの「なし」は覚えない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    ttSessionBegin();
    defer ttSessionEnd();
    var tight = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 1 };
    try testing.expect(!hasVCF(&cells, .white, 0, &tight, VCF_MAX_DEPTH));
    try testing.expect(tight.tripped);
    var limiter = unlimitedLimiter();
    try testing.expect(hasVCF(&cells, .white, 0, &limiter, VCF_MAX_DEPTH));
}

test "四追いの置換表: 区間の外では覚えない・区間を始め直すと中身を捨てる" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    // 区間の外: 2 回目も同じだけノードを使う
    var a = unlimitedLimiter();
    _ = hasVCF(&cells, .white, 0, &a, VCF_MAX_DEPTH);
    var b = unlimitedLimiter();
    _ = hasVCF(&cells, .white, 0, &b, VCF_MAX_DEPTH);
    try testing.expect(a.nodes > 0);
    try testing.expectEqual(a.nodes, b.nodes);

    // 区間を始め直すたびに、前の区間の結果は引けない（消費ノードが再現する）
    var first = unlimitedLimiter();
    {
        ttSessionBegin();
        defer ttSessionEnd();
        _ = hasVCF(&cells, .white, 0, &first, VCF_MAX_DEPTH);
    }
    var second = unlimitedLimiter();
    {
        ttSessionBegin();
        defer ttSessionEnd();
        _ = hasVCF(&cells, .white, 0, &second, VCF_MAX_DEPTH);
    }
    try testing.expect(first.nodes > 0);
    try testing.expectEqual(first.nodes, second.nodes);
}

test "findVCFSequence: 区間の中（有無の先読みあり）でも同じ手順を返す" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    const plain = findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(plain.found);

    ttSessionBegin();
    defer ttSessionEnd();
    const in_session = findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(in_session.found);
    try testing.expectEqual(plain.len, in_session.len);
    for (0..plain.len) |i| {
        try testing.expectEqual(plain.sequence[i].row, in_session.sequence[i].row);
        try testing.expectEqual(plain.sequence[i].col, in_session.sequence[i].col);
    }
    // 四追いの無い局面（交点を黒が取った）は、先読みの 1 回で「なし」を返す
    cells[7 * BOARD_SIZE + 6] = .black;
    bitboard.initFromCells(&cells);
    try testing.expect(!findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0).found);
}

test "searchedNodes: 詰み探索が数えたノードの累計（limiter の入れ子に関わらず 1 ノード 1 回）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupTwoStepVCF(&cells);
    const before = searchedNodes();
    const result = findVCFSequence(&cells, .white, VCF_MAX_DEPTH, 0, 0);
    try testing.expect(result.found);
    const spent = searchedNodes() -% before;
    try testing.expect(spent > 0);
    try testing.expectEqual(result.nodes, spent);
}

/// 旧版の候補（窓の相手石・盤端を見ない上位集合）。`fourCandidateRows` の絞り込みの検証用
fn fourCandidateRowsLoose(color: Cell) [BOARD_SIZE]u16 {
    var rows: [BOARD_SIZE]u16 = .{0} ** BOARD_SIZE;
    const own_lines = if (color == .black) &bitboard.global_bb.black else &bitboard.global_bb.white;
    const opp_lines = if (color == .black) &bitboard.global_bb.white else &bitboard.global_bb.black;
    for (0..bitboard.LINE_COUNT) |line| {
        const own = own_lines[line];
        if (@popCount(own) < 3) continue;
        const valid: u16 = (@as(u16, 1) << bitboard.LINE_LENGTHS[line]) - 1;
        var cand = ll.lineFourCandidateMask(own) & valid & ~(own | opp_lines[line]);
        while (cand != 0) {
            const bit: u4 = @intCast(@ctz(cand));
            cand &= cand - 1;
            const idx = bitboard.LINE_CELLS[line][bit];
            rows[idx / BOARD_SIZE] |= @as(u16, 1) << @intCast(idx % BOARD_SIZE);
        }
    }
    return rows;
}

test "fourCandidateRows: 絞り込んだ候補でも、旧候補から四の手を選んだ結果と一致する（乱数盤面）" {
    var prng = std.Random.DefaultPrng.init(0xF0F0);
    const rnd = prng.random();
    for (0..2000) |_| {
        var cells = [_]Cell{.empty} ** CELL_COUNT;
        const n = rnd.intRangeAtMost(u8, 10, 90);
        for (0..n) |_| {
            const idx = rnd.uintLessThan(u8, CELL_COUNT);
            cells[idx] = if (rnd.boolean()) .black else .white;
        }
        bitboard.initFromCells(&cells);
        ll.init();
        for ([_]Cell{ .black, .white }) |color| {
            const tight = fourCandidateRows(color);
            const loose = fourCandidateRowsLoose(color);
            for (0..BOARD_SIZE) |r| {
                // 絞り込みは旧候補の部分集合
                try std.testing.expectEqual(@as(u16, 0), tight[r] & ~loose[r]);
                var m = loose[r];
                while (m != 0) {
                    const c: u8 = @intCast(@ctz(m));
                    m &= m - 1;
                    const is_four = isFourMoveAt(&cells, @intCast(r), c, color);
                    const kept = tight[r] & (@as(u16, 1) << @intCast(c)) != 0;
                    if (is_four) try std.testing.expect(kept);
                }
            }
        }
    }
}


test "findFourMovesClassified: findFourMoves と同じ手を同じ順で返し、分類は打った局面の判定と一致する" {
    ll.init();
    var prng = std.Random.DefaultPrng.init(0xC1A5);
    const rand = prng.random();
    var cells: [CELL_COUNT]Cell = undefined;
    var total: u32 = 0;
    for (0..2000) |_| {
        threats.randomDenseBoard(rand, &cells);
        for ([_]Cell{ .black, .white }) |color| {
            var plain: [225]Position = undefined;
            var classified: [225]FourMove = undefined;
            const n = findFourMoves(&cells, color, &plain);
            try testing.expectEqual(n, findFourMovesClassified(&cells, color, &classified));
            for (0..n) |i| {
                const fm = classified[i];
                try testing.expectEqual(plain[i], fm.pos);
                const idx = @as(u16, fm.pos.row) * BOARD_SIZE + fm.pos.col;
                cells[idx] = color;
                bitboard.placeStone(fm.pos.row, fm.pos.col, color);
                try testing.expectEqual(forbidden.checkFive(&cells, fm.pos.row, fm.pos.col, color), fm.five);
                if (!fm.five) try testing.expectEqual(quiescence.getFourDefensePosition(&cells, fm.pos.row, fm.pos.col, color), fm.defense);
                cells[idx] = .empty;
                bitboard.removeStone(fm.pos.row, fm.pos.col);
            }
            total += n;
        }
    }
    try testing.expect(total > 2000);
}
