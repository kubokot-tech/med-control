const credential = 'mc_touch_session';
const tokenKey = 'dtc_token';

async function native(mode: string, input = ''): Promise<string> {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw new Error('unavailable');
  const result = await invoke('touch_session', { mode, input });
  if (typeof result !== 'string' || !result) throw new Error('unavailable');
  return result;
}

export const hasTouchSession = () => localStorage.getItem(credential) !== null;
export const touchAvailable = () => native('available').then(v => v === 'yes', () => false);
export function sessionToken() {
  return hasTouchSession() ? sessionStorage.getItem(tokenKey) : localStorage.getItem(tokenKey);
}
export function clearToken() {
  sessionStorage.removeItem(tokenKey);
  localStorage.removeItem(tokenKey);
}

export async function enableTouch(token: string) {
  const encrypted = await native('enroll', token);
  sessionStorage.setItem(tokenKey, token);
  localStorage.removeItem(tokenKey);
  localStorage.setItem(credential, encrypted);
}

export function disableTouch() {
  const active = sessionStorage.getItem(tokenKey);
  if (active) localStorage.setItem(tokenKey, active);
  localStorage.removeItem(credential);
  sessionStorage.removeItem(tokenKey);
}

export async function storeToken(token: string) {
  if (!hasTouchSession()) { localStorage.setItem(tokenKey, token); return; }
  sessionStorage.setItem(tokenKey, token);
  const old = localStorage.getItem(credential);
  try {
    const next = await native('seal', token);
    if (localStorage.getItem(credential) === old && sessionStorage.getItem(tokenKey) === token)
      localStorage.setItem(credential, next);
  } catch { /* Password login still works when Touch ID is temporarily unavailable. */ }
}

export async function unlockTouch() {
  const encrypted = localStorage.getItem(credential);
  if (!encrypted) throw new Error('unavailable');
  const token = await native('open', encrypted);
  const response = await fetch('/api/gateway/auth/me', {
    headers: { Authorization: 'Bearer ' + token }, cache: 'no-store',
  });
  if (!response.ok || localStorage.getItem(credential) !== encrypted) throw new Error('session');
  sessionStorage.setItem(tokenKey, token);
}
