// RFC 4180 CSV writer (UTF-8 with BOM so Excel opens accents correctly).

export function csvEscape(v: unknown, delimiter = ','): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
  if (s.includes('"') || s.includes(delimiter) || s.includes('\n') || s.includes('\r') || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function toCsv(headers: string[], rows: Record<string, unknown>[], opts: { delimiter?: string; bom?: boolean } = {}): string {
  const d = opts.delimiter ?? ',';
  const lines = [headers.map((h) => csvEscape(h, d)).join(d)];
  for (const r of rows) lines.push(headers.map((h) => csvEscape(r[h], d)).join(d));
  return (opts.bom === false ? '' : '﻿') + lines.join('\r\n') + '\r\n';
}
