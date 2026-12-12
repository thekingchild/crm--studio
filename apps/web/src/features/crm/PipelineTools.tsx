import { useState } from 'react';
import { leadScore, type LeadDto, type SalesPipeline, type SalesRouting } from '@crm-studio/shared';
import { useCrmMutations, type PipelineResponse } from './useCrm.js';
import { useSalesAction, useOverview } from './useSales.js';

export function PipelineEditor({ boot, pipeline, select }: { boot: PipelineResponse; pipeline: SalesPipeline; select: (id: string) => void }) {
  const save = useSalesAction<{ id: string }>();
  const [newName, setNewName] = useState('');
  const [name, setName] = useState(pipeline.name);
  const [archived, setArchived] = useState(pipeline.archived);
  const [stages, setStages] = useState(() => boot.stages.filter(s => s.pipelineId === pipeline.id));
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const [version] = useState(pipeline.version);
  function move(i: number, n: number) {
    const list = stages.slice();
    list.splice(i + n, 0, ...list.splice(i, 1));
    setStages(list);
  }
  function patch(i: number, fields: Partial<(typeof stages)[number]>) {
    setStages(stages.map((s, index) => (i === index ? { ...s, ...fields } : s)));
  }
  return (
    <section className="sales panel">
      <h3>Sales pipelines</h3>
      <form
        className="sales-row"
        onSubmit={e => {
          e.preventDefault();
          save.mutate({ path: 'pipelines', body: { name: newName } }, { onSuccess: r => select(r.id) });
        }}
      >
        <input
          aria-label="New pipeline name"
          required
          maxLength={100}
          className="input"
          placeholder="New pipeline name"
          value={newName}
          onChange={e => setNewName(e.target.value)}
        />
        <button className="btn btn-secondary btn-sm" disabled={save.isPending}>
          Create pipeline
        </button>
      </form>
      <div className="sales-row sales-item">
        <input className="input" aria-label="Pipeline name" value={name} onChange={e => setName(e.target.value)} />
        {pipeline.id !== boot.pipeline.id && (
          <label className="sales-check">
            <input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />
            Archived
          </label>
        )}
      </div>
      <p className="muted">Keep an open, won and lost stage. Move open leads, deals and active forms before archiving.</p>
      {stages.map((s, i) => (
        <div className="sales-row" key={s.id}>
          <input type="color" aria-label={'Color for ' + s.name} value={s.color} onChange={e => patch(i, { color: e.target.value })} />
          <input className="input" aria-label={'Stage ' + (i + 1)} value={s.name} onChange={e => patch(i, { name: e.target.value })} />
          <select
            className="input"
            aria-label={'Outcome for ' + s.name}
            value={s.isWon ? 'won' : s.isLost ? 'lost' : 'open'}
            onChange={e => patch(i, { isWon: e.target.value === 'won', isLost: e.target.value === 'lost' })}
          >
            <option value="open">Open</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
          </select>
          <input
            aria-label={'Probability for ' + s.name}
            type="number"
            min={0}
            max={100}
            className="input"
            style={{ maxWidth: 84 }}
            disabled={s.isWon || s.isLost}
            value={s.isWon ? 100 : s.isLost ? 0 : s.probability}
            onChange={e => patch(i, { probability: Number(e.target.value) })}
          />
          %
          <button aria-label={'Move ' + s.name + ' up'} className="btn btn-secondary btn-sm" disabled={!i} onClick={() => move(i, -1)}>
            ↑
          </button>
          <button aria-label={'Move ' + s.name + ' down'} className="btn btn-secondary btn-sm" disabled={i === stages.length - 1} onClick={() => move(i, 1)}>
            ↓
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => setStages(stages.filter(x => x.id !== s.id))}>
            Retire
          </button>
        </div>
      ))}
      {boot.stages
        .filter(s => s.pipelineId === pipeline.id && !stages.some(x => x.id === s.id))
        .map(s => (
          <label key={s.id}>
            Move {s.name} records and forms to
            <select className="input" value={replacements[s.id] ?? ''} onChange={e => setReplacements({ ...replacements, [s.id]: e.target.value })}>
              <option value="">Choose a replacement</option>
              {stages
                .filter(x => !x.id.startsWith('new-'))
                .map(x => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </select>
          </label>
        ))}
      <div className="sales-row">
        <button
          className="btn btn-secondary btn-sm"
          onClick={() =>
            setStages([
              ...stages,
              {
                id: 'new-' + crypto.randomUUID(),
                name: 'New stage',
                color: '#558855',
                probability: 20,
                sortOrder: stages.length + 1,
                pipelineId: pipeline.id,
                isWon: false,
                isLost: false,
              },
            ])
          }
        >
          Add stage
        </button>
        <button
          className="btn btn-primary btn-sm"
          disabled={save.isPending}
          onClick={() =>
            save.mutate(
              {
                path: 'pipelines',
                method: 'PUT',
                body: {
                  id: pipeline.id,
                  version,
                  name,
                  archived,
                  replacements,
                  stages: stages.map(s => ({ ...s, id: s.id.startsWith('new-') ? undefined : s.id })),
                },
              },
              { onSuccess: r => select(r.id) },
            )
          }
        >
          Save pipeline
        </button>
      </div>
    </section>
  );
}

export function LeadTools({ lead, boot, select, editable }: { lead: LeadDto; boot: PipelineResponse; select: (id: string) => void; editable: boolean }) {
  const { data } = useOverview();
  const save = useSalesAction();
  const { updateLead } = useCrmMutations();
  const [stageId, setStageId] = useState('');
  const stage = boot.stages.find(s => s.id === stageId);
  if (!data) return null;
  const score = leadScore(lead, data.routing);
  const trace = data.assignments.find(r => r.leadId === lead.id);
  return (
    <section className="sales panel">
      {editable ? (
        <label>
          Lead owner
          <select
            className="input"
            value={lead.assignedToId ?? ''}
            disabled={updateLead.isPending}
            onChange={e => updateLead.mutate({ id: lead.id, patch: { assignedToId: e.target.value || null } })}
          >
            <option value="">Unassigned</option>
            {data.people
              .filter(o => o.leads)
              .map(o => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
          </select>
        </label>
      ) : (
        <h3>{data.people.find(u => u.id === lead.assignedToId)?.name ?? 'Unassigned'}</h3>
      )}
      {data.routing.enabled && (
        <p>
          Score <strong>{score.score}</strong> · {score.reasons.map(r => r.field + ' ' + r.points).join(', ') || 'No matches'}
        </p>
      )}
      {trace && (
        <p className="muted">
          Original assignment · {trace.reason} · Rule {trace.revision} · {data.people.find(u => u.id === trace.ownerId)?.name ?? 'Unassigned'}
        </p>
      )}
      {editable && !lead.convertedCustomerId && boot.pipelines.length > 1 && (
        <div className="sales-row">
          <select className="input" aria-label="Destination pipeline and stage" value={stageId} onChange={e => setStageId(e.target.value)}>
            <option value="">Select pipeline and stage</option>
            {boot.pipelines
              .filter(p => p.id !== lead.pipelineId && !p.archived)
              .map(p => (
                <optgroup key={p.id} label={p.name}>
                  {boot.stages
                    .filter(s => s.pipelineId === p.id)
                    .map(s => (
                      <option value={s.id} key={s.id}>
                        {p.name} · {s.name}
                      </option>
                    ))}
                </optgroup>
              ))}
          </select>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!stage || save.isPending}
            onClick={() =>
              stage &&
              save.mutate(
                { path: 'move', body: { id: lead.id, fromStageId: lead.stageId, pipelineId: stage.pipelineId, stageId } },
                { onSuccess: () => select(stage.pipelineId) },
              )
            }
          >
            Move lead
          </button>
        </div>
      )}
    </section>
  );
}

export function Routing({ boot }: { boot: PipelineResponse }) {
  const { data } = useOverview();
  const [edit, setEdit] = useState<SalesRouting>();
  const save = useSalesAction<{ token: string; rows: { name: string; score: number; ownerId: string | null; reason: string }[] }>();
  const [saved, setSaved] = useState(false);
  if (!data) return null;
  const rule = edit ?? data.routing;
  function update(patch: Partial<SalesRouting>) {
    save.reset();
    setSaved(false);
    setEdit({ ...rule, ...patch });
  }
  function route(index: number, patch: Partial<SalesRouting['routes'][number]>) {
    update({ routes: rule.routes.map((r, i) => (index === i ? { ...r, ...patch } : r)) });
  }
  return (
    <section className="panel sales">
      <h3>Qualification and routing</h3>
      <p className="muted">
        Add points for each populated field. New leads without a manual owner rotate among eligible staff. A source rule takes priority over the default pool.
      </p>
      <label className="sales-check">
        <input type="checkbox" checked={rule.enabled} onChange={e => update({ enabled: e.target.checked })} />
        Enable automatic assignment and scoring
      </label>
      <div className="sales-grid">
        {(Object.keys(rule.weights) as (keyof typeof rule.weights)[]).map(k => (
          <label key={k}>
            {k === 'valueMinor' ? 'Positive deal value' : k}
            <input
              className="input"
              type="number"
              min={-100}
              max={100}
              value={rule.weights[k]}
              onChange={e => update({ weights: { ...rule.weights, [k]: Number(e.target.value) } })}
            />
          </label>
        ))}
      </div>
      {rule.routes.map((r, i) => (
        <div className="sales-grid sales-item" key={i}>
          <label>
            Source
            <select className="input" value={r.sourceId ?? ''} onChange={e => route(i, { sourceId: e.target.value || null })}>
              <option value="">Default pool</option>
              {boot.sources.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Team
            <select className="input" value={r.teamId ?? ''} onChange={e => route(i, { teamId: e.target.value || null })}>
              <option value="">All teams</option>
              {data.teams.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Restrict to staff (optional)
            <select multiple className="input" value={r.members} onChange={e => route(i, { members: Array.from(e.target.selectedOptions, o => o.value) })}>
              {data.people
                .filter(p => p.leads)
                .map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </label>
          <button className="btn btn-secondary btn-sm" onClick={() => update({ routes: rule.routes.filter((_, n) => n !== i) })}>
            Remove rule
          </button>
        </div>
      ))}
      <div className="sales-row">
        <button className="btn btn-secondary btn-sm" onClick={() => update({ routes: [...rule.routes, { sourceId: null, teamId: null, members: [] }] })}>
          Add routing rule
        </button>
        <button
          className="btn btn-primary btn-sm"
          disabled={save.isPending}
          onClick={() => {
            setSaved(false);
            save.mutate({ path: 'routing', preview: true, body: { rule } });
          }}
        >
          Preview distribution
        </button>
      </div>
      {saved ? (
        <p role="status">Routing saved</p>
      ) : (
        save.data && (
          <>
            <div className="sales-results">
              <table>
                <thead>
                  <tr>
                    <th>Sample</th>
                    <th>Score</th>
                    <th>Owner</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {save.data.rows.map((r, i) => (
                    <tr key={i}>
                      <td>{r.name}</td>
                      <td>{r.score}</td>
                      <td>{data.people.find(p => p.id === r.ownerId)?.name ?? 'Unassigned'}</td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <button
                className="btn btn-primary btn-sm"
                disabled={save.isPending}
                onClick={() =>
                  save.mutate(
                    { path: 'routing', body: { rule, activate: save.data?.token } },
                    {
                      onSuccess: () => {
                        setEdit(undefined);
                        setSaved(true);
                      },
                    },
                  )
                }
              >
                Apply rules
              </button>
            </div>
          </>
        )
      )}
    </section>
  );
}
