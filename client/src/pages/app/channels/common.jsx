import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label);
    return true;
  } catch {
    toast.error('Couldn’t copy. Select the text and copy it manually.');
    return false;
  }
}

export function CopyButton({ text, label = 'Copy', className, size = 'sm', variant = 'outline' }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
    >
      {done ? <Check className="size-4" /> : <Copy className="size-4" />} {done ? 'Copied' : label}
    </Button>
  );
}

/** A code snippet with a copy button. */
export function Snippet({ code, className }) {
  return (
    <div className={cn('relative rounded-lg border border-border bg-muted/60', className)}>
      <pre className="overflow-x-auto p-3 pr-24 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
        {code}
      </pre>
      <CopyButton text={code} className="absolute right-2 top-2" />
    </div>
  );
}
