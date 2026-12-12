import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, X } from 'lucide-react';

export type DatePickerPresetMode = 'default' | 'due' | 'range' | 'none';

export interface DatePickerProps {
  value: string;
  onChange: (isoDate: string) => void;
  placeholder?: string;
  min?: string;
  max?: string;
  required?: boolean;
  allowClear?: boolean;
  disabled?: boolean;
  presets?: DatePickerPresetMode;
  style?: React.CSSProperties;
  className?: string;
  'aria-label'?: string;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function parseIsoLocal(iso: string): Date | null {
  const clean = iso.trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const dt = new Date(y, mo, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
  return dt;
}

function toIsoLocal(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayIsoLocal(): string {
  return toIsoLocal(new Date());
}

function addDaysLocal(base: Date, days: number): string {
  return toIsoLocal(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
}

export function formatDisplayDate(iso: string): string {
  const dt = parseIsoLocal(iso);
  if (!dt) return iso;
  return `${MONTH_SHORT[dt.getMonth()]} ${dt.getDate()}, ${dt.getFullYear()}`;
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'Select date…',
  min,
  max,
  required = false,
  allowClear,
  disabled = false,
  presets = 'default',
  style,
  className = '',
  'aria-label': ariaLabel,
}: DatePickerProps) {
  const canClear = allowClear ?? !required;
  const [open, setOpen] = useState(false);
  const selectedDate = useMemo(() => parseIsoLocal(value), [value]);
  const todayIso = todayIsoLocal();

  const [viewYear, setViewYear] = useState<number>(() => (selectedDate ?? new Date()).getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(() => (selectedDate ?? new Date()).getMonth());
  const [cardPos, setCardPos] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selectedDate) {
      setViewYear(selectedDate.getFullYear());
      setViewMonth(selectedDate.getMonth());
    }
  }, [value]);

  const reposition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cardW = 304;
    const cardH = 356;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < cardH && rect.top > spaceBelow;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - cardW - 8);
    setCardPos({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    const base = selectedDate ?? new Date();
    setViewYear(base.getFullYear());
    setViewMonth(base.getMonth());
    reposition();
    const onResizeOrScroll = () => reposition();
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || cardRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, selectedDate]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const startWeekday = firstOfMonth.getDay();
    const startDate = new Date(viewYear, viewMonth, 1 - startWeekday);
    const cells: Array<{ iso: string; day: number; inMonth: boolean; isDisabled: boolean }> = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
      const iso = toIsoLocal(d);
      const inMonth = d.getMonth() === viewMonth && d.getFullYear() === viewYear;
      const isDisabled = Boolean((min && iso < min) || (max && iso > max));
      cells.push({ iso, day: d.getDate(), inMonth, isDisabled });
    }
    return cells;
  }, [viewYear, viewMonth, min, max]);

  const presetOptions = useMemo<Array<{ label: string; iso: string }>>(() => {
    const now = new Date();
    if (presets === 'none') return [];
    if (presets === 'due') {
      const eom = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return [
        { label: 'Today', iso: todayIso },
        { label: 'Net 7', iso: addDaysLocal(now, 7) },
        { label: 'Net 14', iso: addDaysLocal(now, 14) },
        { label: 'Net 30', iso: addDaysLocal(now, 30) },
        { label: 'End of Month', iso: toIsoLocal(eom) },
      ];
    }
    if (presets === 'range') {
      const som = new Date(now.getFullYear(), now.getMonth(), 1);
      const soy = new Date(now.getFullYear(), 0, 1);
      return [
        { label: 'Today', iso: todayIso },
        { label: 'Month Start', iso: toIsoLocal(som) },
        { label: '-30d', iso: addDaysLocal(now, -30) },
        { label: 'Year Start', iso: toIsoLocal(soy) },
      ];
    }
    return [
      { label: 'Today', iso: todayIso },
      { label: 'Tomorrow', iso: addDaysLocal(now, 1) },
      { label: '+7d', iso: addDaysLocal(now, 7) },
      { label: '+30d', iso: addDaysLocal(now, 30) },
    ];
  }, [presets, todayIso]);

  const currentYear = new Date().getFullYear();
  const yearOptions = useMemo(() => {
    const minY = Math.min(currentYear - 10, viewYear - 2);
    const maxY = Math.max(currentYear + 10, viewYear + 2);
    const list: number[] = [];
    for (let y = minY; y <= maxY; y++) list.push(y);
    return list;
  }, [currentYear, viewYear]);

  function stepMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  }

  function pick(iso: string) {
    if ((min && iso < min) || (max && iso > max)) return;
    onChange(iso);
    setOpen(false);
  }

  const cardContent = open
    ? createPortal(
        <div
          ref={cardRef}
          onMouseDown={e => e.stopPropagation()}
          role="dialog"
          aria-label="Date selection calendar"
          style={{
            position: 'fixed',
            top: cardPos.top,
            left: cardPos.left,
            transform: cardPos.openUp ? 'translateY(-100%)' : 'none',
            width: 304,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            boxShadow: '0 18px 44px rgba(15, 23, 42, 0.22)',
            padding: 12,
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* Card Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <button type="button" className="ibtn ibtn-xs" onClick={() => stepMonth(-1)} aria-label="Previous month" style={{ width: 28, height: 28 }}>
              <ChevronLeft size={14} />
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                className="input"
                aria-label="Month"
                value={viewMonth}
                onChange={e => setViewMonth(Number(e.target.value))}
                style={{ height: 28, padding: '0 6px', fontSize: 12.5, fontWeight: 600 }}
              >
                {MONTH_NAMES.map((name, idx) => (
                  <option key={name} value={idx}>
                    {name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                aria-label="Year"
                value={viewYear}
                onChange={e => setViewYear(Number(e.target.value))}
                style={{ height: 28, padding: '0 6px', fontSize: 12.5, fontWeight: 600 }}
              >
                {yearOptions.map(y => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="ibtn ibtn-xs" onClick={() => stepMonth(1)} aria-label="Next month" style={{ width: 28, height: 28 }}>
              <ChevronRight size={14} />
            </button>
          </div>

          {/* Weekday labels */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
            {WEEKDAYS.map(wd => (
              <div key={wd} style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', padding: '2px 0' }}>
                {wd}
              </div>
            ))}
          </div>

          {/* 6x7 Day grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
            {calendarCells.map(cell => {
              const isSelected = cell.iso === value.slice(0, 10);
              const isToday = cell.iso === todayIso;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  disabled={cell.isDisabled}
                  onClick={() => pick(cell.iso)}
                  style={{
                    height: 32,
                    borderRadius: 7,
                    border: isToday && !isSelected ? '1px solid var(--accent)' : '1px solid transparent',
                    background: isSelected ? 'var(--accent)' : 'transparent',
                    color: isSelected ? '#ffffff' : cell.isDisabled ? 'var(--text-3)' : cell.inMonth ? 'var(--text-1)' : 'var(--text-3)',
                    opacity: cell.isDisabled ? 0.35 : cell.inMonth || isSelected ? 1 : 0.5,
                    fontWeight: isSelected || isToday ? 600 : 400,
                    fontSize: 12.5,
                    cursor: cell.isDisabled ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'background 0.12s ease',
                  }}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          {/* Quick presets & Clear */}
          {(presetOptions.length > 0 || (canClear && value)) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
                paddingTop: 8,
                borderTop: '1px solid var(--border)',
              }}
            >
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {presetOptions.map(p => {
                  const pDisabled = Boolean((min && p.iso < min) || (max && p.iso > max));
                  const pActive = value.slice(0, 10) === p.iso;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      disabled={pDisabled}
                      onClick={() => pick(p.iso)}
                      style={{
                        fontSize: 11,
                        padding: '3px 7px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: pActive ? 'var(--accent)' : 'var(--surface-2)',
                        color: pActive ? '#ffffff' : 'var(--text-2)',
                        cursor: pDisabled ? 'not-allowed' : 'pointer',
                        fontWeight: 500,
                      }}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              {canClear && value && (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  style={{
                    fontSize: 11,
                    padding: '3px 7px',
                    borderRadius: 6,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text-3)',
                    cursor: 'pointer',
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>,
        // A modal dialog makes controls outside its own subtree inert.
        triggerRef.current?.closest('dialog') ?? document.body,
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        className={`input ${className}`}
        onClick={() => {
          if (!disabled) setOpen(v => !v);
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          color: value ? 'var(--text-1)' : 'var(--text-3)',
          width: '100%',
          ...style,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <CalendarIcon size={13} style={{ flexShrink: 0, color: 'var(--text-3)' }} />
          <span>{value ? formatDisplayDate(value) : placeholder}</span>
        </span>
        {canClear && value && !disabled && (
          <span
            role="button"
            tabIndex={-1}
            aria-label="Clear date"
            onClick={e => {
              e.stopPropagation();
              onChange('');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-3)',
              borderRadius: 4,
              padding: 1,
            }}
          >
            <X size={12} />
          </span>
        )}
      </button>
      {cardContent}
    </>
  );
}
