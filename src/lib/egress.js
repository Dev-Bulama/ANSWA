/**
 * The IP addresses this server uses for outgoing requests (what providers such as VTpass see and
 * whitelist). On shared hosting this is often NOT the website's IP, and it can be IPv6. Asked from a
 * public "what is my IP" service, cached for 10 minutes; null when it can't be found.
 */
import { providerFetch } from '../adapters/http.js';

let cache = null;
const TTL = 10 * 60_000;

async function ask(url) {
  try {
    const { json } = await providerFetch(url, { timeoutMs: 5000 });
    return typeof json?.ip === 'string' && json.ip.length < 64 ? json.ip : null;
  } catch {
    return null;
  }
}

/** { v4, v6 } outgoing addresses (either may be null). */
export async function outgoingIps() {
  if (cache && Date.now() - cache.at < TTL) return cache.ips;
  const [v4, v6] = await Promise.all([
    ask('https://api.ipify.org?format=json'),
    ask('https://api6.ipify.org?format=json'),
  ]);
  const ips = { v4, v6: v6 && v6 !== v4 ? v6 : null };
  cache = { at: Date.now(), ips };
  return ips;
}

export function clearEgressCache() {
  cache = null;
}
