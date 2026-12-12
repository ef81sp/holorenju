import {
  onBeforeUnmount,
  onMounted,
  watch,
  type Ref,
  type WatchSource,
} from "vue";

/** 縮小の下限（元の大きさに対する比）。これより小さくすると読めない */
const MIN_SCALE = 0.7;
/** 1 回に縮める幅 */
const STEP = 0.05;

/**
 * 高さの決まった枠から文章がはみ出すとき、字を縮めて収める。
 *
 * 要素の CSS 変数 `--fit-text-scale` を 1 から MIN_SCALE まで下げていく。
 * 要素の側で `font-size: calc(元の大きさ * var(--fit-text-scale, 1))` と書いておく。
 * 下限まで縮めても収まらない分は、要素の overflow に任せる。
 *
 * @param el 文章の要素（高さが内容によらず決まること）
 * @param text 文章。変わったら測り直す
 */
export function useFitText(
  el: Readonly<Ref<HTMLElement | null>>,
  text: WatchSource<string>,
): void {
  const fit = (): void => {
    const target = el.value;
    if (!target) {
      return;
    }
    let scale = 1;
    target.style.removeProperty("--fit-text-scale");
    while (
      target.scrollHeight > target.clientHeight &&
      scale - STEP >= MIN_SCALE - Number.EPSILON
    ) {
      scale = Math.round((scale - STEP) * 100) / 100;
      target.style.setProperty("--fit-text-scale", String(scale));
    }
  };

  // 枠の大きさは画面の大きさと文字サイズの設定で変わる
  let observer: ResizeObserver | undefined = undefined;

  onMounted(() => {
    fit();
    if (el.value) {
      observer = new ResizeObserver(fit);
      observer.observe(el.value);
    }
    // フォントの読み込みで字の幅が変わる
    document.fonts.ready.then(fit).catch((): void => undefined);
  });

  onBeforeUnmount(() => {
    observer?.disconnect();
  });

  watch(text, fit, { flush: "post" });
}
