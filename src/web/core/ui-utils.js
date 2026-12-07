import { els } from './state.js';
import { t } from '../components/i18n.js';
import { initTooltipSystem } from '../components/tooltips.js';

export const PIN_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';

export const TRASH_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';

export const FOLDER_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function tr(key, fallback, vars = {}) {
  return t(key, vars, fallback);
}

export function formatCompactTokens(tokens) {
  const num = Number(tokens || 0);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 10000 ? 0 : 1)}k`;
  return String(Math.round(num));
}

export function renderDisabledActionButton(label, tooltip) {
  return `<span class="tooltip-wrap" data-tooltip="${escapeHtml(tooltip)}"><button class="secondary-btn" type="button" disabled>${escapeHtml(label)}</button></span>`;
}

export function showToast(message, options = {}) {
  const container = els.toastContainer;
  if (!container || typeof document.createElement !== 'function') return;
  const durationMs = Number.isFinite(Number(options?.durationMs)) ? Number(options.durationMs) : 3000;
  const cleanMsg = String(message ?? '').trim();

  // Deduplicate identical active toasts so repeated clicks don't stack copies
  const existing = Array.from(container.children || []).find(
    (el) => el?.dataset?.toastMessage === cleanMsg && !options?.actionLabel
  );
  if (existing) {
    existing.__resetTimer?.(durationMs);
    return;
  }

  const toastEl = document.createElement('div');
  toastEl.className = 'toast-item';
  toastEl.dataset.toastMessage = cleanMsg;
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('title', tr('toast.clickToDismiss', 'Click to dismiss'));

  const textSpan = document.createElement('span');
  textSpan.className = 'toast-item-text';
  textSpan.textContent = String(message ?? '');
  toastEl.appendChild(textSpan);

  let removed = false;
  let timerId = null;
  const dismiss = () => {
    if (removed) return;
    removed = true;
    if (timerId !== null) clearTimeout(timerId);
    if (typeof toastEl.remove === 'function') {
      toastEl.remove();
    } else if (toastEl.parentNode && typeof toastEl.parentNode.removeChild === 'function') {
      toastEl.parentNode.removeChild(toastEl);
    }
  };
  toastEl.__resetTimer = (ms) => {
    if (removed) return;
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(dismiss, ms);
  };

  if (options?.actionLabel && typeof options?.onAction === 'function') {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'toast-undo-btn';
    actionBtn.textContent = options.actionLabel;
    actionBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      dismiss();
      try {
        await options.onAction();
      } catch (err) {
        showToast(err?.message || tr('toast.undoFailed', 'Undo could not complete.'));
      }
    });
    toastEl.appendChild(actionBtn);
  }

  toastEl.addEventListener('click', dismiss);
  container.appendChild(toastEl);

  const kids = container.children;
  while (kids && kids.length > 4) {
    const oldest = kids[0];
    if (typeof oldest?.remove === 'function') oldest.remove();
    else if (typeof container.removeChild === 'function') container.removeChild(oldest);
    else break;
  }

  timerId = setTimeout(dismiss, durationMs);
}

let activeRenderToken = 0;

export function captureScrollState() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return { y: 0 };
  const scroller = document.scrollingElement || document.documentElement || document.body;
  const y = Number(window.scrollY ?? window.pageYOffset ?? scroller?.scrollTop ?? 0) || 0;
  return { y };
}

export function restoreScrollState(pos) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const targetY = Math.max(0, Number(pos?.y || 0));
  const scroller = document.scrollingElement || document.documentElement || document.body;
  if (scroller && typeof scroller.scrollTop === 'number') {
    scroller.scrollTop = targetY;
  }
  if (typeof window.scrollTo === 'function') {
    window.scrollTo(0, targetY);
  }
}

export function beginScrollLock(containerEl, preserveScroll = true) {
  const renderToken = ++activeRenderToken;
  const scrollPos = preserveScroll ? captureScrollState() : { y: 0 };
  const prevHeight = preserveScroll && containerEl?.offsetHeight ? containerEl.offsetHeight : 0;
  if (prevHeight > 0 && containerEl?.style) {
    containerEl.style.minHeight = `${prevHeight}px`;
  }
  return () => {
    if (renderToken !== activeRenderToken) return;
    if (preserveScroll) restoreScrollState(scrollPos);
    if (containerEl?.style) containerEl.style.minHeight = '';
    if (preserveScroll && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (renderToken === activeRenderToken) restoreScrollState(scrollPos);
      });
    }
  };
}

export function closeAllPopovers() {
  els.filtersPopover?.classList.add('hidden');
  els.filtersPopoverBtn?.setAttribute('aria-expanded', 'false');
  els.presetsPopover?.classList.add('hidden');
  els.presetsPopoverBtn?.setAttribute('aria-expanded', 'false');
  els.manageOverflowMenu?.classList.add('hidden');
  els.manageOverflowBtn?.setAttribute('aria-expanded', 'false');
}

export function togglePopover(popoverEl, btnEl) {
  const wasHidden = popoverEl?.classList.contains('hidden');
  closeAllPopovers();
  if (wasHidden && popoverEl) {
    popoverEl.classList.remove('hidden');
    btnEl?.setAttribute('aria-expanded', 'true');
  }
}

export function renderEnvironmentBadge(env) {
  if (!els.envBadge || !env) return;
  els.envBadge.textContent = env.label || tr('app.envLocal', 'Local');
  const toneClass = env.badgeTone === 'ok' ? 'badge-on' : env.badgeTone === 'accent' ? 'badge-accent' : 'badge-off';
  els.envBadge.className = `badge ${toneClass}`;
  els.envBadge.setAttribute('data-tooltip', env.pathHint || tr('app.envDetectedTooltip', 'Detected workspace environment.'));
}

export function setupTooltips(isEnabledFn) {
  initTooltipSystem(isEnabledFn);
}
