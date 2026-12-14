/** Shared by the gateway and the standalone administrator CLI. Never send text or credentials via plain HTTP off-device. */
export function sampleEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const local = /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return { url: url.origin + url.pathname.replace(/\/+$/, ''), local };
}
