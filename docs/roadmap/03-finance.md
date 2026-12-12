# Phase 3 · Finance and approvals

Suggested target **1.8**. Begin with a single account and CSV statement. Gateway settlement, procurement and tax are independently selectable. Use synthetic examples and record the business owner's posting and rounding decisions before enabling new posting behavior.

**Start here** · [Accounting UI](../../apps/web/src/features/accounting/AccountingPage.tsx), [accounting](../../apps/api/src/services/accounting-service.ts), [payments](../../apps/api/src/services/payment-service.ts), [billing](../../apps/api/src/services/billing-store.ts), [expenses](../../apps/web/src/features/crm/ExpensesPage.tsx), [money](../../packages/shared/src/money.ts).

### FIN01 Import bank statements

Needs none

- Model a statement batch, account, currency, date range, opening and closing balances, source fingerprint and stable row identities. Parse bounded CSV with configurable date, delimiter and debit or credit mapping.
- Add preview, validation, rejected-row download and transactional commit to staging. Preserve legitimate repeated amounts. Never post on import.
- Verify opening plus signed movements equals closing, repeat upload is harmless and malformed or mismatched-currency rows cannot silently enter matching.

### FIN02 Reconcile statement lines

Needs FIN01

- Suggest matches by reference, currency, amount and date against existing bank ledger entries. Show alternatives and residual amounts. Keep uncertain rows open.
- Add reviewer confirmation, split and grouped matches, exceptions, undo with reason and a signed-off reconciliation summary. Require a separate approved journal for adjustments.
- Verify duplicate references, partial matches and concurrent reviewers. A line cannot be overallocated. A completed reconciliation has zero unexplained difference and creates no duplicate cash entry.

### FIN03 Add bank-specific formats

Needs FIN01

- Select one requested bank format per iteration. Add a bounded XLSX or bank-export adapter using the same preview, validation and batch model. Reject executable content.
- Store reusable mapping presets per workspace. Report unsupported sheets, ambiguous dates and precision errors.
- Verify equivalent CSV and spreadsheet inputs produce the same normalized movements and flag potential overlapping imports.

### FIN04 Reconcile gateway settlements

Needs none

- Implement one provider adapter at a time for Paystack and Flutterwave using captured test settlement reports. Normalize gross receipts, customer fees, merchant fees, refunds, adjustments and net payout.
- Link processor IDs to existing payments and journals. Queue missing, ambiguous and duplicated references for review. Offer matching to FIN02 when available.
- Verify one payout spanning multiple invoices, a late refund and a repeated report. Reconcile provider net by currency without recording a second payment. Track provider acceptance separately.

### FIN05 Configure approval policies

Needs none

- Extend the single-reviewer expense flow with amount bands by currency, named reviewers or roles, sequential steps, rejection reasons and delegation. Snapshot policy version at submission.
- Add a review inbox, escalation reminders, resubmission after material edits and separation of submitter and approver. Preserve legacy approvals.
- Verify boundary amounts, unavailable reviewers, concurrent decisions and edits after approval. Reimbursement and rebilling remain unavailable until all required steps pass.

### FIN06 Apply approvals to sensitive transactions

Needs FIN05

- Add policies independently for discounts, credit issuance and refunds. Bind approval to exact amount, customer, currency, document version and action.
- Enforce decisions in shared services across UI, API, MCP and queued actions. Keep processor submission and reconciliation separate from approval.
- Verify one execution per approval, stale amounts requiring reapproval and no automatic resubmission after an uncertain processor response.

### FIN07 Complete procurement and supplier history

Needs none

- Extend existing vendor bills and payments with supplier profiles, purchase orders, line quantities, partial receipts and links to bills. Reuse FIN05 when enabled.
- Provide outstanding quantities, duplicate supplier invoice warnings, variance review and a supplier balance statement. Hold mismatched bills for review.
- Verify order to partial receipt to bill to payment. Ordering alone creates no expense, and paying an existing bill does not recognize it twice.

### FIN08 Add configurable tax and withholding

Needs none

- Inventory existing invoice taxes. Obtain dated jurisdiction-specific rules and reviewed examples for VAT, withholding, exemptions, inclusive prices and rounding. Start with the selected market.
- Version tax codes and account mappings. Carry the applied calculation through invoices, credit notes, payments, PDFs, journals and period exports. Preserve posted history.
- Verify reviewed examples including mixed taxable lines, partial withholding and reversals. Statement, document and ledger totals agree. Defer activation where local rules lack sign-off.

### FIN09 Guide period close and reopening

Needs none

- Extend existing closed-period behavior with a checklist for unposted journals, unsettled payments, imbalances, optional reconciliations and reviewed exceptions.
- Record period snapshot, closing actor and time. Gate reopening by permission and reason. Define late adjustments without silently changing historical reports.
- Verify a concurrent post during close, a late processor event, an authorized reopen and repeat close. Confirm the ledger remains balanced.

### FIN10 Reconcile foreign exchange

Needs none

- Preserve booked rates and source amounts with each allocation. Define realized gain or loss, unrealized revaluation and reversal policies with reviewed examples.c
- Add balanced journals for cross-rate settlements, credits and period revaluations. Document rounding residual handling and show the source calculation.
- Verify partial settlements at different rates, refunds, reversals and repeat revaluation. Native and base balances reconcile without floating-point money.

### FIN11 Compare budgets and forecast cash

Needs none

- Version project and department budgets by period and currency. Compare them with actual posted income and expenses using explicit allocation rules.
- Forecast cash separately from recognized revenue using due dates, expected collections, scheduled bills and opening cash. Label assumptions and overdue amounts.
- Verify a paid invoice disappears from future collections, split expenses sum correctly and mixed currencies stay separate without a selected conversion basis.

### FIN12 Maintain a fixed asset register

Needs none

- Add asset acquisition links, useful life, residual value, account mapping and a previewable depreciation schedule using the selected accounting policy.
- Implement idempotent posting, disposal, reversal and closed-period checks. Keep original evidence available.
- Verify final-period rounding, mid-period disposal and reruns. The asset register agrees with cost and accumulated depreciation accounts.

### FIN13 Map payment channels to ledger accounts

Needs FIN02 FIN07 FIN11 FIN12

- Map bank channels to posting accounts and configure clearing, fees and a payout bank independently for Paystack and Flutterwave.
- Preserve captured routes through changes and refunds. Show actual entries on payment details and keep reconciliation scoped to the selected bank.
- Verify duplicate transfer protection, reversal, permissions and recovery. Keep provider data acceptance under FIN04.

**Exit** · Reconcile a seeded period to source documents, trial balance and bank or processor totals where selected. Retain a reviewed exception list, reversal evidence and policy assumptions by currency.
