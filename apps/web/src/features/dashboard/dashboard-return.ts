import { useIsFetching } from '@tanstack/react-query';
import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import type { DashboardRangeKey } from '@crm-studio/shared';

interface HomeFilters {
  range: DashboardRangeKey;
  customFrom: string;
  customTo: string;
}
interface Bookmark extends HomeFilters {
  owner: string;
  widget?: string;
  scroll: number;
  href?: string;
  index: number;
  expanded: number[];
  priority: boolean;
  hiddenSeries: string[];
  inTable: boolean;
  bucket?: string;
  taskTab: 'mine' | 'overdue' | 'all';
}

export function dashboardBookmark(owner: string) {
  const previous: Bookmark | undefined = typeof window === 'undefined' ? undefined : window.history.state?.dashboardReturn;
  return previous?.owner === owner ? previous : undefined;
}

const interactive = 'a[href],button,[role="button"],summary';
export function rememberDashboard(event: MouseEvent<HTMLDivElement>, owner: string, filters: HomeFilters) {
  const target = event.target instanceof Element && event.target.closest<HTMLElement>(interactive);
  if (!target || target.closest('.layout-editor') || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const root = event.currentTarget;
  const cell = target.closest<HTMLElement>('[data-widget]') ?? root;
  const href = target.getAttribute('href') ?? undefined;
  const controls = Array.from(cell.querySelectorAll(interactive)).filter(el => el.getAttribute('href') === (href ?? null));
  const taskTab = root.querySelector<HTMLElement>('[data-task-tab].on')?.dataset.taskTab;
  const bookmark: Bookmark = {
    ...filters,
    owner,
    widget: cell.dataset.widget,
    scroll: root.closest('.content')?.scrollTop ?? 0,
    href,
    index: controls.indexOf(target),
    expanded: Array.from(root.querySelectorAll('details')).flatMap((el, i) => (el.open ? [i] : [])),
    hiddenSeries: Array.from(root.querySelectorAll<HTMLElement>('.chart-legend button[aria-pressed="false"] [data-series]')).map(el => el.dataset.series!),
    inTable: !!target.closest('table'),
    bucket: href ? (new URLSearchParams(href.split('?')[1]).get('bucket') ?? undefined) : undefined,
    priority: !!root.querySelector('[data-task-priority].on'),
    taskTab: taskTab === 'overdue' || taskTab === 'all' ? taskTab : 'mine',
  };
  // Keep the bookmark only when the click navigates. A range or layout edit
  // stays on Home and must not restore the old selection on a later reload.
  const url = window.location.href;
  window.history.replaceState({ ...window.history.state, dashboardReturn: bookmark }, '');
  window.setTimeout(() => {
    if (window.location.href === url && window.history.state?.dashboardReturn) {
      const { dashboardReturn: _old, ...state } = window.history.state;
      window.history.replaceState(state, '');
    }
  });
}

// Restore only after the fresh, permission-checked widgets have mounted. No record data is saved.
export function useDashboardReturn(previous: Bookmark | undefined, ready: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const loading = useIsFetching({ queryKey: ['dashboard'] });
  useLayoutEffect(() => {
    if (restored.current || !previous || !root.current || !ready || loading) return;
    const page = root.current;
    const frame = requestAnimationFrame(() => {
      if (!page.isConnected || page.querySelector('.dashboard-grid .query-message [role="status"]')) return;
      restored.current = true;
      page.querySelectorAll('details').forEach((el, i) => {
        if (previous.expanded.includes(i)) el.open = true;
      });
      const cell = Array.from(page.querySelectorAll<HTMLElement>('[data-widget]')).find(el => el.dataset.widget === previous.widget) ?? page;
      const matches = Array.from(cell.querySelectorAll<HTMLElement>(interactive)).filter(el => el.getAttribute('href') === (previous.href ?? null));
      const target = (previous.inTable ? matches.find(el => el.closest('table')) : matches[previous.index]) ?? matches[0] ?? page.querySelector('h1');
      target?.closest('details')?.setAttribute('open', '');
      const panel = target?.closest<HTMLElement>('.dashboard-control-panel[hidden]');
      const control =
        panel && Array.from(page.querySelectorAll<HTMLButtonElement>('button[aria-controls]')).find(el => el.getAttribute('aria-controls') === panel.id);
      (control || target)?.focus({ preventScroll: true });
      const content = page.closest('.content');
      if (content) content.scrollTop = previous.scroll;
    });
    return () => cancelAnimationFrame(frame);
  }, [previous, ready, loading]);
  return root;
}
