/// VCT（Victory by Continuous Threats）探索
///
/// 四と活三を含む脅威手を連続して打つことで勝利する手順を探索する。
/// VCFより広い脅威（活三を含む）を扱う。
/// TS版 vct.ts + vctHelpers.ts + threatMoves.ts + threatPatterns.ts に対応
const bitboard = @import("bitboard.zig");
const board_mod = @import("board.zig");
const deadline = @import("deadline.zig");
const evaluate = @import("evaluate.zig");
const forbidden = @import("forbidden.zig");
const ft = @import("forced_win_tree.zig");
const jp = @import("jump_patterns.zig");
const ll = @import("line_lookup.zig");
const patterns = @import("patterns.zig");
const quiescence = @import("quiescence.zig");
const scores = @import("scores.zig");
const threats = @import("threats.zig");
const vcf_mod = @import("vcf.zig");
const zobrist = @import("zobrist.zig");
const std = @import("std");

const Cell = board_mod.Cell;
const BOARD_SIZE = board_mod.BOARD_SIZE;
const CELL_COUNT = board_mod.CELL_COUNT;
const DIRECTIONS = board_mod.DIRECTIONS;
const Position = threats.Position;
const PositionList = threats.PositionList;
const TimeLimiter = vcf_mod.TimeLimiter;

/// VCT探索の最大深度
pub const VCT_MAX_DEPTH: u8 = 5;

/// VCT探索の時間制限（ミリ秒）
pub const VCT_TIME_LIMIT: u32 = 300;

/// 事前探索 VCT のノード予算（決定的モード。時間モードでは `VCT_TIME_LIMIT` のみ）
///
/// 設計メモ docs/plans/bench-fixed-nodes-2026-09-06.md §2.1。時間定数の隣に置く
/// （較正で片方だけ直す事故を防ぐ）。§7.13 で較正済み（2026-09-07）: 時間モードの
/// 事前探索 p90 40k に合わせ 20k → 40k に引き上げ（親予算 80k の半分）。
pub const VCT_PRE_NODES_DETERMINISTIC: u32 = 40_000;

/// 相手の活三/ミセ手を止める三から入る追い詰め（根）のノード予算
///
/// 詰みの無い局面で予算を使い切らないための別枠。反撃の四の読み直し
/// （`blockingThreeSurvivesCounterFours`）もこの中で回す。ベンチ対局の局面で、
/// Rapfi が詰みと認めた止める三の詰みの約 8 割がこの予算内に収まる
/// （設計メモ docs/plans/vct-blocking-three-2026-12-10.md）。
pub const BLOCKING_THREE_ROOT_MAX_NODES: u32 = 150_000;

/// 止める三からの探索の予算（`BLOCKING_THREE_ROOT_MAX_NODES` の別枠）
///
/// 親にノード上限があり、残りが別枠以下なら親の残りをそのまま継承する
/// （`TimeLimiter.child` はノードの min を取らないため。プローブの 3000 ノードなどを超えない）。
/// 壁時計は `child` が親の残りで頭打ちにする。
const BlockingThreeBudget = struct {
    limiter: TimeLimiter,
    inherited: bool,

    fn init(parent: *const TimeLimiter) BlockingThreeBudget {
        const inherited = parent.max_nodes != 0 and parent.remainingNodes() <= BLOCKING_THREE_ROOT_MAX_NODES;
        return .{
            .limiter = parent.child(0, if (inherited) 0 else BLOCKING_THREE_ROOT_MAX_NODES),
            .inherited = inherited,
        };
    }

    /// 消費を親へ計上する。別枠の上限で止まったのは「従来どおりなし」なので親へ伝えないが、
    /// 時間・デッドラインで止まったなら親の打ち切り（`tripped`）として伝える
    /// （プローブのキャッシュ・判定保留が「時間で打ち切られた」を見分けられるように）。
    fn settle(self: *const BlockingThreeBudget, parent: *TimeLimiter) void {
        if (self.inherited) {
            parent.chargeChild(&self.limiter, true);
            return;
        }
        parent.charge(self.limiter.nodes);
        const hit_own_cap = self.limiter.nodes >= self.limiter.max_nodes;
        if (self.limiter.tripped and !hit_own_cap) parent.tripped = true;
    }
};

/// ct=three 時のVCF深度上限
const CT_THREE_VCF_MAX_DEPTH: u8 = 6;

// =============================================================================
// 脅威分類（TS版 threatMoves.ts の classifyThreat に対応）
// =============================================================================

pub const ThreatClassification = struct {
    creates_four: bool,
    creates_open_three: bool,
};

/// 指定位置に石を置くと四/活三ができるかを1パスで判定
/// 石は配置済み前提
pub fn classifyThreat(cells: []const Cell, row: u8, col: u8, color: Cell) ThreatClassification {
    var has_four = false;
    var has_open_three = false;

    for (0..4) |i| {
        const result = ll.queryPatternByCell(row, col, i, color);

        // 四（連続四・跳び四とも `threats.isFourInDirection` に一本化・issue #124）。
        // 「あと 1 手で五にできる点がその方向にある」が四の定義であり、
        // 受け点（`collectLineFivePoints`）と同一基準になる。
        if (!has_four and threats.isFourInDirectionWithPattern(cells, row, col, i, color, result)) {
            has_four = true;
        }

        // 連続活三
        // 夏止め済み（両外側ブロックで活四にできない三）は脅威でないため除外。
        // 受け点の基準（getOpenThreeDefensePositions: 空リスト=夏止め済み）と揃え、
        // 「受けが要る三＝本物の脅威」で意味を一致させる（SSoT）。
        if (!has_open_three and result.count == 3 and result.end1 == 0 and result.end2 == 0) {
            const open_three_def = threats.getOpenThreeDefensePositions(cells, row, col, DIRECTIONS[i].dr, DIRECTIONS[i].dc, color);
            has_open_three = open_three_def.len > 0;
        }

        // 跳び三
        if (!has_open_three and result.count != 3 and result.has_jump_three) {
            has_open_three = true;
        }

        if (has_four and has_open_three) break;
    }

    return .{ .creates_four = has_four, .creates_open_three = has_open_three };
}

/// 活三ができるかチェック（石配置済み前提）
pub fn createsOpenThree(cells: []const Cell, row: u8, col: u8, color: Cell) bool {
    _ = cells;
    for (0..4) |i| {
        const result = ll.queryPatternByCell(row, col, i, color);

        // 連続活三
        if (result.count == 3 and result.end1 == 0 and result.end2 == 0) {
            return true;
        }

        // 跳び三
        if (result.count != 3 and result.has_jump_three) {
            return true;
        }
    }
    return false;
}

// issue #130: `isThreat`（= `classifyThreat` の四 or 活三）は削除した。
// 唯一の用途が `getThreatDefensePositions` の `len == 0` を「防御不可」と
// 「そもそも脅威でない」に切り分けるガードで、その分岐は戻り値の 3 値化
// （`ThreatDefense`）に吸収されたため、呼び出し元がゼロになった。
// 脅威の有無が要るなら `classifyThreat` を直接使うこと。

// =============================================================================
// hasOpenThree（TS版 vctHelpers.ts に対応）
// =============================================================================

/// 指定色が活三を持っているかチェック
///
/// 注: `isValidConsecutiveThree`（黒のウソ三除外）が仮置きのため cells は非 const。
/// 呼び出し前後で内容は変わらない。
pub fn hasOpenThree(cells: []Cell, color: Cell) bool {
    for (0..BOARD_SIZE) |r_usize| {
        const row: u8 = @intCast(r_usize);
        for (0..BOARD_SIZE) |c_usize| {
            const col: u8 = @intCast(c_usize);
            if (cellAt(cells, @intCast(row), @intCast(col)) != color) continue;

            for (0..4) |i| {
                const result = ll.queryPatternByCell(row, col, i, color);

                // 連続活三（本物の四の一部は除外＝より強い脅威として別扱い）
                //
                // issue #121: 除外条件に LUT の `has_jump_four` をそのまま使うと、
                // 窓（中心 ±4）の外の自石でギャップ埋めが長連になる黒の形まで四扱いされ、
                // 三の検出が握り潰されていた。四かどうかは盤面を見る
                // `threats.isFourInDirection`（五点の列挙）に委ねる。
                //
                // あわせて黒のウソの三（達四にできない三）も除外する。偽の四が外れた分、
                // 「四でも三でもない」形が活三として流入してしまうため。
                // TS `vctHelpers.isConsecutiveOpenThree` と同じガード。
                if (result.count == 3 and result.end1 == 0 and result.end2 == 0) {
                    if (!threats.isFourInDirectionWithPattern(cells, row, col, i, color, result) and
                        (color != .black or
                            patterns.isValidConsecutiveThree(cells, row, col, jp.DIRECTION_INDICES[i], color)))
                    {
                        return true;
                    }
                }

                // 跳び三（黒はウソの三を除外）
                if (result.count != 3 and result.has_jump_three and
                    (color != .black or
                        patterns.isValidJumpThree(cells, row, col, jp.DIRECTION_INDICES[i], color)))
                {
                    return true;
                }
            }
        }
    }
    return false;
}

// =============================================================================
// hasFourThreeAvailable（TS版 vctHelpers.ts に対応）
// =============================================================================

/// 指定色がミセ手（1手で四三を作れる手）を持っているかチェック
pub fn hasFourThreeAvailable(cells: []Cell, color: Cell) bool {
    const near_mask = threats.computeNearMask(threats.computeOccupiedRows(cells), 2);
    for (0..BOARD_SIZE) |r_usize| {
        const row: u8 = @intCast(r_usize);
        for (0..BOARD_SIZE) |c_usize| {
            const col: u8 = @intCast(c_usize);
            const idx = @as(u16, row) * BOARD_SIZE + col;
            if (cells[idx] != .empty) continue;
            if (!threats.isNearFromMask(near_mask, row, col)) continue;

            // 先に四三判定 → 成立した点だけ禁手確認（意味論は同値、黒での全空点
            // checkForbiddenMove を避けて 16〜22µs → 数µs に短縮）
            if (!evaluate.createsFourThree(cells, row, col, color)) continue;

            if (color == .black) {
                const fr = forbidden.checkForbiddenMove(cells, row, col);
                if (fr != .none) continue;
            }

            return true;
        }
    }
    return false;
}

// =============================================================================
// opponentBlocksThreePursuit
// =============================================================================

/// 相手が「三の追いを許さない脅威」（活三 or 1手四三＝ミセ手）を持つか
///
/// これが真なら、攻撃側の次の一手は四/五でなければならない。三で追っても
/// 相手は受けずに活四・四三を先行させられるため、手順が崩壊する。
/// 安いほうの hasOpenThree を先に評価して短絡する。
pub fn opponentBlocksThreePursuit(cells: []Cell, opponent: Cell) bool {
    return hasOpenThree(cells, opponent) or hasFourThreeAvailable(cells, opponent);
}

/// 相手 VCF プローブを実行するノード深さの上限（issue #118）
///
/// 全ノードで hasVCF を回すとコストが跳ねるため、根に近いノードだけに限定する。
/// 深いノードは「相手の受け手が四を作る」ケースを checkDefenseCounterThreat が
/// `.four` で拾うため、取りこぼしは「受け手の静かな石が別筋の四追いの起点になる」
/// ケースに限られる。
///
/// **実効カバレッジ**: `findVCTSequenceRecursive` は depth 0 をエントリの
/// フル深度チェックに任せるので、実際にプローブが走るのは**再帰深さ 1 の 1 層だけ**。
/// `hasVCT` はエントリガードを持たない公開 API なので depth 0 でも走る。
/// また反復深化（対局 4 回・振り返り 5 回）のイテレーション数が総コストに乗る。
const OPPONENT_VCF_PROBE_MAX_NODE_DEPTH: u8 = 1;

/// 相手 VCF プローブの探索深度上限（VCF_MAX_DEPTH=8 に対し浅く打ち切る）
const OPPONENT_VCF_PROBE_DEPTH: u8 = 4;

/// 相手 VCF プローブのノード数上限（コストが跳ねないための保険）
const OPPONENT_VCF_PROBE_MAX_NODES: u32 = 1000;

/// `opponentBlocksThreePursuit` にノード深さ依存の「浅い相手 VCF」を足した版（issue #118）
///
/// 相手が VCF（四追いの強制勝ち）を持つなら、攻撃側の三は必ず先に潰される
/// ＝三で追ってはいけない。意味論は #116 と同じ「三の攻め手のみ不可、四は継続」。
/// ただし hasVCF は活三/ミセ手判定よりずっと重いので、
/// - ノード深さ `OPPONENT_VCF_PROBE_MAX_NODE_DEPTH` 以下
/// - 深度 `OPPONENT_VCF_PROBE_DEPTH` / ノード数 `OPPONENT_VCF_PROBE_MAX_NODES` で打ち切り
/// - 三の攻め手に入る直前の遅延評価（呼び出し側）
/// の3重の制限をかける。安い述語を先に評価して短絡する。
///
/// プローブは呼び出し元 `limiter` の残り時間を継承し（`TimeLimiter.child` が SSoT。
/// issue #147 B）、消費ノードは呼び出し元へ加算する（#119 の部分払い）。
fn opponentBlocksThreePursuitWithShallowVCF(
    cells: []Cell,
    opponent: Cell,
    node_depth: u8,
    limiter: *TimeLimiter,
) bool {
    return classifyOpponentThreat(cells, opponent, .{ .shallow = node_depth }, limiter) != .none;
}

/// 相手の脅威の判定の強さ（「三で追ってよいか」の判定で使う）
///
/// - `cheap`: 活三・ミセ手だけを見る
/// - `shallow`: 加えて、ノード深さ（ペイロード）が `OPPONENT_VCF_PROBE_MAX_NODE_DEPTH`
///   以下なら浅い VCF を見る（issue #118）
/// - `root`: 加えて、フル深度の VCF を見る（探索の入口用）
/// - `capped`: 加えて、ノード上限（ペイロード）付きのフル深度 VCF を見る（手順検証用）
pub const ThreatCheck = union(enum) {
    cheap,
    shallow: u8,
    root,
    capped: u32,
};

/// 相手の脅威の分類
///
/// - `none`: 三で追ってよい
/// - `three_or_mise`: 相手に活三かミセ手がある。三はそれを止める手に限る
///   （VCF は分類せず、三を置いた後に `threeMoveClearsThreat` が見る）
/// - `vcf`: 活三・ミセ手はないが VCF がある。三では追えない（四のみ）
pub const OpponentThreat = enum { none, three_or_mise, vcf };

/// 相手の VCF を強さに応じて調べる
///
/// 予算切れで判定できなかった場合は `null`（呼び出し側が保守側に倒す）。
fn opponentVCFByStrength(cells: []Cell, opponent: Cell, strength: ThreatCheck, limiter: *TimeLimiter) ?bool {
    switch (strength) {
        .cheap => return false,
        .shallow => |node_depth| {
            if (node_depth > OPPONENT_VCF_PROBE_MAX_NODE_DEPTH) return false;
            var probe_limiter = limiter.child(0, OPPONENT_VCF_PROBE_MAX_NODES);
            const found = vcf_mod.hasVCF(cells, opponent, 0, &probe_limiter, OPPONENT_VCF_PROBE_DEPTH);
            limiter.charge(probe_limiter.nodes);
            if (found) return true;
            return if (probe_limiter.tripped) null else false;
        },
        .root => {
            var child = limiter.child(0, 0);
            const found = vcf_mod.hasVCF(cells, opponent, 0, &child, vcf_mod.VCF_MAX_DEPTH);
            limiter.chargeChild(&child, true);
            if (found) return true;
            return if (child.tripped) null else false;
        },
        .capped => |max_nodes| {
            var child = limiter.child(0, max_nodes);
            const found = vcf_mod.hasVCF(cells, opponent, 0, &child, vcf_mod.VCF_MAX_DEPTH);
            limiter.charge(child.nodes);
            if (found) return true;
            return if (child.tripped) null else false;
        },
    }
}

/// 相手の脅威を3値で分類する（三の攻め手に入る直前に呼ぶ）
///
/// 活三・ミセ手があれば VCF は見ずに `three_or_mise` を返す（三ごとの判定で見る）。
/// 着手前の判定なので、予算切れの VCF は従来どおり「なし」扱い。
pub fn classifyOpponentThreat(cells: []Cell, opponent: Cell, strength: ThreatCheck, limiter: *TimeLimiter) OpponentThreat {
    if (opponentBlocksThreePursuit(cells, opponent)) return .three_or_mise;
    const vcf_found = opponentVCFByStrength(cells, opponent, strength, limiter) orelse false;
    return if (vcf_found) .vcf else .none;
}

/// 三の攻め手 `move` を置いた後、相手の脅威（活三・ミセ手・強さに応じた VCF）が消えるか
///
/// 相手の活三・ミセ手を止めながら作る三（例: 白の E6 F6 G6 を止める黒 H6）を
/// 追い詰めの手として認めるための判定。`classifyOpponentThreat` が `three_or_mise` の
/// ときだけ呼ぶ。VCF が予算切れで判定できなければ「消えない」（偽の追い詰めを防ぐ）。
///
/// 攻め側が黒でも着手後の VCF は省かない。黒石が増えると黒の禁手点が生じ、
/// 白の四追い（止め点が禁手）が新たに成立しうるため。
///
/// 事前条件: `move` が三を作る手であることは呼び出し側が保証する（この関数は見ない）。
pub fn threeMoveClearsThreat(cells: []Cell, color: Cell, move: Position, strength: ThreatCheck, limiter: *TimeLimiter) bool {
    const opponent = color.opposite();
    const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
    if (cells[idx] != .empty) return false;
    cells[idx] = color;
    bitboard.placeStone(move.row, move.col, color);
    defer {
        cells[idx] = .empty;
        bitboard.removeStone(move.row, move.col);
    }
    if (opponentBlocksThreePursuit(cells, opponent)) return false;
    const vcf_found = opponentVCFByStrength(cells, opponent, strength, limiter) orelse return false;
    return !vcf_found;
}

// =============================================================================
// findThreatMoves（TS版 vctHelpers.ts に対応）
// =============================================================================

/// findThreatMovesCounted の結果（四の本数と総数）
pub const ThreatMoveCounts = struct {
    /// 列挙された脅威手の総数
    total: u16,
    /// うち四を作る手の本数。buf の先頭 four_count 個が四、残りが活三。
    four_count: u16,
};

/// 脅威（四・活三）を作れる位置を列挙（四を優先）
pub fn findThreatMoves(cells: []Cell, color: Cell, buf: *[225]Position) u16 {
    return findThreatMovesCounted(cells, color, buf).total;
}

/// findThreatMoves の四/活三の内訳付き版
///
/// buf は「四 → 活三」の順に詰められる。四の本数を返すことで、呼び出し側は
/// 「三の攻め手に入る直前」を検出できる（opponentBlocksThreePursuit の遅延評価用）。
pub fn findThreatMovesCounted(cells: []Cell, color: Cell, buf: *[225]Position) ThreatMoveCounts {
    var four_count: u16 = 0;
    var three_count: u16 = 0;
    // 四は前から、活三は後ろから格納
    var three_buf: [225]Position = undefined;
    const near_mask = threats.computeNearMask(threats.computeOccupiedRows(cells), 2);

    for (0..BOARD_SIZE) |r_usize| {
        const r: u8 = @intCast(r_usize);
        for (0..BOARD_SIZE) |c_usize| {
            const c: u8 = @intCast(c_usize);
            const idx = @as(u16, r) * BOARD_SIZE + c;
            if (cells[idx] != .empty) continue;
            if (!threats.isNearFromMask(near_mask, r, c)) continue;

            // インプレースで仮配置（bitboard も同期）
            cells[idx] = color;
            bitboard.placeStone(r, c, color);

            // 五連が作れる場合は最優先
            if (forbidden.checkFive(cells, r, c, color)) {
                cells[idx] = .empty;
                bitboard.removeStone(r, c);
                buf[four_count] = .{ .row = r, .col = c };
                four_count += 1;
                continue;
            }

            // 四と活三を1パスで判定
            const threat = classifyThreat(cells, r, c, color);
            // 黒の三だけの手は、達四の点に打てる（禁手でない）三があるときだけ攻め手にする。
            // ウソの三（達四の点が長連・禁手で四にしかならない三）は白に受ける義務がない。
            const fake_three = color == .black and !threat.creates_four and threat.creates_open_three and
                !threatIsLive(cells, .{ .row = r, .col = c }, color);
            cells[idx] = .empty;
            bitboard.removeStone(r, c);

            if (!threat.creates_four and !threat.creates_open_three) continue;
            if (fake_three) continue;

            // 禁手チェック
            if (color == .black) {
                const fr = forbidden.checkForbiddenMove(cells, r, c);
                if (fr != .none) continue;
            }

            if (threat.creates_four) {
                buf[four_count] = .{ .row = r, .col = c };
                four_count += 1;
            } else {
                three_buf[three_count] = .{ .row = r, .col = c };
                three_count += 1;
            }
        }
    }

    // 活三を四の後ろに追加
    for (0..three_count) |i| {
        buf[four_count + i] = three_buf[i];
    }

    return .{ .total = four_count + three_count, .four_count = four_count };
}

// =============================================================================
// getThreatDefensePositions（TS版 vctHelpers.ts に対応）
// =============================================================================

// issue #134: `addJumpFourDefensePositions`（`collectLineFivePoints` の薄いラッパ）は
// 呼び出し元ゼロだったため削除した。四の分類・受け点は
// `threats.classifyFourInDirection`（SSoT）に一本化されている。

/// `getThreatDefensePositions` の結果（issue #130 で 3 値化）
///
/// 以前は `PositionList` を返し、`len == 0` が
/// 「防御不可（活四）＝攻撃側の勝ち」と「そもそも脅威ではない」の両方を意味していた。
/// 呼び出し側はいずれも `isThreat`（= `classifyThreat` 4 方向）を**もう一度**走らせて
/// 前者だけを勝ちに倒していたが、ガードを付け忘れると静かに偽 VCT になる形だった
/// （#124 のレビューで 2 箇所の付け忘れが見つかっている）。
///
/// 3 値にしたことで
/// - 呼び出し側は網羅 switch で `no_threat` を必ず明示的に扱う（勝ちにできない）
/// - `isThreat` の再計算が不要（脅威の有無は列挙の過程で分かっている）
///
/// `quiescence.FourDefense`（= `threats.FourClass`）の VCT 版にあたる。
pub const ThreatDefense = union(enum) {
    /// 四でも活三でもない ＝ そもそも脅威が成立していない。
    /// `isThreat(cells, row, col, color) == false` と同値。
    no_threat,
    /// 脅威はあるが 1 手では受からない（活四など）＝ 攻撃側の勝ち。
    unstoppable,
    /// 受け点（1 点以上）。
    positions: PositionList,
};

/// 脅威（四・活三・跳び三）に対する防御位置を列挙する
pub fn getThreatDefensePositions(cells: []const Cell, row: u8, col: u8, color: Cell) ThreatDefense {
    var defense_positions = PositionList.init();
    // 脅威（四 or 活三 or 跳び三）が成立したか。判定基準は `classifyThreat`（= `isThreat`）と
    // 同一（四: `classifyFourInDirection`、連続三: 受け点が 1 点以上、跳び三: LUT）。
    var has_threat = false;

    for (DIRECTIONS, 0..) |dir, i| {
        const result = ll.queryPatternByCell(row, col, i, color);

        // 四（連続四・跳び四）の受け点（issue #115 / #124 / #134）
        //
        // 分類は `threats.classifyFourInDirection`（四判定・受け点の SSoT）に委ねる。
        // 分類側（`classifyThreat` / `checkDefenseCounterThreat` = `isFourInDirection`）と
        // 同じ定義を見るので、「四と分類したのに受け 0 点」が構造的に起きない。
        //
        // - `.unstoppable`（五点 2 個以上）: 両方は塞げない＝活四 → 防御不可
        // - `.block`（五点 1 個）: 止め四。その 1 点が受け
        // - `.not_four`（五点 0 個）: この方向は四ではない（黒の長連にしかならない）
        //   → 四扱いをやめ、下の活三/跳び三ブランチで受けを広く列挙する
        //     （受けが広がる＝防御側に有利な健全側に倒す）
        //
        // 旧実装は連続四を端の開き（`isOverlineEnd`）で、跳び四を
        // 「最も近いギャップ 1 つ」（`isJumpFourOverline`）で見ており、
        // 同一ライン上に長連ギャップと本物の五点が併存すると四ブランチごと落ちて
        // 受け 0 点になっていた（#124 レビュー指摘）。
        var has_four = false;
        switch (threats.classifyFourInDirection(cells, row, col, i, color, result, null)) {
            // 活四 = 防御不可
            .unstoppable => return .unstoppable,
            .block => |p| {
                defense_positions.addUnique(p);
                has_four = true;
                has_threat = true;
            },
            .not_four => {},
        }

        // 活三をチェック（同方向に四がある場合は不要：四の防御が優先）
        // 両端＋夏止め位置を返す getOpenThreeDefensePositions を使用（getLineEnds は両端のみで不足）
        // 空リスト = 夏止め済み（活四にできない）＝ 脅威ではない、という基準は
        // `classifyThreat` / `checkDefenseCounterThreat` と共有している。
        if (!has_four and result.count == 3 and result.end1 == 0 and result.end2 == 0) {
            const open_three_def = threats.getOpenThreeDefensePositions(cells, row, col, dir.dr, dir.dc, color);
            if (open_three_def.len > 0) has_threat = true;
            for (0..open_three_def.len) |j| {
                defense_positions.addUnique(open_three_def.items[j]);
            }
        }

        // 跳び三をチェック
        if (result.count != 3 and result.has_jump_three) {
            has_threat = true;
            const jump_defense = threats.getJumpThreeDefensePositions(cells, row, col, dir.dr, dir.dc, color);
            for (0..jump_defense.len) |j| {
                defense_positions.addUnique(jump_defense.items[j]);
            }
        }
    }

    if (!has_threat) return .no_threat;
    // 「脅威はあるのに受け点が 1 つも出せない」ケースは、4 方向 × 88 ライン × 3 オフセット ×
    // 3^9 × 両色の全列挙で**到達不能**であることを確認済み（PR #139 レビュー）。
    // ここに到達したら跳び三の判定（LUT の `has_jump_three`）と受け列挙
    // （`getJumpThreeDefensePositions`）が食い違っているということなので、
    // 保守側（＝旧実装の `len == 0` + `isThreat` ガードと同じ「防御不可」）に倒す。
    if (defense_positions.len == 0) return .unstoppable;
    return .{ .positions = defense_positions };
}

// =============================================================================
// checkDefenseCounterThreat（TS版 threatPatterns.ts に対応）
// =============================================================================

pub const CounterThreat = enum {
    win,
    four,
    three,
    none,
};

/// 防御手のカウンター脅威をチェック
pub fn checkDefenseCounterThreat(cells: []const Cell, row: u8, col: u8, opponent_color: Cell) CounterThreat {
    // 五連チェック
    if (forbidden.checkFive(cells, row, col, opponent_color)) {
        return .win;
    }

    var has_three = false;
    for (0..4) |i| {
        const result = ll.queryPatternByCell(row, col, i, opponent_color);

        // 四（連続四・跳び四とも `threats.isFourInDirection` に一本化・issue #124）。
        // ここを `getFourDefensePosition` と同一基準にしておかないと、
        // 「.four と分類されたのに受け点が 0 個」という不整合が VCT の
        // 保守側フォールバックを踏み続ける。
        if (threats.isFourInDirectionWithPattern(cells, row, col, i, opponent_color, result)) {
            return .four;
        }

        // 連続活三
        // 夏止め済み（両外側ブロックで活四にできない三）は本物のカウンター脅威でないため除外。
        // 受け点の基準（getOpenThreeDefensePositions: 空リスト=夏止め済み）と揃える（classifyThreat と同基準）。
        if (!has_three and result.count == 3 and result.end1 == 0 and result.end2 == 0) {
            const open_three_def = threats.getOpenThreeDefensePositions(cells, row, col, DIRECTIONS[i].dr, DIRECTIONS[i].dc, opponent_color);
            has_three = open_three_def.len > 0;
        }

        // 跳び三
        if (!has_three and result.count != 3 and result.has_jump_three) {
            has_three = true;
        }
    }

    return if (has_three) .three else .none;
}

/// 相手の四の石 `four`（配置済み）を止める 1 点。盤上の相手の五点が 2 つ以上（活四・四四、
/// または別の四がすでにある）なら 1 手では止められないので null。`getFourDefensePosition` は
/// `four` を通る最初の四の止め点しか返さないため、五点の数を別に数える。
///
/// TS 側 `threatPatterns.ts` の `counterFourBlock` と同じ意味論（二重実装のため両方を直すこと）。
fn counterFourBlock(cells: []const Cell, four: Position, opponent: Cell) ?Position {
    const bp = quiescence.getFourDefensePosition(cells, four.row, four.col, opponent).blockPos() orelse return null;
    if (quiescence.countFivePoints(cells, opponent, 2) >= 2) return null;
    return bp;
}

/// ブロック石が攻撃継続に必要な脅威を持つか判定
fn blockHasThreat(ct: CounterThreat) bool {
    return ct != .none;
}

/// カウンター四をブロックした石で攻撃を継続できるか判定（issue #117）
///
/// 呼び出し元は `classifyBlock` だけ（issue #145 で分岐を集約した）。
/// TS 側 `src/logic/cpu/search/vctValidation.ts` の `blockThreatContinues` と
/// 同じ意味論（脅威系は二重実装。どちらかを変えたら必ず両方直すこと）。
///
/// `cells` はブロック石を配置済みの局面、`opponent` は受け手の色。
/// - `.none`: そもそも脅威なし → 継続不可
/// - `.win` / `.four`: 受けは強制 → 継続可（追加チェック不要＝コスト最小）
/// - `.three`: 受け手に受ける義務はない。受け手が活三/ミセ手、または（根に近い
///   ノードでは）VCF を持つなら、受け手はブロックの三を無視して達四・四三・
///   四追いを先行させられるので手順は崩壊する
///   （#116 の「三の攻め手のみ不可、四は継続」と同じ意味論。issue #118 の
///   浅い VCF プローブもここに掛かる＝`.three` のときだけなのでコストは小さい）。
fn blockThreatContinues(
    ct: CounterThreat,
    cells: []Cell,
    opponent: Cell,
    node_depth: u8,
    limiter: *TimeLimiter,
) bool {
    if (!blockHasThreat(ct)) return false;
    if (ct != .three) return true;
    return !opponentBlocksThreePursuitWithShallowVCF(cells, opponent, node_depth, limiter);
}

/// 攻め側がブロック点に実際に打てるか（issue #146）
///
/// 受け手のカウンター四をブロックする点は、攻め側が黒のとき禁手（三三 / 四四 / 長連）で
/// あり得る。そこには打てない＝相手の四を止められない＝その筋の VCT は不成立。
/// 受け手の防御点 `dp` 側は以前から `forbidden.checkForbiddenMove` を見ていたので、
/// この関数は攻め側の非対称を解消するもの。
///
/// 五連を作る点は禁手に優先して勝ちなので `checkFive` で先に許可する
/// （`minimax.zig` の遅延禁手判定と同じ順序）。
///
/// 長連になる点は従来 `checkDefenseCounterThreat` が `.none` を返すことで
/// **偶然**弾かれていた（長連方向は五として数えられない）。ここで明示的に弾く。
///
/// **ブロック石を置く前**（対象が空点のうち）に呼ぶこと。
/// `checkForbiddenMove` は空でないマスに対しては `.none` を返す。
///
/// 判定そのものは `forbidden.isPlayable`（「打てる点か」の SSoT）に委譲する。
/// 同じ述語を `move_gen` の候補生成と `quiescence`（issue #142）も使う。
fn blockIsPlayable(cells: []Cell, bp: Position, color: Cell) bool {
    return forbidden.isPlayable(cells, bp.row, bp.col, color);
}

/// カウンター四をブロックしたあとの分岐（issue #145）
pub const BlockOutcome = enum {
    /// ブロックできない（禁手 / 脅威なし / 三しか作らず受け手に反撃がある /
    /// 三が禁手込みで死んでいるか、受け手の反撃の四で消える）＝この筋は不成立
    stop,
    /// ブロック石が五連 → その場で勝ち。受けの列挙に進まない（issue #140）
    win_now,
    /// 受け（`processBlockDefenses` / `processBlockDefensesSeq`）の列挙に進む
    continue_search,
};

/// カウンター四をブロックしたあとの分岐を 1 箇所に集約する（issue #145）
///
/// `block_ct` を計算していた 4 箇所（`evaluateCounterThreat` / `findVCTSequenceRecursive` /
/// `buildBlockDefSubSequence` / `findVCTSequenceFromFirstMove`）が同じ 3 分岐を手で
/// 書き下していたため、#117 / #130 / #140 / #146 がいずれも「4 箇所同時編集」になっていた。
/// 呼び出し元は網羅 `switch` で 3 値を受けるだけになり、直し漏れが構造的に起きない。
///
/// TS 側 `src/logic/cpu/search/vctValidation.ts` の `classifyBlock` と 1 対 1
/// （脅威系は二重実装。どちらかを変えたら必ず両方直すこと）。
///
/// `cells` はブロック点 `bp` が**空のまま**の局面を渡すこと
/// （禁手判定は空点でしかできない）。判定のあいだだけブロック石を置いて外すので、
/// 戻ったときの `cells` / bitboard は呼び出し前と同一。`continue_search` を返したときだけ、
/// 呼び出し元がブロック石を置き直して受けの列挙に進む。
///
/// `processBlockDefenses(Seq)` の `no_threat` が到達不能である根拠
/// （`.none` は `stop`、`.win` は `win_now` でここを通らない）も、この関数 1 つに閉じた。
fn classifyBlock(
    cells: []Cell,
    bp: Position,
    color: Cell,
    node_depth: u8,
    limiter: *TimeLimiter,
) BlockOutcome {
    // 攻め側が黒でブロック点が禁手 → そこには打てない＝四を止められない（issue #146）
    if (!blockIsPlayable(cells, bp, color)) return .stop;

    const idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;
    cells[idx] = color;
    bitboard.placeStone(bp.row, bp.col, color);
    defer {
        cells[idx] = .empty;
        bitboard.removeStone(bp.row, bp.col);
    }

    const ct = checkDefenseCounterThreat(cells, bp.row, bp.col, color);
    // 五連は受けを列挙するまでもなく勝ち（issue #140）。
    // `blockThreatContinues` より前に見る（`.win` は無条件継続なので結果は同じ・
    // 呼び出しコストも省ける。TS 側 `vctValidation.ts` と位置を揃えてある）。
    if (ct == .win) return .win_now;
    // 脅威なし / 三しか作らず受け手が活三・ミセ手・浅い VCF を持つ（issue #117 / #118）
    if (!blockThreatContinues(ct, cells, color.opposite(), node_depth, limiter)) return .stop;
    // 三しか作らないブロック石は、その三が禁手込みで生きていて、受け手の反撃の四でも
    // 消えないときだけ攻めを続けられる（`blockThreeIsDead`）
    if (ct == .three and blockThreeIsDead(cells, bp, color)) return .stop;
    return .continue_search;
}

/// 石 `pos` の脅威が、禁手を込みで生きているか（`cells` は `pos` を配置済み）
///
/// - 五 / 四: 受けは強制なので生きている
/// - 三: `pos` を通る線の上（4 路以内）に、`color` が打ってその線の達四（受け点 2 つの四）
///   になり、かつ打てる（黒は禁手でない）点があるときだけ生きている。
///   `checkDefenseCounterThreat` の三は禁手を見ないので、達四の点が黒の禁手の三
///   （連珠では三ではない）も三に数える。ここで落とす。
///   白の四四・三三（白には勝ち）は数えない（stop 側に倒れる）。
///
/// 禁手判定（重い）は、達四になった点だけで行う。
///
/// TS 側 `vctValidation.ts` の `threatIsLive` と同じ意味論（二重実装のため両方を直すこと）。
fn threatIsLive(cells: []Cell, pos: Position, color: Cell) bool {
    switch (checkDefenseCounterThreat(cells, pos.row, pos.col, color)) {
        .win, .four => return true,
        .none => return false,
        .three => {},
    }
    for (DIRECTIONS, 0..) |dir, i| {
        var k: i16 = -4;
        while (k <= 4) : (k += 1) {
            if (k == 0) continue;
            const r = @as(i16, pos.row) + k * dir.dr;
            const c = @as(i16, pos.col) + k * dir.dc;
            if (r < 0 or r >= BOARD_SIZE or c < 0 or c >= BOARD_SIZE) continue;
            const qr: u8 = @intCast(r);
            const qc: u8 = @intCast(c);
            const q_idx = @as(u16, qr) * BOARD_SIZE + qc;
            if (cells[q_idx] != .empty) continue;
            cells[q_idx] = color;
            bitboard.placeStone(qr, qc, color);
            const result = ll.queryPatternByCell(qr, qc, i, color);
            const open_four = threats.classifyFourInDirection(cells, qr, qc, i, color, result, null) == .unstoppable;
            cells[q_idx] = .empty;
            bitboard.removeStone(qr, qc);
            // isPlayable は空点で判定する（石を外した後）
            if (open_four and forbidden.isPlayable(cells, qr, qc, color)) return true;
        }
    }
    return false;
}

/// 三しか作らないブロック石 `bp` で、攻めが続かないか（`cells` は `bp` を配置済み）
///
/// 受け手には三を受ける義務が無いので、次のどちらかなら受け手は手番を取り返す。
/// - `bp` の三がはじめから死んでいる（達四の点が黒の禁手など。`threatIsLive`）
/// - 受け手が反撃の四を打ち、攻め側が止めると、`bp` の三も止めた石も生きた脅威で
///   なくなる（止める点が禁手で止められない場合を含む）。止めた石が四四の禁手を
///   作って三の四の点を潰す筋がこれにあたる（序盤即詰み問題の旧問 18）
///
/// 反撃の四は 1 回ぶんだけ見る（四を続けて打つ反撃までは追わない）。
/// 攻め側の止めの石が四や生きた三を作るなら、`bp` の三が消えていても続行とみなす
/// （受けが強制されるので。その後の手順は検証しない。探索全体の寛容側の方針に揃える）。
///
/// TS 側 `vctValidation.ts` の `blockThreeIsDead` と同じ意味論（二重実装のため両方を直すこと）。
fn blockThreeIsDead(cells: []Cell, bp: Position, color: Cell) bool {
    if (!threatIsLive(cells, bp, color)) return true;

    const opponent = color.opposite();
    var four_buf: [225]Position = undefined;
    const four_count = vcf_mod.findFourMoves(cells, opponent, &four_buf);
    for (four_buf[0..four_count]) |cf| {
        const cf_idx = @as(u16, cf.row) * BOARD_SIZE + cf.col;
        cells[cf_idx] = opponent;
        bitboard.placeStone(cf.row, cf.col, opponent);
        defer {
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
        }

        if (forbidden.checkFive(cells, cf.row, cf.col, opponent)) return true;
        // 活四（受け点 2 つ）・四でない（保守側 #124）は止められない
        const block = counterFourBlock(cells, cf, opponent) orelse return true;
        if (!forbidden.isPlayable(cells, block.row, block.col, color)) return true;

        const block_idx = @as(u16, block.row) * BOARD_SIZE + block.col;
        cells[block_idx] = color;
        bitboard.placeStone(block.row, block.col, color);
        const dead = !forbidden.checkFive(cells, block.row, block.col, color) and
            !threatIsLive(cells, bp, color) and
            !threatIsLive(cells, block, color);
        cells[block_idx] = .empty;
        bitboard.removeStone(block.row, block.col);
        if (dead) return true;
    }
    return false;
}

// =============================================================================
// カウンターフォー耐性検証（TS版 vctValidation.ts に対応）
//
// VCT手順を見つけても、相手は防御位置ではなくカウンターフォー（任意の四を作る手）
// で応じる可能性がある。我々の活三を打った後で相手にカウンターフォーがあると、
// 速度負けで手順が崩壊する（活三＝5を作るのに2手 vs カウンターフォー＝5を作るのに1手）。
//
// この検証は findVCTSequence の事後処理として実行する。
// =============================================================================

/// 白に三三または四四の勝ち手があるかスキャン（CF+ブロック後の脅威判定用）
fn hasDoubleThreeForWhite(cells: []Cell) bool {
    const near_mask = threats.computeNearMask(threats.computeOccupiedRows(cells), 2);
    for (0..BOARD_SIZE) |r_usize| {
        const r: u8 = @intCast(r_usize);
        for (0..BOARD_SIZE) |c_usize| {
            const c: u8 = @intCast(c_usize);
            const idx = @as(u16, r) * BOARD_SIZE + c;
            if (cells[idx] != .empty) continue;
            if (!threats.isNearFromMask(near_mask, r, c)) continue;

            cells[idx] = .white;
            bitboard.placeStone(r, c, .white);
            const winning = threats.checkWhiteWinningPattern(cells, r, c);
            cells[idx] = .empty;
            bitboard.removeStone(r, c);

            if (winning) return true;
        }
    }
    return false;
}

/// CF+ブロック配置下で残りの手順の防御 ct 値が破壊的に変化するか検査
///
/// TS版 checkSequenceBreaksByCF を拡張: 防御配置後に相手が活三/ミセ手を持つ場合、
/// 次の攻撃手が四/五でなければ手順が崩壊する。
/// （カウンターフォーで相手に間接的に活三/ミセ手が生まれるケースを検出する）
fn checkSequenceBreaksByCF(
    cells: []Cell,
    color: Cell,
    sequence: []const Position,
    start_index: usize,
    limiter: ?*TimeLimiter,
) bool {
    const opponent = color.opposite();

    var placed_buf: [64]Position = undefined;
    var placed_len: usize = 0;

    var breaks = false;
    var i: usize = start_index;
    while (i < sequence.len) : (i += 1) {
        const pos = sequence[i];
        const idx = @as(u16, pos.row) * BOARD_SIZE + pos.col;

        // CF/ブロックが占有済みの位置はスキップ（lenient方向）
        if (cells[idx] != .empty) continue;

        const is_defense = (i % 2) == 1;
        const stone_color: Cell = if (is_defense) opponent else color;

        cells[idx] = stone_color;
        bitboard.placeStone(pos.row, pos.col, stone_color);
        placed_buf[placed_len] = pos;
        placed_len += 1;

        if (is_defense) {
            const ct = checkDefenseCounterThreat(cells, pos.row, pos.col, opponent);
            if (ct == .win) {
                breaks = true;
                break;
            }
            if (ct == .four) {
                // .not_four / .unstoppable いずれも「この筋は追えない」＝保守側（#124）
                const four_block_pos = counterFourBlock(cells, pos, opponent);
                if (four_block_pos == null) {
                    breaks = true;
                    break;
                }
                const fbp = four_block_pos.?;
                const next_idx = i + 1;
                if (next_idx >= sequence.len) {
                    breaks = true;
                    break;
                }
                const next_pos = sequence[next_idx];
                if (next_pos.row != fbp.row or next_pos.col != fbp.col) {
                    breaks = true;
                    break;
                }
                continue;
            }

            // 相手の活三/ミセ手チェック: 次の攻撃手が四/五でも、相手の脅威を止める三
            // （`threeMoveClearsThreat`）でもなければ手順崩壊
            if (opponentBlocksThreePursuit(cells, opponent)) {
                const next_idx = i + 1;
                if (next_idx >= sequence.len) {
                    breaks = true;
                    break;
                }
                const next_pos = sequence[next_idx];
                const n_idx = @as(u16, next_pos.row) * BOARD_SIZE + next_pos.col;
                if (cells[n_idx] != .empty) {
                    // CF/ブロックと衝突 → 手順崩壊
                    breaks = true;
                    break;
                }
                cells[n_idx] = color;
                bitboard.placeStone(next_pos.row, next_pos.col, color);
                const makes_five = forbidden.checkFive(cells, next_pos.row, next_pos.col, color);
                const makes_four = quiescence.createsFour(cells, next_pos.row, next_pos.col, color);
                cells[n_idx] = .empty;
                bitboard.removeStone(next_pos.row, next_pos.col);
                if (!makes_five and !makes_four) {
                    // 線形リプレイなので VCF まで見る（ノード上限付きで、親の残り予算を継承し
                    // 消費も親へ計上する。予算切れは崩壊扱い）
                    var unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
                    const parent: *TimeLimiter = limiter orelse &unlimited;
                    if (!threeMoveClearsThreat(cells, color, next_pos, .{ .capped = COUNTER_FOUR_VCF_PROBE_MAX_NODES }, parent)) {
                        breaks = true;
                        break;
                    }
                }
            }
        }
    }

    // 盤面を元に戻す
    var j: usize = placed_len;
    while (j > 0) {
        j -= 1;
        const p = placed_buf[j];
        const idx = @as(u16, p.row) * BOARD_SIZE + p.col;
        cells[idx] = .empty;
        bitboard.removeStone(p.row, p.col);
    }

    return breaks;
}

/// カウンターフォー耐性検証の厳格度。
/// - lenient: main 既定。攻めの追い詰め探索で使用（真正VCTを取りこぼさない）。
/// - strict: 防御側の被詰み判定で使用。相手の四(Tier1)がノリ手で先手を奪い
///   ブロック自体が四以上の先手にならない場合も手順崩壊として棄却する。
///   攻守両用パスに strict を流すと真正VCTまで棄却され弱体化するため、
///   minimax の防御ノード(!is_maximizing)経由でのみ strict を渡すこと。
pub const ResilienceMode = enum { lenient, strict };

/// 攻撃手（活三のみ）の段階で、相手のカウンターフォーが残り手順を破壊するか検査
///
/// TS版 hasBreakingCounterFour を移植・拡張。
/// CF を仮置きしてその場での五連完成 / 防御不可（活四）/ ブロック後の即時勝ち手段（VCF/4-3）/
/// ブロック後の手順崩壊を順に判定。
///
/// `sequence == null` は「手順に依存しない崩壊条件だけを見る」モード
/// （`rootThreeBrokenByCounterFour`）。CF ごとの判定は手順非依存の条件を先に、
/// 手順依存の `checkSequenceBreaksByCF` を最後に見る順序なので、null で true なら
/// どんな手順を渡しても true（健全な部分判定）。
fn hasBreakingCounterFour(
    cells: []Cell,
    color: Cell,
    sequence: ?[]const Position,
    attack_index: usize,
    mode: ResilienceMode,
    limiter: ?*TimeLimiter,
) bool {
    const opponent = color.opposite();

    var four_buf: [225]Position = undefined;
    const four_count = vcf_mod.findFourMoves(cells, opponent, &four_buf);

    for (0..four_count) |i| {
        const cf = four_buf[i];
        const cf_idx = @as(u16, cf.row) * BOARD_SIZE + cf.col;

        cells[cf_idx] = opponent;
        bitboard.placeStone(cf.row, cf.col, opponent);

        // CF が五連を作るならその場で勝ち（手順崩壊）
        if (forbidden.checkFive(cells, cf.row, cf.col, opponent)) {
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
            return true;
        }

        // ブロック位置取得（null = 活四 → 防御不可）
        const block_pos_opt = counterFourBlock(cells, cf, opponent);
        if (block_pos_opt == null) {
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
            return true;
        }
        const bp = block_pos_opt.?;
        const bp_idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;

        cells[bp_idx] = color;
        bitboard.placeStone(bp.row, bp.col, color);

        // ブロック石が五を作るなら、その CF は手順を壊さない（攻撃側がその場で勝つ）。
        // 以降の「CF+ブロック後に相手が即時勝ち手段を持つか」を見る意味はないので次の CF へ
        // （issue #140 の ct=four 短絡と同型。`return false` にしないのは、
        //   別の CF が手順を壊す可能性が残るため）。
        //
        // 判別テストが無いのは構造的な理由による: ブロック点 E は「CF の四」と同じ 5 窓に
        // 入るので、相手は必ず E 自身にも四を持つ（{A,B,C,D} が四なら {A,B,C,E} も四）。
        // つまりこの短絡が効く局面では E を CF とする分岐が別に走り、関数全体の戻り値は
        // そちらで決まってしまう。ここは ct=four 側と意味論を揃えるための一貫性の担保。
        if (forbidden.checkFive(cells, bp.row, bp.col, color)) {
            cells[bp_idx] = .empty;
            bitboard.removeStone(bp.row, bp.col);
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
            continue;
        }

        // ノリ手Tierゲート（strict時のみ・連珠テンポ理論）:
        // この攻撃手は三(Tier2)のみ（呼び出し元 isResilientToCounterFours が
        // 四/五の攻撃手を除外済み）。相手の四(Tier1)はノリ手で先手を奪い、
        // 攻撃側は四をブロックさせられる。そのブロック自体が四以上の先手
        // （= 再逆転のノリ手）でなければテンポは相手に渡り手順は崩壊する。
        // 攻めの探索(lenient)ではこのゲートで真正VCTまで棄却され弱体化するため、
        // 防御側の被詰み判定(strict)でのみ発火させる。
        // （五を作るブロックは直前の短絡で処理済みなので、ここでは四かどうかだけ見る）
        if (mode == .strict) {
            const block_makes_four = quiescence.createsFour(cells, bp.row, bp.col, color);
            if (!block_makes_four) {
                cells[bp_idx] = .empty;
                bitboard.removeStone(bp.row, bp.col);
                cells[cf_idx] = .empty;
                bitboard.removeStone(cf.row, cf.col);
                return true;
            }
        }

        // CF+ブロック後に相手が即時勝ち手段を持つか（4-3/活四/VCF/白の三三）
        // 元手順は相手が "受け身の防御" を打つ前提だが、CF後に強力な攻撃が生まれるなら
        // 相手は防御せずその攻撃を選ぶ → 元手順は崩壊
        const opp_has_threat = blk: {
            if (hasFourThreeAvailable(cells, opponent)) break :blk true;
            // 白相手の場合、三三・四四も即勝ち
            if (opponent == .white and hasDoubleThreeForWhite(cells)) break :blk true;
            // 親の残り予算を継承した子 limiter（issue #147 B）
            var probe_limiter = if (limiter) |l|
                l.child(0, COUNTER_FOUR_VCF_PROBE_MAX_NODES)
            else
                TimeLimiter{
                    .start_time = 0,
                    .time_limit = 0,
                    .nodes = 0,
                    .max_nodes = COUNTER_FOUR_VCF_PROBE_MAX_NODES,
                };
            const found = vcf_mod.hasVCF(cells, opponent, 0, &probe_limiter, vcf_mod.VCF_MAX_DEPTH);
            // プローブの消費ノードも親の予算に計上する（issue #119）
            if (limiter) |l| l.charge(probe_limiter.nodes);
            break :blk found;
        };
        if (opp_has_threat) {
            cells[bp_idx] = .empty;
            bitboard.removeStone(bp.row, bp.col);
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
            return true;
        }

        const breaks = if (sequence) |seq| checkSequenceBreaksByCF(cells, color, seq, attack_index + 1, limiter) else false;

        // Undo
        cells[bp_idx] = .empty;
        bitboard.removeStone(bp.row, bp.col);
        cells[cf_idx] = .empty;
        bitboard.removeStone(cf.row, cf.col);

        if (breaks) return true;
    }

    return false;
}

/// 根の攻め手（活三）が、手順に依存しない崩壊条件だけで非耐性と確定するか
///
/// `isResilientToCounterFours` は手順の先頭手 `seq[0]` について、根の盤面に
/// `seq[0]` だけを置いた状態で `hasBreakingCounterFour` を評価する。その判定のうち
/// 相手の CF で五 / 活四（受け不能）/（strict）ブロックが四にならない /
/// ブロック後に相手が即時勝ち手段を持つ、の 4 条件は残りの手順に依存しない。
/// これらのどれかが成立する根の手は、どんな手順を組んでも採用時に棄却されるので、
/// 反復深化で展開する前に外してよい（根の盤面は反復間で不変＝結果を記憶できる）。
/// 四・五を作る手は耐性検証の対象外なので false。
fn rootThreeBrokenByCounterFour(
    cells: []Cell,
    color: Cell,
    move: Position,
    mode: ResilienceMode,
    limiter: *TimeLimiter,
) bool {
    const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
    cells[idx] = color;
    bitboard.placeStone(move.row, move.col, color);
    defer {
        cells[idx] = .empty;
        bitboard.removeStone(move.row, move.col);
    }
    if (forbidden.checkFive(cells, move.row, move.col, color)) return false;
    if (quiescence.createsFour(cells, move.row, move.col, color)) return false;
    return hasBreakingCounterFour(cells, color, null, 0, mode, limiter);
}

/// 根の記憶（反復深化をまたいで再利用）
///
/// - 根の攻め手ごとの `rootThreeBrokenByCounterFour` の結果
/// - 相手が活三/ミセ手を持つ根で、展開してよい三（相手の脅威を止める三）
const RootCache = struct {
    const State = enum(u8) { unknown, ok, broken };
    states: [CELL_COUNT]State = [_]State{.unknown} ** CELL_COUNT,
    /// 根で相手が活三/ミセ手を持つとき true。根では四を展開せず、
    /// `blocking_threes` に入った三（相手の脅威を止める三）だけを展開する。
    restricted: bool = false,
    /// 根で展開してよい三（`restricted` のときだけ参照）
    blocking_threes: [CELL_COUNT]bool = [_]bool{false} ** CELL_COUNT,
    /// 反撃の四の読み直しを通った止める三（反復深化をまたいで記憶する。
    /// 通らなかった結果は予算に依存しうるので記憶しない）
    survived: [CELL_COUNT]bool = [_]bool{false} ** CELL_COUNT,

    /// 止める三 `move` が反撃の四の読み直しを通るか（通った結果を記憶する）
    fn survivesCounterFours(self: *RootCache, cells: []Cell, color: Cell, move: Position, max_depth: u8, limiter: *TimeLimiter) bool {
        const cell = @as(u16, move.row) * BOARD_SIZE + move.col;
        if (self.survived[cell]) return true;
        const ok = blockingThreeSurvivesCounterFours(cells, color, move, max_depth, limiter);
        self.survived[cell] = ok;
        return ok;
    }

    /// 根の三のうち、着手後に相手の脅威（活三・ミセ手・フル VCF）が消えるものを集める
    ///
    /// 根の盤面は反復深化の間は不変なので、反復の前に 1 回だけ計算する。
    /// 1 つもなければ false（呼び出し側は三で追えない＝VCF のみ）。
    fn restrictToBlockingThrees(self: *RootCache, cells: []Cell, color: Cell, limiter: *TimeLimiter) bool {
        self.restricted = true;
        var threat_buf: [225]Position = undefined;
        const threat_moves = findThreatMovesCounted(cells, color, &threat_buf);
        var any = false;
        var i: usize = threat_moves.four_count;
        while (i < threat_moves.total) : (i += 1) {
            if (limiter.exceeded()) break;
            const move = threat_buf[i];
            if (threeMoveClearsThreat(cells, color, move, .root, limiter)) {
                self.blocking_threes[@as(u16, move.row) * BOARD_SIZE + move.col] = true;
                any = true;
            }
        }
        return any;
    }

    /// 根で `move`（`is_four`: 四か）を展開してよいか
    fn allowsRootMove(self: *const RootCache, move: Position, is_four: bool) bool {
        if (!self.restricted) return true;
        if (is_four) return false;
        return self.blocking_threes[@as(u16, move.row) * BOARD_SIZE + move.col];
    }
};

/// VCT手順がカウンターフォー耐性を持つか検証
///
/// TS版 isResilientToCounterFours を移植。
/// 各攻撃手（活三）の段階で、相手のカウンターフォーが手順を破壊しないことを確認する。
/// 四・五を作る攻撃手はチェック対象外（相手は必ず防御を強いられるため）。
/// カウンターフォー耐性検証の相手 VCF プローブのノード上限
const COUNTER_FOUR_VCF_PROBE_MAX_NODES: u32 = 3000;

pub fn isResilientToCounterFours(
    cells: []Cell,
    color: Cell,
    sequence: []const Position,
    mode: ResilienceMode,
    limiter: ?*TimeLimiter,
) bool {
    const opponent = color.opposite();

    var placed_buf: [64]Position = undefined;
    var placed_len: usize = 0;

    var resilient = true;
    var i: usize = 0;
    while (i < sequence.len) : (i += 1) {
        const pos = sequence[i];
        const idx = @as(u16, pos.row) * BOARD_SIZE + pos.col;
        if (cells[idx] != .empty) {
            // sequence上のpositionが既存石と衝突するケース：lenient方向でスキップ
            continue;
        }

        const is_attack = (i % 2) == 0;
        const stone_color: Cell = if (is_attack) color else opponent;

        cells[idx] = stone_color;
        bitboard.placeStone(pos.row, pos.col, stone_color);
        placed_buf[placed_len] = pos;
        placed_len += 1;

        // 攻撃手かつ五・四でない（=活三のみ）の場合のみカウンターフォーをチェック
        if (is_attack) {
            const is_five = forbidden.checkFive(cells, pos.row, pos.col, color);
            const is_four = quiescence.createsFour(cells, pos.row, pos.col, color);
            if (!is_five and !is_four) {
                if (hasBreakingCounterFour(cells, color, sequence, i, mode, limiter)) {
                    resilient = false;
                    break;
                }
            }
        }
    }

    // 盤面を元に戻す
    var j: usize = placed_len;
    while (j > 0) {
        j -= 1;
        const p = placed_buf[j];
        const idx = @as(u16, p.row) * BOARD_SIZE + p.col;
        cells[idx] = .empty;
        bitboard.removeStone(p.row, p.col);
    }

    return resilient;
}

// =============================================================================
// evaluateCounterThreat（TS版 vct.ts に対応）
// =============================================================================

/// 防御手のカウンター脅威に応じてVCT継続を判定
fn evaluateCounterThreat(
    ct: CounterThreat,
    cells: []Cell,
    color: Cell,
    defense_pos: Position,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
) bool {
    const opponent = color.opposite();

    switch (ct) {
        .win => return false,
        .four => {
            // 防御のカウンター四に対してブロック
            const block_pos = counterFourBlock(cells, defense_pos, opponent);
            if (block_pos == null) {
                // 活四でブロック不可 → VCT不成立
                return false;
            }
            const bp = block_pos.?;

            switch (classifyBlock(cells, bp, color, depth, limiter)) {
                .stop => return false,
                .win_now => return true,
                .continue_search => {},
            }

            // ブロック配置（bitboard も同期）
            const block_idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;
            cells[block_idx] = color;
            bitboard.placeStone(bp.row, bp.col, color);

            // ブロックの脅威に対する防御をチェック
            const block_ok = processBlockDefenses(cells, bp, color, depth, max_depth, limiter);

            cells[block_idx] = .empty;
            bitboard.removeStone(bp.row, bp.col);
            return block_ok;
        },
        .three => {
            // 防御側が活三 → VCFのみで勝てるか
            if (limiter.exceeded()) return false;
            const vcf_depth = @min(CT_THREE_VCF_MAX_DEPTH, vcf_mod.VCF_MAX_DEPTH);
            return vcf_mod.hasVCF(cells, color, 0, limiter, vcf_depth);
        },
        .none => {
            // 通常の再帰
            return hasVCT(cells, color, depth + 1, limiter, max_depth);
        },
    }
}

/// 予算判定・ノード計上は `TimeLimiter` のメソッド（vcf.zig）が SSoT。
///
/// VCT 経路は #119 以前 `bump` 相当を一切呼んでおらず `max_nodes` がノーオペだった
/// （`vcf_mod.hasVCF` に共有 limiter を渡したときだけ進んでいた）。
/// いまは攻め手（OR ノード）を 1 手展開するごとに 1 ノードとして数える。

// =============================================================================
// processBlockDefenses
// =============================================================================

/// ブロック石は必ず四か活三を持つ、という不変条件のチェック（issue #140）
///
/// `processBlockDefenses` / `processBlockDefensesSeq` の呼び出し元はいずれも
/// `classifyBlock` が `.continue_search` を返したときだけここに来る（issue #145）。
/// `.none` は `stop`、`.win` は `win_now` なので、ブロック石は必ず四か活三を持っており、
/// `getThreatDefensePositions` の `no_threat` は**到達不能**。
/// 到達したら `checkDefenseCounterThreat` と `getThreatDefensePositions` の脅威判定基準が
/// 食い違っているということ（両者は同一基準。PR #139 で 1 対 1 対応を確認済み）。
///
/// Debug / ReleaseSafe（= `zig build test`）では食い違いをその場で落として検出する。
/// wasm ビルド（ReleaseFast）では分岐ごと畳まれるので UB にもコスト増にもならず、
/// 万一到達しても呼び出し元は**旧挙動（`.unstoppable` と束ねていた頃と同じ「勝ち」）**を
/// 維持する。issue #140 が挙げた「保守側 = false に倒す」を採らなかったのは、
/// 到達不能を確信していることと、挙動不変にしておくほうが bench で二分しやすいため。
fn assertBlockHasThreat() void {
    if (std.debug.runtime_safety) {
        @panic("block stone must have four/three threat (#140)");
    }
}

/// ブロックの脅威に対する防御サイクルを処理
fn processBlockDefenses(
    cells: []Cell,
    block_pos: Position,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
) bool {
    const opponent = color.opposite();

    const block_def_positions = switch (getThreatDefensePositions(cells, block_pos.row, block_pos.col, color)) {
        // 防御不可 → ブロックの脅威で勝ち
        .unstoppable => return true,
        .no_threat => {
            assertBlockHasThreat();
            return true;
        },
        .positions => |p| p,
    };

    for (0..block_def_positions.len) |i| {
        const bd_pos = block_def_positions.items[i];

        // 白番: 黒の防御位置が禁手ならスキップ（攻撃側の勝ち）
        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, bd_pos.row, bd_pos.col);
            if (fr != .none) continue;
        }

        const bd_idx = @as(u16, bd_pos.row) * BOARD_SIZE + bd_pos.col;
        cells[bd_idx] = opponent;
        bitboard.placeStone(bd_pos.row, bd_pos.col, opponent);

        const bd_ct = checkDefenseCounterThreat(cells, bd_pos.row, bd_pos.col, opponent);

        if (bd_ct == .win) {
            cells[bd_idx] = .empty;
            bitboard.removeStone(bd_pos.row, bd_pos.col);
            return false;
        }

        const vct_ok = evaluateCounterThreat(bd_ct, cells, color, bd_pos, depth, limiter, max_depth);

        cells[bd_idx] = .empty;
        bitboard.removeStone(bd_pos.row, bd_pos.col);

        if (!vct_ok) return false;
    }

    return true;
}

// =============================================================================
// 三に対する反撃の四（相手は三を受けずに四を打てる）を木の中で読む
// =============================================================================

/// 相手が続けて打てる反撃の四の数の上限。超えたら「受かる」とみなす（偽の詰みを出さない側）
const COUNTER_FOUR_MAX_NEST: u8 = 10;

/// 攻め側 `color` の三の石 `three` が盤にあり、相手の手番。相手が三の受け点以外に打つ四
/// （反撃の四）のどれに対しても、攻め側が勝ちを保てるか。
fn counterFoursHold(
    cells: []Cell,
    three: Position,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
    nest: u8,
) bool {
    const opponent = color.opposite();
    var buf: [225]Position = undefined;
    const four_count = vcf_mod.findFourMoves(cells, opponent, &buf);
    if (four_count == 0) return true;
    // 三の受け点に打つ四は、受けの列挙の側で読む
    const defs: ?PositionList = switch (getThreatDefensePositions(cells, three.row, three.col, color)) {
        .positions => |p| p,
        else => null,
    };

    for (0..four_count) |i| {
        const f = buf[i];
        if (defs) |d| {
            if (d.contains(f.row, f.col)) continue;
        }
        limiter.bump();
        if (limiter.exceeded()) return false;

        const f_idx = @as(u16, f.row) * BOARD_SIZE + f.col;
        cells[f_idx] = opponent;
        bitboard.placeStone(f.row, f.col, opponent);
        const ok = blk: {
            if (forbidden.checkFive(cells, f.row, f.col, opponent)) break :blk false;
            const b = counterFourBlock(cells, f, opponent) orelse break :blk false;
            if (!blockIsPlayable(cells, b, color)) break :blk false;
            const b_idx = @as(u16, b.row) * BOARD_SIZE + b.col;
            cells[b_idx] = color;
            bitboard.placeStone(b.row, b.col, color);
            defer {
                cells[b_idx] = .empty;
                bitboard.removeStone(b.row, b.col);
            }
            switch (checkDefenseCounterThreat(cells, b.row, b.col, color)) {
                .win => break :blk true,
                // 止めた石が四: 相手はそれを受けるしかない
                .four => break :blk processBlockDefenses(cells, b, color, depth, max_depth, limiter),
                // 静かな止め: 三はまだ残っているか。相手はもう一度、受けるか四を打つかを選ぶ
                .three, .none => {
                    if (nest >= COUNTER_FOUR_MAX_NEST) break :blk false;
                    break :blk pendingThreeHolds(cells, three, color, depth, max_depth, limiter, nest + 1);
                },
            }
        };
        cells[f_idx] = .empty;
        bitboard.removeStone(f.row, f.col);
        if (!ok) return false;
    }
    return true;
}

/// 攻め側の三の石 `three` が盤に残った状態で相手の手番。受け・反撃の四のすべてに勝てるか
fn pendingThreeHolds(
    cells: []Cell,
    three: Position,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
    nest: u8,
) bool {
    const opponent = color.opposite();
    // 反撃の四と止めの石で、黒の三の達四の点が禁手になることがある。その三は脅威ではなく、
    // 相手は受けずに他所へ打てる（`fromFirstMoveSearch` / `isVCTFirstMove` と同じ判定）
    if (color == .black and !threatIsLive(cells, three, color)) return false;
    const defs = switch (getThreatDefensePositions(cells, three.row, three.col, color)) {
        .unstoppable => return true,
        // 反撃の四で三が消えた
        .no_threat => return false,
        .positions => |p| p,
    };
    for (0..defs.len) |j| {
        const dp = defs.items[j];
        if (color == .white and forbidden.checkForbiddenMove(cells, dp.row, dp.col) != .none) continue;
        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);
        const ct = checkDefenseCounterThreat(cells, dp.row, dp.col, opponent);
        const ok = evaluateCounterThreat(ct, cells, color, dp, depth, limiter, max_depth);
        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);
        if (!ok) return false;
    }
    return counterFoursHold(cells, three, color, depth, max_depth, limiter, nest);
}

// =============================================================================
// 追い詰め探索の置換表（同じ局面の読み直しを省く）
// =============================================================================
//
// 攻め手の順序が違うだけの同じ局面と、反復深化の読み直しを省く。使うのは
// `vcf_mod.ttSessionBegin` 〜 `ttSessionEnd` の区間（追い詰め探索 1 回ぶん）の中だけで、
// 世代は四追いの置換表と共有する。
//
// depth 1 以上の節点の結果は (盤, 手番, depth, max_depth, max_len) で決まるので、盤・手番・
// depth・探索の種類をキーにして、
// - 成立: 見つけたときの max_depth。それ以上の max_depth なら成立
// - 不成立: そのときの max_depth と max_len。どちらもそれ以下なら不成立
// を覚える。根（depth 0）は mode・`RootCache`・耐性検証に依存するので覚えない。
// `vcf_mod.probe_ignores_single_defender_five` は区間の外で決まり、区間の中では変わらない。
//
// 例外: 相手の四追いの浅い判定（`classifyOpponentThreat(.shallow)`）は独自のノード上限で
// 四追いを読む。四追いの置換表に当たるとノードを使わないので、上限に届くかどうかが表の
// 中身で変わりうる（表があるほうが相手の四追いを見つけやすい＝詰みを出さない側）。

const VCT_TT_BITS = 16;
const VCT_TT_SIZE = 1 << VCT_TT_BITS;
const VctTTEntry = struct {
    key: u64 = 0,
    /// 書いたときの世代。今の世代と違えば空として扱う
    generation: u32 = 0,
    kind: enum(u8) { empty, found, not_found } = .empty,
    max_depth: u8 = 0,
    max_len: u8 = 0,
};
var g_vct_tt: [VCT_TT_SIZE]VctTTEntry = [_]VctTTEntry{.{}} ** VCT_TT_SIZE;

/// 置換表に覚える探索の種類。有無だけの探索と手順を集める探索は、成否がわずかに違う
/// （止めの石が四のときの depth の数え方、「最初の受け」が要るか、など）ので、
/// エントリを分けて互いの結果を引かない。
const VctTTSearch = enum { has_vct, sequence };

fn vctTTKey(cells: []const Cell, color: Cell, depth: u8, search: VctTTSearch) u64 {
    var h = zobrist.computeBoardHash(cells);
    h ^= @as(u64, depth) *% 0xC2B2AE3D27D4EB4F;
    if (search == .sequence) h ^= 0x27D4EB2F165667C5;
    if (color == .white) h ^= 0x165667B19E3779F9;
    // 上位ビットを下位へ混ぜる
    h ^= h >> 29;
    h *%= 0xBF58476D1CE4E5B9;
    h ^= h >> 32;
    return h;
}

const VctTTProbe = enum { miss, found, not_found };

/// `max_len`: 手順長の上限（`hasVCT` は `SEQ_LEN_UNBOUNDED`）
fn vctTTProbe(key: u64, max_depth: u8, max_len: u8) VctTTProbe {
    const entry = g_vct_tt[@intCast(key & (VCT_TT_SIZE - 1))];
    if (entry.generation != vcf_mod.ttGeneration() or entry.key != key) return .miss;
    return switch (entry.kind) {
        .empty => .miss,
        .found => if (max_depth >= entry.max_depth) .found else .miss,
        .not_found => if (max_depth <= entry.max_depth and max_len <= entry.max_len) .not_found else .miss,
    };
}

fn vctTTStore(key: u64, found: bool, max_depth: u8, max_len: u8) void {
    const slot = &g_vct_tt[@intCast(key & (VCT_TT_SIZE - 1))];
    if (slot.generation == vcf_mod.ttGeneration() and slot.key == key) {
        switch (slot.kind) {
            .empty => {},
            // 成立は、より浅い max_depth で見つけたものだけ上書きする。不成立では上書きしない
            .found => if (!found or max_depth >= slot.max_depth) return,
            // 不成立は、条件の広いほう（より深く・より長く読んだもの）を残す
            .not_found => if (!found and slot.max_depth >= max_depth and slot.max_len >= max_len) return,
        }
    }
    slot.* = .{ .key = key, .generation = vcf_mod.ttGeneration(), .kind = if (found) .found else .not_found, .max_depth = max_depth, .max_len = max_len };
}

// =============================================================================
// hasVCT
// =============================================================================

/// VCTが成立するかチェック
pub fn hasVCT(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
) bool {
    if (depth >= max_depth) return false;
    if (limiter.exceeded()) return false;
    if (!vcf_mod.ttActive()) return hasVCTExpand(cells, color, depth, limiter, max_depth);
    const key = vctTTKey(cells, color, depth, .has_vct);
    switch (vctTTProbe(key, max_depth, SEQ_LEN_UNBOUNDED)) {
        .found => return true,
        .not_found => return false,
        .miss => {},
    }
    const found = hasVCTExpand(cells, color, depth, limiter, max_depth);
    // 予算切れの「なし」は確定ではないので覚えない
    if (found or !limiter.exceeded()) vctTTStore(key, found, max_depth, SEQ_LEN_UNBOUNDED);
    return found;
}

/// `hasVCT` の 1 節点の展開（置換表を引いた後の本体）
fn hasVCTExpand(
    cells: []Cell,
    color: Cell,
    depth: u8,
    limiter: *TimeLimiter,
    max_depth: u8,
) bool {

    // まずVCFを試す
    if (vcf_mod.hasVCF(cells, color, 0, limiter, vcf_mod.VCF_MAX_DEPTH)) {
        return true;
    }

    const opponent = color.opposite();

    var threat_buf: [225]Position = undefined;
    const threat_moves = findThreatMovesCounted(cells, color, &threat_buf);
    const threat_count = threat_moves.total;
    if (threat_count == 0) return false;

    for (0..threat_count) |i| {
        // 三の攻め手に入る直前で一度だけ判定（buf は四→活三の順）。
        // 相手が活三/ミセ手/（根に近いノードでは）VCF を持つなら三で追っても
        // 手順が崩壊するため、残り（すべて三）は打ち切る。四で受けを強制して
        // 相手の脅威を潰してから三で追う手順は、四を先に試すことで保存される。
        // hasVCT は公開 API でエントリガードを持たないため depth 0 でもプローブする。
        // 相手の脅威を止める三はここでは追わない。止めた相手の三は止め三として残り、
        // 反撃の四の材料になる。反撃の四を厳密に検証できるのは根（`findVCTSequenceInner`
        // と初手検証）だけなので、止める三はそこに限る。
        if (i == @as(usize, threat_moves.four_count) and
            classifyOpponentThreat(cells, opponent, .{ .shallow = depth }, limiter) != .none) break;

        const move = threat_buf[i];

        // 攻め手 1 手 = 1 ノード（#119）
        limiter.bump();
        if (limiter.exceeded()) return false;
        const move_idx = @as(u16, move.row) * BOARD_SIZE + move.col;
        cells[move_idx] = color;
        bitboard.placeStone(move.row, move.col, color);

        // 五連チェック
        if (forbidden.checkFive(cells, move.row, move.col, color)) {
            cells[move_idx] = .empty;
            bitboard.removeStone(move.row, move.col);
            return true;
        }

        // issue #130: 3 値なので「脅威でない手」を勝ちにできない（`isThreat` の再計算も不要）
        const defense_positions = switch (getThreatDefensePositions(cells, move.row, move.col, color)) {
            .unstoppable => {
                // 防御不可 → 勝ち
                cells[move_idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                return true;
            },
            .no_threat => {
                // 四でも活三でもない ＝ 追い詰めの手ではない
                cells[move_idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                continue;
            },
            .positions => |p| p,
        };

        // 全防御に対してVCTが継続するかチェック
        var all_defense_leads_to_vct = true;

        for (0..defense_positions.len) |j| {
            const dp = defense_positions.items[j];

            // 白番: 黒の防御位置が禁手ならスキップ
            if (color == .white) {
                const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
                if (fr != .none) continue;
            }

            const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
            cells[def_idx] = opponent;
            bitboard.placeStone(dp.row, dp.col, opponent);

            const ct = checkDefenseCounterThreat(cells, dp.row, dp.col, opponent);
            const vct_ok = evaluateCounterThreat(ct, cells, color, dp, depth, limiter, max_depth);

            cells[def_idx] = .empty;
            bitboard.removeStone(dp.row, dp.col);

            if (!vct_ok) {
                all_defense_leads_to_vct = false;
                break;
            }
        }

        if (all_defense_leads_to_vct and i >= @as(usize, threat_moves.four_count)) {
            all_defense_leads_to_vct = counterFoursHold(cells, move, color, depth, max_depth, limiter, 0);
        }

        cells[move_idx] = .empty;
        bitboard.removeStone(move.row, move.col);

        if (all_defense_leads_to_vct and defense_positions.len > 0) {
            return true;
        }
    }

    return false;
}

// =============================================================================
// findVCTMove（反復深化）
// =============================================================================

/// VCT勝ち手を探索
pub fn findVCTMove(cells: []Cell, color: Cell, max_depth: u8, time_limit: u32) ?Position {
    return findVCTMoveWithBudget(cells, color, max_depth, time_limit, 0);
}

/// VCT勝ち手を探索（ノード数制限付き）
/// max_nodes=0 は無制限
///
/// 内部で findVCTSequence を呼び出し、その手順の先頭手を返す。
/// findVCTSequence にはカウンターフォー耐性検証が含まれるため、
/// VCT手順が相手のカウンターフォーで崩壊するケースを除外できる。
pub fn findVCTMoveWithBudget(cells: []Cell, color: Cell, max_depth: u8, time_limit: u32, max_nodes: u32) ?Position {
    const seq_result = findVCTSequence(cells, color, max_depth, time_limit, max_nodes, false, .lenient);
    if (seq_result.found and seq_result.len > 0) {
        return seq_result.sequence[0];
    }
    return null;
}

/// 防御側（被詰み判定）専用の VCT 探索。strict 耐性検証で相手のノリ手による
/// 手順崩壊（偽の追い詰め＝幻の被詰み）を棄却する。攻めには使わないこと。
/// findVCTSequence 内部の耐性検証（根の攻め手ごとに採用前に実行）を strict で回すため
/// 二重検証は無い。
pub fn findVCTMoveWithBudgetStrict(cells: []Cell, color: Cell, max_depth: u8, time_limit: u32, max_nodes: u32) ?Position {
    const seq_result = findVCTSequence(cells, color, max_depth, time_limit, max_nodes, false, .strict);
    if (seq_result.found and seq_result.len > 0) {
        return seq_result.sequence[0];
    }
    return null;
}

/// 親 limiter の残り予算を継承した子 limiter で VCT 勝ち手を探す
/// （`findVCFSequenceWithParent` と同型。設計メモ bench-fixed-nodes §2.2）
///
/// 子の消費ノードは呼び出し後に親へ計上するので、呼び出し側で `charge()` を
/// 重ねて呼んではいけない。消費量は `parent.nodes` の差分で観測できる。
pub fn findVCTMoveWithParent(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    own_time_limit: u32,
    own_max_nodes: u32,
    parent: *TimeLimiter,
    mode: ResilienceMode,
) ?Position {
    const seq_result = findVCTSequenceWithParent(cells, color, max_depth, own_time_limit, own_max_nodes, parent, false, mode);
    if (seq_result.found and seq_result.len > 0) {
        return seq_result.sequence[0];
    }
    return null;
}

// =============================================================================
// findVCTSequence（手順蓄積版）
// =============================================================================

pub const VCTBranch = struct {
    defense_index: u8,
    defense_move: Position,
    continuation: [16]Position,
    continuation_len: u8,
};

pub const VCTSequenceResult = struct {
    sequence: [64]Position,
    len: u8,
    is_forbidden_trap: bool,
    found: bool,
    branches: [20]VCTBranch,
    branch_count: u8,
    /// 詰み木 root node index（g_tree_arena 内）。TREE_TERMINAL = 木なし。
    /// collect_branches 有効時のみ構築される。
    tree_root: u16 = ft.TREE_TERMINAL,
    /// この探索が消費したノード数（呼び出し側の共有 limiter へ加算するため。issue #119）
    nodes: u32 = 0,
};

/// 詰み木アリーナ（review 専用・collect_branches 時のみ構築）。
/// 単一スレッド WASM 前提でグローバル保持しスタック肥大を避ける。
pub var g_tree_arena: ft.Arena = .{};

/// 再帰コンテキスト（分岐収集用）
const VCTRecursiveContext = struct {
    is_forbidden_trap: bool,
    collect_branches: bool,
    branches: [20]VCTBranch,
    branch_count: u8,
    /// この部分木の root node index（collect_branches 時のみ設定）
    out_node: u16 = ft.TREE_TERMINAL,
    /// カウンター四耐性検証のモード（depth 0 の候補採用時にのみ参照する）
    mode: ResilienceMode = .lenient,
    /// 根の三ごとの「手順非依存の崩壊条件」の記憶（depth 0 のみ参照。null = 記憶しない）
    root_cache: ?*RootCache = null,
};

/// 防御ごとの手順エントリ
const DefenseSeqEntry = struct {
    defense: Position,
    seq: [64]Position,
    seq_len: u8,
    child_branches: [20]VCTBranch,
    child_branch_count: u8,
    is_forbidden_trap: bool,
    /// この防御後の継続ノード index（collect_branches 時のみ設定）
    child_node: u16 = ft.TREE_TERMINAL,
};

/// 1ノードあたりの受け手の最大数（詰み木の SSoT は forced_win_tree.zig）
const MAX_DEFENSE_ENTRIES = ft.MAX_DEFENSES_PER_NODE;

/// 手順長 α カットの「上限なし」
///
/// カットは「`max_len` 未満なら採用」なので、sequence バッファ長 64 ちょうどの
/// 手順も採用できるように 65 にする（64 にすると長さ 64 の手順だけ落ちる）。
const SEQ_LEN_UNBOUNDED: u8 = 65;

/// 受けエントリを 1 件確保する（issue #122 レバー4 / レビュー should-12）
///
/// 収集モードのときだけエントリを積む。`MAX_DEFENSE_ENTRIES` に達していたら
/// アリーナの `defense_truncated` を立てて null を返す（超過分は木から落ちる。
/// 詰み判定は壊れないが表示の受け分岐が欠ける）。
fn pushDefenseEntry(
    entries: *[MAX_DEFENSE_ENTRIES]DefenseSeqEntry,
    count: *u8,
    collect_branches: bool,
) ?*DefenseSeqEntry {
    if (!collect_branches) return null;
    if (count.* >= MAX_DEFENSE_ENTRIES) {
        g_tree_arena.defense_truncated = true;
        return null;
    }
    const entry = &entries[count.*];
    count.* += 1;
    return entry;
}

/// VCT手順全体を返す（反復深化）
pub fn findVCTSequence(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    time_limit: u32,
    max_nodes: u32,
    collect_branches: bool,
    mode: ResilienceMode,
) VCTSequenceResult {
    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    g_blocking_cf_nest = 0;
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    ll.init();

    var limiter = TimeLimiter{
        .start_time = getTimestampMs(),
        .time_limit = time_limit,
        .nodes = 0,
        .max_nodes = max_nodes,
    };

    // 詰み木アリーナを初期化（collect_branches 時のみ構築する）
    if (collect_branches) g_tree_arena.reset();

    return findVCTSequenceWithLimiter(cells, color, max_depth, &limiter, collect_branches, mode);
}

/// VCT 勝ち手を探す（limiter を受け取る版・トップレベルエントリ）
///
/// 呼び出し側が limiter を用意して消費ノード（`limiter.nodes`）を観測したいとき
/// （脅威プローブ）に使う。bitboard を同期し、詰み木は構築しない。
pub fn findVCTMoveWithLimiter(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    limiter: *TimeLimiter,
    mode: ResilienceMode,
) ?Position {
    bitboard.initFromCells(cells);
    g_blocking_cf_nest = 0;
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    ll.init();
    const seq_result = findVCTSequenceWithLimiter(cells, color, max_depth, limiter, false, mode);
    if (seq_result.found and seq_result.len > 0) {
        return seq_result.sequence[0];
    }
    return null;
}

/// `findVCTSequence` の親 limiter 版（トップレベルエントリ）
///
/// `parent.child(own_time_limit, own_max_nodes)` で子 limiter を作り、探索後に消費ノードを
/// 親へ計上する（`findVCFSequenceWithParent` と同型）。
pub fn findVCTSequenceWithParent(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    own_time_limit: u32,
    own_max_nodes: u32,
    parent: *TimeLimiter,
    collect_branches: bool,
    mode: ResilienceMode,
) VCTSequenceResult {
    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    g_blocking_cf_nest = 0;
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    ll.init();

    var limiter = parent.child(own_time_limit, own_max_nodes);

    // 詰み木アリーナを初期化（collect_branches 時のみ構築する）
    if (collect_branches) g_tree_arena.reset();

    const result = findVCTSequenceWithLimiter(cells, color, max_depth, &limiter, collect_branches, mode);
    parent.chargeChild(&limiter, own_time_limit == 0 and own_max_nodes == 0);
    return result;
}

/// findVCTSequence の本体（limiter 共有版）
///
/// bitboard/line_lookup の初期化と詰み木アリーナの reset は行わない。
/// 呼び出し元がすでに探索中で、アリーナへノードを積んでいる途中でも呼べるようにするため
/// （`findVCTSequenceFromFirstMove` の collect モードから使う）。
fn findVCTSequenceWithLimiter(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    limiter: *TimeLimiter,
    collect_branches: bool,
    mode: ResilienceMode,
) VCTSequenceResult {
    // どの return 経路でも消費ノードが埋まるように薄く包む
    // （呼び出し元が親 limiter へ加算するため。`defer` は戻り値のコピー後に
    //   走るので result への代入が反映されない）
    const nodes_at_entry = limiter.nodes;
    var result = findVCTSequenceInner(cells, color, max_depth, limiter, collect_branches, mode);
    result.nodes = limiter.nodes - nodes_at_entry;
    return result;
}

fn findVCTSequenceInner(
    cells: []Cell,
    color: Cell,
    max_depth: u8,
    limiter: *TimeLimiter,
    collect_branches: bool,
    mode: ResilienceMode,
) VCTSequenceResult {
    var result = VCTSequenceResult{
        .sequence = undefined,
        .len = 0,
        .is_forbidden_trap = false,
        .found = false,
        .branches = undefined,
        .branch_count = 0,
    };

    const opponent = color.opposite();

    // 相手に VCF があれば三では追えない（四追いでしか勝てない）。
    // 活三・ミセ手なら、それを止める三からだけ追う（反復深化の前に集める）。
    const root_threat = classifyOpponentThreat(cells, opponent, .root, limiter);
    if (root_threat == .vcf) {
        return tryVCFOnly(cells, color, limiter, &result, collect_branches);
    }

    // VCFが先に成立する場合はVCF手順を返す（予算は親の残額。issue #147 B）
    const vcf_seq = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_mod.VCF_MAX_DEPTH, 0, 0, limiter);
    if (vcf_seq.found) {
        var i: u8 = 0;
        while (i < vcf_seq.len) : (i += 1) {
            result.sequence[i] = vcf_seq.sequence[i];
        }
        result.len = vcf_seq.len;
        result.is_forbidden_trap = vcf_seq.is_forbidden_trap;
        result.found = true;
        // VCF は受け一意の線形手順 → 線形チェイン木
        if (collect_branches) result.tree_root = g_tree_arena.buildLinearChain(result.sequence[0..], result.len);
        return result;
    }

    // 根の三ごとの「手順非依存の崩壊条件」は反復をまたいで記憶する
    // （根の盤面は反復間で不変。非耐性が確定した根の手を毎反復展開しないため）
    var root_cache = RootCache{};
    if (root_threat == .three_or_mise and !root_cache.restrictToBlockingThrees(cells, color, limiter)) {
        // 止める三がない ＝ 四追いのみ（VCF は上で不成立を確認済み）
        return result;
    }

    // 止める三からの探索（反復深化）は別枠の小さな予算で回す（上の候補集めは親の予算）。詰みが無い局面では予算を使い切るまで
    // 読むため、親の予算をそのまま渡すと、従来は四追いだけで即答していた局面が
    // 時間切れ（判定保留）になる（指導対局の受けの検査で発生）。予算内に見つからなければ
    // 従来どおり「なし」。
    var blocking_budget: BlockingThreeBudget = undefined;
    var search_limiter: *TimeLimiter = limiter;
    if (root_cache.restricted) {
        blocking_budget = BlockingThreeBudget.init(limiter);
        search_limiter = &blocking_budget.limiter;
    }
    defer if (root_cache.restricted) blocking_budget.settle(limiter);

    // 反復深化
    var depth: u8 = 1;
    while (depth <= max_depth) : (depth += 1) {
        if (search_limiter.exceeded()) return result;

        var seq_len: u8 = 0;
        var context = VCTRecursiveContext{
            .is_forbidden_trap = false,
            .collect_branches = collect_branches,
            .branches = undefined,
            .branch_count = 0,
            .mode = mode,
            .root_cache = &root_cache,
        };
        // カウンターフォー耐性検証は depth 0 の候補採用時（`findVCTSequenceRecursive`）に
        // 攻め手ごとに行う。旧実装は「見つかった手順」を事後検証し、非耐性なら
        // 反復深化ごと打ち切って VCF-only に落としていたが、
        // (a) 同じ深さで別の先頭手（耐性あり）が非耐性候補の α 値で刈られている、
        // (b) より深い反復でしか見つからない別の先頭手がある、
        // の両方を取りこぼしていた（idx6: 深さ 3 で非耐性の J10 を拾って中断し、
        // 深さ 5 以上で成立する J9 に到達しなかった）。
        const found = findVCTSequenceRecursive(cells, color, 0, depth, search_limiter, &result.sequence, &seq_len, &context, SEQ_LEN_UNBOUNDED);
        if (found) {
            result.len = seq_len;
            result.is_forbidden_trap = context.is_forbidden_trap;
            result.found = true;
            result.branch_count = context.branch_count;
            var bi: u8 = 0;
            while (bi < context.branch_count) : (bi += 1) {
                result.branches[bi] = context.branches[bi];
            }
            // 再帰で構築した詰み木の root（collect_branches 時のみ）
            result.tree_root = context.out_node;
            return result;
        }
    }
    return result;
}

/// VCF-onlyフォールバック: 相手にVCT阻害要因があるとき
fn tryVCFOnly(cells: []Cell, color: Cell, limiter: *TimeLimiter, result: *VCTSequenceResult, collect_branches: bool) VCTSequenceResult {
    const vcf_seq = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_mod.VCF_MAX_DEPTH, 0, 0, limiter);
    if (vcf_seq.found) {
        var i: u8 = 0;
        while (i < vcf_seq.len) : (i += 1) {
            result.sequence[i] = vcf_seq.sequence[i];
        }
        result.len = vcf_seq.len;
        result.is_forbidden_trap = vcf_seq.is_forbidden_trap;
        result.found = true;
        // VCF-only は線形手順 → 線形チェイン木
        if (collect_branches) result.tree_root = g_tree_arena.buildLinearChain(result.sequence[0..], result.len);
    }
    return result.*;
}

/// VCT手順の再帰探索
///
/// `max_len` は「この部分木が返してよい手順長の上限（この値未満）」。
/// 呼び出し元がすでに長さ `max_len` の手順を持っているなら、それ以上に長い
/// 手順は採用されないので、途中で打ち切ってよい（手順長の α カット。issue #122）。
/// 最短性は保存される（純粋に「採用されない枝」だけを捨てる健全カット）。
/// 上限なしは `SEQ_LEN_UNBOUNDED`。
fn findVCTSequenceRecursive(
    cells: []Cell,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
    sequence: *[64]Position,
    seq_len: *u8,
    context: *VCTRecursiveContext,
    max_len: u8,
) bool {
    if (depth >= max_depth) return false;
    if (limiter.exceeded()) return false;
    // 根（depth 0）は耐性検証や `RootCache` に依存するので覚えない。収集モードは木を作るので引かない。
    // 手順が要るので「成立」は引かず、「不成立」だけを引く。
    const use_tt = vcf_mod.ttActive() and depth > 0 and !context.collect_branches and context.root_cache == null;
    if (!use_tt) return findVCTSequenceExpand(cells, color, depth, max_depth, limiter, sequence, seq_len, context, max_len);
    const key = vctTTKey(cells, color, depth, .sequence);
    if (vctTTProbe(key, max_depth, max_len) == .not_found) return false;
    const found = findVCTSequenceExpand(cells, color, depth, max_depth, limiter, sequence, seq_len, context, max_len);
    // 予算切れの「なし」は確定ではないので覚えない
    if (found or !limiter.exceeded()) vctTTStore(key, found, max_depth, max_len);
    return found;
}

/// `findVCTSequenceRecursive` の 1 節点の展開（置換表を引いた後の本体）
fn findVCTSequenceExpand(
    cells: []Cell,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
    sequence: *[64]Position,
    seq_len: *u8,
    context: *VCTRecursiveContext,
    max_len: u8,
) bool {
    // 採用されうる最短の手順は「五連 1 手」＝長さ 1 なので、max_len<=1 では
    // どんな手順も採用されない。重い VCF 探索に入る前に落とす（issue #122 レバー2）。
    if (max_len <= 1) return false;

    // VCF手順に委譲。
    //
    // 探索深さを `max_len / 2` で頭打ちにする案（レビュー should-6(b)）は**採らない**。
    // このノードの意味論は「VCF があればそれを返す / 無ければ脅威手を探索する」で、
    // 深さを絞ると「VCF は在るが長すぎる」と「VCF が無い」を区別できなくなり、
    // 前者のとき脅威手探索に落ちて**より短い別解**を返してしまう（＝結果が変わる）。
    // 長すぎる VCF はここで false にして親に捨てさせるのが α カットの健全な形。
    const vcf_seq = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_mod.VCF_MAX_DEPTH, 0, 0, limiter);
    if (vcf_seq.found and vcf_seq.len >= max_len) return false;
    if (vcf_seq.found) {
        var i: u8 = 0;
        while (i < vcf_seq.len) : (i += 1) {
            if (seq_len.* + i < 64) {
                sequence[seq_len.* + i] = vcf_seq.sequence[i];
            }
        }
        seq_len.* += vcf_seq.len;
        if (vcf_seq.is_forbidden_trap) {
            context.is_forbidden_trap = true;
        }
        // VCF は受け一意の線形手順 → 線形チェイン木
        if (context.collect_branches) context.out_node = g_tree_arena.buildLinearChain(vcf_seq.sequence[0..], vcf_seq.len);
        return true;
    }

    const opponent = color.opposite();

    var threat_buf: [225]Position = undefined;
    const threat_moves = findThreatMovesCounted(cells, color, &threat_buf);
    const threat_count = threat_moves.total;
    if (threat_count == 0) return false;

    // 最短手順の候補を保持（全脅威手を試して最短を選ぶ）
    var best_seq: [64]Position = undefined;
    // 「これ未満の長さでなければ採用しない」上限。呼び出し元の α 値で初期化し、
    // 短い手順が見つかるたびに絞り込む（issue #122 レバー2）。
    var best_seq_len: u8 = max_len;
    var best_root: u16 = ft.TREE_TERMINAL;
    var best_context = VCTRecursiveContext{
        .is_forbidden_trap = false,
        .collect_branches = context.collect_branches,
        .branches = undefined,
        .branch_count = 0,
    };
    var has_best = false;

    // 収集モードの二段構え: 先に非収集の探索でこの局面の攻め手を決め、
    // 全受け展開（木の構築）はその 1 手に絞る。全攻め手を全受け展開すると、
    // 成立しない攻め手や浅い反復でも非収集の十数倍の仕事になるため。
    // 非収集で手順が無いなら木も無い。絞った展開が成立しなかったとき
    // （受け後の判定が非収集と収集で食い違う場合）だけ、全攻め手の展開に戻る。
    //
    // 仕様: 根の耐性検証は非収集が「最初の受けの手順」、収集が「最短の受けの手順」を
    // 見るので、非収集では不成立・収集でのみ成立する局面が理論上ありうる。その場合は
    // 木を出さない（非収集の探索＝対局エンジンの判断と揃える）。
    var restrict: ?Position = null;
    // 絞った展開で棄却済みの攻め手（全展開に戻ったとき再展開しない）
    var rejected: ?Position = null;
    if (context.collect_branches) {
        // 収集モードは常に上限なしで呼ばれる前提（有限だと、最初の受け基準の
        // 非収集の手順長が収集側より長くなって偽の不成立になりうる）。
        std.debug.assert(max_len == SEQ_LEN_UNBOUNDED);
        var probe_context = VCTRecursiveContext{
            .is_forbidden_trap = false,
            .collect_branches = false,
            .branches = undefined,
            .branch_count = 0,
            .mode = context.mode,
            .root_cache = context.root_cache,
        };
        var probe_seq: [64]Position = undefined;
        var probe_len: u8 = 0;
        if (!findVCTSequenceRecursive(cells, color, depth, max_depth, limiter, &probe_seq, &probe_len, &probe_context, max_len)) return false;
        if (probe_len > 0) restrict = probe_seq[0];
    }

    // 根で相手が活三/ミセ手を持つなら、展開する手は `RootCache` が決める
    const root_restricted = depth == 0 and context.root_cache != null and context.root_cache.?.restricted;

    while (true) {
        for (0..threat_count) |ti| {
            // 受けのある攻め手の候補手順長は最短でも 3（攻め手 + 受け手 + 継続 1 手）。
            // すでに 3 以下の手順を持っているなら、残りの攻め手は改善しえない。
            // ただし「1 手で終わる攻め手」（五連・受け不能）は best を経由せず即 return
            // するので、それが混ざる四の区間（buf は四→活三の順）を抜けてから適用する。
            if (ti >= @as(usize, threat_moves.four_count) and best_seq_len <= 3) break;

            // 三の攻め手に入る直前で一度だけ判定（buf は四→活三の順）。
            // 相手が活三/ミセ手/（根に近いノードでは）VCF を持つなら三で追っても
            // 手順が崩壊するため、残り（すべて三）は打ち切る。四で受けを強制して
            // 相手の脅威を潰してから三で追う手順は、四を先に試すことで保存される。
            // 石は未配置・アリーナも未取得の位置なので break して安全。
            // depth 0 は同一盤面をエントリ（findVCTSequence）がフル深度で判定済みで、
            // 活三/ミセ手の根では展開してよい三（相手の脅威を止める三）を `RootCache` に
            // 集めてある。止める三を根に限る理由は `hasVCT` のコメントを参照。
            // それ以外の depth 0 は安い述語だけにする（反復ごとにプローブを重ねない）。
            const in_threes = ti >= @as(usize, threat_moves.four_count);
            if (ti == @as(usize, threat_moves.four_count) and !root_restricted) {
                const strength: ThreatCheck = if (depth == 0) .cheap else .{ .shallow = depth };
                if (classifyOpponentThreat(cells, opponent, strength, limiter) != .none) break;
            }

            const move = threat_buf[ti];
            if (restrict) |only| {
                if (move.row != only.row or move.col != only.col) continue;
            }
            if (rejected) |skip| {
                if (move.row == skip.row and move.col == skip.col) continue;
            }
            if (root_restricted and !context.root_cache.?.allowsRootMove(move, !in_threes)) continue;

            // 根の三で、手順に依存しない崩壊条件（相手の CF で五 / 活四 / strict の
            // ブロック非四 / ブロック後の相手即勝ち）が成立するものは、どんな手順でも
            // 採用時の耐性検証で棄却されるので展開しない。結果は反復をまたいで記憶する。
            if (depth == 0 and in_threes) {
                if (context.root_cache) |cache| {
                    const move_cell = @as(u16, move.row) * BOARD_SIZE + move.col;
                    if (cache.states[move_cell] == .unknown) {
                        cache.states[move_cell] = if (rootThreeBrokenByCounterFour(cells, color, move, context.mode, limiter)) .broken else .ok;
                    }
                    if (cache.states[move_cell] == .broken) continue;
                }
            }

            // 攻め手 1 手 = 1 ノード（#119）。予算切れなら「ここまでの best」を返す。
            limiter.bump();
            if (limiter.exceeded()) break;

            // この脅威手の探索でアリーナへ積むノードの起点。採用されなければ巻き戻す。
            const threat_snap = g_tree_arena.snapshot();
            const move_idx = @as(u16, move.row) * BOARD_SIZE + move.col;
            cells[move_idx] = color;
            bitboard.placeStone(move.row, move.col, color);

            // 五連チェック — 1手で終わるので即返却（これ以上短い手順はない）
            if (forbidden.checkFive(cells, move.row, move.col, color)) {
                cells[move_idx] = .empty;
                bitboard.removeStone(move.row, move.col);
                sequence[seq_len.*] = move;
                seq_len.* += 1;
                // 五連で終端（受けなし）
                if (context.collect_branches) context.out_node = g_tree_arena.addNode(move, 0, 0);
                return true;
            }

            // issue #130: 3 値なので「脅威でない手」を勝ちにできない（`isThreat` の再計算も不要）
            const defense_positions = switch (getThreatDefensePositions(cells, move.row, move.col, color)) {
                .unstoppable => {
                    cells[move_idx] = .empty;
                    bitboard.removeStone(move.row, move.col);
                    // 1手で終わるので即返却
                    sequence[seq_len.*] = move;
                    seq_len.* += 1;
                    // 受け不能の脅威で終端
                    if (context.collect_branches) context.out_node = g_tree_arena.addNode(move, 0, 0);
                    return true;
                },
                .no_threat => {
                    cells[move_idx] = .empty;
                    bitboard.removeStone(move.row, move.col);
                    continue;
                },
                .positions => |p| p,
            };

            // 全防御に対してVCTが継続するかチェック
            var all_defense_leads_to_vct = true;
            var defense_entries: [MAX_DEFENSE_ENTRIES]DefenseSeqEntry = undefined;
            var defense_entry_count: u8 = 0;
            var first_defense_seq: [64]Position = undefined;
            var first_defense_seq_len: u8 = 0;
            var has_first_defense = false;

            for (0..defense_positions.len) |j| {
                const dp = defense_positions.items[j];

                if (color == .white) {
                    const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
                    if (fr != .none) continue;
                }

                const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
                cells[def_idx] = opponent;
                bitboard.placeStone(dp.row, dp.col, opponent);

                const ct = checkDefenseCounterThreat(cells, dp.row, dp.col, opponent);

                if (ct == .win) {
                    cells[def_idx] = .empty;
                    bitboard.removeStone(dp.row, dp.col);
                    all_defense_leads_to_vct = false;
                    break;
                }

                // ct=four: ブロック配置
                if (ct == .four) {
                    const block_pos = counterFourBlock(cells, dp, opponent);
                    if (block_pos == null) {
                        cells[def_idx] = .empty;
                        bitboard.removeStone(dp.row, dp.col);
                        all_defense_leads_to_vct = false;
                        break;
                    }
                    const bp = block_pos.?;

                    const block_ok = switch (classifyBlock(cells, bp, color, depth, limiter)) {
                        .stop => {
                            cells[def_idx] = .empty;
                            bitboard.removeStone(dp.row, dp.col);
                            all_defense_leads_to_vct = false;
                            break;
                        },
                        // ブロック石が五 → その場で勝ち（issue #140）。手順はブロック石で確定。
                        .win_now => blockWinSeqResult(),
                        .continue_search => blk: {
                            const block_idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;
                            cells[block_idx] = color;
                            bitboard.placeStone(bp.row, bp.col, color);
                            const seq_result = processBlockDefensesSeq(cells, bp, color, depth, max_depth, limiter, context.collect_branches or !has_first_defense);
                            cells[block_idx] = .empty;
                            bitboard.removeStone(bp.row, bp.col);
                            break :blk seq_result;
                        },
                    };

                    if (block_ok.found) {
                        if (pushDefenseEntry(&defense_entries, &defense_entry_count, context.collect_branches)) |entry| {
                            entry.defense = dp;
                            entry.seq[0] = bp;
                            var si: u8 = 0;
                            while (si < block_ok.seq_len) : (si += 1) {
                                entry.seq[1 + si] = block_ok.seq[si];
                            }
                            entry.seq_len = 1 + block_ok.seq_len;
                            entry.child_branch_count = 0;
                            entry.is_forbidden_trap = block_ok.is_forbidden_trap;
                            // ブロック四追いは受け一意の線形手順 → 線形チェイン木
                            entry.child_node = g_tree_arena.buildLinearChain(entry.seq[0..], entry.seq_len);
                        }
                        if (!has_first_defense and block_ok.seq_len_valid) {
                            first_defense_seq[0] = dp;
                            first_defense_seq[1] = bp;
                            var si: u8 = 0;
                            while (si < block_ok.seq_len) : (si += 1) {
                                first_defense_seq[2 + si] = block_ok.seq[si];
                            }
                            first_defense_seq_len = 2 + block_ok.seq_len;
                            has_first_defense = true;
                        }
                    }

                    cells[def_idx] = .empty;
                    bitboard.removeStone(dp.row, dp.col);

                    if (!block_ok.found) {
                        all_defense_leads_to_vct = false;
                        break;
                    }
                    continue;
                }

                if (ct == .three) {
                    // ct=three: VCFのみで勝てるか
                    const vcf_depth = @min(CT_THREE_VCF_MAX_DEPTH, vcf_mod.VCF_MAX_DEPTH);
                    if (context.collect_branches or !has_first_defense) {
                        const vcf_result = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_depth, 0, 0, limiter);
                        if (!vcf_result.found) {
                            cells[def_idx] = .empty;
                            bitboard.removeStone(dp.row, dp.col);
                            all_defense_leads_to_vct = false;
                            break;
                        }
                        if (pushDefenseEntry(&defense_entries, &defense_entry_count, context.collect_branches)) |entry| {
                            entry.defense = dp;
                            var si: u8 = 0;
                            while (si < vcf_result.len) : (si += 1) {
                                entry.seq[si] = vcf_result.sequence[si];
                            }
                            entry.seq_len = vcf_result.len;
                            entry.child_branch_count = 0;
                            entry.is_forbidden_trap = vcf_result.is_forbidden_trap;
                            // 三防御後の VCF は受け一意の線形手順 → 線形チェイン木
                            entry.child_node = g_tree_arena.buildLinearChain(entry.seq[0..], entry.seq_len);
                        }
                        if (!has_first_defense) {
                            first_defense_seq[0] = dp;
                            var si: u8 = 0;
                            while (si < vcf_result.len) : (si += 1) {
                                first_defense_seq[1 + si] = vcf_result.sequence[si];
                            }
                            first_defense_seq_len = 1 + vcf_result.len;
                            has_first_defense = true;
                        }
                    } else {
                        if (!vcf_mod.hasVCF(cells, color, 0, limiter, vcf_depth)) {
                            cells[def_idx] = .empty;
                            bitboard.removeStone(dp.row, dp.col);
                            all_defense_leads_to_vct = false;
                            break;
                        }
                    }
                    cells[def_idx] = .empty;
                    bitboard.removeStone(dp.row, dp.col);
                    continue;
                }

                // ct=none: 通常の再帰
                if (context.collect_branches or !has_first_defense) {
                    var sub_context = VCTRecursiveContext{
                        .is_forbidden_trap = false,
                        .collect_branches = context.collect_branches,
                        .branches = undefined,
                        .branch_count = 0,
                        .mode = context.mode,
                    };
                    var sub_seq: [64]Position = undefined;
                    var sub_len: u8 = 0;
                    // 手順長の α カット（issue #122 レバー2）。
                    // この攻め手の候補手順長は `1（攻め手）+ 1（受け手）+ sub_len` なので、
                    // `sub_len >= best_seq_len - 2` の部分木は採用されない＝探索不要。
                    // 収集モードは全受けを完全展開して木を作る必要があり、この節点の
                    // 候補長は「最短の受け」で決まるため、長い受けを打ち切ると
                    // 「受けきれない」と誤判定しうる。よって非収集モードにのみ適用する。
                    const sub_max_len: u8 = if (context.collect_branches)
                        SEQ_LEN_UNBOUNDED
                    else if (best_seq_len > 2) best_seq_len - 2 else 0;
                    const found = findVCTSequenceRecursive(cells, color, depth + 1, max_depth, limiter, &sub_seq, &sub_len, &sub_context, sub_max_len);

                    cells[def_idx] = .empty;
                    bitboard.removeStone(dp.row, dp.col);

                    if (!found) {
                        all_defense_leads_to_vct = false;
                        break;
                    }

                    if (pushDefenseEntry(&defense_entries, &defense_entry_count, context.collect_branches)) |entry| {
                        entry.defense = dp;
                        var si: u8 = 0;
                        while (si < sub_len) : (si += 1) {
                            entry.seq[si] = sub_seq[si];
                        }
                        entry.seq_len = sub_len;
                        entry.child_branch_count = sub_context.branch_count;
                        var bi: u8 = 0;
                        while (bi < sub_context.branch_count) : (bi += 1) {
                            entry.child_branches[bi] = sub_context.branches[bi];
                        }
                        entry.is_forbidden_trap = sub_context.is_forbidden_trap;
                        // ct=none: 子は再帰で構築した部分木
                        entry.child_node = sub_context.out_node;
                    } else if (sub_context.is_forbidden_trap) {
                        context.is_forbidden_trap = true;
                    }
                    if (!has_first_defense) {
                        first_defense_seq[0] = dp;
                        var si: u8 = 0;
                        while (si < sub_len) : (si += 1) {
                            first_defense_seq[1 + si] = sub_seq[si];
                        }
                        first_defense_seq_len = 1 + sub_len;
                        has_first_defense = true;
                    }
                } else {
                    // hasVCTでチェックのみ
                    const vct_ok = hasVCT(cells, color, depth + 1, limiter, max_depth);
                    cells[def_idx] = .empty;
                    bitboard.removeStone(dp.row, dp.col);
                    if (!vct_ok) {
                        all_defense_leads_to_vct = false;
                        break;
                    }
                }
            }

            if (all_defense_leads_to_vct and in_threes) {
                all_defense_leads_to_vct = counterFoursHold(cells, move, color, depth, max_depth, limiter, 0);
            }

            cells[move_idx] = .empty;
            bitboard.removeStone(move.row, move.col);

            var kept = false;
            if (all_defense_leads_to_vct and defense_positions.len > 0 and has_first_defense) {
                // この脅威手での手順長を計算
                var candidate_seq: [64]Position = undefined;
                var candidate_len: u8 = 0;
                var candidate_context = VCTRecursiveContext{
                    .is_forbidden_trap = false,
                    .collect_branches = context.collect_branches,
                    .branches = undefined,
                    .branch_count = 0,
                };
                var candidate_root: u16 = ft.TREE_TERMINAL;

                if (context.collect_branches and defense_entry_count > 0) {
                    const shortest_idx = selectShortestDefense(&defense_entries, defense_entry_count);
                    buildBranches(&defense_entries, defense_entry_count, shortest_idx, &candidate_seq, &candidate_len, move, &candidate_context);

                    // アリーナ: この攻め手ノードを構築。defenses[0] = 最短防御（前出し）。
                    var tree_defenses: [MAX_DEFENSE_ENTRIES]ft.TreeDefense = undefined;
                    var ei: u8 = 0;
                    while (ei < defense_entry_count) : (ei += 1) {
                        tree_defenses[ei] = .{
                            .defender = defense_entries[ei].defense,
                            .child_node = defense_entries[ei].child_node,
                        };
                    }
                    candidate_root = g_tree_arena.addNodeMainFirst(move, tree_defenses[0..defense_entry_count], shortest_idx);
                } else {
                    candidate_seq[0] = move;
                    candidate_len = 1;
                    var fi: u8 = 0;
                    while (fi < first_defense_seq_len) : (fi += 1) {
                        if (candidate_len < 64) {
                            candidate_seq[candidate_len] = first_defense_seq[fi];
                            candidate_len += 1;
                        }
                    }
                }

                // カウンターフォー耐性検証（根の攻め手のみ）: 活三を打つ段階で相手の
                // カウンターフォーが残り手順を破壊するなら、この攻め手は VCT 不成立として
                // 候補にしない（best / α 値を更新しない）。ここで弾くことで、他の攻め手が
                // 非耐性候補の α 値で刈られず、反復深化も継続する。
                // 石は攻め手・受け手とも戻した後なので盤面は根の状態。
                //
                // 手順非依存の崩壊条件は展開前に `root_cache` で除外済みなので、ここに
                // 来る非耐性は手順依存（`checkSequenceBreaksByCF`）のもの。手順は反復ごとに
                // 変わりうるため初手でのメモ化はせず、反復ごとに再検証する。
                // 採用され得ない長さの候補には検証（VCF プローブを含む）を走らせない。
                //
                // 止める三（根が制限されているときの三）は、反撃の四をはさまれても詰むかを
                // 読み直す（`blockingThreeSurvivesCounterFours`。採用され得る候補だけに走らせる）。
                const accepted = candidate_len < best_seq_len and
                    (depth != 0 or (isResilientToCounterFours(cells, color, candidate_seq[0..candidate_len], context.mode, limiter) and
                        (!(root_restricted and in_threes) or context.root_cache.?.survivesCounterFours(cells, color, move, max_depth, limiter))));

                // 最短の候補を保持（α 値の更新も兼ねる）
                if (accepted) {
                    var ci: u8 = 0;
                    while (ci < candidate_len) : (ci += 1) {
                        best_seq[ci] = candidate_seq[ci];
                    }
                    best_seq_len = candidate_len;
                    best_context = candidate_context;
                    best_root = candidate_root;
                    has_best = true;
                    kept = true;
                }
            }
            // 採用しなかった脅威手のアリーナノードは破棄（superseded best は dead node として残り
            // シリアライズ時の compact で除外される）
            if (context.collect_branches and !kept) {
                g_tree_arena.rollback(threat_snap);
            }
        }
        if (has_best or restrict == null) break;
        rejected = restrict;
        restrict = null;
    }

    if (has_best) {
        var ci: u8 = 0;
        while (ci < best_seq_len) : (ci += 1) {
            if (seq_len.* < 64) {
                sequence[seq_len.*] = best_seq[ci];
                seq_len.* += 1;
            }
        }
        context.is_forbidden_trap = best_context.is_forbidden_trap;
        context.branch_count = best_context.branch_count;
        var bi: u8 = 0;
        while (bi < best_context.branch_count) : (bi += 1) {
            context.branches[bi] = best_context.branches[bi];
        }
        context.out_node = best_root;
        return true;
    }

    return false;
}

/// ブロック防御のシーケンス版結果
const BlockDefSeqResult = struct {
    found: bool,
    seq: [64]Position,
    seq_len: u8,
    seq_len_valid: bool,
    is_forbidden_trap: bool,
};

/// ブロック石が五を作った（`block_ct == .win`）ときの手順収集結果（issue #140）
///
/// 五を作った時点で攻撃側の勝ちなので、ブロック石より先の手順は存在しない。
/// 呼び出し元がブロック石自身を手順の先頭に積むため、ここは空手順で `found` を立てる。
fn blockWinSeqResult() BlockDefSeqResult {
    return BlockDefSeqResult{
        .found = true,
        .seq = undefined,
        .seq_len = 0,
        .seq_len_valid = true,
        .is_forbidden_trap = false,
    };
}

/// processBlockDefenses のシーケンス収集版
fn processBlockDefensesSeq(
    cells: []Cell,
    block_pos: Position,
    color: Cell,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
    need_sequence: bool,
) BlockDefSeqResult {
    var result = BlockDefSeqResult{
        .found = false,
        .seq = undefined,
        .seq_len = 0,
        .seq_len_valid = false,
        .is_forbidden_trap = false,
    };

    const opponent = color.opposite();
    const block_def_positions = switch (getThreatDefensePositions(cells, block_pos.row, block_pos.col, color)) {
        // 防御不可 → ブロックの脅威で勝ち
        .unstoppable => {
            result.found = true;
            result.seq_len_valid = true;
            return result;
        },
        .no_threat => {
            assertBlockHasThreat();
            result.found = true;
            result.seq_len_valid = true;
            return result;
        },
        .positions => |p| p,
    };

    var longest_seq: [64]Position = undefined;
    var longest_len: u8 = 0;
    var has_longest = false;

    for (0..block_def_positions.len) |i| {
        const bd_pos = block_def_positions.items[i];

        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, bd_pos.row, bd_pos.col);
            if (fr != .none) continue;
        }

        const bd_idx = @as(u16, bd_pos.row) * BOARD_SIZE + bd_pos.col;
        cells[bd_idx] = opponent;
        bitboard.placeStone(bd_pos.row, bd_pos.col, opponent);

        const bd_ct = checkDefenseCounterThreat(cells, bd_pos.row, bd_pos.col, opponent);

        if (bd_ct == .win) {
            cells[bd_idx] = .empty;
            bitboard.removeStone(bd_pos.row, bd_pos.col);
            return result; // found=false
        }

        if (need_sequence) {
            const sub = buildBlockDefSubSequence(bd_ct, cells, color, bd_pos, depth, max_depth, limiter);
            cells[bd_idx] = .empty;
            bitboard.removeStone(bd_pos.row, bd_pos.col);
            if (!sub.found) return result;
            // candidate = [bd_pos, sub.seq...]
            const candidate_len = 1 + sub.seq_len;
            if (!has_longest or candidate_len > longest_len) {
                longest_seq[0] = bd_pos;
                var si: u8 = 0;
                while (si < sub.seq_len) : (si += 1) {
                    longest_seq[1 + si] = sub.seq[si];
                }
                longest_len = candidate_len;
                has_longest = true;
                result.is_forbidden_trap = sub.is_forbidden_trap;
            }
        } else {
            const vct_ok = evaluateCounterThreat(bd_ct, cells, color, bd_pos, depth, limiter, max_depth);
            cells[bd_idx] = .empty;
            bitboard.removeStone(bd_pos.row, bd_pos.col);
            if (!vct_ok) return result;
        }
    }

    result.found = true;
    if (has_longest) {
        var si: u8 = 0;
        while (si < longest_len) : (si += 1) {
            result.seq[si] = longest_seq[si];
        }
        result.seq_len = longest_len;
        result.seq_len_valid = true;
    }
    return result;
}

/// ブロック防御のサブシーケンス構築
const SubSeqResult = struct {
    found: bool,
    seq: [64]Position,
    seq_len: u8,
    is_forbidden_trap: bool,
};

fn buildBlockDefSubSequence(
    ct: CounterThreat,
    cells: []Cell,
    color: Cell,
    defense_pos: Position,
    depth: u8,
    max_depth: u8,
    limiter: *TimeLimiter,
) SubSeqResult {
    var result = SubSeqResult{
        .found = false,
        .seq = undefined,
        .seq_len = 0,
        .is_forbidden_trap = false,
    };

    switch (ct) {
        .win => return result,
        .three => {
            const vcf_depth = @min(CT_THREE_VCF_MAX_DEPTH, vcf_mod.VCF_MAX_DEPTH);
            const vcf_result = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_depth, 0, 0, limiter);
            if (!vcf_result.found) return result;
            var i: u8 = 0;
            while (i < vcf_result.len) : (i += 1) {
                result.seq[i] = vcf_result.sequence[i];
            }
            result.seq_len = vcf_result.len;
            result.is_forbidden_trap = vcf_result.is_forbidden_trap;
            result.found = true;
            return result;
        },
        .four => {
            const opponent = color.opposite();
            const nested_block = counterFourBlock(cells, defense_pos, opponent);
            if (nested_block == null) return result;
            const nb = nested_block.?;

            const nested = switch (classifyBlock(cells, nb, color, depth +| 1, limiter)) {
                .stop => return result,
                // ブロック石が五 → その場で勝ち（issue #140）。手順は nb で確定。
                .win_now => blockWinSeqResult(),
                .continue_search => blk: {
                    const nb_idx = @as(u16, nb.row) * BOARD_SIZE + nb.col;
                    cells[nb_idx] = color;
                    bitboard.placeStone(nb.row, nb.col, color);
                    const seq_result = processBlockDefensesSeq(cells, nb, color, depth + 1, max_depth, limiter, true);
                    cells[nb_idx] = .empty;
                    bitboard.removeStone(nb.row, nb.col);
                    break :blk seq_result;
                },
            };
            if (!nested.found) return result;

            result.seq[0] = nb;
            var i: u8 = 0;
            while (i < nested.seq_len) : (i += 1) {
                result.seq[1 + i] = nested.seq[i];
            }
            result.seq_len = 1 + nested.seq_len;
            result.is_forbidden_trap = nested.is_forbidden_trap;
            result.found = true;
            return result;
        },
        .none => {
            var sub_seq: [64]Position = undefined;
            var sub_len: u8 = 0;
            var sub_context = VCTRecursiveContext{
                .is_forbidden_trap = false,
                .collect_branches = false,
                .branches = undefined,
                .branch_count = 0,
            };
            const found = findVCTSequenceRecursive(cells, color, depth + 1, max_depth, limiter, &sub_seq, &sub_len, &sub_context, SEQ_LEN_UNBOUNDED);
            if (!found) return result;
            var i: u8 = 0;
            while (i < sub_len) : (i += 1) {
                result.seq[i] = sub_seq[i];
            }
            result.seq_len = sub_len;
            result.is_forbidden_trap = sub_context.is_forbidden_trap;
            result.found = true;
            return result;
        },
    }
}

/// 最短の防御継続を選択（攻撃側の最短勝ちラインをメインPVにする）
fn selectShortestDefense(entries: *const [MAX_DEFENSE_ENTRIES]DefenseSeqEntry, count: u8) u8 {
    var shortest_idx: u8 = 0;
    var shortest_len: u8 = if (count > 0) entries[0].seq_len else 0;
    var i: u8 = 1;
    while (i < count) : (i += 1) {
        if (entries[i].seq_len < shortest_len) {
            shortest_len = entries[i].seq_len;
            shortest_idx = i;
        }
    }
    return shortest_idx;
}

/// メインPVとサイド分岐を構築
fn buildBranches(
    entries: *const [MAX_DEFENSE_ENTRIES]DefenseSeqEntry,
    entry_count: u8,
    main_idx: u8,
    sequence: *[64]Position,
    seq_len: *u8,
    move: Position,
    context: *VCTRecursiveContext,
) void {
    const main_entry = entries[main_idx];
    const defense_index_in_seq = seq_len.* + 1; // +1 for attack move

    if (main_entry.is_forbidden_trap) {
        context.is_forbidden_trap = true;
    }

    // push attack move
    sequence[seq_len.*] = move;
    seq_len.* += 1;
    // push defense + continuation
    sequence[seq_len.*] = main_entry.defense;
    seq_len.* += 1;
    var si: u8 = 0;
    while (si < main_entry.seq_len) : (si += 1) {
        if (seq_len.* < 64) {
            sequence[seq_len.*] = main_entry.seq[si];
            seq_len.* += 1;
        }
    }

    // メインPVの子分岐を親に統合
    const sub_seq_offset = defense_index_in_seq + 1;
    var ci: u8 = 0;
    while (ci < main_entry.child_branch_count) : (ci += 1) {
        if (context.branch_count < 20) {
            var branch = main_entry.child_branches[ci];
            branch.defense_index = @intCast(sub_seq_offset + branch.defense_index);
            context.branches[context.branch_count] = branch;
            context.branch_count += 1;
        }
    }

    // 残りの防御を分岐として記録
    var ei: u8 = 0;
    while (ei < entry_count) : (ei += 1) {
        if (ei == main_idx) {
            ei += 0; // skip
            continue;
        }
        if (context.branch_count >= 20) break;
        const entry = entries[ei];
        var branch = VCTBranch{
            .defense_index = @intCast(defense_index_in_seq),
            .defense_move = entry.defense,
            .continuation = undefined,
            .continuation_len = @min(entry.seq_len, 16),
        };
        var bi: u8 = 0;
        while (bi < branch.continuation_len) : (bi += 1) {
            branch.continuation[bi] = entry.seq[bi];
        }
        context.branches[context.branch_count] = branch;
        context.branch_count += 1;
    }
}

// =============================================================================
// findVCTSequenceFromFirstMove
// =============================================================================

/// 止める三の反撃の四の読み直しの入れ子の上限（超えたら読み直さず、従来の近似に任せる）
const BLOCKING_THREE_CF_MAX_NEST: u8 = 1;
/// 読み直しの入れ子の深さ（WASM は単一スレッド。最上位の入口で 0 に戻す）
var g_blocking_cf_nest: u8 = 0;

/// 止める三 `move` が、相手の反撃の四をはさまれても詰むか
///
/// 受けの探索は三の止め点だけを受けとして読み、三と別の場所への反撃の四は
/// `rootThreeBrokenByCounterFour` / `isResilientToCounterFours` の近似で判定する。
/// 止める三では、止められた相手の三が反撃の四の材料になる。相手は四をはさんでから
/// 止め点を打ち、その止めが新たな脅威を作る受けが生じるが、近似はこれを見逃す。
/// そこで相手の四 cf と自分の止め bp を先に置いた局面で、`move` から詰むかを
/// 初手検証で読み直す（着手順が違っても局面は同じ）。入れ子は `BLOCKING_THREE_CF_MAX_NEST`
/// 段までで、それより深い読み直しは行わず従来の近似に任せる（四を2本以上はさむ受けは見ない）。
/// 三の止め点に打つ四は本探索が受け（`ct == .four`）として読んでいるので、読み直さない。
/// 読み直しの中の耐性検証と継続は、呼び出し元が strict でも `.lenient` で動く
/// （追加の条件なので判定を緩めることはない）。予算切れは詰みとみなさない。
fn blockingThreeSurvivesCounterFours(
    cells: []Cell,
    color: Cell,
    move: Position,
    max_depth: u8,
    limiter: *TimeLimiter,
) bool {
    if (g_blocking_cf_nest >= BLOCKING_THREE_CF_MAX_NEST) return true;
    g_blocking_cf_nest += 1;
    defer g_blocking_cf_nest -= 1;

    const opponent = color.opposite();
    const move_idx = @as(u16, move.row) * BOARD_SIZE + move.col;
    cells[move_idx] = color;
    bitboard.placeStone(move.row, move.col, color);
    defer {
        cells[move_idx] = .empty;
        bitboard.removeStone(move.row, move.col);
    }

    // 三の止め点（本探索が受けとして読む点）
    const defense_points: PositionList = switch (getThreatDefensePositions(cells, move.row, move.col, color)) {
        .positions => |p| p,
        .unstoppable => return true,
        .no_threat => return false,
    };

    var four_buf: [225]Position = undefined;
    const four_count = vcf_mod.findFourMoves(cells, opponent, &four_buf);

    four_loop: for (four_buf[0..four_count]) |cf| {
        for (defense_points.items[0..defense_points.len]) |dp| {
            if (dp.row == cf.row and dp.col == cf.col) continue :four_loop;
        }
        if (limiter.exceeded()) return false;
        const cf_idx = @as(u16, cf.row) * BOARD_SIZE + cf.col;
        cells[cf_idx] = opponent;
        bitboard.placeStone(cf.row, cf.col, opponent);
        defer {
            cells[cf_idx] = .empty;
            bitboard.removeStone(cf.row, cf.col);
        }
        if (forbidden.checkFive(cells, cf.row, cf.col, opponent)) return false;
        // 活四（止めが無い）は崩壊
        const bp = counterFourBlock(cells, cf, opponent) orelse return false;
        if (color == .black and forbidden.checkForbiddenMove(cells, bp.row, bp.col) != .none) return false;

        const bp_idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;
        cells[bp_idx] = color;
        bitboard.placeStone(bp.row, bp.col, color);
        defer {
            cells[bp_idx] = .empty;
            bitboard.removeStone(bp.row, bp.col);
        }
        // 止めが五なら、この四は手順を崩さない
        if (forbidden.checkFive(cells, bp.row, bp.col, color)) continue;

        // move を外し、cf・bp を置いた局面で move から詰むか
        cells[move_idx] = .empty;
        bitboard.removeStone(move.row, move.col);
        defer {
            cells[move_idx] = color;
            bitboard.placeStone(move.row, move.col, color);
        }
        if (!fromFirstMoveSearch(cells, move, color, max_depth, limiter, false, true).found) return false;
    }
    return true;
}

/// 初手検証（`findVCTSequenceFromFirstMove` / `isVCTFirstMove`）の入口判定
const FirstMoveGate = enum {
    /// 相手に VCF がある / 相手に活三・ミセ手があるのに、初手が四・五か、脅威を止めない三
    /// か、止めても手順に依存しない反撃の四で崩れる三 → 追い詰めの初手ではない
    reject,
    /// 相手に脅威がない（従来どおりの検証）
    plain,
    /// 相手の活三/ミセ手を止める三（反撃の四の検証を必須とする）
    blocking_three,
};

/// 初手を打つ前の局面で、`move` を追い詰めの初手として検証してよいかを決める
///
/// 相手が活三/ミセ手を持つときは、それを止めて脅威が消え、かつ手順に依存しない
/// 反撃の四で崩れない三に限る。初手が四・五の場合は従来どおり不可
/// （根の四から入る追い詰めは範囲外。設計メモ docs/plans/vct-blocking-three-2026-12-10.md）。
///
/// 根の探索（`RootCache.restrictToBlockingThrees` / `allowsRootMove` と深さ 0 の
/// `rootThreeBrokenByCounterFour`）と同じ規則。違いは2点:
/// - 四の判定: 根は `findThreatMovesCounted` の分類、ここは 1 手なので置いて直接見る
/// - 反撃の四の厳格度: 根は呼び出し元の `ResilienceMode`、ここは `.lenient` 固定
///   （初手検証を呼ぶのは攻め側の詰み判定＝振り返りの実戦の手と指導対局だけで、strict の呼び出しは無い）
fn firstMoveGate(cells: []Cell, color: Cell, move: Position, limiter: *TimeLimiter) FirstMoveGate {
    switch (classifyOpponentThreat(cells, color.opposite(), .root, limiter)) {
        .none => return .plain,
        .vcf => return .reject,
        .three_or_mise => {},
    }
    const idx = @as(u16, move.row) * BOARD_SIZE + move.col;
    cells[idx] = color;
    bitboard.placeStone(move.row, move.col, color);
    const four_or_five = forbidden.checkFive(cells, move.row, move.col, color) or
        quiescence.createsFour(cells, move.row, move.col, color);
    cells[idx] = .empty;
    bitboard.removeStone(move.row, move.col);
    if (four_or_five) return .reject;
    if (!threeMoveClearsThreat(cells, color, move, .root, limiter)) return .reject;
    if (rootThreeBrokenByCounterFour(cells, color, move, .lenient, limiter)) return .reject;
    return .blocking_three;
}

/// 指定初手からのVCT手順を返す
pub fn findVCTSequenceFromFirstMove(
    cells: []Cell,
    first_move: Position,
    color: Cell,
    max_depth: u8,
    time_limit: u32,
    max_nodes: u32,
    collect_branches: bool,
) VCTSequenceResult {
    var result = VCTSequenceResult{
        .sequence = undefined,
        .len = 0,
        .is_forbidden_trap = false,
        .found = false,
        .branches = undefined,
        .branch_count = 0,
    };

    const idx = @as(u16, first_move.row) * BOARD_SIZE + first_move.col;
    if (cells[idx] != .empty) return result;

    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    g_blocking_cf_nest = 0;
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    ll.init();

    var limiter = TimeLimiter{
        .start_time = getTimestampMs(),
        .time_limit = time_limit,
        .nodes = 0,
        .max_nodes = max_nodes,
    };

    // 詰み木アリーナを初期化（collect_branches 時のみ構築する。issue #122 レバー1）
    if (collect_branches) g_tree_arena.reset();

    result = fromFirstMoveSearch(cells, first_move, color, max_depth, &limiter, collect_branches, false);
    if (result.found) result.nodes = limiter.nodes;
    return result;
}

/// `findVCTSequenceFromFirstMove` の本体（呼び出し元の limiter で回す。盤と bitboard は同期済みの前提）
///
/// 止める三の反撃の四の検証（`blockingThreeSurvivesCounterFours`）が、探索の途中から
/// 入れ子で呼ぶ。`collect_branches` が false ならアリーナには何も残さない。
fn fromFirstMoveSearch(
    cells: []Cell,
    first_move: Position,
    color: Cell,
    max_depth: u8,
    limiter: *TimeLimiter,
    collect_branches: bool,
    /// 反撃の四の読み直しからの呼び出し（初手はすでに打たれている扱い）
    replay: bool,
) VCTSequenceResult {
    var result = VCTSequenceResult{
        .sequence = undefined,
        .len = 0,
        .is_forbidden_trap = false,
        .found = false,
        .branches = undefined,
        .branch_count = 0,
    };

    const idx = @as(u16, first_move.row) * BOARD_SIZE + first_move.col;
    if (cells[idx] != .empty) return result;

    const opponent = color.opposite();

    // 相手に VCF がある / 相手の活三・ミセ手を止めない手は、VCT 開始手として無効。
    // 読み直しでは初手（止める三）はすでに打たれた手で、打つ前の相手の脅威は問わない。
    // 打った後に相手の脅威（活三・ミセ手・四追い）が残らないことだけを見る。
    const gate: FirstMoveGate = if (replay)
        (if (threeMoveClearsThreat(cells, color, first_move, .root, limiter)) .blocking_three else .reject)
    else
        firstMoveGate(cells, color, first_move, limiter);
    if (gate == .reject) return result;

    // 仮配置（bitboard も同期）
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

    // 防御位置を列挙（issue #130: 脅威判定は列挙と同時に返るので `isThreat` は不要）
    // 黒のウソの三は脅威ではない（findThreatMovesCounted と同じ基準）
    const defense_positions = switch (if (color == .black and !threatIsLive(cells, first_move, color))
        ThreatDefense.no_threat
    else
        getThreatDefensePositions(cells, first_move.row, first_move.col, color)) {
        .no_threat => {
            // 四でも活三でもない ＝ 追い詰めの初手ではない
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            return result;
        },
        .unstoppable => {
            // 防御不可の脅威 → 1 手で勝ち
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            result.sequence[0] = first_move;
            result.len = 1;
            result.found = true;
            return result;
        },
        .positions => |p| p,
    };

    // 全防御に対してVCT継続＆最短継続を記録（攻撃側の最短勝ちライン）
    var main_defense: ?Position = null;
    var main_continuation_seq: [64]Position = undefined;
    var main_continuation_len: u8 = 0;
    var main_is_forbidden_trap = false;

    // 詰み木用: 受けごとの継続ノード（collect_branches 時のみ。issue #122 レバー1）。
    // アリーナの defenses は「同一ノードぶんが連続していること」が前提なので、
    // ループ中はここに溜めておき、全受けを見終わってから addNodeMainFirst でまとめて積む。
    var tree_defenses: [MAX_DEFENSE_ENTRIES]ft.TreeDefense = undefined;
    var tree_defense_count: u8 = 0;

    for (0..defense_positions.len) |j| {
        const dp = defense_positions.items[j];

        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
            if (fr != .none) continue;
        }

        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);

        const ct = checkDefenseCounterThreat(cells, dp.row, dp.col, opponent);

        if (ct == .win) {
            cells[def_idx] = .empty;
            bitboard.removeStone(dp.row, dp.col);
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            return result;
        }

        var continuation_found = false;
        var cont_seq: [64]Position = undefined;
        var cont_len: u8 = 0;
        var cont_is_forbidden = false;
        // この受けに対する継続の詰み木 root（収集モードのときだけ構築する）
        var cont_node: u16 = ft.TREE_TERMINAL;
        // 受けエントリの上限に達していたら木は作らない（作っても捨てるだけ）。
        // 木を作らないぶん子探索も収集モードにしない（findVCTSequenceRecursive と同じ方針）。
        const use_collect = collect_branches and tree_defense_count < MAX_DEFENSE_ENTRIES;
        if (collect_branches and !use_collect) g_tree_arena.defense_truncated = true;
        // 採用されなかった／切り捨てられた受けの部分木は巻き戻す
        const def_snap = g_tree_arena.snapshot();

        if (ct == .four) {
            const block_pos = counterFourBlock(cells, dp, opponent);
            if (block_pos == null) {
                cells[def_idx] = .empty;
                bitboard.removeStone(dp.row, dp.col);
                cells[idx] = .empty;
                bitboard.removeStone(first_move.row, first_move.col);
                return result;
            }
            const bp = block_pos.?;

            // `stop`（ブロック点が禁手 / ブロックしても攻めが続かない）なら
            // continuation_found が false のままになり、この受けで手順が切れる。
            const block_ok: ?BlockDefSeqResult = switch (classifyBlock(cells, bp, color, 0, limiter)) {
                .stop => null,
                // ブロック石が五 → その場で勝ち（issue #140）。手順はブロック石で確定。
                .win_now => blockWinSeqResult(),
                .continue_search => blk: {
                    const block_idx = @as(u16, bp.row) * BOARD_SIZE + bp.col;
                    cells[block_idx] = color;
                    bitboard.placeStone(bp.row, bp.col, color);
                    const seq_result = processBlockDefensesSeq(cells, bp, color, 0, max_depth, limiter, true);
                    cells[block_idx] = .empty;
                    bitboard.removeStone(bp.row, bp.col);
                    break :blk seq_result;
                },
            };

            if (block_ok) |ok| {
                if (ok.found and ok.seq_len_valid) {
                    cont_seq[0] = bp;
                    var si: u8 = 0;
                    while (si < ok.seq_len) : (si += 1) {
                        cont_seq[1 + si] = ok.seq[si];
                    }
                    cont_len = 1 + ok.seq_len;
                    cont_is_forbidden = ok.is_forbidden_trap;
                    continuation_found = true;
                    // ブロック四追いは受け一意の線形手順 → 線形チェイン木
                    if (use_collect) cont_node = g_tree_arena.buildLinearChain(cont_seq[0..], cont_len);
                }
            }
        } else if (ct == .three) {
            const vcf_depth = @min(CT_THREE_VCF_MAX_DEPTH, vcf_mod.VCF_MAX_DEPTH);
            const vcf_result = vcf_mod.findVCFSequenceWithParent(cells, color, vcf_depth, 0, 0, limiter);
            if (vcf_result.found) {
                var si: u8 = 0;
                while (si < vcf_result.len) : (si += 1) {
                    cont_seq[si] = vcf_result.sequence[si];
                }
                cont_len = vcf_result.len;
                cont_is_forbidden = vcf_result.is_forbidden_trap;
                continuation_found = true;
                // 三防御後の VCF は受け一意の線形手順 → 線形チェイン木
                if (use_collect) cont_node = g_tree_arena.buildLinearChain(cont_seq[0..], cont_len);
            }
        } else {
            // ct=none: 通常のVCT探索
            // 共有 limiter の開始時刻・予算を引き継いだ子 limiter で回す（#119）。
            // 従来は findVCTSequence を呼び直しており、受けごとに time_limit が
            // まるごとリセットされていた（＝予算が受けの数だけ倍加していた）。
            // アリーナを reset しない内部版を使うのは、collect 時に
            // ここまで積んだ詰み木ノードを壊さないため（#122 レバー1）。
            var sub_limiter = limiter.child(0, 0);
            const sub = findVCTSequenceWithLimiter(cells, color, max_depth, &sub_limiter, use_collect, .lenient);
            limiter.charge(sub_limiter.nodes);
            if (sub.found) {
                var si: u8 = 0;
                while (si < sub.len) : (si += 1) {
                    cont_seq[si] = sub.sequence[si];
                }
                cont_len = sub.len;
                cont_is_forbidden = sub.is_forbidden_trap;
                continuation_found = true;
                cont_node = sub.tree_root;
            }
        }

        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);

        // 木に載せない受けの部分木はアリーナから巻き戻す
        if (!continuation_found or !use_collect) g_tree_arena.rollback(def_snap);

        if (!continuation_found) {
            cells[idx] = .empty;
            bitboard.removeStone(first_move.row, first_move.col);
            return result;
        }

        // 最短の継続をメインラインとして記録（攻撃側の最短勝ちライン）
        if (main_defense == null or cont_len < main_continuation_len) {
            main_defense = dp;
            var si: u8 = 0;
            while (si < cont_len) : (si += 1) {
                main_continuation_seq[si] = cont_seq[si];
            }
            main_continuation_len = cont_len;
            main_is_forbidden_trap = cont_is_forbidden;
        }

        if (use_collect) {
            tree_defenses[tree_defense_count] = .{ .defender = dp, .child_node = cont_node };
            tree_defense_count += 1;
        }
    }

    // 初手が三なら、相手は受けずに四を打てる。反撃の四をはさまれても勝てるかを読む
    const first_move_holds = main_defense == null or
        quiescence.createsFour(cells, first_move.row, first_move.col, color) or
        counterFoursHold(cells, first_move, color, 0, max_depth, limiter, 0);

    cells[idx] = .empty;
    bitboard.removeStone(first_move.row, first_move.col);

    if (main_defense == null or !first_move_holds) return result;

    // 手順を組み立て: [初手, 防御手, 継続手順...]
    result.sequence[0] = first_move;
    result.sequence[1] = main_defense.?;
    var i: u8 = 0;
    while (i < main_continuation_len) : (i += 1) {
        if (2 + i < 64) {
            result.sequence[2 + i] = main_continuation_seq[i];
        }
    }
    const seq_len = 2 + main_continuation_len;

    // 相手の脅威を止める三は、手順込みの反撃の四の検証と、反撃の四をはさまれても
    // 詰むかの読み直しも通す（`findVCTSequenceRecursive` の根の候補採用と同じ基準）
    if (gate == .blocking_three and
        (!isResilientToCounterFours(cells, color, result.sequence[0..seq_len], .lenient, limiter) or
            !blockingThreeSurvivesCounterFours(cells, color, first_move, max_depth, limiter))) return result;

    result.len = seq_len;
    result.is_forbidden_trap = main_is_forbidden_trap;
    result.found = true;

    // 初手ノードを構築。defenses[0] = メインライン（最短継続）を前出しする。
    // メインラインが受けの切り捨てで木に載っていない場合は 0（最初の受け）に倒す
    // （addNodeMainFirst 側でも範囲外は 0 に丸めるので二重に安全）。
    if (collect_branches and tree_defense_count > 0) {
        var main_tree_index: usize = 0;
        if (main_defense) |md| {
            var di: u8 = 0;
            while (di < tree_defense_count) : (di += 1) {
                const d = tree_defenses[di].defender;
                if (d.row == md.row and d.col == md.col) {
                    main_tree_index = di;
                    break;
                }
            }
        }
        result.tree_root = g_tree_arena.addNodeMainFirst(first_move, tree_defenses[0..tree_defense_count], main_tree_index);
    }
    return result;
}

// =============================================================================
// isVCTFirstMove
// =============================================================================

/// 指定手がVCT開始手として有効かチェック
pub fn isVCTFirstMove(
    cells: []Cell,
    move_pos: Position,
    color: Cell,
    max_depth: u8,
    time_limit: u32,
    max_nodes: u32,
) bool {
    const idx = @as(u16, move_pos.row) * BOARD_SIZE + move_pos.col;
    if (cells[idx] != .empty) return false;

    // トップレベルエントリ: bitboard を cells と同期
    bitboard.initFromCells(cells);
    g_blocking_cf_nest = 0;
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    ll.init();

    var limiter = TimeLimiter{
        .start_time = getTimestampMs(),
        .time_limit = time_limit,
        .nodes = 0,
        .max_nodes = max_nodes,
    };

    const opponent = color.opposite();

    // 相手に VCF がある / 相手の活三・ミセ手を止めない手は、VCT 開始手として無効
    switch (firstMoveGate(cells, color, move_pos, &limiter)) {
        .reject => return false,
        // 止める三は手順込みの反撃の四の検証が要る。この関数の継続（`hasVCT`）は手順を
        // 持たず検証できないので、`findVCTSequenceFromFirstMove` の判定に従う
        // （振り返りは FromFirstMove が失敗するとこの関数に戻るため、判定を揃えないと
        // FromFirstMove が棄却した手を詰みと返してしまう）。
        .blocking_three => return findVCTSequenceFromFirstMove(cells, move_pos, color, max_depth, time_limit, max_nodes, false).found,
        .plain => {},
    }

    // 仮配置（bitboard も同期）
    cells[idx] = color;
    bitboard.placeStone(move_pos.row, move_pos.col, color);

    // 五連チェック
    if (forbidden.checkFive(cells, move_pos.row, move_pos.col, color)) {
        cells[idx] = .empty;
        bitboard.removeStone(move_pos.row, move_pos.col);
        return true;
    }

    // 防御位置を列挙（issue #130: 脅威判定は列挙と同時に返るので `isThreat` は不要）
    // 黒のウソの三は脅威ではない（findThreatMovesCounted と同じ基準）
    const defense_positions = switch (if (color == .black and !threatIsLive(cells, move_pos, color))
        ThreatDefense.no_threat
    else
        getThreatDefensePositions(cells, move_pos.row, move_pos.col, color)) {
        .no_threat => {
            // 四でも活三でもない ＝ 追い詰めの手ではない
            cells[idx] = .empty;
            bitboard.removeStone(move_pos.row, move_pos.col);
            return false;
        },
        .unstoppable => {
            // 防御不可の脅威 → 勝ち
            cells[idx] = .empty;
            bitboard.removeStone(move_pos.row, move_pos.col);
            return true;
        },
        .positions => |p| p,
    };

    // 全防御に対してVCTが継続するか
    for (0..defense_positions.len) |j| {
        const dp = defense_positions.items[j];

        if (color == .white) {
            const fr = forbidden.checkForbiddenMove(cells, dp.row, dp.col);
            if (fr != .none) continue;
        }

        const def_idx = @as(u16, dp.row) * BOARD_SIZE + dp.col;
        cells[def_idx] = opponent;
        bitboard.placeStone(dp.row, dp.col, opponent);

        const ct = checkDefenseCounterThreat(cells, dp.row, dp.col, opponent);
        const vct_ok = evaluateCounterThreat(ct, cells, color, dp, 1, &limiter, max_depth);

        cells[def_idx] = .empty;
        bitboard.removeStone(dp.row, dp.col);

        if (!vct_ok) {
            cells[idx] = .empty;
            bitboard.removeStone(move_pos.row, move_pos.col);
            return false;
        }
    }

    // 初手が三なら、相手は受けずに四を打てる。反撃の四をはさまれても勝てるかを読む
    const holds = quiescence.createsFour(cells, move_pos.row, move_pos.col, color) or
        counterFoursHold(cells, move_pos, color, 1, max_depth, &limiter, 0);

    cells[idx] = .empty;
    bitboard.removeStone(move_pos.row, move_pos.col);
    return holds;
}

// =============================================================================
// ユーティリティ
// =============================================================================

fn cellAt(cells: []const Cell, r: i16, c: i16) Cell {
    return cells[@intCast(@as(u16, @intCast(r)) * BOARD_SIZE + @as(u16, @intCast(c)))];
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

/// テスト用: 受け点が列挙されていることを確認して一覧を取り出す。
/// `no_threat` / `unstoppable` ならテスト失敗（意図した分岐かを明示させる）。
fn expectPositions(defense: ThreatDefense) !PositionList {
    return switch (defense) {
        .positions => |p| p,
        .no_threat => error.UnexpectedNoThreat,
        .unstoppable => error.UnexpectedUnstoppable,
    };
}

test "classifyThreat: four detection" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の3連: (7,5),(7,6),(7,7) + 仮配置 (7,8)
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black; // 仮配置済み
    bitboard.initFromCells(&cells);

    const result = classifyThreat(&cells, 7, 8, .black);
    try testing.expect(result.creates_four);
}

test "classifyThreat: open three detection" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒2連 + 仮配置で3連: (7,6),(7,7),(7,8) 両端空き
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black; // 仮配置済み
    bitboard.initFromCells(&cells);

    const result = classifyThreat(&cells, 7, 8, .black);
    try testing.expect(result.creates_open_three);
}

test "hasOpenThree: basic" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の活三: (7,6),(7,7),(7,8) 両端空き
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black;
    bitboard.initFromCells(&cells);

    try testing.expect(hasOpenThree(&cells, .black));
    try testing.expect(!hasOpenThree(&cells, .white));
}

test "getThreatDefensePositions: four" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,5),(7,6),(7,7),(7,8) 片端ブロック
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black;
    bitboard.initFromCells(&cells);

    const defense = try expectPositions(getThreatDefensePositions(&cells, 7, 8, .black));
    // 止め四: (7,9) の1点で防御
    try testing.expect(defense.len == 1);
    try testing.expectEqual(defense.items[0].col, 9);
}

test "getThreatDefensePositions: open four" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の活四: (7,5),(7,6),(7,7),(7,8) 両端空き
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black;
    bitboard.initFromCells(&cells);

    const defense = getThreatDefensePositions(&cells, 7, 8, .black);
    // 活四: 防御不可（issue #130 で「脅威なし」と区別）
    try testing.expectEqual(ThreatDefense.unstoppable, defense);
}

test "checkDefenseCounterThreat: basic" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 白が3連 → 防御の仮配置で4連に
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[7 * BOARD_SIZE + 6] = .white;
    cells[7 * BOARD_SIZE + 7] = .white;
    cells[7 * BOARD_SIZE + 8] = .white; // 防御石配置
    bitboard.initFromCells(&cells);

    const ct = checkDefenseCounterThreat(&cells, 7, 8, .white);
    try testing.expect(ct == .four);
}

test "hasVCT: immediate five via VCF" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: VCFで即勝ち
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

    const result = hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH);
    try testing.expect(result);
}

test "hasVCT: no threat" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    const result = hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH);
    try testing.expect(!result);
}

test "findVCTMove: immediate via VCF" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCTMove(&cells, .black, VCT_MAX_DEPTH, 0);
    try testing.expect(result != null);
}

test "findThreatMoves: four prioritized" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の3連 → 四を作れる
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    var buf: [225]Position = undefined;
    const count = findThreatMoves(&cells, .black, &buf);
    try testing.expect(count >= 2);
}

// === findVCTSequence Tests ===

test "findVCTSequence: immediate five via VCF" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: VCFで即勝ち
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(result.found);
    try testing.expect(result.len >= 1);
}

test "findVCTSequence: グローバル絶対デッドライン超過で即打ち切り（#147）" {
    // 「immediate five via VCF」と同じ盤面。通常は found=true。
    // 壁時計無制限（time_limit=0）で呼んでも、グローバル絶対デッドラインで止まる。
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    try testing.expect(findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient).found);

    deadline.test_now_ms = 5000;
    defer deadline.test_now_ms = 0;
    deadline.set(1000);
    defer deadline.clear();

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
    try testing.expectEqual(@as(u8, 0), result.len);
}

test "findVCTSequence: no VCT" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
}

test "findVCTSequenceFromFirstMove: immediate five" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連: (7,4),(7,5),(7,6),(7,7)
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCTSequenceFromFirstMove(&cells, .{ .row = 7, .col = 8 }, .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(result.found);
    try testing.expectEqual(@as(u8, 1), result.len);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].row);
    try testing.expectEqual(@as(u8, 8), result.sequence[0].col);
}

test "findVCTSequenceFromFirstMove: occupied cell returns not found" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = findVCTSequenceFromFirstMove(&cells, .{ .row = 7, .col = 7 }, .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!result.found);
}

test "isVCTFirstMove: immediate five" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 黒の4連
    cells[7 * BOARD_SIZE + 4] = .black;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = isVCTFirstMove(&cells, .{ .row = 7, .col = 8 }, .black, VCT_MAX_DEPTH, 0, 0);
    try testing.expect(result);
}

test "isVCTFirstMove: not a threat" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;

    const result = isVCTFirstMove(&cells, .{ .row = 0, .col = 0 }, .black, VCT_MAX_DEPTH, 0, 0);
    try testing.expect(!result);
}

test "findVCTMove: 5-stone opening should not find VCT for white" {
    // 棋譜: H8 H9 J10 I9 G7
    // Black: H8(7,7), J10(5,9), G7(8,6)
    // White: H9(6,7), I9(6,8)
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    cells[6 * BOARD_SIZE + 7] = .white; // H9
    cells[5 * BOARD_SIZE + 9] = .black; // J10
    cells[6 * BOARD_SIZE + 8] = .white; // I9
    cells[8 * BOARD_SIZE + 6] = .black; // G7

    // White should NOT have VCT in this early position
    const move = findVCTMove(&cells, .white, VCT_MAX_DEPTH, 5000);
    try testing.expect(move == null);
}

test "findVCTSequence: 5-stone opening should not find VCT for white" {
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .white;
    cells[5 * BOARD_SIZE + 9] = .black;
    cells[6 * BOARD_SIZE + 8] = .white;
    cells[8 * BOARD_SIZE + 6] = .black;

    const result = findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 5000, 500000, false, .lenient);
    try testing.expect(!result.found);
}

test "getThreatDefensePositions: black four with overline should not be undefendable" {
    ll.init();
    // C8-D8-E8-F8-(空G8)-H8(黒) の配置
    // row=7 (0-indexed), C=2, D=3, E=4, F=5, G=6(empty), H=7
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .black; // C8
    cells[7 * BOARD_SIZE + 3] = .black; // D8
    cells[7 * BOARD_SIZE + 4] = .black; // E8
    cells[7 * BOARD_SIZE + 5] = .black; // F8
    // G8 (7*15+6) = empty
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    bitboard.initFromCells(&cells);

    // E8を基準に脅威防御判定: G8方向はoverlineで塞がり
    // → 防御不可（空リスト）ではなく、B8を含む防御位置を返すべき
    const defense = try expectPositions(getThreatDefensePositions(&cells, 7, 4, .black));
    try testing.expect(defense.len > 0); // 防御可能
    try testing.expectEqual(defense.items[0].row, 7);
    try testing.expectEqual(defense.items[0].col, 1); // B8
}

/// Issue #27 局面（10手目まで）をセットアップする共通ヘルパ
fn setupIssue27Position(cells: []Cell) void {
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    cells[6 * BOARD_SIZE + 6] = .white; // G9
    cells[7 * BOARD_SIZE + 6] = .black; // G8
    cells[7 * BOARD_SIZE + 5] = .white; // F8
    cells[5 * BOARD_SIZE + 7] = .black; // H10
    cells[6 * BOARD_SIZE + 7] = .white; // H9
    cells[6 * BOARD_SIZE + 8] = .black; // I9
    cells[6 * BOARD_SIZE + 5] = .white; // F9
    cells[7 * BOARD_SIZE + 9] = .black; // J8
    cells[4 * BOARD_SIZE + 6] = .white; // G11
}

test "findVCTMove: open three rejected when opponent has counter-four (issue #27)" {
    // 棋譜: H8 G9 G8 F8 H10 H9 I9 F9 J8 G11 (10手目まで)
    // 11手目の黒に勝ちVCTはない (J10活三は白E9のカウンターフォーで速度負けする)
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue27Position(&cells);
    bitboard.initFromCells(&cells);

    // 黒の勝ちVCTは存在しない（活三・四追いとも成立しない）。
    // この局面の根の三（J10 など）の崩壊は手順依存（checkSequenceBreaksByCF）なので
    // 展開前には除外できず、無制限だと深さ 8 の全展開（約 1,000 万ノード）に数十秒かかる。
    // maxNodes=50000 で打ち切る（旧実装の「非耐性候補で反復深化を打ち切る」高速さは
    // idx6 の取りこぼしの原因だったので戻さない。fix/vct-miss-idx6）。
    const move = findVCTMoveWithBudget(&cells, .black, VCT_MAX_DEPTH, 0, 50000);
    try testing.expect(move == null);
}

test "findVCTSequence: rejects sequence broken by counter-four (issue #27)" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue27Position(&cells);
    bitboard.initFromCells(&cells);

    // 手順自体が見つからないこと（勝ち手順なし）。上のテストと同じ理由で maxNodes=50000。
    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 50000, false, .lenient);
    try testing.expect(!result.found);
}

test "isResilientToCounterFours: J10 sequence rejected by counter-four (issue #27)" {
    // 修正前にVCT探索が返していた手順 (J10で始まる活三起点)
    // 単独でカウンターフォー耐性検証関数を呼び、Resilientでないこと（false）を確認する
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue27Position(&cells);
    bitboard.initFromCells(&cells);

    // 旧VCT探索が誤って返していたシーケンス
    const seq = [_]Position{
        .{ .row = 5, .col = 9 }, // J10 (黒活三)
        .{ .row = 8, .col = 6 }, // G7 (白の "防御"想定)
        .{ .row = 4, .col = 10 }, // K11 (黒)
        .{ .row = 3, .col = 11 }, // L12 (白)
        .{ .row = 7, .col = 10 }, // K8 (黒)
        .{ .row = 7, .col = 8 }, // I8 (白)
        .{ .row = 8, .col = 10 }, // K7 (黒)
        .{ .row = 9, .col = 11 }, // L6 (白)
        .{ .row = 5, .col = 10 }, // K10 (黒)
        .{ .row = 6, .col = 10 }, // K9 (白)
        .{ .row = 5, .col = 8 }, // I10 (黒)
    };

    try testing.expect(!isResilientToCounterFours(&cells, .black, &seq, .lenient, null));
}

test "isResilientToCounterFours: empty sequence is trivially resilient" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    bitboard.initFromCells(&cells);

    const seq = [_]Position{};
    try testing.expect(isResilientToCounterFours(&cells, .black, &seq, .lenient, null));
}

test "isResilientToCounterFours: VCF (four-only) sequence is resilient" {
    // 全ての攻撃手が四ならカウンターフォー耐性チェックの対象外（trivially resilient）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 4] = .black; // E8
    cells[7 * BOARD_SIZE + 5] = .black; // F8
    cells[7 * BOARD_SIZE + 6] = .black; // G8
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    bitboard.initFromCells(&cells);

    // I8 は四+五連完成手（VCF）。攻撃手はすべて四以上なら resilient
    const seq = [_]Position{
        .{ .row = 7, .col = 8 }, // I8 (五連完成)
    };

    try testing.expect(isResilientToCounterFours(&cells, .black, &seq, .lenient, null));
}

test "phantom: 偽の追い詰め(VCT)を防御側strictのみ棄却・攻めlenientは検出（非対称ゲート）" {
    // 実コーパス局面（hard★4 game4 ply13 相当）。黒の追い詰めは白のカウンター四
    // （ノリ手＝先手を奪う四）でテンポを奪われ崩壊する＝偽の追い詰め。
    // Rapfi-15s では白 -269〜-413（詰まない）ため我々の被詰み判定は偽陽性。
    //
    // 非対称の核心:
    //   lenient（攻めの探索）= 従来どおり検出（真正VCTを取りこぼさないため改変しない）
    //   strict（防御の被詰み判定）= ノリ手Tierゲートで棄却（幻の被詰みを解消）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    const blacks = [_][2]u8{ .{ 6, 9 }, .{ 5, 8 }, .{ 7, 10 }, .{ 7, 9 }, .{ 9, 7 }, .{ 5, 9 }, .{ 7, 7 } };
    const whites = [_][2]u8{ .{ 9, 6 }, .{ 9, 5 }, .{ 4, 7 }, .{ 9, 4 }, .{ 10, 4 }, .{ 8, 9 }, .{ 7, 8 } };
    for (blacks) |b| cells[@as(usize, b[0]) * BOARD_SIZE + b[1]] = .black;
    for (whites) |w| cells[@as(usize, w[0]) * BOARD_SIZE + w[1]] = .white;
    bitboard.initFromCells(&cells);

    // ノード予算は 0（無制限）で比較する。#119 で VCT 経路がノードを計上する
    // ようになり、旧来ここで使っていた 500 ノードは本当に効く上限になったため
    // （この局面の lenient VCT は 500 ノードでは見つからない）。この検査の主眼は
    // 予算ではなく lenient / strict の非対称なので、予算差を排除して比べる。
    // lenient（攻め）は手を返す＝攻めの探索力は不変
    try testing.expect(findVCTMoveWithBudget(&cells, .black, 4, 0, 0) != null);
    // strict（防御）は null ＝幻の被詰みを棄却
    try testing.expect(findVCTMoveWithBudgetStrict(&cells, .black, 4, 0, 0) == null);
}

test "getThreatDefensePositions: 活三の受けに夏止め位置を含む（片側ブロック）" {
    // 盤面: (7,5)(7,6)(7,7) 横並び活三（方向 dr=0,dc=+1: 正方向=col増加）
    // 負方向外側(7,3)に白石でブロック → 夏止めは正方向(7,9)側のみ
    // 受け点は: 端(7,4)、端(7,8)、夏止め(7,9) の3点
    // （旧 getLineEnds 使用時は端の2点しか返らなかった）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 3] = .white; // 負方向外側をブロック → 正方向(7,9)に夏止めが発生
    bitboard.initFromCells(&cells);

    const defense = try expectPositions(getThreatDefensePositions(&cells, 7, 6, .black));
    // 端 (7,4) と (7,8) は必ず含む
    var has_end1 = false;
    var has_end2 = false;
    // 夏止め (7,9) を含む（負方向外側がブロックされたため正方向に夏止め）
    var has_natsudome = false;
    for (0..defense.len) |i| {
        const p = defense.items[i];
        if (p.row == 7 and p.col == 4) has_end1 = true;
        if (p.row == 7 and p.col == 8) has_end2 = true;
        if (p.row == 7 and p.col == 9) has_natsudome = true;
    }
    try testing.expect(has_end1);
    try testing.expect(has_end2);
    try testing.expect(has_natsudome);
}

test "getThreatDefensePositions: 夏止め済みの活三は緊急の受け不要" {
    // 盤面: 両外側(7,3)(7,9)に白石を置いた形（X_●●●_X）
    // 活三は活四にできないため、この方向からの受け点が追加されない
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 3] = .white; // 正方向の夏止め済み
    cells[7 * BOARD_SIZE + 9] = .white; // 負方向の夏止め済み
    bitboard.initFromCells(&cells);

    // getOpenThreeDefensePositions は空リストを返す（夏止め済み）
    // → この方向から受け点が追加されないことを確認
    // 他方向（縦・斜め）にも脅威がないので「脅威なし」（issue #130 で活四と区別）
    const defense = getThreatDefensePositions(&cells, 7, 6, .black);
    try testing.expectEqual(ThreatDefense.no_threat, defense);
}

test "checkDefenseCounterThreat: 夏止め済みの三のみを作る石は .none" {
    // 盤面: X_●●●_X（白(7,3)(7,9)、黒(7,5)(7,6)(7,7)）
    // ブロック石が「夏止め済みの三」のみを作る場合、活四にできない＝本物の
    // カウンター脅威でないため .three でなく .none を返すべき。
    // .three のままだと processBlockDefenses で受け点空リスト→偽勝ちの残存経路になる。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black; // ブロック石（夏止め済み三のみを作る）
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&cells);

    const ct = checkDefenseCounterThreat(&cells, 7, 7, .black);
    try testing.expect(ct == .none);
}

test "classifyThreat: 夏止め済みの三は活三でない（脅威手に含まれない）" {
    // 盤面: X_●●●_X（白(7,3)(7,9)、黒(7,5)(7,6)(7,7)）
    // 両外側がブロックされた三は活四にできないため脅威ではない。
    // creates_open_three=true のままだと受け点が空リスト（夏止め済み）と組み合わさり
    // 「防御不能＝VCT成立」と誤断定される（偽VCT）。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black; // 黒が最後の1石を置いた形
    cells[7 * BOARD_SIZE + 3] = .white; // 負方向外側ブロック
    cells[7 * BOARD_SIZE + 9] = .white; // 正方向外側ブロック
    bitboard.initFromCells(&cells);

    const result = classifyThreat(&cells, 7, 7, .black);
    try testing.expect(!result.creates_open_three);
    try testing.expect(!result.creates_four);
}

test "hasVCT: 夏止め済みの三しか作れない局面で偽VCTが成立しない" {
    // 盤面: X_●●_._X（白(7,3)(7,9)、黒(7,5)(7,6)）
    // 黒の唯一の「三を作る手」は(7,7)だが、できる三は夏止め済み（X_●●●_X）で
    // 活四にできない＝脅威でない。受け点が空リストでも「防御不能＝勝ち」と
    // 誤断定してはならない。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH));
}

/// issue #116 の実戦棋譜の 17 石局面（左下原点・黒先手・白番）
///
/// "H8 H9 J10 I9 G9 I7 I8 J8 H10 K9 L10 K7 K10 I10 J9 H7 J7"
fn setupIssue116Position(cells: []Cell) void {
    cells[7 * BOARD_SIZE + 7] = .black; // 1. H8
    cells[6 * BOARD_SIZE + 7] = .white; // 2. H9
    cells[5 * BOARD_SIZE + 9] = .black; // 3. J10
    cells[6 * BOARD_SIZE + 8] = .white; // 4. I9
    cells[6 * BOARD_SIZE + 6] = .black; // 5. G9
    cells[8 * BOARD_SIZE + 8] = .white; // 6. I7
    cells[7 * BOARD_SIZE + 8] = .black; // 7. I8
    cells[7 * BOARD_SIZE + 9] = .white; // 8. J8
    cells[5 * BOARD_SIZE + 7] = .black; // 9. H10
    cells[6 * BOARD_SIZE + 10] = .white; // 10. K9
    cells[5 * BOARD_SIZE + 11] = .black; // 11. L10
    cells[8 * BOARD_SIZE + 10] = .white; // 12. K7
    cells[5 * BOARD_SIZE + 10] = .black; // 13. K10
    cells[5 * BOARD_SIZE + 8] = .white; // 14. I10
    cells[6 * BOARD_SIZE + 9] = .black; // 15. J9
    cells[8 * BOARD_SIZE + 7] = .white; // 16. H7
    cells[8 * BOARD_SIZE + 9] = .black; // 17. J7
}

test "hasVCT: 相手にミセ手がある局面で三の追いでは偽VCTが成立しない（issue #116）" {
    // 上記17石局面に、偽VCT手順の分岐 18.白M5 19.黒L6 20.白G8 21.黒J11 を
    // 進めた局面（白番）。この局面で黒は四三点 J12 を持つ（ミセ手）。
    // 白は四追いで勝てないため、三で追う手順は黒の四三に先行されて崩れる
    // ＝VCTは不成立でなければならない。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue116Position(&cells);
    cells[10 * BOARD_SIZE + 12] = .white; // 18. M5
    cells[9 * BOARD_SIZE + 11] = .black; // 19. L6
    cells[7 * BOARD_SIZE + 6] = .white; // 20. G8
    cells[4 * BOARD_SIZE + 9] = .black; // 21. J11
    bitboard.initFromCells(&cells);

    // 前提: 黒に活三はないがミセ手はある（＝活三チェックだけでは弾けない）
    try testing.expect(!hasOpenThree(&cells, .black));
    try testing.expect(hasFourThreeAvailable(&cells, .black));

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!hasVCT(&cells, .white, 0, &limiter, VCT_MAX_DEPTH));
}

test "findVCTSequence: 途中でミセ手を持たれる三の手順をVCTとして返さない（issue #116）" {
    // 17石局面（白番）。開始局面では黒に活三・ミセ手・VCFがないため
    // エントリのガードは通過するが、手順の途中（21.黒J11 の後）で黒がミセ手を得る。
    // 白にVCFはないので、VCTとしても成立してはならない。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue116Position(&cells);
    // bitboard は findVCTSequence がトップレベルエントリで initFromCells する

    const result = findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
}

/// 棋譜 `H9 G8 I9 H7 H8 I7 J7 F9 I6 I8`（黒番）。horizon-flips 調査 idx6。
fn setupIdx6Position(cells: []Cell) void {
    cells[6 * BOARD_SIZE + 7] = .black; // 1. H9
    cells[7 * BOARD_SIZE + 6] = .white; // 2. G8
    cells[6 * BOARD_SIZE + 8] = .black; // 3. I9
    cells[8 * BOARD_SIZE + 7] = .white; // 4. H7
    cells[7 * BOARD_SIZE + 7] = .black; // 5. H8
    cells[8 * BOARD_SIZE + 8] = .white; // 6. I7
    cells[8 * BOARD_SIZE + 9] = .black; // 7. J7
    cells[6 * BOARD_SIZE + 5] = .white; // 8. F9
    cells[9 * BOARD_SIZE + 8] = .black; // 9. I6
    cells[7 * BOARD_SIZE + 8] = .white; // 10. I8
}

test "findVCTSequence: idx6 J9 line with black H8 (horizon-flips)" {
    // 黒 J9（H9-I9-J9 の活三）に対し、白の受け K9 / G9 / L9 のいずれにも黒の
    // 追い詰め（K9/L9: J8 J6 J10 J11 K11、G9: 四追い L9 K9 K8）がある。
    // 「J9 + 受け」を根にすれば見つかるのに、元局面を根にすると見つからなかった。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIdx6Position(&cells);

    // 旧実装は深さ 3 で非耐性の J10 手順（J10 G7 L9 M10 J9 K9 J8）を拾い、
    // 事後の耐性検証で棄却して反復深化ごと打ち切っていたため、深さ 5 以上で
    // 成立する J9 に到達しなかった。
    const result = findVCTSequence(&cells, .black, 8, 0, 0, false, .lenient);
    try testing.expect(result.found);

    // 初手指定版・判定版も J9 を追い詰めの初手として認める
    const j9 = Position{ .row = 6, .col = 9 };
    const from_j9 = findVCTSequenceFromFirstMove(&cells, j9, .black, 8, 0, 0, false);
    try testing.expect(from_j9.found);
    try testing.expectEqual(j9.row, from_j9.sequence[0].row);
    try testing.expectEqual(j9.col, from_j9.sequence[0].col);
    try testing.expect(isVCTFirstMove(&cells, j9, .black, 8, 0, 0));
}

test "rootThreeBrokenByCounterFour: idx6 の J10 は strict では手順非依存に崩壊・lenient では手順依存" {
    // 白の逆四 E10（F9-G8-H7）のブロック D11 は四にならない → strict はここで崩壊確定。
    // lenient では「ブロック後の相手即勝ち」までは成立せず、崩壊は手順依存
    // （checkSequenceBreaksByCF）なので展開前には除外できない。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIdx6Position(&cells);
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };

    const j10 = Position{ .row = 5, .col = 9 };
    try testing.expect(rootThreeBrokenByCounterFour(&cells, .black, j10, .strict, &limiter));
    try testing.expect(!rootThreeBrokenByCounterFour(&cells, .black, j10, .lenient, &limiter));
    // 判定のあいだだけ置いて外すので盤面は不変
    try testing.expectEqual(Cell.empty, cells[5 * BOARD_SIZE + 9]);

    // 四を作る手は耐性検証の対象外 → 崩壊扱いしない（J9 を置いた後の K9 は H9-I9-J9-K9 の四）
    cells[6 * BOARD_SIZE + 9] = .black; // J9
    bitboard.placeStone(6, 9, .black);
    const k9 = Position{ .row = 6, .col = 10 };
    try testing.expect(!rootThreeBrokenByCounterFour(&cells, .black, k9, .strict, &limiter));
}

test "findVCTSequence: 手順非依存に崩壊する根の三は展開しない（idx6 strict は少ノードで「なし」）" {
    // 白に逆四 E10 があるので、strict では黒の根の三はすべて展開前に除外される。
    // 旧実装（採用時の事後検証のみ）では非耐性候補を各反復で再展開し、
    // 無制限・深さ 8 で数百万ノードを消費していた。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIdx6Position(&cells);

    const result = findVCTSequence(&cells, .black, 8, 0, 0, false, .strict);
    try testing.expect(!result.found);
    try testing.expect(result.nodes < 2000);
}

test "hasVCT: 四で相手の活三を潰してから三で追う手順は成立する（issue #116 の意味論）" {
    // 1. の意味論（ノード単位の棄却ではなく「三の攻め手のみ不可」）の正当化。
    // 修正前（相手に活三があれば即 return false）ではこの局面は VCT なしと判定される。
    //
    // 白（攻め）: 行7に (7,4)(7,5)(7,6)。(7,3) は黒石なので夏止めの三＝活三ではない。
    //             (7,7) に打つと四（受けは (7,8) の一点）。
    //             さらに (7,7) は黒の斜め活三の伸び先でもあるので、この四で黒の活三が消える。
    // 黒（受け）: 斜めに (4,4)(5,5)(6,6) の活三（伸び先 (3,3)/(7,7)）。
    // 受けを強制したあと、白は (10,7) の三三で勝つ。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 白の四の種（行7）
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[7 * BOARD_SIZE + 6] = .white;
    // 白の三三の種: 行10 と 列7 が (10,7) で交差
    cells[10 * BOARD_SIZE + 5] = .white;
    cells[10 * BOARD_SIZE + 6] = .white;
    cells[11 * BOARD_SIZE + 7] = .white;
    cells[12 * BOARD_SIZE + 7] = .white;
    // 黒: 行7の三の片端を止める石と、斜めの活三
    cells[7 * BOARD_SIZE + 3] = .black;
    cells[4 * BOARD_SIZE + 4] = .black;
    cells[5 * BOARD_SIZE + 5] = .black;
    cells[6 * BOARD_SIZE + 6] = .black;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 前提: 黒は活三を持つ（＝旧実装ならこの時点で VCT 不成立と判定された）
    try testing.expect(opponentBlocksThreePursuit(&cells, .black));
    // 前提: 白に VCF はない（四追いだけでは勝てない ＝ 三の追いが必要）
    try testing.expect(!vcf_mod.hasVCF(&cells, .white, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));

    try testing.expect(hasVCT(&cells, .white, 0, &limiter, VCT_MAX_DEPTH));
}

/// issue #115 の実戦棋譜の 20 石局面（左下原点・黒先手・黒番）
///
/// 実戦 14 手 "H8 H7 G8 G9 I10 H9 J9 J10 K8 H11 L9 K9 I11 I9" に
/// 偽 VCT 手順の先頭 "15.L7 16.M6 17.L8 18.L6 19.J7 20.M10" を進めた局面。
/// 8 行目は G8 H8 _ J8 K8 L8（黒）で、黒が I8 に打つと 6 連＝長連になるため
/// J8 は「跳び四」ではなく三でしかない。
fn setupIssue115BranchPosition(cells: []Cell) void {
    cells[7 * BOARD_SIZE + 7] = .black; // 1. H8
    cells[8 * BOARD_SIZE + 7] = .white; // 2. H7
    cells[7 * BOARD_SIZE + 6] = .black; // 3. G8
    cells[6 * BOARD_SIZE + 6] = .white; // 4. G9
    cells[5 * BOARD_SIZE + 8] = .black; // 5. I10
    cells[6 * BOARD_SIZE + 7] = .white; // 6. H9
    cells[6 * BOARD_SIZE + 9] = .black; // 7. J9
    cells[5 * BOARD_SIZE + 9] = .white; // 8. J10
    cells[7 * BOARD_SIZE + 10] = .black; // 9. K8
    cells[4 * BOARD_SIZE + 7] = .white; // 10. H11
    cells[6 * BOARD_SIZE + 11] = .black; // 11. L9
    cells[6 * BOARD_SIZE + 10] = .white; // 12. K9
    cells[4 * BOARD_SIZE + 8] = .black; // 13. I11
    cells[6 * BOARD_SIZE + 8] = .white; // 14. I9
    cells[8 * BOARD_SIZE + 11] = .black; // 15. L7
    cells[9 * BOARD_SIZE + 12] = .white; // 16. M6
    cells[7 * BOARD_SIZE + 11] = .black; // 17. L8
    cells[9 * BOARD_SIZE + 11] = .white; // 18. L6
    cells[8 * BOARD_SIZE + 9] = .black; // 19. J7
    cells[5 * BOARD_SIZE + 12] = .white; // 20. M10
}

test "getThreatDefensePositions: 長連にしかならない跳び四は受けを1点に絞らない（issue #115）" {
    // 20 石局面（黒番）に黒 J8 を置いた局面。
    // 8 行目: G8 H8 _ J8 K8 L8 で、ギャップ I8 は黒が打つと 6 連＝長連。
    // よって J8 は四ではなく、受けを跳び四のギャップ I8 の 1 点に絞ってはならない。
    //
    // さらに J8 K8 L8 は達四にできないウソの三でもある（J2 の修正で判明）:
    //   M8 に伸ばした四の五点は N8 だけ（I8 は G8..M8 の長連）＝止め四
    //   I8 に伸ばすと長連
    // 旧実装は H8（I8 の一路先）が空きでないことだけを見て「N8 側に夏止め」として
    // M8 / I8 / N8 を受けにしていた。正しくは三ではないので受け不要（脅威なし）。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue115BranchPosition(&cells);
    cells[7 * BOARD_SIZE + 9] = .black; // 21. J8
    bitboard.initFromCells(&cells);

    // 前提: 8 行目は達四にできない（patterns のウソの三判定と一致）
    try testing.expect(!patterns.isValidConsecutiveThree(&cells, 7, 9, jp.DIRECTION_INDICES[0], .black));

    const classification = classifyThreat(&cells, 7, 9, .black);
    try testing.expect(!classification.creates_four);
    try testing.expect(!classification.creates_open_three);

    // 受けを I8 の 1 点に絞らない（そもそも受けが要らない）
    try testing.expectEqual(ThreatDefense.no_threat, getThreatDefensePositions(&cells, 7, 9, .black));
}

test "getThreatDefensePositions: 同一ラインに長連ギャップと正当なギャップが併存する場合は後者を受けにする（issue #115）" {
    // 上記 20 石局面に 21.黒K7 22.白M7 23.黒N8 24.白O8 25.黒J8 を進めた局面。
    // 8 行目は G8 H8 _ J8 K8 L8 _ N8（黒）/ O8（白）。
    //   - I8 側の窓 (G8 H8 _ J8 K8): 埋めると G8..L8 の 6 連＝長連で五にならない
    //   - M8 側の窓 (J8 K8 L8 _ N8): 埋めると J8..N8 の五 ＝ こちらが本物の跳び四
    // J8 は本物の四なので受けは 1 点に絞ってよいが、その 1 点は M8 であって I8 ではない。
    // findJumpGapPosition は 5 マス窓をラインの先頭から走査して最初のギャップを返すため、
    // 素通しだと長連ギャップ I8 を受けとして返してしまう。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue115BranchPosition(&cells);
    cells[8 * BOARD_SIZE + 10] = .black; // 21. K7
    cells[8 * BOARD_SIZE + 12] = .white; // 22. M7
    cells[7 * BOARD_SIZE + 13] = .black; // 23. N8
    cells[7 * BOARD_SIZE + 14] = .white; // 24. O8
    cells[7 * BOARD_SIZE + 9] = .black; // 25. J8
    bitboard.initFromCells(&cells);

    // 前提: J8 は本物の四（M8 側の跳び四）
    try testing.expect(classifyThreat(&cells, 7, 9, .black).creates_four);

    // 受けは M8 の 1 点のみ（I8 は埋めると長連なので五点ではない）
    const defense = try expectPositions(getThreatDefensePositions(&cells, 7, 9, .black));
    try testing.expectEqual(@as(usize, 1), defense.len);
    try testing.expectEqual(@as(u8, 7), defense.items[0].row);
    try testing.expectEqual(@as(u8, 12), defense.items[0].col); // M8
}

test "getThreatDefensePositions: 最も近いギャップが長連でも遠い五点を受けとして返す（issue #124 レビュー）" {
    // 8 行目（row=7）: C8白 D8黒 E8黒 F8黒 G8空 H8黒(着手) I8空 J8黒 K8黒 L8黒 M8黒 N8白
    //
    // H8 の連は 1 石（G8/I8 が空）。跳び四パターンは D8..H8 の `B B B _ B`。
    // - 最も近いギャップ I8 を埋めると H8..M8 の 6 連＝長連（五にならない）
    // - 遠いギャップ G8 を埋めると D8..H8 の五 ＝ **本物の受け**
    //
    // 旧実装の `isJumpFourOverline` は「+方向の最初のギャップ」＝ I8 だけを見て
    // 「長連だから四ではない」と判断し、跳び四ブランチごと落としていた。
    // H8 の連は 3 でも 4 でもないので活三フォールバックも効かず、受け 0 点になる。
    // 一方 `classifyThreat` は（#124 の SSoT 化後）G8 を五点として四と分類するため、
    // 「四なのに受け 0 点」＝呼び出し側が防御不可（＝偽 VCT）と誤認する穴が開く。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .white; // C8
    cells[7 * BOARD_SIZE + 3] = .black; // D8
    cells[7 * BOARD_SIZE + 4] = .black; // E8
    cells[7 * BOARD_SIZE + 5] = .black; // F8
    // G8 (6) は空
    cells[7 * BOARD_SIZE + 7] = .black; // H8（着手）
    // I8 (8) は空
    cells[7 * BOARD_SIZE + 9] = .black; // J8
    cells[7 * BOARD_SIZE + 10] = .black; // K8
    cells[7 * BOARD_SIZE + 11] = .black; // L8
    cells[7 * BOARD_SIZE + 12] = .black; // M8
    cells[7 * BOARD_SIZE + 13] = .white; // N8
    bitboard.initFromCells(&cells);

    // 前提: 分類側は四と言う（G8 が五点）
    try testing.expect(classifyThreat(&cells, 7, 7, .black).creates_four);

    // 受け点は G8 を含むこと（0 点＝防御不可にしてはならない）
    const defense = try expectPositions(getThreatDefensePositions(&cells, 7, 7, .black));
    try testing.expect(defense.len > 0);
    var has_g8 = false;
    for (0..defense.len) |i| {
        if (defense.items[i].row == 7 and defense.items[i].col == 6) has_g8 = true;
    }
    try testing.expect(has_g8);
}

test "hasOpenThree: 偽跳び四の裏はウソ三なので活三としない（issue #121）" {
    ll.init();
    // 8 行目に黒 C8 D8 _ F8 G8 H8（col = 2,3,[4],5,6,7）。
    // LUT は F8/G8/H8 から `D8 _ F8 G8 H8` を跳び四と報告するが、窓（中心 ±4）の外の
    // C8 のせいで E8 を埋めると 6 連＝長連。四ではない。
    // かつ F8 G8 H8 は達四にできない（E8 側は長連・I8 側は止め四）ウソ三でもある。
    // 四判定を五点列挙に寄せた（#121）だけだとここが活三として流入するので、
    // 黒のウソ三ガードも併せて入れてある。
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    for ([_]u8{ 2, 3, 5, 6, 7 }) |c| {
        cells[7 * BOARD_SIZE + c] = .black;
    }
    bitboard.initFromCells(&cells);

    try testing.expect(!hasOpenThree(&cells, .black));
}

test "hasOpenThree: 窓外の石が無ければ同じ 3 連は本物の活三（対比・issue #121）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    for ([_]u8{ 5, 6, 7 }) |c| {
        cells[7 * BOARD_SIZE + c] = .black;
    }
    bitboard.initFromCells(&cells);

    try testing.expect(hasOpenThree(&cells, .black));
}

test "hasOpenThree: 本物の跳び四は三として数えない（回帰）" {
    ll.init();
    // 白 E8 F8 G8 _ I8（col = 4,5,6,[7],8）。H8 を埋めれば五 ＝ 本物の跳び四。
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    for ([_]u8{ 4, 5, 6, 8 }) |c| {
        cells[7 * BOARD_SIZE + c] = .white;
    }
    bitboard.initFromCells(&cells);

    try testing.expect(!hasOpenThree(&cells, .white));
}

// =============================================================================
// issue #117 / #118 の回帰テスト
// =============================================================================

/// issue #117 の再現局面（白番・攻めは白）
///
/// - 行3: 黒(3,3) / 白(3,4)(3,5)(3,6) / 空(3,7)(3,8) / 黒(3,9)(3,10)(3,11) / 空(3,12)
///   白 (3,7) が四（受けは (3,8) 一点）。黒 (3,8) は黒の四（受けは (3,12) 一点）。
/// - 白 (4,12)(5,12) と (4,11)(5,10): ブロック点 (3,12) に打つと縦横斜めの活三が 2 本
///   できる（＝block_ct は .three。四ではないので黒に受ける義務はない）。
/// - 黒 (10,4)(10,5)(10,6): ブロック後の局面で黒が持つ活三。黒は白の三を無視して
///   達四を作れるため、白の「三の追い」は間に合わない＝VCT は不成立。
fn setupIssue117Position(cells: []Cell) void {
    cells[3 * BOARD_SIZE + 3] = .black;
    cells[3 * BOARD_SIZE + 4] = .white;
    cells[3 * BOARD_SIZE + 5] = .white;
    cells[3 * BOARD_SIZE + 6] = .white;
    cells[3 * BOARD_SIZE + 9] = .black;
    cells[3 * BOARD_SIZE + 10] = .black;
    cells[3 * BOARD_SIZE + 11] = .black;
    cells[4 * BOARD_SIZE + 12] = .white;
    cells[5 * BOARD_SIZE + 12] = .white;
    cells[4 * BOARD_SIZE + 11] = .white;
    cells[5 * BOARD_SIZE + 10] = .white;
    cells[10 * BOARD_SIZE + 4] = .black;
    cells[10 * BOARD_SIZE + 5] = .black;
    cells[10 * BOARD_SIZE + 6] = .black;
}

test "issue #117 前提: カウンター四のブロック石は三しか作らず、その局面で相手は活三を持つ" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);
    bitboard.initFromCells(&cells);

    // 白の四 (3,7) の受けは (3,8) 一点
    cells[3 * BOARD_SIZE + 7] = .white;
    bitboard.placeStone(3, 7, .white);
    const def = try expectPositions(getThreatDefensePositions(&cells, 3, 7, .white));
    try testing.expectEqual(@as(usize, 1), def.len);
    try testing.expectEqual(@as(u8, 3), def.items[0].row);
    try testing.expectEqual(@as(u8, 8), def.items[0].col);

    // 黒 (3,8) はカウンター四、受けは (3,12) 一点
    cells[3 * BOARD_SIZE + 8] = .black;
    bitboard.placeStone(3, 8, .black);
    try testing.expectEqual(CounterThreat.four, checkDefenseCounterThreat(&cells, 3, 8, .black));
    const bp = quiescence.getFourDefensePosition(&cells, 3, 8, .black).blockPos();
    try testing.expect(bp != null);
    try testing.expectEqual(@as(u8, 3), bp.?.row);
    try testing.expectEqual(@as(u8, 12), bp.?.col);

    // ブロック石 (3,12) は四ではなく三しか作らない
    cells[3 * BOARD_SIZE + 12] = .white;
    bitboard.placeStone(3, 12, .white);
    try testing.expectEqual(CounterThreat.three, checkDefenseCounterThreat(&cells, 3, 12, .white));
    // その局面で黒は活三を持つ（＝白の三を無視して達四を作れる）
    try testing.expect(opponentBlocksThreePursuit(&cells, .black));
}

test "hasVCT: カウンター四のブロックが三しか作らず相手に活三がある場合は偽VCT（issue #117）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!hasVCT(&cells, .white, 0, &limiter, VCT_MAX_DEPTH));
}

test "findVCTSequence: ct=four ブロック経路の偽VCTを返さない（issue #117）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);

    const result = findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
}

/// issue #118 の再現局面（黒番・攻めは黒、受けの白が VCF を持つ）
///
/// - 黒 (7,7)(7,8) と斜めの種 (8,5)(9,4) / (8,11)(9,12):
///   黒 (7,9) で活三ができ、白がどちらの端を受けても黒は四三で勝てる
///   ＝「三の追い」だけで成立する VCT（四の初手はない）。
/// - 白 (1,1)(1,2)(1,3)（左は黒(1,0)で止まり）＋ (2,4)(3,4)(4,4)（下は黒(5,4)で止まり）:
///   白 (1,4) が四四になるため白には VCF がある。ただし白に活三もミセ手もないので
///   #116 のガード（活三 or ミセ手）では検出できない。
fn setupIssue118Position(cells: []Cell) void {
    // 黒（攻め）
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black;
    cells[8 * BOARD_SIZE + 5] = .black;
    cells[9 * BOARD_SIZE + 4] = .black;
    cells[8 * BOARD_SIZE + 11] = .black;
    cells[9 * BOARD_SIZE + 12] = .black;
    // 白（受け）の VCF: (1,4) が四四
    cells[1 * BOARD_SIZE + 1] = .white;
    cells[1 * BOARD_SIZE + 2] = .white;
    cells[1 * BOARD_SIZE + 3] = .white;
    cells[2 * BOARD_SIZE + 4] = .white;
    cells[3 * BOARD_SIZE + 4] = .white;
    cells[4 * BOARD_SIZE + 4] = .white;
    cells[1 * BOARD_SIZE + 0] = .black;
    cells[5 * BOARD_SIZE + 4] = .black;
}

test "issue #118 前提: 相手は活三もミセ手も持たないが VCF を持つ" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue118Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!hasOpenThree(&cells, .white));
    try testing.expect(!hasFourThreeAvailable(&cells, .white));
    try testing.expect(!opponentBlocksThreePursuit(&cells, .white));
    try testing.expect(vcf_mod.hasVCF(&cells, .white, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));
    // 攻め側（黒）に VCF はない＝三で追うしかない
    try testing.expect(!vcf_mod.hasVCF(&cells, .black, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));
}

test "hasVCT: 相手が VCF を持つ局面で三の追いによる偽VCTが成立しない（issue #118）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue118Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH));
}

test "findVCTSequence: 相手 VCF を持つ局面の三の追いを VCT として返さない（issue #118）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue118Position(&cells);

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
}

test "blockThreatContinues: 三のブロックは相手の活三で不成立・四/五なら継続（issue #117）" {
    // issue #117 の再現局面のブロック直後（白(3,7)四 → 黒(3,8)カウンター四 → 白(3,12)ブロック）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);
    cells[3 * BOARD_SIZE + 7] = .white;
    cells[3 * BOARD_SIZE + 8] = .black;
    cells[3 * BOARD_SIZE + 12] = .white;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // ブロック石は三しか作らない ＆ 黒は活三を持つ → 継続不可
    try testing.expectEqual(CounterThreat.three, checkDefenseCounterThreat(&cells, 3, 12, .white));
    try testing.expect(!blockThreatContinues(.three, &cells, .black, 0, &limiter));
    // 四/五なら受けは強制なので相手の活三と無関係に継続可
    try testing.expect(blockThreatContinues(.four, &cells, .black, 0, &limiter));
    try testing.expect(blockThreatContinues(.win, &cells, .black, 0, &limiter));
    // 脅威なしは継続不可
    try testing.expect(!blockThreatContinues(.none, &cells, .black, 0, &limiter));

    // 黒の活三（行10）を消すと、三のブロックでも継続可
    cells[10 * BOARD_SIZE + 4] = .empty;
    cells[10 * BOARD_SIZE + 5] = .empty;
    cells[10 * BOARD_SIZE + 6] = .empty;
    bitboard.initFromCells(&cells);
    try testing.expect(blockThreatContinues(.three, &cells, .black, 0, &limiter));
}

test "findVCTSequenceFromFirstMove: ct=four ブロック経路でも偽VCTを返さない（issue #117）" {
    // findVCTByFirstMoveIteration（振り返り）から wasm 経由で呼ばれる live 経路。
    // この局面はエントリのガード（黒の活三）で棄却されるため修正前から緑だが、
    // 判別力のあるテストは上の hasVCT / blockThreatContinues 側にある。
    // エントリをすり抜ける局面（ブロック後にはじめて受け手が脅威を得る形）は、
    // 「受け手の counter-four の石が新たに脅威を作る」＝その石が根の時点で
    // 四三点（ミセ手）になるため、エントリのミセ手ガードが必ず先に発火する。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);

    const result = findVCTSequenceFromFirstMove(&cells, .{ .row = 3, .col = 7 }, .white, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!result.found);
}

test "opponentBlocksThreePursuitWithShallowVCF: 相手VCFはノード深さ1まで検出しそれ以降は見ない（issue #118）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue118Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 白は活三もミセ手も持たないので、検出できるのは VCF プローブのみ
    try testing.expect(!opponentBlocksThreePursuit(&cells, .white));
    try testing.expect(opponentBlocksThreePursuitWithShallowVCF(&cells, .white, 0, &limiter));
    try testing.expect(opponentBlocksThreePursuitWithShallowVCF(&cells, .white, OPPONENT_VCF_PROBE_MAX_NODE_DEPTH, &limiter));
    try testing.expect(!opponentBlocksThreePursuitWithShallowVCF(&cells, .white, OPPONENT_VCF_PROBE_MAX_NODE_DEPTH + 1, &limiter));
    // プローブの消費ノードは呼び出し元 limiter に加算される（#119 の部分払い）
    try testing.expect(limiter.nodes > 0);
}

// =============================================================================
// issue #119: VCT 経路のノード計上
// =============================================================================

/// 四が一切作れない（＝VCF 経路がノードを消費しない）局面を作る。
///
/// 黒 (7,7)(7,8) の 2 連だけ。脅威手は活三を作る手のみで四は無いので、
/// `vcf_mod.hasVCF` は四手の列挙で 0 手＝ノード消費 0 になる。
/// したがって計上されたノードはすべて VCT 経路由来と言い切れる。
fn setupThreeOnlyPosition(cells: []Cell) void {
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .black;
}

test "hasVCT: 四の無い局面でも攻め手をノードとして計上する（issue #119）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupThreeOnlyPosition(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 前提: 黒に四は無い＝VCF はノードを消費しない（修正前はここが 0 のままだった）
    try testing.expect(!vcf_mod.hasVCF(&cells, .black, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));
    try testing.expectEqual(@as(u32, 0), limiter.nodes);

    _ = hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH);
    try testing.expect(limiter.nodes > 0);
}

test "hasVCT: max_nodes が探索を打ち切る（issue #119）" {
    // 「四で相手の活三を潰してから三で追う」ケース（無制限なら true）と同じ局面。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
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
    bitboard.initFromCells(&cells);

    var unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(hasVCT(&cells, .white, 0, &unlimited, VCT_MAX_DEPTH));

    var tight = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 1 };
    try testing.expect(!hasVCT(&cells, .white, 0, &tight, VCT_MAX_DEPTH));
}

test "findVCTSequence: 消費ノード数を結果に返す（issue #119）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupThreeOnlyPosition(&cells);

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!result.found);
    // 修正前は VCT 経路が一切ノードを進めなかったため 0 だった
    try testing.expect(result.nodes > 0);
}

test "findVCTSequence: max_nodes が探索を打ち切る（issue #119）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue27Position(&cells);

    const unlimited = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    const tight = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 1, false, .lenient);
    // 予算 1 ノードでは無制限探索より消費が小さい（＝上限が機能している）
    try testing.expect(tight.nodes < unlimited.nodes);
}

test "findVCTSequenceFromFirstMove: collect_branches で詰み木を構築する（issue #122）" {
    // 収集モードの重い統合テストの定位置は `vct_tree_test.zig`（test-slow）だが、
    // これは 8 石の合成局面で即座に終わる軽量テストなので pre-commit 側に置く。
    // 修正前は `_ = collect_branches;` で引数が黙って捨てられており、
    // wasm から collect_branches=1 を渡しても木は返らなかった。
    // 行7: 黒 (7,2) が端を止めた白 3 連 → 白 (7,6) が四（受けは (7,7) 一点）。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .black;
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[10 * BOARD_SIZE + 6] = .white;
    cells[10 * BOARD_SIZE + 7] = .white;
    cells[11 * BOARD_SIZE + 8] = .white;
    cells[12 * BOARD_SIZE + 8] = .white;

    const first_move = Position{ .row = 7, .col = 6 };

    const without_tree = findVCTSequenceFromFirstMove(&cells, first_move, .white, 6, 0, 0, false);
    try testing.expect(without_tree.found);
    try testing.expectEqual(ft.TREE_TERMINAL, without_tree.tree_root);

    const with_tree = findVCTSequenceFromFirstMove(&cells, first_move, .white, 6, 0, 0, true);
    try testing.expect(with_tree.found);
    try testing.expect(with_tree.tree_root != ft.TREE_TERMINAL);
    // 木の根は初手そのもの
    try testing.expectEqual(first_move.row, g_tree_arena.nodes[with_tree.tree_root].attacker.row);
    try testing.expectEqual(first_move.col, g_tree_arena.nodes[with_tree.tree_root].attacker.col);
    // 根の受けは 1 点以上あり、メインライン（手順の 2 手目）が defenses[0]
    const root = g_tree_arena.nodes[with_tree.tree_root];
    try testing.expect(root.defense_count > 0);
    try testing.expectEqual(with_tree.sequence[1].row, g_tree_arena.defenses[root.defense_start].defender.row);
    try testing.expectEqual(with_tree.sequence[1].col, g_tree_arena.defenses[root.defense_start].defender.col);
}

test "findVCTSequenceRecursive: max_len 未満の手順しか返さない（issue #122 レバー2）" {
    // 行7: 黒 (7,2) が端を止めた白 3 連 → 白 (7,6) の四から手順長 5 で詰む局面。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .black;
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[10 * BOARD_SIZE + 6] = .white;
    cells[10 * BOARD_SIZE + 7] = .white;
    cells[11 * BOARD_SIZE + 8] = .white;
    cells[12 * BOARD_SIZE + 8] = .white;

    // 上限なしの手順長を基準にする
    const full = findVCTSequence(&cells, .white, 6, 0, 0, false, .lenient);
    try testing.expect(full.found);
    const full_len = full.len;
    try testing.expect(full_len > 1);

    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };

    // 上限 = 実際の手順長 → 「これ未満」を満たせないので見つからない
    {
        var context = VCTRecursiveContext{
            .is_forbidden_trap = false,
            .collect_branches = false,
            .branches = undefined,
            .branch_count = 0,
        };
        var seq: [64]Position = undefined;
        var len: u8 = 0;
        try testing.expect(!findVCTSequenceRecursive(&cells, .white, 0, 6, &limiter, &seq, &len, &context, full_len));
    }

    // 上限 = 手順長 + 1 → 従来どおり同じ手順が見つかる
    {
        var context = VCTRecursiveContext{
            .is_forbidden_trap = false,
            .collect_branches = false,
            .branches = undefined,
            .branch_count = 0,
        };
        var seq: [64]Position = undefined;
        var len: u8 = 0;
        try testing.expect(findVCTSequenceRecursive(&cells, .white, 0, 6, &limiter, &seq, &len, &context, full_len + 1));
        try testing.expectEqual(full_len, len);
        var i: u8 = 0;
        while (i < len) : (i += 1) {
            try testing.expectEqual(full.sequence[i].row, seq[i].row);
            try testing.expectEqual(full.sequence[i].col, seq[i].col);
        }
    }
}

test "VCT探索は委譲した VCF のノードも予算に計上する（issue #119）" {
    // VCT 経路は VCF を独自 limiter で回すので、その消費を親へ加算しないと
    // 予算が実態より小さく見える（＝ max_nodes が緩む）。
    // 白 (7,6) の四から始まる局面は VCF 探索が実際に走る。
    // 置換表と「四追いの有無の先読み」が効くと消費が VCF 単体より減るので、計上の漏れを
    // 見るこのテストは置換表なしで比べる。
    vcf_mod.tt_enabled = false;
    defer vcf_mod.tt_enabled = true;
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .black;
    cells[7 * BOARD_SIZE + 3] = .white;
    cells[7 * BOARD_SIZE + 4] = .white;
    cells[7 * BOARD_SIZE + 5] = .white;
    cells[10 * BOARD_SIZE + 6] = .white;
    cells[10 * BOARD_SIZE + 7] = .white;
    cells[11 * BOARD_SIZE + 8] = .white;
    cells[12 * BOARD_SIZE + 8] = .white;
    bitboard.initFromCells(&cells);

    // 同一局面の VCF 単体の消費ノード
    const vcf_only = vcf_mod.findVCFSequence(&cells, .white, vcf_mod.VCF_MAX_DEPTH, 0, 0);
    try testing.expect(vcf_only.nodes > 0);

    const vct = findVCTSequence(&cells, .white, 6, 0, 0, false, .lenient);
    try testing.expect(vct.found);
    // VCT は入口で同じ VCF を回すので、少なくともその消費ぶんは計上されていなければ
    // ならない（この局面は入口の VCF で解決するので両者は一致する。委譲先の消費を
    // 加算していなかった #119 以前はここが 0 になる）。
    try testing.expect(vct.nodes >= vcf_only.nodes);

    // 三の追いが要る局面（入口の活三ガードで VCF-only に落ちる）でも、
    // 委譲先の VCF ぶんが計上されていること
    var cells2 = [_]Cell{.empty} ** CELL_COUNT;
    cells2[7 * BOARD_SIZE + 4] = .white;
    cells2[7 * BOARD_SIZE + 5] = .white;
    cells2[7 * BOARD_SIZE + 6] = .white;
    cells2[7 * BOARD_SIZE + 3] = .black;
    cells2[4 * BOARD_SIZE + 4] = .black;
    cells2[5 * BOARD_SIZE + 5] = .black;
    cells2[6 * BOARD_SIZE + 6] = .black;
    const vcf_only2 = vcf_mod.findVCFSequence(&cells2, .white, vcf_mod.VCF_MAX_DEPTH, 0, 0);
    try testing.expect(vcf_only2.nodes > 0);
    const vct2 = findVCTSequence(&cells2, .white, 6, 0, 0, false, .lenient);
    try testing.expect(vct2.nodes >= vcf_only2.nodes);
}

// === issue #130: getThreatDefensePositions の 3 値化 ===

test "issue #130: 脅威でない手は no_threat（活四の防御不可と区別する）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 孤立した黒石: 四でも三でもない
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.initFromCells(&cells);

    try testing.expectEqual(ThreatDefense.no_threat, getThreatDefensePositions(&cells, 7, 7, .black));
    // 分類側とも一致（脅威ゼロ）
    const c = classifyThreat(&cells, 7, 7, .black);
    try testing.expect(!c.creates_four and !c.creates_open_three);
}

test "issue #130: 偽跳び四の裏のウソ三も no_threat（issue #121 の形）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 8 行目に黒 C8 D8 _ F8 G8 H8。E8 を埋めると 6 連＝長連なので四ではなく、
    // F8 G8 H8 も達四にできないウソ三。つまり脅威が成立していない。
    for ([_]u8{ 2, 3, 5, 6, 7 }) |c| {
        cells[7 * BOARD_SIZE + c] = .black;
    }
    bitboard.initFromCells(&cells);

    // 旧実装ではこの手の受け点は「G8 の連続三の受け」が出るので positions になるが、
    // 四としては成立していない（受けが広い＝防御側有利の健全側）。
    // 少なくとも「受け 0 点 ＝ 防御不可（＝攻撃側の勝ち）」にはならないことを固定する。
    switch (getThreatDefensePositions(&cells, 7, 6, .black)) {
        .unstoppable => return error.FalseUnstoppable,
        .no_threat, .positions => {},
    }
}

test "issue #130: 活四は unstoppable・止め四は positions（#129 レビューの再現形）" {
    // 8 行目（row=7）: C8白 D8黒 E8黒 F8黒 G8空 H8黒 I8空 J8黒 K8黒 L8黒 M8黒 N8白
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 2] = .white; // C8
    cells[7 * BOARD_SIZE + 3] = .black; // D8
    cells[7 * BOARD_SIZE + 4] = .black; // E8
    cells[7 * BOARD_SIZE + 5] = .black; // F8
    cells[7 * BOARD_SIZE + 7] = .black; // H8
    cells[7 * BOARD_SIZE + 9] = .black; // J8
    cells[7 * BOARD_SIZE + 10] = .black; // K8
    cells[7 * BOARD_SIZE + 11] = .black; // L8
    cells[7 * BOARD_SIZE + 12] = .black; // M8
    cells[7 * BOARD_SIZE + 13] = .white; // N8
    bitboard.initFromCells(&cells);

    // H8 は止め四（受けは G8。I8 は埋めると長連なので五点ではない）
    const h8 = try expectPositions(getThreatDefensePositions(&cells, 7, 7, .black));
    try testing.expect(h8.contains(7, 6));

    // N8 の白石は孤立（黒に挟まれているだけ）＝脅威なし
    try testing.expectEqual(ThreatDefense.no_threat, getThreatDefensePositions(&cells, 7, 13, .white));

    // 白の活四は unstoppable
    var open4 = [_]Cell{.empty} ** CELL_COUNT;
    for ([_]u8{ 5, 6, 7, 8 }) |c| {
        open4[7 * BOARD_SIZE + c] = .white;
    }
    bitboard.initFromCells(&open4);
    try testing.expectEqual(ThreatDefense.unstoppable, getThreatDefensePositions(&open4, 7, 8, .white));
}

test "issue #130: 脅威でない初手から VCT は成立しない（isVCTFirstMove / findVCTSequenceFromFirstMove）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[9 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&cells);

    // (0,0) は孤立点＝四でも活三でもないので VCT の初手になり得ない
    // （3 値化前は `getThreatDefensePositions` の空リストを「防御不可」と読み違えると
    //   ここが true になった。ガードではなく型で防いでいることの固定）
    try testing.expect(!isVCTFirstMove(&cells, .{ .row = 0, .col = 0 }, .black, 4, 0, 0));

    const seq = findVCTSequenceFromFirstMove(&cells, .{ .row = 0, .col = 0 }, .black, 4, 0, 0, false);
    try testing.expect(!seq.found);
}

// =============================================================================
// issue #140 の回帰テスト
// =============================================================================

/// issue #140 の再現局面（黒番・攻めは黒）
///
/// 主筋: 黒 (7,7) は「列7の止め四（受けは (8,7) 一点）＋ 行7の活三（受けに (7,8) を含む）」。
/// - 白が (7,8) で活三を受けると、同時に斜め (4,11)(5,10)(6,9)(7,8) の**カウンター四**に
///   なる（黒 (3,12) が上端を止めているので五点は (8,7) 一点）。
/// - 黒はそのカウンター四を (8,7) でブロックする。この石は列7を (4,7)〜(8,7) の**五連**に
///   する＝その場で黒の勝ち（`block_ct == .win`）。
/// - ところが (8,7) は斜め (7,6)(8,7)(9,8) の活三も同時に作るので
///   `getThreatDefensePositions` は `.positions` を返す。`.win` を早期 return しないと
///   受けの列挙に入り、そこで白 (10,9)（列9の四）に切り返されて「不成立」と判定される
///   ＝すでに五連ができている勝ちを取りこぼす（偽陰性 = issue #140）。
///
/// 攻めを黒にしているのは、五連ができた後の盤面から**もう一度勝ち直せない**ようにするため
/// （白なら列7を伸ばして長連でも勝てるので、偽陰性が偶然埋め合わされてしまう）。
/// 白の (5,9)(6,8)(8,6)（跳び三・活四にはできない）は、黒が (8,7) から四で追い始めるのを
/// 止めるための細工: 黒 (8,7) の四に白が (7,7) で受けるとカウンター四になるので、
/// 黒に根の VCF は無く、勝ちはこの VCT 手順しかない。
fn setupIssue140Position(cells: []Cell) void {
    // 黒（攻め）: 列7の三（上端は白 (3,7) 止め）
    cells[4 * BOARD_SIZE + 7] = .black;
    cells[5 * BOARD_SIZE + 7] = .black;
    cells[6 * BOARD_SIZE + 7] = .black;
    // 黒: 行7の二（(7,7) を打つと活三）
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    // 黒: 斜めの相方（ブロック点 (8,7) を打つと (7,6)(8,7)(9,8) の活三＝五連と同時にできる別方向の脅威）
    cells[9 * BOARD_SIZE + 8] = .black;
    // 黒: 白の斜め四の上端止め（白のカウンター四の五点を (8,7) 一点にする）
    cells[3 * BOARD_SIZE + 12] = .black;
    // 黒: 白の跳び三の上端止め（白のカウンター四の五点を (9,5) 一点にする）
    cells[4 * BOARD_SIZE + 10] = .black;
    // 白（受け）
    cells[3 * BOARD_SIZE + 7] = .white;
    // 白: (7,8) でカウンター四になる斜め
    cells[4 * BOARD_SIZE + 11] = .white;
    cells[5 * BOARD_SIZE + 10] = .white;
    cells[6 * BOARD_SIZE + 9] = .white;
    // 白: (7,7) でカウンター四になる跳び三（黒の根 VCF 封じ。五点は (9,5)）
    cells[5 * BOARD_SIZE + 9] = .white;
    cells[6 * BOARD_SIZE + 8] = .white;
    cells[8 * BOARD_SIZE + 6] = .white;
}

test "issue #140 前提: ブロック石が五連＋別方向の活三を同時に作る" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 受け手（白）はエントリのガードに掛からない（活三・ミセ手・VCF なし）
    try testing.expectEqual(OpponentThreat.none, classifyOpponentThreat(&cells, .white, .root, &limiter));
    // 攻め手（黒）に根の VCF はない＝この局面の勝ちは VCT 経路でしか出ない
    try testing.expect(!vcf_mod.hasVCF(&cells, .black, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));

    // 黒 (7,7): 列7の止め四 ＋ 行7の活三 → 受けに (8,7) と (7,8) を含む
    cells[7 * BOARD_SIZE + 7] = .black;
    bitboard.placeStone(7, 7, .black);
    const def = try expectPositions(getThreatDefensePositions(&cells, 7, 7, .black));
    try testing.expect(def.contains(8, 7));
    try testing.expect(def.contains(7, 8));

    // 白 (7,8) はカウンター四、受けは (8,7) 一点
    cells[7 * BOARD_SIZE + 8] = .white;
    bitboard.placeStone(7, 8, .white);
    try testing.expectEqual(CounterThreat.four, checkDefenseCounterThreat(&cells, 7, 8, .white));
    const bp = quiescence.getFourDefensePosition(&cells, 7, 8, .white).blockPos();
    try testing.expect(bp != null);
    try testing.expectEqual(@as(u8, 8), bp.?.row);
    try testing.expectEqual(@as(u8, 7), bp.?.col);

    // ブロック石 (8,7) は列7の五連＝ .win。かつ斜めの活三も作るので受け点が返る
    // （＝ `.win` を早期 return しないと受けの列挙に入ってしまう形）
    cells[8 * BOARD_SIZE + 7] = .black;
    bitboard.placeStone(8, 7, .black);
    try testing.expectEqual(CounterThreat.win, checkDefenseCounterThreat(&cells, 8, 7, .black));
    const block_def = try expectPositions(getThreatDefensePositions(&cells, 8, 7, .black));
    try testing.expect(block_def.contains(10, 9));
}

test "evaluateCounterThreat: ブロック石が五連なら受けを列挙せず勝ち（issue #140）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&cells);
    // 黒 (7,7) の四三 → 白 (7,8) のカウンター四まで進めた局面
    cells[7 * BOARD_SIZE + 7] = .black;
    cells[7 * BOARD_SIZE + 8] = .white;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 五連なのだから探索深度に依らず勝ち。修正前はブロック石 (8,7) の斜め活三の受けを
    // 列挙して再帰していたため、深度 1（＝これ以上潜れない）では false を返していた。
    try testing.expect(evaluateCounterThreat(
        .four,
        &cells,
        .black,
        .{ .row = 7, .col = 8 },
        0,
        &limiter,
        1,
    ));
    try testing.expect(evaluateCounterThreat(
        .four,
        &cells,
        .black,
        .{ .row = 7, .col = 8 },
        0,
        &limiter,
        VCT_MAX_DEPTH,
    ));
}

test "hasVCT: ブロック石が五連になる VCT を取りこぼさない（issue #140）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 手順は「(7,7) → 受け → 継続」の 2 手 + 受けなので浅い深度で足りる。
    // 修正前は (7,8) の受けに対して五連の勝ちを取りこぼし、その埋め合わせに
    // 深い探索が必要だった。
    try testing.expect(hasVCT(&cells, .black, 0, &limiter, 2));
    try testing.expect(hasVCT(&cells, .black, 0, &limiter, VCT_MAX_DEPTH));
}

test "findVCTSequence: ブロック石が五連になる VCT を取りこぼさない（issue #140）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&cells);

    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(result.found);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].row);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].col);
}

test "findVCTSequenceFromFirstMove: ブロック石が五連になる VCT を取りこぼさない（issue #140）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&cells);

    const shallow = findVCTSequenceFromFirstMove(&cells, .{ .row = 7, .col = 7 }, .black, 2, 0, 0, false);
    try testing.expect(shallow.found);

    const result = findVCTSequenceFromFirstMove(&cells, .{ .row = 7, .col = 7 }, .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(result.found);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].row);
    try testing.expectEqual(@as(u8, 7), result.sequence[0].col);
}

// =============================================================================
// issue #146 の回帰テスト
// =============================================================================

/// issue #146 の再現局面（黒番・攻めは黒）
///
/// 主筋: 黒 (7,8) は行7の止め四（受けは (7,9) 一点）。
/// - 白 (7,9) はその受けであると同時に、列9 (7,9)(8,9)(9,9)(10,9) の**カウンター四**に
///   なる（黒 (11,9) が下端を止めているので五点は (6,9) 一点）。
/// - 黒はこのカウンター四を (6,9) でブロックしたい。この石は行6 (6,9)〜(6,12) の四と
///   斜め (8,7)(7,8)(6,9)(5,10) の四を同時に作る＝**四四の禁手**なので、実戦では黒は
///   そこに打てない。つまり黒は白の四を止められず、この筋の VCT は不成立。
/// - ところが修正前は `getFourDefensePosition` の結果をそのまま置石しており、
///   ブロック点の禁手を確認していなかった。ブロック石は `.four` と分類され、
///   四四（受け点 2 個を両方は塞げない）で「勝ち」と判定される＝**偽 VCT**。
///
/// 斜めの四は黒の攻め手 (7,8) が完成させるので、**根の時点では (6,9) は四三で合法**。
/// これにより「白 (7,9) の四を黒が止められない＝白の根 VCF」にならず、
/// `findVCTSequence` のエントリガード（相手 VCF）が先に発火しない
/// （＝ `hasVCT` だけでなく `findVCTSequence` でも判別力がある）。
///
/// 白 (9,6) は斜めの上端止め（黒の四を活四にしないため）、
/// 白 (7,4) / (6,13) は黒の三の端止め（黒の四点を (7,8) と (6,9) の 2 つに限定するため）。
fn setupIssue146Position(cells: []Cell) void {
    // 黒: 行7の三（左端は白 (7,4) 止め → 四点は (7,8) 一点）
    cells[7 * BOARD_SIZE + 5] = .black;
    cells[7 * BOARD_SIZE + 6] = .black;
    cells[7 * BOARD_SIZE + 7] = .black;
    // 黒: 行6の三（右端は白 (6,13) 止め → 四点は (6,9) 一点）
    cells[6 * BOARD_SIZE + 10] = .black;
    cells[6 * BOARD_SIZE + 11] = .black;
    cells[6 * BOARD_SIZE + 12] = .black;
    // 黒: 斜めの相方（(7,8) と (6,9) が揃うと四）
    cells[8 * BOARD_SIZE + 7] = .black;
    cells[5 * BOARD_SIZE + 10] = .black;
    // 黒: 白の列9の四の下端止め（五点を (6,9) 一点にする）
    cells[11 * BOARD_SIZE + 9] = .black;
    // 白: 黒の行7の三の左端止め
    cells[7 * BOARD_SIZE + 4] = .white;
    // 白: 黒の行6の三の右端止め
    cells[6 * BOARD_SIZE + 13] = .white;
    // 白: 黒の斜めの端止め（(6,9) の斜め四を活四にしない）
    cells[9 * BOARD_SIZE + 6] = .white;
    // 白: (7,9) でカウンター四になる列9の三
    cells[8 * BOARD_SIZE + 9] = .white;
    cells[9 * BOARD_SIZE + 9] = .white;
    cells[10 * BOARD_SIZE + 9] = .white;
}

test "issue #146 前提: ブロック点は根では合法・攻め手の後に四四の禁手になる" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&cells);
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 受け手（白）はエントリのガードに掛からない（活三・ミセ手・VCF なし）。
    // ＝根では黒がブロック点 (6,9) に打てるので白の四は止まる。
    try testing.expectEqual(OpponentThreat.none, classifyOpponentThreat(&cells, .white, .root, &limiter));
    // 攻め手（黒）に根の VCF はない＝この局面の「勝ち」は VCT 経路でしか出ない
    try testing.expect(!vcf_mod.hasVCF(&cells, .black, 0, &limiter, vcf_mod.VCF_MAX_DEPTH));
    // 根では (6,9) は四三＝合法
    try testing.expectEqual(forbidden.ForbiddenType.none, forbidden.checkForbiddenMove(&cells, 6, 9));

    // 黒 (7,8): 行7の止め四 → 受けは (7,9) を含む
    cells[7 * BOARD_SIZE + 8] = .black;
    bitboard.placeStone(7, 8, .black);
    const def = try expectPositions(getThreatDefensePositions(&cells, 7, 8, .black));
    try testing.expect(def.contains(7, 9));

    // 白 (7,9) はカウンター四、ブロック点は (6,9) 一点
    cells[7 * BOARD_SIZE + 9] = .white;
    bitboard.placeStone(7, 9, .white);
    try testing.expectEqual(CounterThreat.four, checkDefenseCounterThreat(&cells, 7, 9, .white));
    const bp = quiescence.getFourDefensePosition(&cells, 7, 9, .white).blockPos();
    try testing.expect(bp != null);
    try testing.expectEqual(@as(u8, 6), bp.?.row);
    try testing.expectEqual(@as(u8, 9), bp.?.col);

    // そのブロック点は黒の四四＝禁手（五連は作らないので禁手が優先する）
    try testing.expect(!forbidden.checkFive(&cells, 6, 9, .black));
    try testing.expectEqual(forbidden.ForbiddenType.double_four, forbidden.checkForbiddenMove(&cells, 6, 9));

    // それでもブロック石自体は `.four` と分類され、受け点 2 個の四四になる
    // （＝禁手を見ないと「両方は塞げない＝勝ち」と読んでしまう形そのもの）
    cells[6 * BOARD_SIZE + 9] = .black;
    bitboard.placeStone(6, 9, .black);
    try testing.expectEqual(CounterThreat.four, checkDefenseCounterThreat(&cells, 6, 9, .black));
    const block_def = try expectPositions(getThreatDefensePositions(&cells, 6, 9, .black));
    try testing.expect(block_def.contains(6, 8));
    try testing.expect(block_def.contains(4, 11));
}

test "evaluateCounterThreat: ブロック点が黒の禁手なら VCT 不成立（issue #146）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&cells);
    // 黒 (7,8) の四 → 白 (7,9) のカウンター四まで進めた局面
    cells[7 * BOARD_SIZE + 8] = .black;
    cells[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&cells);

    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    try testing.expect(!evaluateCounterThreat(
        .four,
        &cells,
        .black,
        .{ .row = 7, .col = 9 },
        0,
        &limiter,
        VCT_MAX_DEPTH,
    ));
}

test "classifyBlock: 禁手は stop・五連は win_now・それ以外は continue_search（issue #145）" {
    ll.init();
    var limiter = TimeLimiter{
        .start_time = 0,
        .time_limit = 0,
        .nodes = 0,
        .max_nodes = 0,
    };

    // 攻め手 (7,8) がまだ無い局面: ブロック点 (6,9) は行6の四だけ＝四三で合法 → 受けの列挙へ
    var without_attack = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&without_attack);
    without_attack[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&without_attack);
    try testing.expectEqual(
        BlockOutcome.continue_search,
        classifyBlock(&without_attack, .{ .row = 6, .col = 9 }, .black, 0, &limiter),
    );
    // 判定のあいだだけ置いて外すので盤面は不変
    try testing.expectEqual(Cell.empty, without_attack[6 * BOARD_SIZE + 9]);

    // 攻め手 (7,8) を打つと (6,9) は四四の禁手になる → ブロックできない（issue #146）
    var forbidden_block = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&forbidden_block);
    forbidden_block[7 * BOARD_SIZE + 8] = .black;
    forbidden_block[7 * BOARD_SIZE + 9] = .white;
    bitboard.initFromCells(&forbidden_block);
    try testing.expectEqual(
        BlockOutcome.stop,
        classifyBlock(&forbidden_block, .{ .row = 6, .col = 9 }, .black, 0, &limiter),
    );

    // ブロック石が五連になる局面（issue #140）は win_now
    var win_block = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue140Position(&win_block);
    win_block[7 * BOARD_SIZE + 7] = .black;
    win_block[7 * BOARD_SIZE + 8] = .white;
    bitboard.initFromCells(&win_block);
    try testing.expectEqual(
        BlockOutcome.win_now,
        classifyBlock(&win_block, .{ .row = 8, .col = 7 }, .black, 0, &limiter),
    );
}

test "findVCTMove / isVCTFirstMove: ブロック点が黒の禁手なら偽 VCT を主張しない（issue #146）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&cells);
    bitboard.initFromCells(&cells);

    // 対局 CPU 経路。修正前はこの偽 VCT の初手 (7,8) をそのまま着手として返していた。
    // この局面には (7,8) 以外の初手（(4,10) の活三 → (7,9) で白のカウンター四点を
    // 埋めつつ四 → 四 → 活四）による本物の追い詰めがあるので、
    // 「(7,8) を初手として返さない」ことを確認する（「なし」を要求するのは過剰）。
    const move = findVCTMove(&cells, .black, VCT_MAX_DEPTH, 0);
    try testing.expect(move != null);
    try testing.expect(!(move.?.row == 7 and move.?.col == 8));
    // 筋を固定した VCT 初手判定（修正前は true）
    try testing.expect(!isVCTFirstMove(&cells, .{ .row = 7, .col = 8 }, .black, VCT_MAX_DEPTH, 0, 0));

    // 注: 局面全体の `hasVCT`（エントリガード・カウンターフォー耐性検証を通さない
    // 再帰本体の公開 API）は (7,8) 以外の初手でも true を返すため、この局面では
    // 判別材料にならない。判別は上の 2 本と `evaluateCounterThreat`（筋を固定した
    // 単体テスト）で行う。
}

test "findVCTSequence: ブロック点が黒の禁手なら偽 VCT を主張しない（issue #146）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&cells);

    // 旧実装は最初に見つかった (7,8) 手順を事後の耐性検証で棄却すると反復深化ごと
    // 打ち切っていたため「なし」だったが、本物の追い詰め（初手 (4,10)）が存在する。
    // 主張してはならないのは「初手 (7,8) の偽 VCT」であって「追い詰めなし」ではない。
    const result = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(result.found);
    try testing.expect(!(result.sequence[0].row == 7 and result.sequence[0].col == 8));
}

test "findVCTSequenceFromFirstMove: ブロック点が黒の禁手なら偽 VCT を主張しない（issue #146）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue146Position(&cells);

    const result = findVCTSequenceFromFirstMove(&cells, .{ .row = 7, .col = 8 }, .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!result.found);
}

test "収集モード: 非収集で決めた攻め手だけを全受け展開し、ノード予算内で分岐付きの木を返す" {
    // 振り返りで分岐が出なくなっていた局面（黒 11 手目）。全攻め手を全受け展開していた
    // 旧実装は振り返りのノード予算（5M）で打ち切られ、木が付かなかった。
    var cells = [_]Cell{.empty} ** 225;
    const kifu = "H8 I9 I8 H7 G10 H9 F9 E8 F10 F7";
    var it = std.mem.tokenizeScalar(u8, kifu, ' ');
    var n: u16 = 0;
    while (it.next()) |tok| {
        const col: u8 = tok[0] - 'A';
        const num = std.fmt.parseInt(u8, tok[1..], 10) catch unreachable;
        cells[@as(u16, 15 - num) * BOARD_SIZE + col] = if (n % 2 == 0) .black else .white;
        n += 1;
    }

    const plain = findVCTSequence(&cells, .black, 6, 0, 5_000_000, false, .lenient);
    try testing.expect(plain.found);

    const collected = findVCTSequence(&cells, .black, 6, 0, 5_000_000, true, .lenient);
    try testing.expect(collected.found);
    // 攻め手は非収集の探索と同じ
    try testing.expectEqual(plain.sequence[0].row, collected.sequence[0].row);
    try testing.expectEqual(plain.sequence[0].col, collected.sequence[0].col);
    // 根の三に対する受けが複数載っている（一本道ではない）
    try testing.expect(collected.tree_root != ft.TREE_TERMINAL);
    try testing.expect(g_tree_arena.nodes[collected.tree_root].defense_count >= 2);
}

/// 棋譜（"H8 I9 ..."、黒から交互）の局面を置く。bitboard も同期する。
fn setupKifu(cells: []Cell, kifu: []const u8) void {
    var it = std.mem.tokenizeScalar(u8, kifu, ' ');
    var n: u16 = 0;
    while (it.next()) |tok| {
        const p = kifuPos(tok);
        cells[@as(u16, p.row) * BOARD_SIZE + p.col] = if (n % 2 == 0) .black else .white;
        n += 1;
    }
    bitboard.initFromCells(cells);
}

fn kifuPos(tok: []const u8) Position {
    const num = std.fmt.parseInt(u8, tok[1..], 10) catch unreachable;
    return .{ .row = 15 - num, .col = tok[0] - 'A' };
}

/// 序盤即詰み問題（旧問 18）で見つかった局面。黒 G6 で G 列が三、白 G9 は三を止めつつ
/// E9 F9 G9 _ I9 の四。黒は H9 で止めるしかなく、H9 は E6 _ G8 H9 の三を作る。
/// ところが白 C9 の四を黒が D9 で止めると、三の四の点 F7 が四四の禁手になり、
/// 黒の三は消える（白は手番を取り返し、白に詰みがある。Rapfi: 白の 13 手）。
const EARLY_MATE_G6_KIFU = "H8 I9 I8 H7 G7 I6 E5 F9 G8 J8 E8 F8 E6 E9 G6 G9";

test "classifyBlock: 止めた石の三が、相手の反撃の四と止めの後に禁手で消えるなら stop" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, EARLY_MATE_G6_KIFU);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };

    try testing.expectEqual(
        BlockOutcome.stop,
        classifyBlock(&cells, kifuPos("H9"), .black, 0, &limiter),
    );
}

test "threatIsLive: 達四の点が黒の禁手になった三は死んでいる" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, EARLY_MATE_G6_KIFU ++ " H9");
    const h9 = kifuPos("H9");
    // H9 の三（E6 _ G8 H9）は F7 で達四になる＝生きている
    try testing.expect(threatIsLive(&cells, h9, .black));
    // 白 C9・黒 D9 の後は F7 が四四の禁手＝死んでいる（checkDefenseCounterThreat は三のまま）
    setupKifu(&cells, EARLY_MATE_G6_KIFU ++ " H9 C9 D9");
    try testing.expectEqual(CounterThreat.three, checkDefenseCounterThreat(&cells, h9.row, h9.col, .black));
    try testing.expect(!threatIsLive(&cells, h9, .black));
}

test "classifyBlock: 止めた石の三がはじめから禁手で死んでいるなら stop" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 白 C9・黒 D9 を先に置いた局面（F7 は黒の四四の禁手。白 G9 の四の止めは H9）
    setupKifu(&cells, EARLY_MATE_G6_KIFU);
    const c9 = kifuPos("C9");
    const d9 = kifuPos("D9");
    cells[@as(u16, c9.row) * BOARD_SIZE + c9.col] = .white;
    cells[@as(u16, d9.row) * BOARD_SIZE + d9.col] = .black;
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(
        BlockOutcome.stop,
        classifyBlock(&cells, kifuPos("H9"), .black, 0, &limiter),
    );
}

test "classifyBlock: 止めた石の三が生きていて反撃の四でも消えないなら continue_search（白の攻め）" {
    // issue #117 の局面から黒の活三（行10）を除いたもの。白 (3,7) の四 → 黒 (3,8) の反撃の四
    // → 白 (3,12) の止めは三を作る（`blockThreatContinues` の三の継続ケースと同じ局面）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupIssue117Position(&cells);
    cells[3 * BOARD_SIZE + 7] = .white;
    cells[3 * BOARD_SIZE + 8] = .black;
    cells[10 * BOARD_SIZE + 4] = .empty;
    cells[10 * BOARD_SIZE + 5] = .empty;
    cells[10 * BOARD_SIZE + 6] = .empty;
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(
        BlockOutcome.continue_search,
        classifyBlock(&cells, .{ .row = 3, .col = 12 }, .white, 0, &limiter),
    );
}

test "findVCTSequenceFromFirstMove: 止めた石の三が反撃の四で消える筋を勝ちと認めない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // G6 を打つ前の局面（黒番）
    setupKifu(&cells, "H8 I9 I8 H7 G7 I6 E5 F9 G8 J8 E8 F8 E6 E9");

    const result = findVCTSequenceFromFirstMove(&cells, kifuPos("G6"), .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!result.found);
}

// 黒のウソの三（達四の点が長連で四にしかならない）を攻めの脅威に数えて偽の追い詰めを返していた。
// 黒 F8 は F8 G8 _ I8 の跳び三に見えるが、H8 は E8 側が D8-I8 の長連、E8 は H8 側が長連で、
// どちらも止め四にしかならない。白は受けずに J7 と打てて、黒に勝ちはない（Rapfi: 黒 +456）。
// 修正前は findVCTMove が F8 を返し、手順 F8 C8 F7 F9 H9 E6 H8 J8 H7 H10 G6 を勝ちとしていた。
const FAKE3_BLACK = [_][]const u8{ "J12", "D8", "G8", "I8", "L8", "H6", "F5" };
const FAKE3_WHITE = [_][]const u8{ "D11", "E11", "K9", "G7", "I6", "H5", "K5" };

fn setupFake3Position(cells: []Cell) void {
    for (FAKE3_BLACK) |t| {
        const p = kifuPos(t);
        cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .black;
    }
    for (FAKE3_WHITE) |t| {
        const p = kifuPos(t);
        cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .white;
    }
    bitboard.initFromCells(cells);
}

test "ウソの三: F8 は classifyThreat では三だが、達四の点に打てないので生きた三ではない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupFake3Position(&cells);
    const f8 = kifuPos("F8");
    cells[@as(u16, f8.row) * BOARD_SIZE + f8.col] = .black;
    bitboard.placeStone(f8.row, f8.col, .black);
    const cls = classifyThreat(&cells, f8.row, f8.col, .black);
    try testing.expect(!cls.creates_four and cls.creates_open_three);
    try testing.expect(!threatIsLive(&cells, f8, .black));
    try testing.expect(!hasOpenThree(&cells, .black));
}

test "ウソの三: F8 を起点とする偽の追い詰めを返さない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupFake3Position(&cells);
    try testing.expect(findVCTMove(&cells, .black, VCT_MAX_DEPTH, 0) == null);
    const seq = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .strict);
    try testing.expect(!seq.found);
    try testing.expect(!isVCTFirstMove(&cells, kifuPos("F8"), .black, VCT_MAX_DEPTH, 0, 0));
    const from_f8 = findVCTSequenceFromFirstMove(&cells, kifuPos("F8"), .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!from_f8.found);
}

// 白番。黒の活三を止めながら白の三を作る I8 が詰み（ベンチ対局から採取。Rapfi: 白の 11 手）。修正前は「相手に活三がある局面では三で追わない」
// 判定を着手前の局面で行っていたため、相手の三を止める三が候補に入らず四追いだけを探していた。
const BLOCKING_THREE_WIN_KIFU = "H8 G7 L8 I7 F7 G6 I5 H7 G8 J8 E6 H9 K7 J6 F8";

test "相手の活三を止める三: 止めた後に相手の脅威が残らない三は追い詰めの手になる" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_WIN_KIFU);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expectEqual(OpponentThreat.three_or_mise, classifyOpponentThreat(&cells, .black, .root, &limiter));

    const first = kifuPos("I8");
    try testing.expect(threeMoveClearsThreat(&cells, .white, first, .root, &limiter));

    const seq = findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(seq.found);
    try testing.expectEqual(first, seq.sequence[0]);
    try testing.expect(isVCTFirstMove(&cells, first, .white, VCT_MAX_DEPTH, 0, 0));
    try testing.expect(findVCTSequenceFromFirstMove(&cells, first, .white, VCT_MAX_DEPTH, 0, 0, false).found);
    // `hasVCT` は止める三を追わない（反撃の四を厳密に検証できる根に限るため）

    // 被詰み判定（strict）では見つけない。根の候補採用は呼び出し元の ResilienceMode に従い、
    // strict の反撃の四の判定（止めた石が四にならなければ崩壊）が I8 を棄却する。
    // strict は相手の詰みを保守的に判定するためのもので、見逃し側に倒れるのは仕様どおり。
    try testing.expect(rootThreeBrokenByCounterFour(&cells, .white, first, .strict, &limiter));
    try testing.expect(!findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .strict).found);
}

test "相手の活三を止める三: 初手検証の2関数は止める三で同じ判定を返す" {
    // isVCTFirstMove は止める三を findVCTSequenceFromFirstMove に委ねる
    // （振り返りは FromFirstMove が失敗すると isVCTFirstMove に戻るため）
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_WIN_KIFU);
    const win = kifuPos("I8");
    try testing.expectEqual(
        findVCTSequenceFromFirstMove(&cells, win, .white, VCT_MAX_DEPTH, 0, 0, false).found,
        isVCTFirstMove(&cells, win, .white, VCT_MAX_DEPTH, 0, 0),
    );
    setupKifu(&cells, BLOCKING_THREE_KIFU);
    const d6 = kifuPos("D6");
    try testing.expectEqual(
        findVCTSequenceFromFirstMove(&cells, d6, .black, VCT_MAX_DEPTH, 0, 0, false).found,
        isVCTFirstMove(&cells, d6, .black, VCT_MAX_DEPTH, 0, 0),
    );
}

test "相手の活三を止める三: 止める三からの探索は親のノード予算を超えない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // 止める三は H6 だけで、その先の詰みは見つからない局面（予算を使い切る）
    setupKifu(&cells, BLOCKING_THREE_KIFU);
    // プローブ相当の小さな親予算
    var parent = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 3000 };
    _ = findVCTSequenceWithLimiter(&cells, .black, VCT_MAX_DEPTH, &parent, false, .lenient);
    try testing.expect(parent.nodes <= 3000 + 64);

    // 親が無制限なら別枠の上限で止まる
    var unlimited = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    const r = findVCTSequenceWithLimiter(&cells, .black, VCT_MAX_DEPTH, &unlimited, false, .lenient);
    try testing.expect(!r.found);
    try testing.expect(unlimited.nodes <= BLOCKING_THREE_ROOT_MAX_NODES + 200_000);
    // 別枠の上限で止まっただけなら親の打ち切りにはしない
    try testing.expect(!unlimited.tripped);
}

// 白の活三（E6 F6 G6）を止めながら黒の三（H6 H7 H8）を作る H6 は詰み（Rapfi: 黒の 21 手）だが、
// H6 以降の継続（白 H9 の後など）が現状の探索では見つからない（設計メモの第2段）。
// D6 も白の三を止める三だが、白 D7 以下で詰まない（Rapfi: D6 D7 C8 E10 C9 の後に白 D11 で白勝ち）。
const BLOCKING_THREE_KIFU = "H8 I9 H7 G8 G9 F10 E7 F8 F7 G7 E9 F9 E8 E6 D9 G6 D8 F6";

test "相手の活三を止める三: 詰まない D6 は追い詰めの手にしない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_KIFU);
    try testing.expect(!isVCTFirstMove(&cells, kifuPos("D6"), .black, VCT_MAX_DEPTH, 0, 0));
    const from_d6 = findVCTSequenceFromFirstMove(&cells, kifuPos("D6"), .black, VCT_MAX_DEPTH, 0, 0, false);
    try testing.expect(!from_d6.found);
}

test "相手の活三を止める三: 黒 H6 の後、白も止める三で偽の追い詰めを作らない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    // H6 は黒の三（H6 H7 H8）。白は H5/H9 などで止めつつ三を作れるが、Rapfi では黒の勝ち
    setupKifu(&cells, BLOCKING_THREE_KIFU ++ " H6");
    try testing.expect(!findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .lenient).found);
    try testing.expect(!findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .strict).found);
}

test "相手の活三を止める三: 止めても反撃の四で三が消えるなら初手として認めない" {
    // 白の活三（行 7: (7,6)(7,7)(7,8)）を黒 (7,5) で止めると、黒は縦の三 (5,5)(6,5)(7,5) を作る。
    // ところが白 (8,5) は止まった三 (8,6)(8,7)(8,8) を四にし、同時に黒の三の端を塞ぐ。
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    const black_stones = [_]Position{ .{ .row = 5, .col = 5 }, .{ .row = 6, .col = 5 }, .{ .row = 8, .col = 9 } };
    const white_stones = [_]Position{
        .{ .row = 7, .col = 6 }, .{ .row = 7, .col = 7 }, .{ .row = 7, .col = 8 },
        .{ .row = 8, .col = 6 }, .{ .row = 8, .col = 7 }, .{ .row = 8, .col = 8 },
    };
    for (black_stones) |p| cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .black;
    for (white_stones) |p| cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .white;
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    const move = Position{ .row = 7, .col = 5 };
    try testing.expectEqual(OpponentThreat.three_or_mise, classifyOpponentThreat(&cells, .white, .root, &limiter));
    try testing.expect(threeMoveClearsThreat(&cells, .black, move, .root, &limiter));
    try testing.expectEqual(FirstMoveGate.reject, firstMoveGate(&cells, .black, move, &limiter));
    try testing.expect(!isVCTFirstMove(&cells, move, .black, VCT_MAX_DEPTH, 0, 0));
}

test "checkSequenceBreaksByCF: 受けでできた相手の活三を止める三は手順を崩さない（TS validateVCTSequence とパリティ）" {
    // TS `vctValidation.wasm.test.ts` の BOARD_BLOCKING_THREE と同じ局面。
    // 黒 (6,8) の四 → 白 (7,8) で白の活三 (7,6)(7,7)(7,8) → 黒 (7,5) が止めつつ縦の三を作る
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    const black_stones = [_]Position{ .{ .row = 3, .col = 8 }, .{ .row = 4, .col = 8 }, .{ .row = 5, .col = 8 }, .{ .row = 5, .col = 5 }, .{ .row = 6, .col = 5 } };
    const white_stones = [_]Position{ .{ .row = 2, .col = 8 }, .{ .row = 7, .col = 6 }, .{ .row = 7, .col = 7 } };
    for (black_stones) |p| cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .black;
    for (white_stones) |p| cells[@as(u16, p.row) * BOARD_SIZE + p.col] = .white;
    bitboard.initFromCells(&cells);

    const blocking = [_]Position{ .{ .row = 6, .col = 8 }, .{ .row = 7, .col = 8 }, .{ .row = 7, .col = 5 } };
    try testing.expect(!checkSequenceBreaksByCF(&cells, .black, &blocking, 0, null));
    const not_blocking = [_]Position{ .{ .row = 6, .col = 8 }, .{ .row = 7, .col = 8 }, .{ .row = 4, .col = 5 } };
    try testing.expect(checkSequenceBreaksByCF(&cells, .black, &not_blocking, 0, null));
}

/// 止める三 G4 が、白の反撃の四（F7）をはさまれると詰まない局面（Rapfi: G4 の後は白の勝ち）。
/// 白は F7 の四で黒に E7 を打たせ、黒の三の止め点 E6 を新たな脅威つきで打つ。
const BLOCKING_THREE_CF_KIFU = "H8 I8 J5 H7 I4 I7 H3 G2 I9 G7 J7 G6 F5 G5";

test "相手の活三を止める三: 反撃の四をはさまれると詰まない三は追い詰めの手にしない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_CF_KIFU);
    const g4 = kifuPos("G4");
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    // 従来の近似（手順に依存しない反撃の四の判定）は見逃す
    try testing.expectEqual(OpponentThreat.three_or_mise, classifyOpponentThreat(&cells, .white, .root, &limiter));
    try testing.expect(!rootThreeBrokenByCounterFour(&cells, .black, g4, .lenient, &limiter));
    // 反撃の四の読み直しで棄却する
    bitboard.initFromCells(&cells);
    try testing.expect(!blockingThreeSurvivesCounterFours(&cells, .black, g4, VCT_MAX_DEPTH, &limiter));
    const r = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(!(r.found and r.sequence[0].row == g4.row and r.sequence[0].col == g4.col));
    try testing.expect(!findVCTSequenceFromFirstMove(&cells, g4, .black, VCT_MAX_DEPTH, 0, 0, false).found);
    try testing.expect(!isVCTFirstMove(&cells, g4, .black, VCT_MAX_DEPTH, 0, 0));
}

test "相手の活三を止める三: 反撃の四をはさまれても詰む三は読み直しを通る" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, BLOCKING_THREE_WIN_KIFU);
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(blockingThreeSurvivesCounterFours(&cells, .white, kifuPos("I8"), VCT_MAX_DEPTH, &limiter));
    try testing.expectEqual(@as(u8, 0), g_blocking_cf_nest);
}

// === 三に対する反撃の四を木の中で読む ===
//
// 局面はベンチ対局から採取し、Rapfi で照合した（2026-12-11）。

/// 黒 K9（三）に白は受けず、I6 の四（G8 H7 I6 J5）から詰ます（Rapfi: 白の 17 手）。
/// 白の勝ちは四追いの深さの上限より長く、根の「相手に四追いがあるか」の判定では見えない。
const CF_ROOT_FALSE_MATE_KIFU = "I9 I8 J9 G7 H8 H7 J6 G8 J7 J5 F9 G9 G6 I5 J10 J8 K11 L12";

/// 黒 N5（四）M6 の後、黒 K2（三）に白 K3 と受けられると詰まない。従来は、K3 の後の
/// 黒の三に対する白の反撃の四を木の中では読まず、詰みとしていた（根の検証は初手の手順だけ）。
const CF_DEEP_FALSE_MATE_KIFU = "H8 K10 J7 I8 F6 H7 G6 I6 I9 G7 J9 K9 F9 J5 K4 I5 I7 G9 J10 J8 F8 F7 E6 D6 E7 L5 K5 K7 K8 E8 L7 I10 L6 I3";

/// 黒 F6（三）に白 G9 が四四（D9 E9 F9 G9 と G7 G8 G9 G10）。1 手では止められない。
const CF_DOUBLE_FOUR_KIFU = "I9 G8 F8 G7 H8 I7 F7 F9 G6 D9 H7 E9 C9 G10 H6 H5";

/// 白 I10（三）からの詰み（Rapfi で確認）。I10 の後、黒は四を 2 つ打てるが、どちらを
/// はさまれても白が勝つ。
const CF_TRUE_MATE_KIFU = "F8 I9 H8 J9 F7 I8 F6 F9 H9";

fn expectFirstMoveIsNot(result: VCTSequenceResult, move: Position) !void {
    if (!result.found) return;
    try testing.expect(!(result.sequence[0].row == move.row and result.sequence[0].col == move.col));
}

test "反撃の四: 三を受けずに打たれる四で負ける三は、追い詰めの手にしない（根）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_ROOT_FALSE_MATE_KIFU);
    const k9 = kifuPos("K9");

    // 三の石を置いた局面で、白の反撃の四に勝ちを保てない
    cells[@as(u16, k9.row) * BOARD_SIZE + k9.col] = .black;
    bitboard.initFromCells(&cells);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(!counterFoursHold(&cells, k9, .black, 0, VCT_MAX_DEPTH, &limiter, 0));
    cells[@as(u16, k9.row) * BOARD_SIZE + k9.col] = .empty;

    try testing.expect(!findVCTSequenceFromFirstMove(&cells, k9, .black, VCT_MAX_DEPTH, 0, 0, false).found);
    try testing.expect(!isVCTFirstMove(&cells, k9, .black, VCT_MAX_DEPTH, 0, 0));
    try expectFirstMoveIsNot(findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient), k9);
}

test "反撃の四: 手順の途中の三も、反撃の四で崩れるなら追い詰めにしない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_DEEP_FALSE_MATE_KIFU);
    try expectFirstMoveIsNot(findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient), kifuPos("N5"));
}

test "反撃の四: 四四は 1 手では止められない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_DOUBLE_FOUR_KIFU);
    const f6 = kifuPos("F6");
    const g9 = kifuPos("G9");

    cells[@as(u16, f6.row) * BOARD_SIZE + f6.col] = .black;
    cells[@as(u16, g9.row) * BOARD_SIZE + g9.col] = .white;
    bitboard.initFromCells(&cells);
    // 四四でも、四を止める点そのものは 1 つ返る。五点を数えて止められないと判定する
    try testing.expect(quiescence.getFourDefensePosition(&cells, g9.row, g9.col, .white).blockPos() != null);
    try testing.expectEqual(@as(?Position, null), counterFourBlock(&cells, g9, .white));
    cells[@as(u16, f6.row) * BOARD_SIZE + f6.col] = .empty;
    cells[@as(u16, g9.row) * BOARD_SIZE + g9.col] = .empty;

    try testing.expect(!findVCTSequenceFromFirstMove(&cells, f6, .black, VCT_MAX_DEPTH, 0, 0, false).found);
    try testing.expect(!isVCTFirstMove(&cells, f6, .black, VCT_MAX_DEPTH, 0, 0));
    try expectFirstMoveIsNot(findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient), f6);
}

test "反撃の四: はさまれても勝てる三は追い詰めの手のまま" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_TRUE_MATE_KIFU);
    const pos_i10 = kifuPos("I10");

    // 前提: I10 の後、黒に四の手がある（反撃の四を実際に読む）
    cells[@as(u16, pos_i10.row) * BOARD_SIZE + pos_i10.col] = .white;
    bitboard.initFromCells(&cells);
    var four_buf: [225]Position = undefined;
    try testing.expect(vcf_mod.findFourMoves(&cells, .black, &four_buf) > 0);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(counterFoursHold(&cells, pos_i10, .white, 0, VCT_MAX_DEPTH, &limiter, 0));
    cells[@as(u16, pos_i10.row) * BOARD_SIZE + pos_i10.col] = .empty;

    const r = findVCTSequence(&cells, .white, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(r.found);
    try testing.expectEqual(pos_i10.row, r.sequence[0].row);
    try testing.expectEqual(pos_i10.col, r.sequence[0].col);
    try testing.expect(findVCTSequenceFromFirstMove(&cells, pos_i10, .white, VCT_MAX_DEPTH, 0, 0, false).found);
    try testing.expect(isVCTFirstMove(&cells, pos_i10, .white, VCT_MAX_DEPTH, 0, 0));
}

/// 黒 J4 で J 列に三（J4 J5 J6）。J7 に伸ばした四の五点は J3 だけ（J8 は J9 とつながり長連）。
/// 達四にできるのは J3 に伸ばしたときだけなので、白 J2（J3 の一路先・夏止め）も受けになる。
/// Rapfi は J2 の後を白の勝ちとする。従来は J2 を受けに列挙せず、偽の詰みを返していた
/// （docs/plans/vct-counter-four-tt-2026-12-11.md「残った不一致」）。
const J2_OVERLINE_THREE_KIFU = "G8 I8 H8 G7 F7 G6 H5 I6 H9 I10 I7 H7 J9 H10 J6 G9 E6 D5 I5 G5 L7 K7 L10 K9 K5 L4 J5 L5 K6 I4";

test "活三の受け: 片側が長連でしか伸びない黒の三は、反対側の一路先（夏止め）も受けに列挙する" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, J2_OVERLINE_THREE_KIFU);
    const j4 = kifuPos("J4");

    cells[@as(u16, j4.row) * BOARD_SIZE + j4.col] = .black;
    bitboard.initFromCells(&cells);
    const def = getThreatDefensePositions(&cells, j4.row, j4.col, .black);
    cells[@as(u16, j4.row) * BOARD_SIZE + j4.col] = .empty;
    bitboard.initFromCells(&cells);

    try testing.expect(def == .positions);
    const list = def.positions;
    for ([_][]const u8{ "J3", "J7", "J2" }) |tok| {
        const p = kifuPos(tok);
        try testing.expect(list.contains(p.row, p.col));
    }
    // J8 は受けではない（白 J8 の後も黒 J3 で達四）
    const j8 = kifuPos("J8");
    try testing.expect(!list.contains(j8.row, j8.col));
}

test "活三の受け: 夏止め J2 を読み、J4 からの偽の詰みを返さない（J2）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, J2_OVERLINE_THREE_KIFU);
    const j4 = kifuPos("J4");

    try testing.expect(!findVCTSequenceFromFirstMove(&cells, j4, .black, VCT_MAX_DEPTH, 0, 0, false).found);
    try testing.expect(!isVCTFirstMove(&cells, j4, .black, VCT_MAX_DEPTH, 0, 0));
    try expectFirstMoveIsNot(findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient), j4);
}

// === 追い詰め探索の置換表 ===

test "追い詰め探索の置換表: 置換表の有無で手順は変わらず、ノードは減る" {
    ll.init();
    const kifus = [_][]const u8{ CF_TRUE_MATE_KIFU, BLOCKING_THREE_WIN_KIFU, CF_ROOT_FALSE_MATE_KIFU, BLOCKING_THREE_KIFU };
    for (kifus) |kifu| {
        var cells = [_]Cell{.empty} ** CELL_COUNT;
        setupKifu(&cells, kifu);
        var stones: u16 = 0;
        for (cells) |c| {
            if (c != .empty) stones += 1;
        }
        const color: Cell = if (stones % 2 == 0) .black else .white;

        defer vcf_mod.tt_enabled = true;
        vcf_mod.tt_enabled = false;
        const plain = findVCTSequence(&cells, color, VCT_MAX_DEPTH, 0, 0, false, .lenient);
        vcf_mod.tt_enabled = true;
        const with_tt = findVCTSequence(&cells, color, VCT_MAX_DEPTH, 0, 0, false, .lenient);

        try testing.expectEqual(plain.found, with_tt.found);
        try testing.expectEqual(plain.len, with_tt.len);
        if (plain.found) {
            for (0..plain.len) |i| {
                try testing.expectEqual(plain.sequence[i].row, with_tt.sequence[i].row);
                try testing.expectEqual(plain.sequence[i].col, with_tt.sequence[i].col);
            }
        }
        try testing.expect(with_tt.nodes <= plain.nodes);
    }
}

test "追い詰め探索の置換表: 同じ局面を続けて読んでも消費ノードは同じ（探索ごとに中身を捨てる）" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_ROOT_FALSE_MATE_KIFU);
    const first = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    const second = findVCTSequence(&cells, .black, VCT_MAX_DEPTH, 0, 0, false, .lenient);
    try testing.expect(first.nodes > 0);
    try testing.expectEqual(first.nodes, second.nodes);
    try testing.expectEqual(first.found, second.found);
}

test "追い詰め探索の置換表: 予算切れの「なし」は覚えない" {
    ll.init();
    var cells = [_]Cell{.empty} ** CELL_COUNT;
    setupKifu(&cells, CF_TRUE_MATE_KIFU);
    bitboard.initFromCells(&cells);
    vcf_mod.ttSessionBegin();
    defer vcf_mod.ttSessionEnd();
    // 白 I10・黒 I7 の後、白に追い詰めが続く（上のテストの手順）
    const pos_i10 = kifuPos("I10");
    const pos_i7 = kifuPos("I7");
    cells[@as(u16, pos_i10.row) * BOARD_SIZE + pos_i10.col] = .white;
    cells[@as(u16, pos_i7.row) * BOARD_SIZE + pos_i7.col] = .black;
    bitboard.initFromCells(&cells);
    var tight = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 1 };
    try testing.expect(!hasVCT(&cells, .white, 1, &tight, VCT_MAX_DEPTH));
    try testing.expect(tight.tripped);
    var limiter = TimeLimiter{ .start_time = 0, .time_limit = 0, .nodes = 0, .max_nodes = 0 };
    try testing.expect(hasVCT(&cells, .white, 1, &limiter, VCT_MAX_DEPTH));
}
