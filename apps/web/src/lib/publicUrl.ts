/**
 * Normalizes backend-returned `/api/v1/...` URLs (which may include `env.APP_URL`)
 * to same-origin relative paths so Full Print View, PDF downloads, and logos work
 * reliably across localhost, reverse proxies, and custom deployment domains.
 */
export function toSameOriginApiUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/')) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith('/api/v1/')) {
      return `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    /* keep rawUrl */
  }
  return rawUrl;
}

export function workspaceMonogram(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(w => w[0]?.toUpperCase() ?? '')
      .join('') || 'CR'
  );
}
