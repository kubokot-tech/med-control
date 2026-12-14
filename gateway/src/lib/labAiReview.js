import { createHash } from 'node:crypto';
import { z } from 'zod';
import { invalid, notFound } from './errors.js';
import { commitParsed, dropPending, loadPending } from './labsCommit.js';

const ReviewBody = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase(),
  lab_name: z.string().max(200).nullable().optional(),
  doc_date: z.iso.date().nullable().optional(),
  observations: z.array(z.object({
    test_name_raw: z.string().min(1).max(200),
    result_text: z.string().max(100).nullable().optional(),
    result_num: z.number().nullable().optional(),
    unit_raw: z.string().max(40).nullable().optional(),
    ref_text_raw: z.string().max(60).nullable().optional(),
    ref_low: z.number().nullable().optional(),
    ref_high: z.number().nullable().optional(),
  })).min(1).max(300),
});

// The queue can outlive the gateway's pending files. Reattach the original PDF
// only after expiry, committing the user's reviewed rows without parsing again.
export async function commitAiReview({ userId, draft, upload }) {
  if (upload) {
    try { draft = JSON.parse(draft); } catch { throw invalid('invalid_body'); }
  }
  const parsed = ReviewBody.safeParse(draft);
  if (!parsed.success) throw invalid('invalid_body', undefined, { details: parsed.error.issues });
  const b = parsed.data;
  const pending = upload ? null : await loadPending(b.sha256);
  if (!pending && !upload) throw notFound('pending_not_found');
  const buf = upload ? upload.buf : pending.buf;
  if (!buf || buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw invalid('not_pdf');
  if (createHash('sha256').update(buf).digest('hex') !== b.sha256) throw invalid('lab_layout_file_mismatch');
  if (upload && !b.doc_date) throw invalid('invalid_body');

  const r = await commitParsed({
    userId, buf, filename: upload ? upload.filename : pending.draft.filename,
    parsed: {
      sha256: b.sha256, source: 'ai_pdf_v1',
      lab_name: b.lab_name === undefined ? pending?.draft.lab_name : b.lab_name,
      doc_date: b.doc_date ?? pending?.draft.doc_date,
      observations: b.observations.map(o => ({ ...o, result_text: o.result_text ?? (o.result_num != null ? String(o.result_num) : null) })),
    },
  });
  await dropPending(b.sha256);
  return { ok: true, sha256: r.sha256, inserted: r.inserted, already: r.already, documentId: r.documentId,
    eventId: r.eventId, alertsRaised: r.alertsRaised, labName: r.labName, docDate: r.docDate };
}
