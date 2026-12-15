/**
 * vitest セットアップ: 指導対局の評価から、壁時計の安全網を外す。
 *
 * 本番のノード時計（`COACH_NODE_CLOCK`）は、換算の 3 倍の時間で打ち切る安全網を持つ。
 * 重い局面はもともと換算の 2 倍ほどかかるため、テストを並列に流したマシンでは安全網が先に
 * 効き、判定（allowedLoss など）が揺れてテストが落ちる。テストでは判定の中身を確かめたいので、
 * ノード数だけで打ち切る。安全網そのものは `nodeClock.test.ts` / `nodeClock.wasm.test.ts` と
 * `coachEvalDeterminism.wasm.test.ts` で確かめる。
 */
import { COACH_NODE_CLOCK } from "@/logic/cpu/coach/coachEvalLimits";

COACH_NODE_CLOCK.timeSafetyFactor = Infinity;
