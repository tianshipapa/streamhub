import { useEffect, useRef } from 'react';

export type NavDirection = 'up' | 'down' | 'left' | 'right';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex="0"]:not([disabled])'
].join(', ');

const BLOCKING_MODAL_SELECTOR = '[data-dpad-blocking="true"], [role="dialog"][aria-modal="true"]';

export const getNavDirection = (e: KeyboardEvent): NavDirection | null => {
  switch (e.key) {
    case 'ArrowUp': return 'up';
    case 'ArrowDown': return 'down';
    case 'ArrowLeft': return 'left';
    case 'ArrowRight': return 'right';
  }
  // 电视遥控器常见方向键键码（部分 WebView 不提供 Arrow* 键名）
  switch (e.keyCode) {
    case 19: return 'up';
    case 20: return 'down';
    case 21: return 'left';
    case 22: return 'right';
  }
  return null;
};

export const isBackKey = (e: KeyboardEvent): boolean =>
  e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack' || e.keyCode === 461 || e.keyCode === 10009;

const isVisible = (el: HTMLElement): boolean => {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.hasAttribute('disabled') || (el as HTMLButtonElement).disabled) return false;
  if (el.closest('[data-dpad-ignore="true"]')) return false;
  return el.offsetParent !== null || el.getClientRects().length > 0;
};

/** 从输入框/下拉框按返回键时，把焦点交给附近可导航按钮，避免焦点落到 body 后被误恢复回输入控件 */
export const focusOutsideControl = (el: HTMLElement): boolean => {
  const candidates = (container: Element | null) =>
    container
      ? Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
          .filter(item => item !== el && item.tabIndex !== -1 && isVisible(item))
      : [];
  let node: Element | null = el.parentElement;
  for (let depth = 0; node && depth < 3; depth++) {
    const list = candidates(node);
    if (list.length > 0) {
      const next = list.find(item => (item.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)
        || list[0];
      next.focus();
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return true;
    }
    node = node.parentElement;
  }
  return false;
};

/** 收集当前页面所有可聚焦控件（含页头、页脚，保证方向键可自由逃逸，不被局部容器困住） */
export const getNavFocusables = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter(el => el.tabIndex !== -1 && isVisible(el));

/** 二维空间方向键导航：按几何距离选取同方向最佳候选，自动滚入可视区 */
export const moveFocusSpatial = (dir: NavDirection): boolean => {
  const items = getNavFocusables();
  if (items.length === 0) return false;

  const current = document.activeElement as HTMLElement | null;
  if (!current || items.indexOf(current) === -1) {
    items[0].focus();
    items[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  const r = current.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let bestEl: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of items) {
    if (el === current) continue;
    const b = el.getBoundingClientRect();
    const dx = (b.left + b.width / 2) - cx;
    const dy = (b.top + b.height / 2) - cy;
    const main = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
    const cross = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
    if (main <= 4) continue;
    const score = main + cross * 2.5;
    if (score < bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  if (!bestEl) return false;
  bestEl.focus();
  bestEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
};

export const focusByKey = (key: string): boolean => {
  const items = document.querySelectorAll<HTMLElement>('[data-focus-key]');
  for (const el of Array.from(items)) {
    if (el.getAttribute('data-focus-key') === key && isVisible(el)) {
      el.focus();
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return true;
    }
  }
  return false;
};

export const focusBySelector = (selector: string): boolean => {
  const el = document.querySelector<HTMLElement>(selector);
  if (el && isVisible(el)) {
    el.focus();
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  return false;
};

/**
 * 全局方向键导航（捕获阶段由弹窗/播放器优先处理，本监听在冒泡阶段兜底）：
 * - 页面级二维导航，可自由到达页头与页脚，不存在焦点陷阱
 * - INPUT/SELECT/TEXTAREA 保留原生按键（光标移动、下拉选择），返回键退出输入焦点并交给附近按钮
 * - Enter/确认键交给各控件自身处理，避免重复触发点击
 */
export const useGlobalDpad = (enabled: boolean = true) => {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // 弹窗打开时不抢焦点，交给弹窗自身处理，弹窗关闭后再回到全局导航
      if (document.querySelector(BLOCKING_MODAL_SELECTOR)) return;

      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        // 返回键让焦点离开输入框/下拉框，交给附近按钮，避免焦点被吞掉或丢失
        if (isBackKey(e) && active) {
          e.preventDefault();
          if (!focusOutsideControl(active)) active.blur();
        }
        return;
      }

      const dir = getNavDirection(e);
      if (dir) {
        if (moveFocusSpatial(dir)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
};

/**
 * 焦点防丢失守卫：当按钮内联编辑、分组删除、列表过滤等导致原焦点元素消失时，
 * 优先按 data-focus-key 找回同一控件，否则回退到稳定的默认焦点。
 */
export const useFocusPersistence = (fallbackSelector: string | (() => string) = '[data-focus-default]') => {
  const lastKeyRef = useRef('');

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      const key = el?.getAttribute?.('data-focus-key');
      if (key) lastKeyRef.current = key;
    };
    document.addEventListener('focusin', onFocusIn, true);
    return () => document.removeEventListener('focusin', onFocusIn, true);
  }, []);

  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && document.contains(active)) return;
    const lastKey = lastKeyRef.current;
    if (lastKey) {
      const match = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-key]'))
        .find(el => el.getAttribute('data-focus-key') === lastKey && isVisible(el));
      // 不把焦点自动送回输入框/下拉框，否则 Back 退出后会被再次拉回，形成焦点陷阱
      if (match && !['INPUT', 'SELECT', 'TEXTAREA'].includes(match.tagName)) {
        match.focus();
        match.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return;
      }
    }
    const selector = typeof fallbackSelector === 'function' ? fallbackSelector() : fallbackSelector;
    focusBySelector(selector);
  });
};
