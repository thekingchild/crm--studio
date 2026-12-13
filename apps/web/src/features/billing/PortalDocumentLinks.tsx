import { Download } from 'lucide-react';

export function PortalDocumentLinks({
  invoiceId,
  creditNoteId,
  paymentId,
  label,
  allowDownloads,
}: {
  invoiceId?: string;
  creditNoteId?: string;
  paymentId?: string;
  label: string;
  allowDownloads: boolean;
}) {
  if (!invoiceId && !creditNoteId) return <>{label}</>;
  const doc = creditNoteId ? 'credit-note/portal-' + creditNoteId : 'invoice/portal-' + invoiceId;
  const receipt = paymentId && allowDownloads;
  const view = receipt ? 'receipt/portal-' + invoiceId + '/' + paymentId : doc;
  const pdf = receipt ? doc + '/payments/' + paymentId + '/receipt' : doc;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <a href={'/p/' + view} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', fontWeight: 600, overflowWrap: 'anywhere' }}>
        {label}
      </a>
      {allowDownloads && (
        <a
          className="btn btn-secondary btn-sm"
          aria-label={'Download ' + label + ' PDF'}
          href={'/api/v1/public/' + pdf + '/pdf'}
          target="_blank"
          rel="noreferrer"
        >
          <Download size={12} />
          PDF
        </a>
      )}
    </span>
  );
}
