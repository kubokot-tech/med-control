'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { LANGUAGES, type Language } from '../i18n/messages';
import { apiJson } from './api';
import { readLabCheckpoint, uploadPdf, writeLabCheckpoint } from './labReviewQueue';

type Saved = { inserted: number; already: boolean; sha256: string; documentId: string; labName?: string; docDate?: string };
type Host = {
  file: File;
  language: string;
  messages: Record<string, string>;
  hash: (bytes: Uint8Array) => Promise<string>;
  restore: () => ReturnType<typeof readLabCheckpoint>;
  recognize: (image: Blob) => Promise<object>;
  checkpoint: (value: Record<string, unknown>) => Promise<void>;
  save: (draft: { sha256: string }) => Promise<void>;
};

export default function LabLayoutReview({ entryId, file, sha256, active, disabled, aiAction, onOpen, onClose, onSaved }: {
  entryId: string; file: File; sha256: string; active: boolean; disabled?: boolean; aiAction: ReactNode; onOpen: () => void; onClose: () => void; onSaved: (result: Saved) => void;
}) {
  const t = useTranslations('labs.upload');
  const language = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const [html, setHtml] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const saved = useRef(onSaved);
  useLayoutEffect(() => { saved.current = onSaved; }, [onSaved]);

  useEffect(() => {
    if (!active || html) return;
    const controller = new AbortController();
    setFailed(false);
    fetch('/lab-review/workspace.txt', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const template = await response.text();
      if (!template.includes('id="report-details"')) throw new Error();
      setHtml(template);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, html, attempt]);

  useEffect(() => {
    if (active && !dialog.current?.open) dialog.current?.showModal();
    if (!active && dialog.current?.open) dialog.current.close();
  }, [active]);

  const host: Host = {
    file, language, messages: LANGUAGES[language as Language].hitl,
    restore: () => readLabCheckpoint(entryId),
    checkpoint: value => writeLabCheckpoint(entryId, value),
    recognize(image) {
      const body = new FormData();
      body.append('file', image, 'page.png');
      return apiJson('/api/gateway/labs/recognize-page', { method: 'POST', body });
    },
    async hash(bytes) {
      // Plain HTTP on a home LAN does not expose SubtleCrypto.
      const { sha256 } = await import('@noble/hashes/sha256');
      const { bytesToHex } = await import('@noble/hashes/utils');
      return bytesToHex(sha256(bytes));
    },
    async save(draft) {
      if (draft.sha256 !== sha256) throw new Error(t('fileMismatch'));
      setSaving(true);
      try {
        const body = new FormData();
        body.append('draft', JSON.stringify(draft));
        const pdf = await uploadPdf(file).catch(() => { throw new Error(t('readFailed')); });
        body.append('file', pdf);
        saved.current(await apiJson<Saved>('/api/gateway/labs/commit-layout', { method: 'POST', body }));
      } finally { setSaving(false); }
    },
  };
  return <>
    <button className="btn btn--primary" type="button" disabled={disabled} onClick={onOpen}>{t('openLayout')}</button>
    {aiAction}
    <dialog ref={dialog} className="lab-layout-dialog" aria-label={t('layoutTitle')}
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
      <div className="lab-layout-toolbar">
        <strong>{t('layoutTitle')}</strong>
        <div className="lab-layout-actions">
          {!saving && aiAction}
          <button type="button" className="btn btn--ghost" disabled={saving} onClick={onClose}>{t('backToUpload')}</button>
        </div>
      </div>
      {html ? <iframe title={t('layoutTitle')} srcDoc={html}
        ref={frame => { if (frame) (frame as HTMLIFrameElement & { mcLabReview: Host }).mcLabReview = host; }} />
        : <p role="status">{failed ? <button className="btn" type="button" onClick={() => setAttempt(n => n + 1)}>{t('retryLayout')}</button> : t('loadingLayout')}</p>}
    </dialog>
  </>;
}
