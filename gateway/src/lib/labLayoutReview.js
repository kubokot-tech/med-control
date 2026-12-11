import crypto from 'node:crypto';
import { z } from 'zod';
import { commitParsed } from './labsCommit.js';
import { pool } from './db.js';
import { invalid } from './errors.js';

const pageNumber = z.number().int().positive();
const coordinate = z.number().finite();
const box = z.tuple([coordinate, coordinate, coordinate, coordinate])
  .refine(([left, top, right, bottom]) => right > left && bottom > top);
const layout = z.object({
  kind: z.literal('medcontrol.lab-review-draft'),
  version: z.literal(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  doc_date: z.iso.date(),
  lab_name: z.string().trim().max(200).nullable(),
  pages: z.array(z.object({
    page: pageNumber,
    coverage: z.enum(['rows', 'chart_only', 'excluded_no_text', 'excluded_unreadable', 'reviewed_without_rows']),
    checked_separately: z.boolean(),
    ocr: z.literal(true).optional(),
  })).min(1).max(2000),
  observations: z.array(z.object({
    test_name_raw: z.string().trim().min(1).max(500),
    result_text: z.string().trim().min(1).max(500),
    unit_raw: z.string().max(120).nullable(),
    ref_text_raw: z.string().max(500).nullable(),
    source_location: z.object({ page: pageNumber, result_box: box }),
  })).min(1).max(2000),
});

const decimal = '[+-]?(?:\\d+(?:[.,]\\d+)?|[.,]\\d+)';
const value = new RegExp(`^(?:[<>]=?|[≤≥])?\\s*(${decimal})$`);
const interval = new RegExp(`^(${decimal})\\s*[-–—]\\s*(${decimal})$`);
const ceiling = new RegExp(`^(?:<=?|≤|до)\\s*(${decimal})$`, 'i');
const floor = new RegExp(`^(?:>=?|≥|от)\\s*(${decimal})$`, 'i');
function number(match) {
  if (match == null) return null;
  const n = Number(match.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function observation(row) {
  const ref = (row.ref_text_raw || '').trim().replaceAll('−', '-');
  const range = interval.exec(ref);
  return { ...row, result_num: number(value.exec(row.result_text.replaceAll('−', '-'))?.[1]),
    ref_low: number(range?.[1] ?? floor.exec(ref)?.[1]), ref_high: number(range?.[2] ?? ceiling.exec(ref)?.[1]) };
}

export async function commitLayoutReview({ userId, buf, filename, draft }) {
  if (!buf || buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw invalid('not_pdf');
  let body;
  try { body = JSON.parse(draft); } catch { throw invalid('invalid_body'); }
  const parsed = layout.safeParse(body);
  if (!parsed.success) throw invalid('invalid_body');
  const { observations, pages, sha256, doc_date, lab_name } = parsed.data;
  if (sha256 !== crypto.createHash('sha256').update(buf).digest('hex')) throw invalid('lab_layout_file_mismatch');
  const resultPages = new Set(observations.map(row => row.source_location.page));
  if (observations.some(row => row.source_location.page > pages.length) ||
      pages.some((p, i) => p.page !== i + 1 || (p.coverage === 'rows') !== resultPages.has(p.page)
        || ((p.ocr || p.coverage !== 'rows') && p.coverage !== 'chart_only' && !p.checked_separately))) throw invalid('invalid_body');
  try {
    return await commitParsed({ userId, buf, filename, parsed: { sha256, source: 'layout_pdf_v1',
      lab_name: lab_name || null, doc_date, review_pages: pages, observations: observations.map(observation) } });
  } catch (e) {
    // Another upload of the same PDF may have committed between lookup and insert.
    if (e.code !== '23505') throw e;
    const duplicate = await pool.query('select id, lab_name, doc_date::text from ingest_documents where user_id=$1 and sha256=$2', [userId, sha256]);
    if (!duplicate.rows.length) throw e;
    const doc = duplicate.rows[0];
    return { already: true, documentId: doc.id, sha256, inserted: 0, labName: doc.lab_name, docDate: doc.doc_date };
  }
}
