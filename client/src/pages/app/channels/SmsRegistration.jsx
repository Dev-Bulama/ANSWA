import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const STATUS = {
  draft: ['secondary', 'Draft'],
  submitted: ['warning', 'Submitted'],
  in_review: ['warning', 'With carriers'],
  approved: ['success', 'Approved'],
  rejected: ['danger', 'Rejected'],
  failed: ['danger', 'Failed'],
};
const USE_CASE_LABELS = {
  CUSTOMER_CARE: 'Customer care',
  MARKETING: 'Marketing',
  ACCOUNT_NOTIFICATION: 'Account notifications',
  DELIVERY_NOTIFICATION: 'Delivery notifications',
  '2FA': 'One-time passcodes',
  MIXED: 'Mixed',
  LOW_VOLUME: 'Low volume mixed',
};
const LABELS = {
  businessName: 'Legal business name',
  ein: 'EIN',
  website: 'Website',
  email: 'Email',
  'address.street': 'Street',
  'address.city': 'City',
  'address.region': 'State',
  'address.postalCode': 'ZIP',
  'contact.firstName': 'Contact first name',
  'contact.lastName': 'Contact last name',
  'contact.phone': 'Contact phone',
  description: 'Description (40+ characters)',
  sampleMessages: 'Two sample messages',
  'sampleMessages.optOut': 'A sample that mentions STOP',
  optInDescription: 'How customers opt in',
  phoneNumberSid: 'Toll-free number SID',
};

const EMPTY = {
  businessName: '',
  ein: '',
  businessType: 'PRIVATE_PROFIT',
  website: '',
  email: '',
  address: { street: '', city: '', region: '', postalCode: '', country: 'US' },
  contact: { firstName: '', lastName: '', email: '', phone: '' },
  useCase: 'CUSTOMER_CARE',
  description: '',
  sampleMessages: ['', ''],
  optInType: 'WEB_FORM',
  optInDescription: '',
  optInImageUrl: '',
  monthlyVolume: '1,000',
  phoneNumberSid: '',
};

export default function SmsRegistration({ channel, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['sms-registrations', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/sms-registrations`),
    refetchInterval: (query) =>
      query.state.data?.registrations.some((r) => r.status === 'submitted') ? 4000 : false,
  });
  const existing = q.data?.registrations.find((r) => r.channelId === channel.id) ?? null;
  const [kind, setKind] = useState('a2p_10dlc');
  const [data, setData] = useState(EMPTY);
  const [busy, setBusy] = useState(null);
  useEffect(() => {
    if (existing) {
      setKind(existing.kind);
      setData({
        ...EMPTY,
        ...existing.data,
        sampleMessages: [...existing.data.sampleMessages, '', ''].slice(
          0,
          Math.max(2, existing.data.sampleMessages.length),
        ),
      });
    }
  }, [existing?.id, existing?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading) return <Skeleton className="h-96" />;
  const locked = existing && !['draft', 'rejected', 'failed'].includes(existing.status);
  const disabled = !canManage || locked;
  const set = (path) => (e) => {
    const val = e.target.value;
    setData((d) => {
      const [a, b] = path.split('.');
      return b ? { ...d, [a]: { ...d[a], [b]: val } } : { ...d, [a]: val };
    });
  };
  const missing = new Set(existing?.missing ?? []);

  const save = async (submit) => {
    setBusy(submit ? 'submit' : 'save');
    const body = {
      kind,
      channelId: channel.id,
      data: { ...data, sampleMessages: data.sampleMessages.filter((s) => s.trim()) },
    };
    try {
      const r = existing
        ? await api.patch(`/w/${workspace.id}/sms-registrations/${existing.id}`, body)
        : await api.post(`/w/${workspace.id}/sms-registrations`, body);
      if (submit) {
        await api.post(`/w/${workspace.id}/sms-registrations/${r.registration.id}/submit`);
        toast.success('Submitted for carrier review');
      } else toast.success('Saved');
    } catch (err) {
      toast.error(
        err.message,
        err.details?.missing
          ? { description: `Missing: ${err.details.missing.map((m) => LABELS[m] ?? m).join(', ')}` }
          : undefined,
      );
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: key });
    }
  };

  const err = (name) => (existing && missing.has(name) ? 'Required' : undefined);

  return (
    <div className="space-y-4">
      <Alert variant="info" title="Only needed for US numbers">
        US carriers block unregistered business texting. Register your brand and use case once (A2P
        10DLC for local numbers, verification for toll-free). Reviews take from a few days to a few
        weeks.
      </Alert>
      {existing && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            <Badge variant={STATUS[existing.status][0]}>{STATUS[existing.status][1]}</Badge>
            <p className="min-w-0 flex-1 text-sm">
              {existing.statusDetail ?? (existing.status === 'draft' ? 'Not submitted yet.' : '')}
              {existing.submittedAt && (
                <span className="text-muted-foreground">
                  {' '}
                  · submitted {formatDate(existing.submittedAt)}
                </span>
              )}
            </p>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Business</CardTitle>
          <CardDescription>Must match your IRS records exactly.</CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={disabled} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <Field label="Registration type" className="sm:col-span-2">
              {(a) => (
                <Select {...a} value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="a2p_10dlc">A2P 10DLC (local 10-digit number)</option>
                  <option value="toll_free">Toll-free verification (8XX number)</option>
                </Select>
              )}
            </Field>
            <Field error={err('businessName')} label="Legal business name">
              {(a) => <Input {...a} value={data.businessName} onChange={set('businessName')} />}
            </Field>
            <Field label="Business type">
              {(a) => (
                <Select {...a} value={data.businessType} onChange={set('businessType')}>
                  <option value="PRIVATE_PROFIT">Private company</option>
                  <option value="PUBLIC_PROFIT">Public company</option>
                  <option value="NON_PROFIT">Non-profit</option>
                  <option value="SOLE_PROPRIETOR">Sole proprietor</option>
                  <option value="GOVERNMENT">Government</option>
                </Select>
              )}
            </Field>
            {kind === 'a2p_10dlc' && data.businessType !== 'SOLE_PROPRIETOR' && (
              <Field error={err('ein')} label="EIN (tax ID)">
                {(a) => (
                  <Input {...a} placeholder="12-3456789" value={data.ein} onChange={set('ein')} />
                )}
              </Field>
            )}
            {kind === 'toll_free' && (
              <Field
                error={err('phoneNumberSid')}
                label="Toll-free number SID"
                hint="Twilio Console → Phone numbers (starts with PN)"
              >
                {(a) => (
                  <Input {...a} value={data.phoneNumberSid} onChange={set('phoneNumberSid')} />
                )}
              </Field>
            )}
            <Field
              error={err('website')}
              label="Website"
              hint="Should show your business and how people opt in"
            >
              {(a) => (
                <Input
                  {...a}
                  type="url"
                  placeholder="https://"
                  value={data.website}
                  onChange={set('website')}
                />
              )}
            </Field>
            <Field error={err('email')} label="Email for updates">
              {(a) => <Input {...a} type="email" value={data.email} onChange={set('email')} />}
            </Field>
            <Field error={err('address.street')} label="Street address" className="sm:col-span-2">
              {(a) => <Input {...a} value={data.address.street} onChange={set('address.street')} />}
            </Field>
            <div className="grid grid-cols-3 gap-3 sm:col-span-2">
              <Field error={err('address.city')} label="City">
                {(a) => <Input {...a} value={data.address.city} onChange={set('address.city')} />}
              </Field>
              <Field error={err('address.region')} label="State">
                {(a) => (
                  <Input
                    {...a}
                    maxLength={60}
                    value={data.address.region}
                    onChange={set('address.region')}
                  />
                )}
              </Field>
              <Field error={err('address.postalCode')} label="ZIP">
                {(a) => (
                  <Input
                    {...a}
                    value={data.address.postalCode}
                    onChange={set('address.postalCode')}
                  />
                )}
              </Field>
            </div>
            <Field error={err('contact.firstName')} label="Contact first name">
              {(a) => (
                <Input {...a} value={data.contact.firstName} onChange={set('contact.firstName')} />
              )}
            </Field>
            <Field error={err('contact.lastName')} label="Contact last name">
              {(a) => (
                <Input {...a} value={data.contact.lastName} onChange={set('contact.lastName')} />
              )}
            </Field>
            <Field error={err('contact.phone')} label="Contact phone">
              {(a) => (
                <Input
                  {...a}
                  type="tel"
                  value={data.contact.phone}
                  onChange={set('contact.phone')}
                />
              )}
            </Field>
          </fieldset>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>How you’ll text customers</CardTitle>
          <CardDescription>
            Carriers reject vague descriptions. Say who you text, why, and how they agreed to it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={disabled} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <Field label="Use case">
              {(a) => (
                <Select {...a} value={data.useCase} onChange={set('useCase')}>
                  {Object.entries(USE_CASE_LABELS).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Messages per month">
              {(a) => (
                <Select {...a} value={data.monthlyVolume} onChange={set('monthlyVolume')}>
                  {['10', '100', '1,000', '10,000', '100,000', '250,000'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              error={err('description')}
              label="What the messages are for"
              className="sm:col-span-2"
            >
              {(a) => (
                <Textarea
                  {...a}
                  rows={3}
                  value={data.description}
                  onChange={set('description')}
                  placeholder="Order confirmations, delivery updates and replies to customers who text our store number."
                />
              )}
            </Field>
            {data.sampleMessages.map((m, i) => (
              <Field
                key={i}
                error={
                  i === 0 ? undefined : (err('sampleMessages') ?? err('sampleMessages.optOut'))
                }
                label={`Sample message ${i + 1}`}
                className="sm:col-span-2"
                hint={i === 1 ? 'Include “Reply STOP to opt out”.' : undefined}
              >
                {(a) => (
                  <Input
                    {...a}
                    maxLength={320}
                    value={m}
                    onChange={(e) =>
                      setData((d) => ({
                        ...d,
                        sampleMessages: d.sampleMessages.map((x, j) =>
                          j === i ? e.target.value : x,
                        ),
                      }))
                    }
                  />
                )}
              </Field>
            ))}
            <Field label="Opt-in method">
              {(a) => (
                <Select {...a} value={data.optInType} onChange={set('optInType')}>
                  <option value="WEB_FORM">Website form / checkout</option>
                  <option value="VIA_TEXT">Customer texts us first</option>
                  <option value="VERBAL">Verbal (in person / phone)</option>
                  <option value="PAPER_FORM">Paper form</option>
                  <option value="MOBILE_QR_CODE">QR code</option>
                </Select>
              )}
            </Field>
            <Field label="Opt-in screenshot URL" optional>
              {(a) => (
                <Input
                  {...a}
                  type="url"
                  value={data.optInImageUrl}
                  onChange={set('optInImageUrl')}
                />
              )}
            </Field>
            <Field
              error={err('optInDescription')}
              label="How customers agree to texts"
              className="sm:col-span-2"
            >
              {(a) => (
                <Textarea
                  {...a}
                  rows={2}
                  value={data.optInDescription}
                  onChange={set('optInDescription')}
                />
              )}
            </Field>
          </fieldset>
        </CardContent>
      </Card>
      {canManage && !locked && (
        <div className={cn('flex flex-wrap justify-end gap-2')}>
          <Button variant="outline" onClick={() => save(false)} loading={busy === 'save'}>
            Save draft
          </Button>
          <Button onClick={() => save(true)} loading={busy === 'submit'}>
            Submit for review
          </Button>
        </div>
      )}
    </div>
  );
}
