/** HTTP client for the public widget API (fetch + SSE over a POST body stream). */
export interface Msg {
  id: string;
  from: 'visitor' | 'bot' | 'agent' | 'system';
  type: string;
  text: string;
  citations: { title: string; url: string }[];
  files: { id: string; name: string; mime: string; size: number; url: string }[];
  agentName: string | null;
  agentAvatar?: string | null;
  /** Length of a voice note, in seconds. */
  seconds?: number | null;
  at: string;
  buttons?: { id: string; title: string }[] | null;
  cards?:
    | {
        id: string;
        name: string;
        price: string;
        image: string | null;
        inStock: boolean;
        buttonId: string;
        buttonTitle: string;
      }[]
    | null;
  link?: { url: string; label: string } | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message);
  }
}

export class Api {
  token: string | null = null;
  constructor(
    private base: string,
    private key: string,
  ) {}

  private url(path: string) {
    return `${this.base}/api/widget/${this.key}${path}`;
  }

  private headers(extra: Record<string, string> = {}) {
    const h: Record<string, string> = { ...extra };
    if (this.token) h['x-widget-token'] = this.token;
    return h;
  }

  async req<T = any>(
    method: string,
    path: string,
    body?: unknown,
    raw?: { data: Blob; type: string; headers?: Record<string, string> },
  ): Promise<T> {
    const res = await fetch(this.url(path), {
      method,
      headers: this.headers(
        raw
          ? { 'content-type': raw.type, ...(raw.headers ?? {}) }
          : body !== undefined
            ? { 'content-type': 'application/json' }
            : {},
      ),
      body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'omit',
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new ApiError(
        json?.error?.message ?? 'Request failed',
        json?.error?.code ?? 'HTTP',
        res.status,
      );
    return json as T;
  }

  /** POST a message and read the SSE reply stream. */
  async stream(
    text: string,
    files: string[],
    on: (event: string, data: any) => void,
    signal?: AbortSignal,
    buttonId?: string,
    voiceSeconds?: number,
  ) {
    const res = await fetch(this.url('/messages'), {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ text, files, buttonId, voiceSeconds }),
      credentials: 'omit',
      signal,
    });
    if (!res.ok || !res.body) {
      const json = await res.json().catch(() => ({}));
      throw new ApiError(
        json?.error?.message ?? 'Request failed',
        json?.error?.code ?? 'HTTP',
        res.status,
      );
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message';
        let data = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (data) on(event, JSON.parse(data));
      }
    }
  }
}
