import { useState } from 'react';
import { useAuth } from '../features/auth/AuthContext.js';

export interface Column {
  id: string;
  label: string;
  width: number;
  hidden?: boolean;
  sortable?: boolean;
}

export interface TableSpec {
  label: string;
  primary: Column;
  columns: Column[];
  sortBy: string;
  sortDir: 'asc' | 'desc';
  minColumns?: number;
}

export interface TableLayout {
  version: 1;
  columns: string[];
  widths: Record<string, number>;
  sortBy: string;
  sortDir: 'asc' | 'desc';
}

export function columnWidth(width: number) {
  return Math.min(480, Math.max(96, Math.round(width)));
}

// Only the current screen's permitted definitions can introduce columns or sort keys.
export function resolveLayout(spec: TableSpec, value?: unknown): TableLayout {
  const saved = value && typeof value === 'object' && 'version' in value && value.version === 1 ? (value as Partial<TableLayout>) : undefined;
  const defaults = spec.columns.filter(c => !c.hidden).map(c => c.id);
  const allowed = new Set(spec.columns.map(c => c.id));
  const columns = Array.isArray(saved?.columns) ? [...new Set(saved.columns.filter(id => allowed.has(id)))] : defaults;
  const definitions = [spec.primary, ...spec.columns];
  const widths: Record<string, number> = {};
  for (const { id } of definitions) {
    const width = saved?.widths?.[id];
    if (typeof width === 'number' && Number.isFinite(width)) widths[id] = columnWidth(width);
  }
  const sort = definitions.find(c => c.sortable && c.id === saved?.sortBy);
  return {
    version: 1,
    columns: columns.length >= (spec.minColumns ?? 0) ? columns : defaults,
    widths,
    sortBy: sort?.id ?? spec.sortBy,
    sortDir: sort && (saved?.sortDir === 'asc' || saved?.sortDir === 'desc') ? saved.sortDir : spec.sortDir,
  };
}

export function moveColumn(columns: string[], from: number, to: number) {
  if (from < 0 || to < 0 || from >= columns.length || to >= columns.length || from === to) return columns;
  const next = [...columns];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function tableKey(workspace: string, user: string, table: string) {
  return ['crm-table', workspace, user, table].join(':');
}

function read(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
  } catch {
    return null;
  }
}

export interface TableController {
  spec: TableSpec;
  layout: TableLayout;
  apply: (next: TableLayout) => void;
}

export function useTableLayout(table: string, spec: TableSpec, onSort?: () => void): TableController {
  const { session } = useAuth();
  const key = session ? tableKey(session.workspace.id, session.user.id, table) : '';
  const [stored, setStored] = useState(() => ({ key, value: read(key) }));
  const layout = resolveLayout(spec, stored.key === key ? stored.value : read(key));
  function apply(next: TableLayout) {
    const value = resolveLayout(spec, next);
    if (value.sortBy !== layout.sortBy || value.sortDir !== layout.sortDir) onSort?.();
    setStored({ key, value });
    try {
      if (key) localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Keep the layout usable when browser storage is unavailable.
    }
  }
  return { spec, layout, apply };
}
