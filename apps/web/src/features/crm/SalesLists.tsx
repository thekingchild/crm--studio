import { RecordTable, TableControls } from '../../components/RecordTable.js';
import { resolveLayout, type TableSpec, type TableLayout } from '../../components/tableLayout.js';
import { QueryState } from '../../components/InteractionState.js';
import { useState } from 'react';
import {
  duplicateFields,
  viewSchema,
  salesViewColumns,
  type BulkRequest,
  type BulkResult,
  type CustomerDto,
  type LeadDto,
  type MergeReview,
  type SalesView,
} from '@crm-studio/shared';
import { useAuth } from '../auth/AuthContext.js';
import { useOverview, useSalesPreference, useSalesAction } from './useSales.js';
import { useCustomers } from './useCrm.js';

type Filters = Omit<SalesView, 'id' | 'userId'>;
const fields = {
  email: { label: 'Email', width: 208 },
  phone: { label: 'Phone', width: 150 },
  owner: { label: 'Owner', width: 156 },
  status: { label: 'Status', width: 110 },
  tags: { label: 'Tags', width: 150 },
  createdAt: { label: 'Created', width: 124 },
};

function viewTable(entity: Filters['entity']): TableSpec {
  return {
    label: entity + ' in saved views',
    primary: { id: 'name', label: 'Name', width: 200, sortable: true },
    columns: salesViewColumns.map(id => ({ id, ...fields[id], hidden: id === 'phone' || id === 'createdAt', sortable: true })),
    minColumns: 1,
    sortBy: 'name',
    sortDir: 'asc',
  };
}

export function viewLayout(view: Filters) {
  const legacyDate = view.sort === 'newest' || view.sort === 'oldest';
  const sortBy = legacyDate ? 'createdAt' : view.sort;
  const layout = view.layout?.version === 1 ? view.layout : { version: 1, sortBy, sortDir: view.sort === 'newest' ? 'desc' : 'asc' };
  return resolveLayout(viewTable(view.entity), { ...layout, columns: view.columns });
}

export function withLayout(view: Filters, layout: TableLayout): Filters {
  const { version, columns, widths, sortDir, sortBy } = resolveLayout(viewTable(view.entity), layout);
  return {
    entity: view.entity,
    name: view.name,
    scope: view.scope,
    status: view.status,
    search: view.search,
    columns: columns as Filters['columns'],
    sort: sortBy === 'createdAt' ? (sortDir === 'desc' ? 'newest' : 'oldest') : sortBy === 'status' ? 'status' : 'name',
    layout: { version, widths, sortDir, sortBy: sortBy as NonNullable<Filters['layout']>['sortBy'] },
  };
}

export function SalesList({ leads }: { leads?: LeadDto[] }) {
  const { can, session } = useAuth();
  const entity = leads ? 'leads' : 'customers';
  if (!can(leads ? 'leads:read' : 'customers:read')) return <p role="alert">You do not have access to this list.</p>;
  return <ViewList key={[session?.workspace.id, session?.user.id, entity].join(':')} leads={leads} entity={entity} />;
}

function ViewList({ leads, entity }: { leads?: LeadDto[]; entity: Filters['entity'] }) {
  const { can } = useAuth();
  const overview = useOverview();
  const customers = useCustomers({ enabled: !leads && overview.isSuccess && !overview.data.access });
  const prefs = useSalesPreference(entity + '-filters');
  const [stored, setFilters] = useState<Filters>(() => {
    try {
      const saved = viewSchema.parse(JSON.parse(prefs.read() ?? ''));
      if (saved.entity === entity) return saved;
    } catch {
      /* First visit or obsolete view */
    }
    return { name: 'My view', entity, scope: 'personal', search: '', sort: 'name', status: '', columns: ['email', 'owner', 'status', 'tags'] };
  });
  const filters: Filters = { ...stored, scope: can('workspace:manage') ? stored.scope : 'personal' };
  const layout = viewLayout(filters);
  const table = { spec: viewTable(entity), layout, apply: (value: TableLayout) => update(withLayout(filters, value)) };
  const [selected, setSelected] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<BulkRequest['action']>({ kind: 'tag', tag: '' });
  const save = useSalesAction<{ view: SalesView }>();
  const bulk = useSalesAction<{ results: BulkResult[] }>();
  const canEdit = can(leads ? 'leads:write' : 'customers:write');
  const status = leads ? (['open', 'won', 'lost'] as const) : (['active', 'inactive'] as const);
  const [preview, setPreview] = useState<BulkResult[]>();
  function update(fields: Partial<Filters>) {
    if (save.isSuccess || save.isError) save.reset();
    const changed = { ...filters, ...fields };
    const next = withLayout(changed, viewLayout(changed));
    setFilters(next);
    prefs.save(JSON.stringify(next));
    if (next.search !== filters.search || next.status !== filters.status || next.layout?.sortBy !== layout.sortBy || next.layout?.sortDir !== layout.sortDir)
      setPage(1);
  }
  function select(ids: string[]) {
    setSelected([...new Set(ids)]);
    setPreview(undefined);
    bulk.reset();
  }
  function change(a: BulkRequest['action']) {
    setAction(a);
    setPreview(undefined);
    bulk.reset();
  }
  function run(apply: boolean) {
    const tokens = apply ? Object.fromEntries((preview ?? []).filter(r => r.token).map(r => [r.id, r.token])) : undefined;
    bulk.mutate(
      { path: 'bulk', preview: !apply, body: { entity, action, ids: selected, preview: tokens } },
      {
        onSuccess: ({ results }) => {
          if (!apply) {
            setPreview(results);
            return;
          }
          setPreview(undefined);
          setSelected(results.filter(r => r.result !== 'updated').map(r => r.id));
        },
      },
    );
  }
  const data = overview.data;
  if (!data || overview.isError)
    return (
      <QueryState label="saved views" query={overview} valid={false}>
        {null}
      </QueryState>
    );
  if (data.access) return <p role="alert">Saved views are unavailable under your current access policy.</p>;
  if (!leads && (!customers.isSuccess || !Array.isArray(customers.data?.customers)))
    return (
      <QueryState label="customers" query={customers} valid={false}>
        {null}
      </QueryState>
    );
  const sortKey = layout.sortBy as 'name' | Filters['columns'][number];
  const rows = (leads ?? customers.data?.customers ?? [])
    .map(r => {
      const labels = data.labels.find(l => l.entity === entity && l.recordId === r.id);
      const ownerId = 'assignedToId' in r ? r.assignedToId : labels?.ownerId;
      return {
        id: r.id,
        name: 'name' in r ? r.name : r.companyName,
        email: r.email,
        phone: r.phone,
        owner: data.people.find(o => o.id === ownerId)?.name ?? 'Unassigned',
        status: r.status,
        tags: labels?.tags.join(', ') ?? '',
        createdAt: r.createdAt,
      };
    })
    .filter(r => (!filters.status || filters.status === r.status) && Object.values(r).join(' ').toLowerCase().includes(filters.search.trim().toLowerCase()))
    .sort(
      (a, b) => (layout.sortDir === 'asc' ? 1 : -1) * (a[sortKey] ?? '').localeCompare(b[sortKey] ?? '', undefined, { numeric: true, sensitivity: 'base' }),
    );
  const visible = rows.slice((page - 1) * 20, page * 20);
  const ownerName = (id?: string | null) => data.people.find(u => u.id === id)?.name ?? 'Unassigned';
  const ready = preview?.filter(r => r.result === 'ready').length ?? 0;
  return (
    <section className="sales panel sales-tools">
      <h2>Saved views and bulk actions</h2>
      <div className="sales-grid">
        <label>
          Apply saved view
          <select
            className="input"
            value=""
            onChange={e => {
              const v = data.views.find(v => v.id === e.target.value);
              if (v && v.entity === entity) {
                update({ ...withLayout(v, viewLayout(v)), scope: can('workspace:manage') ? v.scope : 'personal' });
                setPage(1);
              }
            }}
          >
            <option value="">Choose a view</option>
            {data.views
              .filter(v => v.entity === entity)
              .map(v => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.scope}
                </option>
              ))}
          </select>
        </label>
        <label>
          Search records
          <input maxLength={150} className="input" value={filters.search} onChange={e => update({ search: e.target.value })} />
        </label>
        <label>
          Status
          <select className="input" value={filters.status} onChange={e => update({ status: e.target.value as Filters['status'] })}>
            <option value="">All statuses</option>
            {status.map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      <TableControls table={table} />
      <div className="sales-row">
        <input aria-label="View name" className="input" value={filters.name} onChange={e => update({ name: e.target.value })} />
        <select aria-label="Visibility" className="input" value={filters.scope} onChange={e => update({ scope: e.target.value as Filters['scope'] })}>
          <option value="personal">Only me</option>
          {can('workspace:manage') && <option value="team">Team</option>}
        </select>
        <button
          className="btn btn-secondary btn-sm"
          disabled={save.isPending || !filters.name.trim()}
          onClick={() => save.mutate({ path: 'views', body: withLayout(filters, layout) })}
        >
          Save as new view
        </button>
        {save.isSuccess && <span role="status">View saved</span>}
      </div>
      {canEdit && (
        <div className="sales-row sales-item">
          <button className="btn btn-secondary btn-sm" onClick={() => select([...selected, ...visible.map(r => r.id)])}>
            Select page
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => select([])}>
            Clear ({selected.length})
          </button>
          <select
            aria-label="Bulk action"
            className="input"
            value={action.kind}
            onChange={e =>
              change(
                e.target.value === 'tag'
                  ? { kind: 'tag', tag: '' }
                  : e.target.value === 'assign'
                    ? { kind: 'assign', ownerId: null }
                    : { kind: 'status', status: status[0] },
              )
            }
          >
            <option value="tag">Add tag</option>
            <option value="assign">Change owner</option>
            <option value="status">Set status</option>
          </select>
          {action.kind === 'tag' ? (
            <input
              aria-label="Tag"
              placeholder="Tag"
              className="input"
              maxLength={50}
              value={action.tag}
              onChange={e => change({ ...action, tag: e.target.value })}
            />
          ) : action.kind === 'assign' ? (
            <select
              className="input"
              aria-label="New owner"
              value={action.ownerId ?? ''}
              onChange={e => change({ ...action, ownerId: e.target.value || null })}
            >
              <option value="">Unassigned</option>
              {data.people
                .filter(u => u[entity])
                .map(u => (
                  <option value={u.id} key={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          ) : (
            <select
              className="input"
              aria-label="New status"
              value={action.status}
              onChange={e => change({ ...action, status: e.target.value as typeof action.status })}
            >
              {status.map(s => (
                <option key={s}>{s}</option>
              ))}
            </select>
          )}
          <button
            className="btn btn-secondary btn-sm"
            disabled={!selected.length || selected.length > 200 || bulk.isPending || (action.kind === 'tag' && !action.tag.trim())}
            onClick={() => run(false)}
          >
            Preview changes
          </button>
          {selected.length > 200 && <span>Select up to 200 records.</span>}
          {ready > 0 && (
            <button className="btn btn-primary btn-sm" disabled={bulk.isPending} onClick={() => run(true)}>
              Apply to {ready}
            </button>
          )}
        </div>
      )}
      {bulk.data && (
        <div className="sales-results" role="status">
          {bulk.data.results.map(r => (
            <p key={r.id}>
              {r.name} · {r.result}
              {r.result === 'ready' && (
                <span>
                  {' '}
                  ·{' '}
                  {action.kind === 'tag'
                    ? 'Add ' + action.tag + ' to ' + (r.previous || 'untagged record')
                    : action.kind === 'assign'
                      ? ownerName(r.previous) + ' → ' + ownerName(action.ownerId)
                      : r.previous + ' → ' + action.status}
                </span>
              )}
            </p>
          ))}
        </div>
      )}
      {visible.length ? (
        <RecordTable
          table={table}
          rows={visible}
          cells={{
            name: r => (
              <div className="sales-row">
                {canEdit && (
                  <input
                    type="checkbox"
                    aria-label={'Select ' + r.name}
                    checked={selected.includes(r.id)}
                    onChange={e => select(e.target.checked ? [...selected, r.id] : selected.filter(id => id !== r.id))}
                  />
                )}
                <a href={(leads ? '/leads?id=' : '/customers/') + r.id}>{r.name}</a>
              </div>
            ),
            email: r => r.email || '—',
            phone: r => r.phone || '—',
            status: r => r.status,
            owner: r => r.owner,
            tags: r => r.tags || '—',
            createdAt: r => r.createdAt.slice(0, 10),
          }}
        />
      ) : (
        <p role="status">No records on this page. Check your filters or page.</p>
      )}
      <div className="sales-row">
        <button className="btn btn-secondary btn-sm" onClick={() => setPage(page - 1)} disabled={page === 1}>
          Previous
        </button>{' '}
        Page {page} · {rows.length} records{' '}
        <button className="btn btn-secondary btn-sm" disabled={page * 20 >= rows.length} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </div>
    </section>
  );
}

export function DuplicateHint({ identity }: { identity: Pick<CustomerDto, 'companyName' | 'email' | 'phone' | 'taxId'> }) {
  const { can } = useAuth();
  const { data } = useCustomers({ enabled: can('customers:read') });
  const matches = data?.customers.filter(c => duplicateFields(c, identity).length).slice(0, 5);
  if (!matches?.length) return null;
  return (
    <aside className="sales panel" role="status">
      <strong>Possible existing customers</strong>
      {matches.map(c => (
        <a href={'/customers/' + c.id} target="_blank" rel="noreferrer" key={c.id}>
          {c.companyName} · {duplicateFields(c, identity).join(', ')}
        </a>
      ))}
    </aside>
  );
}

const editable = ['companyName', 'email', 'phone', 'website', 'taxId'] as const;
export function MergeReviewPanel({ survivor }: { survivor: CustomerDto }) {
  const { data } = useCustomers();
  const overview = useOverview();
  const [id, setId] = useState('');
  const [fields, setFields] = useState<string[]>([]);
  const save = useSalesAction<MergeReview>();
  const matches = data?.customers.filter(c => c.id !== survivor.id && duplicateFields(c, survivor).length) ?? [];
  const other = matches.find(c => c.id === id);
  const aliases = overview.data?.aliases.filter(a => a.survivorId === survivor.id);
  function review(preview?: string) {
    save.mutate({ path: 'merge', preview: !preview, body: { survivorId: survivor.id, duplicateId: id, fields, preview } });
  }
  return (
    <section className="sales panel">
      <h3>Duplicate review</h3>
      {aliases?.map(a => (
        <p key={a.duplicateId}>
          Merged {a.aliases.join(' · ')} by {overview.data?.people.find(u => u.id === a.actorId)?.name ?? 'Former staff'} on {a.at.slice(0, 10)}
        </p>
      ))}
      {!matches.length ? (
        <p>No matching customers.</p>
      ) : (
        <label>
          Keep {survivor.companyName} and review
          <select
            className="input"
            value={id}
            onChange={e => {
              setId(e.target.value);
              setFields([]);
              save.reset();
            }}
          >
            <option value="">Choose a possible duplicate</option>
            {matches.map(c => (
              <option value={c.id} key={c.id}>
                {c.companyName} · {c.email} · {duplicateFields(c, survivor).join(', ')}
              </option>
            ))}
          </select>
        </label>
      )}
      {other && (
        <>
          <p>
            The duplicate becomes an inactive alias. Its activities and independent deals move to the surviving customer. Choose which profile values to copy.
            Contacts, documents and financial records require separate review.
          </p>
          <div className="sales-results">
            <table>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Keep</th>
                  <th>Copy from duplicate</th>
                </tr>
              </thead>
              <tbody>
                {editable.map(k => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td>{survivor[k] || '—'}</td>
                    <td>
                      <label className="sales-check">
                        <input
                          type="checkbox"
                          aria-label={'Copy ' + k}
                          disabled={!other[k] || other[k] === survivor[k]}
                          checked={fields.includes(k)}
                          onChange={e => {
                            save.reset();
                            setFields(e.target.checked ? [...fields, k] : fields.filter(x => x !== k));
                          }}
                        />
                        {other[k] || '—'}
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <button className="btn btn-secondary btn-sm" disabled={save.isPending} onClick={() => review()}>
              Preview merge
            </button>
          </div>
          {save.data && !save.data.merged && (
            <>
              <p>
                {Object.entries(save.data.counts)
                  .map(([k, v]) => k + ' ' + v)
                  .join(' · ')}
              </p>
              {save.data.blockers.length ? (
                <p role="alert">{save.data.blockers.join(' · ')}</p>
              ) : (
                <button className="btn btn-primary btn-sm" disabled={save.isPending} onClick={() => review(save.data?.preview)}>
                  Confirm merge into {survivor.companyName}
                </button>
              )}
            </>
          )}
        </>
      )}
      {save.data?.merged && <p role="status">Customers merged.</p>}
    </section>
  );
}
