import type { DashboardLayouts, DashboardRangeKey, DashboardWidget } from '@crm-studio/shared';
import { Plus, Receipt, SlidersHorizontal, TrendingUp } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { DatePicker } from '../../components/DatePicker.js';
import { useLocale } from '../../components/Localization.js';
import type { ActiveModal } from '../pm/Modals.js';
import { rangeOptions } from './LayoutEditor.js';

const shortPeriods: Record<DashboardRangeKey, string> = {
  '7d': '7D',
  '30d': '30D',
  '90d': '90D',
  mtd: 'MTD',
  ytd: 'YTD',
  '12m': '12M',
  all: 'All',
  custom: 'Custom',
};

// Only change the built-in starter. A published template and a personal
// layout both have intentional order, including when shared across widths.
export function prioritizeDeadlines(widgets: DashboardWidget[]) {
  const priorities = ['attention', 'metrics', 'deadlines'];
  return [...priorities.flatMap(id => widgets.filter(w => w.id === id)), ...widgets.filter(w => !priorities.includes(w.id))];
}

interface Props {
  narrow: boolean;
  library: DashboardLayouts;
  editing: boolean;
  switching: boolean;
  select: (id: string) => void;
  toggleEditor: () => void;
  range: DashboardRangeKey;
  setRange: (range: DashboardRangeKey, from?: string, to?: string) => void;
  customFrom: string;
  customTo: string;
  onNavigate: (route: string, params?: Record<string, string>) => void;
  onOpenModal: (modal: ActiveModal) => void;
}

export function DashboardControls({
  narrow,
  library,
  editing,
  switching,
  select,
  toggleEditor,
  range,
  setRange,
  customFrom,
  customTo,
  onNavigate,
  onOpenModal,
}: Props) {
  const { t } = useLocale();
  const [open, setOpen] = useState<'create' | 'layouts' | null>(null);
  const create = useRef<HTMLButtonElement>(null);
  const layouts = useRef<HTMLButtonElement>(null);
  const customize = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) (narrow ? layouts : customize).current?.focus();
    wasEditing.current = editing;
  }, [editing, narrow]);
  const groupId = useId();
  const canCreate = (name: string) => ['read', 'write'].every(verb => library.role.permissions.includes(name + ':' + verb));
  const hasActions = ['invoices', 'leads', 'projects', 'tasks'].some(canCreate);

  function close() {
    (open === 'create' ? create : layouts).current?.focus({ preventScroll: true });
    setOpen(null);
  }

  const customDates = range === 'custom' && (
    <div className="dashboard-custom-dates">
      <DatePicker
        aria-label={t('Dashboard start date')}
        value={customFrom}
        onChange={value => setRange('custom', value, customTo)}
        max={customTo}
        presets="range"
      />
      <span className="faint" aria-hidden>
        →
      </span>
      <DatePicker
        aria-label={t('Dashboard end date')}
        value={customTo}
        onChange={value => setRange('custom', customFrom, value)}
        min={customFrom}
        presets="range"
      />
    </div>
  );

  const layoutControls = (
    <>
      <select
        className="input dashboard-choice"
        aria-label={t('Dashboard layout')}
        disabled={switching || editing}
        value={library.activeId ?? ''}
        onChange={e => {
          if (narrow) close();
          select(e.target.value);
        }}
      >
        <option value="">{t('Role default')}</option>
        {library.layouts.map(layout => (
          <option key={layout.id} value={layout.id}>
            {layout.name}
          </option>
        ))}
      </select>
      <button
        ref={customize}
        type="button"
        className="btn btn-secondary btn-sm"
        aria-expanded={editing}
        onClick={() => {
          if (narrow) close();
          toggleEditor();
        }}
      >
        <SlidersHorizontal size={14} aria-hidden /> {t(editing ? 'Close editor' : 'Customize')}
      </button>
    </>
  );

  const actions = (
    <>
      {canCreate('invoices') && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices', narrow ? { create: '1' } : undefined)}>
          <Receipt size={14} aria-hidden /> {t(narrow ? 'Invoice' : 'Invoices')}
        </button>
      )}
      {canCreate('leads') && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('leads', narrow ? { create: '1' } : undefined)}>
          <TrendingUp size={14} aria-hidden /> {t(narrow ? 'Lead' : 'Pipeline')}
        </button>
      )}
      {canCreate('projects') && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            if (narrow) close();
            onOpenModal({ type: 'newProject' });
          }}
        >
          <Plus size={14} aria-hidden /> {t('Project')}
        </button>
      )}
      {canCreate('tasks') && (
        <button
          type="button"
          className={narrow ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm'}
          onClick={() => {
            if (narrow) close();
            onOpenModal({ type: 'newTask' });
          }}
        >
          <Plus size={14} aria-hidden /> {t('New task')}
        </button>
      )}
    </>
  );

  if (!narrow)
    return (
      <div className="acts">
        <div className="seg" role="group" aria-label={t('Dashboard date range')}>
          {rangeOptions.map(([key, name]) => (
            <button key={key} type="button" className={range === key ? 'on' : ''} aria-pressed={range === key} title={t(name)} onClick={() => setRange(key)}>
              {t(shortPeriods[key])}
            </button>
          ))}
        </div>
        {customDates}
        {layoutControls}
        {actions}
      </div>
    );

  return (
    <div
      className="acts dashboard-mobile-controls"
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <select
        className="input dashboard-period"
        aria-label={t('Dashboard period')}
        value={range}
        onChange={event => {
          setOpen(null);
          setRange(event.target.value as DashboardRangeKey);
        }}
      >
        {rangeOptions.map(([key, name]) => (
          <option key={key} value={key}>
            {t(name)}
          </option>
        ))}
      </select>
      {hasActions && (
        <button
          type="button"
          className="btn btn-primary"
          ref={create}
          aria-expanded={open === 'create'}
          aria-controls={groupId + '-create'}
          onClick={() => setOpen(open === 'create' ? null : 'create')}
        >
          <Plus size={16} aria-hidden /> {t('Create')}
        </button>
      )}
      <button
        type="button"
        className="btn btn-secondary"
        aria-label={t('Layout options')}
        ref={layouts}
        aria-expanded={open === 'layouts'}
        aria-controls={groupId + '-layouts'}
        onClick={() => setOpen(open === 'layouts' ? null : 'layouts')}
      >
        <SlidersHorizontal size={17} aria-hidden />
      </button>
      {hasActions && (
        <div id={groupId + '-create'} className="dashboard-control-panel" role="group" aria-label={t('Create')} hidden={open !== 'create'}>
          {actions}
        </div>
      )}
      <div id={groupId + '-layouts'} className="dashboard-control-panel" role="group" aria-label={t('Layout options')} hidden={open !== 'layouts'}>
        {layoutControls}
      </div>
      {customDates}
    </div>
  );
}
