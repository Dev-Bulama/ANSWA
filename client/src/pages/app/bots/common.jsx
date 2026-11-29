import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileText,
  Globe,
  Link2,
  Loader2,
  Package,
  PlaySquare,
  Type,
  HardDrive,
  BookOpen,
} from 'lucide-react';
import { getSocket } from '@/lib/socket';
import { Badge } from '@/components/ui/misc';
import { Select } from '@/components/ui/form';

export const SOURCE_ICONS = {
  url: Link2,
  sitemap: Globe,
  crawl: Globe,
  file: FileText,
  text: Type,
  catalog: Package,
  youtube: PlaySquare,
  gdrive: HardDrive,
  notion: BookOpen,
};

export function SourceStatus({ source }) {
  if (source.status === 'ready') {
    return source.error ? (
      <Badge variant="warning" title={source.error}>
        <AlertCircle className="size-3" /> Ready (with warning)
      </Badge>
    ) : (
      <Badge variant="success">
        <CheckCircle2 className="size-3" /> Ready
      </Badge>
    );
  }
  if (source.status === 'failed')
    return (
      <Badge variant="danger" title={source.error ?? ''}>
        <AlertCircle className="size-3" /> Failed
      </Badge>
    );
  if (source.status === 'queued')
    return (
      <Badge variant="secondary">
        <Clock className="size-3" /> Queued
      </Badge>
    );
  const p = source.progress;
  return (
    <Badge>
      <Loader2 className="size-3 animate-spin" />
      {p?.step === 'embedding' ? 'Indexing' : p?.total ? `Reading ${p.done}/${p.total}` : 'Reading'}
    </Badge>
  );
}

/** Live source updates from the server (falls back to polling in the caller). */
export function useKbRealtime(wsId, botId) {
  const qc = useQueryClient();
  useEffect(() => {
    const s = getSocket();
    const onSource = () => {
      qc.invalidateQueries({ queryKey: ['sources', wsId, botId] });
      qc.invalidateQueries({ queryKey: ['bot', wsId, botId] });
    };
    const onFaqs = () => qc.invalidateQueries({ queryKey: ['qa', wsId, botId] });
    s.on('kb:source', onSource);
    s.on('kb:faqs', onFaqs);
    return () => {
      s.off('kb:source', onSource);
      s.off('kb:faqs', onFaqs);
    };
  }, [qc, wsId, botId]);
}

/** Model picker grouped by provider (only models the plan allows). */
export function ModelSelect({ models, value, onChange, allowNone, id, ...rest }) {
  const groups = { anthropic: 'Anthropic (Claude)', openai: 'OpenAI' };
  return (
    <Select
      id={id}
      value={value ? `${value.provider}:${value.model}` : ''}
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return onChange(null);
        const [provider, ...rest2] = v.split(':');
        onChange({ provider, model: rest2.join(':') });
      }}
      {...rest}
    >
      {allowNone && <option value="">None</option>}
      {Object.entries(groups).map(([p, label]) => {
        const list = models.filter((m) => m.provider === p);
        if (!list.length) return null;
        return (
          <optgroup key={p} label={label}>
            {list.map((m) => (
              <option key={m.id} value={`${m.provider}:${m.id}`}>
                {m.label}
              </option>
            ))}
          </optgroup>
        );
      })}
    </Select>
  );
}

export const modelLabel = (models, id) => models?.find((m) => m.id === id)?.label ?? id;
