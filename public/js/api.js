// Thin fetch wrapper. Errors carry status, an i18n key and field errors.
export class ApiError extends Error {
  constructor(status, key, fieldErrors, data) {
    super(key);
    this.status = status;
    this.key = key;
    this.fieldErrors = fieldErrors || null;
    this.data = data || null;   // the whole error answer (e.g. a suggested value)
  }
}

async function request(method, url, body) {
  let res;
  try {
    res = await fetch(`/api${url}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError(0, 'error.network');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 422) throw new ApiError(422, 'validation.fixErrors', data.errors, data);
    throw new ApiError(res.status, data.error || 'error.server');
  }
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url)
};
