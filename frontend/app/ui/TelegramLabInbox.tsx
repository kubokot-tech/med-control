'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { apiFetch } from './labUtils';

type Ticket = { id: string; filename: string; sha256: string };
const endpoint = '/api/gateway/labs/telegram';

export default function TelegramLabInbox({ requested, disabled, onOpen }: {
  requested: string | null; disabled: boolean; onOpen: (entry: Ticket, file: File) => void;
}) {
  const t = useTranslations('labs.upload');
  const [items, setItems] = useState<Ticket[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Clearing the deep link can reload the list before IndexedDB has acknowledged the transfer.
  const opened = useRef(new Set<string>());
  const open = useRef(onOpen);
  open.current = onOpen;

  async function review(item: Ticket, signal?: AbortSignal) {
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch(endpoint + '/' + item.id + '/review', { method: 'POST', signal });
      if (!result.ok) throw new Error();
      const pdf = new File([await result.blob()], item.filename, { type: 'application/pdf' });
      if (signal?.aborted) return;
      open.current(item, pdf);
      opened.current.add(item.id);
      setItems(prev => prev.filter(row => row.id !== item.id));
      if (requested === item.id) window.history.replaceState(null, '', '/labs/upload');
    } catch {
      if (!signal?.aborted) setError(t('telegramMissing'));
    } finally { if (!signal?.aborted) setBusy(false); }
  }

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_STATIC_EXPORT === '1') return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const response = await apiFetch(endpoint, { signal });
      if (!response.ok) throw new Error();
      const { files }: { files: Ticket[] } = await response.json();
      if (signal.aborted) return;
      setItems(files.filter(item => !opened.current.has(item.id)));
      if (requested) {
        const match = files.find(item => item.id === requested);
        if (match) await review(match, signal);
        else setError(t('telegramMissing'));
      }
    }
    void load().catch(() => { if (!signal.aborted && requested) setError(t('telegramMissing')); });
    return () => controller.abort();
  }, [requested]);

  if (!items.length && !error) return null;
  return <section className="card meds-card" style={{ marginBottom: 16 }}>
    <div className="card__title">{t('telegramInbox')}</div>
    {error && <p role="alert">{error}</p>}
    {items.map(item => <div key={item.id} className="meds-card__row" style={{ flexWrap: 'wrap', gap: 8 }}>
      <span style={{ overflowWrap: 'anywhere' }}>{item.filename}</span>
      <button type="button" className="btn btn--secondary" disabled={busy || disabled}
        onClick={() => void review(item)}>{t('telegramReview')}</button>
    </div>)}
  </section>;
}
