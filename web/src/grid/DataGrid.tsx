// Excel-like virtualised spreadsheet.
// Rows and columns are virtualised; frozen columns and the header are sticky.
// Supports range selection, TSV copy/paste with Excel & Google Sheets,
// keyboard navigation, inline editors, fill-down, column resize/reorder,
// row drag-and-drop, context menus and cell-level validation indicators.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, MessageSquare, Plus } from 'lucide-react';
import { parseTsv, toTsv } from '../lib/tsv';
import { FloatingMenu, cx, type MenuItem } from '../components/ui';

export interface GridColumn {
  key: string;
  title: string;
  width: number;
  required?: boolean;
  readOnly?: boolean;
  align?: 'left' | 'right' | 'center';
  options?: { value: string; label: string }[];
  editor?: 'text' | 'longtext' | 'select' | 'boolean' | 'none';
  /** Display & copy text */
  getText: (rowId: string) => string;
  /** Initial editor text (defaults to getText) */
  getEditText?: (rowId: string) => string;
  getBool?: (rowId: string) => boolean | null;
  render?: (rowId: string) => ReactNode;
  /** Custom editor (e.g. image picker) opened on double-click */
  onOpen?: (rowId: string) => void;
  description?: string;
}

export interface CellIssue {
  severity: 'error' | 'warning';
  message: string;
}

export interface GridEdit {
  rowId: string;
  key: string;
  value: unknown;
}

export interface DataGridProps {
  rowIds: string[];
  columns: GridColumn[];
  version: number;
  frozenCount?: number;
  readOnly?: boolean;
  rowHeight?: number;
  cellIssues?: (rowId: string, key: string) => CellIssue[] | undefined;
  cellComments?: (rowId: string, key: string) => number;
  onEdit?: (edits: GridEdit[], label: string) => void;
  onAppendRows?: (count: number) => string[];
  onInsertRows?: (anchorId: string, where: 'above' | 'below', count: number) => void;
  onDeleteRows?: (ids: string[]) => void;
  onDuplicateRows?: (ids: string[]) => void;
  onMoveRows?: (ids: string[], beforeId: string | null) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onColumnResize?: (key: string, width: number) => void;
  onColumnMove?: (key: string, beforeKey: string | null) => void;
  headerMenu?: (key: string) => MenuItem[];
  sort?: { key: string; dir: 'asc' | 'desc' } | null;
  onSelectionChange?: (sel: { rowIds: string[]; active: { rowId: string; key: string } | null }) => void;
  onOpenComments?: (rowId: string, key: string) => void;
  contextItems?: (rowIds: string[]) => MenuItem[];
  addRowLabel?: string;
  emptyState?: ReactNode;
  /** Externally requested focus (e.g. jump to a cell from the error list) */
  focusCell?: { rowId: string; key: string; nonce: number } | null;
}

const HEADER_H = 32;
const ROWNUM_W = 52;

interface Pos {
  r: number;
  c: number;
}

export function DataGrid(props: DataGridProps) {
  const { rowIds, columns, version, readOnly } = props;
  const rh = props.rowHeight ?? 32;
  const frozen = Math.min(props.frozenCount ?? 0, columns.length);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [size, setSize] = useState({ w: 1200, h: 600 });
  const [active, setActive] = useState<Pos | null>(null);
  const [anchor, setAnchor] = useState<Pos | null>(null);
  const [rowSel, setRowSel] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ r: number; c: number; text: string; replace: boolean } | null>(null);
  const [widthOverride, setWidthOverride] = useState<Record<string, number>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [rowDrop, setRowDrop] = useState<number | null>(null);
  const [colDrop, setColDrop] = useState<{ key: string | null } | null>(null);
  const dragRows = useRef<string[] | null>(null);
  const dragCol = useRef<string | null>(null);
  const mouseSelecting = useRef(false);
  const rowAnchor = useRef<number | null>(null);

  // ------------------------------------------------------------ layout
  const widths = useMemo(() => columns.map((c) => widthOverride[c.key] ?? c.width), [columns, widthOverride]);
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = ROWNUM_W;
    for (const w of widths) {
      out.push(x);
      x += w;
    }
    return out;
  }, [widths]);
  const totalW = (lefts[lefts.length - 1] ?? ROWNUM_W) + (widths[widths.length - 1] ?? 0);
  const frozenW = frozen ? lefts[frozen - 1] + widths[frozen - 1] : ROWNUM_W;
  const footerRows = props.onAppendRows && !readOnly ? 1 : 0;
  const totalH = HEADER_H + (rowIds.length + footerRows) * rh + 24;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const firstRow = Math.max(0, Math.floor(scroll.top / rh) - 6);
  const lastRow = Math.min(rowIds.length - 1, Math.ceil((scroll.top + size.h) / rh) + 6);
  const visCols = useMemo(() => {
    const out: number[] = [];
    const x0 = scroll.left + frozenW - 200;
    const x1 = scroll.left + size.w + 200;
    for (let c = frozen; c < columns.length; c++) if (lefts[c] + widths[c] >= x0 && lefts[c] <= x1) out.push(c);
    return out;
  }, [scroll.left, size.w, frozen, frozenW, columns.length, lefts, widths]);
  const leftSpacer = visCols.length ? lefts[visCols[0]] - frozenW : 0;

  // Keep selection valid when data shrinks
  useEffect(() => {
    if (active && (active.r >= rowIds.length || active.c >= columns.length)) {
      const p = rowIds.length ? { r: Math.min(active.r, rowIds.length - 1), c: Math.min(active.c, columns.length - 1) } : null;
      setActive(p);
      setAnchor(p);
    }
  }, [rowIds.length, columns.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const range = useMemo(() => {
    if (!active) return null;
    const a = anchor ?? active;
    return { r1: Math.min(a.r, active.r), r2: Math.max(a.r, active.r), c1: Math.min(a.c, active.c), c2: Math.max(a.c, active.c) };
  }, [active, anchor]);

  const selectedRowIds = useMemo(() => {
    if (rowSel.size) return rowIds.filter((id) => rowSel.has(id));
    if (!range) return [];
    return rowIds.slice(range.r1, range.r2 + 1);
  }, [rowSel, range, rowIds]);

  const onSelChange = props.onSelectionChange;
  const lastSel = useRef('');
  useEffect(() => {
    const act = active && rowIds[active.r] && columns[active.c] ? { rowId: rowIds[active.r], key: columns[active.c].key } : null;
    const ids = selectedRowIds.length <= 2000 ? selectedRowIds.join(',') : `${selectedRowIds.length}|${selectedRowIds[0]}|${selectedRowIds[selectedRowIds.length - 1]}`;
    const sig = `${act?.rowId}|${act?.key}|${ids}`;
    if (sig === lastSel.current) return;
    lastSel.current = sig;
    onSelChange?.({ rowIds: selectedRowIds, active: act });
  }, [selectedRowIds, active, onSelChange]); // eslint-disable-line react-hooks/exhaustive-deps

  // External focus requests
  useEffect(() => {
    const f = props.focusCell;
    if (!f) return;
    const r = rowIds.indexOf(f.rowId);
    const c = Math.max(0, columns.findIndex((x) => x.key === f.key));
    if (r < 0) return;
    setActive({ r, c });
    setAnchor({ r, c });
    setRowSel(new Set());
    requestAnimationFrame(() => {
      scrollIntoView({ r, c });
      containerRef.current?.focus();
    });
  }, [props.focusCell?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ helpers
  const scrollIntoView = useCallback(
    (p: Pos) => {
      const el = containerRef.current;
      if (!el) return;
      const top = HEADER_H + p.r * rh;
      if (top < el.scrollTop + HEADER_H) el.scrollTop = top - HEADER_H;
      else if (top + rh > el.scrollTop + el.clientHeight - 12) el.scrollTop = top + rh - el.clientHeight + 12;
      if (p.c >= frozen) {
        const l = lefts[p.c];
        const r = l + widths[p.c];
        if (l < el.scrollLeft + frozenW) el.scrollLeft = l - frozenW;
        else if (r > el.scrollLeft + el.clientWidth) el.scrollLeft = r - el.clientWidth + 12;
      }
    },
    [rh, frozen, lefts, widths, frozenW],
  );

  const moveTo = useCallback(
    (p: Pos, extend = false) => {
      const q = { r: Math.max(0, Math.min(rowIds.length - 1, p.r)), c: Math.max(0, Math.min(columns.length - 1, p.c)) };
      if (rowIds.length === 0) return;
      setActive(q);
      if (!extend) setAnchor(q);
      setRowSel(new Set());
      scrollIntoView(q);
    },
    [rowIds.length, columns.length, scrollIntoView],
  );

  const editable = (c: number) => !readOnly && !!props.onEdit && !columns[c]?.readOnly && columns[c]?.editor !== 'none';

  const edit = useCallback((edits: GridEdit[], label: string) => {
    if (edits.length) props.onEdit?.(edits, label);
  }, [props.onEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (p: Pos, initial?: string) => {
    const col = columns[p.c];
    if (!col || !editable(p.c)) return;
    if (col.editor === 'boolean') {
      const cur = col.getBool?.(rowIds[p.r]) ?? false;
      edit([{ rowId: rowIds[p.r], key: col.key, value: !cur }], 'Toggle');
      return;
    }
    if (initial === undefined && col.onOpen) {
      col.onOpen(rowIds[p.r]);
      return;
    }
    setEditing({ r: p.r, c: p.c, text: initial ?? (col.getEditText ?? col.getText)(rowIds[p.r]), replace: initial !== undefined });
  };

  const commitEdit = (value: string | null, move: 'down' | 'up' | 'right' | 'left' | null) => {
    const e = editing;
    setEditing(null);
    if (!e) return;
    if (value !== null) {
      const col = columns[e.c];
      const before = (col.getEditText ?? col.getText)(rowIds[e.r]);
      if (value !== before) edit([{ rowId: rowIds[e.r], key: col.key, value }], 'Edit cell');
    }
    if (move === 'down') moveTo({ r: e.r + 1, c: e.c });
    else if (move === 'up') moveTo({ r: e.r - 1, c: e.c });
    else if (move === 'right') moveTo({ r: e.r, c: e.c + 1 });
    else if (move === 'left') moveTo({ r: e.r, c: e.c - 1 });
    requestAnimationFrame(() => containerRef.current?.focus({ preventScroll: true }));
  };

  const rangeCells = (): { r1: number; r2: number; c1: number; c2: number } | null => {
    if (rowSel.size) {
      const idx = rowIds.map((id, i) => (rowSel.has(id) ? i : -1)).filter((i) => i >= 0);
      return idx.length ? { r1: idx[0], r2: idx[idx.length - 1], c1: 0, c2: columns.length - 1 } : null;
    }
    return range;
  };

  const copyText = (): string => {
    if (rowSel.size) {
      const rows = rowIds.filter((id) => rowSel.has(id));
      return toTsv(rows.map((id) => columns.map((c) => c.getText(id))));
    }
    const rg = range;
    if (!rg) return '';
    const out: string[][] = [];
    for (let r = rg.r1; r <= rg.r2; r++) {
      const row: string[] = [];
      for (let c = rg.c1; c <= rg.c2; c++) row.push(columns[c].getText(rowIds[r]));
      out.push(row);
    }
    return toTsv(out);
  };

  const clearRange = (label = 'Clear cells') => {
    const rg = rangeCells();
    if (!rg) return;
    const edits: GridEdit[] = [];
    for (let r = rg.r1; r <= rg.r2; r++) {
      if (rowSel.size && !rowSel.has(rowIds[r])) continue;
      for (let c = rg.c1; c <= rg.c2; c++) if (editable(c)) edits.push({ rowId: rowIds[r], key: columns[c].key, value: columns[c].editor === 'boolean' ? null : '' });
    }
    edit(edits, label);
  };

  const pasteText = (text: string) => {
    if (readOnly || !props.onEdit) return;
    const data = parseTsv(text);
    if (!data.length) return;
    const rg = range ?? (active ? { r1: active.r, r2: active.r, c1: active.c, c2: active.c } : { r1: rowIds.length, r2: rowIds.length, c1: 0, c2: 0 });
    const edits: GridEdit[] = [];
    // Single value into a multi-cell selection → fill the selection
    if (data.length === 1 && data[0].length === 1 && (rg.r2 > rg.r1 || rg.c2 > rg.c1)) {
      for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) if (editable(c)) edits.push({ rowId: rowIds[r], key: columns[c].key, value: data[0][0] });
      edit(edits, 'Paste');
      return;
    }
    let ids = rowIds;
    const need = rg.r1 + data.length - rowIds.length;
    if (need > 0) {
      if (!props.onAppendRows) data.splice(data.length - need, need);
      else ids = [...rowIds, ...props.onAppendRows(need)];
    }
    data.forEach((row, i) => {
      row.forEach((val, j) => {
        const c = rg.c1 + j;
        if (c >= columns.length || !editable(c)) return;
        edits.push({ rowId: ids[rg.r1 + i], key: columns[c].key, value: val });
      });
    });
    edit(edits, `Paste ${data.length} row${data.length === 1 ? '' : 's'}`);
    setAnchor({ r: rg.r1, c: rg.c1 });
    setActive({ r: Math.min(ids.length - 1, rg.r1 + data.length - 1), c: Math.min(columns.length - 1, rg.c1 + Math.max(...data.map((d) => d.length)) - 1) });
  };

  const fillDown = () => {
    const rg = range;
    if (!rg || rg.r2 === rg.r1) return;
    const edits: GridEdit[] = [];
    for (let c = rg.c1; c <= rg.c2; c++) {
      if (!editable(c)) continue;
      const v = (columns[c].getEditText ?? columns[c].getText)(rowIds[rg.r1]);
      for (let r = rg.r1 + 1; r <= rg.r2; r++) edits.push({ rowId: rowIds[r], key: columns[c].key, value: columns[c].editor === 'boolean' ? columns[c].getBool?.(rowIds[rg.r1]) ?? null : v });
    }
    edit(edits, 'Fill down');
  };

  // ------------------------------------------------------------ keyboard
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing || e.target !== containerRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && (k === 'z' || k === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) props.onRedo?.();
      else props.onUndo?.();
      return;
    }
    if (mod && (k === 'y' || k === 'Y')) {
      e.preventDefault();
      props.onRedo?.();
      return;
    }
    if (mod && (k === 'a' || k === 'A')) {
      e.preventDefault();
      if (!rowIds.length) return;
      setAnchor({ r: 0, c: 0 });
      setActive({ r: rowIds.length - 1, c: columns.length - 1 });
      setRowSel(new Set());
      return;
    }
    if (mod && (k === 'd' || k === 'D')) {
      e.preventDefault();
      fillDown();
      return;
    }
    if (!active) {
      if (rowIds.length && /^(Arrow|Tab|Enter|Home|End|Page)/.test(k)) moveTo({ r: 0, c: 0 });
      return;
    }
    const pageRows = Math.max(1, Math.floor(size.h / rh) - 2);
    const move = (dr: number, dc: number) => {
      e.preventDefault();
      const ext = e.shiftKey && k !== 'Tab' && k !== 'Enter';
      let { r, c } = active;
      if (mod && dr) r = dr > 0 ? rowIds.length - 1 : 0;
      else if (mod && dc) c = dc > 0 ? columns.length - 1 : 0;
      else {
        r += dr;
        c += dc;
      }
      moveTo({ r, c }, ext);
    };
    switch (k) {
      case 'ArrowDown':
        return move(1, 0);
      case 'ArrowUp':
        return move(-1, 0);
      case 'ArrowRight':
        return move(0, 1);
      case 'ArrowLeft':
        return move(0, -1);
      case 'Tab':
        return move(0, e.shiftKey ? -1 : 1);
      case 'PageDown':
        return move(pageRows, 0);
      case 'PageUp':
        return move(-pageRows, 0);
      case 'Home':
        e.preventDefault();
        return moveTo({ r: mod ? 0 : active.r, c: 0 }, e.shiftKey);
      case 'End':
        e.preventDefault();
        return moveTo({ r: mod ? rowIds.length - 1 : active.r, c: columns.length - 1 }, e.shiftKey);
      case 'Enter':
        e.preventDefault();
        if (e.shiftKey) return moveTo({ r: active.r - 1, c: active.c });
        return startEdit(active);
      case 'F2':
        e.preventDefault();
        if (columns[active.c]?.onOpen) return columns[active.c].onOpen!(rowIds[active.r]);
        return startEdit(active, (columns[active.c].getEditText ?? columns[active.c].getText)(rowIds[active.r]));
      case 'Escape':
        setAnchor(active);
        setRowSel(new Set());
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        return clearRange();
      case ' ':
        if (columns[active.c]?.editor === 'boolean') {
          e.preventDefault();
          return startEdit(active);
        }
    }
    if (k.length === 1 && !mod && !e.altKey) {
      const col = columns[active.c];
      if (!editable(active.c) || col.editor === 'boolean') return;
      e.preventDefault();
      setAnchor(active);
      setEditing({ r: active.r, c: active.c, text: k, replace: true });
    }
  };

  // ------------------------------------------------------------ mouse
  const cellFromEvent = (e: React.MouseEvent): Pos | null => {
    const el = (e.target as HTMLElement).closest('[data-c]') as HTMLElement | null;
    const rowEl = (e.target as HTMLElement).closest('[data-r]') as HTMLElement | null;
    if (!el || !rowEl) return null;
    return { r: Number(rowEl.dataset.r), c: Number(el.dataset.c) };
  };

  const onCellMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const p = cellFromEvent(e);
    if (!p) return;
    if ((e.target as HTMLElement).closest('[data-action]')) return;
    if (editing) commitEdit(null, null);
    e.preventDefault();
    containerRef.current?.focus({ preventScroll: true });
    setRowSel(new Set());
    if (e.shiftKey && active) setActive(p);
    else {
      setActive(p);
      setAnchor(p);
    }
    mouseSelecting.current = true;
  };

  const onCellMouseOver = (e: React.MouseEvent) => {
    if (!mouseSelecting.current) return;
    const p = cellFromEvent(e);
    if (p && (p.r !== active?.r || p.c !== active?.c)) setActive(p);
  };

  useEffect(() => {
    const up = () => (mouseSelecting.current = false);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  const onCellDoubleClick = (e: React.MouseEvent) => {
    const p = cellFromEvent(e);
    if (!p) return;
    const col = columns[p.c];
    if (col.editor === 'boolean') return;
    if (col.onOpen && !readOnly) col.onOpen(rowIds[p.r]);
    else startEdit(p, (col.getEditText ?? col.getText)(rowIds[p.r]));
  };

  const onRowHeaderMouseDown = (e: React.MouseEvent, r: number) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-grip]')) return;
    e.preventDefault();
    containerRef.current?.focus({ preventScroll: true });
    const id = rowIds[r];
    const next = new Set(e.ctrlKey || e.metaKey ? rowSel : []);
    if (e.shiftKey && rowAnchor.current !== null) {
      const [a, b] = [Math.min(rowAnchor.current, r), Math.max(rowAnchor.current, r)];
      for (let i = a; i <= b; i++) next.add(rowIds[i]);
    } else if ((e.ctrlKey || e.metaKey) && next.has(id)) next.delete(id);
    else {
      next.add(id);
      rowAnchor.current = r;
    }
    setRowSel(next);
    setActive({ r, c: 0 });
    setAnchor({ r, c: columns.length - 1 });
  };

  const selectAll = () => {
    setRowSel(new Set(rowIds));
    if (rowIds.length) {
      setActive({ r: 0, c: 0 });
      setAnchor({ r: rowIds.length - 1, c: columns.length - 1 });
    }
    containerRef.current?.focus({ preventScroll: true });
  };

  const selectColumn = (c: number) => {
    if (!rowIds.length) return;
    setRowSel(new Set());
    setAnchor({ r: 0, c });
    setActive({ r: rowIds.length - 1, c });
    containerRef.current?.focus({ preventScroll: true });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    const p = cellFromEvent(e);
    if (!p) return;
    e.preventDefault();
    const inRange = range && p.r >= range.r1 && p.r <= range.r2 && p.c >= range.c1 && p.c <= range.c2;
    const inRows = rowSel.has(rowIds[p.r]);
    let ids = selectedRowIds;
    if (!inRange && !inRows) {
      setActive(p);
      setAnchor(p);
      setRowSel(new Set());
      ids = [rowIds[p.r]];
    }
    const n = ids.length;
    const items: MenuItem[] = [
      { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => document.execCommand('copy') },
      { label: 'Cut', shortcut: 'Ctrl+X', disabled: readOnly, onClick: () => document.execCommand('cut') },
      {
        label: 'Paste',
        shortcut: 'Ctrl+V',
        disabled: readOnly,
        onClick: async () => {
          try {
            pasteText(await navigator.clipboard.readText());
          } catch {
            alert('Your browser blocked clipboard access. Use Ctrl+V / ⌘V instead.');
          }
        },
      },
      { divider: true },
    ];
    if (props.onInsertRows && !readOnly) {
      items.push({ label: 'Insert row above', onClick: () => props.onInsertRows!(ids[0], 'above', 1) });
      items.push({ label: 'Insert row below', onClick: () => props.onInsertRows!(ids[ids.length - 1], 'below', 1) });
    }
    if (props.onDuplicateRows && !readOnly) items.push({ label: n > 1 ? `Duplicate ${n} rows` : 'Duplicate row', onClick: () => props.onDuplicateRows!(ids) });
    if (props.onDeleteRows && !readOnly) items.push({ label: n > 1 ? `Delete ${n} rows` : 'Delete row', danger: true, onClick: () => props.onDeleteRows!(ids) });
    items.push({ divider: true });
    if (!readOnly) {
      items.push({ label: 'Clear cells', shortcut: 'Del', onClick: () => clearRange() });
      items.push({ label: 'Fill down', shortcut: 'Ctrl+D', onClick: fillDown, disabled: !range || range.r1 === range.r2 });
    }
    if (props.onOpenComments) items.push({ label: 'Comment on cell', icon: <MessageSquare className="size-3.5" />, onClick: () => props.onOpenComments!(rowIds[p.r], columns[p.c].key) });
    if (props.contextItems) {
      const extra = props.contextItems(ids);
      if (extra.length) items.push({ divider: true }, ...extra);
    }
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  // ------------------------------------------------------------ clipboard events
  const onCopy = (e: React.ClipboardEvent) => {
    if (editing) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', copyText());
  };
  const onCut = (e: React.ClipboardEvent) => {
    if (editing) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', copyText());
    clearRange('Cut');
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (editing) return;
    e.preventDefault();
    pasteText(e.clipboardData.getData('text/plain'));
  };

  // ------------------------------------------------------------ column resize / move
  const startResize = (e: React.MouseEvent, key: string, w: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    let cur = w;
    const move = (ev: MouseEvent) => {
      cur = Math.max(48, Math.min(900, w + ev.clientX - x0));
      setWidthOverride((o) => ({ ...o, [key]: cur }));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      props.onColumnResize?.(key, cur);
      setTimeout(() => setWidthOverride((o) => {
        const n = { ...o };
        delete n[key];
        return n;
      }), 0);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // ------------------------------------------------------------ row drag
  const onRowDragStart = (e: React.DragEvent, r: number) => {
    const id = rowIds[r];
    dragRows.current = rowSel.has(id) ? rowIds.filter((x) => rowSel.has(x)) : [id];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-cf-rows', String(dragRows.current.length));
  };
  const onBodyDragOver = (e: React.DragEvent) => {
    if (dragRows.current) {
      e.preventDefault();
      const el = containerRef.current!;
      const y = e.clientY - el.getBoundingClientRect().top + el.scrollTop - HEADER_H;
      setRowDrop(Math.max(0, Math.min(rowIds.length, Math.round(y / rh))));
    }
  };
  const onBodyDrop = (e: React.DragEvent) => {
    if (!dragRows.current) return;
    e.preventDefault();
    const idx = rowDrop ?? rowIds.length;
    const ids = dragRows.current;
    dragRows.current = null;
    setRowDrop(null);
    let before: string | null = null;
    for (let i = idx; i < rowIds.length; i++)
      if (!ids.includes(rowIds[i])) {
        before = rowIds[i];
        break;
      }
    props.onMoveRows?.(ids, before);
  };

  // ------------------------------------------------------------ render
  const renderHeaderCell = (c: number, sticky: boolean) => {
    const col = columns[c];
    const w = widths[c];
    const isSel = range && c >= range.c1 && c <= range.c2 && !rowSel.size;
    const sorted = props.sort?.key === col.key ? props.sort.dir : null;
    return (
      <div
        key={col.key}
        className={cx('cf-hcell', isSel && 'sel', sticky && 'cf-sticky', sticky && c === frozen - 1 && 'cf-frozen-edge', colDrop && colDrop.key === col.key && 'cf-drop-left')}
        style={{ width: w, left: sticky ? lefts[c] : undefined, zIndex: sticky ? 4 : undefined, justifyContent: col.align === 'right' ? 'flex-end' : undefined }}
        title={col.description ? `${col.title} — ${col.description}` : col.title}
        draggable={!!props.onColumnMove}
        onDragStart={(e) => {
          dragCol.current = col.key;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/x-cf-col', col.key);
        }}
        onDragOver={(e) => {
          if (!dragCol.current) return;
          e.preventDefault();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const before = e.clientX < rect.left + rect.width / 2 ? col.key : (columns[c + 1]?.key ?? null);
          setColDrop({ key: before });
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragCol.current && colDrop && dragCol.current !== colDrop.key) props.onColumnMove?.(dragCol.current, colDrop.key);
          dragCol.current = null;
          setColDrop(null);
        }}
        onDragEnd={() => {
          dragCol.current = null;
          setColDrop(null);
        }}
        onClick={() => selectColumn(c)}
      >
        <span className="truncate flex-1">
          {col.title}
          {col.required && <span className="text-danger ml-0.5" title="Required">*</span>}
        </span>
        {sorted === 'asc' && <ArrowUp className="size-3 text-accent shrink-0" />}
        {sorted === 'desc' && <ArrowDown className="size-3 text-accent shrink-0" />}
        {props.headerMenu && (
          <button
            data-action
            className="shrink-0 ml-0.5 rounded p-0.5 text-fg-subtle hover:bg-hover hover:text-fg"
            aria-label={`${col.title} column menu`}
            onClick={(e) => {
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 2, items: props.headerMenu!(col.key) });
            }}
          >
            <ChevronDown className="size-3" />
          </button>
        )}
        {props.onColumnResize && <div className="cf-resize" onMouseDown={(e) => startResize(e, col.key, w)} onClick={(e) => e.stopPropagation()} />}
      </div>
    );
  };

  const rows: ReactNode[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    const id = rowIds[r];
    const inRange = range && r >= range.r1 && r <= range.r2 && !rowSel.size;
    rows.push(
      <Row
        key={id}
        r={r}
        rowId={id}
        top={HEADER_H + r * rh}
        height={rh}
        width={totalW}
        columns={columns}
        widths={widths}
        lefts={lefts}
        frozen={frozen}
        visCols={visCols}
        leftSpacer={leftSpacer}
        version={version}
        selected={rowSel.has(id)}
        rangeC1={inRange ? range!.c1 : -1}
        rangeC2={inRange ? range!.c2 : -1}
        activeC={active?.r === r ? active.c : -1}
        canDrag={!!props.onMoveRows && !readOnly}
        cellIssues={props.cellIssues}
        cellComments={props.cellComments}
        readOnly={!!readOnly || !props.onEdit}
        onRowHeaderMouseDown={onRowHeaderMouseDown}
        onRowDragStart={onRowDragStart}
        onToggleBool={(rowId, key, cur) => edit([{ rowId, key, value: !cur }], 'Toggle')}
        onOpenComments={props.onOpenComments}
      />,
    );
  }

  const editor = editing && columns[editing.c] && (
    <CellEditor
      key={`${editing.r}:${editing.c}`}
      col={columns[editing.c]}
      text={editing.text}
      replace={editing.replace}
      style={{
        top: HEADER_H + editing.r * rh,
        left: editing.c < frozen ? scroll.left + lefts[editing.c] : lefts[editing.c],
        width: widths[editing.c],
        minHeight: rh,
      }}
      onCommit={commitEdit}
    />
  );

  return (
    <div
      ref={containerRef}
      className="cf-grid relative h-full w-full overflow-auto scrollbar-thin bg-bg select-none"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onCopy={onCopy}
      onCut={onCut}
      onPaste={onPaste}
      onScroll={(e) => {
        const t = e.currentTarget;
        setScroll({ top: t.scrollTop, left: t.scrollLeft });
      }}
      role="grid"
      aria-rowcount={rowIds.length}
      aria-colcount={columns.length}
    >
      <div style={{ width: totalW, height: totalH, position: 'relative' }} onDragOver={onBodyDragOver} onDrop={onBodyDrop} onDragLeave={() => setRowDrop(null)}>
        <div className="flex" style={{ position: 'sticky', top: 0, zIndex: 5, height: HEADER_H, width: totalW }}>
          <div className="cf-hcell cf-sticky justify-center" style={{ width: ROWNUM_W, left: 0, zIndex: 6, padding: 0 }} onClick={selectAll} title="Select all rows">
            <span className="text-[10px] text-fg-subtle">{rowIds.length > 999 ? `${Math.round(rowIds.length / 1000)}k` : rowIds.length}</span>
          </div>
          {columns.slice(0, frozen).map((_, c) => renderHeaderCell(c, true))}
          <div style={{ width: leftSpacer, flexShrink: 0 }} />
          {visCols.map((c) => renderHeaderCell(c, false))}
        </div>
        <div onMouseDown={onCellMouseDown} onMouseOver={onCellMouseOver} onDoubleClick={onCellDoubleClick} onContextMenu={onContextMenu}>
          {rows}
        </div>
        {rowDrop !== null && <div className="absolute left-0 h-0.5 bg-accent z-10 pointer-events-none" style={{ top: HEADER_H + rowDrop * rh - 1, width: Math.min(totalW, scroll.left + size.w) }} />}
        {footerRows > 0 && (
          <button
            className="absolute flex items-center gap-1.5 text-fg-subtle hover:text-fg hover:bg-hover px-3 text-[13px] border-b border-line"
            style={{ top: HEADER_H + rowIds.length * rh, left: scroll.left, height: rh, width: Math.min(size.w, totalW) }}
            onClick={() => {
              const ids = props.onAppendRows!(1);
              requestAnimationFrame(() => {
                const r = rowIds.length;
                if (ids.length) moveTo({ r, c: 0 });
                containerRef.current?.focus();
              });
            }}
          >
            <Plus className="size-3.5" /> {props.addRowLabel ?? 'New row'}
          </button>
        )}
        {rowIds.length === 0 && props.emptyState && (
          <div className="absolute" style={{ top: HEADER_H + (footerRows ? rh : 0) + 24, left: scroll.left, width: size.w }}>
            {props.emptyState}
          </div>
        )}
        {editor}
      </div>
      {menu && <FloatingMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Row
interface RowProps {
  r: number;
  rowId: string;
  top: number;
  height: number;
  width: number;
  columns: GridColumn[];
  widths: number[];
  lefts: number[];
  frozen: number;
  visCols: number[];
  leftSpacer: number;
  version: number;
  selected: boolean;
  rangeC1: number;
  rangeC2: number;
  activeC: number;
  canDrag: boolean;
  readOnly: boolean;
  cellIssues?: (rowId: string, key: string) => CellIssue[] | undefined;
  cellComments?: (rowId: string, key: string) => number;
  onRowHeaderMouseDown: (e: React.MouseEvent, r: number) => void;
  onRowDragStart: (e: React.DragEvent, r: number) => void;
  onToggleBool: (rowId: string, key: string, cur: boolean) => void;
  onOpenComments?: (rowId: string, key: string) => void;
}

const Row = memo(function Row(p: RowProps) {
  const cell = (c: number, sticky: boolean) => {
    const col = p.columns[c];
    const issues = p.cellIssues?.(p.rowId, col.key);
    const err = issues?.some((i) => i.severity === 'error');
    const warn = !err && issues && issues.length > 0;
    const comments = p.cellComments?.(p.rowId, col.key) ?? 0;
    const inRange = c >= p.rangeC1 && c <= p.rangeC2;
    const isActive = c === p.activeC;
    let content: ReactNode;
    if (col.editor === 'boolean') {
      const v = col.getBool?.(p.rowId) ?? null;
      content = (
        <input
          data-action
          type="checkbox"
          className="size-3.5 accent-[var(--accent)] mx-auto"
          checked={!!v}
          disabled={p.readOnly || col.readOnly}
          onChange={() => p.onToggleBool(p.rowId, col.key, !!v)}
          onMouseDown={(e) => e.stopPropagation()}
          aria-label={col.title}
        />
      );
    } else if (col.render) content = col.render(p.rowId);
    else content = <span className="cf-text">{col.getText(p.rowId)}</span>;
    return (
      <div
        key={col.key}
        data-c={c}
        role="gridcell"
        className={cx('cf-cell', (col.readOnly || p.readOnly) && 'ro', inRange && 'in-range', isActive && 'active', err && 'err', sticky && 'cf-sticky', sticky && c === p.frozen - 1 && 'cf-frozen-edge')}
        style={{ width: p.widths[c], left: sticky ? p.lefts[c] : undefined, justifyContent: col.align === 'right' ? 'flex-end' : col.align === 'center' ? 'center' : undefined, textAlign: col.align ?? 'left' }}
        title={issues?.length ? issues.map((i) => `${i.severity === 'error' ? '⛔' : '⚠'} ${i.message}`).join('\n') : undefined}
      >
        {content}
        {(err || warn) && <span className={cx('cf-flag', warn && 'warn')} />}
        {comments > 0 && (
          <span
            data-action
            className="cf-cmt cursor-pointer"
            title={`${comments} open comment${comments === 1 ? '' : 's'}`}
            onMouseDown={(e) => {
              e.stopPropagation();
              p.onOpenComments?.(p.rowId, col.key);
            }}
          />
        )}
      </div>
    );
  };
  return (
    <div className={cx('cf-row flex', p.selected && 'selected')} data-r={p.r} style={{ position: 'absolute', top: p.top, height: p.height, width: p.width }}>
      <div
        className="cf-cell rownum cf-sticky group"
        style={{ width: ROWNUM_W, left: 0, zIndex: 3 }}
        onMouseDown={(e) => p.onRowHeaderMouseDown(e, p.r)}
        draggable={p.canDrag}
        onDragStart={(e) => p.onRowDragStart(e, p.r)}
      >
        {p.canDrag && <GripVertical data-grip className="size-3 mr-auto opacity-0 group-hover:opacity-60 cursor-grab" />}
        {p.r + 1}
      </div>
      {p.columns.slice(0, p.frozen).map((_, c) => cell(c, true))}
      <div style={{ width: p.leftSpacer, flexShrink: 0 }} />
      {p.visCols.map((c) => cell(c, false))}
    </div>
  );
});

// ------------------------------------------------------------------ Editors
function CellEditor({ col, text, replace, style, onCommit }: { col: GridColumn; text: string; replace: boolean; style: React.CSSProperties; onCommit: (v: string | null, move: 'down' | 'up' | 'right' | 'left' | null) => void }) {
  const [value, setValue] = useState(text);
  const done = useRef(false);
  const commit = (v: string | null, move: 'down' | 'up' | 'right' | 'left' | null) => {
    if (done.current) return;
    done.current = true;
    onCommit(v, move);
  };
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (replace) el.setSelectionRange(el.value.length, el.value.length);
    else el.select();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (col.editor === 'select' && col.options) {
    return <SelectEditor col={col} initial={replace ? text : ''} current={text} style={style} onCommit={commit} />;
  }
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      commit(null, null);
    } else if (e.key === 'Enter' && !(col.editor === 'longtext' && (e.shiftKey || e.altKey))) {
      e.preventDefault();
      commit(value, e.shiftKey ? 'up' : 'down');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      commit(value, e.shiftKey ? 'left' : 'right');
    }
  };
  if (col.editor === 'longtext') {
    return (
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={keys}
        onBlur={() => commit(value, null)}
        className="absolute z-20 rounded-sm border-2 border-accent bg-bg p-2 text-[13px] shadow-pop outline-none resize"
        style={{ ...style, width: Math.max(Number(style.width), 380), height: 170 }}
        placeholder="Shift+Enter for a new line"
      />
    );
  }
  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={keys}
      onBlur={() => commit(value, null)}
      className="absolute z-20 border-2 border-accent bg-bg px-[7px] text-[13px] shadow-pop outline-none"
      style={{ ...style, height: style.minHeight, textAlign: col.align === 'right' ? 'right' : 'left' }}
    />
  );
}

function SelectEditor({ col, initial, current, style, onCommit }: { col: GridColumn; initial: string; current: string; style: React.CSSProperties; onCommit: (v: string | null, move: 'down' | 'up' | 'right' | 'left' | null) => void }) {
  const [q, setQ] = useState(initial);
  const opts = useMemo(() => [{ value: '', label: '— empty —' }, ...(col.options ?? [])].filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase()) || o.value.toLowerCase().includes(q.toLowerCase())), [q, col.options]);
  const [hi, setHi] = useState(() => Math.max(0, opts.findIndex((o) => o.label === current)));
  const pick = (o: { value: string; label: string } | undefined, move: 'down' | null = 'down') => onCommit(o ? (o.value === '' ? '' : o.label) : null, move);
  return (
    <div className="absolute z-20 rounded-md border-2 border-accent bg-bg shadow-pop" style={{ top: style.top, left: style.left, width: Math.max(Number(style.width), 200) }}>
      <input
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setHi(0);
        }}
        onBlur={() => onCommit(q && !opts.length ? q : null, null)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'ArrowDown') (e.preventDefault(), setHi((h) => Math.min(opts.length - 1, h + 1)));
          else if (e.key === 'ArrowUp') (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
          else if (e.key === 'Enter') (e.preventDefault(), opts.length ? pick(opts[hi]) : onCommit(q, 'down'));
          else if (e.key === 'Escape') (e.preventDefault(), onCommit(null, null));
          else if (e.key === 'Tab') (e.preventDefault(), pick(opts[hi], null));
        }}
        className="w-full h-8 px-2 text-[13px] border-b border-line outline-none bg-transparent"
        placeholder="Search options…"
      />
      <div className="max-h-56 overflow-y-auto py-1">
        {opts.map((o, i) => (
          <div key={o.value || '_empty'} onMouseDown={(e) => (e.preventDefault(), pick(o))} onMouseEnter={() => setHi(i)} className={cx('px-2 h-7 flex items-center text-[13px] cursor-pointer', i === hi && 'bg-sel-strong', o.value === '' && 'text-fg-subtle')}>
            {o.label}
          </div>
        ))}
        {!opts.length && <div className="px-2 py-1.5 text-xs text-fg-subtle">No match — press Enter to keep “{q}” (it will be flagged)</div>}
      </div>
    </div>
  );
}
