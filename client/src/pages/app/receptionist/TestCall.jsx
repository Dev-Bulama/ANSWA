import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Mic, PhoneCall, PhoneOff, Send, Volume2, VolumeX } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { PageHeader } from '@/components/ui/misc';
import { Outcome, ReceptionistTabs } from './common';

const Recognition =
  typeof window !== 'undefined'
    ? (window.SpeechRecognition ?? window.webkitSpeechRecognition)
    : null;

/** Rehearse a phone call in the browser: same receptionist logic as a real call (speech IVR). */
export default function TestCall() {
  const { workspace } = useWorkspace();
  const [callId, setCallId] = useState(null);
  const [lines, setLines] = useState([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(null);
  const [speak, setSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const inputRef = useRef(null);
  const endRef = useRef(null);
  const canTest = ['owner', 'admin'].includes(workspace.role);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [lines]);

  const say = (text) => {
    if (!speak || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  };

  const start = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/receptionist/simulator`, {});
      setCallId(r.callId);
      setEnded(null);
      setLines([{ role: 'ai', text: r.say }]);
      say(r.say);
      setTimeout(() => inputRef.current?.focus(), 0);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const hangup = async () => {
    if (!callId) return;
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/receptionist/simulator/${callId}/hangup`);
      setEnded(r.call);
    } finally {
      setBusy(false);
    }
  };

  const send = async (text) => {
    const t = text.trim();
    if (!t || !callId || ended) return;
    setDraft('');
    setLines((l) => [...l, { role: 'caller', text: t }]);
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/receptionist/simulator/${callId}`, { text: t });
      setLines((l) => [
        ...l,
        { role: 'ai', text: r.say },
        ...(r.action === 'transfer'
          ? [{ role: 'system', text: `📞 Transferring to ${r.transferTo}…` }]
          : []),
      ]);
      say(r.say);
      if (r.action !== 'gather') {
        const d = await api.get(`/w/${workspace.id}/receptionist/calls/${callId}`);
        setEnded(d.call);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const listen = () => {
    if (!Recognition) return;
    const rec = new Recognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (e) => send(e.results[0][0].transcript);
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  };

  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="Rehearse a call: type (or speak) as a customer would. Bookings made here are real, so cancel them afterwards."
      />
      <ReceptionistTabs />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <Card className="flex min-h-[28rem] min-w-0 flex-col">
          <CardHeader className="flex-row items-center justify-between gap-2 border-b border-border">
            <div className="min-w-0">
              <CardTitle>Test call</CardTitle>
              <CardDescription>
                {callId && !ended ? 'Connected · the assistant is listening' : 'Not connected'}
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={speak ? 'Mute spoken replies' : 'Speak replies aloud'}
              aria-pressed={speak}
              onClick={() => setSpeak(!speak)}
            >
              {speak ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
            </Button>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-3 pt-4">
            <ol
              className="flex-1 space-y-2 overflow-y-auto"
              aria-live="polite"
              aria-label="Call transcript"
            >
              {!lines.length && (
                <li className="py-12 text-center text-sm text-muted-foreground">
                  Press <b>Call</b> to hear your greeting, then try “Can I book a tune-up tomorrow?”
                  or “This is an emergency”.
                </li>
              )}
              {lines.map((l, i) => (
                <li
                  key={i}
                  className={cn('flex', l.role === 'caller' ? 'justify-end' : 'justify-start')}
                >
                  <div
                    className={cn(
                      'max-w-[85%] rounded-2xl px-3 py-2 text-sm',
                      l.role === 'caller'
                        ? 'bg-primary text-primary-foreground'
                        : l.role === 'system'
                          ? 'bg-warning/15 text-foreground'
                          : 'bg-muted',
                    )}
                  >
                    {l.text}
                  </div>
                </li>
              ))}
              {busy && callId && !ended && (
                <li className="text-xs text-muted-foreground">Assistant is thinking…</li>
              )}
              <li ref={endRef} aria-hidden />
            </ol>
            {!callId || ended ? (
              <Button size="lg" onClick={start} disabled={busy || !canTest} className="w-full">
                <PhoneCall className="size-4" /> {ended ? 'Call again' : 'Call'}
              </Button>
            ) : (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  send(draft);
                }}
              >
                <Input
                  ref={inputRef}
                  aria-label="What you say"
                  placeholder="Say something…"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={busy}
                />
                {Recognition && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Speak"
                    onClick={listen}
                    disabled={busy || listening}
                  >
                    <Mic className={cn('size-4', listening && 'text-danger')} />
                  </Button>
                )}
                <Button
                  type="submit"
                  size="icon"
                  aria-label="Send"
                  disabled={busy || !draft.trim()}
                >
                  <Send className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="icon"
                  aria-label="Hang up"
                  onClick={hangup}
                  disabled={busy}
                >
                  <PhoneOff className="size-4" />
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
        <div className="min-w-0 space-y-4">
          {ended ? (
            <Card>
              <CardHeader>
                <CardTitle>After the call</CardTitle>
                <CardDescription>
                  This is what you’d get by email/push after a real call.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <Outcome value={ended.outcome} />
                <p>{ended.summary}</p>
                {ended.nextStep && (
                  <p className="rounded-lg bg-muted/60 p-3">
                    <b>Next step:</b> {ended.nextStep}
                  </p>
                )}
                <Link
                  to={wsPath(workspace, `receptionist/calls/${ended.id}`)}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Open call
                </Link>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>Things to try</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
                  <li>Ask a question your knowledge base answers (prices, hours, areas).</li>
                  <li>“I’d like to book an appointment” → pick a time → give a name.</li>
                  <li>“It’s an emergency” or “Can I speak to a person?” → transfer.</li>
                  <li>Ask something it doesn’t know → it takes a message.</li>
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
