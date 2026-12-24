const KEY = 'viewer-service-token';
let memory = null;

const store = () => { try { return window.sessionStorage; } catch { return null; } };

export function captureToken() {
  const url = new URL(window.location.href);
  const fromUrl = new URLSearchParams(url.hash.slice(1)).get('token');
  if (!fromUrl) return;
  memory = fromUrl;
  store()?.setItem(KEY, fromUrl);
  url.hash = '';
  window.history.replaceState(window.history.state, '', url.toString());
}

export const token = () => memory ?? store()?.getItem(KEY) ?? null;

export function sessionExpired() {
  if (window.parent !== window) window.parent.postMessage({ type: 'omni-viewer:session-expired' }, '*');
}

function expiresAt() {
  try {
    const payload = token().split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).exp * 1000;
  } catch { return null; }
}

export function watchExpiry(onExpired) {
  const at = token() && expiresAt();
  if (!at) return;
  setTimeout(() => { sessionExpired(); onExpired?.(); }, Math.max(0, Math.min(at - Date.now(), 2 ** 31 - 1)));
}

export function reopenWith(params) {
  const url = new URL(window.location.href);
  Object.entries(params).forEach(([k, v]) => (v == null ? url.searchParams.delete(k) : url.searchParams.set(k, v)));
  if (token()) url.hash = `token=${token()}`;
  window.location.replace(url.toString());
}

export const authHeader = () => (token() ? { Authorization: `Bearer ${token()}` } : {});

export async function api(path, init = {}) {
  const r = await fetch(`/api/v1/viewer${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeader(), ...(init.headers ?? {}) },
  });
  if (!r.ok) {
    if (r.status === 401) sessionExpired();
    const body = await r.json().catch(() => ({}));
    const { detail } = body;
    throw new Error(typeof detail === 'string' ? detail
      : Array.isArray(detail) ? detail.map((d) => d.msg).join('; ') : `the server answered ${r.status}`);
  }
  return r.json();
}
