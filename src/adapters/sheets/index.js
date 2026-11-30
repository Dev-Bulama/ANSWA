/**
 * Google Sheets adapter: append rows with a service account (the customer
 * shares their sheet with the service account's email). OAuth uses the
 * JWT-bearer grant signed RS256 with node:crypto; base URLs and scope come from
 * settings (Admin → Integrations). The mock driver is used in Demo Mode/tests.
 */
import crypto from 'node:crypto';
import { providerFetch } from '../http.js';
import { AppError } from '../../lib/errors.js';

const b64url = (v) =>
  Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const tokenCache = new Map();

export function parseServiceAccount(raw) {
  let j;
  try {
    j = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new AppError('VALIDATION_FAILED', 'Paste the whole service account JSON key file', 422, {
      details: { fields: { serviceAccount: 'Not valid JSON' } },
    });
  }
  if (!j?.client_email || !j?.private_key || !/BEGIN PRIVATE KEY/.test(j.private_key))
    throw new AppError('VALIDATION_FAILED', 'That JSON has no client_email/private_key', 422, {
      details: { fields: { serviceAccount: 'Missing client_email or private_key' } },
    });
  return { client_email: j.client_email, private_key: j.private_key };
}

export function googleSheetsDriver(sa, cfg) {
  async function token() {
    const cached = tokenCache.get(sa.client_email);
    if (cached && cached.exp > Date.now() + 60_000) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: sa.client_email, scope: cfg.scope, aud: cfg.tokenUrl, iat: now, exp: now + 3600 })}`;
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key)
      .toString('base64url');
    const { json } = await providerFetch(cfg.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }).toString(),
    });
    tokenCache.set(sa.client_email, {
      token: json.access_token,
      exp: Date.now() + (json.expires_in ?? 3600) * 1000,
    });
    return json.access_token;
  }
  const base = cfg.baseUrl.replace(/\/+$/, '');
  return {
    name: 'google',
    async title(spreadsheetId) {
      const { json } = await providerFetch(
        `${base}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title`,
        { headers: { authorization: `Bearer ${await token()}` } },
      );
      return json?.properties?.title ?? null;
    },
    /** RAW input: cell text is stored as-is, never evaluated as a formula. */
    async append(spreadsheetId, sheetName, rows) {
      const range = encodeURIComponent(`${sheetName}!A1`);
      await providerFetch(
        `${base}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
          body: JSON.stringify({ values: rows }),
        },
      );
    },
  };
}

/** Demo Mode: remembers appended rows in memory so the flow can be tried. */
export const mockRows = [];
export function mockSheetsDriver() {
  return {
    name: 'mock',
    async title() {
      return 'Demo spreadsheet';
    },
    async append(spreadsheetId, sheetName, rows) {
      mockRows.push(...rows.map((r) => ({ spreadsheetId, sheetName, row: r })));
    },
  };
}
