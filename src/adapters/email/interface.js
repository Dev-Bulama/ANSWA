/**
 * EmailSender contract. Every driver exports a factory returning this shape.
 *
 * @typedef {object} OutgoingEmail
 * @property {string} from        "Name <addr@domain>"
 * @property {string|string[]} to
 * @property {string} subject
 * @property {string} html
 * @property {string} [text]
 * @property {string} [replyTo]
 * @property {Record<string,string>} [headers]
 *
 * @typedef {object} EmailSender
 * @property {string} name
 * @property {boolean} isMock
 * @property {(msg: OutgoingEmail) => Promise<{id: string}>} send
 * @property {() => Promise<{ok: boolean, detail: string}>} verify   Test Connection
 */
export {};
