export function parseD1Binding(content) {
  let config;
  try {
    config = JSON.parse(`{${content.trim().replace(/,\s*$/, '')}}`);
  } catch {
    throw new Error('D1 binding must contain a valid JSON "d1_databases" configuration fragment.');
  }
  if (Object.keys(config).length !== 1 || !Array.isArray(config.d1_databases) || config.d1_databases.length !== 1) {
    throw new Error('D1 binding must contain exactly one d1_databases binding.');
  }
  const binding = config.d1_databases[0];
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      Object.keys(binding).some((key) => !['binding', 'database_name', 'database_id'].includes(key)) ||
      binding.binding !== 'numbers' ||
      typeof binding.database_name !== 'string' || !binding.database_name.trim() ||
      typeof binding.database_id !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(binding.database_id)) {
    throw new Error('D1 binding must specify binding numbers, a database_name, and a valid database_id.');
  }
  return { binding: 'numbers', database_name: binding.database_name, database_id: binding.database_id };
}
