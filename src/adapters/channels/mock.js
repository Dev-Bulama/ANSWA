/**
 * Demo channel driver: sending records the message and simulates delivery and
 * read receipts. Used for "demo numbers" (Demo Mode) and in tests.
 */
import crypto from 'node:crypto';

export const mockOutbox = [];

export function mockChannelDriver(kind) {
  return {
    kind,
    isMock: true,
    async send(msg) {
      const externalId = `demo_${crypto.randomBytes(8).toString('hex')}`;
      mockOutbox.push({ kind, externalId, ...msg });
      if (mockOutbox.length > 500) mockOutbox.shift();
      return { externalId, simulateStatuses: true };
    },
    async markRead() {},
    async fetchMedia(ref) {
      // The simulator's pretend voice note (D-220).
      if (ref === 'demo:voice') return { buffer: Buffer.alloc(4096, 3), mime: 'audio/ogg' };
      throw Object.assign(new Error('Demo channels have no media server'), { permanent: true });
    },
    /** WhatsApp Flows (D-143): demo numbers "publish" straight away. */
    async createFlow({ flowJson }) {
      if (!flowJson?.screens?.length) throw new Error('Invalid Flow JSON');
      return { id: `demo_flow_${crypto.randomBytes(4).toString('hex')}` };
    },
    async createTemplate() {
      return { externalId: `demo_tpl_${crypto.randomBytes(4).toString('hex')}`, status: 'pending' };
    },
    async templateStatuses() {
      return null; // demo templates are approved by a background job
    },
    async check() {
      return { address: null, name: 'Demo' };
    },
  };
}
