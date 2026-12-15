import { FileText } from 'lucide-react';

type Props = { sender: string; recipient: string; kind: string; number: string; status: string; date?: string; amount?: string };
export function DocumentIntroduction({ sender, recipient, kind, number, status, date, amount }: Props) {
  const closed = ['expired', 'declined', 'void', 'cancelled', 'terminated'].includes(status);
  let message = 'Review the details below.';
  if (closed) message = 'This ' + kind + ' is ' + status + '. Contact ' + sender + ' if you need an updated copy.';
  else if (kind === 'invoice')
    message = status === 'paid' ? 'Paid in full. Thank you for your payment.' : 'Outstanding balance ' + amount + (date ? ' · Due ' + date : '');
  else if (kind === 'credit note') message = 'Remaining credit ' + amount + '.';
  else if (kind === 'receipt') message = 'Payment of ' + amount + ' recorded' + (date ? ' on ' + date : '') + '.';
  else if (['signed', 'active', 'accepted', 'converted', 'invoiced'].includes(status))
    message = 'This ' + kind + ' has been ' + (kind === 'contract' ? 'signed' : 'accepted') + '. Keep a copy for your records.';
  else if (kind === 'contract') message = 'Review the terms and check the document fingerprint before signing.';
  else message = 'Review the scope and pricing' + (date ? ' by ' + date : '') + '.';
  return (
    <aside className="shared-intro document-intro" aria-label="Document introduction">
      <FileText size={20} aria-hidden="true" />
      <div>
        <strong>
          {sender} shared {kind} {number} with {recipient}.
        </strong>
        <div className="muted">{message}</div>
      </div>
    </aside>
  );
}
