import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, Mail, MessageSquare, Send, X } from 'lucide-react';
import type { SendDocumentOptionsDto } from '@crm-studio/shared';
import { InternationalPhoneInput } from '../../components/PhoneInput.js';
import { useCustomer360 } from '../crm/useCrm.js';
import { apiFetch } from '../../lib/api.js';

export interface SendDocumentModalProps {
  open: boolean;
  docType: 'invoice' | 'estimate' | 'credit_note';
  docId: string;
  docNumber: string;
  customerId: string;
  customerName: string;
  amountFormatted: string;
  dueOrExpiryDate?: string;
  publicToken?: string;
  sending?: boolean;
  onPreviewPdf?: () => void;
  onClose: () => void;
  onSend: (options: SendDocumentOptionsDto) => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseEmailList(raw: string): { valid: string[]; invalid: string[] } {
  const parts = raw
    .split(/[,;\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    if (EMAIL_RE.test(p)) valid.push(p);
    else invalid.push(p);
  }
  return { valid, invalid };
}

export function SendDocumentModal({
  open,
  docType,
  docId,
  docNumber,
  customerId,
  customerName,
  amountFormatted,
  dueOrExpiryDate,
  sending = false,
  onPreviewPdf,
  onClose,
  onSend,
}: SendDocumentModalProps) {
  const c360 = useCustomer360(open && customerId ? customerId : null);
  const isInvoice = docType === 'invoice';
  const emailPreview = useQuery({
    queryKey: ['billing', 'invoice-send-preview', docId],
    queryFn: ({ signal }) => apiFetch<{ subject: string; attachPdf: boolean }>(`/api/v1/invoices/${docId}/send-preview`, { signal }),
    enabled: open && isInvoice,
    staleTime: 0,
  });

  const label = docType === 'invoice' ? 'Invoice' : docType === 'estimate' ? 'Estimate' : 'Credit Note';
  const defaultSubject = `${label} ${docNumber} (${amountFormatted})`;
  const defaultMessage =
    docType === 'invoice'
      ? `Hi ${customerName},\n\nPlease find attached Invoice ${docNumber} for ${amountFormatted}${dueOrExpiryDate ? `, due on ${dueOrExpiryDate}` : ''}.\n\nThank you for your business.`
      : docType === 'estimate'
        ? `Hi ${customerName},\n\nWe have prepared Estimate ${docNumber} (${amountFormatted})${dueOrExpiryDate ? `, valid until ${dueOrExpiryDate}` : ''}. You can review options and accept online via the link below.`
        : `Hi ${customerName},\n\nPlease find attached Credit Note ${docNumber} for ${amountFormatted}.`;

  const [recipientEmail, setRecipientEmail] = useState('');
  const [ccText, setCcText] = useState('');
  const [bccText, setBccText] = useState('');
  const [subjectOverride, setSubjectOverride] = useState<string | null>(null);
  const subject = subjectOverride ?? (isInvoice ? (emailPreview.data?.subject ?? '') : defaultSubject);
  const [customMessage, setCustomMessage] = useState(defaultMessage);
  const [attachmentOverride, setAttachmentOverride] = useState<boolean | null>(null);
  const attachPdf = attachmentOverride ?? emailPreview.data?.attachPdf ?? true;
  const [sendEmail, setSendEmail] = useState(true);
  const [sendWhatsapp, setSendWhatsapp] = useState(false);
  const [recipientPhone, setRecipientPhone] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubjectOverride(null);
    setCustomMessage(defaultMessage);
    setCcText('');
    setBccText('');
    setAttachmentOverride(null);
    setSendEmail(true);
    setSendWhatsapp(false);
    setFormError(null);
  }, [open, docId]);

  useEffect(() => {
    if (!open || !c360.data) return;
    const primary = c360.data.contacts.find(c => c.isPrimary) ?? c360.data.contacts[0];
    setRecipientEmail(prev => prev || primary?.email || c360.data.customer.email || '');
    setRecipientPhone(prev => prev || primary?.whatsappPhone || primary?.phone || c360.data.customer.whatsappPhone || c360.data.customer.phone || '');
  }, [open, c360.data]);

  if (!open) return null;

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (!sendEmail && !sendWhatsapp) {
      setFormError('Select at least one delivery channel (Email or WhatsApp).');
      return;
    }

    const toEmail = recipientEmail.trim();
    if (sendEmail && (!toEmail || !EMAIL_RE.test(toEmail))) {
      setFormError('Please enter a valid primary recipient email address.');
      return;
    }

    const ccParsed = parseEmailList(ccText);
    if (ccParsed.invalid.length > 0) {
      setFormError(`Invalid CC email address: ${ccParsed.invalid[0]}`);
      return;
    }

    const bccParsed = parseEmailList(bccText);
    if (bccParsed.invalid.length > 0) {
      setFormError(`Invalid BCC email address: ${bccParsed.invalid[0]}`);
      return;
    }

    if (sendWhatsapp && !recipientPhone.trim()) {
      setFormError('Please enter a WhatsApp phone number or uncheck WhatsApp.');
      return;
    }

    const channels: Array<'email' | 'whatsapp'> = [];
    if (sendEmail) channels.push('email');
    if (sendWhatsapp) channels.push('whatsapp');

    onSend({
      recipientEmail: toEmail || undefined,
      ccEmails: ccParsed.valid,
      bccEmails: bccParsed.valid,
      subject: sendEmail ? (isInvoice ? subjectOverride?.trim() : subject.trim()) || undefined : undefined,
      customMessage: isInvoice ? undefined : customMessage.trim() || undefined,
      attachPdf,
      channels,
      recipientPhone: sendWhatsapp ? recipientPhone.trim() : undefined,
    });
  }

  return (
    <div className="modal-wrap" onClick={onClose}>
      <div className="scrim" />
      <form className="modal fx-modal" style={{ maxWidth: 600 }} onClick={e => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-h">
          <div>
            <h2>
              Send {label} {docNumber}
            </h2>
            <p className="muted" style={{ fontSize: 12, margin: '2px 0 0' }}>
              {customerName} · {amountFormatted}
            </p>
          </div>
          <button type="button" className="ibtn ibtn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div className="modal-b col" style={{ gap: 12 }}>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 8 }}>
            <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', fontWeight: 500 }}>
              <input type="checkbox" checked={sendEmail} onChange={e => setSendEmail(e.target.checked)} />
              <Mail size={13} /> Email
            </label>
            <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer', fontWeight: 500 }}>
              <input type="checkbox" checked={sendWhatsapp} onChange={e => setSendWhatsapp(e.target.checked)} />
              <MessageSquare size={13} /> WhatsApp
            </label>
            <span className="sp" />
            <label className="row" style={{ gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={attachPdf} onChange={e => setAttachmentOverride(e.target.checked)} />
              Attach PDF copy
            </label>
          </div>

          {sendEmail && (
            <>
              <div className="field">
                <label className="label">To (Recipient Email) *</label>
                <input
                  type="email"
                  className="input"
                  placeholder="billing@customer.com"
                  value={recipientEmail}
                  onChange={e => setRecipientEmail(e.target.value)}
                  required={sendEmail}
                />
              </div>

              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">CC (comma-separated)</label>
                  <input className="input" placeholder="accounts@client.com, cfo@client.com" value={ccText} onChange={e => setCcText(e.target.value)} />
                </div>
                <div className="field">
                  <label className="label">BCC (comma-separated)</label>
                  <input className="input" placeholder="archive@yourcompany.com" value={bccText} onChange={e => setBccText(e.target.value)} />
                </div>
              </div>

              <div className="field">
                <label className="label">Subject</label>
                <input className="input" value={subject} onChange={e => setSubjectOverride(e.target.value)} maxLength={200} />
                {isInvoice && emailPreview.isPending && <small className="muted">Loading template subject…</small>}
                {isInvoice && emailPreview.isError && <small className="muted">Subject preview unavailable. The email template will supply the default.</small>}
              </div>
            </>
          )}

          {sendWhatsapp && (
            <div className="field">
              <label className="label">WhatsApp Phone</label>
              <InternationalPhoneInput value={recipientPhone} onChange={setRecipientPhone} />
            </div>
          )}

          {!isInvoice && (
            <div className="field">
              <label className="label">Personal Cover Message</label>
              <textarea
                className="input"
                rows={4}
                value={customMessage}
                onChange={e => setCustomMessage(e.target.value)}
                style={{ height: 'auto', padding: 8 }}
              />
            </div>
          )}

          {formError && (
            <div style={{ padding: '8px 10px', borderRadius: 7, background: 'rgba(220,38,38,0.1)', color: 'var(--red)', fontSize: 12.5 }}>{formError}</div>
          )}
        </div>

        <div className="modal-f">
          {onPreviewPdf ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onPreviewPdf}>
              <Eye size={13} /> Preview PDF
            </button>
          ) : (
            <a href={`/api/v1/billing/documents/${docType}/${docId}/html`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
              <Eye size={13} /> Preview Document
            </a>
          )}
          <span className="sp" />
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            <Send size={13} /> {sending ? 'Sending…' : `Send ${label}`}
          </button>
        </div>
      </form>
    </div>
  );
}
