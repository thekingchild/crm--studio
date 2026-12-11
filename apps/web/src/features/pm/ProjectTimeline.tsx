import { ChartGantt, ChevronLeft, ChevronRight, Flag } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PmMilestoneDto, PmTaskDto } from '@crm-studio/shared';
import { EmptyState, StatusIcon } from '../../components/ui.js';
import { calendarDay, unresolvedDependencies, workspaceToday } from './TaskFilters.js';

const DAY_MS = 86_400_000;
const dayOffset = (date: string, from: string) => Math.round((Date.parse(date) - Date.parse(from)) / DAY_MS);
const formatDay = (date: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));

export function TimelineView({
  tasks,
  relatedTasks = tasks,
  milestones = [],
  timezone = 'UTC',
  selectedMilestone,
  onOpenTask,
}: {
  tasks: PmTaskDto[];
  relatedTasks?: PmTaskDto[];
  milestones?: PmMilestoneDto[];
  timezone?: string;
  selectedMilestone?: PmMilestoneDto;
  onOpenTask: (id: string) => void;
}) {
  const today = workspaceToday(timezone);
  const [anchor, setAnchor] = useState(selectedMilestone?.dueDate ?? today);
  const [zoom, setZoom] = useState<'week' | 'month'>('month');
  const milestoneTitle = useRef<HTMLDivElement>(null);
  useEffect(() => {
    milestoneTitle.current?.focus();
  }, [selectedMilestone?.id]);
  const anchorDate = new Date(anchor);
  const start = zoom === 'week' ? calendarDay(anchor, -((anchorDate.getUTCDay() + 6) % 7)) : `${anchor.slice(0, 7)}-01`;
  const next =
    zoom === 'week' ? calendarDay(start, 7) : new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const dayCount = dayOffset(next, start);
  const range = Array.from({ length: dayCount }, (_, i) => calendarDay(start, i));
  const taskMap = new Map(relatedTasks.map(task => [task.id, task]));
  const scheduled = tasks.filter(task => task.startDate || task.dueDate);
  const undated = tasks.filter(task => !task.startDate && !task.dueDate);
  const ordered = scheduled
    .map(task => {
      const first = (task.startDate ?? task.dueDate)!;
      const last = (task.dueDate ?? task.startDate)!;
      return { task, start: first <= last ? first : last, end: first <= last ? last : first, badDates: first > last };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
  const visible = ordered.filter(entry => entry.end >= start && entry.start < next);
  const outside = ordered.filter(entry => entry.end < start || entry.start >= next);
  const visibleMilestones = milestones
    .filter(milestone => milestone.dueDate && milestone.dueDate >= start && milestone.dueDate < next)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const otherMilestones = milestones.filter(milestone => !visibleMilestones.includes(milestone));
  const todayIndex = dayOffset(today, start);
  const todayMarker =
    todayIndex >= 0 && todayIndex < dayCount ? <span className="timeline-today" style={{ left: `${((todayIndex + 0.5) * 100) / dayCount}%` }} /> : null;
  const position = (first: string, last: string) => {
    const left = Math.max(0, dayOffset(first, start));
    const right = Math.min(dayCount, dayOffset(last, start) + 1);
    return { left: `${(100 * left) / dayCount}%`, width: `${(100 * (right - left)) / dayCount}%` };
  };

  return (
    <section className="panel project-timeline" aria-label="Project timeline">
      <div className="panel-h timeline-toolbar">
        <div>
          <h2>
            {formatDay(start)} – {formatDay(calendarDay(next, -1))}
          </h2>
          <span className="muted">
            {visible.length} in range · {outside.length} outside · {undated.length} undated
          </span>
        </div>
        <div className="record-labels">
          <button type="button" className="ibtn" aria-label={`Previous ${zoom}`} onClick={() => setAnchor(calendarDay(start, -1))}>
            <ChevronLeft size={15} />
          </button>
          <button type="button" className="ibtn" aria-label={`Next ${zoom}`} onClick={() => setAnchor(next)}>
            <ChevronRight size={15} />
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnchor(today)}>
            Today
          </button>
          <input type="date" className="input" aria-label="Jump to timeline date" value={anchor} onChange={e => e.target.value && setAnchor(e.target.value)} />
          <div className="seg">
            <button type="button" className={zoom === 'week' ? 'on' : ''} aria-pressed={zoom === 'week'} onClick={() => setZoom('week')}>
              Week
            </button>
            <button type="button" className={zoom === 'month' ? 'on' : ''} aria-pressed={zoom === 'month'} onClick={() => setZoom('month')}>
              Month
            </button>
          </div>
        </div>
      </div>
      {visible.length === 0 && visibleMilestones.length === 0 ? (
        <EmptyState
          icon={<ChartGantt size={20} />}
          title="Nothing scheduled in this range"
          text="Move to another date or open an undated task to schedule it."
        />
      ) : (
        <div className="timeline-scroll" style={{ '--timeline-days': dayCount } as CSSProperties}>
          <div className="timeline-row timeline-axis" aria-hidden="true">
            <span>Schedule</span>
            <div className="timeline-track">
              {range.map((date, index) => (
                <span key={date} className={date === today ? 'timeline-today-label' : ''}>
                  {zoom === 'week' || index % 5 === 0 || date === today ? Number(date.slice(-2)) : ''}
                </span>
              ))}
            </div>
          </div>
          {visibleMilestones.map(milestone => (
            <div className="timeline-row" key={milestone.id}>
              <div className="timeline-title" ref={milestone.id === selectedMilestone?.id ? milestoneTitle : undefined} tabIndex={-1}>
                <Flag size={13} /> {milestone.name}
                <small>{formatDay(milestone.dueDate!)}</small>
              </div>
              <div className="timeline-plot">
                {todayMarker}
                <span className={`timeline-milestone${milestone.completedAt ? ' done' : ''}`} style={position(milestone.dueDate!, milestone.dueDate!)} />
              </div>
            </div>
          ))}
          {visible.map(entry => {
            const { task } = entry;
            const blockers = unresolvedDependencies(task, taskMap);
            const conflict = entry.badDates || blockers.some(blocker => blocker.dueDate && blocker.dueDate >= entry.start);
            return (
              <div className="timeline-row" key={task.id}>
                <div className="timeline-title">
                  <button type="button" className="link" onClick={() => onOpenTask(task.id)}>
                    <StatusIcon status={task.status} size={13} /> {task.key} · {task.title}
                  </button>
                  <small>
                    {formatDay(entry.start)}
                    {entry.end !== entry.start ? ` – ${formatDay(entry.end)}` : ''}
                  </small>
                  {task.status !== 'done' && blockers.length > 0 && <small>Waiting on {blockers.map(blocker => blocker.key).join(', ')}</small>}
                  {conflict && <span className="badge amber">Date conflict</span>}
                </div>
                <div className="timeline-plot" aria-hidden="true">
                  {todayMarker}
                  <span className={`timeline-bar${conflict ? ' conflict' : ''}`} style={position(entry.start, entry.end)} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {(outside.length > 0 || otherMilestones.length > 0) && (
        <details className="panel-b timeline-extra">
          <summary>Outside this range ({outside.length + otherMilestones.length})</summary>
          {outside.map(entry => (
            <div className="row" key={entry.task.id}>
              <button type="button" className="link" onClick={() => onOpenTask(entry.task.id)}>
                {entry.task.key} · {entry.task.title}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnchor(entry.start)}>
                {formatDay(entry.start)}
              </button>
            </div>
          ))}
          {otherMilestones.map(milestone => (
            <div className="row" key={milestone.id}>
              <span>{milestone.name}</span>
              {milestone.dueDate && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnchor(milestone.dueDate!)}>
                  {formatDay(milestone.dueDate)}
                </button>
              )}
            </div>
          ))}
        </details>
      )}
      {undated.length > 0 && (
        <details className="panel-b timeline-extra" open>
          <summary>Undated tasks ({undated.length})</summary>
          {undated.map(task => (
            <div key={task.id}>
              <button type="button" className="link" onClick={() => onOpenTask(task.id)}>
                {task.key} · {task.title}
              </button>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
