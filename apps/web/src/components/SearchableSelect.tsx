import { useLocale } from './Localization.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownAZ, ArrowUpZA, Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableSelectOption {
  value: string;
  label: string;
  subtitle?: string;
  badge?: string;
  keywords?: string;
  disabled?: boolean;
  /** Optional sort timestamp or numeric rank for "Default" ordering */
  order?: number;
}

export interface SearchableSelectProps {
  options: SearchableSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  required?: boolean;
  sortable?: boolean;
  defaultSort?: 'default' | 'asc' | 'desc';
  style?: React.CSSProperties;
  className?: string;
  'aria-label'?: string;
}

type SortMode = 'asc' | 'desc' | 'default';

export function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'Select an option…',
  searchPlaceholder = 'Search by name, code, email…',
  emptyText = 'No matching records found',
  allowClear = false,
  clearLabel = '— None —',
  disabled = false,
  sortable = true,
  defaultSort = 'asc',
  style,
  className = '',
  'aria-label': ariaLabel,
}: SearchableSelectProps) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>(defaultSort);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 280,
    openUp: false,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(() => options.find(o => o.value === value) ?? null, [options, value]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = options.filter(opt => {
      if (terms.length === 0) return true;
      const hay = `${opt.label} ${opt.subtitle ?? ''} ${opt.badge ?? ''} ${opt.keywords ?? ''}`.toLowerCase();
      return terms.every(t => hay.includes(t));
    });
    if (sortMode === 'asc') {
      return [...matches].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    }
    if (sortMode === 'desc') {
      return [...matches].sort((a, b) => b.label.localeCompare(a.label, undefined, { sensitivity: 'base' }));
    }
    return matches;
  }, [options, query, sortMode]);

  const reposition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuHeight = 320;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < menuHeight && rect.top > spaceBelow;
    const width = Math.max(rect.width, 260);
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    setMenuPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left,
      width,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    reposition();
    const timer = window.setTimeout(() => searchRef.current?.focus(), 10);
    const onResizeOrScroll = () => reposition();
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, sortMode, open]);

  const handleSelect = (val: string) => {
    onChange(val);
    setOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(i => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(i => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[activeIndex];
      if (target && !target.disabled) handleSelect(target.value);
    }
  };

  const cycleSort = () => {
    setSortMode(prev => (prev === 'asc' ? 'desc' : prev === 'desc' ? 'default' : 'asc'));
  };

  return (
    <div style={{ position: 'relative', width: '100%', ...style }} className={className}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="input"
        onClick={() => !disabled && setOpen(v => !v)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          minHeight: 34,
          paddingRight: 8,
        }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
            color: selectedOption ? 'var(--text)' : 'var(--text-3)',
          }}
        >
          {selectedOption ? (
            <>
              <span style={{ fontWeight: 500 }}>{selectedOption.label}</span>
              {selectedOption.subtitle && <span style={{ color: 'var(--text-3)', fontSize: 11.5, marginLeft: 6 }}>· {selectedOption.subtitle}</span>}
            </>
          ) : (
            placeholder
          )}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, color: 'var(--text-3)' }}>
          {allowClear && value && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              title={t('Clear selection')}
              onClick={e => {
                e.stopPropagation();
                onChange('');
              }}
              style={{ display: 'inline-flex', padding: 2, borderRadius: 4, cursor: 'pointer' }}
            >
              <X size={13} />
            </span>
          )}
          <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 120ms ease' }} />
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              top: menuPos.openUp ? undefined : menuPos.top,
              bottom: menuPos.openUp ? window.innerHeight - menuPos.top : undefined,
              left: menuPos.left,
              width: menuPos.width,
              zIndex: 10000,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 10,
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 10px',
                borderBottom: '1px solid var(--border)',
                background: 'var(--surface-2)',
              }}
            >
              <Search size={13} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                style={{
                  border: 'none',
                  outline: 'none',
                  background: 'transparent',
                  color: 'var(--text)',
                  fontSize: 12.5,
                  flex: 1,
                  minWidth: 0,
                }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  style={{ border: 'none', background: 'transparent', color: 'var(--text-3)', cursor: 'pointer', padding: 2, display: 'inline-flex' }}
                  title={t('Clear search')}
                >
                  <X size={12} />
                </button>
              )}
              {sortable && (
                <button
                  type="button"
                  onClick={cycleSort}
                  title={
                    sortMode === 'asc'
                      ? t('Sorted A → Z (click for Z → A)')
                      : sortMode === 'desc'
                        ? t('Sorted Z → A (click for Default order)')
                        : t('Default order (click for A → Z)')
                  }
                  style={{
                    border: '1px solid var(--border)',
                    background: 'var(--surface)',
                    color: 'var(--text-2)',
                    borderRadius: 6,
                    padding: '2px 6px',
                    fontSize: 11,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    flexShrink: 0,
                  }}
                >
                  {sortMode === 'desc' ? <ArrowUpZA size={12} /> : <ArrowDownAZ size={12} />}
                  <span>{sortMode === 'asc' ? 'A-Z' : sortMode === 'desc' ? 'Z-A' : t('Def')}</span>
                </button>
              )}
            </div>

            <div style={{ maxHeight: 240, overflowY: 'auto', padding: 4 }}>
              {allowClear && (
                <button
                  type="button"
                  onClick={() => handleSelect('')}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '7px 10px',
                    borderRadius: 6,
                    border: 'none',
                    background: !value ? 'var(--surface-2)' : 'transparent',
                    color: 'var(--text-3)',
                    fontSize: 12.5,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{clearLabel}</span>
                  {!value && <Check size={13} style={{ color: 'var(--accent)' }} />}
                </button>
              )}

              {filtered.length === 0 ? (
                <div style={{ padding: '16px 12px', textAlign: 'center', color: 'var(--text-3)', fontSize: 12.5 }}>{emptyText}</div>
              ) : (
                filtered.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={opt.disabled}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => !opt.disabled && handleSelect(opt.value)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: 'none',
                        background: isSelected ? 'var(--accent-soft, rgba(75, 91, 214, 0.12))' : isActive ? 'var(--surface-2)' : 'transparent',
                        color: opt.disabled ? 'var(--text-3)' : 'var(--text)',
                        cursor: opt.disabled ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: isSelected ? 600 : 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {opt.label}
                        </div>
                        {opt.subtitle && (
                          <div
                            style={{
                              fontSize: 11.5,
                              color: 'var(--text-3)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {opt.subtitle}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {opt.badge && (
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--surface-2)',
                              border: '1px solid var(--border)',
                              color: 'var(--text-2)',
                            }}
                          >
                            {opt.badge}
                          </span>
                        )}
                        {isSelected && <Check size={14} style={{ color: 'var(--accent)' }} />}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <div
              style={{
                padding: '5px 10px',
                borderTop: '1px solid var(--border)',
                background: 'var(--surface-2)',
                fontSize: 11,
                color: 'var(--text-3)',
                display: 'flex',
                justifyContent: 'space-between',
              }}
            >
              <span>
                {filtered.length} of {options.length} shown
              </span>
              <span>↑↓ navigate · Enter select</span>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
