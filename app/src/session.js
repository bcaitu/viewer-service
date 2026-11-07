// the same key as the OHIF build, so a doctor's open tab survives switching between the two
const KEY = 'omni-viewer-token';
let memory = null;

const store = () => { try { return window.sessionStorage; } catch { return null; } };

// the link carries the token after "#", which the browser never sends to a server; older links had it in the query
export function captureToken() {
  const url = new URL(window.location.href);
  const fromHash = new URLSearchParams(url.hash.slice(1)).get('token');
  const fromUrl = fromHash ?? url.searchParams.get('token');
  if (!fromUrl) return;
  memory = fromUrl;
  store()?.setItem(KEY, fromUrl);
  // a token left in the address bar would travel with any copied link
  url.searchParams.delete('token');
  url.hash = '';
  window.history.replaceState(window.history.state, '', url.toString());
}

export const token = () => memory ?? store()?.getItem(KEY) ?? null;

export const authHeader = () => (token() ? { Authorization: `Bearer ${token()}` } : {});

export async function api(path, init = {}) {
  const r = await fetch(`/api/v1/viewer${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeader(), ...(init.headers ?? {}) },
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    const { detail } = body;
    throw new Error(typeof detail === 'string' ? detail
      : Array.isArray(detail) ? detail.map((d) => d.msg).join('; ') : `the server answered ${r.status}`);
  }
  return r.json();
}
