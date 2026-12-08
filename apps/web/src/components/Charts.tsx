import { useState } from 'react';

export interface BarChartSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

export function InteractiveGroupedBarChart({
  labels,
  series,
  formatValue,
  height = 210,
  emptyText = 'No activity recorded for this period yet.',
}: {
  labels: string[];
  series: BarChartSeries[];
  formatValue: (val: number) => string;
  height?: number;
  emptyText?: string;
}) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visibleSeries = series.filter(s => !hidden[s.key]);
  const hasAnyNonZero = visibleSeries.some(s => s.values.some(v => v > 0));
  const rawMax = Math.max(1, ...visibleSeries.flatMap(s => s.values));
  // Nice rounded upper bound
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const niceMax = Math.ceil(rawMax / magnitude) * magnitude;

  const padTop = 14;
  const padBottom = 26;
  const padLeft = 8;
  const padRight = 8;
  const svgW = Math.max(360, labels.length * 68);
  const plotH = height - padTop - padBottom;
  const plotW = svgW - padLeft - padRight;
  const groupW = labels.length > 0 ? plotW / labels.length : plotW;
  const barCount = Math.max(1, visibleSeries.length);
  const barGap = 4;
  const barW = Math.min(22, Math.max(8, (groupW - 18 - (barCount - 1) * barGap) / barCount));

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        {series.map(s => {
          const isOff = Boolean(hidden[s.key]);
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => setHidden(prev => ({ ...prev, [s.key]: !prev[s.key] }))}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                borderRadius: 999,
                padding: '3px 10px',
                fontSize: 11.5,
                cursor: 'pointer',
                opacity: isOff ? 0.45 : 1,
                color: 'var(--text)',
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
              <span>{s.label}</span>
            </button>
          );
        })}
        <span className="sp" />
        {hoverIdx !== null && labels[hoverIdx] ? (
          <div className="row" style={{ gap: 10, fontSize: 12, flexWrap: 'wrap' }}>
            <strong>{labels[hoverIdx]}</strong>
            {visibleSeries.map(s => (
              <span key={s.key} style={{ color: 'var(--text-2)', fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: 2, background: s.color, marginRight: 4 }} />
                {s.label}: <strong style={{ color: 'var(--text)' }}>{formatValue(s.values[hoverIdx] ?? 0)}</strong>
              </span>
            ))}
          </div>
        ) : (
          <span className="faint" style={{ fontSize: 11.5 }}>
            Hover a period for exact totals
          </span>
        )}
      </div>

      {!hasAnyNonZero ? (
        <div
          style={{
            height,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 8,
            background: 'var(--surface-2)',
            color: 'var(--text-3)',
            fontSize: 13,
          }}
        >
          {emptyText}
        </div>
      ) : (
        <div style={{ width: '100%', overflowX: 'auto' }}>
          <svg
            viewBox={`0 0 ${svgW} ${height}`}
            style={{ width: '100%', minWidth: 320, height, display: 'block', overflow: 'visible' }}
            role="img"
            aria-label="Interactive bar chart"
          >
            {[0, 0.25, 0.5, 0.75, 1].map(frac => {
              const y = padTop + plotH * (1 - frac);
              return (
                <line
                  key={frac}
                  x1={padLeft}
                  y1={y}
                  x2={svgW - padRight}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={frac === 0 ? undefined : '3 3'}
                  strokeWidth={1}
                />
              );
            })}

            {labels.map((lbl, idx) => {
              const gx = padLeft + idx * groupW;
              const isHover = hoverIdx === idx;
              const totalBarsW = barCount * barW + (barCount - 1) * barGap;
              const startX = gx + (groupW - totalBarsW) / 2;

              return (
                <g
                  key={`${lbl}-${idx}`}
                  onMouseEnter={() => setHoverIdx(idx)}
                  onMouseLeave={() => setHoverIdx(null)}
                  style={{ cursor: 'pointer' }}
                >
                  <rect
                    x={gx + 2}
                    y={padTop}
                    width={Math.max(0, groupW - 4)}
                    height={plotH}
                    rx={6}
                    fill={isHover ? 'var(--accent-soft)' : 'transparent'}
                  />
                  {visibleSeries.map((s, sIdx) => {
                    const val = s.values[idx] ?? 0;
                    const h = val > 0 ? Math.max(3, (val / niceMax) * plotH) : 0;
                    const x = startX + sIdx * (barW + barGap);
                    const y = padTop + plotH - h;
                    return (
                      <rect
                        key={s.key}
                        x={x}
                        y={y}
                        width={barW}
                        height={h}
                        rx={3.5}
                        fill={s.color}
                        opacity={hoverIdx === null || isHover ? 0.92 : 0.45}
                        style={{ transition: 'opacity 140ms ease, height 200ms ease, y 200ms ease' }}
                      >
                        <title>{`${lbl} · ${s.label}: ${formatValue(val)}`}</title>
                      </rect>
                    );
                  })}
                  <text
                    x={gx + groupW / 2}
                    y={height - 7}
                    textAnchor="middle"
                    fill={isHover ? 'var(--text)' : 'var(--text-3)'}
                    fontSize={11}
                    fontWeight={isHover ? 600 : 400}
                  >
                    {lbl}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

export interface DonutSlice {
  key: string;
  label: string;
  value: number;
  color: string;
  detail?: string;
}

export function InteractiveDonutChart({
  slices,
  centerLabel = 'Total',
  size = 152,
  onSelectSlice,
  emptyText = 'No items yet',
}: {
  slices: DonutSlice[];
  centerLabel?: string;
  size?: number;
  onSelectSlice?: (key: string) => void;
  emptyText?: string;
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const nonZero = slices.filter(s => s.value > 0);
  const total = nonZero.reduce((sum, s) => sum + s.value, 0);
  const active = activeKey ? nonZero.find(s => s.key === activeKey) ?? null : null;

  const strokeW = 18;
  const r = (size - strokeW - 8) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;

  let offset = 0;

  if (total === 0) {
    return (
      <div className="row" style={{ gap: 16, alignItems: 'center', padding: '12px 0' }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--surface-3)" strokeWidth={strokeW} />
          <text x={cx} y={cy + 4} textAnchor="middle" fill="var(--text-3)" fontSize={12}>
            0
          </text>
        </svg>
        <span className="muted" style={{ fontSize: 13 }}>
          {emptyText}
        </span>
      </div>
    );
  }

  return (
    <div className="row" style={{ gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
      <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Interactive distribution chart">
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={strokeW} />
          {nonZero.map(slice => {
            const frac = slice.value / total;
            const dash = Math.max(2, frac * circumference - (nonZero.length > 1 ? 2 : 0));
            const currentOffset = offset;
            offset += frac * circumference;
            const isHovered = activeKey === slice.key;
            return (
              <circle
                key={slice.key}
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={slice.color}
                strokeWidth={isHovered ? strokeW + 3 : strokeW}
                strokeDasharray={`${dash} ${circumference}`}
                strokeDashoffset={-currentOffset}
                transform={`rotate(-90 ${cx} ${cy})`}
                opacity={activeKey === null || isHovered ? 1 : 0.4}
                style={{ cursor: onSelectSlice ? 'pointer' : 'default', transition: 'all 150ms ease' }}
                onMouseEnter={() => setActiveKey(slice.key)}
                onMouseLeave={() => setActiveKey(null)}
                onClick={() => onSelectSlice?.(slice.key)}
              >
                <title>{`${slice.label}: ${slice.value} (${Math.round(frac * 100)}%)`}</title>
              </circle>
            );
          })}
        </svg>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            textAlign: 'center',
            padding: 16,
          }}
        >
          <span style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>
            {active ? active.value : total}
          </span>
          <span className="muted trunc" style={{ fontSize: 11, maxWidth: size - 44, marginTop: 2 }}>
            {active ? `${active.label} (${Math.round((active.value / total) * 100)}%)` : centerLabel}
          </span>
        </div>
      </div>

      <div className="col grow" style={{ gap: 6, minWidth: 140 }}>
        {slices.map(slice => {
          const pct = total > 0 ? Math.round((slice.value / total) * 100) : 0;
          const isHovered = activeKey === slice.key;
          return (
            <button
              key={slice.key}
              type="button"
              onMouseEnter={() => setActiveKey(slice.key)}
              onMouseLeave={() => setActiveKey(null)}
              onClick={() => onSelectSlice?.(slice.key)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '5px 8px',
                borderRadius: 6,
                border: 'none',
                background: isHovered ? 'var(--surface-2)' : 'transparent',
                cursor: onSelectSlice ? 'pointer' : 'default',
                textAlign: 'left',
                color: 'var(--text)',
                width: '100%',
              }}
            >
              <span style={{ width: 9, height: 9, borderRadius: 3, background: slice.color, flexShrink: 0 }} />
              <span className="trunc grow" style={{ fontSize: 12.5, fontWeight: isHovered ? 600 : 400 }}>
                {slice.label}
              </span>
              {slice.detail && (
                <span className="faint" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                  {slice.detail}
                </span>
              )}
              <span style={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', minWidth: 22, textAlign: 'right' }}>
                {slice.value}
              </span>
              <span className="faint" style={{ fontSize: 11, minWidth: 32, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {pct}%
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface FunnelStage {
  id: string;
  name: string;
  color: string;
  count: number;
  valueMinor: number;
  weightedMinor: number;
  probability: number;
}

export function InteractivePipelineFunnel({
  stages,
  formatAmount,
  onSelectStage,
}: {
  stages: FunnelStage[];
  formatAmount: (minor: number) => string;
  onSelectStage?: (stageId: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const maxVal = Math.max(1, ...stages.map(s => Math.max(s.valueMinor, s.count)));
  const useValueWidth = stages.some(s => s.valueMinor > 0);

  if (stages.length === 0) {
    return <span className="muted" style={{ fontSize: 13 }}>No pipeline stages configured yet.</span>;
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      {stages.map(st => {
        const metric = useValueWidth ? st.valueMinor : st.count;
        const pct = Math.max(st.count > 0 ? 8 : 2, Math.round((metric / maxVal) * 100));
        const isHov = hovered === st.id;
        return (
          <div
            key={st.id}
            role={onSelectStage ? 'button' : undefined}
            tabIndex={onSelectStage ? 0 : undefined}
            onMouseEnter={() => setHovered(st.id)}
            onMouseLeave={() => setHovered(null)}
            onClick={() => onSelectStage?.(st.id)}
            style={{
              padding: '6px 8px',
              borderRadius: 8,
              background: isHov ? 'var(--surface-2)' : 'transparent',
              cursor: onSelectStage ? 'pointer' : 'default',
              transition: 'background 140ms ease',
            }}
          >
            <div className="row" style={{ gap: 8, fontSize: 12.5, marginBottom: 5 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: st.color, flexShrink: 0 }} />
              <strong className="trunc">{st.name}</strong>
              <span className="badge" style={{ fontSize: 10.5 }}>
                {st.count} {st.count === 1 ? 'deal' : 'deals'}
              </span>
              <span className="faint" style={{ fontSize: 11 }}>
                {st.probability}% prob
              </span>
              <span className="sp" />
              <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatAmount(st.valueMinor)}</span>
            </div>
            <div style={{ height: 8, borderRadius: 999, background: 'var(--surface-3)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  borderRadius: 999,
                  background: st.color,
                  opacity: hovered === null || isHov ? 0.92 : 0.45,
                  transition: 'width 220ms ease, opacity 140ms ease',
                }}
              />
            </div>
            {isHov && st.weightedMinor > 0 && (
              <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>
                Weighted forecast: <strong style={{ color: 'var(--text-2)' }}>{formatAmount(st.weightedMinor)}</strong>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
