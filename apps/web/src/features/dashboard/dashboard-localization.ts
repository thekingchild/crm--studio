export function dashboardGreeting(timeZone: string, instant = new Date()) {
  let hour: number;
  try {
    hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(instant));
  } catch {
    hour = instant.getUTCHours();
  }
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

// Only untouched built-in names are application labels. A custom role may also be named "Owner".
export function dashboardRole(t: (label: string) => string, role?: { key?: string; name: string }) {
  if (!role) return '';
  return ['Owner', 'Admin', 'Member', 'Guest'].includes(role.name) && role.key === role.name.toLowerCase() ? t(role.name) : role.name;
}

export function dashboardMonth(month: string, locale: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month;
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: 'short' }).format(new Date(month + '-01'));
}
