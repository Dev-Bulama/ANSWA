/**
 * Embeddable chat widget. Plain TypeScript, no framework, Shadow DOM so the
 * host site's CSS can't break it (and ours can't break theirs).
 *
 *   <script src="https://YOUR-APP/widget.js" data-bot="BOT_KEY" async></script>
 *
 * data-mode: widget (default) · fullpage (hosted chat page) · preview (dashboard
 * customiser: live config over postMessage) · demo / trial (marketing site).
 */
import { Api, ApiError, type Msg } from './api';
import { css } from './styles';
import { md, stripCitations } from './md';
import { strings, type Strings } from './i18n';
import { I } from './icons';

type Mode = 'widget' | 'fullpage' | 'preview' | 'demo' | 'trial';
interface Config {
  key: string;
  name: string;
  business: string;
  subtitle: string;
  greeting: string;
  color: string;
  position: 'left' | 'right';
  theme: 'light' | 'dark' | 'auto';
  launcherIcon: 'chat' | 'help' | 'sparkle' | 'avatar';
  launcherText: string;
  avatarUrl: string;
  radius: number;
  quickReplies: string[];
  openOnLoad: boolean;
  openDelaySec: number;
  preChat: { enabled: boolean; name: boolean; email: boolean; phone: boolean; required: boolean };
  allowUploads: boolean;
  allowVoice: boolean;
  sound: boolean;
  showHuman: boolean;
  emailTranscript: boolean;
  rating: boolean;
  ratingAuto: boolean;
  popups: Popup[];
  whatsappNumber: string;
  phoneNumber: string;
  language: string;
  online: boolean;
  offlineMessage: string;
  poweredBy: { name: string; url: string } | null;
  customCss: string;
}
interface Popup {
  id: string;
  message: string;
  trigger: 'time' | 'scroll' | 'exit';
  delaySec: number;
  scrollPct: number;
  pages: string[];
  repeat: 'once' | 'visit';
}
interface Store {
  vid?: string;
  token?: string;
  open?: boolean;
  muted?: boolean;
  profiled?: boolean;
  rated?: boolean;
  /** Conversation whose "How did we do?" card the visitor closed. */
  noRate?: string;
  /** Popups shown once per visitor (repeat: once). */
  seen?: string[];
}

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...kids: (Node | string | null | false | undefined)[]
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids) if (k) el.append(k);
  return el;
};

function contrast(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? '#111827' : '#ffffff';
}

const randomId = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

class Widget {
  cfg!: Config;
  t!: Strings;
  api: Api;
  store: Store = {};
  msgs: Msg[] = [];
  host = h('div');
  shadow: ShadowRoot;
  root = h('div', { class: 'root' });
  styleEl = h('style');
  customEl = h('style');
  bodyEl!: HTMLDivElement;
  input!: HTMLTextAreaElement;
  live: HTMLDivElement | null = null;
  liveText = '';
  busy = false;
  isOpen = false;
  botPaused = false;
  unread = 0;
  menuOpen = false;
  pending: { id: string; name: string; mime: string; size: number; url: string }[] = [];
  pollTimer: number | undefined;
  recording: { stop: () => void } | null = null;
  sheet: HTMLElement | null = null;
  draft = '';
  sendAfter = false;
  agentTyping: string | null = null;
  lastTypingPing = 0;
  /** Play the opening animation on the next render only (renders rebuild the panel on every message). */
  popNext = false;
  /** Popup bubble showing beside the launcher, and the one the visitor clicked (D-140). */
  popup: Popup | null = null;
  fromPopup: Popup | null = null;
  convId = '';
  askRate = false;
  /** Inline rating card: 0 = stars, 1–3 = asking for a comment, -1 = thanked. */
  rateStep = 0;
  /** Pixels between the bubble and the bottom edge (data-lift). */
  lift = 0;

  constructor(
    private base: string,
    private key: string,
    private mode: Mode,
    nonce = '',
  ) {
    this.api = new Api(base, key);
    // Pages with a nonce-based CSP (like our own) need the nonce on injected <style> tags.
    if (nonce) for (const s of [this.styleEl, this.customEl]) s.setAttribute('nonce', nonce);
    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.shadow.append(this.styleEl, this.customEl, this.root);
    this.styleEl.textContent = css;
    this.host.setAttribute('data-chat-widget', '');
  }

  /** File and product links come back as /files/…: on the customer's site they must point at our server. */
  abs(u: string) {
    return u && u.startsWith('/') && !u.startsWith('//') ? this.base + u : u;
  }

  get skey() {
    return `cw:${this.mode === 'preview' ? 'p:' : ''}${this.key}`;
  }
  load() {
    try {
      this.store = JSON.parse(localStorage.getItem(this.skey) || '{}');
    } catch {
      this.store = {};
    }
  }
  save(patch: Partial<Store>) {
    Object.assign(this.store, patch);
    try {
      localStorage.setItem(this.skey, JSON.stringify(this.store));
    } catch {
      /* storage blocked: the chat still works for this page view */
    }
  }

  async start(mount: HTMLElement) {
    this.load();
    const page = encodeURIComponent(location.href.slice(0, 900));
    const { config } = await this.api.req<{ config: Config }>(
      'GET',
      `/config?mode=${this.mode}&page=${page}`,
    );
    this.apply(config);
    mount.append(this.host);
    if (!this.store.vid) this.save({ vid: randomId() });
    this.api.token = this.store.token ?? null;
    if (this.mode === 'fullpage' || this.mode === 'preview') this.open();
    else if (this.store.open && innerWidth > 480) this.open();
    else if (config.openOnLoad && innerWidth > 480)
      setTimeout(() => !this.isOpen && this.open(), config.openDelaySec * 1000);
    if (this.store.token && !this.isOpen) this.schedulePoll(30_000);
    if (this.mode === 'widget' || this.mode === 'demo') this.armPopups();
  }

  // ---------- popups (D-140) ----------
  armPopups() {
    const page = () => (location.pathname + location.search).toLowerCase();
    let visit: string[] = [];
    try {
      visit = JSON.parse(sessionStorage.getItem(`${this.skey}:pp`) || '[]');
    } catch {
      /* storage blocked */
    }
    for (const p of this.cfg.popups ?? []) {
      if ((this.store.seen ?? []).includes(p.id) || visit.includes(p.id)) continue;
      const fire = () => {
        if (this.isOpen || this.popup || this.msgs.length) return false;
        if (p.pages.length && !p.pages.some((x) => page().includes(x))) return false;
        this.showPopup(p);
        return true;
      };
      if (p.trigger === 'time') setTimeout(fire, p.delaySec * 1000);
      else if (p.trigger === 'scroll') {
        const onScroll = () => {
          const el = document.documentElement;
          const max = el.scrollHeight - innerHeight;
          if (max > 0 && (scrollY / max) * 100 >= p.scrollPct && fire())
            removeEventListener('scroll', onScroll);
        };
        addEventListener('scroll', onScroll, { passive: true });
      } else {
        // Leaving the page: the mouse heads for the tab bar (desktop only).
        const onOut = (e: MouseEvent) => {
          if (e.clientY <= 0 && !e.relatedTarget && fire())
            document.removeEventListener('mouseout', onOut);
        };
        if (innerWidth > 480) document.addEventListener('mouseout', onOut);
      }
    }
  }

  showPopup(p: Popup, preview = false) {
    this.popup = p;
    if (!preview) {
      if (p.repeat === 'once') this.save({ seen: [...(this.store.seen ?? []), p.id].slice(-20) });
      try {
        const k = `${this.skey}:pp`;
        sessionStorage.setItem(
          k,
          JSON.stringify([...JSON.parse(sessionStorage.getItem(k) || '[]'), p.id]),
        );
      } catch {
        /* storage blocked */
      }
      this.api.req('POST', '/popup', { id: p.id, event: 'shown' }).catch(() => {});
    }
    this.render();
  }

  openPopup() {
    const p = this.popup;
    this.popup = null;
    if (!p) return;
    this.fromPopup = p;
    if (this.mode !== 'preview')
      this.api.req('POST', '/popup', { id: p.id, event: 'clicked' }).catch(() => {});
    this.open();
  }

  apply(cfg: Config) {
    this.cfg = cfg;
    this.t = strings(cfg.language);
    const dark =
      cfg.theme === 'dark' ||
      (cfg.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    this.root.className = `root ${cfg.position} ${dark ? 'dark' : ''} ${this.mode === 'fullpage' ? 'full' : ''} ${this.isOpen ? 'open' : ''}`;
    this.root.style.setProperty('--c', cfg.color);
    this.root.style.setProperty('--ct', contrast(cfg.color));
    this.root.style.setProperty('--r', `${cfg.radius}px`);
    // data-lift="84": raise the bubble above a page's own fixed bar (store cart bar).
    if (this.lift) this.root.style.setProperty('--lift', `${this.lift}px`);
    this.customEl.textContent = cfg.customCss || '';
    this.render();
  }

  // ---------- rendering ----------
  render() {
    const { cfg, t } = this;
    const hadFocus = Boolean(this.input) && this.shadow.activeElement === this.input;
    const caret = hadFocus ? this.input.selectionStart : null;
    this.root.replaceChildren();
    if (this.mode !== 'fullpage') {
      const icon =
        cfg.launcherIcon === 'avatar' && cfg.avatarUrl
          ? `<img src="${encodeURI(this.abs(cfg.avatarUrl))}" alt="">`
          : I[cfg.launcherIcon === 'avatar' ? 'chat' : cfg.launcherIcon];
      const launch = h(
        'button',
        {
          class: `launch ${cfg.launcherText && !this.isOpen ? '' : 'icon-only'}`,
          'aria-label': this.isOpen ? t.close : t.open,
          'aria-expanded': String(this.isOpen),
          onclick: () => (this.isOpen ? this.close() : this.open()),
        },
        h('span', { class: 'li', html: this.isOpen ? I.down : icon }),
        !this.isOpen && cfg.launcherText ? h('span', {}, cfg.launcherText) : null,
        this.unread && !this.isOpen
          ? h(
              'span',
              { class: 'badge', 'aria-label': `${this.unread} ${t.newMessage}` },
              String(this.unread),
            )
          : null,
      );
      this.root.append(launch);
      if (this.popup && !this.isOpen)
        this.root.append(
          h(
            'div',
            { class: 'tz', role: 'dialog', 'aria-label': cfg.name },
            h(
              'button',
              { type: 'button', class: 'tt', onclick: () => this.openPopup() },
              this.popup.message,
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'x',
                'aria-label': t.close,
                onclick: () => {
                  this.popup = null;
                  this.render();
                },
              },
              '×',
            ),
          ),
        );
    }
    if (!this.isOpen) return;
    this.root.append(this.panel());
    this.renderMessages();
    if (hadFocus) {
      this.input.focus();
      if (caret != null) this.input.setSelectionRange(caret, caret);
    }
  }

  panel() {
    const { cfg, t } = this;
    // A teammate has taken over: show who the visitor is talking to now.
    const agent = this.botPaused
      ? [...this.msgs].reverse().find((m) => m.from === 'agent' && m.agentName)
      : undefined;
    const name = agent?.agentName || cfg.name;
    const photo = agent ? agent.agentAvatar || '' : cfg.avatarUrl;
    const initials = name
      .split(/\s+/)
      .map((w) => w[0])
      .slice(0, 2)
      .join('')
      .toUpperCase();
    const head = h(
      'div',
      { class: 'head' },
      h(
        'div',
        {
          class: 'av',
          html: photo ? `<img src="${encodeURI(this.abs(photo))}" alt="">` : '',
        },
        photo ? null : initials,
      ),
      h(
        'div',
        { class: 't' },
        h('div', { class: 'n' }, name),
        h(
          'div',
          { class: 's' },
          h('span', { class: `dot ${cfg.online ? '' : 'off'}` }),
          cfg.online ? cfg.subtitle || t.online : t.offline,
        ),
      ),
      h('button', {
        class: 'ib',
        'aria-label': t.menu,
        'aria-haspopup': 'menu',
        html: I.more,
        onclick: () => this.toggleMenu(),
      }),
      this.mode === 'fullpage'
        ? null
        : h('button', {
            class: 'ib',
            'aria-label': t.close,
            html: I.x,
            onclick: () => this.close(),
          }),
    );
    this.bodyEl = h('div', { class: 'body', role: 'log', 'aria-live': 'polite' });
    this.input = h('textarea', {
      rows: 1,
      placeholder: t.placeholder,
      'aria-label': t.placeholder,
      maxlength: 2000,
      oninput: () => {
        this.draft = this.input.value;
        this.autosize();
        this.typingPing();
      },
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          this.submit();
        }
      },
    });
    // Keep what the visitor was typing across re-renders.
    this.input.value = this.draft;
    const file = h('input', {
      type: 'file',
      accept: 'image/*,application/pdf',
      class: 'sr',
      tabindex: '-1',
      onchange: (e: Event) => this.upload(e.target as HTMLInputElement),
    });
    const comp = h(
      'div',
      { class: 'comp' },
      cfg.allowUploads
        ? h('button', {
            class: 'ib',
            'aria-label': t.attach,
            html: I.clip,
            onclick: () => file.click(),
          })
        : null,
      cfg.allowUploads ? file : null,
      this.input,
      cfg.allowVoice && this.canVoice()
        ? h('button', {
            class: `ib ${this.recording ? 'rec' : ''}`,
            'aria-label': this.recording ? t.stopVoice : t.voice,
            title: this.recording ? t.listening : t.voice,
            html: I.mic,
            onclick: () => this.voice(),
          })
        : null,
      h('button', {
        class: 'ib go',
        'aria-label': t.send,
        html: I.send,
        onclick: () => this.submit(),
      }),
    );
    const showQR = cfg.quickReplies.length && !this.msgs.some((m) => m.from === 'visitor');
    const acts = [
      cfg.whatsappNumber
        ? h('a', {
            href: `https://wa.me/${cfg.whatsappNumber}?text=${encodeURIComponent(`Hi ${cfg.business}`)}`,
            target: '_blank',
            rel: 'noopener',
            html: `${I.wa}<span>${t.whatsapp}</span>`,
          })
        : null,
      cfg.phoneNumber
        ? h('a', {
            href: `tel:${cfg.phoneNumber.replace(/[^\d+]/g, '')}`,
            html: `${I.phone}<span>${t.call}</span>`,
          })
        : null,
    ].filter(Boolean) as HTMLElement[];
    const panel = h(
      'div',
      { class: this.popNext ? 'panel pop' : 'panel', role: 'dialog', 'aria-label': cfg.name },
      head,
      this.menuOpen ? this.menu() : null,
      this.bodyEl,
      showQR
        ? h(
            'div',
            { class: 'qr' },
            ...cfg.quickReplies.map((q) => h('button', { onclick: () => this.send(q) }, q)),
          )
        : null,
      acts.length && !this.msgs.some((m) => m.from === 'visitor')
        ? h('div', { class: 'acts' }, ...acts)
        : null,
      this.pending.length
        ? h(
            'div',
            { class: 'pend' },
            ...this.pending.map((p) =>
              h(
                'span',
                p.mime.startsWith('image/')
                  ? { title: p.name }
                  : { title: p.name, html: `${I.file}` },
                p.mime.startsWith('image/')
                  ? h('img', { src: this.abs(p.url), alt: p.name })
                  : h('b', {}, p.name),
                h('button', {
                  type: 'button',
                  'aria-label': `${t.remove} ${p.name}`,
                  html: I.x,
                  onclick: () => {
                    this.pending = this.pending.filter((x) => x !== p);
                    this.render();
                  },
                }),
              ),
            ),
          )
        : null,
      comp,
      cfg.poweredBy
        ? h(
            'div',
            { class: 'foot' },
            `${t.poweredBy} `,
            h(
              'a',
              { href: cfg.poweredBy.url, target: '_blank', rel: 'noopener' },
              cfg.poweredBy.name,
            ),
          )
        : null,
      this.sheet,
    );
    this.popNext = false;
    return panel;
  }

  menu() {
    const { cfg, t } = this;
    const item = (icon: string, label: string, fn: () => void) =>
      h('button', {
        role: 'menuitem',
        html: `${icon}<span>${label}</span>`,
        onclick: () => {
          this.menuOpen = false;
          fn();
        },
      });
    return h(
      'div',
      { class: 'menu', role: 'menu' },
      cfg.showHuman && !this.botPaused ? item(I.user, t.human, () => this.human()) : null,
      cfg.whatsappNumber
        ? h('a', {
            role: 'menuitem',
            href: `https://wa.me/${cfg.whatsappNumber}`,
            target: '_blank',
            rel: 'noopener',
            html: `${I.wa}<span>${t.whatsapp}</span>`,
          })
        : null,
      cfg.phoneNumber
        ? h('a', {
            role: 'menuitem',
            href: `tel:${cfg.phoneNumber.replace(/[^\d+]/g, '')}`,
            html: `${I.phone}<span>${t.call}</span>`,
          })
        : null,
      cfg.emailTranscript && this.store.token
        ? item(I.mail, t.transcript, () => this.transcriptSheet())
        : null,
      cfg.rating && this.store.token && !this.store.rated
        ? item(I.star, t.rate, () => this.rateSheet())
        : null,
      cfg.sound
        ? item(
            this.store.muted ? I.volume : I.mute,
            this.store.muted ? t.soundOn : t.soundOff,
            () => {
              this.save({ muted: !this.store.muted });
              this.render();
            },
          )
        : null,
    );
  }

  bubble(
    m: Pick<Msg, 'from' | 'text' | 'citations' | 'files'> & Partial<Pick<Msg, 'cards' | 'link'>>,
  ) {
    const el = h('div', { class: `m ${m.from}` });
    el.innerHTML = m.from === 'visitor' ? md(m.text).replace(/<a /g, '<a ') : md(m.text);
    for (const f of m.files ?? []) {
      el.append(
        f.mime.startsWith('image/')
          ? h(
              'a',
              { class: 'file', href: this.abs(f.url), target: '_blank', rel: 'noopener' },
              h('img', { src: this.abs(f.url), alt: f.name }),
            )
          : h(
              'a',
              {
                class: 'file',
                href: this.abs(f.url),
                target: '_blank',
                rel: 'noopener',
                html: `${I.file}`,
              },
              f.name,
            ),
      );
    }
    if (m.citations?.length) {
      el.append(
        h(
          'div',
          { class: 'src', 'aria-label': this.t.sources },
          ...m.citations
            .slice(0, 3)
            .map((c) =>
              h('a', { href: c.url, target: '_blank', rel: 'noopener', title: c.title }, c.title),
            ),
        ),
      );
    }
    if (m.link)
      el.append(
        h(
          'a',
          { class: 'lnk', href: this.abs(m.link.url), target: '_blank', rel: 'noopener' },
          m.link.label,
        ),
      );
    if (!m.cards?.length) return el;
    const wrap = h('div', { class: 'mw' }, el);
    wrap.append(
      h(
        'div',
        { class: 'cards', role: 'list' },
        ...m.cards.map((c) =>
          h(
            'div',
            { class: 'card', role: 'listitem' },
            c.image ? h('img', { src: this.abs(c.image), alt: '', loading: 'lazy' }) : null,
            h('b', {}, c.name),
            h('span', {}, c.price),
            h(
              'button',
              {
                onclick: () =>
                  this.press(
                    c.buttonId,
                    c.buttonTitle === 'Notify me'
                      ? `Notify me about ${c.name}`
                      : c.buttonTitle === 'Buy now'
                        ? `Buy ${c.name}`
                        : c.buttonTitle === 'Ask about this'
                          ? `Tell me about ${c.name}`
                          : `Add ${c.name}`,
                  ),
              },
              c.buttonTitle,
            ),
          ),
        ),
      ),
    );
    return wrap;
  }

  /** Tap on a chat button or product card: send its title, with the action id. */
  press(id: string, title: string) {
    if (this.busy) return;
    this.send(title, id);
  }

  renderMessages() {
    if (!this.bodyEl) return;
    const { cfg, t } = this;
    const kids: Node[] = [];
    if (!cfg.online) kids.push(h('div', { class: 'banner', role: 'status' }, cfg.offlineMessage));
    kids.push(this.bubble({ from: 'bot', text: cfg.greeting, citations: [], files: [] }));
    if (this.fromPopup && !this.msgs.length)
      kids.push(
        this.bubble({ from: 'bot', text: this.fromPopup.message, citations: [], files: [] }),
      );
    let lastFrom = '';
    for (const m of this.msgs) {
      if (m.from === 'agent' && lastFrom !== 'agent')
        kids.push(
          h(
            'div',
            { class: 'who' },
            m.agentAvatar ? h('img', { src: this.abs(m.agentAvatar), alt: '' }) : null,
            m.agentName || cfg.business,
          ),
        );
      lastFrom = m.from;
      kids.push(this.bubble(m));
    }
    const last = this.msgs[this.msgs.length - 1];
    if (!this.busy && last?.buttons?.length && last.from !== 'visitor')
      kids.push(
        h(
          'div',
          { class: 'qr in' },
          ...last.buttons.map((b) =>
            h('button', { onclick: () => this.press(b.id, b.title) }, b.title),
          ),
        ),
      );
    if (this.busy) {
      this.live = this.liveText
        ? (this.bubble({
            from: 'bot',
            text: this.liveText,
            citations: [],
            files: [],
          }) as HTMLDivElement)
        : h('div', { class: 'm bot typing', 'aria-label': '…' }, h('i'), h('i'), h('i'));
      kids.push(this.live);
    }
    if (this.agentTyping && !this.busy)
      kids.push(
        h('div', { class: 'who' }, `${this.agentTyping} ${this.t.typing}`),
        h(
          'div',
          { class: 'm agent typing', 'aria-label': `${this.agentTyping} ${this.t.typing}` },
          h('i'),
          h('i'),
          h('i'),
        ),
      );
    if (this.botPaused && !this.busy && this.msgs.length && !this.agentTyping)
      kids.push(h('div', { class: 'who c' }, t.agentJoined));
    const card = this.rateCard();
    if (card) kids.push(card);
    this.bodyEl.replaceChildren(...kids);
    this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
  }

  /** Tell the team the visitor is typing (at most every 4 s). */
  typingPing() {
    if (!this.api.token || Date.now() - this.lastTypingPing < 4000) return;
    this.lastTypingPing = Date.now();
    this.api.req('POST', '/typing', {}).catch(() => {});
  }

  autosize() {
    this.draft = this.input.value;
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(120, this.input.scrollHeight)}px`;
  }

  // ---------- open / close ----------
  async open() {
    this.popup = null;
    this.popNext = !this.isOpen;
    this.isOpen = true;
    this.unread = 0;
    if (this.mode !== 'preview' && this.mode !== 'fullpage') this.save({ open: true });
    if (this.cfg.preChat.enabled && !this.store.profiled && !this.store.token) this.preChatSheet();
    this.apply(this.cfg);
    if (innerWidth > 480) this.input?.focus();
    if (this.store.token) await this.session();
  }

  close() {
    this.isOpen = false;
    this.menuOpen = false;
    this.sheet = null;
    this.save({ open: false });
    this.recording?.stop();
    this.apply(this.cfg);
    if (this.store.token) this.schedulePoll(30_000);
  }

  toggleMenu() {
    this.menuOpen = !this.menuOpen;
    this.render();
  }

  // ---------- conversation ----------
  async session(profile: Record<string, string> = {}) {
    const res = await this.api.req('POST', '/session', {
      visitorId: this.store.vid,
      profile,
      page: location.href.slice(0, 900),
      mode: this.mode,
      ...(this.fromPopup ? { popup: this.fromPopup.id } : {}),
    });
    this.fromPopup = null;
    this.api.token = res.token;
    this.convId = res.conversationId;
    this.askRate = Boolean(res.askRating);
    this.save({ token: res.token, rated: Boolean(res.rated) });
    this.msgs = res.messages;
    this.botPaused = res.botPaused;
    if (this.isOpen && !this.sheet) this.render();
    else this.renderMessages();
    this.schedulePoll();
    return res;
  }

  schedulePoll(ms = this.botPaused ? 4000 : 15000) {
    clearTimeout(this.pollTimer);
    if (this.mode === 'preview') return;
    this.pollTimer = window.setTimeout(
      () => this.poll(),
      document.hidden ? Math.max(ms, 30_000) : ms,
    );
  }

  async poll() {
    if (!this.api.token || this.busy) return this.schedulePoll();
    try {
      const last = this.msgs[this.msgs.length - 1]?.id;
      const seen = this.isOpen && !document.hidden ? 'seen=1' : '';
      const qs = [last ? `after=${last}` : '', seen].filter(Boolean).join('&');
      const res = await this.api.req('GET', `/messages${qs ? `?${qs}` : ''}`);
      const typingChanged = (res.agentTyping ?? null) !== this.agentTyping;
      this.agentTyping = res.agentTyping ?? null;
      if (typingChanged && this.isOpen && !res.messages.length) this.renderMessages();
      const fresh = (res.messages as Msg[]).filter((m) => !this.msgs.some((x) => x.id === m.id));
      this.botPaused = res.botPaused;
      if (Boolean(res.askRating) !== this.askRate) {
        this.askRate = Boolean(res.askRating);
        if (this.isOpen && !fresh.length) this.renderMessages();
      }
      if (fresh.length) {
        this.msgs.push(...fresh);
        const incoming = fresh.filter((m) => m.from !== 'visitor');
        if (incoming.length && (!this.isOpen || document.hidden)) {
          this.unread += incoming.length;
          this.ding();
        }
        // A teammate's reply changes the header (their name and photo): rebuild the panel.
        this.isOpen && !fresh.some((m) => m.from === 'agent')
          ? this.renderMessages()
          : this.render();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        this.save({ token: undefined });
        this.api.token = null;
        return;
      }
    }
    this.schedulePoll(this.isOpen ? undefined : 30_000);
  }

  submit() {
    const text = this.input.value.trim();
    if (!text && !this.pending.length) return;
    if (this.busy) {
      // Still answering: send this as soon as the current reply finishes.
      this.sendAfter = true;
      return;
    }
    this.input.value = '';
    this.draft = '';
    this.autosize();
    this.send(text);
  }

  async send(text: string, buttonId?: string) {
    if (this.busy) return;
    this.recording?.stop();
    const files = this.pending;
    this.pending = [];
    this.busy = true;
    this.liveText = '';
    const temp: Msg = {
      id: `tmp${Date.now()}`,
      from: 'visitor',
      type: 'text',
      text,
      citations: [],
      files,
      agentName: null,
      at: new Date().toISOString(),
    };
    this.msgs.push(temp);
    this.render();
    try {
      if (!this.api.token) await this.session();
      if (!this.msgs.includes(temp)) this.msgs.push(temp);
      let started = false;
      await this.api.stream(
        text,
        files.map((f) => f.id),
        (event, data) => {
          if (event === 'ack') {
            Object.assign(temp, data.message);
          } else if (event === 'delta') {
            this.liveText += data.text;
            if (!started || !this.live?.classList.contains('typing')) {
              started = true;
            }
            if (this.live && !this.live.classList.contains('typing'))
              this.live.innerHTML = md(this.liveText);
            else this.renderMessages();
            this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
          } else if (event === 'reset') {
            this.liveText = '';
            this.renderMessages();
          } else if (event === 'done') {
            this.busy = false;
            this.msgs.push(data.message);
            if (data.handoff && ['asked', 'abuse', 'manual'].includes(data.handoff))
              this.botPaused = true;
          } else if (event === 'queued') {
            this.busy = false;
            if (data.message) this.msgs.push(data.message);
            this.botPaused = true;
          } else if (event === 'error') {
            throw new ApiError(data.message, data.code, 500);
          }
        },
        undefined,
        buttonId,
      );
      this.busy = false;
      this.render();
      if (!this.isOpen || document.hidden) this.ding();
    } catch (e) {
      this.busy = false;
      const msg = e instanceof ApiError ? e.message : this.t.error;
      this.msgs.push({
        id: `err${Date.now()}`,
        from: 'system',
        type: 'text',
        text: msg,
        citations: [],
        files: [],
        agentName: null,
        at: new Date().toISOString(),
      });
      this.render();
    } finally {
      this.schedulePoll();
      if (this.sendAfter) {
        this.sendAfter = false;
        if (this.input) this.input.value = this.draft;
        this.submit();
      }
    }
  }

  async upload(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      if (!this.api.token) await this.session();
      const { file } = await this.api.req('POST', '/upload', undefined, {
        data: f,
        type: f.type || 'application/octet-stream',
        headers: { 'x-filename': f.name.replace(/[^\w.\- ]+/g, '_') },
      });
      this.pending.push({
        id: file.id,
        name: f.name,
        mime: file.mime || f.type || '',
        size: Number(file.size ?? f.size),
        url: file.url,
      });
      this.render();
    } catch (e) {
      this.notice(e instanceof ApiError ? e.message : this.t.error);
    }
  }

  notice(text: string) {
    this.msgs.push({
      id: `n${Date.now()}`,
      from: 'system',
      type: 'text',
      text,
      citations: [],
      files: [],
      agentName: null,
      at: new Date().toISOString(),
    });
    this.renderMessages();
  }

  async human() {
    try {
      if (!this.api.token) await this.session();
      const res = await this.api.req('POST', '/handoff', {});
      this.botPaused = true;
      if (res.message) this.msgs.push(res.message);
      this.render();
      this.schedulePoll();
    } catch (e) {
      this.notice(e instanceof ApiError ? e.message : this.t.error);
    }
  }

  // ---------- voice ----------
  canVoice() {
    const w = window as any;
    return Boolean(
      w.SpeechRecognition ||
      w.webkitSpeechRecognition ||
      (navigator.mediaDevices && w.MediaRecorder),
    );
  }

  voice() {
    if (this.recording) {
      this.recording.stop();
      return;
    }
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    const done = () => {
      this.recording = null;
      this.render();
      this.input?.focus();
    };
    if (SR) {
      const rec = new SR();
      rec.lang = this.cfg.language === 'auto' ? navigator.language : this.cfg.language;
      rec.interimResults = true;
      const before = this.input.value ? `${this.input.value} ` : '';
      rec.onresult = (e: any) => {
        let text = '';
        for (const r of e.results) text += r[0].transcript;
        this.input.value = before + text;
        this.autosize();
      };
      rec.onend = done;
      rec.onerror = done;
      rec.start();
      this.recording = { stop: () => rec.stop() };
      this.render();
      return;
    }
    // No speech recognition in this browser: record and let the server transcribe.
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      (stream) => {
        const mr = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        const t0 = Date.now();
        mr.ondataavailable = (e) => chunks.push(e.data);
        const timer = setTimeout(() => mr.state === 'recording' && mr.stop(), 60_000);
        mr.onstop = async () => {
          clearTimeout(timer);
          stream.getTracks().forEach((tr) => tr.stop());
          done();
          const blob = new Blob(chunks, { type: (mr.mimeType || 'audio/webm').split(';')[0] });
          try {
            if (!this.api.token) await this.session();
            const { text } = await this.api.req('POST', '/stt', undefined, {
              data: blob,
              type: blob.type,
              headers: { 'x-voice-seconds': String(Math.round((Date.now() - t0) / 1000)) },
            });
            this.input.value = `${this.input.value ? `${this.input.value} ` : ''}${text}`;
            this.autosize();
          } catch (e) {
            this.notice(e instanceof ApiError ? e.message : this.t.error);
          }
        };
        mr.start();
        this.recording = { stop: () => mr.state === 'recording' && mr.stop() };
        this.render();
      },
      () => this.notice(this.t.error),
    );
  }

  ding() {
    if (!this.cfg.sound || this.store.muted) return;
    try {
      const ctx = new AudioContext();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.08, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.25);
    } catch {
      /* audio blocked until the visitor interacts: fine */
    }
  }

  // ---------- sheets ----------
  showSheet(card: HTMLElement | null) {
    this.sheet = card
      ? h(
          'div',
          {
            class: 'sheet',
            onclick: (e: Event) => e.target === this.sheet && this.showSheet(null),
          },
          card,
        )
      : null;
    this.render();
    (this.sheet?.querySelector('input,textarea,button') as HTMLElement | null)?.focus();
  }

  field(label: string, name: string, type: string, value = '') {
    return h(
      'label',
      {},
      label,
      h('input', { name, type, value, autocomplete: name === 'phone' ? 'tel' : name }),
    );
  }

  preChatSheet() {
    const { t, cfg } = this;
    const p = cfg.preChat;
    const form = h(
      'form',
      {
        class: 'card',
        novalidate: true,
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const data = Object.fromEntries(new FormData(form) as any) as Record<string, string>;
          const missing = p.required && Object.entries(data).find(([, v]) => !v.trim());
          form.querySelector('.err')?.remove();
          if (missing) {
            form
              .querySelector(`[name=${missing[0]}]`)
              ?.parentElement?.append(h('span', { class: 'err' }, t.required));
            return;
          }
          try {
            await this.session(data);
            this.save({ profiled: true });
            this.showSheet(null);
          } catch (err) {
            form.append(
              h('span', { class: 'err' }, err instanceof ApiError ? err.message : t.error),
            );
          }
        },
      },
      h('h3', {}, t.preTitle),
      h('p', {}, t.preIntro),
      p.name ? this.field(t.name, 'name', 'text') : null,
      p.email ? this.field(t.email, 'email', 'email') : null,
      p.phone ? this.field(t.phone, 'phone', 'tel') : null,
      h(
        'div',
        { class: 'row' },
        p.required
          ? null
          : h(
              'button',
              {
                type: 'button',
                class: 'btn sec',
                onclick: () => {
                  this.save({ profiled: true });
                  this.showSheet(null);
                },
              },
              t.skip,
            ),
        h('button', { type: 'submit', class: 'btn' }, t.start),
      ),
    );
    this.sheet = h('div', { class: 'sheet' }, form);
  }

  transcriptSheet() {
    const { t } = this;
    const form = h(
      'form',
      {
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const email = (form.querySelector('input') as HTMLInputElement).value.trim();
          try {
            await this.api.req('POST', '/transcript', { email });
            form.replaceChildren(h('h3', {}, t.transcriptSent));
            setTimeout(() => this.showSheet(null), 1500);
          } catch (err) {
            form.append(
              h('span', { class: 'err' }, err instanceof ApiError ? err.message : t.error),
            );
          }
        },
      },
      h('h3', {}, t.transcript),
      this.field(t.emailLabel, 'email', 'email'),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { type: 'button', class: 'btn sec', onclick: () => this.showSheet(null) },
          t.cancel,
        ),
        h('button', { type: 'submit', class: 'btn' }, t.sendTranscript),
      ),
    );
    this.showSheet(form);
  }

  /** "How did we do?" inside the thread once the chat has ended (D-140). */
  rateCard() {
    const { t, cfg } = this;
    if (!cfg.rating || this.busy) return null;
    if (
      this.rateStep === 0 &&
      (!this.askRate || this.store.rated || this.store.noRate === this.convId)
    )
      return null;
    const close = h(
      'button',
      {
        type: 'button',
        class: 'x',
        'aria-label': t.close,
        onclick: () => {
          this.save({ noRate: this.convId });
          this.rateStep = 0;
          this.askRate = false;
          this.renderMessages();
        },
      },
      '×',
    );
    if (this.rateStep === -1) return h('div', { class: 'rin', role: 'status' }, t.rateThanks);
    const send = async (rating: number, comment?: string) => {
      try {
        await this.api.req('POST', '/rating', { rating, ...(comment ? { comment } : {}) });
        this.save({ rated: true });
        this.rateStep = rating <= 3 && !comment ? rating : -1;
      } catch {
        this.rateStep = -1;
      }
      this.renderMessages();
    };
    if (this.rateStep > 0) {
      const n = this.rateStep;
      const ta = h('textarea', { rows: 2, maxlength: 1000, 'aria-label': t.commentLabel });
      return h(
        'form',
        {
          class: 'rin',
          onsubmit: (e: Event) => {
            e.preventDefault();
            const v = ta.value.trim();
            v ? send(n, v) : ((this.rateStep = -1), this.renderMessages());
          },
        },
        h('p', {}, t.commentLabel),
        ta,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn sec',
              onclick: () => {
                this.rateStep = -1;
                this.renderMessages();
              },
            },
            t.skip,
          ),
          h('button', { type: 'submit', class: 'btn' }, t.submit),
        ),
      );
    }
    return h(
      'div',
      { class: 'rin', role: 'group', 'aria-label': t.rateTitle },
      close,
      h('p', {}, t.rateTitle),
      h(
        'div',
        { class: 'stars' },
        ...[1, 2, 3, 4, 5].map((n) =>
          h('button', { type: 'button', 'aria-label': `${n} / 5`, onclick: () => send(n) }, '★'),
        ),
      ),
    );
  }

  rateSheet() {
    const { t } = this;
    let rating = 0;
    const stars = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': t.rateTitle });
    const paint = () =>
      stars.replaceChildren(
        ...[1, 2, 3, 4, 5].map((n) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              'aria-checked': String(n === rating),
              'aria-label': `${n} / 5`,
              class: n <= rating ? 'on' : '',
              onclick: () => {
                rating = n;
                paint();
              },
            },
            '★',
          ),
        ),
      );
    paint();
    const form = h(
      'form',
      {
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          if (!rating) return;
          const comment = (form.querySelector('textarea') as HTMLTextAreaElement).value.trim();
          try {
            await this.api.req('POST', '/rating', { rating, ...(comment ? { comment } : {}) });
            this.save({ rated: true });
            form.replaceChildren(h('h3', {}, t.rateThanks));
            setTimeout(() => this.showSheet(null), 1500);
          } catch (err) {
            form.append(
              h('span', { class: 'err' }, err instanceof ApiError ? err.message : t.error),
            );
          }
        },
      },
      h('h3', { class: 'c' }, t.rateTitle),
      stars,
      h('label', {}, t.commentLabel, h('textarea', { rows: 2, maxlength: 1000 })),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { type: 'button', class: 'btn sec', onclick: () => this.showSheet(null) },
          t.cancel,
        ),
        h('button', { type: 'submit', class: 'btn' }, t.submit),
      ),
    );
    this.showSheet(form);
  }
}

// ---------- bootstrap ----------
(function boot() {
  const script =
    (document.currentScript as HTMLScriptElement | null) ??
    (document.querySelector('script[data-bot][src*="widget"]') as HTMLScriptElement | null);
  if (!script || (window as any).__chatWidgetLoaded) return;
  (window as any).__chatWidgetLoaded = true;
  const key = script.dataset.bot ?? '';
  const mode = (script.dataset.mode ?? 'widget') as Mode;
  const base = script.dataset.api ?? new URL(script.src).origin;
  const w = new Widget(base, key, mode, script.nonce || script.getAttribute('nonce') || '');
  const lift = Number(script.dataset.lift);
  if (lift > 0 && lift < 400) w.lift = Math.round(lift);
  const go = () => {
    const mount =
      (script.dataset.mount && document.querySelector<HTMLElement>(script.dataset.mount)) ||
      document.body;
    w.start(mount)
      .then(() => {
        // Tell the dashboard customiser we're ready for live config.
        if (mode === 'preview' && window.parent !== window)
          window.parent.postMessage({ type: 'widget:ready' }, base);
      })
      .catch((e) => console.warn('[chat widget]', e?.message ?? e));
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', go) : go();

  // Dashboard customiser sends live config while the owner edits.
  if (mode === 'preview') {
    let brandBadge: Config['poweredBy'] | undefined;
    addEventListener('message', (e) => {
      if (e.origin !== base || !w.cfg) return;
      if (e.data?.type === 'widget:popup' && e.data.popup) {
        if (w.isOpen) w.close();
        w.showPopup(e.data.popup, true);
        return;
      }
      if (e.data?.type !== 'widget:config') return;
      if (brandBadge === undefined) brandBadge = w.cfg.poweredBy;
      const c = e.data.config ?? {};
      w.apply({ ...w.cfg, ...c, poweredBy: c.removeBranding ? null : brandBadge });
    });
  }
  (window as any).ChatWidget = {
    open: () => w.open(),
    close: () => w.close(),
    toggle: () => (w.isOpen ? w.close() : w.open()),
    send: (text: string) => w.open().then(() => w.send(String(text))),
  };
})();

export { stripCitations };
