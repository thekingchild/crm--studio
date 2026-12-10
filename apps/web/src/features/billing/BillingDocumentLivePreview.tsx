import {
  computeDocumentTotals,
  computeEstimateDepositMinor,
  formatMoney,
  toMinorUnits,
  type BillingBrandingDto,
  type CustomerDto,
  type DiscountTiming,
  type DiscountType,
  type EstimateDepositType,
  type PdfTemplateKey,
  type TaxRateDto,
} from '@crm-studio/shared';
import { toLineItemInputs, type EditableLineItem } from './LineItemsEditor.js';

export function BillingDocumentLivePreview({
  docKind,
  documentNumber,
  templateKey,
  branding,
  workspaceName,
  customer,
  issueDate,
  secondaryDateLabel,
  secondaryDateValue,
  currency,
  items,
  taxes,
  discountType,
  discountInput,
  discountTiming,
  adjustmentMajor,
  depositType,
  depositInput,
  notes,
  terms,
}: {
  docKind: 'INVOICE' | 'ESTIMATE' | 'CREDIT NOTE';
  documentNumber?: string;
  templateKey: PdfTemplateKey;
  branding?: BillingBrandingDto | null;
  workspaceName?: string;
  customer?: Pick<CustomerDto, 'companyName' | 'email' | 'phone' | 'taxId' | 'billingAddress'> | null;
  issueDate: string;
  secondaryDateLabel: string;
  secondaryDateValue: string;
  currency: string;
  items: EditableLineItem[];
  taxes: TaxRateDto[];
  discountType: DiscountType;
  discountInput: string;
  discountTiming: DiscountTiming;
  adjustmentMajor: string;
  depositType?: EstimateDepositType;
  depositInput?: string;
  notes?: string;
  terms?: string;
}) {
  const accent = branding?.brandColor || '#4b5bd6';
  const taxMap = new Map(taxes.map(t => [t.id, t]));
  const parsed = toLineItemInputs(items, currency);
  const discountValue =
    discountType === 'percent'
      ? Math.round((Number(discountInput) || 0) * 100)
      : discountType === 'fixed'
        ? toMinorUnits(Number(discountInput) || 0, currency)
        : 0;
  const adjustmentMinor = toMinorUnits(Number(adjustmentMajor) || 0, currency);

  const totals = computeDocumentTotals({
    items: parsed.map(it => ({
      itemType: it.itemType ?? 'item',
      quantity: it.quantity,
      unitPriceMinor: it.unitPriceMinor,
      discountBps: it.discountBps,
      isSelected: it.isSelected,
      taxes: (it.taxRateIds ?? [])
        .map(id => taxMap.get(id))
        .filter((t): t is TaxRateDto => Boolean(t))
        .map(t => ({
          id: t.id,
          name: t.name,
          rateBps: t.rateBps,
          isCompound: t.taxType === 'compound',
          isWithholding: t.taxType === 'withholding',
        })),
    })),
    discountType,
    discountValue,
    discountTiming,
    adjustmentMinor,
  });

  const depositValue =
    depositType === 'percent'
      ? Math.round((Number(depositInput) || 0) * 100)
      : depositType === 'fixed'
        ? toMinorUnits(Number(depositInput) || 0, currency)
        : 0;
  const depositMinor =
    docKind === 'ESTIMATE' && depositType ? computeEstimateDepositMinor(totals.totalMinor, depositType, depositValue) : 0;

  const isBold = templateKey === 'bold_brand';
  const isExecutive = templateKey === 'executive_classic';
  const isCompact = templateKey === 'compact';

  const initials =
    (workspaceName || 'CRM Studio')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => w[0]?.toUpperCase() ?? '')
      .join('') || 'CR';

  let visibleRowNum = 0;

  return (
    <div
      style={{
        background: '#ffffff',
        color: '#0f172a',
        border: '1px solid #cbd5e1',
        borderRadius: 10,
        overflow: 'hidden',
        boxShadow: '0 4px 16px rgba(15, 23, 42, 0.06)',
        fontSize: isCompact ? 11.5 : 12,
        lineHeight: 1.45,
      }}
    >
      {/* Header per template */}
      {isBold ? (
        <div
          style={{
            background: `linear-gradient(135deg, ${accent} 0%, #1e1b4b 145%)`,
            color: '#fff',
            padding: '18px 20px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <div>
            {branding?.logoUrl ? (
              <div style={{ background: '#fff', padding: '4px 8px', borderRadius: 6, display: 'inline-block', marginBottom: 6 }}>
                <img src={branding.logoUrl} alt="" style={{ maxHeight: 28, maxWidth: 120, objectFit: 'contain', display: 'block' }} />
              </div>
            ) : (
              <div
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 7,
                  background: '#fff',
                  color: accent,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 6,
                }}
              >
                {initials}
              </div>
            )}
            <div style={{ fontWeight: 700, fontSize: 14 }}>{workspaceName || 'CRM Studio'}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontWeight: 900, fontSize: 18, letterSpacing: '0.04em' }}>{docKind}</div>
            <div style={{ fontSize: 11.5, opacity: 0.9 }}>{documentNumber || 'AUTO-NUMBER'}</div>
          </div>
        </div>
      ) : (
        <div
          style={{
            padding: '16px 20px',
            borderBottom: isExecutive ? `2px solid ${accent}` : '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <div>
            {branding?.logoUrl ? (
              <img src={branding.logoUrl} alt="" style={{ maxHeight: 32, maxWidth: 140, objectFit: 'contain', marginBottom: 6, display: 'block' }} />
            ) : (
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  background: accent,
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: 11.5,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 6,
                }}
              >
                {initials}
              </div>
            )}
            <div style={{ fontWeight: 700, fontSize: 14 }}>{workspaceName || 'CRM Studio'}</div>
            {branding?.companyAddress && <div style={{ color: '#64748b', fontSize: 10.5, whiteSpace: 'pre-line' }}>{branding.companyAddress}</div>}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontWeight: 800, fontSize: 16, color: accent, letterSpacing: '0.03em' }}>{docKind}</div>
            <div style={{ fontFamily: 'monospace', fontSize: 11.5, color: '#334155', fontWeight: 600 }}>{documentNumber || 'PREVIEW'}</div>
            <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 4 }}>
              Issue: {issueDate || '—'} · {secondaryDateLabel}: {secondaryDateValue || '—'}
            </div>
          </div>
        </div>
      )}

      {/* Customer & Meta */}
      <div style={{ padding: '14px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 14, fontSize: 11.5 }}>
          <div>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#64748b', fontWeight: 700 }}>Bill To</div>
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>{customer?.companyName || 'Select customer…'}</div>
            {customer?.email && <div style={{ color: '#64748b' }}>{customer.email}</div>}
            {customer?.taxId && <div style={{ color: '#64748b' }}>Tax ID: {customer.taxId}</div>}
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#64748b', fontWeight: 700 }}>Currency</div>
            <div style={{ fontWeight: 700 }}>{currency}</div>
            {isBold && (
              <div style={{ color: '#64748b', marginTop: 2 }}>
                {issueDate || '—'} · {secondaryDateLabel}: {secondaryDateValue || '—'}
              </div>
            )}
          </div>
        </div>

        {/* Line Items Table */}
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: isCompact ? 11 : 11.5 }}>
          <thead>
            <tr style={{ background: isBold ? accent : '#f8fafc', color: isBold ? '#fff' : '#475569' }}>
              {isCompact && <th style={{ textAlign: 'right', padding: '6px 6px', width: 26 }}>#</th>}
              <th style={{ textAlign: 'left', padding: '6px 8px' }}>Item</th>
              <th style={{ textAlign: 'right', padding: '6px 6px' }}>Qty</th>
              <th style={{ textAlign: 'right', padding: '6px 8px' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {parsed.length === 0 ? (
              <tr>
                <td colSpan={isCompact ? 4 : 3} style={{ padding: 14, textAlign: 'center', color: '#94a3b8' }}>
                  Add line items to preview document totals…
                </td>
              </tr>
            ) : (
              parsed.map((it, idx) => {
                if (it.itemType === 'section') {
                  return (
                    <tr key={`${idx}-${it.name}`}>
                      <td
                        colSpan={isCompact ? 4 : 3}
                        style={{
                          background: '#f1f5f9',
                          padding: '6px 8px',
                          borderTop: '1px solid #cbd5e1',
                          borderBottom: '1px solid #cbd5e1',
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#1e293b' }}>
                          {it.name}
                        </div>
                        {it.description && <div style={{ fontSize: 10.5, color: '#64748b' }}>{it.description}</div>}
                      </td>
                    </tr>
                  );
                }
                visibleRowNum += 1;
                const netMinor = totals.lineTotalsMinor[idx] ?? 0;
                return (
                  <tr key={`${idx}-${it.name}`} style={{ borderBottom: '1px solid #eef2f6' }}>
                    {isCompact && <td style={{ textAlign: 'right', padding: '6px', color: '#64748b' }}>{visibleRowNum}</td>}
                    <td style={{ padding: '6px 8px' }}>
                      <div style={{ fontWeight: 600 }}>
                        {it.name}{' '}
                        {it.isOptional && (
                          <span style={{ fontSize: 9.5, background: '#f1f5f9', padding: '1px 5px', borderRadius: 4, color: '#475569' }}>Optional</span>
                        )}
                      </div>
                      {it.description && <div style={{ fontSize: 10.5, color: '#64748b', whiteSpace: 'pre-line' }}>{it.description}</div>}
                    </td>
                    <td style={{ textAlign: 'right', padding: '6px', whiteSpace: 'nowrap' }}>
                      {it.quantity} {it.unit}
                    </td>
                    <td style={{ textAlign: 'right', padding: '6px 8px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {formatMoney(netMinor, currency)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {/* Totals */}
        <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
          <div style={{ width: '100%', maxWidth: 230, fontSize: 11.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', color: '#475569' }}>
              <span>Subtotal</span>
              <span>{formatMoney(totals.subtotalMinor, currency)}</span>
            </div>
            {totals.discountMinor > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', color: '#475569' }}>
                <span>Discount</span>
                <span>-{formatMoney(totals.discountMinor, currency)}</span>
              </div>
            )}
            {totals.taxBreakdown.map(t => (
              <div key={`${t.name}-${t.rateBps}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', color: '#475569' }}>
                <span>
                  {t.name}
                  {t.isWithholding ? ' (WHT)' : ''}
                </span>
                <span>{formatMoney(t.amountMinor, currency)}</span>
              </div>
            ))}
            {totals.adjustmentMinor !== 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', color: '#475569' }}>
                <span>Adjustment</span>
                <span>{formatMoney(totals.adjustmentMinor, currency)}</span>
              </div>
            )}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '6px 0 2px',
                marginTop: 4,
                borderTop: `1.5px solid ${accent}`,
                fontWeight: 800,
                fontSize: 13,
              }}
            >
              <span>Total</span>
              <span>{formatMoney(totals.totalMinor, currency)}</span>
            </div>
            {depositMinor > 0 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '5px 8px',
                  marginTop: 6,
                  borderRadius: 6,
                  background: '#eef2ff',
                  color: '#3730a3',
                  fontWeight: 700,
                  fontSize: 11.5,
                }}
              >
                <span>Deposit Due on Accept</span>
                <span>{formatMoney(depositMinor, currency)}</span>
              </div>
            )}
          </div>
        </div>

        {(notes?.trim() || terms?.trim()) && (
          <div style={{ marginTop: 14, padding: '8px 10px', background: '#f8fafc', borderRadius: 6, fontSize: 10.5, color: '#475569' }}>
            {notes?.trim() && (
              <div>
                <strong>Notes:</strong> {notes}
              </div>
            )}
            {terms?.trim() && (
              <div style={{ marginTop: notes?.trim() ? 4 : 0 }}>
                <strong>Terms:</strong> {terms}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
