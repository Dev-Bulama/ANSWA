import { io } from 'socket.io-client';

let socket = null;

/** One shared Socket.IO connection for the dashboard (falls back to long-polling automatically). */
export function getSocket() {
  if (!socket) {
    socket = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['polling', 'websocket'],
    });
    socket.on('connect', () => {
      socket.io.engine.once('upgrade', (t) => socket.emit('transport:report', t.name));
    });
  }
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
