// WebSocket sync. Each signed-in user may open only /sync/<their own id>; TinyBase merges changes
// and saves that user's store to its own table in the SQLite file.
import { WebSocketServer } from 'ws';
import { createMergeableStore } from 'tinybase';
import { createWsServer } from 'tinybase/synchronizers/synchronizer-ws-server';
import { createSqliteNodePersister } from 'tinybase/persisters/persister-sqlite-node';
import { db } from './db.js';
import { getSession } from './session.js';
import { COOKIE } from './config.js';

const cookieValue = (header = '', name) =>
  header.split(';').map((p) => p.trim().split('=')).find(([k]) => k === name)?.[1];

export function attachSync(httpServer) {
  const wss = new WebSocketServer({ noServer: true });

  const sync = createWsServer(wss, (pathId) => {
    const id = /^sync\/(\d+)$/.exec(pathId)?.[1];
    if (!id) return undefined;
    return createSqliteNodePersister(createMergeableStore(), db, { mode: 'json', storeTableName: `store_${id}` });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const reject = (code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    const path = new URL(req.url, 'http://localhost').pathname;

    const m = /^\/sync\/(\d+)$/.exec(path);
    if (!m) return reject(404, 'Not Found');
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return reject(403, 'Forbidden');
    const session = getSession(cookieValue(req.headers.cookie, COOKIE));
    if (!session) return reject(401, 'Unauthorized');
    if (String(session.id) !== m[1]) return reject(403, 'Forbidden');
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  return () => sync.destroy();
}
