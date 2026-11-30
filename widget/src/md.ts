/** Tiny, safe markdown subset: escape first, then bold/italic/code/links/lists. */
const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** Remove [1]-style citation markers the model adds for grounding. */
export const stripCitations = (s: string) => s.replace(/\s?(?:\[\d{1,2}\])+(?=[\s.,!?;:)]|$)/g, '');

function inline(s: string): string {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>',
    )
    .replace(
      /(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,!?])/g,
      '$1<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$2</a>',
    );
}

export function md(src: string): string {
  const lines = esc(stripCitations(src)).split('\n');
  let out = '';
  let list: 'ul' | 'ol' | null = null;
  for (const line of lines) {
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const kind = ul ? 'ul' : ol ? 'ol' : null;
    if (list && kind !== list) {
      out += `</${list}>`;
      list = null;
    }
    if (kind) {
      if (!list) out += `<${(list = kind)}>`;
      out += `<li>${inline((ul ?? ol)![1])}</li>`;
    } else if (line.trim()) {
      out += `<p>${inline(line)}</p>`;
    }
  }
  if (list) out += `</${list}>`;
  return out;
}
