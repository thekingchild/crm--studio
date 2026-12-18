import { ActivityButton } from '../billing/DocumentActivity.js';
import {
  AlertTriangle,
  Award,
  BellRing,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileSignature,
  LayoutTemplate,
  PenTool,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useState, useEffect, type FormEvent } from 'react';
import {
  CONTRACT_TYPES,
  CURRENCY_META,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type ContractDto,
  type ContractStatus,
  type ContractTemplateDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { ContractBlocks } from './ContractBlocks.js';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { SignaturePad } from '../../components/SignaturePad.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCustomers } from '../crm/useCrm.js';
import { useContracts, useContractTemplates, useEngagementMutations } from './useEngagement.js';

export function contractStatusBadge(status: ContractStatus) {
  const map: Record<ContractStatus, { label: string; bg: string; fg: string }> = {
    draft: { label: 'Draft', bg: 'var(--surface-2)', fg: 'var(--text-2)' },
    sent: { label: 'Sent', bg: 'rgba(59,130,196,0.14)', fg: '#2b6cb0' },
    viewed: { label: 'Viewed', bg: 'rgba(134,98,201,0.14)', fg: '#6b46c1' },
    signed: { label: 'Signed', bg: 'rgba(61,142,95,0.16)', fg: '#276749' },
    active: { label: 'Active', bg: 'rgba(35,145,138,0.16)', fg: '#1d6f6a' },
    expiring_soon: { label: 'Expiring Soon', bg: 'rgba(196,138,30,0.18)', fg: '#975a16' },
    expired: { label: 'Expired', bg: 'rgba(178,60,48,0.14)', fg: '#9b2c2c' },
    terminated: { label: 'Terminated', bg: 'rgba(107,103,96,0.18)', fg: '#4a4640' },
  };
  const m = map[status] ?? map.draft;
  return (
    <span className="badge" style={{ background: m.bg, color: m.fg, borderColor: 'transparent', fontWeight: 600 }}>
      {m.label}
    </span>
  );
}

export function ContractsPage({ data, initialId }: { data: WorkspaceBootstrapPayload; initialId?: string }) {
  const { session, can } = useAuth();
  const { toast } = useToast();
  const contractsQuery = useContracts();
  const templatesQuery = useContractTemplates();
  const customersQuery = useCustomers();
  const mut = useEngagementMutations();

  const [tab, setTab] = useState<'contracts' | 'templates'>('contracts');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Editor state
  const [editing, setEditing] = useState<ContractDto | 'new' | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [title, setTitle] = useState('');
  const [contractType, setContractType] = useState('Master Services Agreement');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [autoRenew, setAutoRenew] = useState(false);
  const [renewalNoticeDays, setRenewalNoticeDays] = useState(30);
  const [currency, setCurrency] = useState(data.workspace.defaultCurrency || 'NGN');
  const [valueMajor, setValueMajor] = useState('0');
  const [bodyHtml, setBodyHtml] = useState('');
  const [terms, setTerms] = useState('');
  const [templateId, setTemplateId] = useState<string | null>(null);

  // Countersign Modal state
  const [counterTarget, setCounterTarget] = useState<ContractDto | null>(null);
  const [csName, setCsName] = useState(session?.user.name || '');
  const [csTitle, setCsTitle] = useState(session?.user.title || 'Authorized Representative');
  const [csType, setCsType] = useState<'drawn' | 'typed'>('typed');
  const [csData, setCsData] = useState(session?.user.name || '');

  // New Template modal state
  const [showNewTpl, setShowNewTpl] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplType, setTplType] = useState('Master Services Agreement');
  const [tplBody, setTplBody] = useState('<h2>1. Scope</h2><p>Agreement between {{workspace.name}} and {{customer.company_name}}.</p>');

  // PDF/HTML preview modal state
  const [previewContract, setPreviewContract] = useState<ContractDto | null>(null);
  const linked =
    initialId && contractsQuery.isSuccess && contractsQuery.isFetchedAfterMount ? contractsQuery.data.contracts.find(c => c.id === initialId) : undefined;
  useEffect(() => {
    if (initialId) setPreviewContract(linked ?? null);
  }, [initialId, linked]);

  const customers = customersQuery.data?.customers ?? [];
  const custEmailMap = new Map(
    customers.map(c => [c.id, [c.email, ...(c.contactEmails ?? []), ...(c.contactNames ?? [])].filter(Boolean).join(' ').toLowerCase()]),
  );
  const templates = templatesQuery.data?.templates ?? [];
  const renewalAlerts = contractsQuery.data?.renewalAlerts ?? [];
  const searchLower = search.trim().toLowerCase();
  const contracts = (contractsQuery.data?.contracts ?? []).filter(
    c =>
      (!statusFilter || c.status === statusFilter) &&
      (!searchLower ||
        c.title.toLowerCase().includes(searchLower) ||
        c.contractNumber.toLowerCase().includes(searchLower) ||
        c.customerName.toLowerCase().includes(searchLower) ||
        (custEmailMap.get(c.customerId) ?? '').includes(searchLower)),
  );

  function openNewContract(fromTpl?: ContractTemplateDto) {
    setEditing('new');
    setCustomerId(customers[0]?.id ?? '');
    setTitle(fromTpl ? fromTpl.name : 'Master Services Agreement');
    setContractType(fromTpl?.contractType || 'Master Services Agreement');
    const today = new Date().toISOString().slice(0, 10);
    const nextYr = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
    setStartDate(today);
    setEndDate(nextYr);
    setAutoRenew(false);
    setRenewalNoticeDays(fromTpl?.defaultRenewalNoticeDays ?? 30);
    setCurrency(data.workspace.defaultCurrency || 'NGN');
    setValueMajor('0');
    setBodyHtml(
      fromTpl?.bodyHtml ||
        '<h2>1. Scope of Agreement</h2><p>This agreement is between <strong>{{workspace.name}}</strong> and <strong>{{customer.company_name}}</strong> effective {{contract.start_date}} through {{contract.end_date}} for a total value of {{contract.value}}.</p>',
    );
    setTerms(fromTpl?.defaultTerms || '');
    setTemplateId(fromTpl?.id ?? null);
  }

  function openEditContract(c: ContractDto) {
    setEditing(c);
    setCustomerId(c.customerId);
    setTitle(c.title);
    setContractType(c.contractType);
    setStartDate(c.startDate);
    setEndDate(c.endDate || '');
    setAutoRenew(c.autoRenew);
    setRenewalNoticeDays(c.renewalNoticeDays);
    setCurrency(c.currency);
    setValueMajor(String(fromMinorUnits(c.valueMinor, c.currency)));
    setBodyHtml(c.bodyHtml);
    setTerms(c.terms);
    setTemplateId(c.templateId);
  }

  function handleSave(sendNow = false) {
    if (!customerId || !title.trim() || !bodyHtml.trim()) {
      toast('Customer, title, and contract content are required');
      return;
    }
    const payload = {
      customerId,
      templateId,
      title: title.trim(),
      contractType,
      startDate,
      endDate: endDate || null,
      autoRenew,
      renewalNoticeDays,
      currency,
      valueMinor: toMinorUnits(Number(valueMajor) || 0, currency),
      bodyHtml,
      terms,
    };
    if (editing === 'new') {
      mut.createContract.mutate(payload, {
        onSuccess: ({ contract }) => {
          if (sendNow) mut.sendContract.mutate(contract.id);
          setEditing(null);
        },
      });
    } else if (editing) {
      mut.updateContract.mutate(
        { id: editing.id, body: payload },
        {
          onSuccess: () => {
            if (sendNow) mut.sendContract.mutate(editing.id);
            setEditing(null);
          },
        },
      );
    }
  }

  function handleCountersign(e: FormEvent) {
    e.preventDefault();
    if (!counterTarget) return;
    const finalSig = csType === 'typed' ? csData.trim() || csName.trim() : csData;
    if (!csName.trim() || !finalSig) {
      toast('Please provide your name and signature');
      return;
    }
    mut.countersignContract.mutate(
      {
        id: counterTarget.id,
        body: { signerName: csName.trim(), signerTitle: csTitle.trim(), signatureType: csType, signatureData: finalSig },
      },
      { onSuccess: () => setCounterTarget(null) },
    );
  }

  function handleCreateTemplate(e: FormEvent) {
    e.preventDefault();
    if (!tplName.trim() || !tplBody.trim()) return;
    mut.createContractTemplate.mutate(
      { name: tplName.trim(), contractType: tplType, description: '', bodyHtml: tplBody, defaultTerms: '', defaultRenewalNoticeDays: 30 },
      {
        onSuccess: () => {
          setShowNewTpl(false);
          setTplName('');
        },
      },
    );
  }

  function copySigningLink(token: string) {
    void navigator.clipboard.writeText(`${window.location.origin}/p/contract/${token}`);
    toast('Public contract signing link copied');
  }

  if (editing !== null) {
    return (
      <div className="page wide">
        <div className="ph">
          <div>
            <h1>{editing === 'new' ? 'New Contract' : `Editing ${editing.contractNumber}`}</h1>
            <p>Author legal agreements with merge fields, renewal alerts, and SHA-256 verifiable e-signatures</p>
          </div>
          <div className="acts">
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={mut.createContract.isPending || mut.updateContract.isPending}
              onClick={() => handleSave(false)}
            >
              Save draft
            </button>
            {can('contracts:send') && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={mut.createContract.isPending || mut.updateContract.isPending}
                onClick={() => handleSave(true)}
              >
                <Send size={14} /> Save &amp; Send for Signature
              </button>
            )}
          </div>
        </div>

        <div className="panel col" style={{ padding: 18, gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1.5fr 1.2fr', gap: 10 }}>
            <div className="field">
              <label className="label">Contract Title</label>
              <input className="input" value={title} onChange={e => setTitle(e.target.value)} />
            </div>
            <div className="field">
              <label className="label">Customer</label>
              <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} placeholder="Search & select customer…" />
            </div>
            <div className="field">
              <label className="label">Contract Type</label>
              <select className="input" value={contractType} onChange={e => setContractType(e.target.value)}>
                {CONTRACT_TYPES.map(t => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 10 }}>
            <div className="field">
              <label className="label">Start Date</label>
              <DatePicker value={startDate} onChange={setStartDate} />
            </div>
            <div className="field">
              <label className="label">End Date</label>
              <DatePicker value={endDate} onChange={setEndDate} presets="due" />
            </div>
            <div className="field">
              <label className="label">Currency</label>
              <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                {Object.keys(CURRENCY_META).map(code => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Contract Value</label>
              <input className="input" type="number" step="0.01" value={valueMajor} onChange={e => setValueMajor(e.target.value)} />
            </div>
            <div className="field">
              <label className="label">Renewal Alert (days before)</label>
              <input
                className="input"
                type="number"
                min={1}
                max={365}
                value={renewalNoticeDays}
                onChange={e => setRenewalNoticeDays(Math.max(1, Number(e.target.value) || 30))}
              />
            </div>
          </div>

          <label className="row" style={{ gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} />
            Auto-renew contract upon expiration unless cancelled within notice period
          </label>

          <div className="field">
            <label className="label">Contract Body (supports merge fields)</label>
            <ContractBlocks value={bodyHtml} onChange={setBodyHtml} />
          </div>

          <div className="field">
            <label className="label">Additional Terms &amp; Legal Footnotes</label>
            <textarea className="input" rows={3} value={terms} onChange={e => setTerms(e.target.value)} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page wide">
      {initialId && contractsQuery.isSuccess && contractsQuery.isFetchedAfterMount && !linked && <p role="alert">This contract is unavailable.</p>}
      <div className="ph">
        <div>
          <h1>Contracts &amp; E-Signatures</h1>
          <p>Legal agreements with merge fields, renewal alerts, public signing links, and SHA-256 audit certificate PDFs</p>
        </div>
        <div className="acts">
          <div className="row" style={{ gap: 4, background: 'var(--surface-2)', padding: 3, borderRadius: 8 }}>
            <button type="button" className={`btn btn-sm ${tab === 'contracts' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('contracts')}>
              <FileSignature size={13} /> Contracts ({contracts.length})
            </button>
            <button type="button" className={`btn btn-sm ${tab === 'templates' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('templates')}>
              <LayoutTemplate size={13} /> Templates ({templates.length})
            </button>
          </div>
          {can('contracts:write') && tab === 'contracts' && (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => mut.checkRenewals.mutate()} disabled={mut.checkRenewals.isPending}>
                <BellRing size={14} /> Check renewals
              </button>
              <button type="button" className="btn btn-primary" onClick={() => openNewContract(templates[0])}>
                <Plus size={14} /> New contract
              </button>
            </>
          )}
          {can('contracts:write') && tab === 'templates' && (
            <button type="button" className="btn btn-primary" onClick={() => setShowNewTpl(true)}>
              <Plus size={14} /> New template
            </button>
          )}
        </div>
      </div>

      {renewalAlerts.length > 0 && tab === 'contracts' && (
        <div
          className="panel row"
          style={{ padding: '12px 16px', marginBottom: 14, gap: 10, borderColor: 'var(--amber)', background: 'rgba(196,138,30,0.08)' }}
        >
          <AlertTriangle size={16} style={{ color: 'var(--amber)', flexShrink: 0 }} />
          <div className="grow" style={{ fontSize: 13 }}>
            <strong>{renewalAlerts.length} Contract Renewal Alert(s):</strong> {renewalAlerts[0]?.message}
          </div>
        </div>
      )}

      {tab === 'contracts' ? (
        <>
          <div className="record-labels" style={{ marginBottom: 14 }}>
            <input
              className="input"
              style={{ width: 240 }}
              aria-label="Search contracts"
              placeholder="Search contracts…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <select className="input" style={{ width: 170 }} aria-label="Contract status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {(['draft', 'sent', 'viewed', 'signed', 'active', 'expiring_soon', 'expired', 'terminated'] as const).map(s => (
                <option key={s} value={s}>
                  {s.replace('_', ' ')}
                </option>
              ))}
            </select>
          </div>

          {contractsQuery.isPending ? (
            <div className="panel panel-b muted" role="status">
              Loading contracts…
            </div>
          ) : contractsQuery.isError ? (
            <div className="panel panel-b record-labels" role="alert">
              Couldn't load contracts.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void contractsQuery.refetch()}>
                Retry
              </button>
            </div>
          ) : contracts.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={<FileSignature size={20} />}
                title={search.trim() || statusFilter ? 'No matching contracts' : 'No contracts yet'}
                text="Create a contract from a template, send the public signing link, and generate an auditable SHA-256 signature certificate PDF."
                action={
                  can('contracts:write') && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => openNewContract(templates[0])}>
                      <Plus size={14} /> Create contract
                    </button>
                  )
                }
              />
            </section>
          ) : (
            <div className="panel" style={{ overflowX: 'auto' }}>
              <table className="perm-t responsive-record-table" role="table" style={{ minWidth: 960 }}>
                <thead>
                  <tr role="row">
                    <th style={{ textAlign: 'left', paddingLeft: 14 }}>Contract</th>
                    <th style={{ textAlign: 'left' }}>Customer</th>
                    <th style={{ textAlign: 'left' }}>Status</th>
                    <th style={{ textAlign: 'left' }}>Term</th>
                    <th style={{ textAlign: 'right' }}>Value</th>
                    <th style={{ textAlign: 'left' }}>Signature</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {contracts.map(c => (
                    <tr role="row" key={c.id}>
                      <td className="record-table-title" role="cell" style={{ paddingLeft: 14 }}>
                        <div style={{ fontWeight: 600 }}>{c.title}</div>
                        <div className="muted" style={{ fontSize: 11.5, fontFamily: 'var(--mono)' }}>
                          {c.contractNumber} · {c.contractType}
                        </div>
                        <ActivityButton kind="contracts" id={c.id} name={c.contractNumber} />
                      </td>
                      <td data-label="Customer" role="cell">
                        {c.customerName}
                      </td>
                      <td data-label="Status" role="cell">
                        {contractStatusBadge(c.status)}
                      </td>
                      <td data-label="Term" role="cell" style={{ fontSize: 12.5 }}>
                        {c.startDate} → {c.endDate || 'Open'}
                      </td>
                      <td data-label="Value" role="cell" style={{ textAlign: 'right', fontWeight: 600 }}>
                        {formatMoney(c.valueMinor, c.currency)}
                      </td>
                      <td data-label="Signature" role="cell" style={{ fontSize: 12 }}>
                        {c.signedAt ? (
                          <span className="row" style={{ gap: 4, color: 'var(--green)' }}>
                            <ShieldCheck size={13} /> {c.signedByName}
                          </span>
                        ) : (
                          <span className="muted">Pending</span>
                        )}
                      </td>
                      <td className="record-table-actions" role="cell" style={{ textAlign: 'right', paddingRight: 14 }}>
                        <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                          {!c.signedAt && !c.countersignedAt && can('contracts:write') && (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditContract(c)}>
                              Edit
                            </button>
                          )}
                          {c.status === 'draft' && can('contracts:send') && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={mut.sendContract.isPending}
                              onClick={() => mut.sendContract.mutate(c.id)}
                            >
                              <Send size={12} /> Send
                            </button>
                          )}
                          {c.signedAt && !c.countersignedAt && can('contracts:write') && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => {
                                setCounterTarget(c);
                                setCsName(session?.user.name || '');
                                setCsData(session?.user.name || '');
                              }}
                            >
                              <PenTool size={12} /> Countersign
                            </button>
                          )}
                          <button type="button" className="ibtn ibtn-xs" title="Copy public signing link" onClick={() => copySigningLink(c.publicToken)}>
                            <Copy size={13} />
                          </button>
                          <button type="button" className="ibtn ibtn-xs" title="Preview PDF" onClick={() => setPreviewContract(c)}>
                            <Eye size={13} />
                          </button>
                          <a className="ibtn ibtn-xs" href={`/p/contract/${c.publicToken}`} target="_blank" rel="noreferrer" title="Open signing page">
                            <ExternalLink size={13} />
                          </a>
                          <a className="ibtn ibtn-xs" href={`/api/v1/contracts/${c.id}/pdf`} target="_blank" rel="noreferrer" title="Contract PDF">
                            <Download size={13} />
                          </a>
                          {c.signedAt && (
                            <a
                              className="ibtn ibtn-xs"
                              href={`/api/v1/contracts/${c.id}/certificate-pdf`}
                              target="_blank"
                              rel="noreferrer"
                              title="Legal Audit Certificate PDF"
                            >
                              <Award size={13} />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 14 }}>
          {templates.map(tpl => (
            <section key={tpl.id} className="panel col" style={{ padding: 16, gap: 10 }}>
              <div className="row">
                <span className="badge">{tpl.contractType}</span>
                <span className="sp" />
                <span className="muted" style={{ fontSize: 12 }}>
                  {tpl.defaultRenewalNoticeDays}d notice
                </span>
              </div>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>{tpl.name}</h3>
                <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                  {tpl.description || 'Reusable legal agreement template with merge fields.'}
                </p>
              </div>
              <div className="row" style={{ gap: 6, marginTop: 'auto', paddingTop: 8 }}>
                <button type="button" className="btn btn-primary btn-sm grow" onClick={() => openNewContract(tpl)}>
                  Use template
                </button>
                {can('contracts:write') && (
                  <button type="button" className="ibtn ibtn-sm" onClick={() => mut.deleteContractTemplate.mutate(tpl.id)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Countersign Modal */}
      {counterTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setCounterTarget(null)} />
          <form className="modal fx-modal" onSubmit={handleCountersign}>
            <div className="modal-h">
              <h2>Countersign {counterTarget.contractNumber}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setCounterTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Authorized Signer Name</label>
                <input className="input" value={csName} onChange={e => setCsName(e.target.value)} required />
              </div>
              <div className="field">
                <label className="label">Title</label>
                <input className="input" value={csTitle} onChange={e => setCsTitle(e.target.value)} />
              </div>
              <SignaturePad signatureType={csType} signatureData={csData} onChangeType={setCsType} onChangeData={setCsData} defaultTypedName={csName} />
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setCounterTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.countersignContract.isPending}>
                Countersign &amp; Activate
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Contract Template Modal */}
      {showNewTpl && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNewTpl(false)} />
          <form className="modal fx-modal" style={{ maxWidth: 680 }} onSubmit={handleCreateTemplate}>
            <div className="modal-h">
              <h2>New Contract Template</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNewTpl(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="row" style={{ gap: 10 }}>
                <div className="field grow">
                  <label className="label">Template Name</label>
                  <input className="input" value={tplName} onChange={e => setTplName(e.target.value)} required />
                </div>
                <div className="field" style={{ width: 220 }}>
                  <label className="label">Type</label>
                  <select className="input" value={tplType} onChange={e => setTplType(e.target.value)}>
                    {CONTRACT_TYPES.map(t => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <RichTextEditor value={tplBody} onChange={setTplBody} minHeight={200} />
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNewTpl(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Template
              </button>
            </div>
          </form>
        </div>
      )}

      <DocumentPreviewModal
        open={!!previewContract}
        title={previewContract ? `Contract ${previewContract.contractNumber}` : 'Contract Preview'}
        subtitle={previewContract ? `${previewContract.title} · ${previewContract.customerName}` : undefined}
        htmlUrl={previewContract ? `/api/v1/contracts/${previewContract.id}/pdf?format=html` : undefined}
        pdfUrl={previewContract ? `/api/v1/contracts/${previewContract.id}/pdf` : undefined}
        pdfFilename={previewContract ? `${previewContract.contractNumber}.pdf` : 'contract.pdf'}
        onClose={() => setPreviewContract(null)}
      />
    </div>
  );
}
