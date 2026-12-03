/**
 * worker との窓口が使う、worker の最小の形（テストで偽物に差し替える）。
 *
 * 指導対局（coach/coachEvalClient）と序盤即詰み問題（earlyMate/earlyMateClient）が、
 * 要求の型だけを変えて使う。
 */
export interface WorkerLike<Request> {
  postMessage: (request: Request) => void;
  terminate: () => void;
  onmessage: ((event: { data: unknown }) => void) | null;
  /** worker が異常終了したとき（読み込みの失敗、捕まえられなかった例外） */
  onerror: (() => void) | null;
}
