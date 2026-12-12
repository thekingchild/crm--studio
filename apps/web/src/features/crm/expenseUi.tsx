import { Eye } from 'lucide-react';
import type { ExpenseStatus } from '@crm-studio/shared';

export const STATUS_META: Record<ExpenseStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: '' },
  submitted: { label: 'Submitted', cls: 'amber' },
  approved: { label: 'Approved', cls: 'blue' },
  rejected: { label: 'Rejected', cls: 'red' },
  reimbursed: { label: 'Reimbursed', cls: 'green' },
};

export const PAYMENT_LABELS: Record<string, string> = {
  bank_transfer: 'Bank Transfer',
  corporate_card: 'Corporate Card',
  cash: 'Cash / Petty Cash',
  mobile_money: 'Mobile Money',
  cheque: 'Cheque',
  other: 'Other',
  accounts_payable: 'Vendor bill (pay later)',
};

export function ViewExpenseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={onClick} title="View expense details">
      <Eye size={14} /> View
    </button>
  );
}
