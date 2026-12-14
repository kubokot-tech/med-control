'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import Icon from './icons';
import { flagFor } from './labUtils';
import { comparatorOf } from '../../../shared/labBounds.js';
import { parseDecimal } from './decimal';
import { ApiError, apiJson, errorRu } from './api';
import { uploadPdf } from './labReviewQueue';

export type DraftObs = { test_name_raw: string; result_text?: string | null; result_num?: number | null; unit_raw?: string | null; ref_text_raw?: string | null; ref_low?: number | null; ref_high?: number | null; category?: string; _lo?: string; _hi?: string };
export type Draft = { lab_name: string | null; doc_date: string | null; observations: DraftObs[]; warnings?: string[]; model?: string | null };

function numericPart(text: string) {
  try { return parseDecimal(text.trim().slice(comparatorOf(text).length), 'invalid'); }
  catch { return null; } // Qualitative results are valid and retain their original text.
}

type Saved = { inserted: number; already?: boolean; documentId: string; labName?: string | null; docDate?: string | null };

/** The upload queue stores every edit locally. Only an explicit save writes lab results. */
export default function LabsReviewPanel({ sha256, draft, file, onChange, onSaved, onDiscard }: {
  sha256: string;
  draft: Draft;
  file?: File;
  onChange: (draft: Draft) => void;
  onSaved: (r: Saved) => void;
  onDiscard: () => void;
}) {
  const t = useTranslations('labs');
  const common = useTranslations('common');
  const lab = draft.lab_name || '';
  const date = draft.doc_date || '';
  const rows = draft.observations;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function patch(i: number, p: Partial<DraftObs>) {
    onChange({ ...draft, observations: rows.map((r, j) => j === i ? { ...r, ...p } : r) });
  }
  function drop(i: number) { onChange({ ...draft, observations: rows.filter((_, j) => j !== i) }); }
  const flag = (o: DraftObs) => ['high', 'low'].includes(flagFor(o.result_num, o.ref_low, o.ref_high, o.result_text));

  async function save() {
    if (!rows.length) { setErr(t('review.noRows')); return; }
    if (!date) { setErr(t('review.noDate')); return; }
    setBusy(true); setErr(null);
    try {
      const body = JSON.stringify({
        sha256, lab_name: lab || null, doc_date: date,
        observations: rows.map(({ _lo, _hi, ...o }) => ({
          ...o,
          ref_low: _lo === undefined ? o.ref_low : parseDecimal(_lo, common('invalidNumber')),
          ref_high: _hi === undefined ? o.ref_high : parseDecimal(_hi, common('invalidNumber')),
        })),
      });
      const result = await apiJson<Saved>('/api/gateway/labs/commit-review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }).catch(async e => {
        // Telegram drafts have no local file. Never re-upload on a generic 404 or a network failure.
        if (!file || !(e instanceof ApiError) || e.status !== 404 || e.code !== 'pending_not_found') throw e;
        const form = new FormData();
        form.append('draft', body);
        form.append('file', await uploadPdf(file).catch(() => { throw new Error(t('upload.readFailed')); }));
        return apiJson<Saved>('/api/gateway/labs/commit-review-pdf', { method: 'POST', body: form });
      });
      onSaved(result);
    } catch (e) { setErr(errorRu(e)); } finally { setBusy(false); }
  }
  async function discard() {
    setBusy(true); setErr(null);
    try {
      await apiJson(`/api/gateway/labs/pending/${sha256}`, { method: 'DELETE' });
      onDiscard();
    } catch (e) { setErr(errorRu(e)); } finally { setBusy(false); }
  }

  return (
    <div className="review">
      <div className="msg msg--ok" style={{ marginBottom: 10 }}>{draft.model ? t('review.parsedByModel', { model: draft.model }) : t('review.parsed')}</div>
      {draft.warnings && draft.warnings.length > 0 && <div className="msg msg--error" style={{ marginBottom: 10 }}>{t('review.warnings', { warnings: draft.warnings.join('; ') })}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8, marginBottom: 10 }}>
        <label className="field"><span>{t('review.lab')}</span><input disabled={busy} value={lab} onChange={(e) => onChange({ ...draft, lab_name: e.target.value })} placeholder={t('review.labPlaceholder')} /></label>
        <label className="field"><span>{t('review.date')}</span><input disabled={busy} type="date" value={date} onChange={(e) => onChange({ ...draft, doc_date: e.target.value })} /></label>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="review__table">
          <thead><tr><th>{t('review.table.test')}</th><th>{t('review.table.value')}</th><th>{t('review.table.unit')}</th><th>{t('review.table.refLow')}</th><th>{t('review.table.refHigh')}</th><th /></tr></thead>
          <tbody>
            {rows.map((o, i) => (
              <tr key={i} className={flag(o) ? 'review__row--flag' : ''}>
                <td><input disabled={busy} value={o.test_name_raw} onChange={(e) => patch(i, { test_name_raw: e.target.value })} /></td>
                <td><input disabled={busy} value={o.result_text ?? (o.result_num != null ? String(o.result_num) : '')} onChange={(e) => patch(i, { result_text: e.target.value, result_num: numericPart(e.target.value) })} style={{ width: 90 }} /></td>
                <td><input disabled={busy} value={o.unit_raw || ''} onChange={(e) => patch(i, { unit_raw: e.target.value || null })} style={{ width: 90 }} /></td>
                <td><input disabled={busy} value={o._lo ?? (o.ref_low ?? '')} onChange={(e) => patch(i, { _lo: e.target.value, ref_low: numericPart(e.target.value) })} style={{ width: 70 }} inputMode="decimal" /></td>
                <td><input disabled={busy} value={o._hi ?? (o.ref_high ?? '')} onChange={(e) => patch(i, { _hi: e.target.value, ref_high: numericPart(e.target.value) })} style={{ width: 70 }} inputMode="decimal" /></td>
                <td><button type="button" disabled={busy} className="ms-file__x" aria-label={t('review.removeRow')} onClick={() => drop(i)}><Icon name="close" size={16} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {err && <div className="msg msg--error" style={{ marginTop: 10 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button type="button" className="btn btn--primary" onClick={save} disabled={busy}><Icon name="check" strokeWidth={2.2} />{busy ? t('review.saving') : t('review.save', { n: rows.length })}</button>
        <button type="button" className="btn btn--ghost" onClick={discard} disabled={busy}>{t('review.discard')}</button>
      </div>
    </div>
  );
}
