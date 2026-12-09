import { useEffect, useRef } from 'react';
import { apiFetch } from './api.js';

export type CustomCodeScope = 'workspace' | 'portal' | 'public';

interface ScopedCustomCodeResponse {
  enabled: boolean;
  css: string;
  js: string;
  updatedAt: string;
}

/**
 * Fetches and injects workspace-configured Custom CSS (and explicitly opted-in Custom JS)
 * for the given application scope (workspace | portal | public).
 */
export function useWorkspaceCustomCode(scope: CustomCodeScope, active = true) {
  const lastJsKey = useRef<string>('');

  useEffect(() => {
    if (!active) return;
    let cancelled = false;

    async function load() {
      try {
        const res = await apiFetch<ScopedCustomCodeResponse>(`/api/v1/public/custom-code?scope=${scope}`);
        if (cancelled) return;

        const styleId = `crm-custom-css-${scope}`;
        let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
        if (res.enabled && res.css.trim()) {
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = styleId;
            document.head.appendChild(styleEl);
          }
          styleEl.textContent = res.css;
        } else if (styleEl) {
          styleEl.remove();
        }

        const jsKey = `${scope}:${res.updatedAt}:${res.js.length}`;
        if (res.enabled && res.js.trim() && lastJsKey.current !== jsKey) {
          lastJsKey.current = jsKey;
          const scriptId = `crm-custom-js-${scope}`;
          document.getElementById(scriptId)?.remove();
          const scriptEl = document.createElement('script');
          scriptEl.id = scriptId;
          scriptEl.type = 'text/javascript';
          scriptEl.text = `try { (function(){\n${res.js}\n})(); } catch (e) { console.error('[CRM Studio Custom JS]', e); }`;
          document.body.appendChild(scriptEl);
        }
      } catch {
        // Non-blocking: never break rendering if custom code fails to load
      }
    }

    void load();
    return () => {
      cancelled = true;
      document.getElementById(`crm-custom-css-${scope}`)?.remove();
    };
  }, [scope, active]);
}
