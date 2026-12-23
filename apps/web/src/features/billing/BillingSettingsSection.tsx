import { useQueryClient } from '@tanstack/react-query';
import { RichTextEditor } from '../../components/RichTextEditor.js';
import { SafeHtml } from '../../components/SafeHtml.js';
import { Check, Coins, Eye, FileText, Hash, Palette, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CURRENCY_META,
  DOCUMENT_TYPE_LABELS,
  NUMBERING_MODES,
  NUMBERING_RESET_CYCLES,
  PDF_TEMPLATES,
  formatDocumentNumber,
  type BillingBrandingDto,
  type DocumentNumberingConfigDto,
  type DocumentType,
  type NumberingMode,
  type NumberingResetCycle,
  type PaperSize,
  type PdfTemplateKey,
  type TaxType,
} from '@crm-studio/shared';
import { DocumentPreviewModal } from '../../components/DocumentPreviewModal.js';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { toSameOriginApiUrl } from '../../lib/publicUrl.js';
import { useAuth } from '../auth/AuthContext.js';
import { useBillingMutations, useBillingNumbering, useCurrencies, useTaxRates } from './useBilling.js';

const TEMPLATE_META: Record<PdfTemplateKey, { label: string; desc: string }> = {
  studio_minimal: { label: 'Studio Minimal', desc: 'Calm warm-stone aesthetic with refined typography' },
  executive_classic: { label: 'Executive Classic', desc: 'Traditional serif header with structured metadata boxes' },
  bold_brand: { label: 'Bold Brand', desc: 'Full-bleed accent banner and high-contrast total bar' },
  folio: { label: 'Folio', desc: 'Serif headings, double rules and a warm paper palette' },
  slate_ledger: { label: 'Slate Ledger', desc: 'Structured number columns, shaded rows and a slate balance panel' },
  compact: { label: 'Compact', desc: 'High-density line item table for itemized timesheet billing' },
};

const PATTERN_TOKENS = ['{PREFIX}', '{YYYY}', '{YY}', '{MM}', '{DD}', '{SEQ:6}', '{RAND:6}', '{RAND_NUM:6}', '{CLIENT_CODE}', '{SUFFIX}'];

export function BillingSettingsSection() {
  const { can } = useAuth();
  const { toast } = useToast();
  const canManage = can('workspace:manage');
  const numberingQuery = useBillingNumbering();
  const taxesQuery = useTaxRates();
  const currenciesQuery = useCurrencies();
  const mut = useBillingMutations();

  const [subTab, setSubTab] = useState<'numbering' | 'pdf' | 'taxes' | 'currencies'>('numbering');
  const [selectedDocType, setSelectedDocType] = useState<DocumentType>('invoice');
  const [sampleClientCode, setSampleClientCode] = useState('ACME');
  const queryClient = useQueryClient();
  const [logoUploading, setLogoUploading] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState<PdfTemplateKey | null>(null);

  // Numbering form state
  const [mode, setMode] = useState<NumberingMode>('serial');
  const [prefix, setPrefix] = useState('INV-');
  const [suffix, setSuffix] = useState('');
  const [padding, setPadding] = useState(6);
  const [randomLength, setRandomLength] = useState(6);
  const [customPattern, setCustomPattern] = useState('{PREFIX}{YYYY}-{SEQ:6}{SUFFIX}');
  const [resetCycle, setResetCycle] = useState<NumberingResetCycle>('never');
  const [nextSequence, setNextSequence] = useState(1);

  // Branding form state
  const [branding, setBranding] = useState<BillingBrandingDto | null>(null);

  // New Tax form
  const [taxName, setTaxName] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [taxRatePct, setTaxRatePct] = useState('7.5');
  const [taxType, setTaxType] = useState<TaxType>('standard');

  // New Currency form
  const [currCode, setCurrCode] = useState('USD');
  const [currRate, setCurrRate] = useState('1600');

  const configs = numberingQuery.data?.configs ?? [];
  const activeConfig: DocumentNumberingConfigDto | undefined = configs.find(c => c.documentType === selectedDocType);

  useEffect(() => {
    if (!activeConfig) return;
    setMode(activeConfig.mode);
    setPrefix(activeConfig.prefix);
    setSuffix(activeConfig.suffix);
    setPadding(activeConfig.padding);
    setRandomLength(activeConfig.randomLength);
    setCustomPattern(activeConfig.customPattern);
    setResetCycle(activeConfig.resetCycle);
    setNextSequence(activeConfig.nextSequence);
  }, [activeConfig?.id, activeConfig?.updatedAt, selectedDocType]);

  useEffect(() => {
    if (numberingQuery.data?.branding && !branding) {
      setBranding(numberingQuery.data.branding);
    }
  }, [numberingQuery.data?.branding, branding]);

  const livePreview = formatDocumentNumber(
    { mode, prefix, suffix, padding, randomLength, customPattern },
    { sequenceNumber: nextSequence, clientCode: sampleClientCode || 'ACME' },
  );

  function saveNumbering(e: FormEvent) {
    e.preventDefault();
    mut.updateNumbering.mutate({
      documentType: selectedDocType,
      body: { mode, prefix, suffix, padding, randomLength, customPattern, resetCycle, nextSequence },
    });
  }

  function saveBranding(e: FormEvent) {
    e.preventDefault();
    if (!branding) return;
    mut.updateBranding.mutate(branding, { onSuccess: res => setBranding(res.branding) });
  }

  async function handleImageUpload(e: ChangeEvent<HTMLInputElement>, kind: 'logo' | 'favicon') {
    const file = e.target.files?.[0];
    if (!file) return;
    if (kind === 'favicon' && file.size > 256 * 1024) {
      toast('Favicon must be 256 KB or smaller');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast('Logo file must be 2 MB or smaller');
      return;
    }
    setLogoUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch<{ branding: BillingBrandingDto }>('/api/v1/billing/branding/' + kind, {
        method: 'POST',
        body: fd,
      });
      const field = kind === 'favicon' ? 'faviconUrl' : 'logoUrl';
      setBranding(prev => prev && { ...prev, [field]: res.branding[field] });
      void queryClient.invalidateQueries({ queryKey: ['site-branding'] });
      void numberingQuery.refetch();
      toast(kind === 'favicon' ? 'Favicon uploaded' : 'Company logo uploaded');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to upload image');
    } finally {
      setLogoUploading(false);
      e.target.value = '';
    }
  }

  function addTax(e: FormEvent) {
    e.preventDefault();
    if (!taxName.trim() || !taxCode.trim()) return;
    mut.createTaxRate.mutate(
      {
        name: taxName.trim(),
        code: taxCode.trim().toUpperCase(),
        rateBps: Math.round((Number(taxRatePct) || 0) * 100),
        taxType,
        isDefault: false,
        isActive: true,
        description: '',
      },
      {
        onSuccess: () => {
          setTaxName('');
          setTaxCode('');
        },
      },
    );
  }

  function saveCurrency(e: FormEvent) {
    e.preventDefault();
    const meta = CURRENCY_META[currCode] ?? { name: currCode, symbol: currCode, decimals: 2 };
    const rateMicros = Math.max(1, Math.round((Number(currRate) || 1) * 1_000_000));
    mut.upsertCurrency.mutate({
      code: currCode,
      name: meta.name,
      symbol: meta.symbol,
      decimals: meta.decimals,
      exchangeRateMicros: rateMicros,
      isBase: false,
      isActive: true,
    });
  }

  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <h1>Billing, Numbering & PDF Engine</h1>
        <p className="lead">Configure atomic document numbering, PDF print templates, bank transfer details, multi-tax rates, and currencies.</p>
      </div>

      <div className="tabs">
        <button type="button" className={`tab ${subTab === 'numbering' ? 'on' : ''}`} onClick={() => setSubTab('numbering')}>
          <Hash size={14} /> Document Numbering
        </button>
        <button type="button" className={`tab ${subTab === 'pdf' ? 'on' : ''}`} onClick={() => setSubTab('pdf')}>
          <Palette size={14} /> PDF & Branding
        </button>
        <button type="button" className={`tab ${subTab === 'taxes' ? 'on' : ''}`} onClick={() => setSubTab('taxes')}>
          <FileText size={14} /> Tax Rates ({taxesQuery.data?.taxes.length ?? 0})
        </button>
        <button type="button" className={`tab ${subTab === 'currencies' ? 'on' : ''}`} onClick={() => setSubTab('currencies')}>
          <Coins size={14} /> Currencies ({currenciesQuery.data?.currencies.length ?? 0})
        </button>
      </div>

      {subTab === 'numbering' && (
        <div className="col" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {configs.map(c => (
              <button
                key={c.documentType}
                type="button"
                className={`btn btn-sm ${selectedDocType === c.documentType ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setSelectedDocType(c.documentType)}
              >
                {DOCUMENT_TYPE_LABELS[c.documentType]}
              </button>
            ))}
          </div>

          <form onSubmit={saveNumbering} className="panel" style={{ padding: 16 }}>
            <div className="row" style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 8, background: 'var(--surface-2)' }}>
              <div>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  Live Preview ({DOCUMENT_TYPE_LABELS[selectedDocType]})
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: 2 }}>{livePreview}</div>
              </div>
              <span className="sp" />
              <div className="field" style={{ width: 120, margin: 0 }}>
                <label className="label">Test client code</label>
                <input className="input" style={{ height: 28, fontSize: 12 }} value={sampleClientCode} onChange={e => setSampleClientCode(e.target.value)} />
              </div>
            </div>

            <div className="grid2" style={{ gap: 12 }}>
              <div className="field">
                <label className="label">Numbering mode</label>
                <select className="input" value={mode} onChange={e => setMode(e.target.value as NumberingMode)} disabled={!canManage}>
                  {NUMBERING_MODES.map(m => (
                    <option key={m} value={m}>
                      {m === 'serial'
                        ? 'Serial / Sequential'
                        : m === 'date_serial'
                          ? 'Date + Serial Hybrid'
                          : m === 'random_alnum'
                            ? 'Random Alphanumeric (Unambiguous)'
                            : m === 'random_numeric'
                              ? 'Random Numeric'
                              : 'Custom Token Pattern'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Counter reset cycle</label>
                <select className="input" value={resetCycle} onChange={e => setResetCycle(e.target.value as NumberingResetCycle)} disabled={!canManage}>
                  {NUMBERING_RESET_CYCLES.map(r => (
                    <option key={r} value={r}>
                      {r === 'never' ? 'Never reset' : r === 'yearly' ? 'Reset yearly (Jan 1)' : 'Reset monthly (1st of month)'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Prefix</label>
                <input className="input" value={prefix} onChange={e => setPrefix(e.target.value)} placeholder="INV-" disabled={!canManage} />
              </div>
              <div className="field">
                <label className="label">Suffix (optional)</label>
                <input className="input" value={suffix} onChange={e => setSuffix(e.target.value)} placeholder="-NG" disabled={!canManage} />
              </div>
              <div className="field">
                <label className="label">Zero-padding digits</label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  className="input"
                  value={padding}
                  onChange={e => setPadding(Number(e.target.value) || 1)}
                  disabled={!canManage}
                />
              </div>
              <div className="field">
                <label className="label">Next sequence counter (override)</label>
                <input
                  type="number"
                  min={1}
                  className="input"
                  value={nextSequence}
                  onChange={e => setNextSequence(Math.max(1, Number(e.target.value) || 1))}
                  disabled={!canManage}
                />
              </div>
              {(mode === 'random_alnum' || mode === 'random_numeric' || mode === 'custom') && (
                <div className="field">
                  <label className="label">Random code length</label>
                  <input
                    type="number"
                    min={4}
                    max={16}
                    className="input"
                    value={randomLength}
                    onChange={e => setRandomLength(Number(e.target.value) || 6)}
                    disabled={!canManage}
                  />
                </div>
              )}
            </div>

            {mode === 'custom' && (
              <div className="field" style={{ marginTop: 12 }}>
                <label className="label">Custom pattern</label>
                <input className="input" value={customPattern} onChange={e => setCustomPattern(e.target.value)} disabled={!canManage} />
                <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  {PATTERN_TOKENS.map(tok => (
                    <button
                      key={tok}
                      type="button"
                      className="badge"
                      style={{ cursor: 'pointer', border: 'none' }}
                      onClick={() => setCustomPattern(p => `${p}${tok}`)}
                    >
                      {tok}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {canManage && (
              <div className="row" style={{ marginTop: 14 }}>
                <button type="submit" className="btn btn-primary" disabled={mut.updateNumbering.isPending}>
                  Save {DOCUMENT_TYPE_LABELS[selectedDocType]} format
                </button>
              </div>
            )}
          </form>
        </div>
      )}

      {subTab === 'pdf' && branding && (
        <form onSubmit={saveBranding} className="col" style={{ gap: 14 }}>
          <section className="panel col" style={{ gap: 14, padding: 18 }}>
            <strong>Application and shared links</strong>
            <label className="field">
              <span className="label">Application browser title</span>
              <input
                className="input"
                maxLength={80}
                value={branding.browserTitle ?? ''}
                placeholder="Use application default"
                disabled={!canManage}
                onChange={e => setBranding({ ...branding, browserTitle: e.target.value })}
              />
            </label>
            <div className="muted">Image uploads take effect immediately. Save to apply text changes or remove an image.</div>
            {(['logo', 'favicon'] as const).map(kind => {
              const icon = kind === 'favicon';
              const field = icon ? 'faviconUrl' : 'logoUrl';
              const url = branding[field];
              const label = icon ? 'Favicon' : 'Company logo';
              return (
                <div className="field" key={kind}>
                  <strong className="label">{label}</strong>
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                    {url && <img src={toSameOriginApiUrl(url)} alt={label} style={{ maxHeight: 48, maxWidth: 160, objectFit: 'contain' }} />}
                    {!icon && (
                      <input
                        className="input grow"
                        style={{ minWidth: 120 }}
                        aria-label="Logo URL"
                        value={url ?? ''}
                        disabled={!canManage}
                        placeholder="Logo URL for documents"
                        onChange={e => setBranding({ ...branding, logoUrl: e.target.value || null })}
                      />
                    )}
                    {canManage && (
                      <>
                        <label className="btn btn-secondary btn-sm brand-upload">
                          <Upload size={13} /> Upload {label.toLowerCase()}
                          <input
                            aria-label={'Upload ' + label.toLowerCase()}
                            type="file"
                            disabled={logoUploading || mut.updateBranding.isPending}
                            accept={icon ? 'image/png' : 'image/png,image/jpeg,image/webp'}
                            onChange={e => void handleImageUpload(e, kind)}
                          />
                        </label>
                        {url && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={logoUploading}
                            onClick={() => setBranding({ ...branding, [field]: null })}
                          >
                            Remove {label.toLowerCase()}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <small className="muted">
                    {icon ? 'Square PNG, 16–1024 px, up to 256 KB.' : 'Upload a PNG, JPEG or WebP up to 2 MB for documents, the workspace and link previews.'}
                  </small>
                </div>
              );
            })}
            <div className="field">
              <strong className="label">Knowledge base and link preview</strong>
              <p className="muted">
                Shared documents automatically introduce the sender, recipient and current status. This public text appears on the knowledge base and in link
                previews. Leave out private details.
              </p>
              {canManage ? (
                <RichTextEditor
                  value={branding.shareHtml ?? ''}
                  onChange={shareHtml => setBranding(prev => prev && { ...prev, shareHtml })}
                  showMergeFields={false}
                  minHeight={100}
                />
              ) : (
                <SafeHtml html={branding.shareHtml ?? ''} />
              )}
              <small className="muted">{branding.shareHtml?.length ?? 0} / 4000 characters including formatting</small>
            </div>
            {canManage && (
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={mut.updateBranding.isPending || logoUploading || (branding.shareHtml?.length ?? 0) > 4000}
                >
                  Save branding
                </button>
              </div>
            )}
          </section>
          <div className="panel" style={{ padding: 16 }}>
            <strong style={{ display: 'block', marginBottom: 10 }}>Default PDF Print Template</strong>
            <div className="grid2" style={{ gap: 10 }}>
              {PDF_TEMPLATES.map(key => {
                const meta = TEMPLATE_META[key];
                const active = branding.defaultTemplate === key;
                return (
                  <div
                    key={key}
                    className={`tcard ${active ? 'on' : ''}`}
                    style={{ textAlign: 'left', padding: 12, cursor: 'pointer' }}
                    onClick={() => setBranding({ ...branding, defaultTemplate: key })}
                  >
                    <div className="row" style={{ gap: 6 }}>
                      <strong>{meta.label}</strong>
                      <span className="sp" />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        onClick={e => {
                          e.stopPropagation();
                          setPreviewTemplate(key);
                        }}
                      >
                        <Eye size={11} /> Preview
                      </button>
                      {active && <Check size={14} />}
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                      {meta.desc}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid2" style={{ gap: 12, marginTop: 14 }}>
              <div className="field">
                <label className="label">Paper size</label>
                <select
                  className="input"
                  value={branding.paperSize}
                  onChange={e => setBranding({ ...branding, paperSize: e.target.value as PaperSize })}
                  disabled={!canManage}
                >
                  <option value="A4">A4 (210 × 297 mm)</option>
                  <option value="Letter">US Letter (8.5 × 11 in)</option>
                </select>
              </div>
              <div className="field">
                <label className="label">Brand accent color</label>
                <div className="row" style={{ gap: 8 }}>
                  <input
                    type="color"
                    value={branding.brandColor}
                    onChange={e => setBranding({ ...branding, brandColor: e.target.value })}
                    style={{ width: 40, height: 34, border: 'none', background: 'none' }}
                    disabled={!canManage}
                  />
                  <input
                    className="input grow"
                    value={branding.brandColor}
                    onChange={e => setBranding({ ...branding, brandColor: e.target.value })}
                    disabled={!canManage}
                  />
                </div>
              </div>
              <div className="field">
                <label className="label">Company VAT / TIN</label>
                <input
                  className="input"
                  value={branding.taxId}
                  onChange={e => setBranding({ ...branding, taxId: e.target.value })}
                  placeholder="TIN-123456"
                  disabled={!canManage}
                />
              </div>
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <label className="label">Company Address</label>
              <textarea
                className="input"
                rows={2}
                value={branding.companyAddress}
                onChange={e => setBranding({ ...branding, companyAddress: e.target.value })}
                disabled={!canManage}
              />
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <label className="label">Bank Transfer / Payment Instructions (shown on PDFs & Public URLs)</label>
              <textarea
                className="input"
                rows={3}
                value={branding.bankDetails}
                onChange={e => setBranding({ ...branding, bankDetails: e.target.value })}
                placeholder={'Bank: GTBank\nAccount Name: CRM Studio Ltd\nAccount Number: 0123456789'}
                disabled={!canManage}
              />
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <label className="label">Default Invoice Terms</label>
              <textarea
                className="input"
                rows={2}
                value={branding.defaultInvoiceTerms}
                onChange={e => setBranding({ ...branding, defaultInvoiceTerms: e.target.value })}
                disabled={!canManage}
              />
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <label className="label">Document Footer Text</label>
              <input
                className="input"
                value={branding.footerText}
                onChange={e => setBranding({ ...branding, footerText: e.target.value })}
                disabled={!canManage}
              />
            </div>

            {canManage && (
              <div style={{ marginTop: 14 }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={mut.updateBranding.isPending || logoUploading || (branding.shareHtml?.length ?? 0) > 4000}
                >
                  Save PDF & Branding Settings
                </button>
              </div>
            )}
          </div>
        </form>
      )}

      {subTab === 'taxes' && (
        <div className="col" style={{ gap: 12 }}>
          <form onSubmit={addTax} className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input className="input grow" placeholder="Tax name (e.g. VAT 7.5%)" value={taxName} onChange={e => setTaxName(e.target.value)} required />
              <input className="input" style={{ width: 90 }} placeholder="Code" value={taxCode} onChange={e => setTaxCode(e.target.value)} required />
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                className="input"
                style={{ width: 90 }}
                placeholder="Rate %"
                value={taxRatePct}
                onChange={e => setTaxRatePct(e.target.value)}
                required
              />
              <select className="input" style={{ width: 140 }} value={taxType} onChange={e => setTaxType(e.target.value as TaxType)}>
                <option value="standard">Standard (VAT)</option>
                <option value="compound">Compound</option>
                <option value="withholding">Withholding (WHT)</option>
              </select>
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={13} /> Add tax
              </button>
            </div>
          </form>

          <section className="panel">
            {(taxesQuery.data?.taxes ?? []).map(t => (
              <div key={t.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <strong>
                    {t.name} <code>{t.code}</code>
                  </strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {t.taxType === 'withholding'
                      ? 'Deducts from payable total (WHT)'
                      : t.taxType === 'compound'
                        ? 'Compounds on top of base taxes'
                        : 'Standard percentage tax'}
                  </span>
                </div>
                <span className="badge">{(t.rateBps / 100).toFixed(2)}%</span>
                {t.isDefault && <span className="badge green">Default</span>}
                <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteTaxRate.mutate(t.id)} aria-label="Delete tax">
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </section>
        </div>
      )}

      {subTab === 'currencies' && (
        <div className="col" style={{ gap: 12 }}>
          {canManage && (
            <form onSubmit={saveCurrency} className="panel" style={{ padding: 14 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <select className="input" style={{ width: 160 }} value={currCode} onChange={e => setCurrCode(e.target.value)}>
                  {Object.entries(CURRENCY_META).map(([code, meta]) => (
                    <option key={code} value={code}>
                      {code} ({meta.symbol}) — {meta.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  className="input"
                  style={{ width: 170 }}
                  placeholder="Rate to base currency"
                  value={currRate}
                  onChange={e => setCurrRate(e.target.value)}
                  required
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={13} /> Save rate
                </button>
              </div>
            </form>
          )}

          <section className="panel">
            {(currenciesQuery.data?.currencies ?? []).map(c => (
              <div key={c.code} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <strong>
                    {c.code} ({c.symbol}) — {c.name}
                  </strong>
                  <span className="faint" style={{ fontSize: 12 }}>
                    Exchange rate: {(c.exchangeRateMicros / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 4 })}× base
                  </span>
                </div>
                {c.isBase ? (
                  <span className="badge green">Base Currency</span>
                ) : (
                  canManage && (
                    <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteCurrency.mutate(c.code)} aria-label="Delete currency">
                      <Trash2 size={13} />
                    </button>
                  )
                )}
              </div>
            ))}
          </section>
        </div>
      )}
      {previewTemplate && branding && (
        <DocumentPreviewModal
          open={Boolean(previewTemplate)}
          title={`PDF Template Preview — ${TEMPLATE_META[previewTemplate].label}`}
          subtitle="Live preview reflecting your current branding edits (even before saving)"
          htmlUrl={`/api/v1/billing/templates/${previewTemplate}/preview`}
          postBody={{
            paperSize: branding.paperSize,
            brandColor: branding.brandColor,
            logoUrl: branding.logoUrl,
            companyAddress: branding.companyAddress,
            taxId: branding.taxId,
            bankDetails: branding.bankDetails,
            footerText: branding.footerText,
            defaultInvoiceTerms: branding.defaultInvoiceTerms,
          }}
          pdfUrl={`/api/v1/billing/templates/${previewTemplate}/preview.pdf?download=1`}
          pdfFilename={`sample-${previewTemplate}.pdf`}
          onClose={() => setPreviewTemplate(null)}
        />
      )}
    </div>
  );
}
