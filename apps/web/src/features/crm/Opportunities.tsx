import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  stageDurations,
  CURRENCY_META,
  forecast,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type Opportunity,
  type SalesTarget,
  type ProposalDto,
} from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useWorkspaceBootstrap } from '../pm/useWorkspace.js';
import { useLeadsPipeline, type PipelineResponse } from './useCrm.js';
import { useOverview, useSalesAction } from './useSales.js';
import { useLocale } from '../../components/Localization.js';

const currencies = Object.keys(CURRENCY_META).map(c => <option key={c}>{c}</option>);
const today = new Date().toISOString().slice(0, 10);
export function Opportunities({ leadId, customerId, defaultCurrency }: { leadId?: string; customerId?: string; defaultCurrency: string }) {
  const { session, can } = useAuth();
  const { data } = useOverview();
  const { data: boot } = useLeadsPipeline(can('leads:read'));
  const save = useSalesAction();
  const [create, setCreate] = useState(false);
  const [currency, setCurrency] = useState(defaultCurrency);
  const linkId = customerId ?? boot?.leads.find(l => l.id === leadId)?.convertedCustomerId;
  const projects = useWorkspaceBootstrap(!!(create && !data?.access && linkId && can('projects:read')));
  const proposals = useQuery({
    queryKey: ['sales', 'proposals', session?.user.id, linkId],
    enabled: !!(create && !data?.access && linkId && can('proposals:read')),
    queryFn: () => apiFetch<{ proposals: ProposalDto[] }>('/api/v1/proposals?customerId=' + linkId),
  });
  if (!boot || !data || !can('leads:read')) return null;
  const leads = new Set(boot.leads.filter(l => l.convertedCustomerId === customerId).map(l => l.id));
  const deals = data.deals.filter(d => (leadId ? d.leadId === leadId : d.customerId === customerId || (d.leadId && leads.has(d.leadId))));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    const body = {
      name: values.get('name'),
      leadId: leadId ?? null,
      customerId: customerId ?? null,
      currency,
      valueMinor: toMinorUnits(Number(values.get('amount')), currency),
      stageId: values.get('stage'),
      ownerId: values.get('owner'),
      expectedClose: values.get('close'),
      proposalId: values.get('proposal') || null,
      projectId: values.get('project') || null,
    };
    save.mutate({ path: 'deals', body }, { onSuccess: () => setCreate(false) });
  }
  return (
    <section className="sales panel">
      <div className="sales-row sales-split">
        <h3>Opportunities ({deals.length})</h3>
        {!data.access?.fields.valueMinor && can('leads:write') && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCreate(!create)}>
            {create ? 'Cancel' : 'New opportunity'}
          </button>
        )}
      </div>
      {create && (
        <form className="sales sales-item" onSubmit={submit}>
          <label>
            Opportunity name
            <input className="input" name="name" required maxLength={140} />
          </label>
          <div className="sales-grid">
            <label>
              Expected close
              <input type="date" className="input" name="close" defaultValue={today} required />
            </label>
            <label>
              Owner
              <select name="owner" className="input" defaultValue={session?.user.id} required>
                {data.people
                  .filter(u => u.leads && (can('workspace:manage') || u.id === session?.user.id))
                  .map(u => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Pipeline and stage
              <select className="input" name="stage" defaultValue={boot.leads.find(l => l.id === leadId)?.stageId} required>
                {boot.pipelines
                  .filter(p => !p.archived)
                  .map(p => (
                    <optgroup key={p.id} label={p.name}>
                      {boot.stages
                        .filter(s => s.pipelineId === p.id && !s.isWon && !s.isLost)
                        .map(s => (
                          <option key={s.id} value={s.id}>
                            {p.name} · {s.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
              </select>
            </label>
            <label>
              Currency
              <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                {currencies}
              </select>
            </label>
            <label>
              Opportunity value
              <input className="input" name="amount" type="number" min={0} step="any" required />
            </label>
            {!data.access && linkId && can('projects:read') && (
              <label>
                Project
                <select className="input" name="project">
                  <option value="">None</option>
                  {projects.data?.projects
                    .filter(p => p.customerId === linkId && (!p.isPrivate || p.memberIds.includes(session!.user.id)))
                    .map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {!data.access && linkId && can('proposals:read') && (
              <label>
                Proposal
                <select className="input" name="proposal">
                  <option value="">None</option>
                  {proposals.data?.proposals.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.proposalNumber} · {p.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <button disabled={save.isPending} className="btn btn-primary btn-sm">
            Create opportunity
          </button>
        </form>
      )}
      {deals.map(d => (
        <Deal key={d.id + ':' + d.version} deal={d} boot={boot} />
      ))}
    </section>
  );
}

export function OpportunityPage({ id }: { id: string }) {
  const { t } = useLocale();
  const overview = useOverview(true);
  const pipeline = useLeadsPipeline();
  const deal = overview.data?.deals.find(item => item.id === id);
  if (overview.isFetching || pipeline.isFetching) return <p role="status">{t('Loading opportunity…')}</p>;
  if (overview.isError || pipeline.isError || !deal || !pipeline.data) {
    return (
      <p className="page" role="alert">
        {t('This opportunity is unavailable.')}
      </p>
    );
  }
  return (
    <div className="page">
      <h1>{t('Opportunity')}</h1>
      <section className="panel sales">
        <Deal key={deal.id + ':' + deal.version} deal={deal} boot={pipeline.data} />
      </section>
    </div>
  );
}

function Deal({ deal: d, boot }: { deal: Opportunity; boot: PipelineResponse }) {
  const { can } = useAuth();
  const { data } = useOverview();
  const save = useSalesAction();
  const stages = boot.stages.filter(s => s.pipelineId === d.pipelineId);
  const [stageId, setStage] = useState(d.closedAt ? (stages.find(s => !s.isWon && !s.isLost)?.id ?? '') : d.stageId);
  const [reason, setReason] = useState('');
  const stage = stages.find(s => s.id === stageId);
  const action = d.closedAt ? 'reopen' : stage?.isWon ? 'win' : stage?.isLost ? 'lose' : d.status === 'new' ? 'qualify' : 'advance';
  return (
    <article className="sales sales-item" id={'deal-' + d.id}>
      <div>
        <strong>
          {d.name} · {d.valueMinor == null ? 'Value hidden' : formatMoney(d.valueMinor, d.currency) + ' ' + d.currency}
        </strong>
        <div className="muted">
          {data?.people.find(p => p.id === d.ownerId)?.name} · {d.status} · {stages.find(s => s.id === d.stageId)?.name} ·{' '}
          {d.closedAt?.slice(0, 10) ?? d.expectedClose}
        </div>
        {d.lossReason}
        <details className="muted">
          <summary>Stage history</summary>
          {stageDurations(d).map((step, i) => (
            <p key={i}>
              {step.at.slice(0, 10)} · {step.name ?? stages.find(s => s.id === step.stageId)?.name ?? 'Retired stage'} · {step.days} days
            </p>
          ))}
        </details>
        <div className="sales-row">
          {d.projectId && <a href={'/projects/' + d.projectId}>Project</a>}
          {d.proposalId && <a href={'/proposals?id=' + d.proposalId}>Proposal</a>}
        </div>
      </div>
      {!(data?.access?.fields.lossReason && d.status === 'lost') && can('leads:write') && (
        <div className="sales-row">
          <select aria-label={'Next stage for ' + d.name} className="input" value={stageId} onChange={e => setStage(e.target.value)}>
            {stages
              .filter(s => (!data?.access?.fields.lossReason || !s.isLost) && (!d.closedAt || (!s.isWon && !s.isLost)))
              .map(s => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
          {action === 'lose' && (
            <input aria-label="Loss reason" placeholder="Loss reason" className="input" value={reason} onChange={e => setReason(e.target.value)} />
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={save.isPending || (action === 'lose' && !reason.trim()) || (action === 'advance' && stageId === d.stageId)}
            onClick={() =>
              save.mutate({
                path: 'deals/' + d.id,
                method: 'PATCH',
                body: { version: d.version, stageId, action, ...(action === 'lose' ? { lossReason: reason } : {}) },
              })
            }
          >
            {action[0]!.toUpperCase() + action.slice(1)}
          </button>
        </div>
      )}
    </article>
  );
}

export function Forecast({ boot, defaultCurrency }: { boot: PipelineResponse; defaultCurrency: string }) {
  const { session, can } = useAuth();
  const { data } = useOverview();
  const [ownerId, setOwner] = useState(session!.user.id);
  const [currency, setCurrency] = useState(defaultCurrency);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [period, setPeriod] = useState<SalesTarget['period']>('month');
  const [filter, setFilter] = useState('All');
  const save = useSalesAction();
  if (!data) return null;
  const start = period === 'month' ? month + '-01' : month.slice(0, 5) + String(1 + 3 * Math.floor((Number(month.slice(5)) - 1) / 3)).padStart(2, '0') + '-01';
  const target = data.targets.find(t => t.ownerId === ownerId && t.period === period && t.start === start && t.currency === currency) ?? {
    ownerId,
    period,
    start,
    currency,
    amountMinor: 0,
  };
  if (data.access?.fields.valueMinor === 'hidden') return <p>Forecast unavailable because opportunity values are hidden.</p>;
  const report = forecast(data.deals, boot.stages, target);
  const money = (n: number) => formatMoney(n, currency);
  const pct = (n: number | null) => (n === null ? '—' : (100 * n).toFixed(1) + '%');
  const metrics = [
    ['Open', money(report.open)],
    ['Weighted', money(report.weighted)],
    ['Won', money(report.won)],
    ['Lost', money(report.lost)],
    ['Win rate', pct(report.winRate)],
    ['Target reached', pct(report.attainment)],
  ] as const;
  const records = report.rows.filter(
    d =>
      filter === 'All' ||
      (filter === 'Open' || filter === 'Weighted'
        ? !d.closedAt
        : filter === 'Win rate'
          ? !!d.closedAt
          : filter === 'Lost'
            ? d.status === 'lost'
            : d.status === 'won'),
  );
  const source = (d: Opportunity) => boot.sources.find(s => s.id === d.sourceId)?.name ?? (d.leadId ? 'Unspecified' : 'Existing customer');
  return (
    <section className="sales panel">
      <h3>Sales forecast</h3>
      <div className="sales-grid">
        <label>
          Owner
          <select className="input" value={ownerId} onChange={e => setOwner(e.target.value)}>
            {data.people
              .filter(p => p.leads && (can('workspace:manage') || p.id === session!.user.id))
              .map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Period
          <select className="input" value={period} onChange={e => setPeriod(e.target.value as SalesTarget['period'])}>
            <option value="month">Monthly</option>
            <option value="quarter">Quarterly</option>
          </select>
        </label>
        <label>
          Month in period
          <input className="input" type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />
        </label>
        <label>
          Currency
          <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
            {currencies}
          </select>
        </label>
      </div>
      <p className="muted">From {start} UTC · Open deals use expected close. Won and lost deals use the closing date. Only opportunities count.</p>
      {can('workspace:manage') ? (
        <form
          key={JSON.stringify(target)}
          className="sales-row"
          onSubmit={e => {
            e.preventDefault();
            save.mutate({
              path: 'targets',
              method: 'PUT',
              body: { ...target, amountMinor: toMinorUnits(Number(new FormData(e.currentTarget).get('amount')), currency) },
            });
          }}
        >
          Target ({currency})
          <input
            aria-label="Sales target"
            className="input"
            type="number"
            min={0}
            step="any"
            name="amount"
            defaultValue={fromMinorUnits(target.amountMinor, currency)}
            required
          />
          <button className="btn btn-secondary btn-sm" disabled={save.isPending}>
            Save target
          </button>
        </form>
      ) : (
        <p>Target · {money(target.amountMinor)}</p>
      )}
      <div className="sales-grid">
        {metrics.map(([label, value]) => (
          <button key={label} className="sales-metric" aria-pressed={filter === label} onClick={() => setFilter(filter === label ? 'All' : label)}>
            {label}
            <strong>{value}</strong>
          </button>
        ))}
      </div>
      <div className="sales-row sales-split">
        <h4>
          {filter} · {records.length} deals
        </h4>
        <button className="btn btn-secondary btn-sm" onClick={() => setFilter('All')}>
          Show all
        </button>
      </div>
      <div className="sales-results">
        <table>
          <thead>
            <tr>
              {['Opportunity', 'Stage', 'Close', 'Value', 'Weighted', 'Days in stage', 'Source', 'Loss reason'].map(t => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map(d => (
              <tr key={d.id}>
                <td>
                  <a href={(d.leadId ? '/leads?id=' + d.leadId : '/customers/' + d.customerId + '?tab=activities') + '#deal-' + d.id}>{d.name}</a>
                </td>
                <td>{boot.stages.find(s => s.id === d.stageId)?.name}</td>
                <td>{d.closedAt?.slice(0, 10) ?? d.expectedClose}</td>
                <td>{money(d.valueMinor)}</td>
                <td>{d.closedAt ? '—' : money(d.weightedMinor) + ' (' + d.probability + '%)'}</td>
                <td>{d.stageDays}</td>
                <td>{source(d)}</td>
                <td>{d.lossReason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h4>Conversion by source</h4>
      {[...new Set(report.rows.map(source))].map(name => {
        const list = report.rows.filter(d => source(d) === name);
        const won = list.filter(d => d.status === 'won').length;
        return (
          <details key={name}>
            <summary>
              {name} · {won} of {list.length} won ({pct(won / list.length)})
            </summary>
            {list.map(d => (
              <p key={d.id}>
                {d.name} · {d.status}
              </p>
            ))}
          </details>
        );
      })}
    </section>
  );
}
