import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';

/**
 * Renders an email's HTML (already sanitised by the server) inside a sandboxed iframe: no scripts,
 * no forms, links open in a new tab. Remote images stay blocked (data-remote-src) until the reader
 * presses "Show images", so senders can't track opens. Inline images (cid:) use the attachment URLs.
 */
export function MessageBody({ html, showImages, attachments = [], className }) {
  const ref = useRef(null);
  const [height, setHeight] = useState(80);
  const doc = useMemo(() => {
    const clean = DOMPurify.sanitize(html || '', {
      ADD_ATTR: ['target', 'data-remote-src', 'data-cid'],
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['srcset'],
    });
    const box = document.createElement('div');
    box.innerHTML = clean;
    for (const img of box.querySelectorAll('img[data-cid]')) {
      const att = attachments.find((a) => a.contentId === img.getAttribute('data-cid') && a.url);
      if (att) img.setAttribute('src', att.url);
    }
    if (showImages)
      for (const img of box.querySelectorAll('img[data-remote-src]'))
        img.setAttribute('src', img.getAttribute('data-remote-src'));
    for (const a of box.querySelectorAll('a[href]')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
    const dark = document.documentElement.classList.contains('dark');
    return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
      html,body{margin:0;padding:0}
      body{font:14px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:${dark ? '#e5e7eb' : '#111827'};word-wrap:break-word;overflow-wrap:anywhere}
      a{color:${dark ? '#93c5fd' : '#2563eb'}}
      img{max-width:100%;height:auto}
      img[data-remote-src]:not([src]){display:inline-block;min-width:24px;min-height:24px;background:${dark ? '#374151' : '#f3f4f6'}}
      table{max-width:100%}
      blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:3px solid ${dark ? '#4b5563' : '#d1d5db'};color:${dark ? '#9ca3af' : '#6b7280'}}
      pre{white-space:pre-wrap}
    </style></head><body>${box.innerHTML}</body></html>`;
  }, [html, showImages, attachments]);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    const measure = () => {
      const b = frame.contentDocument?.body;
      if (b) setHeight(Math.min(4000, Math.max(40, b.scrollHeight + 8)));
    };
    frame.addEventListener('load', measure);
    const t = setTimeout(measure, 400);
    return () => {
      frame.removeEventListener('load', measure);
      clearTimeout(t);
    };
  }, [doc]);

  return (
    <iframe
      ref={ref}
      title="Email message"
      srcDoc={doc}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className={className}
      style={{ width: '100%', height, border: 0, display: 'block' }}
    />
  );
}
