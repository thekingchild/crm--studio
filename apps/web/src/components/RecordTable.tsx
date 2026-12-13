import { ArrowDown, ArrowUp, Columns3, GripVertical, X } from 'lucide-react';
import { ModalSurface } from './ModalSurface.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { columnWidth, moveColumn, resolveLayout, type TableController } from './tableLayout.js';
import './recordTable.css';

export function TableControls({ table }: { table: TableController }) {
  const { layout, spec, apply } = table;
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const sort = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
      if (
        document.querySelector('dialog[open], .modal-wrap, [role="dialog"]') ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))
      )
        return;
      if (event.code === 'KeyC') {
        event.preventDefault();
        trigger.current?.focus();
        trigger.current?.click();
      } else if (event.code === 'KeyS') {
        event.preventDefault();
        sort.current?.focus();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  return (
    <div className="table-controls">
      <select
        className="input"
        aria-label={`Sort ${spec.label}`}
        aria-keyshortcuts="Alt+Shift+S"
        title="Sort (Alt+Shift+S)"
        ref={sort}
        value={layout.sortBy + ':' + layout.sortDir}
        onChange={event => {
          const [sortBy, dir] = event.target.value.split(':');
          if (sortBy) apply({ ...layout, sortBy, sortDir: dir === 'desc' ? 'desc' : 'asc' });
        }}
      >
        {[spec.primary, ...spec.columns]
          .filter(c => c.sortable)
          .map(c => (
            <optgroup label={c.label} key={c.id}>
              <option aria-label={c.label + ' ascending'} value={c.id + ':asc'}>
                {c.label} ↑
              </option>
              <option aria-label={c.label + ' descending'} value={c.id + ':desc'}>
                {c.label} ↓
              </option>
            </optgroup>
          ))}
      </select>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-keyshortcuts="Alt+Shift+C"
        title="Choose columns (Alt+Shift+C)"
        className="btn btn-secondary"
        onClick={() => setEditing(true)}
      >
        <Columns3 size={14} aria-hidden="true" /> Columns
      </button>
      {editing && (
        <ColumnDialog
          table={table}
          close={() => {
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}

function ColumnDialog({ table, close }: { table: TableController; close: () => void }) {
  const { spec, layout, apply } = table;

  const [draft, setDraft] = useState(layout);
  const [message, setMessage] = useState('');
  const drag = useRef<string | null>(null);
  const current = resolveLayout(spec, draft);
  const { columns, widths } = current;
  const ordered = [spec.primary, ...columns.map(id => spec.columns.find(c => c.id === id)!), ...spec.columns.filter(c => !columns.includes(c.id))];
  function move(id: string, to: number) {
    const next = moveColumn(columns, columns.indexOf(id), to);
    if (next === columns) return;
    setDraft({ ...current, columns: next });
    setMessage(`${spec.columns.find(c => c.id === id)?.label} moved to column ${to + 2} of ${columns.length + 1}.`);
  }
  const title = `Columns for ${spec.label}`;
  return (
    <ModalSurface className="modal column-dialog" label={title} close={close}>
      <div className="modal-h">
        <h2>{title}</h2>
        <button type="button" className="ibtn" aria-label="Close column settings" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-b">
        <p>
          Drag a column or use the arrows to move it. {spec.primary.label} stays first.{spec.minColumns ? ' Keep at least one other column visible.' : ''}
        </p>
        <ul>
          {ordered.map(c => {
            const index = columns.indexOf(c.id);
            const pinned = c.id === spec.primary.id;
            const visible = pinned || index >= 0;
            const width = widths[c.id] ?? c.width;
            return (
              <li
                key={c.id}
                onDragOver={event => {
                  if (index >= 0 && drag.current) event.preventDefault();
                }}
                onDrop={event => {
                  event.preventDefault();
                  if (drag.current) move(drag.current, index);
                  drag.current = null;
                }}
              >
                <div className="column-name">
                  <span
                    aria-hidden="true"
                    draggable={index >= 0}
                    onDragStart={event => {
                      drag.current = c.id;
                      event.dataTransfer.setData('text/plain', c.id);
                    }}
                    onDragEnd={() => {
                      drag.current = null;
                    }}
                  >
                    {index >= 0 && <GripVertical size={15} />}
                  </span>
                  <label>
                    <input
                      type="checkbox"
                      checked={visible}
                      disabled={pinned || (visible && columns.length <= (spec.minColumns ?? 0))}
                      onChange={() => {
                        setDraft({ ...current, columns: visible ? columns.filter(id => id !== c.id) : [...columns, c.id] });
                        setMessage(c.label + (visible ? ' hidden.' : ' shown.'));
                      }}
                    />
                    {c.label}
                  </label>
                </div>
                {visible && (
                  <label className="column-width">
                    <input
                      type="range"
                      aria-label={`Width of ${c.label}`}
                      min={96}
                      max={480}
                      value={width}
                      aria-valuetext={width + ' pixels'}
                      onChange={event => setDraft({ ...current, widths: { ...widths, [c.id]: Number(event.target.value) } })}
                    />
                    <span>{width} px</span>
                  </label>
                )}
                {index >= 0 && (
                  <div className="column-move">
                    <button type="button" className="ibtn" aria-label={`Move ${c.label} up`} aria-disabled={index === 0} onClick={() => move(c.id, index - 1)}>
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      className="ibtn"
                      aria-label={`Move ${c.label} down`}
                      aria-disabled={index === columns.length - 1}
                      onClick={() => move(c.id, index + 1)}
                    >
                      <ArrowDown size={15} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p role="status">{message}</p>
        <p>
          <kbd>Alt + Shift + C</kbd> Columns · <kbd>Alt + Shift + S</kbd> Sort · <kbd>Esc</kbd> Cancel
        </p>
      </div>
      <div className="modal-f">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setDraft(resolveLayout(spec));
            setMessage('Default columns, widths and sorting restored. Apply to confirm.');
          }}
        >
          Reset
        </button>
        <span className="sp" />
        <button type="button" className="btn btn-secondary" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            apply(current);
            close();
          }}
        >
          Apply
        </button>
      </div>
    </ModalSurface>
  );
}

interface Props<Row> {
  table: TableController;
  rows: Row[];
  cells: Record<string, (row: Row) => ReactNode>;
  actions?: (row: Row) => ReactNode;
  onOpen?: (row: Row) => void;
}

export function RecordTable<Row extends { id: string }>({ table, rows, cells, actions, onOpen }: Props<Row>) {
  const { spec, layout, apply } = table;
  const columns = [spec.primary, ...layout.columns.map(id => spec.columns.find(c => c.id === id)!)];
  const [preview, setPreview] = useState<{ id: string; width: number }>();
  const start = useRef<{ x: number; width: number } | null>(null);
  const width = (id: string, fallback: number) => (preview?.id === id ? preview.width : (layout.widths[id] ?? fallback));
  const total = columns.reduce((sum, c) => sum + width(c.id, c.width), actions ? 152 : 0);
  function resize(id: string, value: number) {
    apply({ ...layout, widths: { ...layout.widths, [id]: columnWidth(value) } });
  }
  return (
    <div className="record-scroll">
      <table role="table" aria-label={spec.label} className="perm-t responsive-record-table configurable-table" style={{ width: total }}>
        <thead>
          <tr role="row">
            {columns.map(c => {
              const sorted = layout.sortBy === c.id;
              const size = width(c.id, c.width);
              return (
                <th
                  key={c.id}
                  scope="col"
                  role="columnheader"
                  style={{ width: size }}
                  aria-sort={sorted ? (layout.sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {c.sortable ? (
                    <button
                      type="button"
                      className="column-sort"
                      onClick={() => apply({ ...layout, sortBy: c.id, sortDir: sorted && layout.sortDir === 'asc' ? 'desc' : 'asc' })}
                    >
                      {c.label}
                      {sorted && (layout.sortDir === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />)}
                    </button>
                  ) : (
                    c.label
                  )}
                  <span
                    className="column-grip"
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={`Resize ${c.label}`}
                    aria-valuemin={96}
                    aria-valuemax={480}
                    aria-valuenow={size}
                    title="Drag or use Left and Right arrows to resize"
                    onKeyDown={e => {
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        resize(c.id, size + (e.key === 'ArrowRight' ? 8 : -8));
                      }
                    }}
                    onPointerDown={e => {
                      if (e.button !== 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      start.current = { x: e.clientX, width: size };
                    }}
                    onPointerMove={e => {
                      if (start.current && e.currentTarget.hasPointerCapture(e.pointerId))
                        setPreview({ id: c.id, width: columnWidth(start.current.width + e.clientX - start.current.x) });
                    }}
                    onPointerUp={e => {
                      if (start.current && e.currentTarget.hasPointerCapture(e.pointerId)) resize(c.id, start.current.width + e.clientX - start.current.x);
                    }}
                    onLostPointerCapture={() => {
                      start.current = null;
                      setPreview(undefined);
                    }}
                  />
                </th>
              );
            })}
            {actions && (
              <th scope="col" className="record-table-actions">
                Actions
              </th>
            )}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map(row => (
            <tr key={row.id} role="row" onClick={onOpen ? () => onOpen(row) : undefined}>
              {columns.map(c => (
                <td
                  key={c.id}
                  role="cell"
                  className={c === spec.primary ? 'record-table-title' : undefined}
                  data-label={c === spec.primary ? undefined : c.label}
                >
                  {cells[c.id]?.(row)}
                </td>
              ))}
              {actions && (
                <td role="cell" className="record-table-actions" onClick={e => e.stopPropagation()}>
                  {actions(row)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
