import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { arrangeFigures, type DashboardFigure, type DashboardIndicator, type DashboardWidget } from '@crm-studio/shared';
import { useLocale } from '../../components/Localization.js';
import { figureLabels } from './figure-layout.js';

interface OrderProps<Entry extends { id: string }> {
  items: Entry[];
  label: string;
  name: (item: Entry) => string;
  change: (items: Entry[]) => void;
  children: (item: Entry, index: number, name: string) => ReactNode;
  removable?: boolean;
}

export function LayoutOrder<Entry extends { id: string }>({ items, label, name, change, children, removable }: OrderProps<Entry>) {
  const { t } = useLocale();
  const [drag, setDrag] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  function move(from: number, to: number) {
    if (to < 0 || to >= items.length || from === to) return;
    const list = [...items];
    const [item] = list.splice(from, 1);
    if (!item) return;
    list.splice(to, 0, item);
    change(list);
    setMessage(t('{name} moved to position {position} of {total}', { name: name(item), position: to + 1, total: list.length }));
  }
  return (
    <>
      <ol aria-label={label}>
        {items.map((item, i) => {
          const title = name(item);
          return (
            <li
              key={item.id}
              className="layout-item"
              data-widget={removable ? item.id : undefined}
              data-figure={removable ? undefined : item.id}
              onDragOver={e => {
                if (drag !== null) e.preventDefault();
              }}
              onDrop={e => {
                if (drag === null) return;
                e.stopPropagation();
                e.preventDefault();
                move(drag, i);
                setDrag(null);
              }}
              onKeyDown={e => {
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault();
                  e.stopPropagation();
                  move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
                }
              }}
            >
              <div className="layout-tools">
                <button
                  type="button"
                  className="ibtn layout-grip"
                  aria-label={t('Reorder {name}', { name: title })}
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  draggable
                  onDragStart={e => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', item.id);
                    setDrag(i);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <GripVertical size={16} />
                </button>
                <span className="grow">{title}</span>
                <button type="button" className="ibtn" aria-label={t('Move {name} up', { name: title })} disabled={!i} onClick={() => move(i, i - 1)}>
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  className="ibtn"
                  aria-label={t('Move {name} down', { name: title })}
                  disabled={i === items.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown size={15} />
                </button>
                {removable && (
                  <button
                    type="button"
                    className="ibtn"
                    aria-label={t('Remove {name}', { name: title })}
                    onClick={() => change(items.filter(w => w.id !== item.id))}
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              {children(item, i, title)}
            </li>
          );
        })}
      </ol>
      <span role="status" className="muted">
        {message}
      </span>
    </>
  );
}

export function FigureEditor({
  widget,
  allowed,
  change,
}: {
  widget: DashboardWidget;
  allowed: DashboardIndicator[];
  change: (figures?: DashboardFigure[]) => void;
}) {
  const { t } = useLocale();
  const items = arrangeFigures(allowed, widget.figures);
  function patch(index: number, values: Partial<DashboardFigure>) {
    change(items.map((f, i) => (i === index ? { ...f, ...values } : f)));
  }
  return (
    <details className="layout-figures">
      <summary>{t('Arrange indicators')}</summary>
      <p className="muted">{t('Pinned indicators appear first. Sizes adjust to the space available.')}</p>
      <LayoutOrder items={items} label={t('Indicator order')} name={f => t(figureLabels[f.id])} change={change}>
        {(figure, i, name) => (
          <>
            <select
              className="input"
              aria-label={t('{name} size', { name })}
              disabled={figure.placement !== 'pin'}
              value={figure.width}
              onChange={event => patch(i, { width: event.target.value as DashboardFigure['width'] })}
            >
              <option value="single">{t('Single')}</option>
              <option value="double">{t('Double')}</option>
              <option value="full">{t('Full width')}</option>
            </select>
            <select
              className="input"
              aria-label={t('{name} placement', { name })}
              value={figure.placement}
              onChange={event => patch(i, { placement: event.target.value as DashboardFigure['placement'] })}
            >
              <option value="pin">{t('Pinned')}</option>
              <option value="more">{t('More figures')}</option>
              <option value="hide">{t('Hidden')}</option>
            </select>
          </>
        )}
      </LayoutOrder>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => change()} disabled={!widget.figures}>
        {t('Reset indicators')}
      </button>
    </details>
  );
}
