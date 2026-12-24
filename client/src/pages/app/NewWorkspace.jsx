import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useMe } from '@/hooks/useSession';
import { AuthLayout, AuthLink } from '@/components/layout/AuthLayout';
import { Field, Input, Select } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/misc';

export default function NewWorkspace() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const { data: meta } = useQuery({
    queryKey: ['ws-meta'],
    queryFn: () => api.get('/workspaces/meta'),
    staleTime: Infinity,
  });
  const form = useForm(
    { name: '', industry: '', country: 'NG' },
    (v) => api.post('/workspaces', { ...v, industry: v.industry || undefined }),
    {
      onSuccess: async (r) => {
        await qc.invalidateQueries({ queryKey: ['me'] });
        navigate(`/app/w/${r.workspace.id}`);
      },
    },
  );
  const back = me?.workspaces?.[0];
  return (
    <AuthLayout
      title="Add a business"
      subtitle="Each workspace has its own AI assistant, channels, team and billing."
      footer={back && <AuthLink to={`/app/w/${back.id}`}>Back to {back.name}</AuthLink>}
    >
      <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
        {form.formError && <Alert variant="danger" title={form.formError.message} />}
        <Field label="Business name" error={form.errors.name}>
          {(a) => <Input {...a} {...form.bind('name')} autoFocus />}
        </Field>
        <Field label="Industry" error={form.errors.industry} optional>
          {(a) => (
            <Select {...a} {...form.bind('industry')}>
              <option value="">Choose…</option>
              {(meta?.industries ?? []).map((i) => (
                <option key={i} value={i}>
                  {meta?.industryLabels?.[i] ?? titleCase(i.replace(/_/g, ' '))}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Country" error={form.errors.country}>
          {(a) => (
            <Select {...a} {...form.bind('country')}>
              {(meta?.countries ?? []).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" className="w-full" loading={form.submitting}>
          Create workspace
        </Button>
      </form>
    </AuthLayout>
  );
}
