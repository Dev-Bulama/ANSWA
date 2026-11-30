import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { makeUser, loginAs, getApp, db } from '../helpers/index.js';
import { getSetting, setSetting, setSecret } from '../../src/modules/platform/settings.service.js';
import { setVoiceDriverFactory, mockVoiceDriver } from '../../src/adapters/voice/index.js';
import { attachVoiceGateway } from '../../services/voice-gateway/bridge.js';
import { startCall } from '../../src/modules/receptionist/calls.js';
import { streamToken } from '../../src/modules/receptionist/gateway.js';

const ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['00:00', '23:59']]]),
);
const listen = (server) =>
  new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const until = async (fn, ms = 4000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
};

describe('voice-gateway bridge', () => {
  let appServer;
  let fake;
  let fakePort;
  let appPort;
  const model = []; // messages the fake model received
  let modelSocket;
  const updates = [];
  let savedVoice;

  beforeAll(async () => {
    // Fake realtime model: answers the greeting, then asks to check availability.
    fake = new WebSocketServer({ port: 0 });
    fakePort = await new Promise((r) => fake.on('listening', () => r(fake.address().port)));
    fake.on('connection', (sock, req) => {
      modelSocket = sock;
      model.push({ url: req.url, auth: req.headers.authorization });
      sock.on('message', (d) => {
        const ev = JSON.parse(String(d));
        model.push(ev);
        if (ev.type === 'response.create' && ev.response?.instructions) {
          sock.send(JSON.stringify({ type: 'response.output_audio.delta', delta: 'AAAA' }));
          sock.send(
            JSON.stringify({
              type: 'response.output_audio_transcript.done',
              transcript: 'Thanks for calling!',
            }),
          );
        }
      });
    });
    const cur = await getSetting('voice');
    savedVoice = cur;
    await setSetting('voice', {
      ...cur,
      realtime: { ...cur.realtime, url: `ws://127.0.0.1:${fakePort}` },
    });
    await setSecret('ai.openai.apiKey', 'sk-realtime-test-key-123456789');
    appServer = http.createServer(await getApp());
    attachVoiceGateway(appServer, {
      path: '/voice/stream',
      appUrl: 'http://127.0.0.1:0',
      log: { warn() {} },
    });
    appPort = await listen(appServer);
    // Re-attach now that we know the port (the bridge calls the app over HTTP).
    appServer.removeAllListeners('upgrade');
    attachVoiceGateway(appServer, {
      path: '/voice/stream',
      appUrl: `http://127.0.0.1:${appPort}`,
      log: { warn() {} },
    });
    setVoiceDriverFactory(() => ({
      ...mockVoiceDriver(),
      async updateCall(sid, twiml) {
        updates.push({ sid, twiml });
      },
    }));
  });

  afterAll(async () => {
    setVoiceDriverFactory(null);
    await setSecret('ai.openai.apiKey', '');
    await setSetting('voice', savedVoice);
    await new Promise((r) => fake.close(r));
    await new Promise((r) => appServer.close(r));
  });

  it('bridges audio, transcripts and tool calls', async () => {
    const owner = await makeUser({ name: 'Gateway Test' });
    const a = await loginAs(owner);
    const W = (p) => `/api/w/${owner.ws.public_id}${p}`;
    await a.post(W('/bots')).send({ name: 'Desk' });
    await a.put(W('/bookings-settings')).send({ hours: ALL_WEEK, slotStep: 60, minNoticeHours: 1 });
    await a.post(W('/services')).send({ name: 'Boiler service', durationMin: 60, price: 0 });
    await a.patch(W('/receptionist/settings')).send({ transfer: { number: '+2348030000001' } });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const call = await startCall(ws, {
      number: null,
      from: '+2348030000002',
      to: '+2347010000000',
      sid: 'CAgw1',
      engine: 'realtime',
    });

    const twilio = new WebSocket(`ws://127.0.0.1:${appPort}/voice/stream`);
    const fromGateway = [];
    twilio.on('message', (d) => fromGateway.push(JSON.parse(String(d))));
    await new Promise((r) => twilio.on('open', r));
    twilio.send(JSON.stringify({ event: 'connected' }));
    twilio.send(
      JSON.stringify({
        event: 'start',
        start: {
          streamSid: 'MZ1',
          callSid: 'CAgw1',
          customParameters: { callId: call.public_id, token: streamToken(call.public_id) },
        },
      }),
    );

    await until(() => model.find((m) => m.type === 'session.update'));
    const conn = model[0];
    expect(conn.url).toMatch(/\?model=gpt-realtime/);
    expect(conn.auth).toBe('Bearer sk-realtime-test-key-123456789');
    const su = model.find((m) => m.type === 'session.update').session;
    expect(su.audio.input.format.type).toBe('audio/pcmu');
    expect(su.audio.output.format.type).toBe('audio/pcmu');
    expect(su.audio.input.turn_detection.type).toBe('server_vad');
    expect(su.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'check_availability',
        'book_appointment',
        'transfer_call',
        'end_call',
      ]),
    );
    expect(su.instructions).toMatch(/Gateway Test Co/);

    // Model audio → Twilio media frame on the right stream.
    await until(() => fromGateway.find((m) => m.event === 'media'));
    expect(fromGateway.find((m) => m.event === 'media')).toMatchObject({
      streamSid: 'MZ1',
      media: { payload: 'AAAA' },
    });

    // Caller audio → input_audio_buffer.append.
    twilio.send(JSON.stringify({ event: 'media', media: { payload: 'f/9/' } }));
    await until(() => model.find((m) => m.type === 'input_audio_buffer.append'));

    // Barge-in clears Twilio's buffer.
    modelSocket.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await until(() => fromGateway.find((m) => m.event === 'clear'));

    // Caller transcript is logged.
    modelSocket.send(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'Can I book a boiler service?',
      }),
    );
    // Tool call → app → function_call_output + response.create.
    modelSocket.send(
      JSON.stringify({
        type: 'response.function_call_arguments.done',
        call_id: 'fc1',
        name: 'check_availability',
        arguments: '{"service":"boiler"}',
      }),
    );
    const out = await until(() => model.find((m) => m.type === 'conversation.item.create'));
    expect(out.item.call_id).toBe('fc1');
    const result = JSON.parse(out.item.output);
    expect(result.service).toBe('Boiler service');
    expect(result.slots).toHaveLength(3);
    // Book the first slot.
    modelSocket.send(
      JSON.stringify({
        type: 'response.function_call_arguments.done',
        call_id: 'fc2',
        name: 'book_appointment',
        arguments: JSON.stringify({ slot_id: result.slots[0].id, name: 'Kemi Bello' }),
      }),
    );
    await until(() =>
      model.find((m) => m.type === 'conversation.item.create' && m.item.call_id === 'fc2'),
    );
    // Transfer → Twilio call updated with <Dial>.
    modelSocket.send(
      JSON.stringify({
        type: 'response.function_call_arguments.done',
        call_id: 'fc3',
        name: 'transfer_call',
        arguments: '{"reason":"wants a person"}',
      }),
    );
    await until(() => updates.length, 6000);
    expect(updates[0].twiml).toMatch(/<Dial[^>]*>\+2348030000001<\/Dial>/);

    twilio.send(JSON.stringify({ event: 'stop' }));
    const done = await until(async () => {
      const c = await db('calls').where({ id: call.id }).first();
      return JSON.parse(typeof c.state === 'string' ? c.state : JSON.stringify(c.state))
        .realtimeMetered
        ? c
        : null;
    });
    const transcript =
      typeof done.transcript === 'string' ? JSON.parse(done.transcript) : done.transcript;
    expect(transcript.map((t) => t.role)).toEqual(expect.arrayContaining(['ai', 'caller']));
    // The booking made earlier in the call wins over the later transfer.
    expect(done.outcome).toBe('booked');
    expect(done.transferred_to).toBe('+2348030000001');
    expect(done.booking_id).toBeTruthy();
    expect(
      await db('usage_events').where({ workspace_id: ws.id, kind: 'voice' }).first(),
    ).toBeTruthy();
  }, 20_000);

  it('speaks Telnyx’s stream format (stream_id, parameters on the URL)', async () => {
    const owner = await makeUser({ name: 'Telnyx Stream' });
    const ws = await db('workspaces').where({ id: owner.ws.id }).first();
    const call = await startCall(ws, {
      number: null,
      from: '+13125550111',
      to: '+13125550142',
      sid: 'v3:stream-1',
      engine: 'realtime',
    });
    const before = model.length;
    const qs = new URLSearchParams({ callId: call.public_id, token: streamToken(call.public_id) });
    const tx = new WebSocket(`ws://127.0.0.1:${appPort}/voice/stream?${qs}`);
    const got = [];
    tx.on('message', (d) => got.push(JSON.parse(String(d))));
    await new Promise((r) => tx.on('open', r));
    tx.send(JSON.stringify({ event: 'connected', version: '1.0.0' }));
    tx.send(
      JSON.stringify({
        event: 'start',
        sequence_number: '1',
        start: {
          call_control_id: 'v3:stream-1',
          from: '+13125550111',
          to: '+13125550142',
          media_format: { encoding: 'PCMU', sample_rate: 8000, channels: 1 },
        },
        stream_id: '32DE0DEA-53CB-4B21-89A4-9E1819C043BC',
      }),
    );
    await until(() => model.slice(before).find((m) => m.type === 'session.update'));
    await until(() => got.find((m) => m.event === 'media'));
    expect(got.find((m) => m.event === 'media')).toEqual({
      event: 'media',
      stream_id: '32DE0DEA-53CB-4B21-89A4-9E1819C043BC',
      media: { payload: 'AAAA' },
    });
    tx.send(
      JSON.stringify({
        event: 'media',
        sequence_number: '2',
        media: { track: 'inbound', chunk: '1', timestamp: '20', payload: 'f/9/' },
        stream_id: '32DE0DEA-53CB-4B21-89A4-9E1819C043BC',
      }),
    );
    await until(() =>
      model.slice(before).find((m) => m.type === 'input_audio_buffer.append' && m.audio === 'f/9/'),
    );
    modelSocket.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    await until(() => got.find((m) => m.event === 'clear'));
    expect(got.find((m) => m.event === 'clear')).toEqual({
      event: 'clear',
      stream_id: '32DE0DEA-53CB-4B21-89A4-9E1819C043BC',
    });
    tx.send(JSON.stringify({ event: 'stop', stream_id: '32DE0DEA-53CB-4B21-89A4-9E1819C043BC' }));
    await new Promise((r) => tx.on('close', r));
  });

  it('rejects streams with a bad token', async () => {
    const twilio = new WebSocket(`ws://127.0.0.1:${appPort}/voice/stream`);
    await new Promise((r) => twilio.on('open', r));
    const before = model.length;
    twilio.send(
      JSON.stringify({
        event: 'start',
        start: {
          streamSid: 'MZ2',
          customParameters: { callId: '01JZZZZZZZZZZZZZZZZZZZZZZZ', token: '9999999999.bad' },
        },
      }),
    );
    await new Promise((r) => twilio.on('close', r));
    expect(model.length).toBe(before);
  });
});
