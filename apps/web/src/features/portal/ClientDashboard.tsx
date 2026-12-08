import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  CreditCard,
  FileSignature,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  LifeBuoy,
  Receipt,
  User as UserIcon,
} from 'lucide-react';
import { formatMoney, type PortalDashboardPayload, type PortalSessionPayload } from '@crm-studio/shared';
import { InteractiveDonutChart, InteractiveGroupedBarChart } from '../../components/Charts.js';
import { ProgressBar, projectColorHex } from '../../components/ui.js';
import { contractStatusBadge } from '../engagement/ContractsPage.js';
import { proposalStatusBadge } from '../engagement/ProposalsPage.js';

export type ClientDashboardRoute =
  | 'dashboard'
  | 'projects'
  | 'proposals'
  | 'estimates'
  | 'invoices'
  | 'credit_notes'
  | 'contracts'
  | 'tickets'
  | 'profile';

export function ClientDashboard({
  session,
  dashboard,
  onNavigate,
  onOpenProject,
  onOpenNewTicket,
}: {
  session: PortalSessionPayload;
  dashboard: PortalDashboardPayload | null;
  onNavigate: (route: ClientDashboardRoute) => void;
  onOpenProject: (projectId: string) => void;
  onOpenNewTicket: () => void;
}) {
  const perms = session.contact.permissions;
  const currency = dashboard?.summary.currency || session.customer.currency || session.workspace.defaultCurrency || 'NGN';
  const actionItems = dashboard?.actionItems ?? [];
  const billingHistory = dashboard?.billingHistory ?? [];
  const invoiceStatusBreakdown = dashboard?.invoiceStatusBreakdown ?? [];
  const projectSummaries = dashboard?.projectSummaries ?? [];
  const upcomingMilestones = dashboard?.upcomingMilestones ?? [];
  const recentEstimates = dashboard?.recentEstimates ?? [];
  const recentTickets = dashboard?.recentTickets ?? [];

  return (
    <div className="page wide">
      {/* Greeting & Permission-Aware Quick Actions */}
      <div className="ph" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>Welcome back, {session.contact.firstName}</h1>
            {session.contact.isPrimary && <span className="badge">Primary Contact</span>}
          </div>
          <p style={{ marginTop: 4 }}>
            Client workspace for <strong>{session.customer.companyName}</strong> · Powered by {session.workspace.name}
          </p>
        </div>

        <div className="acts" style={{ flexWrap: 'wrap' }}>
          {perms.tickets && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenNewTicket}>
              <LifeBuoy size={13} /> New Support Ticket
            </button>
          )}
          {perms.invoices && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices')}>
              <Receipt size={13} /> Invoices
            </button>
          )}
          {perms.projects && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('projects')}>
              <FolderKanban size={13} /> Projects
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('profile')}>
            <UserIcon size={13} /> My Profile
          </button>
        </div>
      </div>

      {!dashboard ? (
        <div className="panel" style={{ padding: 24 }}>
          <span className="muted">Loading your account dashboard…</span>
        </div>
      ) : (
        <>
          {/* Action Required Banner */}
          {actionItems.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 10, marginBottom: 18 }}>
              {actionItems.map(item => {
                const borderCol =
                  item.severity === 'danger' ? 'var(--red)' : item.severity === 'warning' ? 'var(--amber)' : 'var(--accent)';
                const bgCol =
                  item.severity === 'danger'
                    ? 'var(--red-soft)'
                    : item.severity === 'warning'
                      ? 'var(--amber-soft)'
                      : 'var(--accent-soft)';
                const content = (
                  <>
                    {item.severity === 'danger' ? (
                      <AlertCircle size={16} style={{ color: 'var(--red)', flexShrink: 0 }} />
                    ) : (
                      <AlertTriangle size={16} style={{ color: borderCol, flexShrink: 0 }} />
                    )}
                    <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
                      <strong className="trunc" style={{ fontSize: 12.5 }}>
                        {item.title}
                      </strong>
                      <span className="muted trunc" style={{ fontSize: 11.5 }}>
                        {item.subtitle}
                      </span>
                    </div>
                    <ArrowRight size={14} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                  </>
                );

                if (item.href) {
                  return (
                    <a
                      key={item.id}
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '10px 13px',
                        borderRadius: 10,
                        border: `1px solid ${borderCol}`,
                        background: bgCol,
                        color: 'var(--text)',
                        textDecoration: 'none',
                      }}
                    >
                      {content}
                    </a>
                  );
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => item.portalRoute && onNavigate(item.portalRoute as ClientDashboardRoute)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '10px 13px',
                      borderRadius: 10,
                      border: `1px solid ${borderCol}`,
                      background: bgCol,
                      color: 'var(--text)',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          )}

          {/* KPI Stat Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 12, marginBottom: 18 }}>
            {perms.invoices && (
              <>
                <button
                  type="button"
                  className="panel"
                  onClick={() => onNavigate('invoices')}
                  style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
                >
                  <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                    <Receipt size={14} /> Outstanding Balance
                  </div>
                  <div
                    style={{
                      fontSize: 22,
                      fontWeight: 700,
                      marginTop: 5,
                      fontVariantNumeric: 'tabular-nums',
                      color: dashboard.summary.outstandingBalanceMinor > 0 ? 'var(--amber)' : 'var(--green)',
                    }}
                  >
                    {formatMoney(dashboard.summary.outstandingBalanceMinor, currency)}
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {dashboard.summary.unpaidInvoicesCount} unpaid invoice(s)
                  </div>
                </button>

                <button
                  type="button"
                  className="panel"
                  onClick={() => onNavigate('invoices')}
                  style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
                >
                  <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                    <CreditCard size={14} /> Total Paid
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 700, marginTop: 5, fontVariantNumeric: 'tabular-nums', color: 'var(--green)' }}>
                    {formatMoney(dashboard.summary.totalPaidMinor, currency)}
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {perms.credit_notes && dashboard.summary.availableCreditMinor > 0
                      ? `${formatMoney(dashboard.summary.availableCreditMinor, currency)} available credit`
                      : 'Verified payments on file'}
                  </div>
                </button>
              </>
            )}

            {perms.projects && (
              <button
                type="button"
                className="panel"
                onClick={() => onNavigate('projects')}
                style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
              >
                <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                  <FolderKanban size={14} /> Active Projects
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 5 }}>{dashboard.summary.activeProjects}</div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {upcomingMilestones.length} upcoming milestone(s)
                </div>
              </button>
            )}

            {(perms.proposals || perms.estimates) && (
              <button
                type="button"
                className="panel"
                onClick={() => onNavigate(perms.proposals ? 'proposals' : 'estimates')}
                style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
              >
                <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                  <FileText size={14} /> Proposals &amp; Quotes
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 5 }}>
                  {dashboard.summary.openProposals + dashboard.summary.openEstimates}
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {dashboard.summary.openProposals} proposals · {dashboard.summary.openEstimates} estimates
                </div>
              </button>
            )}

            {perms.contracts && (
              <button
                type="button"
                className="panel"
                onClick={() => onNavigate('contracts')}
                style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
              >
                <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                  <FileSignature size={14} /> Contracts
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 5 }}>{dashboard.summary.activeContracts}</div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {dashboard.summary.pendingSignatureContracts} awaiting signature
                </div>
              </button>
            )}

            {perms.tickets && (
              <button
                type="button"
                className="panel"
                onClick={() => onNavigate('tickets')}
                style={{ padding: 15, textAlign: 'left', cursor: 'pointer', width: '100%' }}
              >
                <div className="row muted" style={{ fontSize: 12, gap: 6 }}>
                  <LifeBuoy size={14} /> Support Tickets
                </div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 5 }}>{dashboard.summary.openTickets}</div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  Active helpdesk threads
                </div>
              </button>
            )}
          </div>

          {/* Interactive Financial Charts (when invoices permission enabled) */}
          {perms.invoices && (
            <div className="grid2" style={{ marginBottom: 16, gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)' }}>
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 12 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 14.5 }}>Billing &amp; Payment History (Last 6 Months)</h3>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Track issued invoices against completed payments
                    </div>
                  </div>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices')}>
                    Full ledger
                  </button>
                </div>
                <InteractiveGroupedBarChart
                  labels={billingHistory.map(m => m.label)}
                  series={[
                    { key: 'invoiced', label: 'Invoiced', color: 'var(--accent)', values: billingHistory.map(m => m.invoicedMinor) },
                    { key: 'paid', label: 'Paid', color: 'var(--green)', values: billingHistory.map(m => m.paidMinor) },
                  ]}
                  formatValue={v => formatMoney(v, currency)}
                  emptyText="Your billing history chart will appear here once invoices are issued."
                />
              </section>

              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 12 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 14.5 }}>Invoice Status</h3>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Hover or click any status slice
                    </div>
                  </div>
                </div>
                <InteractiveDonutChart
                  slices={invoiceStatusBreakdown.map(s => ({
                    key: s.status,
                    label: s.label,
                    value: s.count,
                    color: s.color,
                    detail: formatMoney(s.amountMinor, currency),
                  }))}
                  centerLabel="Invoices"
                  onSelectSlice={() => onNavigate('invoices')}
                  emptyText="No invoices on your account yet."
                />
              </section>
            </div>
          )}

          {/* Project Progress & Upcoming Milestones */}
          {perms.projects && (projectSummaries.length > 0 || upcomingMilestones.length > 0) && (
            <div className="grid2" style={{ marginBottom: 16 }}>
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 12 }}>
                  <h3 style={{ margin: 0, fontSize: 14.5 }}>Project Delivery Progress</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('projects')}>
                    All projects
                  </button>
                </div>
                <div className="col" style={{ gap: 10 }}>
                  {projectSummaries.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onOpenProject(p.id)}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-2)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        color: 'var(--text)',
                      }}
                    >
                      <div className="row" style={{ gap: 8 }}>
                        <span style={{ width: 9, height: 9, borderRadius: 3, background: projectColorHex(p.color), flexShrink: 0 }} />
                        <strong className="trunc">{p.name}</strong>
                        <span className="badge" style={{ fontSize: 10.5 }}>
                          {p.status}
                        </span>
                        <span className="sp" />
                        <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{p.progressPct}%</span>
                      </div>
                      <ProgressBar value={p.progressPct} />
                      <div className="row muted" style={{ fontSize: 11.5, gap: 10 }}>
                        <span>
                          {p.doneTasks}/{p.totalTasks} tasks complete
                        </span>
                        {p.totalMilestones > 0 && (
                          <span>
                            {p.completedMilestones}/{p.totalMilestones} milestones
                          </span>
                        )}
                        <span className="sp" />
                        {p.dueDate && <span>Target: {p.dueDate}</span>}
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 12 }}>
                  <h3 style={{ margin: 0, fontSize: 14.5 }}>Upcoming Milestones</h3>
                </div>
                {upcomingMilestones.length === 0 ? (
                  <div className="row muted" style={{ gap: 8, fontSize: 13 }}>
                    <CheckCircle2 size={15} style={{ color: 'var(--green)' }} />
                    <span>No pending milestones scheduled.</span>
                  </div>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {upcomingMilestones.map(m => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onOpenProject(m.projectId)}
                        className="row"
                        style={{
                          padding: '9px 11px',
                          borderRadius: 8,
                          border: 'none',
                          background: 'var(--surface-2)',
                          textAlign: 'left',
                          cursor: 'pointer',
                          color: 'var(--text)',
                          gap: 10,
                        }}
                      >
                        <Calendar size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
                          <strong className="trunc" style={{ fontSize: 13 }}>
                            {m.name}
                          </strong>
                          <span className="muted trunc" style={{ fontSize: 11.5 }}>
                            {m.projectName}
                          </span>
                        </div>
                        <span className="badge">{m.dueDate || 'TBD'}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* Quick Lists Grid: Invoices, Proposals, Contracts, Estimates, Tickets */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
            {perms.invoices && (
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>Recent Invoices</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('invoices')}>
                    View all
                  </button>
                </div>
                {dashboard.recentInvoices.length === 0 ? (
                  <span className="muted">No invoices yet.</span>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {dashboard.recentInvoices.map(inv => (
                      <div key={inv.id} className="row" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)' }}>
                        <div>
                          <div style={{ fontWeight: 600 }}>{inv.invoiceNumber}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            Due {inv.dueDate}
                          </div>
                        </div>
                        <span className="sp" />
                        <div style={{ textAlign: 'right', marginRight: 10 }}>
                          <div style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                            {formatMoney(inv.balanceDueMinor > 0 ? inv.balanceDueMinor : inv.totalMinor, inv.currency)}
                          </div>
                          <span className="badge">{inv.status}</span>
                        </div>
                        <a className="btn btn-primary btn-sm" href={`/p/invoice/${inv.publicToken}`} target="_blank" rel="noreferrer">
                          {inv.balanceDueMinor > 0 ? 'Pay' : 'View'}
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {perms.proposals && (
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>Recent Proposals</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('proposals')}>
                    View all
                  </button>
                </div>
                {dashboard.recentProposals.length === 0 ? (
                  <span className="muted">No proposals yet.</span>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {dashboard.recentProposals.map(p => (
                      <div key={p.id} className="row" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)' }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }} className="trunc">
                            {p.title}
                          </div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {p.proposalNumber} · {formatMoney(p.totalMinor, p.currency)}
                          </div>
                        </div>
                        <span className="sp" />
                        {proposalStatusBadge(p.status)}
                        <a className="btn btn-secondary btn-sm" href={`/p/proposal/${p.publicToken}`} target="_blank" rel="noreferrer">
                          Open
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {perms.contracts && dashboard.recentContracts.length > 0 && (
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>Contracts &amp; Agreements</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('contracts')}>
                    View all
                  </button>
                </div>
                <div className="col" style={{ gap: 8 }}>
                  {dashboard.recentContracts.map(c => (
                    <div key={c.id} className="row" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }} className="trunc">
                          {c.title}
                        </div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {c.contractNumber} · Starts {c.startDate}
                        </div>
                      </div>
                      <span className="sp" />
                      {contractStatusBadge(c.status)}
                      <a className="btn btn-secondary btn-sm" href={`/p/contract/${c.publicToken}`} target="_blank" rel="noreferrer">
                        Open
                      </a>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {perms.estimates && recentEstimates.length > 0 && (
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>Recent Estimates</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('estimates')}>
                    View all
                  </button>
                </div>
                <div className="col" style={{ gap: 8 }}>
                  {recentEstimates.map(est => (
                    <div key={est.id} className="row" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)' }}>
                      <FileSpreadsheet size={14} style={{ color: 'var(--text-3)' }} />
                      <div>
                        <div style={{ fontWeight: 600 }}>{est.estimateNumber}</div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          Valid until {est.expiryDate}
                        </div>
                      </div>
                      <span className="sp" />
                      <strong style={{ fontSize: 12.5, marginRight: 6 }}>{formatMoney(est.totalMinor, est.currency)}</strong>
                      <a className="btn btn-secondary btn-sm" href={`/p/estimate/${est.publicToken}`} target="_blank" rel="noreferrer">
                        Review
                      </a>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {perms.tickets && (
              <section className="panel" style={{ padding: 16 }}>
                <div className="row" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>Recent Support Tickets</h3>
                  <span className="sp" />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onNavigate('tickets')}>
                    View all
                  </button>
                </div>
                {recentTickets.length === 0 ? (
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="muted">No support tickets yet.</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenNewTicket}>
                      Open ticket
                    </button>
                  </div>
                ) : (
                  <div className="col" style={{ gap: 8 }}>
                    {recentTickets.map(t => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onNavigate('tickets')}
                        className="row"
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          border: 'none',
                          background: 'var(--surface-2)',
                          textAlign: 'left',
                          cursor: 'pointer',
                          color: 'var(--text)',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }} className="trunc">
                            {t.subject}
                          </div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {t.ticketNumber} · {t.priority}
                          </div>
                        </div>
                        <span className="sp" />
                        <span className="badge">{t.status.replace('_', ' ')}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
