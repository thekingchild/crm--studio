import { useLocale } from './Localization.js';
import { Calendar, FolderKanban, Globe, Layers, Megaphone, Smartphone, Target, Users, type LucideIcon } from 'lucide-react';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import {
  PROJECT_COLORS,
  PROJECT_STATUS_META,
  TASK_PRIORITY_META,
  TASK_STATUS_META,
  type PmProjectDto,
  type ProjectStatus,
  type TaskPriority,
  type TaskStatus,
} from '@crm-studio/shared';

const ICON_MAP: Record<string, LucideIcon> = {
  'folder-kanban': FolderKanban,
  globe: Globe,
  smartphone: Smartphone,
  megaphone: Megaphone,
  target: Target,
  users: Users,
  layers: Layers,
};

export function DynamicIcon({ name, size = 14 }: { name: string; size?: number }) {
  const Icon = ICON_MAP[name] ?? FolderKanban;
  return <Icon size={size} />;
}

export function projectColorHex(color: string): string {
  return PROJECT_COLORS[color] ?? PROJECT_COLORS.slate ?? '#6B6760';
}

export function StatusIcon({ status, size = 14 }: { status: TaskStatus; size?: number }) {
  const c = TASK_STATUS_META[status]?.color ?? 'var(--st-todo)';
  const r = 5.4;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
      {status === 'backlog' && <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" strokeDasharray="1.9 2.1" />}
      {status === 'todo' && <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" />}
      {status === 'progress' && (
        <>
          <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" />
          <path d="M7 3.4A3.6 3.6 0 0 1 7 10.6Z" fill={c} />
        </>
      )}
      {status === 'review' && (
        <>
          <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" />
          <path d="M7 3.4A3.6 3.6 0 1 1 3.4 7L7 7Z" fill={c} />
        </>
      )}
      {status === 'done' && (
        <>
          <circle cx="7" cy="7" r="6.2" fill={c} />
          <path d="M4.4 7.2 6.2 9 9.7 5.3" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

export function PriorityIcon({ priority, size = 14 }: { priority: TaskPriority; size?: number }) {
  if (priority === 'urgent') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--red)" />
        <path d="M7 3.8v4" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" />
        <circle cx="7" cy="10.1" r=".95" fill="#fff" />
      </svg>
    );
  }
  if (!priority || priority === 'none') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d="M2.5 7h2M6 7h2M9.5 7h2" stroke="var(--text-3)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  const w = TASK_PRIORITY_META[priority].weight;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="1.8" y={12 - 4.5} width="2.6" height="4.5" rx="1" fill={w >= 1 ? 'var(--text-2)' : 'var(--border-strong)'} />
      <rect x="5.7" y={12 - 7.5} width="2.6" height="7.5" rx="1" fill={w >= 2 ? 'var(--text-2)' : 'var(--border-strong)'} />
      <rect x="9.6" y={12 - 10.5} width="2.6" height="10.5" rx="1" fill={w >= 3 ? 'var(--text-2)' : 'var(--border-strong)'} />
    </svg>
  );
}

export function Avatar({ member, sizeClass = 'sm' }: { member?: { name: string; avatarColor: string } | null; sizeClass?: 'xs' | 'sm' | 'md' | 'lg' }) {
  if (!member) {
    return (
      <span className={`av empty ${sizeClass}`} title="Unassigned">
        ?
      </span>
    );
  }
  const ini = member.name
    .split(' ')
    .map(p => p[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className={`av ${sizeClass}`} style={{ ['--c' as string]: member.avatarColor }} title={member.name}>
      {ini}
    </span>
  );
}

export function AvatarStack({ ids, membersMap, max = 4 }: { ids: string[]; membersMap: Map<string, { name: string; avatarColor: string }>; max?: number }) {
  const visible = ids.slice(0, max);
  return (
    <span className="avs">
      {visible.map(id => (
        <Avatar key={id} member={membersMap.get(id)} sizeClass="sm" />
      ))}
      {ids.length > max && (
        <span className="av sm more" style={{ ['--c' as string]: 'var(--gray)' }}>
          +{ids.length - max}
        </span>
      )}
    </span>
  );
}

export function ProjectIcon({ project, large = false }: { project: Pick<PmProjectDto, 'icon' | 'color'>; large?: boolean }) {
  return (
    <span className={`picon ${large ? 'lg' : ''}`} style={{ ['--c' as string]: projectColorHex(project.color) }}>
      <DynamicIcon name={project.icon} size={large ? 17 : 14} />
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const { t } = useLocale();
  const meta = PROJECT_STATUS_META[status] ?? PROJECT_STATUS_META.active;
  return (
    <span className="pstatus" style={{ ['--c' as string]: meta.color }}>
      <i />
      {t(meta.name)}
    </span>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <span className="prog" role="progressbar" aria-label={label} aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ ['--p' as string]: clamped / 100 }} />
    </span>
  );
}

export function DueBadge({ dueDate, done, today }: { dueDate: string | null; done?: boolean; today?: string }) {
  const { date, day, t } = useLocale();
  if (!dueDate) return null;
  const reference = today ?? day();
  const diffDays = Math.round((new Date(dueDate).getTime() - new Date(reference).getTime()) / 86_400_000);
  const cls = done ? '' : diffDays < 0 ? 'over' : diffDays <= 1 ? 'soon' : '';
  const label = diffDays === 0 ? t('Today') : diffDays === 1 ? t('Tomorrow') : diffDays === -1 ? t('Yesterday') : date(dueDate);
  return (
    <span className={`due ${cls}`}>
      <Calendar size={11} />
      {label}
    </span>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="glyph">{icon}</div>
      <h2 className="es-h">{title}</h2>
      <p>{text}</p>
      {action}
    </div>
  );
}

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

// Toast system matching Gr8r Studio's #toasts + .toast classes
interface ToastItem {
  id: number;
  message: string;
}

const ToastContext = createContext<{ toast: (message: string) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string) => {
    const id = Date.now() + Math.random();
    setItems(prev => [...prev.slice(-3), { id, message }]);
    setTimeout(() => {
      setItems(prev => prev.filter(t => t.id !== id));
    }, 3200);
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div id="toasts" aria-live="polite">
        {items.map(t => (
          <div key={t.id} className="toast">
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
