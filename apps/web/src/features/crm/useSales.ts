import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { SalesOverview, SalesActivityList } from '@crm-studio/shared';
import { apiFetch } from '../../lib/api.js';
import { useAuth } from '../auth/AuthContext.js';
import { useToast } from '../../components/ui.js';
import './sales.css';

export function useSalesQuery<T>(path: string, interval?: number, fresh = false) {
  const { session, can } = useAuth();
  return useQuery({
    queryKey: ['sales', session?.workspace.id, session?.user.id, session?.user.role.permissions, path],
    queryFn: ({ signal }) => apiFetch<T>('/api/v1/sales/' + path, { signal }),
    enabled: !!path && !!session && (can('leads:read') || can('customers:read')),
    refetchInterval: interval,
    refetchOnMount: fresh ? 'always' : true,
  });
}
export const useOverview = (fresh = false) => useSalesQuery<SalesOverview>('overview', undefined, fresh);
export const useReminders = () => useSalesQuery<SalesActivityList>('activities?queue=reminders', 30000);
export function useSalesAction<T = unknown>() {
  const client = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ path, body, method = 'POST' }: { path: string; body: unknown; method?: string; preview?: boolean }) =>
      apiFetch<T>('/api/v1/sales/' + path, { method, body: JSON.stringify(body) }),
    onError: (e: Error) => toast(e.message),
    onSuccess: async (_, args) => {
      if (args.preview) return;
      await Promise.all(['sales', 'crm-leads-pipeline', 'crm-customers', 'crm-customer-360'].map(key => client.invalidateQueries({ queryKey: [key] })));
    },
  });
}
export function useSalesPreference(key: string) {
  const { session } = useAuth();
  const name = ['crm-sales', session?.workspace.id, session?.user.id, key].join(':');
  return {
    read: () => {
      try {
        return localStorage.getItem(name);
      } catch {
        return null;
      }
    },
    save: (value: string) => {
      try {
        localStorage.setItem(name, value);
      } catch {
        /* Private browsing may disable storage. */
      }
    },
  };
}
