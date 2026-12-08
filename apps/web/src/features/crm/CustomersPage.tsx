import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  KeyRound,
  LifeBuoy,
  Mail,
  MessageCircle,
  Phone,
  Plus,
  Receipt,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  formatMoney,
  normalizePortalPermissions,
  PORTAL_PERMISSION_KEYS,
  type ContactDto,
  type CustomerType,
  type HelpdeskTicketDto,
  type NotificationDeliveryLogDto,
  type PortalPermissionsMap,
} from '@crm-studio/shared';
import { PaginationBar } from '../../components/PaginationBar.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCreditNotes, useEstimates, useInvoices } from '../billing/useBilling.js';
import { useContracts, useEngagementMutations, useProposals } from '../engagement/useEngagement.js';
import { paymentStatusBadge } from '../payments/PaymentsPage.js';
import { usePayments } from '../payments/usePayments.js';
import { useCrmMutations, useCustomer360, useCustomers, useCustomFields } from './useCrm.js';

export function CustomersPage({ defaultCurrency, onSelectCustomer }: { defaultCurrency: string; onSelectCustomer: (id: string) => void }) {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const customersQuery = useCustomers({ search: q.trim() || undefined, page, pageSize });
  const customFieldsQuery = useCustomFields('customer');
  const mut = useCrmMutations();

  const [showNew, setShowNew] = useState(false);
  const [showFields, setShowFields] = useState(false);

  // New Customer form state
  const [type, setType] = useState<CustomerType>('company');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [taxId, setTaxId] = useState('');
  const [currency, setCurrency] = useState(defaultCurrency || 'NGN');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [customValues, setCustomValues] = useState<Record<string, string>>({});

  // New Custom Field form state
  const [cfLabel, setCfLabel] = useState('');
  const [cfKey, setCfKey] = useState('');
  const [cfType, setCfType] = useState<'text' | 'number' | 'date' | 'url'>('text');

  const customers = customersQuery.data?.customers ?? [];
  const meta = customersQuery.data?.meta;

  function submitCustomer(e: FormEvent) {
    e.preventDefault();
    if (!companyName.trim()) return;
    mut.createCustomer.mutate(
      {
        type,
        companyName: companyName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        whatsappPhone: whatsappPhone.trim() || phone.trim(),
        taxId: taxId.trim(),
        currency,
        billingAddress: { city, country },
        customFields: customValues,
      },
      {
        onSuccess: () => {
          setShowNew(false);
          setCompanyName('');
          setEmail('');
          setPhone('');
          setWhatsappPhone('');
          setTaxId('');
          setCity('');
          setCountry('');
          setCustomValues({});
        },
      },
    );
  }

  function submitCustomField(e: FormEvent) {
    e.preventDefault();
    const key = (cfKey || cfLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')).replace(/^_+|_+$/g, '');
    if (!cfLabel.trim() || !key) return;
    mut.createCustomField.mutate(
      { entityType: 'customer', key, label: cfLabel.trim(), fieldType: cfType },
      {
        onSuccess: () => {
          setCfLabel('');
          setCfKey('');
        },
      },
    );
  }

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>Customers</h1>
          <p>{customers.length} client organizations & individuals</p>
        </div>
        <div className="acts">
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="Search customers…"
            value={q}
            onChange={e => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
          <a href="/api/v1/data/export/customers" download className="btn btn-secondary">
            <Download size={14} /> Export CSV
          </a>
          {can('workspace:manage') && (
            <button type="button" className="btn btn-secondary" onClick={() => setShowFields(true)}>
              <SlidersHorizontal size={14} /> Custom fields
            </button>
          )}
          {can('customers:write') && (
            <button type="button" className="btn btn-primary" onClick={() => setShowNew(true)}>
              <Plus size={14} /> New customer
            </button>
          )}
        </div>
      </div>

      {customers.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon={<Building2 size={20} />}
            title="No customers yet"
            text="Add your first client company or convert a lead from the Sales Pipeline."
            action={
              can('customers:write') && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNew(true)}>
                  <Plus size={14} /> Add customer
                </button>
              )
            }
          />
        </section>
      ) : (
        <div className="panel" style={{ overflowX: 'auto' }}>
          <table className="perm-t" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th style={{ paddingLeft: 14, textAlign: 'left' }}>Customer</th>
                <th style={{ textAlign: 'left' }}>Code</th>
                <th style={{ textAlign: 'left' }}>Email & WhatsApp</th>
                <th style={{ textAlign: 'left' }}>Currency</th>
                <th>Contacts</th>
                <th>Projects</th>
                <th style={{ textAlign: 'left' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {customers.map(c => (
                <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => onSelectCustomer(c.id)}>
                  <td style={{ paddingLeft: 14, textAlign: 'left' }}>
                    <div className="col">
                      <strong style={{ fontWeight: 500 }}>{c.companyName}</strong>
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        {c.type === 'company' ? 'Company' : 'Individual'}
                        {c.taxId ? ` · Tax ID: ${c.taxId}` : ''}
                      </span>
                    </div>
                  </td>
                  <td style={{ textAlign: 'left' }}>
                    <code>{c.code}</code>
                  </td>
                  <td style={{ textAlign: 'left' }}>
                    <div className="col" style={{ fontSize: 12.5 }}>
                      <span>{c.email || '—'}</span>
                      {c.whatsappPhone && <span className="faint">{c.whatsappPhone}</span>}
                    </div>
                  </td>
                  <td style={{ textAlign: 'left' }}>
                    <span className="badge">{c.currency}</span>
                  </td>
                  <td className="num">{c.contactCount}</td>
                  <td className="num">{c.projectCount}</td>
                  <td style={{ textAlign: 'left' }}>
                    <span className={`badge ${c.status === 'active' ? 'green' : 'gray'}`}>
                      <span className="dot" />
                      {c.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {meta && (
            <PaginationBar
              meta={meta}
              onPageChange={setPage}
              onPageSizeChange={sz => {
                setPageSize(sz);
                setPage(1);
              }}
            />
          )}
        </div>
      )}

      {showNew && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowNew(false)} />
          <form className="modal fx-modal" onSubmit={submitCustomer}>
            <div className="modal-h">
              <h2>New customer</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowNew(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Type</label>
                  <select className="input" value={type} onChange={e => setType(e.target.value as CustomerType)}>
                    <option value="company">Company</option>
                    <option value="individual">Individual</option>
                  </select>
                </div>
                <div className="field">
                  <label className="label">Currency</label>
                  <select className="input" value={currency} onChange={e => setCurrency(e.target.value)}>
                    {Object.entries(CURRENCY_META).map(([code, m]) => (
                      <option key={code} value={code}>
                        {code} ({m.symbol})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field">
                <label className="label">{type === 'company' ? 'Company name' : 'Full name'}</label>
                <input
                  className="input"
                  value={companyName}
                  onChange={e => setCompanyName(e.target.value)}
                  placeholder="Paybridge Africa Ltd"
                  required
                  autoFocus
                />
              </div>

              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Billing email</label>
                  <input type="email" className="input" value={email} onChange={e => setEmail(e.target.value)} placeholder="billing@company.com" />
                </div>
                <div className="field">
                  <label className="label">Tax / VAT / TIN</label>
                  <input className="input" value={taxId} onChange={e => setTaxId(e.target.value)} placeholder="TIN-123456" />
                </div>
                <div className="field">
                  <label className="label">Phone</label>
                  <input className="input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+2348012345678" />
                </div>
                <div className="field">
                  <label className="label">WhatsApp number</label>
                  <input className="input" value={whatsappPhone} onChange={e => setWhatsappPhone(e.target.value)} placeholder="+2348012345678" />
                </div>
                <div className="field">
                  <label className="label">City</label>
                  <input className="input" value={city} onChange={e => setCity(e.target.value)} placeholder="Lagos" />
                </div>
                <div className="field">
                  <label className="label">Country</label>
                  <input className="input" value={country} onChange={e => setCountry(e.target.value)} placeholder="Nigeria" />
                </div>
              </div>

              {(customFieldsQuery.data?.fields ?? []).map(f => (
                <div key={f.id} className="field">
                  <label className="label">{f.label}</label>
                  <input
                    className="input"
                    type={f.fieldType === 'number' ? 'number' : f.fieldType === 'date' ? 'date' : 'text'}
                    value={customValues[f.key] ?? ''}
                    onChange={e => setCustomValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                  />
                </div>
              ))}
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowNew(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={!companyName.trim()}>
                Create customer
              </button>
            </div>
          </form>
        </div>
      )}

      {showFields && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowFields(false)} />
          <div className="modal fx-modal">
            <div className="modal-h">
              <h2>Customer Custom Fields</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowFields(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <form onSubmit={submitCustomField} className="row" style={{ gap: 8 }}>
                <input className="input grow" placeholder="Field label (e.g. Industry)" value={cfLabel} onChange={e => setCfLabel(e.target.value)} required />
                <select className="input" style={{ width: 110 }} value={cfType} onChange={e => setCfType(e.target.value as 'text' | 'number' | 'date' | 'url')}>
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="url">URL</option>
                </select>
                <button type="submit" className="btn btn-primary btn-sm">
                  Add
                </button>
              </form>
              <div className="col" style={{ gap: 6 }}>
                {(customFieldsQuery.data?.fields ?? []).length === 0 ? (
                  <span className="muted">No custom fields defined yet.</span>
                ) : (
                  (customFieldsQuery.data?.fields ?? []).map(f => (
                    <div key={f.id} className="row" style={{ padding: '6px 10px', borderRadius: 6, background: 'var(--surface-2)' }}>
                      <strong>{f.label}</strong>
                      <code style={{ marginLeft: 8, fontSize: 11.5 }}>{f.key}</code>
                      <span className="sp" />
                      <span className="badge">{f.fieldType}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowFields(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function Customer360Page({ customerId, onBack, onOpenProject }: { customerId: string; onBack: () => void; onOpenProject: (projectId: string) => void }) {
  const { toast } = useToast();
  const detailQuery = useCustomer360(customerId);
  const invoicesQuery = useInvoices({ customerId });
  const estimatesQuery = useEstimates({ customerId });
  const creditsQuery = useCreditNotes({ customerId });
  const paymentsQuery = usePayments({ customerId });
  const proposalsQuery = useProposals({ customerId });
  const contractsQuery = useContracts({ customerId });
  const ticketsQuery = useQuery({
    queryKey: ['helpdesk', 'tickets', 'customer', customerId],
    queryFn: () => apiFetch<{ tickets: HelpdeskTicketDto[] }>(`/api/v1/tickets?customerId=${encodeURIComponent(customerId)}`),
  });
  const commsQuery = useQuery({
    queryKey: ['notifications', 'logs', 'customer', customerId],
    queryFn: () => apiFetch<{ logs: NotificationDeliveryLogDto[] }>(`/api/v1/notifications/logs?customerId=${encodeURIComponent(customerId)}`),
  });
  const mut = useCrmMutations();
  const engMut = useEngagementMutations();
  const [tab, setTab] = useState<'overview' | 'contacts' | 'projects' | 'sales' | 'payments' | 'expenses' | 'tickets' | 'comms' | 'vault'>('overview');

  // Portal Access modal state
  const [portalContact, setPortalContact] = useState<ContactDto | null>(null);
  const [pEnabled, setPEnabled] = useState(false);
  const [pPassword, setPPassword] = useState('');
  const [pPerms, setPPerms] = useState<PortalPermissionsMap>(() => normalizePortalPermissions());
  const [generatedMagicUrl, setGeneratedMagicUrl] = useState<string | null>(null);

  // Add contact state
  const [cFirst, setCFirst] = useState('');
  const [cLast, setCLast] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cWa, setCWa] = useState('');
  const [cTitle, setCTitle] = useState('');
  const [cPrimary, setCPrimary] = useState(false);

  // Vault state
  const [vLabel, setVLabel] = useState('');
  const [vServer, setVServer] = useState('');
  const [vUser, setVUser] = useState('');
  const [vSecret, setVSecret] = useState('');
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});

  if (detailQuery.isLoading || !detailQuery.data) {
    return (
      <div className="page">
        <span className="muted">Loading Customer 360° profile…</span>
      </div>
    );
  }

  const { customer, contacts, vaultItems, projects, expenses } = detailQuery.data;

  function addContact(e: FormEvent) {
    e.preventDefault();
    if (!cFirst.trim() || !cEmail.trim()) return;
    mut.createContact.mutate(
      {
        customerId,
        body: {
          firstName: cFirst.trim(),
          lastName: cLast.trim(),
          email: cEmail.trim(),
          whatsappPhone: cWa.trim(),
          title: cTitle.trim(),
          isPrimary: cPrimary,
        },
      },
      {
        onSuccess: () => {
          setCFirst('');
          setCLast('');
          setCEmail('');
          setCWa('');
          setCTitle('');
          setCPrimary(false);
        },
      },
    );
  }

  function addVault(e: FormEvent) {
    e.preventDefault();
    if (!vLabel.trim() || !vSecret) return;
    mut.createVaultItem.mutate(
      {
        customerId,
        body: { label: vLabel.trim(), serverAddress: vServer.trim(), username: vUser.trim(), secret: vSecret },
      },
      {
        onSuccess: () => {
          setVLabel('');
          setVServer('');
          setVUser('');
          setVSecret('');
        },
      },
    );
  }

  async function toggleReveal(itemId: string) {
    if (revealedSecrets[itemId]) {
      setRevealedSecrets(prev => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }
    try {
      const res = await apiFetch<{ secret: string }>(`/api/v1/vault/${itemId}/reveal`, { method: 'POST' });
      setRevealedSecrets(prev => ({ ...prev, [itemId]: res.secret }));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to reveal secret');
    }
  }

  return (
    <div className="page wide">
      <div className="ph">
        <div className="row" style={{ gap: 12 }}>
          <button type="button" className="ibtn" onClick={onBack} aria-label="Back to customers">
            <ArrowLeft size={16} />
          </button>
          <div>
            <h1>{customer.companyName}</h1>
            <p>
              <code>{customer.code}</code> · {customer.currency} · {contacts.length} contacts · {projects.length} projects
            </p>
          </div>
        </div>
        <span className={`badge ${customer.status === 'active' ? 'green' : 'gray'}`}>{customer.status}</span>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {(
          [
            ['overview', 'Overview', Building2],
            ['contacts', `Contacts (${contacts.length})`, Users],
            ['projects', `Projects (${projects.length})`, FolderKanban],
            [
              'sales',
              `Sales (${(invoicesQuery.data?.invoices.length ?? 0) + (estimatesQuery.data?.estimates.length ?? 0) + (creditsQuery.data?.creditNotes.length ?? 0)})`,
              Receipt,
            ],
            ['payments', `Payments (${paymentsQuery.data?.payments.length ?? 0})`, CreditCard],
            ['expenses', `Expenses (${expenses.length})`, Receipt],
            ['tickets', `Tickets (${ticketsQuery.data?.tickets.length ?? 0})`, LifeBuoy],
            ['comms', `Comms (${commsQuery.data?.logs.length ?? 0})`, MessageCircle],
            ['vault', `Vault (${vaultItems.length})`, KeyRound],
          ] as const
        ).map(([k, label, Icon]) => (
          <button key={k} type="button" className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid2">
          <section className="panel">
            <div className="panel-h">
              <h2>Company Details</h2>
            </div>
            <div className="panel-b col" style={{ gap: 10 }}>
              <div className="row">
                <Mail size={14} className="muted" />
                <span className="muted" style={{ marginLeft: 6 }}>
                  Email
                </span>
                <span className="sp" />
                <strong>{customer.email || '—'}</strong>
              </div>
              <div className="row">
                <Phone size={14} className="muted" />
                <span className="muted" style={{ marginLeft: 6 }}>
                  Phone
                </span>
                <span className="sp" />
                <strong>{customer.phone || '—'}</strong>
              </div>
              <div className="row">
                <MessageCircle size={14} className="muted" />
                <span className="muted" style={{ marginLeft: 6 }}>
                  WhatsApp
                </span>
                <span className="sp" />
                <strong>{customer.whatsappPhone || '—'}</strong>
              </div>
              <div className="row">
                <span className="muted">Tax / VAT ID</span>
                <span className="sp" />
                <strong>{customer.taxId || '—'}</strong>
              </div>
              <div className="row">
                <span className="muted">Location</span>
                <span className="sp" />
                <strong>{[customer.billingAddress.city, customer.billingAddress.country].filter(Boolean).join(', ') || '—'}</strong>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Custom Fields & Notes</h2>
            </div>
            <div className="panel-b col" style={{ gap: 10 }}>
              {Object.entries(customer.customFields).length > 0 &&
                Object.entries(customer.customFields).map(([k, v]) => (
                  <div key={k} className="row">
                    <span className="muted">{k}</span>
                    <span className="sp" />
                    <strong>{String(v)}</strong>
                  </div>
                ))}
              <p style={{ margin: 0, color: 'var(--text-2)' }}>{customer.notes || 'No internal notes yet.'}</p>
            </div>
          </section>
        </div>
      )}

      {tab === 'contacts' && (
        <div className="stack">
          <form onSubmit={addContact} className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input className="input" style={{ width: 140 }} placeholder="First name" value={cFirst} onChange={e => setCFirst(e.target.value)} required />
              <input className="input" style={{ width: 140 }} placeholder="Last name" value={cLast} onChange={e => setCLast(e.target.value)} />
              <input type="email" className="input grow" placeholder="Email" value={cEmail} onChange={e => setCEmail(e.target.value)} required />
              <input className="input" style={{ width: 150 }} placeholder="WhatsApp phone" value={cWa} onChange={e => setCWa(e.target.value)} />
              <input className="input" style={{ width: 140 }} placeholder="Role / Title" value={cTitle} onChange={e => setCTitle(e.target.value)} />
              <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={cPrimary} onChange={e => setCPrimary(e.target.checked)} /> Primary
              </label>
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={13} /> Add contact
              </button>
            </div>
          </form>

          <div className="panel">
            {contacts.length === 0 ? (
              <EmptyState
                icon={<Users size={20} />}
                title="No contacts yet"
                text="Add people at this company to send invoices, estimates, and WhatsApp alerts."
              />
            ) : (
              contacts.map(ct => (
                <div key={ct.id} className="mini" style={{ padding: '10px 14px' }}>
                  <div className="col grow">
                    <div className="row" style={{ gap: 6 }}>
                      <strong>
                        {ct.firstName} {ct.lastName}
                      </strong>
                      {ct.isPrimary && (
                        <span className="badge green">
                          <Star size={10} /> Primary
                        </span>
                      )}
                      {ct.title && <span className="faint">{ct.title}</span>}
                    </div>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {ct.email} {ct.whatsappPhone ? `· WA: ${ct.whatsappPhone}` : ''}
                    </span>
                  </div>
                  {ct.portalEnabled && <span className="badge green">Portal Active</span>}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setPortalContact(ct);
                      setPEnabled(ct.portalEnabled);
                      setPPassword('');
                      setPPerms(normalizePortalPermissions(ct.portalPermissions));
                      setGeneratedMagicUrl(null);
                    }}
                  >
                    <Shield size={12} /> Portal Access
                  </button>
                  <button
                    type="button"
                    className="ibtn ibtn-xs"
                    onClick={() => mut.deleteContact.mutate({ id: ct.id, customerId })}
                    aria-label="Delete contact"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'projects' && (
        <section className="panel">
          {projects.length === 0 ? (
            <EmptyState icon={<FolderKanban size={20} />} title="No linked projects" text="Link a project to this customer from Projects → New Project." />
          ) : (
            projects.map(p => (
              <div key={p.id} className="mini" onClick={() => onOpenProject(p.id)} role="link" tabIndex={0}>
                <span className="badge">{p.key}</span>
                <strong className="tt">{p.name}</strong>
                <span className="sp" />
                <span className="muted" style={{ fontSize: 12 }}>
                  {p.billingType.replaceAll('_', ' ')}
                </span>
                <span className="badge">{p.status}</span>
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'expenses' && (
        <section className="panel">
          {expenses.length === 0 ? (
            <EmptyState
              icon={<Receipt size={20} />}
              title="No customer expenses"
              text="Record pass-through or client expenses from Expenses or a linked Project."
            />
          ) : (
            expenses.map(ex => (
              <div key={ex.id} className="mini">
                <strong className="tt">{ex.title}</strong>
                <span className="faint">{ex.expenseDate}</span>
                <span className="sp" />
                {ex.isBillable && <span className="badge green">Billable</span>}
                <strong>{formatMoney(ex.amountMinor, ex.currency)}</strong>
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'sales' && (
        <div className="stack">
          <section className="panel">
            <div className="panel-h">
              <h2>Invoices ({invoicesQuery.data?.invoices.length ?? 0})</h2>
            </div>
            {(invoicesQuery.data?.invoices.length ?? 0) === 0 ? (
              <EmptyState icon={<Receipt size={18} />} title="No invoices yet" text="Invoices issued to this customer appear here." />
            ) : (
              (invoicesQuery.data?.invoices ?? []).map(inv => (
                <div key={inv.id} className="mini" style={{ padding: '10px 14px' }}>
                  <code style={{ fontWeight: 600 }}>{inv.invoiceNumber}</code>
                  <span className="badge">{inv.status.replace('_', ' ')}</span>
                  <span className="faint" style={{ fontSize: 12 }}>
                    Due {inv.dueDate}
                  </span>
                  <span className="sp" />
                  <strong>{formatMoney(inv.balanceDueMinor, inv.currency)} due</strong>
                  <a href={`/p/invoice/${inv.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                    Public Link
                  </a>
                </div>
              ))
            )}
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Estimates ({estimatesQuery.data?.estimates.length ?? 0})</h2>
            </div>
            {(estimatesQuery.data?.estimates.length ?? 0) === 0 ? (
              <EmptyState icon={<Receipt size={18} />} title="No estimates yet" text="Estimates shared with this customer appear here." />
            ) : (
              (estimatesQuery.data?.estimates ?? []).map(est => (
                <div key={est.id} className="mini" style={{ padding: '10px 14px' }}>
                  <code style={{ fontWeight: 600 }}>{est.estimateNumber}</code>
                  <span className="badge">{est.status}</span>
                  <span className="sp" />
                  <strong>{formatMoney(est.totalMinor, est.currency)}</strong>
                  <a href={`/p/estimate/${est.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                    Public Link
                  </a>
                </div>
              ))
            )}
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Credit Notes ({creditsQuery.data?.creditNotes.length ?? 0})</h2>
            </div>
            {(creditsQuery.data?.creditNotes.length ?? 0) === 0 ? (
              <EmptyState icon={<Receipt size={18} />} title="No credit notes" text="Issued customer credits and remaining balances appear here." />
            ) : (
              (creditsQuery.data?.creditNotes ?? []).map(cn => (
                <div key={cn.id} className="mini" style={{ padding: '10px 14px' }}>
                  <code style={{ fontWeight: 600 }}>{cn.creditNoteNumber}</code>
                  <span className="badge">{cn.status.replace('_', ' ')}</span>
                  <span className="sp" />
                  <strong>{formatMoney(cn.remainingMinor, cn.currency)} remaining</strong>
                </div>
              ))
            )}
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Proposals ({proposalsQuery.data?.proposals.length ?? 0})</h2>
            </div>
            {(proposalsQuery.data?.proposals.length ?? 0) === 0 ? (
              <EmptyState icon={<Receipt size={18} />} title="No proposals yet" text="Visual proposals prepared for this customer appear here." />
            ) : (
              (proposalsQuery.data?.proposals ?? []).map(prop => (
                <div key={prop.id} className="mini" style={{ padding: '10px 14px' }}>
                  <code style={{ fontWeight: 600 }}>{prop.proposalNumber}</code>
                  <span>{prop.title}</span>
                  <span className="badge">{prop.status}</span>
                  <span className="sp" />
                  <strong>{formatMoney(prop.totalMinor, prop.currency)}</strong>
                  <a href={`/p/proposal/${prop.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                    Public Link
                  </a>
                </div>
              ))
            )}
          </section>

          <section className="panel">
            <div className="panel-h">
              <h2>Contracts ({contractsQuery.data?.contracts.length ?? 0})</h2>
            </div>
            {(contractsQuery.data?.contracts.length ?? 0) === 0 ? (
              <EmptyState icon={<Receipt size={18} />} title="No contracts yet" text="Legal agreements and signed contracts appear here." />
            ) : (
              (contractsQuery.data?.contracts ?? []).map(ctr => (
                <div key={ctr.id} className="mini" style={{ padding: '10px 14px' }}>
                  <code style={{ fontWeight: 600 }}>{ctr.contractNumber}</code>
                  <span>{ctr.title}</span>
                  <span className="badge">{ctr.status.replace('_', ' ')}</span>
                  <span className="sp" />
                  <strong>{formatMoney(ctr.valueMinor, ctr.currency)}</strong>
                  <a href={`/p/contract/${ctr.publicToken}`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                    Signing Link
                  </a>
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {tab === 'payments' && (
        <section className="panel">
          {(paymentsQuery.data?.payments ?? []).length === 0 ? (
            <EmptyState
              icon={<CreditCard size={20} />}
              title="No payments recorded for this customer"
              text="Online Paystack/Flutterwave settlements and approved offline transfers will appear here."
            />
          ) : (
            (paymentsQuery.data?.payments ?? []).map(p => (
              <div key={p.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow">
                  <div className="row" style={{ gap: 6 }}>
                    <code style={{ fontWeight: 600 }}>{p.receiptNumber || p.reference}</code>
                    <span className="badge">{p.provider}</span>
                    <span className={`badge ${paymentStatusBadge(p.status)}`}>{p.status.replace('_', ' ')}</span>
                  </div>
                  <span className="faint" style={{ fontSize: 12 }}>
                    Invoice {p.invoiceNumber || p.invoiceId.slice(0, 8)} · {p.paymentDate}
                  </span>
                </div>
                <strong>{formatMoney(p.amountMinor, p.currency)}</strong>
                {p.receiptNumber && (
                  <a href={`/api/v1/payments/${p.id}/receipt/pdf`} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                    <Download size={12} /> Receipt
                  </a>
                )}
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'tickets' && (
        <section className="panel">
          {(ticketsQuery.data?.tickets ?? []).length === 0 ? (
            <EmptyState
              icon={<LifeBuoy size={20} />}
              title="No support tickets"
              text="Tickets submitted by this customer in Portal or via Email Piping appear here."
            />
          ) : (
            (ticketsQuery.data?.tickets ?? []).map(t => (
              <div key={t.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow" style={{ gap: 2 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <code>{t.ticketNumber}</code>
                    <strong>{t.subject}</strong>
                    <span className="badge">{t.status.replace('_', ' ')}</span>
                    <span className={`badge ${t.priority === 'urgent' ? 'red' : t.priority === 'high' ? 'amber' : ''}`}>{t.priority}</span>
                    {t.slaBreached && <span className="badge red">SLA Breached</span>}
                  </div>
                  <span className="faint" style={{ fontSize: 12 }}>
                    {t.department} · {t.replies.length} replies · via {t.source}
                  </span>
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'comms' && (
        <section className="panel">
          {(commsQuery.data?.logs ?? []).length === 0 ? (
            <EmptyState
              icon={<MessageCircle size={20} />}
              title="No communications yet"
              text="Email and Meta WhatsApp deliveries (sent, delivered, read receipts) for this customer appear here."
            />
          ) : (
            (commsQuery.data?.logs ?? []).map(l => (
              <div key={l.id} className="mini" style={{ padding: '10px 14px' }}>
                <div className="col grow" style={{ gap: 3 }}>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <span className={`badge ${l.channel === 'whatsapp' ? 'green' : 'blue'}`}>{l.channel}</span>
                    <code>{l.eventType}</code>
                    <span className={`badge ${l.status === 'read' || l.status === 'delivered' ? 'green' : l.status === 'failed' ? 'red' : 'blue'}`}>
                      {l.status}
                    </span>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {l.recipient}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5 }}>{l.subject || l.bodyPreview}</div>
                  <span className="faint" style={{ fontSize: 11 }}>
                    {new Date(l.createdAt).toLocaleString()}
                    {l.deliveredAt ? ` · Delivered ${new Date(l.deliveredAt).toLocaleTimeString()}` : ''}
                    {l.readAt ? ` · Read ${new Date(l.readAt).toLocaleTimeString()}` : ''}
                    {l.attachmentName ? ` · PDF: ${l.attachmentName}` : ''}
                  </span>
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {tab === 'vault' && (
        <div className="stack">
          <form onSubmit={addVault} className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ width: 170 }}
                placeholder="Label (e.g. cPanel)"
                value={vLabel}
                onChange={e => setVLabel(e.target.value)}
                required
              />
              <input className="input" style={{ width: 180 }} placeholder="Host / URL" value={vServer} onChange={e => setVServer(e.target.value)} />
              <input className="input" style={{ width: 150 }} placeholder="Username" value={vUser} onChange={e => setVUser(e.target.value)} />
              <input
                type="password"
                className="input grow"
                placeholder="Password / API key (encrypted AES-256-GCM)"
                value={vSecret}
                onChange={e => setVSecret(e.target.value)}
                required
              />
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={13} /> Save to Vault
              </button>
            </div>
          </form>

          <div className="panel">
            {vaultItems.length === 0 ? (
              <EmptyState
                icon={<KeyRound size={20} />}
                title="Vault is empty"
                text="Store client hosting logins, DNS credentials, or API keys encrypted with AES-256-GCM."
              />
            ) : (
              vaultItems.map(v => (
                <div key={v.id} className="mini" style={{ padding: '10px 14px' }}>
                  <div className="col grow">
                    <strong>{v.label}</strong>
                    <span className="faint" style={{ fontSize: 12 }}>
                      {v.serverAddress || '—'} · user: {v.username || '—'}
                    </span>
                    {revealedSecrets[v.id] && (
                      <code style={{ marginTop: 4, padding: '4px 8px', borderRadius: 4, background: 'var(--surface-2)', userSelect: 'all' }}>
                        {revealedSecrets[v.id]}
                      </code>
                    )}
                  </div>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void toggleReveal(v.id)}>
                    {revealedSecrets[v.id] ? <EyeOff size={13} /> : <Eye size={13} />}
                    {revealedSecrets[v.id] ? 'Hide' : 'Reveal'}
                  </button>
                  <button type="button" className="ibtn ibtn-xs" onClick={() => mut.deleteVaultItem.mutate({ id: v.id, customerId })}>
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {portalContact && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setPortalContact(null)} />
          <form
            className="modal fx-modal"
            onSubmit={e => {
              e.preventDefault();
              engMut.configureContactPortal.mutate(
                {
                  contactId: portalContact.id,
                  body: {
                    portalEnabled: pEnabled,
                    ...(pPassword.trim() ? { password: pPassword.trim() } : {}),
                    permissions: pPerms,
                  },
                },
                { onSuccess: () => setPortalContact(null) },
              );
            }}
          >
            <div className="modal-h">
              <h2>Client Portal Access · {portalContact.firstName}</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setPortalContact(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <label className="row" style={{ gap: 8, fontWeight: 600 }}>
                <input type="checkbox" checked={pEnabled} onChange={e => setPEnabled(e.target.checked)} />
                Enable Client Portal sign-in for {portalContact.email}
              </label>

              <div className="field">
                <label className="label">Set / Reset Portal Password (optional, min 8 chars)</label>
                <input
                  className="input"
                  type="password"
                  value={pPassword}
                  onChange={e => setPPassword(e.target.value)}
                  placeholder={portalContact.hasPortalPassword ? 'Leave blank to keep existing password' : 'Set initial portal password'}
                />
              </div>

              <div className="col" style={{ gap: 6 }}>
                <label className="label">Per-Contact Portal Permissions</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {PORTAL_PERMISSION_KEYS.map(key => (
                    <label key={key} className="row" style={{ gap: 6, fontSize: 13, padding: '6px 8px', borderRadius: 6, background: 'var(--surface-2)' }}>
                      <input type="checkbox" checked={pPerms[key]} onChange={e => setPPerms(prev => ({ ...prev, [key]: e.target.checked }))} />
                      <span style={{ textTransform: 'capitalize' }}>{key.replace('_', ' ')}</span>
                    </label>
                  ))}
                </div>
              </div>

              {portalContact.portalEnabled && (
                <div style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }} className="col">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      engMut.generateContactMagicLink.mutate(portalContact.id, {
                        onSuccess: res => {
                          setGeneratedMagicUrl(res.magicUrl);
                          void navigator.clipboard.writeText(res.magicUrl);
                          toast('Magic login link copied to clipboard');
                        },
                      });
                    }}
                  >
                    <Sparkles size={13} /> Generate &amp; Copy 1-Time Magic Login Link
                  </button>
                  {generatedMagicUrl && <code style={{ fontSize: 11, marginTop: 6, wordBreak: 'break-all', color: 'var(--accent)' }}>{generatedMagicUrl}</code>}
                </div>
              )}
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setPortalContact(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={engMut.configureContactPortal.isPending}>
                Save Portal Access
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
