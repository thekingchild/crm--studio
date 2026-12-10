import { ArrowDown, ArrowUp, GripVertical, Layers, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { SearchableSelect } from '../../components/SearchableSelect.js';
import {
  computeDocumentTotals,
  formatMoney,
  fromMinorUnits,
  toMinorUnits,
  type CatalogItemDto,
  type DiscountTiming,
  type DiscountType,
  type DocumentLineItemDto,
  type DocumentLineItemInput,
  type LineItemType,
  type TaxRateDto,
} from '@crm-studio/shared';

export interface EditableLineItem {
  key: string;
  itemType: LineItemType;
  catalogItemId?: string | null;
  name: string;
  description: string;
  quantity: string;
  unit: string;
  unitPriceMajor: string;
  discountPct: string;
  taxRateIds: string[];
  isOptional: boolean;
  isSelected: boolean;
}

export function createBlankLineItem(defaultTaxIds: string[] = []): EditableLineItem {
  return {
    key: Math.random().toString(36).slice(2, 10),
    itemType: 'item',
    name: '',
    description: '',
    quantity: '1',
    unit: 'unit',
    unitPriceMajor: '',
    discountPct: '0',
    taxRateIds: defaultTaxIds,
    isOptional: false,
    isSelected: true,
  };
}

export function createBlankSectionHeader(): EditableLineItem {
  return {
    key: Math.random().toString(36).slice(2, 10),
    itemType: 'section',
    name: 'Phase / Deliverable Group',
    description: '',
    quantity: '1',
    unit: 'section',
    unitPriceMajor: '0',
    discountPct: '0',
    taxRateIds: [],
    isOptional: false,
    isSelected: true,
  };
}

export function fromLineItemDtos(dtos: DocumentLineItemDto[], currency: string): EditableLineItem[] {
  if (!dtos || dtos.length === 0) return [createBlankLineItem()];
  return dtos.map(d => ({
    key: d.id || Math.random().toString(36).slice(2, 10),
    itemType: d.itemType ?? 'item',
    catalogItemId: d.catalogItemId ?? null,
    name: d.name,
    description: d.description ?? '',
    quantity: String(d.quantity),
    unit: d.unit || 'unit',
    unitPriceMajor: d.itemType === 'section' ? '0' : String(fromMinorUnits(d.unitPriceMinor, currency)),
    discountPct: d.discountBps ? String(d.discountBps / 100) : '0',
    taxRateIds: d.taxRateIds ?? [],
    isOptional: Boolean(d.isOptional),
    isSelected: d.isSelected !== false,
  }));
}

export function toLineItemInputs(rows: EditableLineItem[], currency: string): DocumentLineItemInput[] {
  return rows
    .filter(r => r.name.trim())
    .map(r => {
      if (r.itemType === 'section') {
        return {
          itemType: 'section' as const,
          catalogItemId: null,
          name: r.name.trim(),
          description: r.description.trim(),
          quantity: 1,
          unit: 'section',
          unitPriceMinor: 0,
          discountBps: 0,
          taxRateIds: [],
          isOptional: false,
          isSelected: true,
        };
      }
      return {
        itemType: 'item' as const,
        catalogItemId: r.catalogItemId ?? null,
        name: r.name.trim(),
        description: r.description.trim(),
        quantity: Math.max(0.01, Number(r.quantity) || 1),
        unit: r.unit.trim() || 'unit',
        unitPriceMinor: toMinorUnits(Math.max(0, Number(r.unitPriceMajor) || 0), currency),
        discountBps: Math.min(10_000, Math.max(0, Math.round((Number(r.discountPct) || 0) * 100))),
        taxRateIds: r.taxRateIds,
        isOptional: r.isOptional,
        isSelected: r.isSelected,
      };
    });
}

export function LineItemsEditor({
  items,
  onChange,
  currency,
  taxes,
  catalog,
  allowOptional = false,
  discountType,
  onDiscountTypeChange,
  discountInput,
  onDiscountInputChange,
  discountTiming,
  onDiscountTimingChange,
  adjustmentMajor,
  onAdjustmentMajorChange,
}: {
  items: EditableLineItem[];
  onChange: (next: EditableLineItem[]) => void;
  currency: string;
  taxes: TaxRateDto[];
  catalog: CatalogItemDto[];
  allowOptional?: boolean;
  discountType: DiscountType;
  onDiscountTypeChange: (v: DiscountType) => void;
  discountInput: string;
  onDiscountInputChange: (v: string) => void;
  discountTiming: DiscountTiming;
  onDiscountTimingChange: (v: DiscountTiming) => void;
  adjustmentMajor: string;
  onAdjustmentMajorChange: (v: string) => void;
}) {
  const taxMap = new Map(taxes.map(t => [t.id, t]));
  const defaultTaxIds = taxes.filter(t => t.isDefault).map(t => t.id);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);

  function addCatalogItem(catalogId: string) {
    const found = catalog.find(c => c.id === catalogId);
    if (!found) return;
    onChange([
      ...items,
      {
        key: Math.random().toString(36).slice(2, 10),
        itemType: 'item',
        catalogItemId: found.id,
        name: found.name,
        description: found.description,
        quantity: '1',
        unit: found.unit,
        unitPriceMajor: String(fromMinorUnits(found.unitPriceMinor, currency)),
        discountPct: '0',
        taxRateIds: found.defaultTaxRateIds.length > 0 ? found.defaultTaxRateIds : defaultTaxIds,
        isOptional: false,
        isSelected: true,
      },
    ]);
  }

  function updateRow(key: string, patch: Partial<EditableLineItem>) {
    onChange(items.map(it => (it.key === key ? { ...it, ...patch } : it)));
  }

  function moveRow(fromIdx: number, toIdx: number) {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= items.length || toIdx >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(fromIdx, 1);
    if (!moved) return;
    next.splice(toIdx, 0, moved);
    onChange(next);
  }

  function toggleTax(key: string, taxId: string) {
    const row = items.find(it => it.key === key);
    if (!row) return;
    const exists = row.taxRateIds.includes(taxId);
    updateRow(key, {
      taxRateIds: exists ? row.taxRateIds.filter(id => id !== taxId) : [...row.taxRateIds, taxId],
    });
  }

  const parsedInputs = toLineItemInputs(items, currency);
  const discountValue =
    discountType === 'percent'
      ? Math.round((Number(discountInput) || 0) * 100)
      : discountType === 'fixed'
        ? toMinorUnits(Number(discountInput) || 0, currency)
        : 0;
  const adjustmentMinor = toMinorUnits(Number(adjustmentMajor) || 0, currency);

  const totals = computeDocumentTotals({
    items: parsedInputs.map(it => ({
      itemType: it.itemType ?? 'item',
      quantity: it.quantity,
      unitPriceMinor: it.unitPriceMinor,
      discountBps: it.discountBps,
      isSelected: it.isSelected,
      taxes: (it.taxRateIds ?? [])
        .map(id => taxMap.get(id))
        .filter((t): t is TaxRateDto => Boolean(t))
        .map(t => ({
          id: t.id,
          name: t.name,
          rateBps: t.rateBps,
          isCompound: t.taxType === 'compound',
          isWithholding: t.taxType === 'withholding',
        })),
    })),
    discountType,
    discountValue,
    discountTiming,
    adjustmentMinor,
  });

  let itemNumber = 0;

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 13 }}>Line Items &amp; Sections</strong>
        <span className="sp" />
        {catalog.length > 0 && (
          <SearchableSelect
            options={catalog.map(c => ({
              value: c.id,
              label: c.name,
              subtitle: formatMoney(c.unitPriceMinor, c.currency),
            }))}
            value=""
            onChange={val => {
              if (val) addCatalogItem(val);
            }}
            placeholder="+ Add from Catalog…"
            searchPlaceholder="Search catalog items…"
            style={{ width: 220 }}
          />
        )}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange([...items, createBlankSectionHeader()])}>
          <Layers size={13} /> Add Section
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange([...items, createBlankLineItem(defaultTaxIds)])}>
          <Plus size={13} /> Add Line Item
        </button>
      </div>

      <div className="col" style={{ gap: 8 }}>
        {items.map((row, idx) => {
          const isSection = row.itemType === 'section';
          if (!isSection) itemNumber += 1;
          const isDropTarget = dropKey === row.key && dragKey && dragKey !== row.key;
          return (
            <div
              key={row.key}
              draggable
              onDragStart={e => {
                setDragKey(row.key);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', row.key);
              }}
              onDragOver={e => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropKey !== row.key) setDropKey(row.key);
              }}
              onDragLeave={() => {
                if (dropKey === row.key) setDropKey(null);
              }}
              onDrop={e => {
                e.preventDefault();
                const sourceKey = dragKey || e.dataTransfer.getData('text/plain');
                const fromIdx = items.findIndex(i => i.key === sourceKey);
                if (fromIdx >= 0 && fromIdx !== idx) moveRow(fromIdx, idx);
                setDragKey(null);
                setDropKey(null);
              }}
              onDragEnd={() => {
                setDragKey(null);
                setDropKey(null);
              }}
              className="panel"
              style={{
                padding: isSection ? '8px 10px' : 10,
                background: isSection ? 'var(--surface)' : 'var(--surface-2)',
                borderLeft: isSection ? '3px solid var(--accent)' : undefined,
                outline: isDropTarget ? '2px dashed var(--accent)' : undefined,
                opacity: dragKey === row.key ? 0.55 : 1,
                transition: 'outline 0.1s ease, opacity 0.1s ease',
              }}
            >
              {isSection ? (
                <div className="col" style={{ gap: 6 }}>
                  <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <span title="Drag to reorder" style={{ cursor: 'grab', color: 'var(--text-3)', display: 'inline-flex' }}>
                      <GripVertical size={14} />
                    </span>
                    <span className="badge" style={{ fontSize: 10 }}>
                      SECTION
                    </span>
                    <input
                      className="input grow"
                      style={{ fontWeight: 600, height: 30, fontSize: 12.5 }}
                      placeholder="Section heading (e.g., Phase 1: Discovery & UX)"
                      value={row.name}
                      onChange={e => updateRow(row.key, { name: e.target.value })}
                      required
                    />
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => moveRow(idx, idx - 1)}
                      disabled={idx === 0}
                      title="Move section up"
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => moveRow(idx, idx + 1)}
                      disabled={idx === items.length - 1}
                      title="Move section down"
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => onChange(items.filter(it => it.key !== row.key))}
                      aria-label="Remove section"
                      disabled={items.length <= 1}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <input
                    className="input"
                    style={{ height: 28, fontSize: 12 }}
                    placeholder="Optional section scope / summary notes…"
                    value={row.description}
                    onChange={e => updateRow(row.key, { description: e.target.value })}
                  />
                </div>
              ) : (
                <>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span title="Drag to reorder" style={{ cursor: 'grab', color: 'var(--text-3)', display: 'inline-flex' }}>
                      <GripVertical size={14} />
                    </span>
                    <input
                      className="input grow"
                      placeholder={`Line #${itemNumber} title`}
                      value={row.name}
                      onChange={e => updateRow(row.key, { name: e.target.value })}
                      required
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      className="input"
                      style={{ width: 72 }}
                      placeholder="Qty"
                      value={row.quantity}
                      onChange={e => updateRow(row.key, { quantity: e.target.value })}
                    />
                    <input className="input" style={{ width: 70 }} placeholder="Unit" value={row.unit} onChange={e => updateRow(row.key, { unit: e.target.value })} />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className="input"
                      style={{ width: 110 }}
                      placeholder={`Price (${currency})`}
                      value={row.unitPriceMajor}
                      onChange={e => updateRow(row.key, { unitPriceMajor: e.target.value })}
                    />
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="100"
                      className="input"
                      style={{ width: 68 }}
                      placeholder="Disc %"
                      title="Line discount %"
                      value={row.discountPct}
                      onChange={e => updateRow(row.key, { discountPct: e.target.value })}
                    />
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => moveRow(idx, idx - 1)}
                      disabled={idx === 0}
                      title="Move up"
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => moveRow(idx, idx + 1)}
                      disabled={idx === items.length - 1}
                      title="Move down"
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="ibtn ibtn-xs"
                      onClick={() => onChange(items.filter(it => it.key !== row.key))}
                      aria-label="Remove line"
                      disabled={items.length <= 1}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                    <input
                      className="input grow"
                      style={{ height: 30, fontSize: 12.5, minWidth: 200 }}
                      placeholder="Optional description / deliverables…"
                      value={row.description}
                      onChange={e => updateRow(row.key, { description: e.target.value })}
                    />
                    <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
                      {taxes.map(t => (
                        <label key={t.id} className="row" style={{ gap: 4, fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          <input type="checkbox" checked={row.taxRateIds.includes(t.id)} onChange={() => toggleTax(row.key, t.id)} />
                          <span>{t.name}</span>
                        </label>
                      ))}
                      {allowOptional && (
                        <label className="row" style={{ gap: 4, fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                          <input type="checkbox" checked={row.isOptional} onChange={e => updateRow(row.key, { isOptional: e.target.checked })} />
                          <span>Optional add-on</span>
                        </label>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Discount, Adjustment & Live Summary */}
      <div className="grid2" style={{ gap: 12 }}>
        <div className="panel" style={{ padding: 12 }}>
          <div className="col" style={{ gap: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Document Discount & Adjustment</strong>
            <div className="row" style={{ gap: 6 }}>
              <select
                className="input"
                style={{ width: 110, height: 30, fontSize: 12 }}
                value={discountType}
                onChange={e => onDiscountTypeChange(e.target.value as DiscountType)}
              >
                <option value="none">No discount</option>
                <option value="percent">Percent %</option>
                <option value="fixed">Fixed ({currency})</option>
              </select>
              {discountType !== 'none' && (
                <>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input"
                    style={{ width: 90, height: 30, fontSize: 12 }}
                    placeholder={discountType === 'percent' ? '%' : currency}
                    value={discountInput}
                    onChange={e => onDiscountInputChange(e.target.value)}
                  />
                  <select
                    className="input"
                    style={{ height: 30, fontSize: 12 }}
                    value={discountTiming}
                    onChange={e => onDiscountTimingChange(e.target.value as DiscountTiming)}
                  >
                    <option value="before_tax">Before tax</option>
                    <option value="after_tax">After tax</option>
                  </select>
                </>
              )}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Adjustment ({currency})
              </span>
              <input
                type="number"
                step="0.01"
                className="input"
                style={{ width: 110, height: 30, fontSize: 12 }}
                placeholder="0.00"
                value={adjustmentMajor}
                onChange={e => onAdjustmentMajorChange(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="panel" style={{ padding: 12 }}>
          <div className="col" style={{ gap: 6, fontSize: 12.5 }}>
            <div className="row">
              <span className="muted">Subtotal</span>
              <span className="sp" />
              <span>{formatMoney(totals.subtotalMinor, currency)}</span>
            </div>
            {totals.discountMinor > 0 && (
              <div className="row">
                <span className="muted">Discount</span>
                <span className="sp" />
                <span>-{formatMoney(totals.discountMinor, currency)}</span>
              </div>
            )}
            {totals.taxBreakdown.map(t => (
              <div key={`${t.name}-${t.rateBps}`} className="row">
                <span className="muted">
                  {t.name}
                  {t.isCompound ? ' (Compound)' : ''}
                  {t.isWithholding ? ' (WHT)' : ''}
                </span>
                <span className="sp" />
                <span>{formatMoney(t.amountMinor, currency)}</span>
              </div>
            ))}
            {totals.adjustmentMinor !== 0 && (
              <div className="row">
                <span className="muted">Adjustment</span>
                <span className="sp" />
                <span>{formatMoney(totals.adjustmentMinor, currency)}</span>
              </div>
            )}
            <div className="row" style={{ borderTop: '1px solid var(--divider)', paddingTop: 6, marginTop: 2, fontSize: 14 }}>
              <strong>Total</strong>
              <span className="sp" />
              <strong>{formatMoney(totals.totalMinor, currency)}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
