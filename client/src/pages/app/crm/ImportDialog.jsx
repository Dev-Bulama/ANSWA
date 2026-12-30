import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, CheckCircle2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { Table, THead, TBody, TR, TH, TD } from '@/components/ui/table';

const LABELS = {
  name: 'Full name',
  first_name: 'First name',
  last_name: 'Last name',
  email: 'Email',
  phone: 'Phone',
  company: 'Company',
  city: 'City',
  country: 'Country (2 letters)',
  lifecycle: 'Stage',
  tags: 'Tags (comma separated)',
  ignore: 'Don’t import',
};

export function ImportDialog({ open, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const fileRef = useRef(null);
  const [csv, setCsv] = useState(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [mapping, setMapping] = useState({});
  const [updateExisting, setUpdateExisting] = useState(true);
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError(null);
    if (f.size > 5 * 1024 * 1024) return setError('Files must be under 5 MB.');
    const text = await f.text();
    setBusy(true);
    try {
      const pv = await api(`/w/${workspace.id}/contacts/import/preview`, {
        method: 'POST',
        body: text,
        raw: true,
        headers: { 'Content-Type': 'text/csv' },
      });
      setCsv(text);
      setFileName(f.name);
      setPreview(pv);
      setMapping(pv.mapping);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post(`/w/${workspace.id}/contacts/import`, {
        csv,
        mapping,
        updateExisting,
        consent,
      });
      setResult(r);
      qc.invalidateQueries({ queryKey: ['contacts', workspace.id] });
      qc.invalidateQueries({ queryKey: ['tags', workspace.id] });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const label = (t) =>
    LABELS[t] ??
    (t.startsWith('custom:')
      ? (preview?.fields.find((f) => `custom:${f.key}` === t)?.label ?? t.slice(7))
      : t);
  const mapsSomething = Object.values(mapping).some((t) =>
    ['name', 'first_name', 'email', 'phone'].includes(t),
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Import contacts"
      description="Upload a CSV from Excel, Google Sheets or your phone’s contacts. We skip duplicates by phone and email."
      footer={
        result ? (
          <Button onClick={onClose}>Done</Button>
        ) : preview ? (
          <>
            <Button
              variant="outline"
              onClick={() => {
                setPreview(null);
                setCsv(null);
              }}
            >
              Choose another file
            </Button>
            <Button onClick={run} loading={busy} disabled={!mapsSomething}>
              Import {preview.total.toLocaleString()} rows
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
        )
      }
    >
      {error && <Alert variant="danger" title={error} className="mb-4" />}
      {result ? (
        <div className="space-y-3">
          <Alert variant="success" title="Import finished">
            {result.created} added · {result.updated} updated · {result.skipped} skipped
            {result.consented ? ` · ${result.consented} can now get marketing messages` : ''}
          </Alert>
          {result.errors.length > 0 && (
            <ul className="max-h-48 overflow-y-auto rounded-lg border border-border p-3 text-sm">
              {result.errors.slice(0, 50).map((e) => (
                <li key={e.row}>
                  Row {e.row}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : !preview ? (
        <div className="rounded-xl border-2 border-dashed border-border p-8 text-center">
          <FileSpreadsheet className="mx-auto size-10 text-muted-foreground" aria-hidden />
          <p className="mt-3 font-medium">Choose a CSV file</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Up to 5,000 contacts. The first row should be column names (Name, Phone, Email…).
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            onChange={pick}
            aria-label="CSV file"
          />
          <Button className="mt-4" onClick={() => fileRef.current?.click()} loading={busy}>
            Choose file
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm">
            <CheckCircle2 className="size-4 text-success" /> {fileName}:{' '}
            {preview.total.toLocaleString()} rows. Match your columns:
          </p>
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH>Your column</TH>
                  <TH>Example</TH>
                  <TH>Import as</TH>
                </TR>
              </THead>
              <TBody>
                {preview.headers.map((h) => (
                  <TR key={h}>
                    <TD className="font-medium">{h}</TD>
                    <TD className="max-w-48 truncate text-sm text-muted-foreground">
                      {preview.sample.map((r) => r[h]).find(Boolean) ?? ''}
                    </TD>
                    <TD>
                      <Select
                        aria-label={`Import ${h} as`}
                        value={mapping[h]}
                        onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}
                        className="h-8 min-w-40 text-sm"
                      >
                        {preview.targets.map((t) => (
                          <option key={t} value={t}>
                            {label(t)}
                          </option>
                        ))}
                      </Select>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          {!mapsSomething && (
            <Alert variant="warning" title="Map at least a name, email or phone column." />
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-primary)]"
              checked={updateExisting}
              onChange={(e) => setUpdateExisting(e.target.checked)}
            />
            Fill in missing details on contacts we already have
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--color-primary)]"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              Everyone in this file agreed to get marketing messages from us{' '}
              <span className="text-muted-foreground">
                (needed to send them broadcasts and emails; anyone who already said no stays opted
                out)
              </span>
            </span>
          </label>
        </div>
      )}
    </Dialog>
  );
}
