/**
 * 轻量滚动位置快照工具。
 *
 * 优先在用户滚动期间由捕获阶段 passive listener 实时记下各容器的非零 `scrollTop`，
 * 切换页面或隐藏前 `saveScrollPositions` 即可 0 DOM 查询直接跳过；
 * 若当前根未接入捕获追踪（或测试直接调用），则回退一次轻量扫描。
 */
const SCROLL_SELECTOR =
  "[data-page-scroll], [data-market-pane], [data-mine-pane], .overflow-y-auto";

const savedByRoot = new WeakMap<HTMLElement, Map<HTMLElement, number>>();
const passiveTrackedRoots = new WeakSet<HTMLElement>();

export function trackScrollPosition(
  root: HTMLElement | null | undefined,
  el: HTMLElement | null | undefined
): void {
  if (!root || !el) return;
  passiveTrackedRoots.add(root);
  let map = savedByRoot.get(root);
  const top = el.scrollTop;
  if (top > 0) {
    if (!map) {
      map = new Map();
      savedByRoot.set(root, map);
    }
    map.set(el, top);
  } else if (map) {
    map.delete(el);
    if (map.size === 0) savedByRoot.delete(root);
  }
}

export function markRootScrollTracked(
  root: HTMLElement | null | undefined
): void {
  if (root) passiveTrackedRoots.add(root);
}

export function saveScrollPositions(
  root: HTMLElement | null | undefined
): void {
  if (!root) return;
  if (passiveTrackedRoots.has(root)) return;
  const map = new Map<HTMLElement, number>();
  if (root.scrollTop > 0) {
    map.set(root, root.scrollTop);
  }
  root.querySelectorAll<HTMLElement>(SCROLL_SELECTOR).forEach((el) => {
    if (el.scrollTop > 0) {
      map.set(el, el.scrollTop);
    }
  });
  if (map.size > 0) {
    savedByRoot.set(root, map);
  } else {
    savedByRoot.delete(root);
  }
}

export function restoreScrollPositions(
  root: HTMLElement | null | undefined
): void {
  if (!root) return;
  const map = savedByRoot.get(root);
  if (!map || map.size === 0) return;
  for (const [el, saved] of map) {
    if (saved > 0 && el.isConnected && el.scrollTop !== saved) {
      el.scrollTop = saved;
    }
  }
}
