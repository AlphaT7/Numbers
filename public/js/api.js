let csrf = '';
export const setCsrf = (t) => { csrf = t; };
export const hasCsrf = () => !!csrf;

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: { ...(body && { 'content-type': 'application/json' }), ...(csrf && { 'x-csrf-token': csrf }) },
      body: body && JSON.stringify(body),
      credentials: 'same-origin'
    });
  } catch {
    throw Object.assign(new Error('You are offline.'), { offline: true });   // network failure, not an HTTP error
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || data.message || 'Something went wrong.'), { status: res.status });
  return data;
}
