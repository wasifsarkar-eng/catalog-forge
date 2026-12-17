import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { get, post, upload, errorMessage } from '../../lib/api';
import { useStoreRef } from '../../store/useStore';
import { Badge, Button, Checkbox, Modal, Progress, Select, Spinner, useUi } from '../../components/ui';

interface Prepared {
  id: string;
  fileName: string;
  headers: string[];
  sample: string[][];
  rowCount: number;
  mapping: Record<string, string>;
  targets: { value: string; label: string; group: string }[];
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const store = useStoreRef();
  const ui = useUi();
  const [step, setStep] = useState<'pick' | 'map' | 'run' | 'done'>('pick');
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'upsert' | 'append'>('upsert');
  const [skipEmpty, setSkipEmpty] = useState(true);
  const [pct, setPct] = useState(0);
  const [job, setJob] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    setPct(0);
    try {
      const r = await upload<Prepared>(`/projects/${store.projectId}/imports`, fd, (l, t) => setPct(Math.round((l / t) * 100))).promise;
      setPrep(r);
      setMapping(r.mapping);
      setStep('map');
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };

  const start = async () => {
    if (!prep) return;
    await post(`/imports/${prep.id}/start`, { mapping, options: { mode, skipEmpty } });
    setStep('run');
  };

  useEffect(() => {
    if (step !== 'run' || !prep) return;
    const t = setInterval(async () => {
      const r = await get<{ import: any }>(`/imports/${prep.id}`);
      setJob(r.import);
      if (r.import.status === 'completed' || r.import.status === 'failed') {
        clearInterval(t);
        setStep('done');
        await store.reload();
      }
    }, 1000);
    return () => clearInterval(t);
  }, [step, prep, store]);

  const groups = prep ? [...new Set(prep.targets.map((t) => t.group))] : [];
  const mappedCount = Object.values(mapping).filter((v) => v && v !== '__ignore').length;

  return (
    <Modal
      open
      onClose={onClose}
      width={820}
      title="Import products from Excel or CSV"
      footer={
        step === 'map' ? (
          <>
            <span className="text-xs text-fg-subtle mr-auto">{mappedCount} of {prep?.headers.length} columns mapped · {prep?.rowCount.toLocaleString()} rows</span>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={start} disabled={!mappedCount}>Import {prep?.rowCount.toLocaleString()} rows</Button>
          </>
        ) : step === 'done' ? (
          <Button variant="primary" onClick={onClose}>Close</Button>
        ) : undefined
      }
    >
      {step === 'pick' && (
        <div
          className="rounded-lg border-2 border-dashed border-line-strong p-10 text-center cursor-pointer hover:border-accent"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) pick(f);
          }}
        >
          <FileSpreadsheet className="size-8 mx-auto text-fg-subtle" />
          <div className="mt-2 font-medium">Drop an .xlsx or .csv file here, or click to browse</div>
          <div className="text-xs text-fg-subtle mt-1">The first row must contain column headers. You'll map columns in the next step.</div>
          {pct > 0 && pct < 100 && <Progress value={pct} className="mt-4 max-w-xs mx-auto" tone="accent" />}
          <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm" className="hidden" onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
          <div className="text-xs text-fg-subtle mt-4">Tip: for a few hundred rows you can also copy cells in Excel and paste straight into the spreadsheet.</div>
        </div>
      )}
      {step === 'map' && prep && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 text-[13px]">
            <span className="font-medium">{prep.fileName}</span>
            <Select value={mode} onChange={(e) => setMode(e.target.value as any)}>
              <option value="upsert">Update existing products with the same SKU, add the rest</option>
              <option value="append">Always add as new products</option>
            </Select>
            <Checkbox checked={skipEmpty} onChange={setSkipEmpty} label="Don't overwrite with empty cells" />
          </div>
          <div className="border border-line rounded-md overflow-hidden">
            <table className="w-full text-[13px]">
              <thead className="bg-subtle text-xs text-fg-muted">
                <tr>
                  <th className="text-left font-medium px-3 py-2 w-1/4">Column in file</th>
                  <th className="text-left font-medium px-3 py-2 w-1/3">Sample values</th>
                  <th className="text-left font-medium px-3 py-2">Import into</th>
                </tr>
              </thead>
              <tbody>
                {prep.headers.map((h, i) => (
                  <tr key={h} className="border-t border-line">
                    <td className="px-3 py-1.5 font-medium">{h}</td>
                    <td className="px-3 py-1.5 text-fg-muted text-xs truncate max-w-0">{prep.sample.map((r) => r[i]).filter(Boolean).slice(0, 3).join(' · ')}</td>
                    <td className="px-3 py-1.5">
                      <Select className="w-full h-7" value={mapping[h] ?? '__ignore'} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}>
                        <option value="__ignore">— Don't import —</option>
                        <option value="__new_cf">+ Create custom column "{h}"</option>
                        {mapping[h]?.startsWith('attrname:') && <option value={mapping[h]}>Attribute {mapping[h].slice(9)} name</option>}
                        {mapping[h]?.startsWith('attrvalues:') && <option value={mapping[h]}>Attribute {mapping[h].slice(11)} values</option>}
                        {mapping[h]?.startsWith('vattr:') && !prep.targets.some((t) => t.value === mapping[h]) && <option value={mapping[h]}>Variation attribute: {mapping[h].slice(6)}</option>}
                        {groups.map((g) => (
                          <optgroup key={g} label={g}>
                            {prep.targets.filter((t) => t.group === g).map((t) => (
                              <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                          </optgroup>
                        ))}
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-fg-subtle">Rows with a <em>Parent SKU</em> are imported as variations of that product; columns named "Variation &lt;Attribute&gt;" become variation attribute values. Invalid values are kept and flagged, never dropped.</p>
        </div>
      )}
      {step === 'run' && (
        <div className="py-8 text-center space-y-3">
          <Spinner className="size-6 mx-auto" />
          <div>Importing… {job?.progress ? `${job.progress.done.toLocaleString()} / ${job.progress.total.toLocaleString()}` : ''}</div>
          {job?.progress && <Progress value={(job.progress.done / Math.max(1, job.progress.total)) * 100} className="max-w-sm mx-auto" tone="accent" />}
          <div className="text-xs text-fg-subtle">You can close this window; the import continues in the background.</div>
        </div>
      )}
      {step === 'done' && job && (
        <div className="space-y-3">
          {job.status === 'completed' ? (
            <div className="flex items-center gap-2 text-ok font-medium">
              <CheckCircle2 className="size-5" /> Import finished
            </div>
          ) : (
            <div className="text-danger font-medium">Import failed: {job.error}</div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[13px]">
            <Badge tone="green">{job.report.productsCreated ?? 0} products added</Badge>
            <Badge tone="blue">{job.report.productsUpdated ?? 0} products updated</Badge>
            <Badge tone="green">{job.report.variationsCreated ?? 0} variations added</Badge>
            <Badge tone="blue">{job.report.variationsUpdated ?? 0} variations updated</Badge>
          </div>
          {job.report.errors?.length > 0 && (
            <div className="rounded-md border border-danger/30 bg-danger-soft p-3 max-h-48 overflow-y-auto text-xs space-y-0.5">
              {job.report.errors.map((e: any, i: number) => (
                <div key={i}>{e.row > 0 ? `Row ${e.row}: ` : ''}{e.message}</div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1 text-xs text-fg-subtle">
            <Upload className="size-3" /> Validation runs automatically — check the Completion tab for anything missing.
          </div>
        </div>
      )}
    </Modal>
  );
}
