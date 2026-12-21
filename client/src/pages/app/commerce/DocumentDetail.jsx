import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileDown,
  Plus,
  Receipt,
  Send,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { copyText } from '@/pages/app/channels/common';
import { DocStatus, toMajorInput, toMinor } from './common';

const blankLine = () => ({ name: '', description: '', qty: '1', unitPrice: '', taxRate: '' });

/** Server document → editable form strings. */
function toForm(d) {
  return {
    customer: {
      name: d.customer.name ?? '',
      email: d.customer.email ?? '',
      phone: d.customer.phone ?? '',
      address: d.customer.address ?? '',
    },
    title: d.title ?? '',
    currency: d.currency,
    issueDate: d.issueDate ?? '',
    dueDate: d.dueDate ?? '',
    validUntil: d.validUntil ?? '',
    lines: d.lines.length
      ? d.lines.map((l) => ({
          name: l.name,
          description: l.description ?? '',
          qty: String(l.qty),
          unitPrice: toMajorInput(l.unitPrice),
          taxRate: l.taxRate ? String(l.taxRate) : '',
        }))
      : [blankLine()],
    discount: d.discount ? toMajorInput(d.discount) : '',
    notes: d.notes ?? '',
    terms: d.terms ?? '',
    requireSignature: d.requireSignature,
  };
}

/** Form → API body (money in minor units). Empty lines are dropped. */
function toBody(f) {
  return {
    customer: f.customer,
    title: f.title,
    currency: f.currency,
    issueDate: f.issueDate || undefined,
    dueDate: f.dueDate || null,
    validUntil: f.validUntil || null,
    lines: f.lines
      .filter((l) => l.name.trim())
      .map((l) => ({
        name: l.name.trim(),
        description: l.description.trim() || undefined,
        qty: Number(l.qty) || 1,
        unitPrice: toMinor(l.unitPrice),
        taxRate: l.taxRate ? Number(l.taxRate) : undefined,
      })),
    discount: toMinor(f.discount),
    notes: f.notes,
    terms: f.terms,
    requireSignature: f.requireSignature,
  };
}

/** Same rounding as the server's totalsOf (per-line tax). */
function previewTotals(f) {
  let subtotal = 0;
  let tax = 0;
  for (const l of f.lines) {
    if (!l.name.trim()) continue;
    const amount = Math.round((Number(l.qty) || 0) * toMinor(l.unitPrice));
    subtotal += amount;
    tax += Math.round((amount * (Number(l.taxRate) || 0)) / 100);
  }
  const discount = Math.min(toMinor(f.discount), subtotal);
  return { subtotal, tax, discount, total: Math.max(0, subtotal - discount + tax) };
}

export default function DocumentDetail() {
  const { docId } = useParams();
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const key = ['document', workspace.id, docId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/documents/${docId}`),
  });
  const [form, setForm] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [payOpen, setPayOpen] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const d = q.data?.document;

  useEffect(() => {
    if (d && !dirty) setForm(toForm(d));
  }, [d, dirty]);

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!d || !form) return <Skeleton className="h-96 w-full" />;

  const label = d.kind === 'quote' ? 'quote' : 'invoice';
  const locked =
    !canManage ||
    ['paid', 'void'].includes(d.rawStatus) ||
    (d.kind === 'quote' && d.rawStatus === 'accepted');
  const set = (patch) => {
    setForm((f) => ({ ...f, ...patch }));
    setDirty(true);
  };
  const setCustomer = (patch) => set({ customer: { ...form.customer, ...patch } });
  const setLine = (i, patch) =>
    set({ lines: form.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const totals = previewTotals(form);
  const money = (n) => formatMoney(n, form.currency);
  const refresh = (r) => {
    if (r?.document) qc.setQueryData(key, (old) => ({ ...old, document: r.document }));
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['documents', workspace.id] });
  };
  const run = async (name, fn) => {
    setBusy(name);
    try {
      return (await fn()) ?? true;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setBusy('');
    }
  };
  const save = async () => {
    const r = await run('save', () =>
      api.patch(`/w/${workspace.id}/documents/${d.id}`, toBody(form)),
    );
    if (!r) return false;
    setDirty(false);
    refresh(r);
    toast.success(d.signedAt ? 'Saved. The customer needs to sign again.' : 'Saved');
    return true;
  };
  const send = async () => {
    if (dirty && !(await save())) return;
    const r = await run('send', () => api.post(`/w/${workspace.id}/documents/${d.id}/send`, {}));
    if (!r) return;
    refresh(r);
    const how = [r.sent.email && 'email', r.sent.chat && 'chat'].filter(Boolean).join(' and ');
    toast.success(`Sent by ${how}`);
  };
  const action = async (path, msg) => {
    const r = await run(path, () => api.post(`/w/${workspace.id}/documents/${d.id}/${path}`));
    if (!r) return;
    if (path === 'convert') {
      toast.success('Invoice created from the quote');
      navigate(wsPath(workspace, `orders/documents/${r.document.id}`));
      return;
    }
    refresh(r);
    toast.success(msg);
  };
  const remove = async () => {
    const r = await run('delete', () => api.del(`/w/${workspace.id}/documents/${d.id}`));
    if (r === null) return;
    qc.invalidateQueries({ queryKey: ['documents', workspace.id] });
    toast.success('Draft deleted');
    navigate(wsPath(workspace, 'orders/documents'));
  };
  const canSend = canManage && !['paid', 'void'].includes(d.rawStatus);
  const unpaidInvoice = d.kind === 'invoice' && !['paid', 'void', 'draft'].includes(d.rawStatus);
  const canConvert =
    canManage &&
    d.kind === 'quote' &&
    !d.convertedTo &&
    !['void', 'declined'].includes(d.rawStatus);

  return (
    <div>
      <Link
        to={wsPath(workspace, 'orders/documents')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Quotes & invoices
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {d.kind === 'quote' ? 'Quote' : 'Invoice'} {d.number} <DocStatus status={d.status} />
          </span>
        }
        description={
          d.kind === 'quote'
            ? 'The customer opens the link to read, sign and accept it.'
            : 'The customer opens the link to view it and pay by card or bank transfer.'
        }
        actions={
          <>
            {canSend && (
              <Button disabled={!!busy} onClick={send}>
                <Send className="size-4" />{' '}
                {d.sentAt ? (d.kind === 'invoice' ? 'Send reminder' : 'Send again') : 'Send'}
              </Button>
            )}
            <Button variant="outline" onClick={() => copyText(d.url, 'Link copied')}>
              <Copy className="size-4" /> Copy link
            </Button>
            <a
              className={buttonVariants({ variant: 'outline' })}
              href={`/api/w/${workspace.id}/documents/${d.id}/pdf`}
              target="_blank"
              rel="noreferrer"
            >
              <FileDown className="size-4" /> PDF
            </a>
          </>
        }
      />

      {d.status === 'overdue' && (
        <Alert variant="warning" className="mb-4" title="Overdue">
          This invoice was due on {formatDate(d.dueDate)}. We send the customer a polite reminder
          every 3 days (up to 3 times) unless you turn reminders off.
        </Alert>
      )}
      {d.convertedTo && (
        <Alert className="mb-4" title="Turned into an invoice">
          This quote became{' '}
          <Link
            className="font-medium underline"
            to={wsPath(workspace, `orders/documents/${d.convertedTo.id}`)}
          >
            invoice {d.convertedTo.number}
          </Link>
          .
        </Alert>
      )}
      {d.convertedFrom && (
        <Alert className="mb-4" title="From a quote">
          Made from{' '}
          <Link
            className="font-medium underline"
            to={wsPath(workspace, `orders/documents/${d.convertedFrom.id}`)}
          >
            quote {d.convertedFrom.number}
          </Link>
          .
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={locked} className="grid min-w-0 gap-3 sm:grid-cols-2">
                <Field label="Name">
                  {(p) => (
                    <Input
                      {...p}
                      value={form.customer.name}
                      onChange={(e) => setCustomer({ name: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Email" optional>
                  {(p) => (
                    <Input
                      {...p}
                      type="email"
                      value={form.customer.email}
                      onChange={(e) => setCustomer({ email: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Phone" optional hint="Used to send it in chat (WhatsApp, SMS…)">
                  {(p) => (
                    <Input
                      {...p}
                      value={form.customer.phone}
                      onChange={(e) => setCustomer({ phone: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Address" optional>
                  {(p) => (
                    <Input
                      {...p}
                      value={form.customer.address}
                      onChange={(e) => setCustomer({ address: e.target.value })}
                    />
                  )}
                </Field>
              </fieldset>
              {d.contactId && (
                <Link
                  className="mt-2 inline-flex items-center gap-1 text-sm text-primary hover:underline"
                  to={wsPath(workspace, `contacts/${d.contactId}`)}
                >
                  Open contact <ExternalLink className="size-3.5" />
                </Link>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={locked} className="min-w-0 space-y-3">
                <div className="grid min-w-0 gap-3 sm:grid-cols-4">
                  <Field label="Title" optional className="sm:col-span-2">
                    {(p) => (
                      <Input
                        {...p}
                        placeholder={d.kind === 'quote' ? 'Kitchen renovation' : 'March services'}
                        value={form.title}
                        onChange={(e) => set({ title: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Date">
                    {(p) => (
                      <Input
                        {...p}
                        type="date"
                        value={form.issueDate}
                        onChange={(e) => set({ issueDate: e.target.value })}
                      />
                    )}
                  </Field>
                  {d.kind === 'invoice' ? (
                    <Field label="Due" optional>
                      {(p) => (
                        <Input
                          {...p}
                          type="date"
                          value={form.dueDate}
                          onChange={(e) => set({ dueDate: e.target.value })}
                        />
                      )}
                    </Field>
                  ) : (
                    <Field label="Valid until" optional>
                      {(p) => (
                        <Input
                          {...p}
                          type="date"
                          value={form.validUntil}
                          onChange={(e) => set({ validUntil: e.target.value })}
                        />
                      )}
                    </Field>
                  )}
                </div>
                {form.lines.map((l, i) => (
                  <div
                    key={i}
                    className="grid min-w-0 grid-cols-6 gap-2 rounded-lg border border-border p-3 sm:grid-cols-12"
                  >
                    <Field label="Item" className="col-span-6 sm:col-span-5">
                      {(p) => (
                        <Input
                          {...p}
                          value={l.name}
                          onChange={(e) => setLine(i, { name: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Qty" className="col-span-2 sm:col-span-2">
                      {(p) => (
                        <Input
                          {...p}
                          inputMode="decimal"
                          value={l.qty}
                          onChange={(e) => setLine(i, { qty: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Price" className="col-span-2 sm:col-span-2">
                      {(p) => (
                        <Input
                          {...p}
                          inputMode="decimal"
                          value={l.unitPrice}
                          onChange={(e) => setLine(i, { unitPrice: e.target.value })}
                        />
                      )}
                    </Field>
                    <Field label="Tax %" className="col-span-2 sm:col-span-2">
                      {(p) => (
                        <Input
                          {...p}
                          inputMode="decimal"
                          value={l.taxRate}
                          onChange={(e) => setLine(i, { taxRate: e.target.value })}
                        />
                      )}
                    </Field>
                    <div className="col-span-6 flex items-end justify-end sm:col-span-1">
                      {!locked && form.lines.length > 1 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Remove ${l.name || 'line'}`}
                          onClick={() => set({ lines: form.lines.filter((_, j) => j !== i) })}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                    <Field label="Description" optional className="col-span-6 sm:col-span-12">
                      {(p) => (
                        <Input
                          {...p}
                          value={l.description}
                          onChange={(e) => setLine(i, { description: e.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                ))}
                {!locked && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => set({ lines: [...form.lines, blankLine()] })}
                  >
                    <Plus className="size-4" /> Add item
                  </Button>
                )}
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <Field label={`Discount (${form.currency})`} optional>
                    {(p) => (
                      <Input
                        {...p}
                        inputMode="decimal"
                        value={form.discount}
                        onChange={(e) => set({ discount: e.target.value })}
                      />
                    )}
                  </Field>
                  <div className="self-end rounded-lg bg-muted/50 p-3 text-sm">
                    <Row label="Subtotal" value={money(totals.subtotal)} />
                    {totals.discount > 0 && (
                      <Row label="Discount" value={`− ${money(totals.discount)}`} />
                    )}
                    {totals.tax > 0 && <Row label="Tax" value={money(totals.tax)} />}
                    <Row label="Total" value={money(totals.total)} strong />
                  </div>
                </div>
              </fieldset>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notes and terms</CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={locked} className="min-w-0 space-y-3">
                <Field label="Note to the customer" optional>
                  {(p) => (
                    <Textarea
                      {...p}
                      rows={2}
                      value={form.notes}
                      onChange={(e) => set({ notes: e.target.value })}
                    />
                  )}
                </Field>
                <Field
                  label="Terms"
                  optional
                  hint="Payment terms, delivery times, warranty. Set default terms on the Quotes & invoices list."
                >
                  {(p) => (
                    <Textarea
                      {...p}
                      rows={4}
                      value={form.terms}
                      onChange={(e) => set({ terms: e.target.value })}
                    />
                  )}
                </Field>
                <Switch
                  checked={form.requireSignature}
                  onChange={(v) => set({ requireSignature: v })}
                  label={
                    d.kind === 'quote' ? 'Customer signs to accept' : 'Customer signs before paying'
                  }
                />
              </fieldset>
              {!locked && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button disabled={!dirty || !!busy} onClick={save}>
                    Save
                  </Button>
                  {dirty && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setDirty(false);
                        setForm(toForm(d));
                      }}
                    >
                      Undo changes
                    </Button>
                  )}
                </div>
              )}
              {locked && canManage && (
                <p className="mt-4 text-sm text-muted-foreground">
                  {d.rawStatus === 'paid'
                    ? 'Paid invoices can’t be changed.'
                    : d.rawStatus === 'void'
                      ? 'This document was cancelled.'
                      : 'This quote was accepted. Turn it into an invoice to bill the customer.'}
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{d.kind === 'quote' ? 'Quote' : 'Payment'}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Row label="Total" value={formatMoney(d.total, d.currency)} strong />
              {d.kind === 'invoice' && (
                <>
                  <Row label="Paid" value={formatMoney(d.amountPaid, d.currency)} />
                  <Row label="Balance" value={formatMoney(d.balance, d.currency)} />
                </>
              )}
              {d.paidNote && <p className="pt-1 text-muted-foreground">{d.paidNote}</p>}
              <div className="flex flex-wrap gap-2 pt-3">
                {canManage && unpaidInvoice && (
                  <Button size="sm" variant="outline" onClick={() => setPayOpen(true)}>
                    <Receipt className="size-4" /> Record payment
                  </Button>
                )}
                {canConvert && (
                  <Button
                    size="sm"
                    disabled={!!busy}
                    variant={d.rawStatus === 'accepted' ? 'default' : 'outline'}
                    onClick={() => action('convert')}
                  >
                    Turn into invoice
                  </Button>
                )}
                {canManage && d.rawStatus === 'draft' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => action('mark-sent', 'Marked as sent')}
                  >
                    Mark as sent
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {d.requireSignature && (
            <Card>
              <CardHeader>
                <CardTitle>Signature</CardTitle>
              </CardHeader>
              <CardContent className="text-sm">
                {d.signedAt ? (
                  <div className="space-y-1">
                    <p className="flex items-center gap-1.5 font-medium">
                      <CheckCircle2 className="size-4 text-success" /> Signed by {d.signerName}
                    </p>
                    <p className="text-muted-foreground">
                      {formatDate(d.signedAt, { time: true })}
                    </p>
                    {d.signatureValid === false && (
                      <p className="text-danger">
                        The document changed after it was signed. Ask the customer to sign again.
                      </p>
                    )}
                    <p className="text-muted-foreground">
                      The signature, name, time and a fingerprint of the {label} are on the PDF.
                    </p>
                  </div>
                ) : (
                  <p className="text-muted-foreground">Not signed yet.</p>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Activity</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2 text-sm">
                <Event when={d.createdAt} text="Created" />
                <Event when={d.sentAt} text="Sent to the customer" />
                <Event when={d.viewedAt} text="Opened by the customer" />
                <Event when={d.signedAt} text={`Signed by ${d.signerName}`} />
                <Event when={d.acceptedAt} text="Accepted" />
                <Event
                  when={d.declinedAt}
                  text={`Declined${d.declineReason ? `: “${d.declineReason}”` : ''}`}
                />
                {(q.data.payments ?? [])
                  .filter((p) => p.status === 'succeeded')
                  .map((p) => (
                    <Event
                      key={p.id}
                      when={p.createdAt}
                      text={`Paid ${formatMoney(p.amount, p.currency)} (${p.provider})`}
                    />
                  ))}
                <Event when={d.paidAt} text="Fully paid" />
              </ul>
            </CardContent>
          </Card>

          {canManage && d.rawStatus === 'draft' && (
            <Button variant="ghost" className="text-danger" onClick={() => setConfirm('delete')}>
              <Trash2 className="size-4" /> Delete draft
            </Button>
          )}
          {canManage && !['draft', 'paid', 'void'].includes(d.rawStatus) && (
            <Button variant="ghost" className="text-danger" onClick={() => setConfirm('void')}>
              <Ban className="size-4" /> Cancel this {label}
            </Button>
          )}
        </div>
      </div>

      <PaymentDialog
        open={payOpen}
        onClose={() => setPayOpen(false)}
        doc={d}
        onDone={(r) => {
          setPayOpen(false);
          refresh(r);
        }}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        title="Delete this draft?"
        description="It hasn’t been sent, so nobody else has seen it."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          setConfirm(null);
          remove();
        }}
      />
      <ConfirmDialog
        open={confirm === 'void'}
        onClose={() => setConfirm(null)}
        title={`Cancel ${d.number}?`}
        description="The link stops working for payment and signing. You keep the record."
        confirmLabel="Cancel it"
        destructive
        onConfirm={() => {
          setConfirm(null);
          action('void', 'Cancelled');
        }}
      />
    </div>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Event({ when, text }) {
  if (!when) return null;
  return (
    <li className="flex justify-between gap-3">
      <span className="min-w-0">{text}</span>
      <span className="shrink-0 text-muted-foreground">{formatDate(when, { time: true })}</span>
    </li>
  );
}

function PaymentDialog({ open, onClose, doc, onDone }) {
  const { workspace } = useWorkspace();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setAmount(toMajorInput(doc.balance));
      setNote('');
    }
  }, [open, doc.balance]);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/documents/${doc.id}/payment`, {
        amount: toMinor(amount),
        note: note.trim() || undefined,
      });
      toast.success('Payment recorded');
      onDone(r);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Record a payment"
      description="For money you received another way: cash, POS or a transfer you already confirmed."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !toMinor(amount)} onClick={submit}>
            Record
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={`Amount (${doc.currency})`}>
          {(p) => (
            <Input
              {...p}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </Field>
        <Field label="Note" optional>
          {(p) => (
            <Input
              {...p}
              placeholder="Cash at the shop"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
