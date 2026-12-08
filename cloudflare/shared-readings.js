export async function sharedReadingsId(env) {
  const value = env.SHARED_READINGS_SOURCE_ID;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('SHARED_READINGS_SOURCE_ID must be configured as a user ID.');
  }
  const user = await env.numbers.prepare('SELECT id FROM users WHERE id = ?').bind(Number(value)).first();
  if (!user) throw new Error('The shared readings source account does not exist.');
  return value;
}
