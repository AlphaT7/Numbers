import { DurableObject } from 'cloudflare:workers';
import { hashPassword, verifyPassword } from '../server/crypto.js';

export class PasswordCrypto extends DurableObject {
  async hash(password) {
    return hashPassword(password);
  }

  async verify(password, storedHash) {
    return verifyPassword(password, storedHash);
  }
}
