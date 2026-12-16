import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { documentMaxBytes, documentBalances, statementMinor, type DocumentReview, type DocumentField } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useLocale } from '../../components/Localization.js';
import { useAuth } from '../auth/AuthContext.js';
import { expenseAmount } from './ExpenseApprovals.js';

export const documentsPath = '/api/v1/assistant/documents';
export type ReviewState = {
  source: DocumentReview;
  name: string;
  tax: string;
  lines: { description: string; amount: string; source?: DocumentField<unknown> }[];
};

export function ReadDocumentButton({ loaded }: { loaded: (review: ReviewState) => void }) {
  const { session } = useAuth();
  const { t } = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const available = useQuery({
    enabled: !session?.demoVisitor,
    queryKey: ['document-reader', session?.workspace.id, session?.user.id],
    queryFn: ({ signal }) => apiFetch<{ enabled: boolean }>(documentsPath, { signal }),
    gcTime: 0,
    retry: false,
  });
  if (!available.data?.enabled) return null;
  async function read(file: File) {
    setError('');
    if (!file.size || file.size > documentMaxBytes) {
      setError('Choose a PDF, PNG or JPEG up to 5 MB.');
      return;
    }
    setBusy(true);
    try {
      const source = await apiFetch<DocumentReview>(documentsPath + '/extract', {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      if (!input.current) return;
      const amount = (n: number | null) => (n === null ? '' : expenseAmount(n, source.currency.value ?? ''));
      const lines = source.lines.map(line => ({ description: line.value!.description, amount: amount(line.value!.amountMinor), source: line }));
      loaded({ source, name: file.name, tax: amount(source.tax.value), lines: lines.length ? lines : [{ description: '', amount: '' }] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Document review unavailable.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="col" style={{ gap: 4, maxWidth: 310 }}>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={t('Invoice or receipt')}
        accept="application/pdf,image/png,image/jpeg"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => input.current?.click()}>
        <ScanLine size={15} />
        {t(busy ? 'Reading document…' : 'Read invoice or receipt')}
      </button>
      <small className="muted">{t('PDF, PNG or JPEG · 5 MB · 5 pages')}</small>
      {error && <small role="alert">{t(error)}</small>}
    </div>
  );
}
export function correctedValues(review: ReviewState, currency: string, amount: string, rate: string) {
  const lines = review.lines.map(line => ({ description: line.description.trim(), amountMinor: statementMinor(line.amount, currency) ?? -1 }));
  const taxMinor = statementMinor(review.tax, currency) ?? -1;
  const total = statementMinor(amount, currency) ?? 0;
  const bps = statementMinor(rate, 'USD') ?? -1;
  const balanced = lines.every(line => !!line.description) && documentBalances(total, taxMinor, bps, lines);
  return { lines, taxMinor, balanced, bps };
}
const warnings = {
  ambiguousDate: 'Date is unclear. Check the original and enter the correct date.',
  currency: 'Currency is missing or ambiguous. Enter the currency and amounts from the original.',
  conflict: 'The printed amounts disagree. Check all net lines, tax and total.',
  lines: 'Check for missing items. Enter up to 20 net lines.',
  ocr: 'Text was read from an image. Verify each field.',
};
function Evidence({ field }: { field: DocumentField<unknown> }) {
  const { t } = useLocale();
  return (
    <small style={{ overflowWrap: 'anywhere' }}>
      <span className={'badge ' + (field.confidence === 'high' ? 'green' : 'amber')}>
        {t(field.confidence === 'high' ? 'High confidence' : field.confidence === 'review' ? 'Check source' : 'Missing')}
      </span>
      {field.page !== null && (
        <>
          {' '}
          {t('Page {page}', { page: field.page })} · {field.evidence}
        </>
      )}
    </small>
  );
}
export function DocumentFields({ review, update }: { review: ReviewState; update: (value: ReviewState) => void }) {
  const { t } = useLocale();
  const { source, lines } = review;
  const changeLine = (index: number, patch: Partial<ReviewState['lines'][number]>) =>
    update({ ...review, lines: lines.map((l, i) => (index === i ? { ...l, ...patch } : l)) });
  return (
    <section
      aria-label={t('Document review')}
      className="col"
      style={{ gap: 10, padding: 12, background: 'var(--surface-2)', borderRadius: 'var(--r)', marginBottom: 14, overflowWrap: 'anywhere' }}
    >
      <strong>
        {t('Document review')} · {review.name}
      </strong>
      <small>{t('Check the source excerpts below. Correct the expense fields before saving. Attach the original separately if needed.')}</small>
      {source.duplicate && <strong role="alert">{t('Possible duplicate. Check existing expenses and vendor bills.')}</strong>}
      {source.warnings.map(w => (
        <strong key={w} role="alert">
          {t(warnings[w])}
        </strong>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(230px,100%),1fr))', gap: 10 }}>
        {(['vendor', 'date', 'currency', 'reference', 'tax', 'total'] as const).map(key => (
          <div key={key} className="col" style={{ gap: 3 }}>
            <strong>{t({ vendor: 'Vendor', date: 'Date', currency: 'Currency', reference: 'Reference', tax: 'Tax', total: 'Total' }[key])}</strong>
            <Evidence field={source[key]} />
          </div>
        ))}
      </div>
      <strong>{t('Net line items')}</strong>
      {lines.map((line, i) => (
        <div key={i} className="col" style={{ gap: 3 }}>
          <div className="record-labels">
            <input
              aria-label={t('Item {number}', { number: i + 1 })}
              className="input"
              style={{ flex: '2 1 170px', minWidth: 0 }}
              required
              maxLength={100}
              value={line.description}
              onChange={e => changeLine(i, { description: e.target.value })}
            />
            <input
              aria-label={t('Net amount {number}', { number: i + 1 })}
              className="input"
              style={{ flex: '1 1 110px', minWidth: 0 }}
              inputMode="decimal"
              required
              value={line.amount}
              onChange={e => changeLine(i, { amount: e.target.value })}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={lines.length === 1}
              onClick={() => update({ ...review, lines: lines.filter((_, idx) => idx !== i) })}
            >
              {t('Remove')}
            </button>
          </div>
          {line.source && <Evidence field={line.source} />}
        </div>
      ))}
      <div className="record-labels">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={lines.length >= 20}
          onClick={() => update({ ...review, lines: [...lines, { description: '', amount: '' }] })}
        >
          {t('Add net line')}
        </button>
        <label>
          {t('Tax amount')}{' '}
          <input
            className="input"
            style={{ width: 125 }}
            inputMode="decimal"
            required
            value={review.tax}
            onChange={e => update({ ...review, tax: e.target.value })}
          />
        </label>
      </div>
      <small>{t('Enter the gross total in Amount. Net items plus tax must match it. Check the tax rate below. Use zero for no tax.')}</small>
    </section>
  );
}
