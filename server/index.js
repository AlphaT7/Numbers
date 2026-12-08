import { buildApp } from './app.js';
import { bootstrapAdmin } from './db.js';
import { attachSync } from './sync.js';

const app = await buildApp();
await bootstrapAdmin(app.log);
attachSync(app.server);
await app.listen({ port: Number(process.env.PORT) || 3000, host: '0.0.0.0' });
