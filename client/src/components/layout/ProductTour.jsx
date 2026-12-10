import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bot,
  Inbox,
  LifeBuoy,
  MessageCircle,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

/**
 * Product tour (Phase 11): six short cards that explain the dashboard, shown once on the home page
 * after onboarding and on demand from Help ("Take the tour", window event `tour:start`).
 * "Done" is remembered per browser; storage can be blocked, so every access is guarded.
 */
const STEPS = [
  {
    icon: Sparkles,
    title: 'Welcome to your AI front desk',
    text: 'Your assistant answers customers on your website, WhatsApp, SMS and phone, day and night. This 1-minute tour shows where everything is.',
  },
  {
    icon: Bot,
    title: 'AI assistant: teach it once',
    text: 'Add your website, price list and FAQs. Check the “Unanswered” tab every week and type the answers: it learns immediately.',
    path: 'bots',
  },
  {
    icon: MessageCircle,
    title: 'Channels: where customers reach you',
    text: 'Put the chat bubble on your website, connect WhatsApp, or share your chat link and QR code.',
    path: 'channels',
  },
  {
    icon: Inbox,
    title: 'Inbox: every conversation in one place',
    text: 'When the AI needs a person you get an alert. Click “Pause AI” in a chat to answer yourself, then “Resume AI”.',
    path: 'inbox',
  },
  {
    icon: ShoppingBag,
    title: 'Sell, book and get paid',
    text: 'Add products or services and connect Paystack, Flutterwave or Stripe. The AI sends payment links and takes bookings in the chat.',
    path: 'orders',
  },
  {
    icon: BarChart3,
    title: 'See what it earns you',
    text: 'Analytics shows revenue first, then conversations, leads and what customers ask most. You also get a summary by email every Monday.',
    path: 'analytics',
  },
  {
    icon: LifeBuoy,
    title: 'Help is always one click away',
    text: 'Step-by-step guides, videos and a support ticket form live under Help. Look for the small “?” icons for quick explanations.',
    path: 'help',
  },
];

const KEY = 'tour.done.v1';
const done = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return true;
  }
};
const markDone = () => {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* storage blocked: the tour may show again, which is harmless */
  }
};

export default function ProductTour() {
  const { workspace } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [step, setStep] = useState(null);
  const home =
    location.pathname === wsPath(workspace) || location.pathname === `${wsPath(workspace)}/`;

  useEffect(() => {
    if (home && !done() && workspace.onboarded !== false) {
      const t = setTimeout(() => setStep(0), 800);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [home, workspace.onboarded]);
  useEffect(() => {
    const start = () => setStep(0);
    window.addEventListener('tour:start', start);
    return () => window.removeEventListener('tour:start', start);
  }, []);

  if (step === null) return null;
  const s = STEPS[step];
  const Icon = s.icon;
  const close = () => {
    markDone();
    setStep(null);
  };
  const last = step === STEPS.length - 1;
  return (
    <Dialog
      open
      onClose={close}
      title={`${step + 1} of ${STEPS.length}`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close} className="mr-auto">
            Skip tour
          </Button>
          {step > 0 && (
            <Button variant="outline" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          <Button
            onClick={() => {
              if (last) {
                close();
                return;
              }
              setStep(step + 1);
              const next = STEPS[step + 1];
              if (next.path) navigate(wsPath(workspace, next.path));
            }}
          >
            {last ? 'Finish' : 'Next'}
          </Button>
        </>
      }
    >
      <div className="text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
          <Icon className="size-6" aria-hidden />
        </span>
        <h3 className="mt-3 text-lg font-semibold">{s.title}</h3>
        <p className="mt-2 text-sm text-muted-foreground">{s.text}</p>
        <div className="mt-4 flex justify-center gap-1" aria-hidden>
          {STEPS.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 w-5 rounded-full ${i === step ? 'bg-primary' : 'bg-muted'}`}
            />
          ))}
        </div>
      </div>
    </Dialog>
  );
}
