import { io } from 'socket.io-client';

let socket = null;

/** One shared Socket.IO connection for the dashboard (falls back to long-polling automatically). */
export function getSocket() {
  if (!socket) {
    const s = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['polling', 'websocket'],
    });
    // Use the local `s`: callbacks can fire after disconnectSocket() cleared the shared one.
    s.on('connect', () => {
      s.io.engine?.once('upgrade', (t) => s.connected && s.emit('transport:report', t.name));
    });
    socket = s;
  }
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
