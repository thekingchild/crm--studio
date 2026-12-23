import { HelpCenter } from '../help/HelpCenter.js';
import { Connections } from '../profile/Connections.js';
import { RemindersPage } from '../reminders/RemindersPage.js';
import { reminderScopes, ALL_GROUP, type CustomerGroupDto } from '@crm-studio/shared';
import { ModalSurface } from '../../components/ModalSurface.js';
import { RecordTable, TableControls } from '../../components/RecordTable.js';
import { useTableLayout, type TableSpec } from '../../components/tableLayout.js';
import { buildWorkspacePath, parseWorkspacePath } from '../../lib/router.js';
import { customerPolicyFields, type RoleAccess } from '@crm-studio/shared';
import { CustomerOwner, fieldLabels } from '../platform/RecordAccessPanel.js';
import { useRealtimeSync } from '../../lib/realtime.js';
import { Activities, CustomerTimeline } from './Activities.js';
import { Opportunities } from './Opportunities.js';
import { SalesList, DuplicateHint, MergeReviewPanel } from './SalesLists.js';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Calendar,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  Globe,
  KeyRound,
  LifeBuoy,
  LogIn,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Power,
  Printer,
  Receipt,
  Shield,
  SlidersHorizontal,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  CURRENCY_META,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type ContactDto,
  customerMergePermissions,
  type CustomerDto,
  type CustomerStatus,
  type CustomerType,
  type CustomFieldDefinitionDto,
  type HelpdeskTicketDto,
  type NotificationDeliveryLogDto,
  type PaymentDto,
} from '@crm-studio/shared';
import { DatePicker, formatDisplayDate } from '../../components/DatePicker.js';
import { PaginationBar } from '../../components/PaginationBar.js';
import { InternationalPhoneInput } from '../../components/PhoneInput.js';
import { EmptyState, useToast } from '../../components/ui.js';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useCreditNotes, useEstimates, useInvoices } from '../billing/useBilling.js';
import { CustomerStatementPanel } from '../billing/CustomerStatementPanel.js';
import { ContactPortalAccess } from './ContactPortalAccess.js';
import { useContracts, useProposals } from '../engagement/useEngagement.js';
import { PaymentDetailModal, paymentStatusBadge } from '../payments/PaymentsPage.js';
import { usePaymentMutations, usePayments } from '../payments/usePayments.js';
import { useCrmMutations, useCustomerGroups, useCustomer360, useCustomers, useCustomFields } from './useCrm.js';

function CustomerFormModal({
  initial,
  defaultCurrency,
  customFields,
  busy,
  onClose,
  onSubmit,
  rule,
}: {
  initial?: CustomerDto | null;
  defaultCurrency: string;
  customFields: CustomFieldDefinitionDto[];
  busy: boolean;
  onClose: () => void;
  rule?: RoleAccess;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [type, setType] = useState<CustomerType>(initial?.type ?? 'company');
  const groups = useCustomerGroups();
  const [groupIds, setGroupIds] = useState<string[]>(initial?.groupIds?.filter(id => id !== ALL_GROUP.id) ?? (initial?.groupId ? [initial.groupId] : []));
  const [newGroup, setNewGroup] = useState('');
  const addGroup = useMutation({
    mutationFn: () => apiFetch<{ group: CustomerGroupDto }>('/api/v1/customer-groups', { method: 'POST', body: JSON.stringify({ name: newGroup }) }),
    onSuccess: ({ group }) => {
      setGroupIds(prev => [...prev, group.id]);
      setNewGroup('');
      void groups.refetch();
    },
  });
  const [companyName, setCompanyName] = useState(initial?.companyName ?? '');
  const [code, setCode] = useState(initial?.code ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [whatsappPhone, setWhatsappPhone] = useState(initial?.whatsappPhone ?? '');
  const [website, setWebsite] = useState(initial?.website ?? '');
  const [taxId, setTaxId] = useState(initial?.taxId ?? '');
  const [currency, setCurrency] = useState(initial?.currency ?? (defaultCurrency || 'NGN'));
  const [status, setStatus] = useState<CustomerStatus>(initial?.status ?? 'active');
  const [joinedDate, setJoinedDate] = useState(initial?.joinedDate ?? new Date().toISOString().slice(0, 10));
  const [street, setStreet] = useState(initial?.billingAddress?.street ?? '');
  const [city, setCity] = useState(initial?.billingAddress?.city ?? '');
  const [stateVal, setStateVal] = useState(initial?.billingAddress?.state ?? '');
  const [country, setCountry] = useState(initial?.billingAddress?.country ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [customValues, setCustomValues] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    if (initial?.customFields) {
      for (const [k, v] of Object.entries(initial.customFields)) out[k] = String(v ?? '');
    }
    return out;
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!companyName.trim()) return;
    const body: Record<string, unknown> = {
      type,
      companyName: companyName.trim(),
      groupIds,
      ...(code.trim() ? { code: code.trim() } : {}),
      email: email.trim(),
      phone: phone.trim(),
      whatsappPhone: whatsappPhone.trim() || phone.trim(),
      website: website.trim(),
      taxId: taxId.trim(),
      currency,
      status,
      joinedDate,
      notes: notes.trim(),
      billingAddress: {
        street: street.trim(),
        city: city.trim(),
        state: stateVal.trim(),
        postalCode: initial?.billingAddress?.postalCode ?? '',
        country: country.trim(),
      },
      customFields: customValues,
    };
    for (const key of customerPolicyFields) if (rule?.fields[key]) delete body[key];
    onSubmit(body);
  }

  return (
    <ModalSurface className="customer-editor" label={initial ? `Edit Customer — ${initial.companyName}` : 'New Customer'} close={onClose}>
      <form className="modal fx-modal" onSubmit={handleSubmit} style={{ maxWidth: 620 }}>
        <div className="modal-h">
          <h2>{initial ? `Edit Customer — ${initial.companyName}` : 'New Customer'}</h2>
          <button type="button" className="ibtn ibtn-sm" aria-label="Close customer editor" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="modal-b col" style={{ gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
          {rule && <div className="muted">Only editable fields are shown.</div>}
          <div className="field">
            <span className="label">Customer groups</span>
            <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
              <span className="badge">All Group · automatic</span>
              {groups.data?.groups
                .filter(g => g.id !== ALL_GROUP.id)
                .map(g => (
                  <label key={g.id} className="row">
                    <input
                      type="checkbox"
                      checked={groupIds.includes(g.id)}
                      onChange={e => setGroupIds(e.target.checked ? [...groupIds, g.id] : groupIds.filter(id => id !== g.id))}
                    />
                    {g.name}
                  </label>
                ))}
            </div>
            {!rule && (
              <div className="row">
                <input
                  className="input"
                  placeholder="New group name"
                  aria-label="New group name"
                  maxLength={80}
                  value={newGroup}
                  onChange={e => setNewGroup(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (newGroup.trim() && !addGroup.isPending) addGroup.mutate();
                    }
                  }}
                />
                <button className="btn btn-secondary" type="button" disabled={!newGroup.trim() || addGroup.isPending} onClick={() => addGroup.mutate()}>
                  Add group
                </button>
              </div>
            )}
            {addGroup.error && <span role="alert">{addGroup.error.message}</span>}
          </div>
          {!rule && !initial && <DuplicateHint identity={{ companyName, email, phone, taxId }} />}
          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label" htmlFor="customer-type">
                Type
              </label>
              <select className="input" id="customer-type" value={type} onChange={e => setType(e.target.value as CustomerType)}>
                <option value="company">Company</option>
                <option value="individual">Individual</option>
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="customer-status">
                Status
              </label>
              <select className="input" id="customer-status" value={status} onChange={e => setStatus(e.target.value as CustomerStatus)}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="customer-currency">
                Currency
              </label>
              <select className="input" id="customer-currency" value={currency} onChange={e => setCurrency(e.target.value)}>
                {Object.entries(CURRENCY_META).map(([cCode, m]) => (
                  <option key={cCode} value={cCode}>
                    {cCode} ({m.symbol})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">Joining Date</label>
              <DatePicker
                aria-label={'Joining Date ' + (joinedDate ? formatDisplayDate(joinedDate) : 'Select date…')}
                value={joinedDate}
                onChange={setJoinedDate}
                required
              />
            </div>
          </div>

          <div className="grid2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label" htmlFor="customer-companyName">
                {type === 'company' ? 'Company Name *' : 'Full Name *'}
              </label>
              <input
                className="input"
                id="customer-companyName"
                value={companyName}
                onChange={e => setCompanyName(e.target.value)}
                placeholder="Paybridge Africa Ltd"
                required
                data-initial-focus
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="customer-code">
                Customer Code
              </label>
              <input className="input" id="customer-code" value={code} onChange={e => setCode(e.target.value)} placeholder="Auto-generated if blank" />
            </div>
          </div>

          <div className="grid2" style={{ gap: 10 }}>
            {!rule?.fields.email && (
              <div className="field">
                <label className="label" htmlFor="customer-email">
                  Billing Email
                </label>
                <input
                  type="email"
                  className="input"
                  id="customer-email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="billing@company.com"
                />
              </div>
            )}
            {!rule?.fields.taxId && (
              <div className="field">
                <label className="label" htmlFor="customer-taxId">
                  Tax / VAT / TIN
                </label>
                <input className="input" id="customer-taxId" value={taxId} onChange={e => setTaxId(e.target.value)} placeholder="TIN-123456" />
              </div>
            )}
            {!rule?.fields.phone && (
              <div className="field">
                <label className="label" htmlFor="customer-phone">
                  Phone (International)
                </label>
                <InternationalPhoneInput id="customer-phone" value={phone} onChange={setPhone} />
              </div>
            )}
            {!rule?.fields.whatsappPhone && (
              <div className="field">
                <label className="label" htmlFor="customer-whatsappPhone">
                  WhatsApp Number (E.164)
                </label>
                <InternationalPhoneInput id="customer-whatsappPhone" value={whatsappPhone} onChange={setWhatsappPhone} whatsappHint />
              </div>
            )}
            {!rule?.fields.website && (
              <div className="field">
                <label className="label" htmlFor="customer-website">
                  Website
                </label>
                <input className="input" id="customer-website" value={website} onChange={e => setWebsite(e.target.value)} placeholder="https://company.com" />
              </div>
            )}
            {!rule?.fields.billingAddress && (
              <div className="field">
                <label className="label" htmlFor="customer-street">
                  Street Address
                </label>
                <input className="input" id="customer-street" value={street} onChange={e => setStreet(e.target.value)} placeholder="14 Broad Street" />
              </div>
            )}
            {!rule?.fields.billingAddress && (
              <div className="field">
                <label className="label" htmlFor="customer-city">
                  City
                </label>
                <input className="input" id="customer-city" value={city} onChange={e => setCity(e.target.value)} placeholder="Lagos" />
              </div>
            )}
            {!rule?.fields.billingAddress && (
              <div className="field">
                <label className="label" htmlFor="customer-stateVal">
                  State / Region
                </label>
                <input className="input" id="customer-stateVal" value={stateVal} onChange={e => setStateVal(e.target.value)} placeholder="Lagos State" />
              </div>
            )}
            {!rule?.fields.billingAddress && (
              <div className="field">
                <label className="label" htmlFor="customer-country">
                  Country
                </label>
                <input className="input" id="customer-country" value={country} onChange={e => setCountry(e.target.value)} placeholder="Nigeria" />
              </div>
            )}
          </div>

          {!rule?.fields.notes && (
            <div className="field">
              <label className="label" htmlFor="customer-notes">
                Internal Notes
              </label>
              <textarea
                className="input"
                rows={2}
                id="customer-notes"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="Account notes, SLA details, billing preferences…"
              />
            </div>
          )}

          {!rule?.fields.customFields &&
            customFields.map(f => (
              <div key={f.id} className="field">
                <label className="label" htmlFor={'customer-field-' + f.id}>
                  {f.label}
                </label>
                <input
                  className="input"
                  type={f.fieldType === 'number' ? 'number' : f.fieldType === 'date' ? 'date' : 'text'}
                  id={'customer-field-' + f.id}
                  value={customValues[f.key] ?? ''}
                  onChange={e => setCustomValues(prev => ({ ...prev, [f.key]: e.target.value }))}
                />
              </div>
            ))}
        </div>
        <div className="modal-f">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || addGroup.isPending || !companyName.trim()}>
            {busy ? 'Saving…' : initial ? 'Save Changes' : 'Create Customer'}
          </button>
        </div>
      </form>
    </ModalSurface>
  );
}

export function customerTable(rule?: RoleAccess): TableSpec {
  const email = rule?.fields.email !== 'hidden';
  const whatsapp = rule?.fields.whatsappPhone !== 'hidden';
  return {
    label: 'customers',
    primary: { id: 'companyName', label: 'Customer', width: 195, sortable: true },
    columns: [
      { id: 'groups', label: 'Groups', width: 155, sortable: true },
      { id: 'code', label: 'Code', width: 110, sortable: true },
      ...(email || whatsapp ? [{ id: 'contact', label: email && whatsapp ? 'Email & WhatsApp' : email ? 'Email' : 'WhatsApp', width: 205 }] : []),
      { id: 'currency', label: 'Currency', width: 104, sortable: true },
      { id: 'joinedDate', label: 'Joined', width: 125, sortable: true },
      ...(!rule
        ? [
            { id: 'contacts', label: 'Contacts', width: 102, sortable: true },
            { id: 'projects', label: 'Projects', width: 102, sortable: true },
          ]
        : []),
      { id: 'status', label: 'Status', width: 115, sortable: true },
      { id: 'createdAt', label: 'Created', width: 125, sortable: true, hidden: true },
    ],
    sortBy: 'createdAt',
    sortDir: 'desc',
  };
}

export function CustomersPage(props: Parameters<typeof CustomerList>[0]) {
  const { can, session } = useAuth();
  if (!can('customers:read')) return <p role="alert">Ask a workspace administrator for customer access.</p>;
  return <CustomerList key={session?.workspace.id + ':' + session?.user.id} {...props} />;
}

function CustomerList({ defaultCurrency, onSelectCustomer, rule }: { rule?: RoleAccess; defaultCurrency: string; onSelectCustomer: (id: string) => void }) {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const groups = useCustomerGroups().data?.groups ?? [];
  const [groupFilter, setGroupFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'inactive'>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const table = useTableLayout('customers', customerTable(rule), () => setPage(1));
  const { sortBy, sortDir } = table.layout;
  const [views, setViews] = useState(false);
  const savedViews = views && !rule;
  const customersQuery = useCustomers({
    enabled: !savedViews,
    search: q.trim() || undefined,
    groupId: groupFilter || undefined,
    status: statusFilter || undefined,
    sortBy,
    sortDir,
    page,
    pageSize,
  });
  const mut = useCrmMutations();
  const [showNew, setShowNew] = useState(false);
  const [editTarget, setEditTarget] = useState<CustomerDto | null>(null);
  const [showFields, setShowFields] = useState(false);
  const editing = can('customers:write') && (showNew || !!editTarget);
  const managingFields = showFields && !rule && can('workspace:manage');
  const customFieldsQuery = useCustomFields('customer', managingFields || (editing && !rule?.fields.customFields));

  // New Custom Field form state
  const [cfLabel, setCfLabel] = useState('');
  const [cfKey, setCfKey] = useState('');
  const [cfType, setCfType] = useState<'text' | 'number' | 'date' | 'url'>('text');

  const customers = customersQuery.data?.customers ?? [];
  const meta = customersQuery.data?.meta;
  useEffect(() => {
    if (rule && editTarget && !customersQuery.isFetching && !customersQuery.data?.customers.some(c => c.id === editTarget.id)) setEditTarget(null);
  }, [rule, editTarget, customersQuery.data, customersQuery.isFetching]);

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
          {!savedViews && customersQuery.isSuccess && <p>{meta?.total ?? customers.length} client organizations & individuals</p>}
        </div>
        <div className="acts">
          {!savedViews && (
            <input
              aria-label="Search customers"
              className="input"
              style={{ width: 260, maxWidth: '100%' }}
              placeholder={rule ? 'Search customers…' : 'Search name, code, email, or contact email…'}
              value={q}
              onChange={e => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
          )}
          {!rule && (
            <button className="btn btn-secondary" onClick={() => setViews(!views)}>
              {views ? 'Customer list' : 'Saved views'}
            </button>
          )}
          <a href="/api/v1/data/export/customers" download className="btn btn-secondary">
            <Download size={14} /> Export CSV
          </a>
          {!rule && can('workspace:manage') && (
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

      {savedViews ? (
        <SalesList />
      ) : (
        <>
          <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            {(['', 'active', 'inactive'] as const).map(st => (
              <button
                key={st || 'all'}
                type="button"
                className={`btn btn-sm ${statusFilter === st ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
              >
                {st ? (st === 'active' ? 'Active' : 'Inactive') : 'All Customers'}
              </button>
            ))}
            <span className="sp" />
            <select
              className="input"
              style={{ maxWidth: 180 }}
              aria-label="Filter by customer group"
              value={groupFilter}
              onChange={e => {
                setGroupFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Group</option>
              {groups
                .filter(g => g.id !== ALL_GROUP.id)
                .map(g => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </select>
            <TableControls table={table} />
          </div>

          {customersQuery.isError ? (
            <div className="panel panel-b row wrap" role="alert">
              Couldn't load customers.{' '}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void customersQuery.refetch()}>
                Retry
              </button>
            </div>
          ) : customersQuery.isSuccess && customers.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={<Building2 size={20} />}
                title={q.trim() || statusFilter || groupFilter ? 'No matching customers' : 'No customers yet'}
                text={
                  q.trim() || statusFilter || groupFilter
                    ? 'Try a different search, group or status.'
                    : 'Add a client company or convert a lead from the Sales Pipeline.'
                }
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
            <div className="panel">
              <RecordTable
                table={table}
                rows={customers}
                onOpen={c => onSelectCustomer(c.id)}
                cells={{
                  groups: c =>
                    groups
                      .filter(g => c.groupIds?.includes(g.id))
                      .map(g => (
                        <span key={g.id} className="badge">
                          {g.name}
                        </span>
                      )),
                  companyName: c => (
                    <div className="col">
                      <strong style={{ fontWeight: 500 }}>{c.companyName}</strong>
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        {c.type === 'company' ? 'Company' : 'Individual'}
                        {rule?.fields.taxId !== 'hidden' && c.taxId ? ` · Tax ID: ${c.taxId}` : ''}
                      </span>
                    </div>
                  ),
                  code: c => <code>{c.code}</code>,
                  contact: c => (
                    <div className="col">
                      {rule?.fields.email !== 'hidden' && (
                        <>
                          <span>{c.email || c.contactEmails?.[0] || '—'}</span>
                          {!rule && (
                            <span className="muted">
                              {c.contactEmails
                                ?.filter(email => email !== (c.email || c.contactEmails?.[0]))
                                .slice(0, 2)
                                .join(', ')}
                            </span>
                          )}
                        </>
                      )}
                      {rule?.fields.whatsappPhone !== 'hidden' && c.whatsappPhone && <span className="muted">{c.whatsappPhone}</span>}
                    </div>
                  ),
                  currency: c => <span className="badge">{c.currency}</span>,
                  joinedDate: c => c.joinedDate || c.createdAt.slice(0, 10),
                  contacts: c => c.contactCount,
                  projects: c => c.projectCount,
                  status: c => (
                    <span className={`badge ${c.status === 'active' ? 'green' : 'gray'}`}>
                      <span className="dot" />
                      {c.status}
                    </span>
                  ),
                  createdAt: c => c.createdAt.slice(0, 10),
                }}
                actions={c => (
                  <div className="row">
                    <button type="button" className="btn btn-secondary btn-sm" aria-label={'View ' + c.companyName} onClick={() => onSelectCustomer(c.id)}>
                      <Eye size={12} /> View
                    </button>
                    {can('customers:write') && (
                      <button type="button" className="btn btn-secondary btn-sm" aria-label={'Edit ' + c.companyName} onClick={() => setEditTarget(c)}>
                        <Pencil size={12} /> Edit
                      </button>
                    )}
                  </div>
                )}
              />
              {customersQuery.isPending && (
                <div className="panel-b muted" role="status">
                  Loading customers…
                </div>
              )}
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
        </>
      )}
      {editing && showNew && (
        <CustomerFormModal
          rule={rule}
          defaultCurrency={defaultCurrency}
          customFields={customFieldsQuery.data?.fields ?? []}
          busy={mut.createCustomer.isPending}
          onClose={() => setShowNew(false)}
          onSubmit={body => mut.createCustomer.mutate(body, { onSuccess: () => setShowNew(false) })}
        />
      )}

      {editing && editTarget && (
        <CustomerFormModal
          rule={rule}
          initial={editTarget}
          defaultCurrency={defaultCurrency}
          customFields={customFieldsQuery.data?.fields ?? []}
          busy={mut.updateCustomer.isPending}
          onClose={() => setEditTarget(null)}
          onSubmit={body => mut.updateCustomer.mutate({ id: editTarget.id, body }, { onSuccess: () => setEditTarget(null) })}
        />
      )}

      {managingFields && (
        <ModalSurface className="modal record-dialog fx-modal" label="Customer custom fields" close={() => setShowFields(false)}>
          <div className="modal-h">
            <h2>Customer Custom Fields</h2>
            <button type="button" aria-label="Close custom fields" className="ibtn ibtn-sm" onClick={() => setShowFields(false)}>
              <X size={15} />
            </button>
          </div>
          <div className="modal-b col" style={{ gap: 12 }}>
            <form onSubmit={submitCustomField} className="row" style={{ gap: 8 }}>
              <input
                className="input grow"
                aria-label="Field label"
                placeholder="Field label (e.g. Industry)"
                value={cfLabel}
                onChange={e => setCfLabel(e.target.value)}
                required
              />
              <select
                className="input"
                aria-label="Field type"
                style={{ width: 110 }}
                value={cfType}
                onChange={e => setCfType(e.target.value as 'text' | 'number' | 'date' | 'url')}
              >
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
        </ModalSurface>
      )}
    </div>
  );
}

export function Customer360Page({ customerId, onBack, onOpenProject }: { customerId: string; onBack: () => void; onOpenProject: (projectId: string) => void }) {
  const { can, session } = useAuth();
  const { toast } = useToast();
  const detailQuery = useCustomer360(customerId);
  const customFieldsQuery = useCustomFields('customer');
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
  const [showImpersonateModal, setShowImpersonateModal] = useState(false);
  const [impContactId, setImpContactId] = useState('');
  const [impReason, setImpReason] = useState('');
  const [impBusy, setImpBusy] = useState(false);

  async function launchImpersonation(contactIdOverride?: string, reasonText = '') {
    setImpBusy(true);
    try {
      const endpoint = contactIdOverride ? `/api/v1/contacts/${contactIdOverride}/portal/impersonate` : `/api/v1/customers/${customerId}/portal/impersonate`;
      const res = await apiFetch<{ portalUrl: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          ...(contactIdOverride ? {} : impContactId ? { contactId: impContactId } : {}),
          reason: reasonText.trim(),
        }),
      });
      setShowImpersonateModal(false);
      setImpReason('');
      window.location.assign(res.portalUrl || '/portal');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Unable to start customer impersonation');
    } finally {
      setImpBusy(false);
    }
  }
  const commsQuery = useQuery({
    queryKey: ['notifications', 'logs', 'customer', customerId],
    queryFn: () => apiFetch<{ logs: NotificationDeliveryLogDto[] }>(`/api/v1/notifications/logs?customerId=${encodeURIComponent(customerId)}`),
  });
  const mut = useCrmMutations();
  const payMut = usePaymentMutations();
  const initialTab = new URLSearchParams(window.location.search).get('tab');
  const [tab, setTab] = useState<
    'timeline' | 'activities' | 'duplicates' | 'overview' | 'contacts' | 'projects' | 'sales' | 'payments' | 'expenses' | 'tickets' | 'comms' | 'vault'
  >(initialTab === 'activities' || initialTab === 'comms' || initialTab === 'timeline' ? initialTab : 'overview');
  const [showEditCustomer, setShowEditCustomer] = useState(false);
  const [viewPayment, setViewPayment] = useState<PaymentDto | null>(null);
  const [rejectPaymentTarget, setRejectPaymentTarget] = useState<PaymentDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [refundPaymentTarget, setRefundPaymentTarget] = useState<PaymentDto | null>(null);
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundRequestId, setRefundRequestId] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [editContact, setEditContact] = useState<ContactDto | null>(null);
  const [ecFirst, setEcFirst] = useState('');
  const [ecLast, setEcLast] = useState('');
  const [ecEmail, setEcEmail] = useState('');
  const [ecPhone, setEcPhone] = useState('');
  const [ecWa, setEcWa] = useState('');
  const [ecWaConfirmed, setEcWaConfirmed] = useState(false);
  const [ecWaConsent, setEcWaConsent] = useState(false);
  const [ecTitle, setEcTitle] = useState('');
  const [ecPrimary, setEcPrimary] = useState(false);

  // Portal Access modal state
  const [portalContact, setPortalContact] = useState<ContactDto | null>(null);
  // Add contact state
  const [cFirst, setCFirst] = useState('');
  const [cLast, setCLast] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cWa, setCWa] = useState('');
  const [cWaConfirmed, setCWaConfirmed] = useState(false);
  const [cWaConsent, setCWaConsent] = useState(false);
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
        {detailQuery.isError ? (
          <div className="panel panel-b row wrap" role="alert">
            Couldn't load the customer profile.{' '}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void detailQuery.refetch()}>
              Retry
            </button>
          </div>
        ) : (
          <span className="muted" role="status">
            Loading Customer 360° profile…
          </span>
        )}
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
          whatsappVerified: cWaConfirmed,
          whatsappConsentRecorded: cWaConsent,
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
          setCWaConfirmed(false);
          setCWaConsent(false);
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
              <code>{customer.code}</code> · {customer.currency} · Joined {customer.joinedDate || customer.createdAt.slice(0, 10)} · {contacts.length} contacts
              · {projects.length} projects
            </p>
          </div>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className={`badge ${customer.status === 'active' ? 'green' : 'gray'}`}>{customer.status}</span>
          {session?.user.role.key === 'owner' && <CustomerOwner customer={customer} />}
          {can('customers:impersonate') && contacts.some(ct => ct.portalEnabled) && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const portalCts = contacts.filter(ct => ct.portalEnabled);
                const def = portalCts.find(ct => ct.isPrimary) ?? portalCts[0];
                setImpContactId(def?.id ?? '');
                setImpReason('');
                setShowImpersonateModal(true);
              }}
              title="Sign in to Client Portal as this customer (audited, preserves your staff session)"
            >
              <LogIn size={13} /> Login as Customer
            </button>
          )}
          {can('customers:write') && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  mut.updateCustomer.mutate({
                    id: customer.id,
                    body: { status: customer.status === 'active' ? 'inactive' : 'active' },
                  })
                }
              >
                <Power size={13} /> {customer.status === 'active' ? 'Set Inactive' : 'Set Active'}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowEditCustomer(true)}>
                <Pencil size={13} /> Edit Customer
              </button>
            </>
          )}
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {(
          [
            ['overview', 'Overview', Building2],
            ['activities', 'Activities', Users],
            ['timeline', 'Timeline', MessageCircle],
            ...(customerMergePermissions.every(p => can(p)) ? [['duplicates', 'Duplicates', Users] as const] : []),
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

      {tab === 'activities' && (
        <div className="sales">
          <Activities key={customerId} customerId={customerId} />
          {can('leads:read') && <Opportunities customerId={customerId} defaultCurrency={customer.currency} />}
        </div>
      )}
      {tab === 'timeline' && <CustomerTimeline key={customerId} customerId={customerId} />}
      {tab === 'duplicates' && <MergeReviewPanel key={customerId} survivor={customer} />}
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
                <Calendar size={14} className="muted" />
                <span className="muted" style={{ marginLeft: 6 }}>
                  Joining Date
                </span>
                <span className="sp" />
                <strong>{customer.joinedDate || customer.createdAt.slice(0, 10)}</strong>
              </div>
              <div className="row">
                <Globe size={14} className="muted" />
                <span className="muted" style={{ marginLeft: 6 }}>
                  Website
                </span>
                <span className="sp" />
                <strong>{customer.website || '—'}</strong>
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
          {can('customers:write') && (
            <form onSubmit={addContact} className="panel" style={{ padding: 14 }}>
              <div className="grid2" style={{ gap: 10, marginBottom: 10 }}>
                <input
                  className="input"
                  aria-label="First name"
                  autoComplete="given-name"
                  placeholder="First name *"
                  value={cFirst}
                  onChange={e => setCFirst(e.target.value)}
                  required
                />
                <input
                  className="input"
                  aria-label="Last name"
                  autoComplete="family-name"
                  placeholder="Last name"
                  value={cLast}
                  onChange={e => setCLast(e.target.value)}
                />
                <input
                  type="email"
                  className="input"
                  aria-label="Email"
                  autoComplete="email"
                  placeholder="Email *"
                  value={cEmail}
                  onChange={e => setCEmail(e.target.value)}
                  required
                />
                <input
                  className="input"
                  aria-label="Role or title"
                  autoComplete="organization-title"
                  placeholder="Role / Title"
                  value={cTitle}
                  onChange={e => setCTitle(e.target.value)}
                />
                <div>
                  <InternationalPhoneInput
                    value={cWa}
                    onChange={value => {
                      setCWa(value);
                      setCWaConfirmed(false);
                      setCWaConsent(false);
                    }}
                    placeholder="WhatsApp number"
                    whatsappHint
                  />
                  {cWa && (
                    <>
                      <label className="row" style={{ marginTop: 6, fontSize: 12 }}>
                        <input type="checkbox" checked={cWaConfirmed} onChange={e => setCWaConfirmed(e.target.checked)} /> Confirmed number and consent for
                        WhatsApp ticket updates
                      </label>
                      <label className="row">
                        <input type="checkbox" checked={cWaConsent} onChange={event => setCWaConsent(event.target.checked)} />
                        Recipient consented to WhatsApp document and billing notifications
                      </label>
                    </>
                  )}
                </div>
                <div className="record-actions">
                  <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                    <input type="checkbox" checked={cPrimary} onChange={e => setCPrimary(e.target.checked)} /> Primary contact
                  </label>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={mut.createContact.isPending}>
                    <Plus size={13} /> Add Contact
                  </button>
                </div>
              </div>
            </form>
          )}

          <div className="panel">
            {contacts.length === 0 ? (
              <EmptyState
                icon={<Users size={20} />}
                title="No contacts yet"
                text="Add people at this company to send invoices, estimates, and WhatsApp alerts."
              />
            ) : (
              contacts.map(ct => (
                <div key={ct.id} className="mini responsive-record">
                  <div className="col record-summary">
                    <div className="record-labels">
                      <strong>
                        {ct.firstName} {ct.lastName}
                      </strong>
                      {ct.isPrimary && (
                        <span className="badge green">
                          <Star size={10} /> Primary
                        </span>
                      )}
                      {ct.title && <span className="faint">{ct.title}</span>}
                      {ct.portalEnabled ? (
                        <span className="badge green">Portal Active</span>
                      ) : ct.portalPermissions?.suspended ? (
                        <span className="badge amber">Portal suspended</span>
                      ) : (
                        ct.portalPermissions?.revoked && <span className="badge">Portal revoked</span>
                      )}
                    </div>
                    <div className="record-labels faint" style={{ fontSize: 12 }}>
                      <a className="link" href={`mailto:${ct.email}`}>
                        {ct.email}
                      </a>
                      {ct.whatsappPhone && <span>WhatsApp {ct.whatsappPhone}</span>}
                    </div>
                  </div>
                  <div className="record-actions">
                    {ct.portalEnabled && can('customers:impersonate') && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={impBusy}
                        onClick={() => {
                          setImpContactId(ct.id);
                          setImpReason('');
                          setShowImpersonateModal(true);
                        }}
                        title="Impersonate this contact in the Client Portal (audited)"
                      >
                        <LogIn size={12} /> Impersonate
                      </button>
                    )}
                    {can('customers:write') && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setEditContact(ct);
                            setEcFirst(ct.firstName);
                            setEcLast(ct.lastName);
                            setEcEmail(ct.email);
                            setEcPhone(ct.phone);
                            setEcWa(ct.whatsappPhone);
                            setEcWaConfirmed(ct.whatsappVerified === true);
                            setEcWaConsent(Boolean(ct.whatsappConsentAt));
                            setEcTitle(ct.title);
                            setEcPrimary(ct.isPrimary);
                          }}
                        >
                          <Pencil size={12} /> Edit
                        </button>
                        {can('customers:impersonate') && (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPortalContact(ct)}>
                            <Shield size={12} /> Portal Access
                          </button>
                        )}
                        <button
                          type="button"
                          className="ibtn ibtn-xs"
                          disabled={mut.deleteContact.isPending}
                          onClick={() => {
                            if (window.confirm(`Delete ${ct.firstName} ${ct.lastName} from this customer?`))
                              mut.deleteContact.mutate({ id: ct.id, customerId });
                          }}
                          aria-label="Delete contact"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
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
          <section className="panel" style={{ padding: 14 }}>
            <h2 style={{ margin: '0 0 10px', fontSize: 15 }}>Account Statement &amp; AR Aging</h2>
            <CustomerStatementPanel mode="staff" customerId={customerId} customerName={customer.companyName} />
          </section>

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
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewPayment(p)}>
                    <Eye size={12} /> View
                  </button>
                  {p.receiptNumber && (
                    <>
                      <a
                        href={`/api/v1/payments/${p.id}/receipt/html`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                        title="Print Receipt"
                      >
                        <Printer size={12} /> Print
                      </a>
                      <a
                        href={`/api/v1/payments/${p.id}/receipt/pdf`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                        title="Download Receipt PDF"
                      >
                        <Download size={12} /> PDF
                      </a>
                    </>
                  )}
                </div>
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

      {portalContact && <ContactPortalAccess contact={portalContact} close={() => setPortalContact(null)} />}

      {showEditCustomer && (
        <CustomerFormModal
          initial={customer}
          defaultCurrency={customer.currency}
          customFields={customFieldsQuery.data?.fields ?? []}
          busy={mut.updateCustomer.isPending}
          onClose={() => setShowEditCustomer(false)}
          onSubmit={body => mut.updateCustomer.mutate({ id: customer.id, body }, { onSuccess: () => setShowEditCustomer(false) })}
        />
      )}

      {editContact && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setEditContact(null)} />
          <form
            className="modal fx-modal"
            style={{ maxWidth: 500 }}
            onSubmit={e => {
              e.preventDefault();
              mut.updateContact.mutate(
                {
                  id: editContact.id,
                  customerId,
                  body: {
                    firstName: ecFirst.trim(),
                    lastName: ecLast.trim(),
                    email: ecEmail.trim(),
                    phone: ecPhone.trim(),
                    whatsappPhone: ecWa.trim(),
                    whatsappVerified: ecWaConfirmed,
                    whatsappConsentRecorded: ecWaConsent,
                    ...(ecWaConfirmed && !editContact.whatsappVerified ? { whatsappOptIn: true } : {}),
                    title: ecTitle.trim(),
                    isPrimary: ecPrimary,
                  },
                },
                { onSuccess: () => setEditContact(null) },
              );
            }}
          >
            <div className="modal-h">
              <h2>Edit Contact</h2>
              <button type="button" className="ibtn ibtn-sm" aria-label="Close contact editor" onClick={() => setEditContact(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">First Name *</label>
                  <input className="input" value={ecFirst} onChange={e => setEcFirst(e.target.value)} required />
                </div>
                <div className="field">
                  <label className="label">Last Name</label>
                  <input className="input" value={ecLast} onChange={e => setEcLast(e.target.value)} />
                </div>
              </div>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field">
                  <label className="label">Email *</label>
                  <input type="email" className="input" value={ecEmail} onChange={e => setEcEmail(e.target.value)} required />
                  {(editContact.portalEnabled || editContact.hasPortalPassword || editContact.portalPermissions?.suspended) &&
                    editContact.email !== ecEmail.trim().toLowerCase() && (
                      <span role="alert" style={{ color: 'var(--amber)' }}>
                        Changing this email revokes portal access. Review permissions and invite the new address after saving.
                      </span>
                    )}
                </div>
                <div className="field">
                  <label className="label">Role / Title</label>
                  <input className="input" value={ecTitle} onChange={e => setEcTitle(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label className="label">Phone (International)</label>
                <InternationalPhoneInput value={ecPhone} onChange={setEcPhone} />
              </div>
              <div className="field">
                <label className="label">WhatsApp Number (E.164)</label>
                <InternationalPhoneInput
                  value={ecWa}
                  onChange={value => {
                    setEcWa(value);
                    setEcWaConfirmed(false);
                    setEcWaConsent(false);
                  }}
                  whatsappHint
                />
                {ecWa && (
                  <>
                    <label className="row" style={{ fontSize: 12 }}>
                      <input type="checkbox" checked={ecWaConfirmed} onChange={e => setEcWaConfirmed(e.target.checked)} /> Confirmed number and consent for
                      WhatsApp ticket updates
                    </label>
                    <label className="row">
                      <input type="checkbox" checked={ecWaConsent} onChange={event => setEcWaConsent(event.target.checked)} />
                      Recipient consented to WhatsApp document and billing notifications
                    </label>
                  </>
                )}
              </div>
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={ecPrimary} onChange={e => setEcPrimary(e.target.checked)} /> Primary contact
              </label>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setEditContact(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={mut.updateContact.isPending}>
                Save Contact
              </button>
            </div>
          </form>
        </div>
      )}

      {viewPayment && (
        <PaymentDetailModal
          payment={viewPayment}
          canApprove={can('payments:approve')}
          canRefund={can('payments:refund')}
          onClose={() => setViewPayment(null)}
          onApprove={p => {
            payMut.approvePayment.mutate({ id: p.id }, { onSuccess: () => setViewPayment(null) });
          }}
          onReject={p => {
            setViewPayment(null);
            setRejectReason('');
            setRejectPaymentTarget(p);
          }}
          reconcilingRefund={payMut.reconcileRefund.isPending}
          onReconcileRefund={(p, providerRefundId) => payMut.reconcileRefund.mutate({ id: p.id, providerRefundId }, { onSuccess: () => setViewPayment(null) })}
          onRefund={p => {
            const rem = Math.max(0, p.amountMinor - p.refundedMinor);
            setViewPayment(null);
            setRefundPaymentTarget(p);
            setRefundRequestId(crypto.randomUUID());
            setRefundAmountMajor(String(fromMinorUnits(rem, p.currency)));
            setRefundReason('');
          }}
        />
      )}

      {rejectPaymentTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setRejectPaymentTarget(null)} />
          <form
            className="modal fx-modal"
            style={{ maxWidth: 440 }}
            onSubmit={e => {
              e.preventDefault();
              if (!rejectReason.trim()) return;
              payMut.rejectPayment.mutate({ id: rejectPaymentTarget.id, reason: rejectReason.trim() }, { onSuccess: () => setRejectPaymentTarget(null) });
            }}
          >
            <div className="modal-h">
              <h2>Reject Payment Proof</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setRejectPaymentTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <textarea
                className="input"
                rows={3}
                placeholder="Reason for rejection…"
                value={rejectReason}
                onChange={e => setRejectReason(e.target.value)}
                required
                autoFocus
              />
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setRejectPaymentTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={payMut.rejectPayment.isPending}>
                Confirm Rejection
              </button>
            </div>
          </form>
        </div>
      )}

      {refundPaymentTarget && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setRefundPaymentTarget(null)} />
          <form
            className="modal fx-modal"
            style={{ maxWidth: 440 }}
            onSubmit={e => {
              e.preventDefault();
              const amt = toMinorUnits(Number(refundAmountMajor) || 0, refundPaymentTarget.currency);
              if (amt <= 0) return;
              payMut.refundPayment.mutate(
                { id: refundPaymentTarget.id, amountMinor: amt, reason: refundReason.trim(), requestId: refundRequestId },
                { onSuccess: () => setRefundPaymentTarget(null) },
              );
            }}
          >
            <div className="modal-h">
              <h2>Refund Payment</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setRefundPaymentTarget(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Refund Amount ({refundPaymentTarget.currency})</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  className="input"
                  value={refundAmountMajor}
                  onChange={e => setRefundAmountMajor(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label className="label">Reason (optional)</label>
                <input className="input" value={refundReason} onChange={e => setRefundReason(e.target.value)} placeholder="Duplicate charge / client request" />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setRefundPaymentTarget(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={payMut.refundPayment.isPending}>
                Process Refund
              </button>
            </div>
          </form>
        </div>
      )}
      {showImpersonateModal && (
        <div className="modal-wrap">
          <div className="scrim" onClick={() => setShowImpersonateModal(false)} />
          <form
            className="modal fx-modal"
            style={{ maxWidth: 480 }}
            onSubmit={e => {
              e.preventDefault();
              void launchImpersonation(impContactId || undefined, impReason);
            }}
          >
            <div className="modal-h">
              <h2>Impersonate Customer Portal</h2>
              <button type="button" className="ibtn ibtn-sm" onClick={() => setShowImpersonateModal(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-b col" style={{ gap: 12 }}>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(245, 158, 11, 0.12)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  fontSize: 12.5,
                  color: 'var(--text)',
                }}
              >
                You are about to open the Client Portal as <strong>{customer.companyName}</strong>. Your staff administrator session stays intact, the
                impersonation session expires automatically after 60 minutes, and this action is recorded in the Audit Trail.
              </div>
              <div className="field">
                <label className="label">Portal Contact</label>
                <select className="input" value={impContactId} onChange={e => setImpContactId(e.target.value)} required>
                  {contacts
                    .filter(ct => ct.portalEnabled)
                    .map(ct => (
                      <option key={ct.id} value={ct.id}>
                        {ct.firstName} {ct.lastName} ({ct.email}){ct.isPrimary ? ' — Primary' : ''}
                      </option>
                    ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Audit Reason (optional)</label>
                <input
                  className="input"
                  placeholder="e.g. Verifying invoice visibility for support ticket #TKT-0012"
                  value={impReason}
                  onChange={e => setImpReason(e.target.value)}
                  maxLength={300}
                />
              </div>
            </div>
            <div className="modal-f">
              <button type="button" className="btn btn-secondary" onClick={() => setShowImpersonateModal(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={impBusy || !impContactId}>
                <LogIn size={13} /> {impBusy ? 'Opening Portal…' : 'Open Client Portal'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function linkedCustomer() {
  const { route, params } = parseWorkspacePath(window.location.pathname, window.location.search);
  return route === 'customer' && params.id && /^[\da-f-]{36}$/i.test(params.id) ? params.id : null;
}

export function CrmWorkspace({ rule }: { rule: RoleAccess }) {
  const { session, logout, can } = useAuth();
  useRealtimeSync(true);
  const [id, setId] = useState(linkedCustomer);
  useEffect(() => {
    const sync = () => setId(linkedCustomer());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function select(customerId: string | null) {
    window.history.pushState(null, '', customerId ? buildWorkspacePath('customer', { id: customerId }) : buildWorkspacePath('customers'));
    setId(customerId);
  }
  const detail = useCustomer360(can('customers:read') ? id : null);
  const customer = detail.data?.customer;
  return (
    <main style={{ height: '100dvh', overflow: 'auto' }}>
      <header className="panel" style={{ padding: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <strong>{session?.workspace.name} · CRM</strong>
        <span>{session?.user.name}</span>
        <HelpCenter
          current={
            window.location.pathname.startsWith('/reminders') ? 'reminders' : window.location.pathname === '/profile/connections' ? 'profile' : 'customers'
          }
        />
        <a href="/customers">Customers</a>
        <a href="/profile/connections">API keys &amp; MCP</a>
        {Object.values(reminderScopes).some(can) && <a href="/reminders">Reminders</a>}
        <button className="btn btn-secondary" onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      {window.location.pathname === '/profile/connections' ? (
        <div className="page">
          <Connections />
        </div>
      ) : window.location.pathname === '/reminders' ? (
        <RemindersPage id={new URLSearchParams(location.search).get('id') ?? ''} />
      ) : !can('customers:read') ? (
        <p className="page">Customer access requires the customer read permission.</p>
      ) : !id ? (
        <CustomersPage rule={rule} defaultCurrency={session!.workspace.defaultCurrency} onSelectCustomer={select} />
      ) : (
        <div className="page wide">
          <button className="btn btn-secondary" onClick={() => select(null)}>
            Back to customers
          </button>
          {detail.isError ? (
            <p>This customer is unavailable.</p>
          ) : customer ? (
            <>
              <h1>{customer.companyName}</h1>
              <p>
                {customer.code} · {customer.currency} · {customer.status}
              </p>
              <dl className="panel" style={{ display: 'grid', padding: 16, gap: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,220px),1fr))' }}>
                {customerPolicyFields.map(field => {
                  if (rule.fields[field] === 'hidden') return null;
                  const value = customer[field];
                  return (
                    <div key={field} style={{ overflowWrap: 'anywhere' }}>
                      <dt className="muted">
                        {fieldLabels[field]}
                        {rule.fields[field] === 'readOnly' ? ' (read only)' : ''}
                      </dt>
                      <dd style={{ margin: 0 }}>
                        {(value && typeof value === 'object'
                          ? Object.entries(value)
                              .filter(([, v]) => v !== '' && v != null)
                              .map(([k, v]) => k + ' · ' + String(v))
                              .join(', ')
                          : value) || '—'}
                      </dd>
                    </div>
                  );
                })}
              </dl>
              <Opportunities customerId={customer.id} defaultCurrency={customer.currency} />
            </>
          ) : (
            <p>Loading customer…</p>
          )}
        </div>
      )}
    </main>
  );
}
