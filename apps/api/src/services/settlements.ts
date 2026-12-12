import { createHash, randomUUID } from 'node:crypto';
import type {
  GatewayCaptureAmounts,
  PaymentRefundDto,
  SettlementInput,
  SettlementLine,
  SettlementReport,
  SettlementReview,
  SettlementSummary,
} from '@crm-studio/shared';
import { bankAccount } from './payment-mapping.js';
import { AccountingError } from './accounting-service.js';
import { AccountingLedgerQueryError } from './accounting-store.js';
import type { BankStatementService } from './bank-statements.js';
import { parseSettlement } from './settlement-report.js';
import { settlementWindow, summary, type SettlementStore } from './settlement-store.js';

function identity(line: SettlementLine) {
  if (line.kind === 'refund') return line.refundId ? ['refund:' + line.refundId] : [];
  return [line.transactionId && 'charge:' + line.transactionId, line.reference && 'ref:' + line.reference].filter(Boolean);
}
function indexRows<T>(rows: T[], keys: (row: T) => string[]) {
  const index = new Map<string, T[]>();
  for (const row of rows)
    for (const key of keys(row)) {
      if (!key) continue;
      const group = index.get(key) ?? [];
      group.push(row);
      index.set(key, group);
    }
  return index;
}
type Evidence = Awaited<ReturnType<SettlementStore['evidence']>>;
function link(report: SettlementReport, evidence: Evidence) {
  const { receipts, duplicates, journals, clearingId } = evidence;
  const banks = new Set<string>(),
    clearings = new Set<string>();
  const byTransaction = indexRows(receipts, row => [row.providerTransactionId ?? '']);
  const byReference = indexRows(receipts, row => [row.reference]);
  const postings = indexRows(journals, row => [row.sourceId ?? '']);
  const movements = indexRows(report.lines, identity);
  let customerFeeMinor = 0,
    unclassifiedFeeMinor = 0;
  const lines = report.lines.map(line => {
    const issues: string[] = [];
    const refund = line.kind === 'refund';
    const { transactionId, reference } = line;
    if (!transactionId || (!refund && !reference) || (refund && !line.refundId)) issues.push('Missing processor ID or reference');
    if (identity(line).some(key => duplicates.has(key) || (movements.get(key)?.length ?? 0) > 1)) issues.push('Duplicate movement in this or another payout');
    const candidates = new Set([...(byTransaction.get(transactionId) ?? []), ...(byReference.get(reference) ?? [])]);
    const [candidate] = candidates;
    let payment = candidate;
    if (!candidate) issues.push('No payment found');
    else if (candidates.size > 1) {
      issues.push('Ambiguous payment references');
      payment = undefined;
    } else if (!transactionId || candidate.providerTransactionId !== transactionId || (reference && candidate.reference !== reference)) {
      issues.push('Processor ID and reference do not agree');
      payment = undefined;
    }
    let customer = line.customerFeeMinor;
    let linked: SettlementReview['lines'][number]['journals'] = [];
    if (payment) {
      if (payment.currency !== report.currency) issues.push('Payment currency differs');
      if (!['succeeded', 'refunded', 'partially_refunded'].includes(payment.status) || payment.metadata.unappliedCapture) issues.push('Payment is not applied');
      let expected = line.amountMinor;
      if (refund) {
        const intents = Object.values((payment.metadata.refundIntents ?? {}) as Record<string, PaymentRefundDto & { customerFeeRefundedMinor?: number }>);
        const matching = intents.filter(intent => intent?.status === 'processed' && intent.providerRefundId === line.refundId);
        const intent = matching[0];
        if (
          !intent ||
          matching.length !== 1 ||
          intent.amountMinor > payment.refundedMinor ||
          intent.amountMinor + (intent.customerFeeRefundedMinor ?? 0) !== line.amountMinor
        )
          issues.push('Verify processed refund ID and amount');
        else expected = intent.amountMinor;
      } else {
        const capture = payment.metadata.gatewayCapture as GatewayCaptureAmounts | undefined;
        const paidFee = capture?.customerFeeMinor ?? 0;
        if (
          !Number.isSafeInteger(paidFee) ||
          paidFee < 0 ||
          paidFee > line.feeMinor ||
          payment.amountMinor !== line.amountMinor - paidFee ||
          (capture && capture.chargedMinor !== line.amountMinor) ||
          (customer !== null && customer !== paidFee) ||
          payment.feeMinor !== line.feeMinor - paidFee
        )
          issues.push('Check principal and fee allocation');
        else customer = paidFee;
        expected -= line.feeMinor;
      }
      linked = (postings.get(payment.id) ?? [])
        .filter(j =>
          j.lines.some(
            l =>
              (l.accountId === clearingId || l.channelRole === 'clearing') &&
              (l.transactionCurrency ?? j.currency) === report.currency &&
              (refund ? l.creditMinor : l.debitMinor) > 0 &&
              (l.transactionMinor ?? (refund ? l.creditMinor : l.debitMinor)) === expected,
          ),
        )
        .map(({ id, voucher, lines }) => {
          const leg = lines.find(l => l.accountId === clearingId || l.channelRole === 'clearing')!;
          clearings.add(leg.accountId);
          const bank = leg.settlementBankId ?? evidence.bankId;
          if (bank) banks.add(bank);
          return { id, voucher };
        });
      if (!linked.length) issues.push('No matching posted clearing journal');
      if (linked.length > 1) issues.push('Multiple clearing journals match');
    }
    if (customer === null) unclassifiedFeeMinor += line.feeMinor;
    else customerFeeMinor += customer;
    return { ...line, customerFeeMinor: customer, paymentId: payment?.id ?? null, invoiceId: payment?.invoiceId ?? null, journals: linked, issues };
  });
  return { banks, clearings, lines, customerFeeMinor, merchantFeeMinor: report.feesMinor - customerFeeMinor - unclassifiedFeeMinor, unclassifiedFeeMinor };
}

export class SettlementService {
  constructor(
    private store: SettlementStore,
    private statements: BankStatementService,
  ) {}
  totals(workspace: string) {
    return this.store.totals(workspace);
  }
  list(workspace: string, page: number) {
    return this.store.list(workspace, page);
  }
  async preview(workspace: string, input: SettlementInput) {
    const report = parseSettlement(input);
    const fingerprint = createHash('sha256').update(JSON.stringify(report)).digest('hex');
    const saved = await this.store.prior(workspace, report, fingerprint);
    return this.review(workspace, report, fingerprint, saved ? summary(saved) : null);
  }
  async commit(workspace: string, actor: string, input: SettlementInput & { fingerprint: string }) {
    const report = parseSettlement(input);
    const fingerprint = createHash('sha256').update(JSON.stringify(report)).digest('hex');
    if (input.fingerprint !== fingerprint) throw new AccountingError(409, 'Report changed. Preview it again.');
    if (report.differenceMinor !== 0) throw new AccountingError(400, 'Resolve the payout difference before saving.');
    const { provider, payoutId, date, currency, netMinor } = report;
    const saved = await this.store.save({
      workspaceId: workspace,
      id: randomUUID(),
      provider,
      payoutId,
      date,
      currency,
      netMinor,
      importedAt: new Date().toISOString(),
      importedBy: actor,
      report,
      fingerprint,
      movementKeys: report.lines.flatMap(identity),
      voided: null,
    });
    return summary(saved);
  }
  async detail(workspace: string, id: string) {
    const row = await this.store.find(workspace, id);
    if (!row) throw new AccountingError(404, 'Settlement not found.');
    return this.review(workspace, row.report, row.fingerprint, summary(row));
  }
  async transfer(workspace: string, id: string, actor: string, token: string) {
    const review = await this.detail(workspace, id);
    const transfer = review.transfer;
    if (!transfer || transfer.token !== token) throw new AccountingError(409, 'Recheck this payout and its linked clearing entries.');
    return this.store.withLedger(workspace, id, (state, row) => {
      const prior = state.journals.get(id);
      if (prior) {
        if (prior.sourceType !== 'gateway_transfer' || [...state.journals.values()].some(j => j.reversalOfId === id))
          throw new AccountingError(409, 'Transfer unavailable or reversed.');
        return { journalId: id };
      }
      if (row.fingerprint !== review.fingerprint || row.currency !== state.settings?.currency || !bankAccount(state, transfer.bankId))
        throw new AccountingError(409, 'Verify payout currency and destination.');
      if (state.settings.closedThrough && row.date <= state.settings.closedThrough)
        throw new AccountingError(409, 'The payout date belongs to a closed period.');
      const clearing = state.accounts.get(transfer.clearingId);
      if (
        !clearing ||
        clearing.archived ||
        clearing.isGroup ||
        !(clearing.systemKey === 'clearing' || state.settings.channelMap?.clearingIds.includes(clearing.id))
      )
        throw new AccountingError(409, 'Verify the captured clearing account.');
      const now = new Date().toISOString();
      state.journals.set(id, {
        id,
        requestId: id,
        workspaceId: workspace,
        currency: row.currency,
        status: 'posted',
        sourceType: 'gateway_transfer',
        sourceId: id,
        postingDate: row.date,
        createdById: actor,
        postedById: actor,
        createdAt: now,
        postedAt: now,
        reversalOfId: null,
        voucher: 'SET-' + id.toUpperCase(),
        memo: row.provider + ' payout · ' + row.payoutId,
        lines: [
          { accountId: transfer.bankId, debitMinor: row.netMinor, creditMinor: 0 },
          { accountId: transfer.clearingId, creditMinor: row.netMinor, debitMinor: 0 },
        ],
      });
      return { journalId: id };
    });
  }
  async void(workspace: string, id: string, actor: string, reason: string) {
    return this.store.void(workspace, id, { at: new Date().toISOString(), by: actor, reason });
  }
  private async review(workspace: string, report: SettlementReport, fingerprint: string, saved: SettlementSummary | null): Promise<SettlementReview> {
    const evidence = await this.store.evidence(workspace, report, report.lines.flatMap(identity));
    const issues: string[] = [];
    if (report.dateBasis === 'due') issues.push('The provider supplied only a due date. Verify the actual payout date before matching in bank reconciliation.');
    if (report.differenceMinor) issues.push('Calculated net differs from the provider payout.');
    if (report.refundMinor && !report.lines.some(row => row.kind === 'refund')) issues.push('The refund total has no transaction breakdown.');
    if (report.adjustmentMinor) issues.push('Check adjustments against the provider and ledger.');
    const { banks, clearings, ...links } = link(report, evidence);
    if (banks.size > 1 || clearings.size > 1) issues.push('This payout spans multiple mapped accounts. Review the transfers separately.');
    const [bankId] = banks,
      [clearingId] = clearings;
    let transfer: SettlementReview['transfer'];
    if (saved && !saved.voided && bankId && clearingId && report.netMinor > 0 && !issues.length && links.lines.every(l => !l.issues.length)) {
      const token = createHash('sha256')
        .update(JSON.stringify([saved.id, fingerprint, bankId, clearingId]))
        .digest('hex');
      const state = await this.store.transferState(workspace, saved.id);
      if (state.settings?.currency === report.currency)
        transfer = {
          bankId,
          clearingId,
          token,
          journalId: state.journals.get(saved.id)?.id,
          reversed: [...state.journals.values()].some(j => j.reversalOfId === saved.id),
        };
    }
    const bankLines: SettlementReview['bankLines'] = [];
    const { from, to } = settlementWindow(report.date);
    if (!saved?.voided && report.dateBasis !== 'due' && !report.differenceMinor && report.netMinor) {
      for (const statementId of evidence.statements) {
        try {
          const { statement, lines } = await this.statements.detail(workspace, statementId);
          if (statement.status !== 'open' || banks.size > 1 || statement.accountId !== (bankId ?? evidence.bankId)) continue;
          for (const line of lines) {
            if (line.date >= from && line.date <= to && line.amountMinor === report.netMinor && line.remainingMinor === report.netMinor && !line.exception)
              bankLines.push({ statementId, lineId: line.id, date: line.date, reference: line.reference });
          }
        } catch (error) {
          if (!(error instanceof AccountingError || error instanceof AccountingLedgerQueryError)) throw error;
          issues.push('Open bank reconciliation to check an unavailable statement.');
        }
      }
    }
    if (bankLines.length > 1) issues.push('More than one bank movement has this amount. Verify the payout reference.');
    return { ...report, ...links, transfer, fingerprint, issues, saved, bankLines };
  }
}
