/**
 * Socket.IO server. Single process, so no adapter is needed (D-011).
 * Rooms: user:<id>, ws:<workspaceId>. Dashboard sockets authenticate with the
 * session cookie. Transport stats feed the "do real WebSockets work on this
 * host?" health check.
 */
import { Server } from 'socket.io';
import { db } from '../db/knex.js';
import { logger } from '../lib/logger.js';

let io = null;

export const transportStats = {
  connections: 0,
  websocket: 0,
  polling: 0,
  upgrades: 0,
  lastWebsocketAt: null,
  lastPollingAt: null,
};

export function attachRealtime(httpServer, sessionMiddleware) {
  io = new Server(httpServer, {
    path: '/socket.io',
    transports: ['polling', 'websocket'],
    cors: { origin: false },
    serveClient: false,
  });
  io.engine.use(sessionMiddleware);

  io.use(async (socket, next) => {
    const userId = socket.request.session?.userId;
    if (!userId) return next(new Error('unauthorized'));
    const device = await db('user_sessions')
      .where({ sid: socket.request.sessionID })
      .first('revoked_at');
    if (!device || device.revoked_at) return next(new Error('unauthorized'));
    socket.data.userId = Number(userId);
    next();
  });

  io.on('connection', (socket) => {
    transportStats.connections++;
    const t = socket.conn.transport.name;
    transportStats[t] = (transportStats[t] ?? 0) + 1;
    if (t === 'websocket') transportStats.lastWebsocketAt = new Date();
    else transportStats.lastPollingAt = new Date();
    socket.conn.once('upgrade', () => {
      transportStats.upgrades++;
      transportStats.lastWebsocketAt = new Date();
    });

    socket.join(`user:${socket.data.userId}`);

    socket.on('workspace:join', async (publicId, ack) => {
      try {
        const row = await db('workspaces as w')
          .join('workspace_members as m', 'm.workspace_id', 'w.id')
          .where({ 'w.public_id': String(publicId), 'm.user_id': socket.data.userId })
          .whereNull('w.deleted_at')
          .first('w.id');
        if (!row) return ack?.({ ok: false });
        for (const room of socket.rooms) if (room.startsWith('ws:')) socket.leave(room);
        socket.join(`ws:${row.id}`);
        ack?.({ ok: true, transport: socket.conn.transport.name });
      } catch (err) {
        logger.warn({ err }, 'workspace:join failed');
        ack?.({ ok: false });
      }
    });

    // The client reports the transport it ended up on (after a possible upgrade).
    socket.on('transport:report', (name) => {
      if (name === 'websocket') transportStats.lastWebsocketAt = new Date();
    });
  });
  return io;
}

export function emitToUser(userId, event, payload) {
  io?.to(`user:${userId}`).emit(event, payload);
}

export function emitToWorkspace(workspaceId, event, payload) {
  io?.to(`ws:${workspaceId}`).emit(event, payload);
}

export function realtimeHealth() {
  const wsRecently =
    transportStats.lastWebsocketAt &&
    Date.now() - new Date(transportStats.lastWebsocketAt).getTime() < 24 * 3600_000;
  return {
    attached: Boolean(io),
    connectedClients: io ? io.engine.clientsCount : 0,
    websocketWorks: transportStats.connections === 0 ? null : Boolean(wsRecently),
    ...transportStats,
  };
}

export async function closeRealtime() {
  if (io) await new Promise((r) => io.close(() => r()));
  io = null;
}
