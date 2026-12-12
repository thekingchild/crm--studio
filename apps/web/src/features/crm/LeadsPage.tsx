import { Activities } from './Activities.js';
import { Forecast, Opportunities } from './Opportunities.js';
import { LeadTools, PipelineEditor, Routing } from './PipelineTools.js';
import { SalesList } from './SalesLists.js';
import { useSalesPreference } from './useSales.js';
import { ArrowRightCircle, CheckCircle2, Code2, Copy, Plus, TrendingUp, X } from 'lucide-react';
import { useState, type DragEvent, type FormEvent } from 'react';
import { CURRENCY_META, formatMoney, toMinorUnits, type LeadDto } from '@crm-studio/shared';
import { InternationalPhoneInput } from '../../components/PhoneInput.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCrmMutations, useLeadsPipeline } from './useCrm.js';

function formatLeadValue(leads: LeadDto[], defaultCurrency: string): string {
  const totals = new Map<string, number>();
  for (const lead of leads) totals.set(lead.currency, (totals.get(lead.currency) ?? 0) + lead.valueMinor);
  return [...totals].map(([currency, minor]) => `${formatMoney(minor, currency)} ${currency}`).join(' · ') || formatMoney(0, defaultCurrency);
}

export function LeadsPage({
  defaultCurrency,
  onOpenCustomer,
  onOpenProject,
  initialLeadId,
}: {
  defaultCurrency: string;
  onOpenCustomer: (id: string) => void;
  onOpenProject: (id: string) => void;
  initialLeadId?: string;
}) {
  const { can } = useAuth();
  const { toast } = useToast();
  const pipeQuery = useLeadsPipeline();
  const preference = useSalesPreference('pipeline');
  const [pipelineId, setPipelineId] = useState(() => preference.read());
  const [tool, setTool] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  function selectPipeline(id: string) {
    preference.save(id);
    setPipelineId(id);
    setUnassigned(false);
    setSelectedLead(null);
    setLStageId('');
    setTool('');
  }
  const mut = useCrmMutations();

  const [view, setView] = useState<'kanban' | 'table'>(() => (window.matchMedia('(max-width: 700px)').matches ? 'table' : 'kanban'));
  const [dragLeadId, setDragLeadId] = useState<string | null>(null);
  const [overStageId, setOverStageId] = useState<string | null>(null);
  const [selectedLeadId, setSelectedLead] = useState<string | null>(initialLeadId ?? null);
  const [showNewLead, setShowNewLead] = useState(false);
  const [showWebForms, setShowWebForms] = useState(false);

  // New lead form
  const [lName, setLName] = useState('');
  const [lCompany, setLCompany] = useState('');
  const [lEmail, setLEmail] = useState('');
  const [lPhone, setLPhone] = useState('');
  const [lValue, setLValue] = useState('');
  const [lCurrency, setLCurrency] = useState(defaultCurrency || 'NGN');
  const [lStageId, setLStageId] = useState('');
  const [lSourceId, setLSourceId] = useState('');
  const [lNotes, setLNotes] = useState('');

  // Convert options
  const [createProjOnConvert, setCreateProjOnConvert] = useState(true);
  const [convertProjName, setConvertProjName] = useState('');

  // Web-to-Lead form
  const [wfName, setWfName] = useState('');
  const [wfSuccess, setWfSuccess] = useState('Thank you! Our team will reach out shortly.');

  if (pipeQuery.isLoading || !pipeQuery.data) {
    return (
      <div className="page">
        {pipeQuery.isError ? (
          <div className="panel panel-b record-labels" role="alert">
            Couldn't load the sales pipeline.{' '}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void pipeQuery.refetch()}>
              Retry
            </button>
          </div>
        ) : (
          <span className="muted" role="status">
            Loading sales pipeline…
          </span>
        )}
      </div>
    );
  }

  const boot = pipeQuery.data;
  const { sources, pipelines } = boot;
  const chosen = boot.leads.find(l => l.id === selectedLeadId)?.pipelineId ?? pipelineId;
  const pipeline = pipelines.find(p => p.id === chosen) ?? pipelines.find(p => p.id === boot.pipeline.id)!;
  const stages = boot.stages.filter(s => s.pipelineId === pipeline.id);
  const pipelineLeads = boot.leads.filter(l => l.pipelineId === pipeline.id);
  const leads = unassigned && !tool ? pipelineLeads.filter(l => !l.assignedToId) : pipelineLeads;
  const forms = boot.forms.filter(f => f.pipelineId === pipeline.id);
  const firstOpen = stages.find(s => !s.isWon && !s.isLost) ?? stages[0];
  const activeStageId = lStageId || firstOpen?.id || '';
  const openPipelineValue = formatLeadValue(
    leads.filter(l => l.status === 'open' && !l.convertedCustomerId),
    defaultCurrency,
  );

  function onDropStage(e: DragEvent, targetStageId: string) {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain') || dragLeadId;
    setDragLeadId(null);
    setOverStageId(null);
    if (!id) return;
    const lead = leads.find(x => x.id === id);
    if (can('leads:write') && !mut.updateLead.isPending && lead && lead.stageId !== targetStageId) {
      mut.updateLead.mutate({ id, patch: { stageId: targetStageId } });
    }
  }

  function submitLead(e: FormEvent) {
    e.preventDefault();
    if (!lName.trim() || !activeStageId) return;
    const valMajor = Number(lValue) || 0;
    mut.createLead.mutate(
      {
        pipelineId: pipeline.id,
        stageId: activeStageId,
        sourceId: lSourceId || null,
        name: lName.trim(),
        company: lCompany.trim(),
        email: lEmail.trim(),
        phone: lPhone.trim(),
        whatsappPhone: lPhone.trim(),
        valueMinor: toMinorUnits(valMajor, lCurrency),
        currency: lCurrency,
        notes: lNotes,
      },
      {
        onSuccess: () => {
          setShowNewLead(false);
          setLName('');
          setLCompany('');
          setLEmail('');
          setLPhone('');
          setLValue('');
          setLNotes('');
        },
      },
    );
  }

  function submitWebForm(e: FormEvent) {
    e.preventDefault();
    if (!wfName.trim() || !firstOpen) return;
    mut.createWebForm.mutate(
      {
        name: wfName.trim(),
        pipelineId: pipeline.id,
        defaultStageId: firstOpen.id,
        defaultSourceId: sources.find(s => s.name === 'Website')?.id ?? null,
        successMessage: wfSuccess,
      },
      {
        onSuccess: () => {
          setWfName('');
        },
      },
    );
  }

  const liveSelected = pipelineLeads.find(lead => lead.id === selectedLeadId);

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{pipeline.name}</h1>
          <p>
            {leads.length} leads · Open pipeline value: <strong>{openPipelineValue}</strong>
          </p>
        </div>
        <div className="acts">
          <div className="seg">
            <button
              type="button"
              className={view === 'kanban' ? 'on' : ''}
              onClick={() => {
                setTool('');
                setView('kanban');
              }}
            >
              Kanban
            </button>
            <button
              type="button"
              className={view === 'table' ? 'on' : ''}
              onClick={() => {
                setTool('');
                setView('table');
              }}
            >
              Table
            </button>
          </div>
          {can('leads:write') && !pipeline.archived && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowWebForms(true)}>
                <Code2 size={14} /> Web-to-Lead ({forms.length})
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNewLead(true)}>
                <Plus size={14} /> New lead
              </button>
            </>
          )}
        </div>
      </div>

      <nav className="sales-nav" aria-label="Sales tools">
        <select className="input" aria-label="Sales pipeline" value={pipeline.id} onChange={e => selectPipeline(e.target.value)}>
          {pipelines.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.archived ? ' (archived)' : ''}
            </option>
          ))}
        </select>
        {!tool && (
          <button
            className={'btn btn-sm ' + (unassigned ? 'btn-primary' : 'btn-secondary')}
            aria-pressed={unassigned}
            onClick={() => setUnassigned(!unassigned)}
          >
            Unassigned leads ({pipelineLeads.filter(l => !l.assignedToId).length})
          </button>
        )}
        {[
          'Board',
          'Follow-ups',
          'Forecast',
          'Saved views',
          ...(can('leads:write') ? ['Pipelines'] : []),
          ...(can('workspace:manage') && can('leads:write') ? ['Routing'] : []),
        ].map(name => (
          <button
            key={name}
            className={'btn btn-sm ' + ((tool || 'Board') === name ? 'btn-primary' : 'btn-secondary')}
            onClick={() => setTool(name === 'Board' ? '' : name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {tool === 'Follow-ups' ? (
        <Activities />
      ) : tool === 'Saved views' ? (
        <SalesList leads={leads} key={pipeline.id} />
      ) : tool === 'Pipelines' ? (
        <PipelineEditor key={pipeline.id} boot={boot} pipeline={pipeline} select={selectPipeline} />
      ) : tool === 'Routing' ? (
        <Routing boot={boot} />
      ) : tool === 'Forecast' ? (
        <Forecast boot={boot} defaultCurrency={defaultCurrency} />
      ) : view === 'kanban' ? (
        <div className="board-wrap">
          <div className="board">
            {stages.map(stage => {
              const stageLeads = leads.filter(l => l.stageId === stage.id);
              return (
                <section
                  key={stage.id}
                  className={`bcol ${overStageId === stage.id ? 'drop-over' : ''}`}
                  onDragOver={e => {
                    e.preventDefault();
                    setOverStageId(stage.id);
                  }}
                  onDragLeave={() => setOverStageId(null)}
                  onDrop={e => onDropStage(e, stage.id)}
                >
                  <div className="bcol-h" style={{ flexWrap: 'wrap' }}>
                    <span className="sdot" style={{ background: stage.color, width: 8, height: 8 }} />
                    <span className="bcol-t">{stage.name}</span>
                    <span className="ct">{stageLeads.length}</span>
                    <span className="sp" />
                    <span className="faint" style={{ fontSize: 11 }}>
                      {stage.probability}%
                    </span>
                    <div style={{ width: '100%', fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>{formatLeadValue(stageLeads, defaultCurrency)}</div>
                  </div>
                  <div className="bcol-b">
                    {stageLeads.map(lead => (
                      <article
                        key={lead.id}
                        className="card"
                        draggable={can('leads:write') && !pipeline.archived && !lead.convertedCustomerId && !mut.updateLead.isPending}
                        onDragStart={e => {
                          setDragLeadId(lead.id);
                          e.dataTransfer.setData('text/plain', lead.id);
                        }}
                        onDragEnd={() => {
                          setDragLeadId(null);
                          setOverStageId(null);
                        }}
                        onClick={() => {
                          setSelectedLead(lead.id);
                          setConvertProjName(`${lead.company || lead.name} Onboarding`);
                        }}
                      >
                        <div className="row" style={{ marginBottom: 4 }}>
                          <button type="button" className="link" style={{ fontSize: 13.5, fontWeight: 600 }}>
                            {lead.name}
                          </button>
                          <span className="sp" />
                          {lead.convertedCustomerId && <CheckCircle2 size={13} style={{ color: 'var(--green)' }} />}
                        </div>
                        {lead.company && (
                          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                            {lead.company}
                          </div>
                        )}
                        <div className="cfoot">
                          <strong>{formatMoney(lead.valueMinor, lead.currency)}</strong>
                          <span className="sp" />
                          {lead.email && (
                            <span className="faint trunc" style={{ maxWidth: 120, fontSize: 11 }}>
                              {lead.email}
                            </span>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        <div style={{ padding: '0 var(--gutter) 28px' }}>
          {leads.length === 0 ? (
            <section className="panel">
              <EmptyState icon={<TrendingUp size={20} />} title="No leads yet" text="Add leads manually or embed a Web-to-Lead capture form." />
            </section>
          ) : (
            <div className="panel" style={{ overflowX: 'auto' }}>
              <table className="perm-t responsive-record-table" role="table" style={{ minWidth: 740 }}>
                <thead>
                  <tr role="row">
                    <th style={{ paddingLeft: 14, textAlign: 'left' }}>Lead</th>
                    <th style={{ textAlign: 'left' }}>Company</th>
                    <th style={{ textAlign: 'left' }}>Stage</th>
                    <th style={{ textAlign: 'right' }}>Deal Value</th>
                    <th style={{ textAlign: 'left' }}>Status</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {leads.map(l => (
                    <tr role="row" key={l.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedLead(l.id)}>
                      <td className="record-table-title" role="cell" style={{ paddingLeft: 14, textAlign: 'left', fontWeight: 500 }}>
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setSelectedLead(l.id);
                            setConvertProjName(`${l.company || l.name} Onboarding`);
                          }}
                        >
                          {l.name}
                        </button>
                      </td>
                      <td data-label="Company" role="cell" style={{ textAlign: 'left' }} className="muted">
                        {l.company || '—'}
                      </td>
                      <td data-label="Stage" role="cell" style={{ textAlign: 'left' }}>
                        {stages.find(s => s.id === l.stageId)?.name ?? '—'}
                      </td>
                      <td data-label="Deal value" role="cell" style={{ textAlign: 'right', fontWeight: 500 }}>
                        {formatMoney(l.valueMinor, l.currency)}
                      </td>
                      <td data-label="Status" role="cell" style={{ textAlign: 'left' }}>
                        <span className={`badge ${l.status === 'won' ? 'green' : l.status === 'lost' ? 'gray' : ''}`}>{l.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {liveSelected && (
        <div id="layer">
          <div className="drawer-scrim" onClick={() => setSelectedLead(null)} />
          <aside className="drawer fx-drawer" role="dialog" aria-label={`Lead ${liveSelected.name}`}>
            <div className="drawer-h">
              <span className="badge">{liveSelected.status}</span>
              <strong>{liveSelected.name}</strong>
              <span className="sp" />
              <button type="button" className="ibtn ibtn-sm" onClick={() => setSelectedLead(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="drawer-b col" style={{ gap: 16, padding: '18px 22px', overflowY: 'auto' }}>
              <div>
                <h2 style={{ margin: '0 0 4px' }}>{liveSelected.company || liveSelected.name}</h2>
                <span className="muted">
                  {liveSelected.email || 'No email'} {liveSelected.phone ? `· ${liveSelected.phone}` : ''}
                </span>
              </div>

              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label" htmlFor="lead-pipeline-stage">
                    Pipeline stage
                  </label>
                  <select
                    className="input"
                    id="lead-pipeline-stage"
                    disabled={pipeline.archived || !!liveSelected.convertedCustomerId || !can('leads:write') || mut.updateLead.isPending}
                    value={liveSelected.stageId}
                    onChange={e => mut.updateLead.mutate({ id: liveSelected.id, patch: { stageId: e.target.value } })}
                  >
                    {stages.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.probability}%)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Deal value</label>
                  <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--surface-2)', fontWeight: 600 }}>
                    {formatMoney(liveSelected.valueMinor, liveSelected.currency)}
                  </div>
                </div>
              </div>

              <LeadTools key={liveSelected.id} lead={liveSelected} boot={boot} select={selectPipeline} editable={can('leads:write') && !pipeline.archived} />
              <Activities key={'activity' + liveSelected.id} leadId={liveSelected.id} />
              <Opportunities key={'deals' + liveSelected.id} leadId={liveSelected.id} defaultCurrency={liveSelected.currency} />
              {liveSelected.notes && (
                <div className="field">
                  <label className="label">Notes</label>
                  <p style={{ margin: 0, color: 'var(--text-2)' }}>{liveSelected.notes}</p>
                </div>
              )}

              <div className="panel" style={{ padding: 14 }}>
                {liveSelected.convertedCustomerId ? (
                  <div className="col" style={{ gap: 10 }}>
                    <div className="row" style={{ gap: 6, color: 'var(--green)' }}>
                      <CheckCircle2 size={16} />
                      <strong>Converted to Customer</strong>
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          onOpenCustomer(liveSelected.convertedCustomerId!);
                          setSelectedLead(null);
                        }}
                      >
                        Open Customer 360°
                      </button>
                      {liveSelected.convertedProjectId && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            onOpenProject(liveSelected.convertedProjectId!);
                            setSelectedLead(null);
                          }}
                        >
                          Open Project
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="col" style={{ gap: 10 }}>
                    <strong>1-Click Lead Conversion</strong>
                    <label className="row" style={{ gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={createProjOnConvert} onChange={e => setCreateProjOnConvert(e.target.checked)} />
                      Also create a linked Project
                    </label>
                    {createProjOnConvert && (
                      <input className="input" value={convertProjName} onChange={e => setConvertProjName(e.target.value)} placeholder="Project name" />
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={mut.convertLead.isPending}
                      onClick={() =>
                        mut.convertLead.mutate({
                          id: liveSelected.id,
                          createProject: createProjOnConvert,
                          projectName: convertProjName,
                        })
                      }
                    >
                      <ArrowRightCircle size={15} /> Convert to Customer {createProjOnConvert ? '+ Project' : ''}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {showNewLead && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNewLead(false)} />
          <form className="modal fx-modal" onSubmit={submitLead}>
            <div className="modal-h">
              <h2>New lead</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewLead(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Contact name</label>
                  <input className="input" value={lName} onChange={e => setLName(e.target.value)} placeholder="Amaka Bello" required autoFocus />
                </div>
                <div className="field">
                  <label className="label">Company</label>
                  <input className="input" value={lCompany} onChange={e => setLCompany(e.target.value)} placeholder="Lagos Retail Hub" />
                </div>
                <div className="field">
                  <label className="label">Email</label>
                  <input type="email" className="input" value={lEmail} onChange={e => setLEmail(e.target.value)} />
                </div>
                <div className="field">
                  <label className="label">Phone / WhatsApp (E.164)</label>
                  <InternationalPhoneInput value={lPhone} onChange={setLPhone} whatsappHint />
                </div>
                <div className="field">
                  <label className="label">Deal value</label>
                  <input type="number" step="0.01" className="input" value={lValue} onChange={e => setLValue(e.target.value)} placeholder="1500000" />
                </div>
                <div className="field">
                  <label className="label">Currency</label>
                  <select className="input" value={lCurrency} onChange={e => setLCurrency(e.target.value)}>
                    {Object.keys(CURRENCY_META).map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Stage</label>
                  <select className="input" value={activeStageId} onChange={e => setLStageId(e.target.value)}>
                    {stages.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="label">Source</label>
                  <select className="input" value={lSourceId} onChange={e => setLSourceId(e.target.value)}>
                    <option value="">Select source</option>
                    {sources.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label className="label">Notes</label>
                <textarea className="input" rows={3} value={lNotes} onChange={e => setLNotes(e.target.value)} style={{ height: 'auto', padding: 8 }} />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNewLead(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={!lName.trim()}>
                Create lead
              </button>
            </div>
          </form>
        </div>
      )}

      {showWebForms && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowWebForms(false)} />
          <div className="modal fx-modal">
            <div className="modal-h">
              <h2>Web-to-Lead Capture Forms</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowWebForms(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 14 }}>
              <form onSubmit={submitWebForm} className="col" style={{ gap: 8 }}>
                <input
                  className="input"
                  placeholder="Form name (e.g. Website Quote Request)"
                  value={wfName}
                  onChange={e => setWfName(e.target.value)}
                  required
                />
                <input className="input" placeholder="Success message" value={wfSuccess} onChange={e => setWfSuccess(e.target.value)} />
                <button type="submit" className="btn btn-primary btn-sm" style={{ alignSelf: 'flex-start' }}>
                  <Plus size={13} /> Generate capture endpoint
                </button>
              </form>
              <div className="col" style={{ gap: 8 }}>
                {forms.map(f => {
                  const endpoint = `${window.location.origin}/api/v1/public/forms/${f.publicToken}/submit`;
                  return (
                    <div key={f.id} className="panel" style={{ padding: 10 }}>
                      <div className="row" style={{ marginBottom: 6 }}>
                        <strong>{f.name}</strong>
                        <span className="sp" />
                        <span className="badge">{f.submissionCount} submissions</span>
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        <code className="trunc grow" style={{ fontSize: 11.5, padding: '4px 6px', background: 'var(--surface-2)', borderRadius: 4 }}>
                          POST {endpoint}
                        </code>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(endpoint);
                            toast('Endpoint URL copied');
                          }}
                        >
                          <Copy size={12} /> Copy
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowWebForms(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
