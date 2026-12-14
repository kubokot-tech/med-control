'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { apiJson, errorRu } from './api';
import { uploadPdf } from './labReviewQueue';
import type { Draft } from './LabsReviewPanel';

type Preview = { sha256: string; recipient: string; model: string; text: string };

export default function LabAiPreview({ file, sha256, onClose, onDraft }: {
  file: File; sha256: string; onClose: () => void; onDraft: (draft: Draft) => void;
}) {
  const t = useTranslations('labs.upload');
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  async function body() {
    const fd = new FormData();
    const pdf = await uploadPdf(file).catch(() => { throw new Error(t('readFailed')); });
    fd.append('file', pdf);
    return fd;
  }

  useEffect(() => {
    const element = dialog.current!;
    const controller = new AbortController();
    element.showModal();
    async function prepare() {
      const result = await apiJson<Preview>('/api/gateway/labs/commit-pdf?review=ai-preview', {
        method: 'POST', body: await body(), signal: controller.signal,
      });
      if (result.sha256 !== sha256 || !result.text || !result.recipient) throw new Error(t('fileMismatch'));
      if (!controller.signal.aborted) setPreview(result);
    }
    void prepare().catch(e => { if (!controller.signal.aborted) setError(errorRu(e)); });
    return () => { controller.abort(); element.close(); };
  }, [file, sha256]);

  async function submit() {
    if (!preview || sending || !preview.text.trim()) return;
    setSending(true); setError('');
    try {
      const fd = await body();
      fd.append('approval', JSON.stringify({ ...preview, confirmed: true }));
      const result = await apiJson<{ sha256: string; draft: Draft }>('/api/gateway/labs/commit-pdf?review=ai-text', { method: 'POST', body: fd });
      if (result.sha256 !== sha256 || !result.draft) throw new Error(t('fileMismatch'));
      onDraft(result.draft);
    } catch (e) { setError(errorRu(e)); setSending(false); }
  }

  return <dialog ref={dialog} className="lab-ai-preview" aria-labelledby="ai-preview-title"
    onCancel={e => { e.preventDefault(); if (!sending) onClose(); }}>
    <h2 id="ai-preview-title">{t('previewTitle')}</h2>
    {preview ? <>
      <div className="muted">{t('previewRecipient', { recipient: preview.recipient, model: preview.model })}</div>
      <p>{t('previewHint')}</p>
      <textarea className="lab-sample__text" aria-label={t('previewText')} rows={14} spellCheck={false}
        readOnly={sending} value={preview.text} maxLength={100000} onChange={e => setPreview({ ...preview, text: e.target.value })} />
    </> : !error && <p role="status">{t('previewPreparing')}</p>}
    {error && <div role="alert" className="msg msg--error">{error}</div>}
    <div className="lab-layout-actions">
      <button type="button" className="btn btn--ghost" disabled={sending} onClick={onClose}>{t('previewBack')}</button>
      {preview && <button type="button" className="btn btn--primary" disabled={sending || !preview.text.trim()} onClick={submit}>
        {t(sending ? 'aiWorking' : 'previewSend')}
      </button>}
    </div>
  </dialog>;
}
