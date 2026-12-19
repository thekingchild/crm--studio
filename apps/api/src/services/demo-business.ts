import { randomUUID } from 'node:crypto';
import { localDay, type ExpenseCategoryDto, type LeadStageDto } from '@crm-studio/shared';

export type DemoCall = <T = unknown>(path: string, body?: object, method?: 'PATCH' | 'PUT') => Promise<T>;
export type DemoMember = { userId: string; roleId: string; call: DemoCall };
type Project = { id: string; customerId: string };
type Id = { id: string };

// Anchor every row to the visit's Lagos calendar day, including the hour before UTC midnight.
export function demoCalendar(now: Date) {
  const today = new Date(localDay(now, 'Africa/Lagos') + 'T00:00:00Z');
  const day = (offset: number) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const month = (back: number, date: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, date)).toISOString().slice(0, 10);
  return { day, month };
}
type Calendar = ReturnType<typeof demoCalendar>;

async function seedSales(insurance: boolean, { call, userId }: DemoMember, { day }: Calendar) {
  const customers: string[] = [];
  for (const [companyName, firstName, lastName, domain] of [
    ['Coastline Logistics', 'Chidi', 'Okafor', 'coastline'],
    ['Palm Court Hotels', 'Aisha', 'Musa', 'palmcourt'],
    ['Koru Food Markets', 'Kemi', 'Ajayi', 'koru'],
    ['Lighthouse Clinics', 'Sola', 'Obi', 'lighthouse'],
    ['Copperleaf Homes', 'Halima', 'Bello', 'copperleaf'],
    ['Evergreen Textiles', 'Zainab', 'Dada', 'evergreen'],
  ] as const) {
    const { customer } = await call<{ customer: Id }>('customers', {
      companyName,
      currency: 'NGN',
      email: 'accounts@' + domain + '.example',
      joinedDate: day(-260 + customers.length * 8),
    });
    customers.push(customer.id);
    await call('customers/' + customer.id + '/contacts', {
      firstName,
      lastName,
      title: 'Operations lead',
      isPrimary: true,
      email: firstName.toLowerCase() + '@' + domain + '.example',
    });
  }

  const { stages } = await call<{ stages: LeadStageDto[] }>('leads/pipeline');
  const open = stages.filter(s => !s.isWon && !s.isLost);
  const prospects = [
    ['Ife Udo', 'Lantern Health', 18500000, 'Staff shuttle cover', 'Patient booking flow'],
    ['David Eze', 'Arbor Energy', 64000000, 'Field vehicle renewal', 'Branch launch campaign'],
    ['Lola Cole', 'Kite & Co', 32000000, 'Delivery fleet cover', 'Retail catalogue'],
    ['Ayo Ekong', 'Elm Couriers', 28500000, 'Motorcycle schedule', 'Dispatch tracking portal'],
    ['Eni Lawal', 'Brookfield Foods', 41500000, 'Cold chain vehicles', 'Product photography'],
    ['Chika Ibe', 'Summit Schools', 52000000, 'School bus renewal', 'Admissions portal'],
  ] as const;
  for (const [i, [name, company, valueMinor, risk, service]] of prospects.entries()) {
    const item = insurance ? risk : service;
    const stageId = open[i % open.length]!.id;
    const dueAt = day(i - 1) + 'T12:00:00Z';
    const { lead } = await call<{ lead: Id }>('leads', {
      stageId,
      assignedToId: userId,
      name,
      company,
      valueMinor,
      nextFollowUpAt: dueAt,
      notes: item + ' · confirm scope and dates.',
    });
    await call('sales/activities', {
      leadId: lead.id,
      customerId: null,
      title: 'Discuss ' + item.toLowerCase() + ' with ' + name,
      kind: i % 2 ? 'meeting' : 'call',
      ownerId: userId,
      dueAt,
      timezone: 'Africa/Lagos',
      reminderMinutes: null,
      outcome: '',
      status: 'open',
    });
    if (i === 0) continue;
    const { deal } = await call<{ deal: Id }>('sales/deals', {
      name: item,
      leadId: lead.id,
      customerId: null,
      ownerId: userId,
      stageId,
      currency: 'NGN',
      valueMinor,
      expectedClose: day(7 + i * 3),
      proposalId: null,
      projectId: null,
    });
    if (i < 4) await call('sales/deals/' + deal.id, { version: 1, action: 'qualify', stageId }, 'PATCH');
  }
  return customers;
}

async function seedProjects(insurance: boolean, customers: string[], visitor: DemoMember, admin: DemoCall, colleague: DemoMember, { day }: Calendar) {
  const teams: string[] = [];
  for (const name of insurance ? ['Client advisory', 'Risk surveys'] : ['Digital products', 'Brand studio']) {
    const { team } = await admin<{ team: Id }>('teams', { name, color: teams.length ? '#1a7f7a' : '#7348cc' });
    teams.push(team.id);
  }
  const work = insurance
    ? [
        ['Fleet renewal', 'FLEET', 'Confirm vehicle list', 'Compare renewal quotes', 'Review cover dates'],
        ['Hotel risk survey', 'RISK', 'Book site visit', 'Gather valuation schedule', 'Prepare risk summary'],
        ['Cold chain review', 'COLD', 'Inspect loading bays', 'Verify vehicle values', 'Share findings'],
        ['Clinic safety audit', 'CARE', 'Map equipment', 'Review incident register', 'Deliver safety report'],
      ]
    : [
        ['Customer booking portal', 'BOOK', 'Complete user interviews', 'Build the booking form', 'Review checkout on mobile'],
        ['Koru brand refresh', 'KORU', 'Agree on creative brief', 'Design market signage', 'Deliver brand guidelines'],
        ['Fleet dashboard', 'FLEET', 'Map delivery routes', 'Build driver views', 'Train dispatch team'],
        ['Clinic wayfinding', 'CARE', 'Survey reception areas', 'Review signage proofs', 'Install direction signs'],
      ];
  const projects: Project[] = [];
  for (const [i, [name, key, ...tasks]] of work.entries()) {
    const customerId = customers[insurance ? i : [1, 2, 0, 3][i]!]!;
    const start = [-24, -15, -96, -205][i]!;
    const complete = i >= 2;
    const { project } = await visitor.call<{ project: Id }>('projects', {
      name,
      key,
      customerId,
      teamId: teams[i % 2],
      leadId: visitor.userId,
      color: i % 2 ? 'teal' : 'violet',
      startDate: day(start),
      dueDate: day([9, 16, -52, -145][i]!),
      status: complete ? 'complete' : i ? 'atrisk' : 'ontrack',
      billingType: 'project_hours',
      hourlyRateMinor: 1500000,
    });
    projects.push({ id: project.id, customerId });
    for (const [j, title] of tasks.entries()) {
      const staff = j === 1 ? colleague : visitor;
      const { task } = await visitor.call<{ task: Id }>('tasks', {
        projectId: project.id,
        title,
        assigneeId: staff.userId,
        status: complete ? 'done' : ['done', i ? 'review' : 'progress', 'todo'][j],
        priority: j === 1 ? 'high' : 'medium',
        dueDate: day(complete ? start + 10 * (j + 1) : [-4, i ? -1 : 0, 6][j]!),
      });
      if (!complete && j === 2) continue;
      const workDate = day(complete ? start + 8 * (j + 1) : -7 + j * 5 + i);
      await staff.call('time-entries', {
        projectId: project.id,
        taskId: task.id,
        description: title,
        startedAt: workDate + 'T09:00:00Z',
        endedAt: workDate + (j === 1 ? 'T11:00:00Z' : 'T10:00:00Z'),
        durationMinutes: j === 1 ? 120 : 60,
        isBillable: !complete && j === 1,
        hourlyRateMinor: 1500000,
        currency: 'NGN',
      });
    }
  }
  return { projects, teamId: teams[0]! };
}

export async function seedBusiness(insurance: boolean, visitor: DemoMember, admin: DemoCall, colleague: DemoMember, calendar: Calendar, manager: DemoCall) {
  const customers = await seedSales(insurance, visitor, calendar);
  const { projects, teamId } = await seedProjects(insurance, customers, visitor, manager, colleague, calendar);
  const { accounts } = await admin<{ accounts: (Id & { number: string })[] }>('accounting/accounts');
  const child = async (number: string, name: string, accountClass: string, parent: string) =>
    (await admin<{ account: Id }>('accounting/accounts', { number, name, accountClass, parentId: accounts.find(a => a.number === parent)!.id })).account.id;
  const income = await child('4110', 'Consulting services', 'income', '4000');
  const expense = await child('5150', 'Software and cloud services', 'expense', '5100');
  await seedBilling(insurance, admin, projects, customers, calendar, income, manager, visitor.call);
  const supplierId = await seedExpenses(insurance, visitor.call, manager, projects, calendar, expense);
  await seedJournals(visitor.call, accounts, customers[0]!, supplierId, calendar.day);
  // Drain the sample's own automatic accounting events before serving the dashboard.
  await admin('accounting/accounts');
  return { customers, teamId };
}

// Service fees only. Insurance premiums are accounted for in the client book.
async function seedBilling(
  insurance: boolean,
  call: DemoCall,
  projects: Project[],
  customers: string[],
  { day, month }: Calendar,
  income: string,
  manager: DemoCall,
  staff: DemoCall,
) {
  const items = (name: string, unitPriceMinor: number) => [{ name, quantity: 1, unitPriceMinor }];
  const fees = insurance
    ? ['Fleet safety workshop', 'Property risk survey', 'Inventory valuation', 'Incident response training', 'Building safety review', 'Warehouse inspection']
    : ['Booking portal discovery', 'Identity design and signage', 'Operations dashboard', 'Wayfinding design', 'Property website', 'Catalogue photography'];
  const title = insurance ? 'Warehouse safety assessment' : 'Warehouse inventory portal';
  const scope = insurance
    ? 'Inspect loading areas, review staff procedures and deliver a risk register.'
    : 'Design stock intake and dispatch screens and train the warehouse team.';
  await call('proposals', {
    customerId: customers[5],
    title,
    issueDate: day(-2),
    expiryDate: day(21),
    status: 'sent',
    blocks: [
      { id: randomUUID(), type: 'cover', title },
      { id: randomUUID(), type: 'rich_text', heading: 'Scope of work', html: '<p>' + scope + '</p>' },
      {
        id: randomUUID(),
        type: 'pricing_table',
        description: 'Includes one review meeting.',
        items: [{ id: randomUUID(), name: title, unitPriceMinor: 36000000 }],
      },
    ],
  });
  await call('contracts', {
    customerId: customers[5],
    title: title + ' agreement',
    status: 'sent',
    startDate: day(5),
    endDate: day(35),
    valueMinor: 36000000,
    bodyHtml: '<h2>Scope of work</h2><p>' + scope + '</p><h2>Payment terms</h2><p>Half is due at kickoff and the balance on delivery.</p>',
  });
  let receipt = 0;
  async function invoice(customerId: string, name: string, price: number, issueDate: string, dueDate: string, projectId?: string) {
    const illustrate = issueDate === day(0);
    const result = await (illustrate ? staff : call)<{ invoice: Id }>('invoices', {
      postingAccountId: illustrate || projectId ? income : undefined,
      customerId,
      projectId,
      currency: 'NGN',
      issueDate,
      dueDate,
      status: 'sent',
      items: items(name, illustrate ? price - 1000000 : price),
    });
    if (illustrate) await manager('invoices/' + result.invoice.id, { status: 'sent', items: items(name, price) }, 'PATCH');
    return result.invoice.id;
  }
  async function pay(invoiceId: string, amountMinor: number, paymentDate: string, method = 'bank_transfer') {
    await call('payments/manual', { invoiceId, amountMinor, paymentDate, method, reference: 'OFFICE-RCPT-' + ++receipt });
  }
  for (let back = 6; back >= 1; back--) {
    const index = 6 - back;
    const amount = [25000000, 42500000, 31000000, 48500000, 36500000, 52000000][index]!;
    const id = await invoice(customers[index]!, fees[index]!, amount, month(back, 3), month(back, 17));
    await pay(id, amount, month(back, 12));
    const retainer = [12000000, 12500000, 13500000, 14000000, 15000000, 17500000][index]!;
    const second = await invoice(
      customers[4]!,
      insurance ? 'Risk advisory retainer' : 'Website maintenance retainer',
      retainer,
      month(back, 15),
      month(back, 26),
    );
    await pay(second, retainer, month(back, 22));
  }
  const first = projects[0]!,
    second = projects[1]!;
  await invoice(customers[5]!, insurance ? 'Site safety training' : 'Spring catalogue proofs', 9500000, day(-51), day(-37));
  await invoice(first.customerId, fees[0]!, 25000000, day(-20), day(-6), first.id);
  const partial = await invoice(second.customerId, fees[1]!, 42500000, day(-12), day(8), second.id);
  await pay(partial, 20000000, day(-5));
  const { creditNote } = await call<{ creditNote: Id }>('credit-notes', {
    customerId: second.customerId,
    sourceInvoiceId: partial,
    issueDate: day(-3),
    reason: 'Reduced travel charge after combining site visits',
    currency: 'NGN',
    items: items('Travel adjustment', 1500000),
  });
  await call('credit-notes/' + creditNote.id + '/apply', { invoiceId: partial, amountMinor: 1500000 });
  await call('credit-notes', {
    customerId: customers[3],
    issueDate: day(-2),
    currency: 'NGN',
    reason: 'Service credit for rescheduled appointment',
    items: items('Service credit', 1000000),
  });
  const paid = await invoice(customers[2]!, insurance ? 'Driver induction session' : 'Product photo selection', 8500000, day(-2), day(5));
  await pay(paid, 8500000, day(0), 'cash');
  await invoice(customers[3]!, insurance ? 'Emergency planning session' : 'Signage installation', 18500000, day(0), day(14));
  await call('billing/invoices/check-overdue', { asOfDate: day(0) });
  for (const [i, name] of (insurance
    ? ['Fleet safety inspection', 'Property valuation', 'Claims readiness workshop']
    : ['Booking portal development', 'Packaging prototypes', 'Launch photography']
  ).entries()) {
    await call('estimates', {
      customerId: projects[i]!.customerId,
      currency: 'NGN',
      issueDate: day(i === 0 ? -35 : -i),
      expiryDate: day(i === 0 ? -5 : 14 + i),
      status: i === 2 ? 'draft' : 'sent',
      items: items(name, [26500000, 38000000, 14000000][i]!),
    });
  }
}

async function seedExpenses(insurance: boolean, call: DemoCall, admin: DemoCall, projects: Project[], { day, month }: Calendar, softwareAccount: string) {
  const { categories } = await call<{ categories: ExpenseCategoryDto[] }>('expense-categories');
  let reference = 0;
  const software = insurance ? 'Risk register subscription' : 'Design software subscription';
  async function expense(
    title: string,
    vendor: string,
    category: string,
    amountMinor: number,
    expenseDate: string,
    options: { monthly?: boolean; project?: Project; pending?: boolean } = {},
  ) {
    const { expense } = await call<{ expense: Id }>('expenses', {
      title,
      vendor,
      categoryId: categories.find(c => c.name === category)?.id,
      amountMinor,
      expenseDate,
      currency: 'NGN',
      paymentMode: options.project ? 'cash' : 'bank_transfer',
      reference: 'COST-' + ++reference,
      status: 'submitted',
      postingAccountId: options.monthly ? softwareAccount : undefined,
      recurringFrequency: options.monthly ? 'monthly' : null,
      projectId: options.project?.id,
      customerId: options.project?.customerId,
      isBillable: !!options.project,
    });
    if (!options.pending) await admin('expenses/' + expense.id + '/status', { status: 'approved' });
  }
  const vendor = insurance ? 'Atlas Survey Services' : 'Cobalt Print Works';
  for (let back = 6; back >= 1; back--) {
    await expense(software, 'Lagoon Cloud', 'Software & Cloud', 3500000, month(back, 5), { monthly: true });
    await expense(
      insurance ? 'Vehicle inspection support' : 'Print production',
      vendor,
      'Subcontractors',
      [4800000, 5300000, 2900000, 6700000, 3250000, 5100000][back - 1]!,
      month(back, 19),
    );
  }
  await expense('Client site visit', 'Harbour Cabs', 'Travel & Logistics', 1850000, day(-4), { project: projects[0] });
  await expense('Customer workshop materials', 'Island Stationery', 'Marketing', 2250000, day(-2), { project: projects[1] });
  await expense('Local courier', 'Harbour Dispatch', 'Travel & Logistics', 650000, day(0), { project: projects[0], pending: true });
  const { supplier } = await call<{ supplier: Id }>('procurement/suppliers', { name: vendor, currency: 'NGN', joinedDate: day(-240) });
  await call('procurement/orders', {
    requestId: randomUUID(),
    supplierId: supplier.id,
    orderDate: day(-2),
    expectedOn: day(5),
    lines: [{ name: insurance ? 'On-site vehicle surveys' : 'Sample signage boards', quantity: 4, unitPriceMinor: 1800000 }],
  });
  return supplier.id;
}

async function seedJournals(call: DemoCall, accounts: (Id & { number: string })[], customerId: string, supplierId: string, day: Calendar['day']) {
  const id = (number: string) => accounts.find(a => a.number === number)!.id;
  const { journal } = await call<{ journal: Id }>('accounting/journals', {
    requestId: randomUUID(),
    postingDate: day(-1),
    entryType: 'contra',
    memo: 'Replenish petty cash from the operating bank',
    lines: [
      { accountId: id('1110'), debitMinor: 5000000 },
      { accountId: id('1201'), creditMinor: 5000000 },
    ],
  });
  await call('accounting/journals/' + journal.id + '/post', {});
  await call('accounting/journals', {
    requestId: randomUUID(),
    postingDate: day(0),
    entryType: 'bank',
    memo: 'Customer deposit awaiting review',
    referenceNumber: 'BANK-49281',
    referenceDate: day(-1),
    clearanceDate: day(0),
    lines: [
      { accountId: id('1201'), debitMinor: 8250000 },
      { accountId: id('2130'), creditMinor: 8250000, partyType: 'customer', partyId: customerId },
    ],
  });
  await call('accounting/journals', {
    requestId: randomUUID(),
    postingDate: day(0),
    entryType: 'journal',
    memo: 'Accrue supplier services pending the final bill',
    lines: [
      { accountId: id('5110'), debitMinor: 3750000 },
      { accountId: id('2110'), creditMinor: 3750000, partyType: 'supplier', partyId: supplierId },
    ],
  });
}
