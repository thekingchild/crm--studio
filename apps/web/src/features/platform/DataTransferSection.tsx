import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';

type ImportEntity = 'customers' | 'leads' | 'catalog' | 'expenses';
type ExportEntity = 'customers' | 'leads' | 'catalog' | 'expenses' | 'invoices';

interface ImportResponse {
  dryRun: boolean;
  entity: string;
  detectedHeaders: string[];
  suggestedMapping: Record<string, string>;
  appliedMapping: Record<string, string>;
  totalRows: number;
  validRows: number;
  matches?: { row: number; name: string; fields: string[] }[];
  importedCount: number;
  skippedCount: number;
  errors: Array<{ row: number; error: string }>;
  preview: Array<Record<string, unknown>>;
}

const TARGET_FIELDS: Record<ImportEntity, Array<{ key: string; label: string; required?: boolean }>> = {
  customers: [
    { key: 'companyName', label: 'Company Name', required: true },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'whatsappPhone', label: 'WhatsApp Phone' },
    { key: 'website', label: 'Website' },
    { key: 'currency', label: 'Currency (e.g. NGN, USD)' },
    { key: 'taxId', label: 'Tax ID' },
    { key: 'status', label: 'Status (active/inactive)' },
    { key: 'notes', label: 'Notes' },
  ],
  leads: [
    { key: 'name', label: 'Lead / Deal Name', required: true },
    { key: 'company', label: 'Company Name' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'value', label: 'Estimated Value' },
    { key: 'currency', label: 'Currency' },
    { key: 'notes', label: 'Notes' },
  ],
  catalog: [
    { key: 'name', label: 'Item Name', required: true },
    { key: 'sku', label: 'SKU / Code' },
    { key: 'unitPrice', label: 'Unit Price' },
    { key: 'unit', label: 'Unit (e.g. hour, unit)' },
    { key: 'currency', label: 'Currency' },
    { key: 'category', label: 'Category' },
    { key: 'description', label: 'Description' },
  ],
  expenses: [
    { key: 'title', label: 'Expense Title', required: true },
    { key: 'amount', label: 'Amount', required: true },
    { key: 'reference', label: 'Vendor / Reference' },
    { key: 'paymentMode', label: 'Payment Mode' },
    { key: 'currency', label: 'Currency' },
    { key: 'expenseDate', label: 'Date (YYYY-MM-DD)' },
    { key: 'isBillable', label: 'Billable (true/false)' },
    { key: 'notes', label: 'Notes' },
  ],
};

const SAMPLE_CSV: Record<ImportEntity, string> = {
  customers:
    'companyName,email,phone,website,currency\nAcme Logistics Ltd,finance@acmelogistics.ng,+2348011112222,https://acmelogistics.ng,NGN\nNorthstar Media,billing@northstar.co,+14155550199,https://northstar.co,USD',
  leads: 'name,company,email,phone,value,currency\nWebsite Redesign,Kora Retail,amara@kora.ng,+2348090001111,1500000,NGN',
  catalog:
    'name,sku,unitPrice,unit,currency,category\nUI/UX Design Sprint,SRV-UX-01,450000,sprint,NGN,Design\nMonthly Hosting & SLA,SRV-OPS-01,85000,month,NGN,Infrastructure',
  expenses: 'title,reference,amount,currency,expenseDate,isBillable\nFigma Enterprise Seat,INV-FIGMA-01,45,USD,2026-06-01,false',
};

export function DataTransferSection() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [entity, setEntity] = useState<ImportEntity>('customers');
  const [csvText, setCsvText] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dryResult, setDryResult] = useState<ImportResponse | null>(null);
  const [busy, setBusy] = useState(false);

  async function onPickFile(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setDryResult(null);
    setMapping({});
  }

  async function runImport(dryRun: boolean) {
    if (!csvText.trim()) {
      toast('Upload or paste CSV content first');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<ImportResponse>(`/api/v1/data/import/${entity}`, {
        method: 'POST',
        body: JSON.stringify({
          csvText,
          mapping: Object.keys(mapping).length > 0 ? mapping : undefined,
          dryRun,
        }),
      });
      setDryResult(res);
      if (dryRun) {
        setMapping(res.appliedMapping);
        toast(`Validated ${res.validRows} of ${res.totalRows} row(s)`);
      } else {
        toast(`Imported ${res.importedCount} ${entity} record(s)`);
        void qc.invalidateQueries({ queryKey: ['crm-customers'] });
        void qc.invalidateQueries({ queryKey: ['crm-leads-pipeline'] });
        void qc.invalidateQueries({ queryKey: ['crm-expenses'] });
        void qc.invalidateQueries({ queryKey: ['billing', 'catalog'] });
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  const exportEntities: Array<{ key: ExportEntity; label: string }> = [
    { key: 'customers', label: 'Customers CSV' },
    { key: 'leads', label: 'Leads Pipeline CSV' },
    { key: 'catalog', label: 'Product Catalog CSV' },
    { key: 'expenses', label: 'Expenses CSV' },
    { key: 'invoices', label: 'Invoices Ledger CSV' },
  ];

  return (
    <>
      <h1>CSV Import &amp; Export</h1>
      <p className="lead">Bulk-import customers, leads, catalog items, and expenses with interactive column mapping, or export any dataset to CSV.</p>

      <div className="sblock" style={{ marginTop: 0 }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 15 }}>One-Click CSV Export</h2>
        <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
          Download clean RFC 4180 spreadsheets compatible with Excel, Google Sheets, QuickBooks, and Xero.
        </p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {exportEntities.map(e => (
            <a key={e.key} href={`/api/v1/data/export/${e.key}`} download className="btn btn-secondary btn-sm">
              <Download size={14} /> {e.label}
            </a>
          ))}
        </div>
      </div>

      <div className="sblock" style={{ marginTop: 18 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 15 }}>CSV Bulk Importer</h2>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-3)' }}>
              Upload a `.csv` file, preview column mapping &amp; row validation, then confirm import.
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <select
              className="input"
              style={{ width: 'auto', height: 32, fontSize: 13 }}
              value={entity}
              onChange={e => {
                setEntity(e.target.value as ImportEntity);
                setDryResult(null);
                setMapping({});
              }}
            >
              <option value="customers">Customers</option>
              <option value="leads">Leads Pipeline</option>
              <option value="catalog">Product / Service Catalog</option>
              <option value="expenses">Expenses</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setCsvText(SAMPLE_CSV[entity]);
                setDryResult(null);
                setMapping({});
              }}
            >
              <FileSpreadsheet size={14} /> Load sample CSV
            </button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={e => void onPickFile(e.target.files?.[0])} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()}>
              <Upload size={14} /> Choose CSV file
            </button>
          </div>
        </div>

        <textarea
          className="input"
          rows={6}
          placeholder="Paste CSV content here or choose a .csv file above…"
          value={csvText}
          onChange={e => {
            setCsvText(e.target.value);
            setDryResult(null);
          }}
          style={{ fontFamily: 'monospace', fontSize: 12, width: '100%', resize: 'vertical' }}
        />

        {dryResult && dryResult.detectedHeaders.length > 0 && (
          <div style={{ marginTop: 14, padding: 12, borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Column Mapping</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
              {TARGET_FIELDS[entity].map(field => (
                <div key={field.key} className="field" style={{ margin: 0 }}>
                  <label className="label" style={{ fontSize: 11.5 }}>
                    {field.label} {field.required ? '*' : ''}
                  </label>
                  <select
                    className="input"
                    style={{ height: 30, fontSize: 12 }}
                    value={mapping[field.key] ?? ''}
                    onChange={e => setMapping(prev => ({ ...prev, [field.key]: e.target.value }))}
                  >
                    <option value="">— Skip —</option>
                    {dryResult.detectedHeaders.map(h => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" disabled={busy || !csvText.trim()} onClick={() => void runImport(true)}>
            {busy ? 'Validating…' : 'Validate & Preview (Dry Run)'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !csvText.trim() || (dryResult !== null && dryResult.validRows === 0)}
            onClick={() => void runImport(false)}
          >
            <CheckCircle2 size={14} /> {busy ? 'Importing…' : `Import ${dryResult ? dryResult.validRows : ''} Record(s)`}
          </button>
        </div>

        {dryResult && (
          <div style={{ marginTop: 14, fontSize: 13 }}>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <span className="badge">Total rows: {dryResult.totalRows}</span>
              <span className="badge" style={{ background: 'var(--green-soft)', color: 'var(--green)' }}>
                Valid: {dryResult.validRows}
              </span>
              {dryResult.importedCount > 0 && (
                <span className="badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                  Imported: {dryResult.importedCount}
                </span>
              )}
              {dryResult.errors.length > 0 && (
                <span className="badge" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>
                  Errors: {dryResult.errors.length}
                </span>
              )}
            </div>
            {!!dryResult.matches?.length && (
              <div role="status">
                <strong>Possible duplicates ({dryResult.matches.length})</strong>
                <p>Importing creates separate records. Review these rows first.</p>
                {dryResult.matches.map(m => (
                  <p key={m.row}>
                    Row {m.row} · {m.name} · {m.fields.join(', ')}
                  </p>
                ))}
              </div>
            )}
            {dryResult.errors.length > 0 && (
              <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: 'var(--red)', fontSize: 12 }}>
                {dryResult.errors.slice(0, 10).map((e, i) => (
                  <li key={i}>
                    Row {e.row}: {e.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </>
  );
}
