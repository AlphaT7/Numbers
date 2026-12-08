import { createMergeableStore } from 'tinybase';
import { createDurableObjectSqlStoragePersister } from 'tinybase/persisters/persister-durable-object-sql-storage';
import { WsServerDurableObject } from 'tinybase/synchronizers/synchronizer-ws-server-durable-object';

export { PasswordCrypto } from '../../cloudflare/password-crypto.js';

export class ReadingsDurableObject extends WsServerDurableObject {
  createPersister() {
    return createDurableObjectSqlStoragePersister(createMergeableStore(), this.ctx.storage.sql);
  }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === '/health') return new Response('ok');
    return env.READINGS.get(env.READINGS.idFromName('user:1')).fetch(request);
  }
};
