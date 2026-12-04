'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { deviceMark } from './labUtils';
import { disableTouch, enableTouch, hasTouchSession, touchAvailable } from './macTouch';

export default function MacTouchSettings() {
  const t = useTranslations('auth.touch');
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => { setEnabled(hasTouchSession()); touchAvailable().then(setAvailable); }, []);
  if (!available && !enabled) return null;

  async function enable(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMessage('');
    try {
      const r = await fetch('/api/gateway/auth/login', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password, device: deviceMark() }) });
      setPassword('');
      if (!r.ok) { setMessage(t(r.status === 401 ? 'wrong' : 'failed')); return; }
      const result = await r.json();
      if (!result.token) throw new Error('session');
      await enableTouch(result.token);
      setEnabled(true);
    } catch { setMessage(t('failed')); } finally { setBusy(false); }
  }
  return <section className="card meds-card">
    <div className="card__title">Touch ID</div>
    <p>{t(enabled ? 'enabled' : 'intro')}</p>
    {enabled ? <button className="btn btn--ghost" onClick={() => { disableTouch(); setEnabled(false); }}>{t('disable')}</button> :
      <form onSubmit={enable} className="field">
        <label htmlFor="touch-password">{t('password')}</label>
        <input id="touch-password" type="password" autoComplete="current-password" required value={password}
          onChange={e => setPassword(e.target.value)} />
        <button className="btn btn--secondary" disabled={busy || !password}>{t('enable')}</button>
      </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
