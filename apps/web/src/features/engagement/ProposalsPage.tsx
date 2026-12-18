import { ActivityButton } from '../billing/DocumentActivity.js';
import { useEditorDraft } from '../../components/EditorDraft.js';
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  BookmarkPlus,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Image as ImageIcon,
  LayoutTemplate,
  ListChecks,
  PenTool,
  Plus,
  ScrollText,
  Send,
  Sparkles,
  Table2,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  computeDocumentTotals,
  CURRENCY_META,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type ProposalBlock,
  type ProposalBlockType,
  type ProposalDto,
  type ProposalPricingItem,
  type ProposalStatus,
  type ProposalTemplateDto,
  type WorkspaceBootstrapPayload,
} from '@crm-studio/shared';
import { CustomerSelect } from '../../components/CustomerSelect.js';
import { DatePicker } from '../../components/DatePicker.js';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCatalogItems, useTaxRates } from '../billing/useBilling.js';
import { useCustomers } from '../crm/useCrm.js';
import { useEngagementMutations, useProposals, useProposalTemplates } from './useEngagement.js';

export function proposalStatusBadge(status: ProposalStatus) {
  const map: Record<ProposalStatus, { label: string; bg: string; fg: string }> = {
    draft: { label: 'Draft', bg: 'var(--surface-2)', fg: 'var(--text-2)' },
    sent: { label: 'Sent', bg: 'rgba(59,130,196,0.14)', fg: '#2b6cb0' },
    viewed: { label: 'Viewed', bg: 'rgba(134,98,201,0.14)', fg: '#6b46c1' },
    accepted: { label: 'Accepted', bg: 'rgba(61,142,95,0.16)', fg: '#276749' },
    declined: { label: 'Declined', bg: 'rgba(178,60,48,0.14)', fg: '#9b2c2c' },
    expired: { label: 'Expired', bg: 'rgba(196,138,30,0.16)', fg: '#975a16' },
    converted: { label: 'Converted', bg: 'rgba(35,145,138,0.16)', fg: '#1d6f6a' },
  };
  const m = map[status] ?? map.draft;
  return (
    <span className="badge" style={{ background: m.bg, color: m.fg, borderColor: 'transparent', fontWeight: 600 }}>
      {m.label}
    </span>
  );
}

function makeBlock(type: ProposalBlockType): ProposalBlock {
  const id = `blk_${Math.random().toString(36).slice(2, 9)}`;
  if (type === 'cover') {
    return {
      id,
      type: 'cover',
      title: '{{document.title}}',
      subtitle: 'Prepared for {{customer.company_name}}',
      preparedFor: '{{customer.company_name}}',
      preparedBy: '{{workspace.name}}',
      badgeText: 'PROPOSAL',
      coverImageUrl: '',
      accentColor: '#4b5bd6',
    };
  }
  if (type === 'rich_text') {
    return {
      id,
      type: 'rich_text',
      heading: 'Scope & Approach',
      html: '<p>Outline your recommended strategy and deliverables for {{customer.company_name}}.</p>',
    };
  }
  if (type === 'pricing_table') {
    return {
      id,
      type: 'pricing_table',
      heading: 'Investment & Options',
      description: 'Clients can toggle optional add-ons or adjust allowed quantities on the public proposal.',
      allowQuantityEdit: true,
      items: [
        {
          id: `item_${Math.random().toString(36).slice(2, 7)}`,
          name: 'Core Deliverable',
          description: 'Primary implementation scope',
          quantity: 1,
          minQuantity: 1,
          maxQuantity: 10,
          unit: 'package',
          unitPriceMinor: 50_000_000,
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
          allowQuantityChange: false,
        },
      ],
    };
  }
  if (type === 'milestones') {
    return {
      id,
      type: 'milestones',
      heading: 'Project Timeline & Milestones',
      items: [
        {
          id: `ms_${Math.random().toString(36).slice(2, 7)}`,
          title: 'Phase 1 — Discovery',
          description: '',
          durationLabel: 'Week 1',
          deliverable: 'Blueprint',
        },
      ],
    };
  }
  if (type === 'image_gallery') {
    return {
      id,
      type: 'image_gallery',
      heading: 'Visual Showcase',
      columns: 2,
      images: [{ id: `img_${Math.random().toString(36).slice(2, 7)}`, url: '', caption: 'Concept preview' }],
    };
  }
  if (type === 'terms') {
    return {
      id,
      type: 'terms',
      heading: 'Terms & Conditions',
      html: '<p>50% deposit upon acceptance. Proposal valid until {{document.expiry_date}}.</p>',
    };
  }
  return {
    id,
    type: 'signature',
    heading: 'Approval & E-Signature',
    prompt: 'Sign below to accept this proposal totaling {{document.total}}.',
    requireTypedName: true,
    allowDrawnSignature: true,
    showDate: true,
  };
}

export function ProposalsPage({
  data,
  onNavigate,
  initialProposalId,
}: {
  data: WorkspaceBootstrapPayload;
  onNavigate?: (route: string, params?: Record<string, string>) => void;
  initialProposalId?: string;
}) {
  const { can } = useAuth();
  const { toast } = useToast();
  const proposalsQuery = useProposals();
  const templatesQuery = useProposalTemplates();
  const customersQuery = useCustomers();
  const catalogQuery = useCatalogItems();
  const taxRatesQuery = useTaxRates();
  const mut = useEngagementMutations();

  const [tab, setTab] = useState<'proposals' | 'templates'>('proposals');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');

  // Visual Editor state
  const [editing, setEditing] = useState<ProposalDto | 'new' | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [title, setTitle] = useState('');
  const [currency, setCurrency] = useState(data.workspace.defaultCurrency || 'NGN');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expiryDate, setExpiryDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().slice(0, 10);
  });
  const [blocks, setBlocks] = useState<ProposalBlock[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(null);

  // Convert Modal state
  const [convertTarget, setConvertTarget] = useState<ProposalDto | null>(null);
  const [convEstimate, setConvEstimate] = useState(false);
  const [convInvoice, setConvInvoice] = useState(true);
  const [convContract, setConvContract] = useState(true);
  const [convProject, setConvProject] = useState(true);
  const [convProjectName, setConvProjectName] = useState('');

  // Save-as-template modal state
  const [saveTplName, setSaveTplName] = useState('');
  const [showSaveTpl, setShowSaveTpl] = useState(false);

  // PDF/HTML preview modal state
  const [previewProposalId, setPreviewProposal] = useState<string | null>(initialProposalId ?? null);
  const previewProposal =
    proposalsQuery.isSuccess && proposalsQuery.isFetchedAfterMount
      ? proposalsQuery.data.proposals.find(proposal => proposal.id === previewProposalId)
      : undefined;

  const customers = customersQuery.data?.customers ?? [];
  const custEmailMap = new Map(
    customers.map(c => [c.id, [c.email, ...(c.contactEmails ?? []), ...(c.contactNames ?? [])].filter(Boolean).join(' ').toLowerCase()]),
  );
  const templates = templatesQuery.data?.templates ?? [];
  const taxRates = taxRatesQuery.data?.taxes ?? [];
  const catalogItems = catalogQuery.data?.items ?? [];
  const searchLower = search.trim().toLowerCase();
  const proposals = (proposalsQuery.data?.proposals ?? []).filter(
    p =>
      (!statusFilter || p.status === statusFilter) &&
      (!searchLower ||
        p.title.toLowerCase().includes(searchLower) ||
        p.proposalNumber.toLowerCase().includes(searchLower) ||
        p.customerName.toLowerCase().includes(searchLower) ||
        (custEmailMap.get(p.customerId) ?? '').includes(searchLower)),
  );

  function openNewProposal(fromTemplate?: ProposalTemplateDto) {
    setEditing('new');
    setCustomerId(customers[0]?.id ?? '');
    setTitle(fromTemplate ? fromTemplate.name : 'New Project Proposal');
    setCurrency(fromTemplate?.currency || data.workspace.defaultCurrency || 'NGN');
    const today = new Date().toISOString().slice(0, 10);
    const exp = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    setIssueDate(today);
    setExpiryDate(exp);
    setTemplateId(fromTemplate?.id ?? null);
    setBlocks(
      fromTemplate
        ? structuredClone(fromTemplate.blocks)
        : [makeBlock('cover'), makeBlock('rich_text'), makeBlock('pricing_table'), makeBlock('milestones'), makeBlock('terms'), makeBlock('signature')],
    );
  }

  function openEditProposal(p: ProposalDto) {
    setEditing(p);
    setCustomerId(p.customerId);
    setTitle(p.title);
    setCurrency(p.currency);
    setIssueDate(p.issueDate);
    setExpiryDate(p.expiryDate);
    setTemplateId(p.templateId);
    setBlocks(structuredClone(p.blocks));
  }

  function moveBlock(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= blocks.length) return;
    const copy = [...blocks];
    const [moved] = copy.splice(idx, 1);
    if (moved) copy.splice(nextIdx, 0, moved);
    setBlocks(copy);
  }

  function updateBlock(idx: number, next: ProposalBlock) {
    setBlocks(prev => prev.map((b, i) => (i === idx ? next : b)));
  }

  function removeBlock(idx: number) {
    if (blocks.length <= 1) {
      toast('A proposal must have at least one block');
      return;
    }
    setBlocks(prev => prev.filter((_, i) => i !== idx));
  }

  const previewTotals = (() => {
    const taxMap = new Map(taxRates.map(t => [t.id, t]));
    const items = blocks.flatMap(b => (b.type === 'pricing_table' ? b.items : []));
    return computeDocumentTotals({
      items: items.map(i => ({
        quantity: i.quantity,
        unitPriceMinor: i.unitPriceMinor,
        discountBps: i.discountBps ?? 0,
        isOptional: i.isOptional ?? false,
        isSelected: i.isSelected ?? true,
        taxes: (i.taxRateIds ?? [])
          .map(id => taxMap.get(id))
          .filter(Boolean)
          .map(t => ({
            name: t!.name,
            rateBps: t!.rateBps,
            isCompound: t!.taxType === 'compound',
            isWithholding: t!.taxType === 'withholding',
          })),
      })),
      discountType: 'none',
      discountValue: 0,
      discountTiming: 'before_tax',
      adjustmentMinor: 0,
    });
  })();

  const draft = useEditorDraft(
    !editing ? null : editing === 'new' ? 'new' : editing.id,
    {
      kind: 'proposal',
      version: 1,
      sourceUpdatedAt: editing && editing !== 'new' ? editing.updatedAt : null,
      customerId,
      title,
      currency,
      issueDate,
      expiryDate,
      blocks,
      templateId,
    },
    d => {
      setCustomerId(d.customerId);
      setTitle(d.title);
      setCurrency(d.currency);
      setIssueDate(d.issueDate);
      setExpiryDate(d.expiryDate);
      setBlocks(d.blocks);
      setTemplateId(d.templateId);
    },
  );
  async function handleSaveProposal(sendNow = false) {
    if (!customerId || !title.trim()) {
      toast('Please select a customer and enter a proposal title');
      return;
    }
    if (!(await draft.prepare())) return;
    const payload = {
      customerId,
      templateId,
      title: title.trim(),
      issueDate,
      expiryDate,
      currency,
      blocks,
    };
    if (editing === 'new') {
      mut.createProposal.mutate(payload, {
        onError: draft.resume,
        onSuccess: ({ proposal }) => {
          if (sendNow) mut.sendProposal.mutate(proposal.id);
          void draft.finish();
          setEditing(null);
        },
      });
    } else if (editing) {
      mut.updateProposal.mutate(
        { id: editing.id, body: payload },
        {
          onError: draft.resume,
          onSuccess: () => {
            if (sendNow) mut.sendProposal.mutate(editing.id);
            void draft.finish();
            setEditing(null);
          },
        },
      );
    }
  }

  function handleSaveAsTemplate(e: FormEvent) {
    e.preventDefault();
    if (!saveTplName.trim()) return;
    mut.createProposalTemplate.mutate(
      {
        name: saveTplName.trim(),
        description: `Saved from ${title || 'Proposal Designer'}`,
        category: 'Custom',
        currency,
        blocks,
      },
      {
        onSuccess: () => {
          setShowSaveTpl(false);
          setSaveTplName('');
        },
      },
    );
  }

  function handleConvert(e: FormEvent) {
    e.preventDefault();
    if (!convertTarget) return;
    if (!convEstimate && !convInvoice && !convContract && !convProject) {
      toast('Select at least one conversion target');
      return;
    }
    mut.convertProposal.mutate(
      {
        id: convertTarget.id,
        body: {
          createEstimate: convEstimate,
          createInvoice: convInvoice,
          createContract: convContract,
          createProject: convProject,
          projectName: convProjectName.trim() || convertTarget.title,
        },
      },
      {
        onSuccess: () => {
          setConvertTarget(null);
        },
      },
    );
  }

  function copyPublicUrl(token: string) {
    const url = `${window.location.origin}/p/proposal/${token}`;
    void navigator.clipboard.writeText(url);
    toast('Public interactive proposal link copied');
  }

  // ---- Visual Block-Based Proposal Editor View ----
  if (editing !== null) {
    return (
      <div className="page wide" inert={draft.submitting}>
        <div className="ph">
          <div>
            <h1>{editing === 'new' ? 'Visual Proposal Designer' : `Editing ${editing.proposalNumber}`}</h1>
            <p>Compose interactive block-based proposals with TipTap rich text, optional pricing add-ons, milestones, and e-signature</p>
          </div>
          <div className="acts">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                if (draft.mayClose()) setEditing(null);
              }}
            >
              Back to list
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setShowSaveTpl(true)}>
              <BookmarkPlus size={14} /> Save as template
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => handleSaveProposal(false)}
              disabled={draft.blocked || mut.createProposal.isPending || mut.updateProposal.isPending}
            >
              Save draft
            </button>
            {can('proposals:send') && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleSaveProposal(true)}
                disabled={draft.blocked || mut.createProposal.isPending || mut.updateProposal.isPending}
              >
                <Send size={14} /> Save &amp; Send
              </button>
            )}
          </div>
        </div>

        {draft.panel}
        <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(170px,100%),1fr))', gap: 10 }}>
            <div className="field">
              <label className="label">Proposal title</label>
              <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Web Platform Redesign" />
            </div>
            <div className="field">
              <label className="label">Customer</label>
              <CustomerSelect customers={customers} value={customerId} onChange={setCustomerId} placeholder="Search & select customer…" />
            </div>
            <div className="field">
              <label className="label">Currency</label>
              <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                {Object.keys(CURRENCY_META).map(code => (
                  <option key={code} value={code}>
                    {code} ({CURRENCY_META[code]?.symbol})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Issue date</label>
              <DatePicker value={issueDate} onChange={setIssueDate} />
            </div>
            <div className="field">
              <label className="label">Valid until</label>
              <DatePicker value={expiryDate} onChange={setExpiryDate} presets="due" />
            </div>
          </div>
        </div>

        {/* Add Block Palette */}
        <div className="panel" style={{ padding: '10px 14px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
            Add block:
          </span>
          {(
            [
              ['cover', 'Cover Page', Sparkles],
              ['rich_text', 'Rich Text', Type],
              ['pricing_table', 'Interactive Pricing', Table2],
              ['milestones', 'Milestones', ListChecks],
              ['image_gallery', 'Image Gallery', ImageIcon],
              ['terms', 'Terms', ScrollText],
              ['signature', 'E-Signature', PenTool],
            ] as const
          ).map(([bType, lbl, Icon]) => (
            <button key={bType} type="button" className="btn btn-secondary btn-sm" onClick={() => setBlocks(prev => [...prev, makeBlock(bType)])}>
              <Icon size={13} /> {lbl}
            </button>
          ))}
          <span className="sp" />
          <div style={{ fontSize: 13 }}>
            <span className="muted">Selected total: </span>
            <strong style={{ color: 'var(--accent)' }}>{formatMoney(previewTotals.totalMinor, currency)}</strong>
          </div>
        </div>

        {/* Block Canvas */}
        <div className="col" style={{ gap: 14 }}>
          {blocks.map((block, idx) => (
            <section key={block.id} className="panel" style={{ padding: 16 }}>
              <div className="row" style={{ marginBottom: 12, paddingBottom: 8, borderBottom: '1px solid var(--border)' }}>
                <span className="badge" style={{ textTransform: 'uppercase', fontSize: 10.5, fontWeight: 700 }}>
                  {block.type.replace('_', ' ')}
                </span>
                <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>
                  Block #{idx + 1}
                </span>
                <span className="sp" />
                <button type="button" className="ibtn ibtn-xs" onClick={() => moveBlock(idx, -1)} disabled={idx === 0} title="Move up">
                  <ArrowUp size={13} />
                </button>
                <button type="button" className="ibtn ibtn-xs" onClick={() => moveBlock(idx, 1)} disabled={idx === blocks.length - 1} title="Move down">
                  <ArrowDown size={13} />
                </button>
                <button type="button" className="ibtn ibtn-xs" onClick={() => removeBlock(idx)} title="Delete block">
                  <Trash2 size={13} />
                </button>
              </div>

              {block.type === 'cover' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="field">
                    <label className="label">Cover Title</label>
                    <input className="input" value={block.title} onChange={e => updateBlock(idx, { ...block, title: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label">Badge Text</label>
                    <input className="input" value={block.badgeText ?? ''} onChange={e => updateBlock(idx, { ...block, badgeText: e.target.value })} />
                  </div>
                  <div className="field" style={{ gridColumn: '1 / -1' }}>
                    <label className="label">Subtitle</label>
                    <input className="input" value={block.subtitle} onChange={e => updateBlock(idx, { ...block, subtitle: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label">Prepared For</label>
                    <input className="input" value={block.preparedFor} onChange={e => updateBlock(idx, { ...block, preparedFor: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label">Prepared By</label>
                    <input className="input" value={block.preparedBy} onChange={e => updateBlock(idx, { ...block, preparedBy: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label">Cover Image URL (optional)</label>
                    <input
                      className="input"
                      value={block.coverImageUrl ?? ''}
                      onChange={e => updateBlock(idx, { ...block, coverImageUrl: e.target.value })}
                      placeholder="https://..."
                    />
                  </div>
                  <div className="field">
                    <label className="label">Accent Color</label>
                    <input
                      className="input"
                      type="color"
                      value={block.accentColor || '#4b5bd6'}
                      onChange={e => updateBlock(idx, { ...block, accentColor: e.target.value })}
                      style={{ height: 34, padding: 2, width: 80 }}
                    />
                  </div>
                </div>
              )}

              {(block.type === 'rich_text' || block.type === 'terms') && (
                <div className="col" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Section Heading</label>
                    <input className="input" value={block.heading ?? ''} onChange={e => updateBlock(idx, { ...block, heading: e.target.value })} />
                  </div>
                  <RichTextEditor
                    value={block.html}
                    onChange={html => updateBlock(idx, { ...block, html })}
                    mergeCategories={['Customer', 'Workspace', 'Document']}
                  />
                </div>
              )}

              {block.type === 'pricing_table' && (
                <div className="col" style={{ gap: 10 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10 }}>
                    <div className="field">
                      <label className="label">Section Heading</label>
                      <input className="input" value={block.heading ?? ''} onChange={e => updateBlock(idx, { ...block, heading: e.target.value })} />
                    </div>
                    <div className="field">
                      <label className="label">Client Instructions</label>
                      <input className="input" value={block.description ?? ''} onChange={e => updateBlock(idx, { ...block, description: e.target.value })} />
                    </div>
                  </div>

                  <div className="col" style={{ gap: 8 }}>
                    {block.items.map((item, iIdx) => {
                      const patchItem = (p: Partial<ProposalPricingItem>) => {
                        const nextItems = block.items.map((it, k) => (k === iIdx ? { ...it, ...p } : it));
                        updateBlock(idx, { ...block, items: nextItems });
                      };
                      return (
                        <div key={item.id} style={{ padding: 10, borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '2fr 0.7fr 0.7fr 1.1fr auto', gap: 8, alignItems: 'end' }}>
                            <div className="field">
                              <label className="label">Item Name</label>
                              <input className="input" value={item.name} onChange={e => patchItem({ name: e.target.value })} />
                            </div>
                            <div className="field">
                              <label className="label">Qty</label>
                              <input
                                className="input"
                                type="number"
                                min={1}
                                value={item.quantity}
                                onChange={e => patchItem({ quantity: Math.max(1, Number(e.target.value) || 1) })}
                              />
                            </div>
                            <div className="field">
                              <label className="label">Unit</label>
                              <input className="input" value={item.unit} onChange={e => patchItem({ unit: e.target.value })} />
                            </div>
                            <div className="field">
                              <label className="label">Unit Price ({currency})</label>
                              <input
                                className="input"
                                type="number"
                                step="0.01"
                                value={fromMinorUnits(item.unitPriceMinor, currency)}
                                onChange={e => patchItem({ unitPriceMinor: toMinorUnits(Number(e.target.value) || 0, currency) })}
                              />
                            </div>
                            <button
                              type="button"
                              className="ibtn ibtn-sm"
                              onClick={() => updateBlock(idx, { ...block, items: block.items.filter((_, k) => k !== iIdx) })}
                              title="Remove item"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                          <div className="row" style={{ gap: 14, marginTop: 8, flexWrap: 'wrap' }}>
                            <input
                              className="input grow"
                              placeholder="Item description…"
                              value={item.description ?? ''}
                              onChange={e => patchItem({ description: e.target.value })}
                            />
                            <label className="row" style={{ gap: 6, fontSize: 12 }}>
                              <input type="checkbox" checked={Boolean(item.isOptional)} onChange={e => patchItem({ isOptional: e.target.checked })} />
                              Optional add-on
                            </label>
                            {item.isOptional && (
                              <label className="row" style={{ gap: 6, fontSize: 12 }}>
                                <input type="checkbox" checked={Boolean(item.isSelected)} onChange={e => patchItem({ isSelected: e.target.checked })} />
                                Pre-selected
                              </label>
                            )}
                            <label className="row" style={{ gap: 6, fontSize: 12 }}>
                              <input
                                type="checkbox"
                                checked={Boolean(item.allowQuantityChange)}
                                onChange={e => patchItem({ allowQuantityChange: e.target.checked })}
                              />
                              Client editable qty
                            </label>
                            {taxRates.length > 0 && (
                              <select
                                className="input"
                                style={{ width: 150, height: 28, fontSize: 12 }}
                                value={item.taxRateIds?.[0] ?? ''}
                                onChange={e => patchItem({ taxRateIds: e.target.value ? [e.target.value] : [] })}
                              >
                                <option value="">No tax</option>
                                {taxRates.map(tr => (
                                  <option key={tr.id} value={tr.id}>
                                    {tr.name} ({(tr.rateBps / 100).toFixed(2)}%)
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        updateBlock(idx, {
                          ...block,
                          items: [
                            ...block.items,
                            {
                              id: `item_${Math.random().toString(36).slice(2, 7)}`,
                              name: 'New Line Item',
                              description: '',
                              quantity: 1,
                              minQuantity: 1,
                              maxQuantity: 100,
                              unit: 'unit',
                              unitPriceMinor: 0,
                              discountBps: 0,
                              taxRateIds: [],
                              isOptional: false,
                              isSelected: true,
                              allowQuantityChange: false,
                            },
                          ],
                        })
                      }
                    >
                      <Plus size={13} /> Add item
                    </button>
                    {catalogItems.length > 0 && (
                      <select
                        className="input"
                        style={{ width: 220, height: 30, fontSize: 12 }}
                        value=""
                        onChange={e => {
                          const cat = catalogItems.find(ci => ci.id === e.target.value);
                          if (!cat) return;
                          updateBlock(idx, {
                            ...block,
                            items: [
                              ...block.items,
                              {
                                id: `item_${Math.random().toString(36).slice(2, 7)}`,
                                catalogItemId: cat.id,
                                name: cat.name,
                                description: cat.description,
                                quantity: 1,
                                minQuantity: 1,
                                maxQuantity: 100,
                                unit: cat.unit,
                                unitPriceMinor: cat.unitPriceMinor,
                                discountBps: 0,
                                taxRateIds: cat.defaultTaxRateIds,
                                isOptional: false,
                                isSelected: true,
                                allowQuantityChange: false,
                              },
                            ],
                          });
                        }}
                      >
                        <option value="">+ Add from Catalog…</option>
                        {catalogItems.map(ci => (
                          <option key={ci.id} value={ci.id}>
                            {ci.name} ({formatMoney(ci.unitPriceMinor, ci.currency)})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              )}

              {block.type === 'milestones' && (
                <div className="col" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Section Heading</label>
                    <input className="input" value={block.heading ?? ''} onChange={e => updateBlock(idx, { ...block, heading: e.target.value })} />
                  </div>
                  {block.items.map((ms, mIdx) => (
                    <div key={ms.id} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1.2fr 2fr auto', gap: 8, alignItems: 'center' }}>
                      <input
                        className="input"
                        placeholder="Milestone title"
                        value={ms.title}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            items: block.items.map((m, k) => (k === mIdx ? { ...m, title: e.target.value } : m)),
                          })
                        }
                      />
                      <input
                        className="input"
                        placeholder="Duration (e.g. Week 1)"
                        value={ms.durationLabel ?? ''}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            items: block.items.map((m, k) => (k === mIdx ? { ...m, durationLabel: e.target.value } : m)),
                          })
                        }
                      />
                      <input
                        className="input"
                        placeholder="Deliverable"
                        value={ms.deliverable ?? ''}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            items: block.items.map((m, k) => (k === mIdx ? { ...m, deliverable: e.target.value } : m)),
                          })
                        }
                      />
                      <input
                        className="input"
                        placeholder="Details"
                        value={ms.description ?? ''}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            items: block.items.map((m, k) => (k === mIdx ? { ...m, description: e.target.value } : m)),
                          })
                        }
                      />
                      <button
                        type="button"
                        className="ibtn ibtn-xs"
                        onClick={() => updateBlock(idx, { ...block, items: block.items.filter((_, k) => k !== mIdx) })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        updateBlock(idx, {
                          ...block,
                          items: [
                            ...block.items,
                            {
                              id: `ms_${Math.random().toString(36).slice(2, 7)}`,
                              title: 'New Milestone',
                              description: '',
                              durationLabel: `Week ${block.items.length + 1}`,
                              deliverable: '',
                            },
                          ],
                        })
                      }
                    >
                      <Plus size={13} /> Add milestone
                    </button>
                  </div>
                </div>
              )}

              {block.type === 'image_gallery' && (
                <div className="col" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 10 }}>
                    <div className="field grow">
                      <label className="label">Gallery Heading</label>
                      <input className="input" value={block.heading ?? ''} onChange={e => updateBlock(idx, { ...block, heading: e.target.value })} />
                    </div>
                    <div className="field" style={{ width: 140 }}>
                      <label className="label">Columns</label>
                      <select
                        className="input"
                        value={block.columns ?? 2}
                        onChange={e => updateBlock(idx, { ...block, columns: Number(e.target.value) === 3 ? 3 : 2 })}
                      >
                        <option value={2}>2 Columns</option>
                        <option value={3}>3 Columns</option>
                      </select>
                    </div>
                  </div>
                  {block.images.map((img, imIdx) => (
                    <div key={img.id} className="row" style={{ gap: 8 }}>
                      <input
                        className="input grow"
                        placeholder="Image URL (https://...)"
                        value={img.url}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            images: block.images.map((x, k) => (k === imIdx ? { ...x, url: e.target.value } : x)),
                          })
                        }
                      />
                      <input
                        className="input"
                        style={{ width: 220 }}
                        placeholder="Caption"
                        value={img.caption ?? ''}
                        onChange={e =>
                          updateBlock(idx, {
                            ...block,
                            images: block.images.map((x, k) => (k === imIdx ? { ...x, caption: e.target.value } : x)),
                          })
                        }
                      />
                      <button
                        type="button"
                        className="ibtn ibtn-xs"
                        onClick={() => updateBlock(idx, { ...block, images: block.images.filter((_, k) => k !== imIdx) })}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        updateBlock(idx, {
                          ...block,
                          images: [...block.images, { id: `img_${Math.random().toString(36).slice(2, 7)}`, url: '', caption: '' }],
                        })
                      }
                    >
                      <Plus size={13} /> Add image
                    </button>
                  </div>
                </div>
              )}

              {block.type === 'signature' && (
                <div className="col" style={{ gap: 10 }}>
                  <div className="field">
                    <label className="label">Signature Heading</label>
                    <input className="input" value={block.heading ?? ''} onChange={e => updateBlock(idx, { ...block, heading: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label">Acceptance Prompt</label>
                    <input className="input" value={block.prompt ?? ''} onChange={e => updateBlock(idx, { ...block, prompt: e.target.value })} />
                  </div>
                  <label className="row" style={{ gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={block.allowDrawnSignature !== false}
                      onChange={e => updateBlock(idx, { ...block, allowDrawnSignature: e.target.checked })}
                    />
                    Allow drawn canvas signature (in addition to typed signature)
                  </label>
                </div>
              )}
            </section>
          ))}
        </div>

        {showSaveTpl && (
          <div className="modal-wrap">
            <div className="scrim" onClick={() => setShowSaveTpl(false)} />
            <form className="modal fx-modal" onSubmit={handleSaveAsTemplate}>
              <div className="modal-h">
                <h2>Save as Proposal Template</h2>
                <button type="button" className="ibtn ibtn-sm" onClick={() => setShowSaveTpl(false)}>
                  <X size={15} />
                </button>
              </div>
              <div className="modal-b">
                <div className="field">
                  <label className="label">Template Name</label>
                  <input
                    className="input"
                    value={saveTplName}
                    onChange={e => setSaveTplName(e.target.value)}
                    placeholder="e.g. SaaS MVP Retainer Proposal"
                    required
                  />
                </div>
              </div>
              <div className="modal-f">
                <button type="button" className="btn btn-secondary" onClick={() => setShowSaveTpl(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Template
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  // ---- Proposals List & Templates Library ----
  return (
    <div className="page wide">
      {previewProposalId && proposalsQuery.isSuccess && proposalsQuery.isFetchedAfterMount && !previewProposal && (
        <p role="alert">This proposal is unavailable.</p>
      )}
      <div className="ph">
        <div>
          <h1>Proposals</h1>
          <p>Visual block-based proposals with interactive pricing, public e-signing, and 1-click conversion</p>
        </div>
        <div className="acts">
          <div className="row" style={{ gap: 4, background: 'var(--surface-2)', padding: 3, borderRadius: 8 }}>
            <button type="button" className={`btn btn-sm ${tab === 'proposals' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('proposals')}>
              <FileText size={13} /> Proposals ({proposals.length})
            </button>
            <button type="button" className={`btn btn-sm ${tab === 'templates' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('templates')}>
              <LayoutTemplate size={13} /> Templates ({templates.length})
            </button>
          </div>
          {can('proposals:write') && (
            <button type="button" className="btn btn-primary" onClick={() => openNewProposal(templates[0])}>
              <Plus size={14} /> New proposal
            </button>
          )}
        </div>
      </div>

      {tab === 'proposals' ? (
        <>
          <div className="row" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ width: 240 }}
              aria-label="Search proposals"
              placeholder="Search proposals…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <select className="input" style={{ width: 160 }} aria-label="Proposal status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="">All statuses</option>
              {(['draft', 'sent', 'viewed', 'accepted', 'declined', 'converted'] as const).map(s => (
                <option key={s} value={s}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </option>
              ))}
            </select>
          </div>

          {proposalsQuery.isPending ? (
            <div className="panel panel-b muted" role="status">
              Loading proposals…
            </div>
          ) : proposalsQuery.isError ? (
            <div className="panel panel-b record-labels" role="alert">
              Couldn't load proposals.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void proposalsQuery.refetch()}>
                Retry
              </button>
            </div>
          ) : proposals.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={<FileText size={20} />}
                title={search.trim() || statusFilter ? 'No matching proposals' : 'No proposals yet'}
                text="Create a visual proposal from a reusable template, share its interactive public URL, collect an e-signature, and convert it to an invoice or project."
                action={
                  can('proposals:write') && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => openNewProposal(templates[0])}>
                      <Plus size={14} /> Create proposal
                    </button>
                  )
                }
              />
            </section>
          ) : (
            <div className="panel" style={{ overflowX: 'auto' }}>
              <table className="perm-t responsive-record-table" role="table" style={{ minWidth: 920 }}>
                <thead>
                  <tr role="row">
                    <th style={{ textAlign: 'left', paddingLeft: 14 }}>Proposal</th>
                    <th style={{ textAlign: 'left' }}>Customer</th>
                    <th style={{ textAlign: 'left' }}>Status</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                    <th style={{ textAlign: 'left' }}>Valid Until</th>
                    <th>Views</th>
                    <th style={{ textAlign: 'right', paddingRight: 14 }}>Actions</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {proposals.map(p => (
                    <tr role="row" key={p.id}>
                      <td className="record-table-title" role="cell" style={{ paddingLeft: 14 }}>
                        <div style={{ fontWeight: 600 }}>{p.title}</div>
                        <div className="muted" style={{ fontSize: 11.5, fontFamily: 'var(--mono)' }}>
                          {p.proposalNumber}
                          {p.convertedInvoiceId && ' · Invoiced'}
                          {p.convertedContractId && ' · Contracted'}
                          {p.convertedProjectId && ' · Project'}
                        </div>
                        <ActivityButton kind="proposals" id={p.id} name={p.proposalNumber} />
                      </td>
                      <td data-label="Customer" role="cell">
                        {p.customerName}
                      </td>
                      <td data-label="Status" role="cell">
                        {proposalStatusBadge(p.status)}
                      </td>
                      <td data-label="Total" role="cell" style={{ textAlign: 'right', fontWeight: 600 }}>
                        {formatMoney(p.totalMinor, p.currency)}
                      </td>
                      <td data-label="Valid until" role="cell">
                        {p.expiryDate}
                      </td>
                      <td data-label="Views" role="cell" style={{ textAlign: 'center' }}>
                        {p.viewCount}
                      </td>
                      <td className="record-table-actions" role="cell" style={{ textAlign: 'right', paddingRight: 14 }}>
                        <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                          {p.status !== 'accepted' && p.status !== 'converted' && can('proposals:write') && (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditProposal(p)}>
                              Edit
                            </button>
                          )}
                          {p.status === 'draft' && can('proposals:send') && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={mut.sendProposal.isPending}
                              onClick={() => mut.sendProposal.mutate(p.id)}
                            >
                              <Send size={12} /> Send
                            </button>
                          )}
                          {can('proposals:write') && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                setConvertTarget(p);
                                setConvProjectName(p.title);
                                setConvInvoice(!p.convertedInvoiceId);
                                setConvContract(!p.convertedContractId);
                                setConvProject(!p.convertedProjectId);
                                setConvEstimate(false);
                              }}
                              title="Convert to Estimate / Invoice / Contract / Project"
                            >
                              <ArrowRightLeft size={12} /> Convert
                            </button>
                          )}
                          <button type="button" className="ibtn ibtn-xs" title="Copy public link" onClick={() => copyPublicUrl(p.publicToken)}>
                            <Copy size={13} />
                          </button>
                          <button type="button" className="ibtn ibtn-xs" title="Preview PDF" onClick={() => setPreviewProposal(p.id)}>
                            <Eye size={13} />
                          </button>
                          <a className="ibtn ibtn-xs" href={`/p/proposal/${p.publicToken}`} target="_blank" rel="noreferrer" title="Open public proposal">
                            <ExternalLink size={13} />
                          </a>
                          <a className="ibtn ibtn-xs" href={`/api/v1/proposals/${p.id}/pdf`} target="_blank" rel="noreferrer" title="Download PDF">
                            <Download size={13} />
                          </a>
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
                <span className="badge">{tpl.category}</span>
                <span className="sp" />
                <span className="muted" style={{ fontSize: 12 }}>
                  {tpl.blocks.length} blocks
                </span>
              </div>
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>{tpl.name}</h3>
                <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                  {tpl.description || 'Reusable visual proposal blueprint.'}
                </p>
              </div>
              <div className="row" style={{ gap: 6, marginTop: 'auto', paddingTop: 8 }}>
                <button type="button" className="btn btn-primary btn-sm grow" onClick={() => openNewProposal(tpl)}>
                  Use template
                </button>
                {can('proposals:write') && (
                  <button type="button" className="ibtn ibtn-sm" onClick={() => mut.deleteProposalTemplate.mutate(tpl.id)} title="Delete template">
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Convert Proposal Modal */}
      {convertTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setConvertTarget(null)} />
          <form className="modal fx-modal" onSubmit={handleConvert}>
            <div className="modal-h">
              <h2>Convert {convertTarget.proposalNumber}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setConvertTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Choose which downstream CRM Studio records to generate from <strong>{convertTarget.title}</strong> (
                {formatMoney(convertTarget.totalMinor, convertTarget.currency)}):
              </p>
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={convInvoice}
                  onChange={e => setConvInvoice(e.target.checked)}
                  disabled={Boolean(convertTarget.convertedInvoiceId)}
                />
                <span>
                  Create <strong>Invoice</strong> {convertTarget.convertedInvoiceId && <span className="muted">(already created)</span>}
                </span>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={convEstimate}
                  onChange={e => setConvEstimate(e.target.checked)}
                  disabled={Boolean(convertTarget.convertedEstimateId)}
                />
                <span>
                  Create <strong>Estimate</strong> {convertTarget.convertedEstimateId && <span className="muted">(already created)</span>}
                </span>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={convContract}
                  onChange={e => setConvContract(e.target.checked)}
                  disabled={Boolean(convertTarget.convertedContractId)}
                />
                <span>
                  Create <strong>Contract</strong> {convertTarget.convertedContractId && <span className="muted">(already created)</span>}
                </span>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={convProject}
                  onChange={e => setConvProject(e.target.checked)}
                  disabled={Boolean(convertTarget.convertedProjectId)}
                />
                <span>
                  Create <strong>Project + Milestones</strong> {convertTarget.convertedProjectId && <span className="muted">(already created)</span>}
                </span>
              </label>
              {convProject && !convertTarget.convertedProjectId && (
                <div className="field">
                  <label className="label">Project Name</label>
                  <input className="input" value={convProjectName} onChange={e => setConvProjectName(e.target.value)} />
                </div>
              )}
              {onNavigate && (
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {convertTarget.convertedInvoiceId && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices')}>
                      View Invoices
                    </button>
                  )}
                  {convertTarget.convertedContractId && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('contracts')}>
                      View Contracts
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setConvertTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.convertProposal.isPending}>
                <ArrowRightLeft size={14} /> Convert now
              </button>
            </div>
          </form>
        </div>
      )}

      <DocumentPreviewModal
        open={!!previewProposal}
        title={previewProposal ? `Proposal ${previewProposal.proposalNumber}` : 'Proposal Preview'}
        subtitle={previewProposal ? `${previewProposal.title} · ${previewProposal.customerName}` : undefined}
        htmlUrl={previewProposal ? `/api/v1/proposals/${previewProposal.id}/pdf?format=html` : undefined}
        pdfUrl={previewProposal ? `/api/v1/proposals/${previewProposal.id}/pdf` : undefined}
        pdfFilename={previewProposal ? `${previewProposal.proposalNumber}.pdf` : 'proposal.pdf'}
        onClose={() => setPreviewProposal(null)}
      />
    </div>
  );
}
