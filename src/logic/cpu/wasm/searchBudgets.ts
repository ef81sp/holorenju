/**
 * 難易度ごとの探索予算 → wasm findBestMove の末尾 4 引数
 *
 * 順序は Zig main.zig `findBestMove` と一致（walkin_lambda2_nodes, walkin_time_reserve_ms,
 * pre_lambda2_nodes, pre_lambda2_time_ms）。0 は「wasm 側の既定のまま」（`budget.applyOverrides`）。
 */

import type { SearchBudgets } from "@/types/cpu";

export type SearchBudgetArgs = [number, number, number, number];

export function searchBudgetArgs(
  budgets: SearchBudgets | undefined,
): SearchBudgetArgs {
  return [
    budgets?.walkinLambda2Nodes ?? 0,
    budgets?.walkinTimeReserveMs ?? 0,
    budgets?.preLambda2Nodes ?? 0,
    budgets?.preLambda2TimeMs ?? 0,
  ];
}
