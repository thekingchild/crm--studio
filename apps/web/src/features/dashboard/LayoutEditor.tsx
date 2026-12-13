import { useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, X, Save } from 'lucide-react';
import {
  defaultWidget,
  layoutWidgetsSchema,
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
export function widgetNames(layouts: DashboardLayouts) {
  const names = new Map<DashboardWidgetId, string>();
  for (const id of layouts.available) names.set(id, widgetLabels[id]);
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
function DateControl({ widget, label, change }: { widget: DashboardWidget; label: string; change: (dates?: DashboardDate) => void }) {
  const { id, dates } = widget;
  if (id === 'attention' || id === 'snapshot') return <span className="muted">Current status</span>;
  const fixed = id.startsWith('report:') ? 'Saved issue dates' : dateFields[id] ? 'No date filter' : undefined;
  return (
    <>
      <select
        className="input"
        aria-label={label + ' date range'}
        value={dates?.range ?? (fixed ? 'default' : 'global')}
        onChange={e => {
          const range = e.target.value as DashboardDate['range'] | 'default';
          if (range === 'default') change();
          else if (range === 'custom')
            change({ range, from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) });
          else change({ range });
        }}
      >
        {fixed && <option value="default">{fixed}</option>}
        <option value="global">Dashboard dates</option>
        {rangeOptions.map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      {dates?.range === 'custom' && (
        <div className="layout-dates">
          <span className="muted">{dateFields[id] ?? (id.startsWith('report:') ? 'Issue dates' : 'Date range')}</span>
          <input
            className="input"
            type="date"
            aria-label={label + ' from'}
            value={dates.from}
            max={dates.to}
            onChange={e => change({ ...dates, from: e.target.value })}
          />
          <input
            className="input"
            type="date"
            aria-label={label + ' through'}
            value={dates.to}
            min={dates.from}
            onChange={e => change({ ...dates, to: e.target.value })}
          />
        </div>
      )}
    </>
  );
}

interface EditorProps {
  library: DashboardLayouts;
  widgets: DashboardWidget[];
  onChange: (items: DashboardWidget[]) => void;
  close: () => void;
  reload: () => Promise<void>;
}
export function LayoutEditor({ library, widgets, onChange, close, reload }: EditorProps) {
  const { toast } = useToast();
  const current = library.layouts.find(l => l.id === library.activeId);
  const [name, setName] = useState(current?.name ?? 'My dashboard');
  const [roleId, setRoleId] = useState('');
  const [addition, setAddition] = useState('');
  const [drag, setDrag] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'publish' | 'clear' | null>(null);
  const names = widgetNames(library);
  const choices = [...names].filter(([id]) => !widgets.some(w => w.id === id));
  const valid = widgets.length > 0 && layoutWidgetsSchema.safeParse(widgets).success;
  const version = library.version;
  async function submit(command: LayoutCommand | 'publish' | 'clear') {
    setBusy(true);
    setError('');
    try {
      const template = typeof command === 'string';
      const body = template ? { widgets: command === 'clear' ? null : widgets.filter(w => !w.id.startsWith('report:')) } : command;
      await apiFetch(template ? '/api/v1/dashboard/templates/' + roleId : layoutPath, { method: 'PUT', body: JSON.stringify(body) });
      await reload();
      close();
      toast(template ? 'Role template updated' : 'Dashboard updated');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save layout.');
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= widgets.length || from === to) return;
    const list = [...widgets];
    const [widget] = list.splice(from, 1);
    if (!widget) return;
    list.splice(to, 0, widget);
    onChange(list);
    setMessage(`${names.get(widget.id)} moved to position ${to + 1} of ${list.length}`);
  }
  function patch(index: number, values: Partial<DashboardWidget>) {
    onChange(widgets.map((w, i) => (i === index ? { ...w, ...values } : w)));
  }
  return (
    <fieldset className="panel layout-editor" disabled={busy}>
      <div className="layout-bar">
        <strong>Customize dashboard</strong>
        <button className="btn btn-ghost btn-sm" onClick={close}>
          Cancel
        </button>
      </div>
      <p className="muted">Drag a handle or use Alt + ↑ or ↓ to reorder. Widths adapt to the screen. Your saved layouts stay independent of role templates.</p>
      <ol aria-label="Dashboard widget order">
        {widgets.map((widget, i) => {
          const label = names.get(widget.id)!;
          return (
            <li
              key={widget.id}
              className="layout-item"
              data-widget={widget.id}
              onDragOver={e => {
                if (drag !== null) e.preventDefault();
              }}
              onDrop={e => {
                e.preventDefault();
                if (drag !== null) move(drag, i);
                setDrag(null);
              }}
              onKeyDown={e => {
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault();
                  move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
                }
              }}
            >
              <div className="layout-tools">
                <button
                  className="ibtn layout-grip"
                  aria-label={'Reorder ' + label}
                  draggable
                  onDragStart={e => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', widget.id);
                    setDrag(i);
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <GripVertical size={16} />
                </button>
                <span className="trunc grow">{label}</span>
                <button className="ibtn" aria-label={'Move ' + label + ' up'} disabled={!i} onClick={() => move(i, i - 1)}>
                  <ArrowUp size={15} />
                </button>
                <button className="ibtn" aria-label={'Move ' + label + ' down'} disabled={i === widgets.length - 1} onClick={() => move(i, i + 1)}>
                  <ArrowDown size={15} />
                </button>
                <button className="ibtn" aria-label={'Remove ' + label} onClick={() => onChange(widgets.filter(w => w.id !== widget.id))}>
                  <X size={15} />
                </button>
              </div>
              <select
                className="input"
                aria-label={label + ' width'}
                value={widget.width}
                onChange={e => patch(i, { width: e.target.value as DashboardWidget['width'] })}
              >
                <option value="third">One third</option>
                <option value="half">Half width</option>
                <option value="wide">Two thirds</option>
                <option value="full">Full width</option>
              </select>
              <DateControl widget={widget} label={label} change={dates => patch(i, { dates })} />
            </li>
          );
        })}
      </ol>
      <span role="status" className="muted">
        {message}
      </span>
      {choices.length > 0 && (
        <div className="layout-bar">
          <select className="input" aria-label="Available widgets" value={addition} onChange={e => setAddition(e.target.value)}>
            <option value="">Choose a widget…</option>
            {choices.map(([id, label]) => (
              <option key={id} value={id}>
                {id.startsWith('report:') ? 'Report · ' : ''}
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
            <Plus size={14} /> Add widget
          </button>
        </div>
      )}
      {!valid && <div role="alert">Add at least one widget and check the date ranges.</div>}
      <div className="layout-bar">
        <input className="input" aria-label="Layout name" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
        <button
          className="btn btn-primary btn-sm"
          disabled={!valid || !name.trim()}
          onClick={() => void submit({ op: 'save', name, id: current?.id ?? null, version, widgets })}
        >
          <Save size={14} />
          Save layout
        </button>
        {current && (
          <>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!valid || !name.trim() || name.trim() === current.name || library.layouts.length >= 10}
              onClick={() => void submit({ op: 'save', name, id: null, version, widgets })}
            >
              Save as new
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setConfirm('delete')}>
              Delete layout
            </button>
          </>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => void submit({ op: 'select', id: null, version })}>
          Reset to role default
        </button>
      </div>
      {library.roles.length > 0 && (
        <details>
          <summary>Manage role templates</summary>
          <p className="muted">Publish the built-in widgets this role can use. Personal reports and saved layouts stay private.</p>
          <div className="layout-bar">
            <select
              className="input"
              aria-label="Template role"
              value={roleId}
              onChange={e => {
                setRoleId(e.target.value);
                setConfirm(null);
              }}
            >
              <option value="">Choose a role…</option>
              {library.roles.map(role => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!roleId || !valid || !widgets.some(w => !w.id.startsWith('report:'))}
              onClick={() => setConfirm('publish')}
            >
              Publish template
            </button>
            <button className="btn btn-ghost btn-sm" disabled={!roleId} onClick={() => setConfirm('clear')}>
              Clear template
            </button>
          </div>
        </details>
      )}
      {confirm && (
        <div className="layout-bar">
          <span>
            {confirm === 'delete'
              ? 'Delete ' + current?.name + '?'
              : (confirm === 'clear' ? 'Clear' : 'Replace') + ' the default for ' + library.roles.find(r => r.id === roleId)?.name + '?'}
          </span>
          <button className="btn btn-primary btn-sm" onClick={() => void submit(confirm === 'delete' ? { op: 'delete', version, id: current!.id } : confirm)}>
            Confirm
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setConfirm(null)}>
            Keep current
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          {error}{' '}
          <button className="btn btn-ghost btn-sm" onClick={() => void reload()}>
            Refresh layouts
          </button>
        </div>
      )}
    </fieldset>
  );
}
