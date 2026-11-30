/**
 * Standalone voice gateway (VOICE_GATEWAY_MODE=external). Run it anywhere that
 * accepts WebSockets (e.g. a small VPS or a container) and point Admin → Voice →
 * gateway URL at it. Needs only APP_URL (the main app) and PORT.
 */
import http from 'node:http';
import { attachVoiceGateway } from './bridge.js';

const appUrl = process.env.APP_URL;
if (!appUrl) {
  console.error('Set APP_URL to the main app, e.g. https://app.example.com');
  process.exit(1);
}
const server = http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  res.statusCode = 404;
  res.end();
});
attachVoiceGateway(server, { path: '/stream', appUrl });
server.listen(Number(process.env.PORT ?? 8080), () =>
  process.stdout.write(`voice-gateway on :${server.address().port}\n`),
);
