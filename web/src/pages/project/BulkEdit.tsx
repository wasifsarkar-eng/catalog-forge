import { useMemo, useState } from 'react';
import { Button, Field, Input, Modal, Select, useUi } from '../../components/ui';
import type { GridColumn } from '../../grid/DataGrid';
import { splitList } from '@shared/fields';

export type NumericMode = 'set' | 'inc_pct' | 'dec_pct' | 'add' | 'sub';

export function applyNumeric(cur: number | null, mode: NumericMode, amount: number, round: boolean, integer = false): number | null {
  if (mode === 'set') return amount;
  if (cur === null) return null;
  let v = cur;
  if (mode === 'inc_pct') v = cur * (1 + amount / 100);
  else if (mode === 'dec_pct') v = cur * (1 - amount / 100);
  else if (mode === 'add') v = cur + amount;
  else if (mode === 'sub') v = cur - amount;
  if (integer) return Math.round(v);
  if (round) return Math.round(v * 100) / 100;
  return v;
}

/**
 * Bulk edit one column for many rows. Works for any grid (products or
 * variations): numeric columns support relative changes, lists support add/remove.
 */
export function BulkEditDialog({
  columns,
  rowCount,
  numericKeys,
  listKeys,
  getNumber,
  getList,
  onApply,
  onClose,
}: {
  columns: GridColumn[];
  rowCount: number;
  numericKeys: Set<string>;
  listKeys?: Set<string>;
  getNumber: (rowIndex: number, key: string) => number | null;
  getList?: (rowIndex: number, key: string) => string[];
  onApply: (values: (rowIndex: number) => unknown, key: string) => void;
  onClose: () => void;
}) {
  const ui = useUi();
  const editable = useMemo(() => columns.filter((c) => !c.readOnly && c.editor !== 'none'), [columns]);
  const [key, setKey] = useState(editable[0]?.key ?? '');
  const [value, setValue] = useState('');
  const [mode, setMode] = useState<NumericMode | 'add_items' | 'remove_items' | 'replace'>('set');
  const col = editable.find((c) => c.key === key);
  const numeric = numericKeys.has(key);
  const list = listKeys?.has(key);
  const apply = () => {
    if (!col) return;
    if (numeric && mode !== 'set') {
      const amount = Number(value.replace(',', '.'));
      if (!Number.isFinite(amount)) return ui.toast('error', 'Enter a number');
      onApply((i) => applyNumeric(getNumber(i, key), mode as NumericMode, amount, true, key === 'stock_quantity'), key);
    } else if (list && (mode === 'add_items' || mode === 'remove_items')) {
      const items = splitList(value);
      onApply((i) => {
        const cur = getList!(i, key);
        if (mode === 'add_items') return [...cur, ...items.filter((x) => !cur.some((c) => c.toLowerCase() === x.toLowerCase()))];
        return cur.filter((c) => !items.some((x) => x.toLowerCase() === c.toLowerCase()));
      }, key);
    } else onApply(() => (col.editor === 'boolean' ? value === 'yes' : value), key);
    onClose();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Bulk edit ${rowCount.toLocaleString()} row${rowCount === 1 ? '' : 's'}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={apply} disabled={!col}>Apply to {rowCount.toLocaleString()} rows</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Field">
          <Select
            className="w-full"
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setMode('set');
              setValue('');
            }}
          >
            {editable.map((c) => (
              <option key={c.key} value={c.key}>{c.title}</option>
            ))}
          </Select>
        </Field>
        {numeric && (
          <Field label="Change">
            <Select className="w-full" value={mode} onChange={(e) => setMode(e.target.value as any)}>
              <option value="set">Set to value</option>
              <option value="inc_pct">Increase by %</option>
              <option value="dec_pct">Decrease by %</option>
              <option value="add">Add amount</option>
              <option value="sub">Subtract amount</option>
            </Select>
          </Field>
        )}
        {list && (
          <Field label="Change">
            <Select className="w-full" value={mode} onChange={(e) => setMode(e.target.value as any)}>
              <option value="add_items">Add to existing</option>
              <option value="remove_items">Remove</option>
              <option value="set">Replace all</option>
            </Select>
          </Field>
        )}
        <Field label={numeric && mode !== 'set' ? 'Amount' : 'Value'} hint={col?.editor === 'select' ? undefined : 'Leave empty to clear the field'}>
          {col?.editor === 'select' ? (
            <Select className="w-full" value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">— empty —</option>
              {col.options?.map((o) => (
                <option key={o.value} value={o.label}>{o.label}</option>
              ))}
            </Select>
          ) : col?.editor === 'boolean' ? (
            <Select className="w-full" value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </Select>
          ) : (
            <Input value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          )}
        </Field>
      </div>
    </Modal>
  );
}
