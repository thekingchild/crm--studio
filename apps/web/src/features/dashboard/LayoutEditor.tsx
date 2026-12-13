import { DatePicker } from '../../components/DatePicker.js';
import { dashboardRole } from './dashboard-localization.js';
import { FigureEditor, LayoutOrder } from './LayoutOrder.js';
import { starters, starterWidgets } from './figure-layout.js';
import './figure-layout.css';
import { useLocale } from '../../components/Localization.js';
import { useState } from 'react';
import { Plus, Save } from 'lucide-react';
import {
  dashboardIndicators,
  defaultWidget,
  layoutWidgetsSchema,
  dashboardDateSchema,
  widgetLabels,
  type DashboardLayouts,
  type DashboardWidget,
  type DashboardWidgetId,
  type DashboardDate,
  type LayoutCommand,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../components/ui.js';

export const layoutPath = '/api/v1/dashboard/layouts';
export function widgetNames(layouts: DashboardLayouts, t: (source: string) => string = source => source) {
  const names = new Map<DashboardWidgetId, string>();
  for (const id of layouts.available) names.set(id, t(widgetLabels[id]));
  for (const report of layouts.reports) names.set(`report:${report.id}`, report.name);
  return names;
}
export const rangeOptions = [
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['mtd', 'Month to date'],
  ['ytd', 'Year to date'],
  ['12m', 'Last 12 months'],
  ['all', 'All time'],
  ['custom', 'Custom dates'],
] as const;
const dateFields: Record<string, string> = {
  projects: 'Project due date',
  deadlines: 'Task due date',
  activity: 'Activity date',
  receivables: 'Invoice due date',
};
function DateControl({
  id,
  dates,
  label,
  change,
}: {
  id: DashboardWidgetId | 'layout';
  dates?: DashboardDate;
  label: string;
  change: (dates?: DashboardDate) => void;
}) {
  const { t, day } = useLocale();
  if (id === 'goals') return <span className="muted">{t('Current month')}</span>;
  if (id === 'attention' || id === 'snapshot') return <span className="muted">{t('Current status')}</span>;
  const fixed = id.startsWith('report:') ? 'Saved issue dates' : dateFields[id] ? 'No date filter' : undefined;
  return (
    <>
      <select
        className="input"
        aria-label={id === 'layout' ? label : t('{name} date range', { name: label })}
        value={dates?.range ?? (id === 'layout' ? '90d' : fixed ? 'default' : 'global')}
        onChange={e => {
          const range = e.target.value as DashboardDate['range'] | 'default';
          if (range === 'default') change();
          else if (range === 'custom') change({ range, from: new Date(Date.parse(day()) - 29 * 86400000).toISOString().slice(0, 10), to: day() });
          else change({ range });
        }}
      >
        {fixed && <option value="default">{t(fixed)}</option>}
        {id !== 'layout' && <option value="global">{t('Dashboard dates')}</option>}
        {rangeOptions.map(([key, name]) => (
          <option key={key} value={key}>
            {t(name)}
          </option>
        ))}
      </select>
      {dates?.range === 'custom' && (
        <div className="layout-dates">
          <span className="muted">{t(dateFields[id] ?? (id.startsWith('report:') ? 'Issue dates' : 'Date range'))}</span>
          <DatePicker
            required
            style={{ width: 'auto' }}
            presets="range"
            aria-label={t('{name} from', { name: label })}
            value={dates.from}
            max={dates.to}
            onChange={from => change({ ...dates, from })}
          />
          <DatePicker
            required
            style={{ width: 'auto' }}
            presets="range"
            aria-label={t('{name} through', { name: label })}
            value={dates.to}
            min={dates.from}
            onChange={to => change({ ...dates, to })}
          />
        </div>
      )}
    </>
  );
}

export interface LayoutDraft {
  version: string | null;
  widgets: DashboardWidget[];
  narrow?: DashboardWidget[];
  editingNarrow: boolean;
  dates: DashboardDate;
}
interface EditorProps {
  library: DashboardLayouts;
  widgets: DashboardWidget[];
  draft: LayoutDraft;
  update: (draft: LayoutDraft) => void;
  close: () => void;
  reload: () => Promise<void>;
}
export function LayoutEditor({ library, widgets, draft, update, close, reload }: EditorProps) {
  const { t } = useLocale();
  const { editingNarrow, narrow, dates } = draft;
  const [starter, setStarter] = useState('');
  const allowed = dashboardIndicators(p => library.role.permissions.includes(p));
  const onChange = (items: DashboardWidget[]) => update({ ...draft, [editingNarrow ? 'narrow' : 'widgets']: items });
  function switchView(editingNarrow: boolean, narrow: DashboardWidget[] | undefined) {
    setAddition('');
    setStarter('');
    setConfirm(null);
    update({ ...draft, editingNarrow, narrow });
  }
  const { toast } = useToast();
  const current = library.layouts.find(l => l.id === library.activeId);
  const [name, setName] = useState(current?.name ?? t('My dashboard'));
  const [roleId, setRoleId] = useState('');
  const [addition, setAddition] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'publish' | 'clear' | null>(null);
  const names = widgetNames(library, t);
  const choices = [...names].filter(([id]) => !widgets.some(w => w.id === id));
  const validSet = (items: DashboardWidget[]) => items.length > 0 && layoutWidgetsSchema.safeParse(items).success && items.every(w => names.has(w.id));
  const valid = validSet(draft.widgets) && (!narrow || validSet(narrow)) && dashboardDateSchema.safeParse(dates).success;
  const starterChoices = starters.map(starter => ({ label: starter.label, items: starterWidgets(starter, library) }));
  const selectedStarter = starterChoices.find(item => item.label === starter);
  const settings = { widgets: draft.widgets, narrow, dates };
  const version = library.version;
  async function submit(command: LayoutCommand | 'publish' | 'clear') {
    setBusy(true);
    setError('');
    try {
      const template = typeof command === 'string';
      const body = template ? { widgets: command === 'clear' ? null : draft.widgets.filter(w => !w.id.startsWith('report:')) } : command;
      await apiFetch(template ? '/api/v1/dashboard/templates/' + roleId : layoutPath, { method: 'PUT', body: JSON.stringify(body) });
      await reload();
      close();
      toast(t(template ? 'Role template updated' : 'Dashboard updated'));
    } catch {
      setError(t('Could not save the layout. Check the name and access, then refresh layouts to review any changes.'));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  function patch(index: number, values: Partial<DashboardWidget>) {
    onChange(widgets.map((w, i) => (i === index ? { ...w, ...values } : w)));
  }
  return (
    <fieldset className="panel layout-editor" aria-label={t('Customize dashboard')} disabled={busy}>
      <div className="layout-bar">
        <strong>{t('Customize dashboard')}</strong>
        <button className="btn btn-ghost btn-sm" onClick={close}>
          {t('Cancel')}
        </button>
      </div>
      <p className="muted">
        {t('Drag a handle or use Alt + ↑ or ↓ to reorder. Widths adapt to the screen. Your saved layouts stay independent of role templates.')}
      </p>
      <div className="layout-presets">
        <div className="layout-bar">
          <span>{t('Saved dashboard period')}</span>
          <DateControl
            id="layout"
            dates={dates}
            label={t('Saved dashboard period')}
            change={value => {
              if (value) update({ ...draft, dates: value });
            }}
          />
        </div>
        <div className="layout-bar">
          <label>
            <input type="checkbox" checked={!!narrow} onChange={e => switchView(e.target.checked, e.target.checked ? draft.widgets : undefined)} />
            {t('Customize narrow screens')}
          </label>
          {narrow && (
            <label>
              {t('Editing layout')}
              <select
                className="input"
                aria-label={t('Editing layout')}
                value={editingNarrow ? 'narrow' : 'wide'}
                onChange={e => switchView(e.target.value === 'narrow', narrow)}
              >
                <option value="wide">{t('Wide screens')}</option>
                <option value="narrow">{t('Narrow screens')}</option>
              </select>
            </label>
          )}
        </div>
        <p className="muted">
          {t(
            narrow
              ? 'Narrow screens use a separate order and selection. Turn this off to follow the wide layout.'
              : 'Both screen sizes use the same widgets and indicators.',
          )}
        </p>
        <div className="layout-bar">
          <select className="input" aria-label={t('Starter layout')} value={starter} onChange={e => setStarter(e.target.value)}>
            <option value="">{t('Choose a starter layout…')}</option>
            {starterChoices
              .filter(item => item.items.length)
              .map(item => (
                <option key={item.label} value={item.label}>
                  {t(item.label)}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!selectedStarter?.items.length}
            onClick={() => {
              if (!selectedStarter) return;
              onChange(selectedStarter.items);
              setAddition('');
              setStarter('');
            }}
          >
            {t('Use starter')}
          </button>
        </div>
        {selectedStarter && <p className="muted">{t('This replaces the widgets in the current view. Save the layout to keep your changes.')}</p>}
      </div>
      <LayoutOrder
        key={editingNarrow ? 'narrow' : 'wide'}
        items={widgets}
        label={t('Dashboard widget order')}
        name={widget => names.get(widget.id)!}
        change={onChange}
        removable
      >
        {(widget, i, label) => (
          <>
            <select
              className="input"
              aria-label={t('{name} width', { name: label })}
              value={widget.width}
              onChange={e => patch(i, { width: e.target.value as DashboardWidget['width'] })}
            >
              <option value="third">{t('One third')}</option>
              <option value="half">{t('Half width')}</option>
              <option value="wide">{t('Two thirds')}</option>
              <option value="full">{t('Full width')}</option>
            </select>
            <DateControl id={widget.id} dates={widget.dates} label={label} change={dates => patch(i, { dates })} />
            {widget.id === 'metrics' && <FigureEditor widget={widget} allowed={allowed} change={figures => patch(i, { figures })} />}
          </>
        )}
      </LayoutOrder>
      {choices.length > 0 && (
        <div className="layout-bar">
          <select className="input" aria-label={t('Available widgets')} value={addition} onChange={e => setAddition(e.target.value)}>
            <option value="">{t('Choose a widget…')}</option>
            {choices.map(([id, label]) => (
              <option key={id} value={id}>
                {id.startsWith('report:') ? t('Report') + ' · ' : ''}
                {label}
              </option>
            ))}
          </select>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!addition || widgets.length >= 20}
            onClick={() => {
              onChange([...widgets, defaultWidget(addition as DashboardWidgetId)]);
              setAddition('');
            }}
          >
            <Plus size={14} /> {t('Add widget')}
          </button>
        </div>
      )}
      {!valid && <div role="alert">{t('Add at least one widget and check the date ranges.')}</div>}
      <div className="layout-bar">
        <input className="input" aria-label={t('Layout name')} value={name} maxLength={60} onChange={e => setName(e.target.value)} />
        <button
          className="btn btn-primary btn-sm"
          disabled={!valid || !name.trim()}
          onClick={() => void submit({ op: 'save', name, id: current?.id ?? null, version, ...settings })}
        >
          <Save size={14} />
          {t('Save layout')}
        </button>
        {current && (
          <>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!valid || !name.trim() || name.trim() === current.name || library.layouts.length >= 10}
              onClick={() => void submit({ op: 'save', name, id: null, version, ...settings })}
            >
              {t('Save as new')}
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setConfirm('delete')}>
              {t('Delete layout')}
            </button>
          </>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => void submit({ op: 'select', id: null, version })}>
          {t('Reset to role default')}
        </button>
      </div>
      {library.roles.length > 0 && (
        <details>
          <summary>{t('Manage role templates')}</summary>
          <p className="muted">{t('Publish the wide layout’s permitted built-in widgets. Personal reports, saved periods and narrow layouts stay private.')}</p>
          <div className="layout-bar">
            <select
              className="input"
              aria-label={t('Template role')}
              value={roleId}
              onChange={e => {
                setRoleId(e.target.value);
                setConfirm(null);
              }}
            >
              <option value="">{t('Choose a role…')}</option>
              {library.roles.map(role => (
                <option key={role.id} value={role.id}>
                  {dashboardRole(t, role)}
                </option>
              ))}
            </select>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!roleId || !valid || !draft.widgets.some(w => !w.id.startsWith('report:'))}
              onClick={() => setConfirm('publish')}
            >
              {t('Publish template')}
            </button>
            <button className="btn btn-ghost btn-sm" disabled={!roleId} onClick={() => setConfirm('clear')}>
              {t('Clear template')}
            </button>
          </div>
        </details>
      )}
      {confirm && (
        <div className="layout-bar">
          <span>
            {confirm === 'delete'
              ? t('Delete {name}?', { name: current?.name ?? '' })
              : t(confirm === 'clear' ? 'Clear the default for {name}?' : 'Replace the default for {name}?', {
                  name: dashboardRole(
                    t,
                    library.roles.find(r => r.id === roleId),
                  ),
                })}
          </span>
          <button className="btn btn-primary btn-sm" onClick={() => void submit(confirm === 'delete' ? { op: 'delete', version, id: current!.id } : confirm)}>
            {t('Confirm')}
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)}>
            {t('Keep current')}
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          {error}{' '}
          <button className="btn btn-ghost btn-sm" onClick={() => void reload()}>
            {t('Refresh layouts')}
          </button>
        </div>
      )}
    </fieldset>
  );
}
