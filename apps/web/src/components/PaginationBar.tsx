import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface PaginationMetaDto {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  hasMore: boolean;
}

export function PaginationBar({
  meta,
  onPageChange,
  onPageSizeChange,
}: {
  meta: PaginationMetaDto;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
}) {
  if (meta.total === 0) return null;
  const start = (meta.page - 1) * meta.pageSize + 1;
  const end = Math.min(meta.total, meta.page * meta.pageSize);

  return (
    <div
      className="row"
      style={{
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '10px 14px',
        borderTop: '1px solid var(--divider)',
        flexWrap: 'wrap',
        gap: 10,
      }}
    >
      <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
        Showing <strong>{start}</strong>–<strong>{end}</strong> of <strong>{meta.total}</strong>
      </span>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        {onPageSizeChange && (
          <select
            className="input"
            aria-label="Rows per page"
            style={{ width: 'auto', height: 28, fontSize: 12, padding: '0 8px' }}
            value={meta.pageSize}
            onChange={e => onPageSizeChange(Number(e.target.value))}
          >
            {[10, 25, 50, 100].map(sz => (
              <option key={sz} value={sz}>
                {sz} / page
              </option>
            ))}
          </select>
        )}
        <button type="button" className="btn btn-secondary btn-sm" disabled={meta.page <= 1} onClick={() => onPageChange(meta.page - 1)}>
          <ChevronLeft size={14} /> Prev
        </button>
        <span style={{ fontSize: 12.5, color: 'var(--text-2)', minWidth: 74, textAlign: 'center' }}>
          Page {meta.page} / {meta.totalPages}
        </span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={!meta.hasMore && meta.page >= meta.totalPages}
          onClick={() => onPageChange(meta.page + 1)}
        >
          Next <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
