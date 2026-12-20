/**
 * Artist promos (D-172): only shown to artists and music producers. Upload a song; the browser finds its
 * strongest part (the loudest, most sustained stretch, usually the chorus), lets the artist move it, and
 * uploads that part as a short MP3. The Growth Agent's emails link to a public page where churches, event
 * venues and organisers play the preview and can download it.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Music2, Pause, Play, Star, Trash2, Upload } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Mono samples of a decoded song. */
function monoOf(buffer) {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return out;
}

/**
 * Loudness every half second, and the `length`-second stretch with the highest average loudness (skipping
 * the intro and the fade-out), which is usually the chorus or the hook.
 */
export function analyse(buffer, length = 30) {
  const mono = monoOf(buffer);
  const hop = Math.floor(buffer.sampleRate / 2);
  const rms = [];
  for (let i = 0; i < mono.length; i += hop) {
    let sum = 0;
    const end = Math.min(mono.length, i + hop);
    for (let j = i; j < end; j++) sum += mono[j] * mono[j];
    rms.push(Math.sqrt(sum / Math.max(1, end - i)));
  }
  const duration = buffer.duration;
  const win = Math.min(rms.length, Math.round(length * 2));
  let best = 0;
  if (duration > length + 4) {
    const from = Math.floor(rms.length * 0.08);
    const to = Math.max(from, rms.length - win - Math.floor(rms.length * 0.03));
    let sum = 0;
    for (let i = from; i < from + win; i++) sum += rms[i] ?? 0;
    let top = sum;
    best = from;
    for (let s = from + 1; s <= to; s++) {
      sum += (rms[s + win - 1] ?? 0) - (rms[s - 1] ?? 0);
      if (sum > top) {
        top = sum;
        best = s;
      }
    }
  }
  // 96 bars for the picture.
  const bars = Array.from({ length: 96 }, (_, b) => {
    const a = Math.floor((b * rms.length) / 96);
    const z = Math.max(a + 1, Math.floor(((b + 1) * rms.length) / 96));
    return Math.max(...rms.slice(a, z));
  });
  const peak = Math.max(...bars, 0.0001);
  return {
    duration,
    start: Math.round(best / 2),
    bars: bars.map((v) => v / peak),
  };
}

/** Encode `length` seconds from `start` as a mono MP3 with short fades. */
async function encodeClip(buffer, start, length) {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const rate = buffer.sampleRate;
  const mono = monoOf(buffer);
  const a = Math.floor(start * rate);
  const z = Math.min(mono.length, a + Math.floor(length * rate));
  const n = z - a;
  const pcm = new Int16Array(n);
  const fadeIn = Math.floor(0.4 * rate);
  const fadeOut = Math.floor(1.5 * rate);
  for (let i = 0; i < n; i++) {
    let v = mono[a + i];
    if (i < fadeIn) v *= i / fadeIn;
    if (n - i < fadeOut) v *= (n - i) / fadeOut;
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  const enc = new Mp3Encoder(1, rate, 128);
  const parts = [];
  for (let i = 0; i < n; i += 1152) {
    const chunk = enc.encodeBuffer(pcm.subarray(i, i + 1152));
    if (chunk.length) parts.push(new Uint8Array(chunk));
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  return new Blob(parts, { type: 'audio/mpeg' });
}

export default function Music({ base }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'tracks'],
    queryFn: () => api.get(`${base}/tracks`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['growth', workspace.id, 'tracks'] });
  const feature = useMutation({
    mutationFn: (id) => api.patch(`${base}/tracks/${id}`, { featured: true }),
    onSuccess: () => {
      toast.success('Your emails now link to this song');
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id) => api.delete(`${base}/tracks/${id}`),
    onSuccess: () => {
      toast.success('Song deleted');
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const downloads = useMutation({
    mutationFn: ({ id, value }) => api.patch(`${base}/tracks/${id}`, { downloads: value }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  const { tracks, max } = q.data;
  return (
    <div className="space-y-4">
      <Alert>
        Upload a song and we pick its strongest 30 seconds (usually the chorus); you can move it.
        Your Growth Agent then writes to churches, event venues and planners, concert and conference
        organisers, and every email has a button that opens a page where they can play the preview,
        download it and book you. Email apps can’t play music inside an email, so the button opens
        the player.
      </Alert>
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>Your songs</CardTitle>
            <CardDescription>
              {tracks.length} of {max}. The starred song is the one your emails link to.
            </CardDescription>
          </div>
          <Button
            className="shrink-0"
            onClick={() => setAdding(true)}
            disabled={tracks.length >= max}
          >
            <Upload className="h-4 w-4" /> Add a song
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {!tracks.length ? (
            <EmptyState
              icon={Music2}
              title="No songs yet"
              description="Add your best song. Organisers decide in seconds, so lead with the one that shows your sound."
            />
          ) : (
            tracks.map((t) => (
              <div
                key={t.id}
                className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium">
                    <span className="truncate">{t.title}</span>
                    {t.featured && <Badge variant="success">In emails</Badge>}
                    {!t.hasPreview && <Badge variant="warning">No preview</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {[t.artist, t.genre].filter(Boolean).join(' · ')}
                    {t.previewStartS != null &&
                      ` · preview ${fmt(t.previewStartS)}–${fmt(t.previewStartS + (t.previewLengthS ?? 30))}`}
                    {` · ${t.plays} plays · ${t.downloadCount} downloads`}
                  </p>
                  {t.hasPreview && (
                    <audio
                      className="mt-2 h-9 w-full"
                      controls
                      preload="none"
                      src={`${new URL(t.url).pathname}/audio`}
                    />
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Select
                    aria-label={`Downloads for ${t.title}`}
                    className="w-44"
                    value={t.downloads}
                    onChange={(e) => downloads.mutate({ id: t.id, value: e.target.value })}
                  >
                    <option value="preview">Preview download</option>
                    <option value="full" disabled={!t.hasSong}>
                      Full song download
                    </option>
                    <option value="none">No downloads</option>
                  </Select>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={`Copy the link to ${t.title}`}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(t.url);
                        toast.success('Link copied');
                      } catch {
                        toast.error(t.url);
                      }
                    }}
                  >
                    <Copy className="h-4 w-4" />
                  </Button>
                  {!t.featured && (
                    <Button
                      size="icon"
                      variant="outline"
                      aria-label={`Use ${t.title} in emails`}
                      onClick={() => feature.mutate(t.id)}
                    >
                      <Star className="h-4 w-4" />
                    </Button>
                  )}
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete ${t.title}`}
                    onClick={() => window.confirm(`Delete “${t.title}”?`) && remove.mutate(t.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
      {adding && (
        <AddSong
          base={base}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function AddSong({ base, onClose, onDone }) {
  const { workspace } = useWorkspace();
  const [file, setFile] = useState(null);
  const [cover, setCover] = useState(null);
  const [decoded, setDecoded] = useState(null);
  const [info, setInfo] = useState(null);
  const [start, setStart] = useState(0);
  const [length, setLength] = useState(30);
  const [busy, setBusy] = useState('');
  const [playing, setPlaying] = useState(false);
  const [form, setForm] = useState({
    title: '',
    artist: workspace.name ?? '',
    genre: '',
    description: '',
    downloads: 'preview',
  });
  const ctxRef = useRef(null);
  const srcRef = useRef(null);

  const stop = () => {
    try {
      srcRef.current?.stop();
    } catch {
      /* already stopped */
    }
    srcRef.current = null;
    setPlaying(false);
  };
  useEffect(
    () => () => {
      stop();
      ctxRef.current?.close?.();
    },
    [],
  );

  const choose = async (f) => {
    stop();
    setFile(f);
    setDecoded(null);
    if (!f) return;
    if (f.size > 30 * 1024 * 1024) {
      toast.error('Songs must be under 30 MB.');
      setFile(null);
      return;
    }
    setBusy('Finding the best part…');
    try {
      ctxRef.current ??= new AudioContext();
      const buf = await ctxRef.current.decodeAudioData(await f.arrayBuffer());
      const a = analyse(buf, length);
      setDecoded(buf);
      setInfo(a);
      setStart(a.start);
      setForm((cur) => ({ ...cur, title: cur.title || f.name.replace(/\.[^.]+$/, '') }));
    } catch {
      toast.error('We couldn’t read that file. Try an MP3, M4A or WAV.');
      setFile(null);
    } finally {
      setBusy('');
    }
  };

  const play = () => {
    if (playing) return stop();
    const ctx = ctxRef.current;
    const src = ctx.createBufferSource();
    src.buffer = decoded;
    src.connect(ctx.destination);
    src.onended = () => setPlaying(false);
    src.start(0, start, length);
    srcRef.current = src;
    setPlaying(true);
  };

  const save = async () => {
    if (!form.title.trim()) return toast.error('Give the song a title.');
    stop();
    try {
      setBusy('Making the preview…');
      const clip = await encodeClip(decoded, start, length);
      setBusy('Uploading…');
      const { track } = await api.post(`${base}/tracks`, {
        ...form,
        durationS: Math.round(info.duration),
        previewStartS: start,
        previewLengthS: length,
      });
      await api(`${base}/tracks/${track.id}/preview`, {
        method: 'PUT',
        body: clip,
        raw: true,
        headers: { 'Content-Type': 'audio/mpeg', 'X-Filename': 'preview.mp3' },
      });
      if (form.downloads === 'full')
        await api(`${base}/tracks/${track.id}/song`, {
          method: 'PUT',
          body: file,
          raw: true,
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name),
          },
        });
      if (cover) await uploadRawPut(`${base}/tracks/${track.id}/cover`, cover);
      toast.success('Song added. Your emails will link to its preview.');
      onDone();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  };

  const max = info ? Math.max(0, Math.floor(info.duration - length)) : 0;
  const set = (patch) => setForm((cur) => ({ ...cur, ...patch }));
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Add a song"
      description="MP3, M4A or WAV, up to 30 MB. Only the preview is shared unless you allow the full song."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!decoded} loading={Boolean(busy) && Boolean(decoded)}>
            Save song
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Song file">
          {(a) => (
            <Input
              {...a}
              type="file"
              accept="audio/*"
              onChange={(e) => choose(e.target.files?.[0] ?? null)}
            />
          )}
        </Field>
        {busy && <p className="text-sm text-muted-foreground">{busy}</p>}
        {decoded && info && (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              Preview: {fmt(start)} – {fmt(Math.min(info.duration, start + length))}{' '}
              <span className="font-normal text-muted-foreground">
                of {fmt(info.duration)} (we picked the strongest part; drag to change it)
              </span>
            </p>
            <div className="flex h-16 items-end gap-px" aria-hidden="true">
              {info.bars.map((v, i) => {
                const t = (i / info.bars.length) * info.duration;
                const on = t >= start && t < start + length;
                return (
                  <div
                    key={i}
                    className={`min-w-0 flex-1 rounded-sm ${on ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                    style={{ height: `${Math.max(6, Math.round(v * 100))}%` }}
                  />
                );
              })}
            </div>
            <input
              type="range"
              className="w-full"
              aria-label="Where the preview starts"
              min={0}
              max={max}
              step={1}
              value={Math.min(start, max)}
              onChange={(e) => {
                stop();
                setStart(Number(e.target.value));
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={play}>
                {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {playing ? 'Stop' : 'Play the preview'}
              </Button>
              <Select
                aria-label="Preview length"
                className="w-36"
                value={length}
                onChange={(e) => {
                  stop();
                  setLength(Number(e.target.value));
                }}
              >
                <option value={20}>20 seconds</option>
                <option value={30}>30 seconds</option>
                <option value={45}>45 seconds</option>
              </Select>
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Song title">
            {(a) => (
              <Input
                {...a}
                value={form.title}
                maxLength={160}
                onChange={(e) => set({ title: e.target.value })}
              />
            )}
          </Field>
          <Field label="Artist name">
            {(a) => (
              <Input
                {...a}
                value={form.artist}
                maxLength={120}
                onChange={(e) => set({ artist: e.target.value })}
              />
            )}
          </Field>
          <Field label="Genre" optional>
            {(a) => (
              <Input
                {...a}
                value={form.genre}
                maxLength={60}
                placeholder="Gospel, Afrobeats, Highlife…"
                onChange={(e) => set({ genre: e.target.value })}
              />
            )}
          </Field>
          <Field label="Downloads">
            {(a) => (
              <Select
                {...a}
                value={form.downloads}
                onChange={(e) => set({ downloads: e.target.value })}
              >
                <option value="preview">They can download the preview</option>
                <option value="full">They can download the full song</option>
                <option value="none">Listen only, no downloads</option>
              </Select>
            )}
          </Field>
        </div>
        <Field
          label="About the song"
          optional
          hint="One or two lines for organisers: the mood, the occasion it fits."
        >
          {(a) => (
            <Textarea
              {...a}
              rows={2}
              maxLength={600}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          )}
        </Field>
        <Field label="Cover picture" optional>
          {(a) => (
            <Input
              {...a}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => setCover(e.target.files?.[0] ?? null)}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function uploadRawPut(path, file) {
  return api(path, {
    method: 'PUT',
    body: file,
    raw: true,
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name),
    },
  });
}
