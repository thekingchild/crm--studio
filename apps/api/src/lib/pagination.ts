import type { Context } from 'hono';

export interface ListQueryOptions {
  search: string;
  page: number;
  pageSize: number;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  isPaginated: boolean;
}

export interface PaginationMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasMore: boolean;
}

export function parseListQuery(c: Context, defaultPageSize = 25): ListQueryOptions {
  const rawPage = c.req.query('page');
  const rawPageSize = c.req.query('pageSize') ?? c.req.query('limit');
  const isPaginated = Boolean(rawPage || rawPageSize);
  const page = Math.max(1, Number.parseInt(rawPage || '1', 10) || 1);
  const pageSize = Math.min(200, Math.max(1, Number.parseInt(rawPageSize || String(defaultPageSize), 10) || defaultPageSize));
  const search = (c.req.query('search') ?? c.req.query('q') ?? '').trim();
  const sortBy = (c.req.query('sortBy') ?? '').trim();
  const sortDir: 'asc' | 'desc' = c.req.query('sortDir')?.toLowerCase() === 'asc' ? 'asc' : 'desc';
  return { search, page, pageSize, sortBy, sortDir, isPaginated };
}

export function applyListQuery<T>(
  rows: T[],
  query: ListQueryOptions,
  opts: {
    searchFields?: (item: T) => Array<string | number | null | undefined>;
    sortAccessors?: Record<string, (item: T) => string | number | null | undefined>;
  } = {},
): { items: T[]; matched: T[]; meta: PaginationMeta } {
  let filtered = rows;

  if (query.search && opts.searchFields) {
    const terms = query.search.toLowerCase().split(/\s+/).filter(Boolean);
    filtered = rows.filter(item => {
      const haystack = opts.searchFields!(item)
        .filter(v => v !== null && v !== undefined)
        .map(v => String(v).toLowerCase())
        .join(' ');
      return terms.every(term => haystack.includes(term));
    });
  }

  if (query.sortBy && opts.sortAccessors && Object.hasOwn(opts.sortAccessors, query.sortBy)) {
    const accessor = opts.sortAccessors[query.sortBy]!;
    const dir = query.sortDir === 'asc' ? 1 : -1;
    filtered = [...filtered].sort((a, b) => {
      const va = accessor(a);
      const vb = accessor(b);
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }

  const total = filtered.length;
  if (!query.isPaginated) {
    return {
      items: filtered,
      matched: filtered,
      meta: {
        total,
        page: 1,
        pageSize: Math.max(total, 1),
        totalPages: 1,
        hasMore: false,
      },
    };
  }

  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const safePage = Math.min(query.page, totalPages);
  const start = (safePage - 1) * query.pageSize;
  const items = filtered.slice(start, start + query.pageSize);

  return {
    items,
    matched: filtered,
    meta: {
      total,
      page: safePage,
      pageSize: query.pageSize,
      totalPages,
      hasMore: safePage < totalPages,
    },
  };
}
