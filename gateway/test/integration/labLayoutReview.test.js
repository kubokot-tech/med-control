import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { SKIP, setupDb, USER_ID } from './helpers.js';

let db;
before(async () => { if (!SKIP) db = await setupDb('layout'); });
after(async () => { if (db) await db.teardown(); });

test('an unknown PDF stays uncommitted until review, then saves its raw values, bounds and provenance only once', { skip: SKIP }, async () => {
  process.env.PDF_ENGINE = 'js';
  const { commitLabsPdf } = await import('../../src/lib/labsCommit.js');
  const { commitLayoutReview } = await import('../../src/lib/labLayoutReview.js');
  const buf = await readFile(new URL('../../../ingestion/tests/fixtures/pdf/flow.pdf', import.meta.url));
  const args = { userId: USER_ID, filename: 'example.pdf', buf };
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const first = await commitLabsPdf({ ...args, layoutReview: true });
  assert.equal(first.via, 'layout');
  assert.equal(first.sha256, sha256);
  const draft = { kind: 'medcontrol.lab-review-draft', version: 1, sha256, doc_date: '2026-02-10', lab_name: 'Example',
    pages: [{ page: 1, coverage: 'rows', checked_separately: false }],
    observations: [
      { test_name_raw: 'Example A', result_text: '<2,5', unit_raw: 'U/L', ref_text_raw: '1,2 – 3,5', source_location: { page: 1, result_box: [70, 30, 94, 41] } },
      { test_name_raw: 'Example B', result_text: 'negative', unit_raw: null, ref_text_raw: 'negative', source_location: { page: 1, result_box: [70, 48, 96, 59] } },
    ],
  };
  const save = d => commitLayoutReview({ ...args, draft: JSON.stringify(d) });
  await assert.rejects(save({ ...draft, sha256: '0'.repeat(64) }), { code: 'lab_layout_file_mismatch' });
  await assert.rejects(save({ ...draft, doc_date: '2026-02-31' }), { code: 'invalid_body' });
  await assert.rejects(save({ ...draft, pages: [{ ...draft.pages[0], coverage: 'chart_only' }] }), { code: 'invalid_body' });
  assert.equal((await db.pool.query('select count(*)::int as n from ingest_documents')).rows[0].n, 0);
  const both = await Promise.all([save(draft), save(draft)]);
  assert.deepEqual(both.map(r => r.inserted).sort(), [0, 2]);
  assert.equal(both[0].documentId, both[1].documentId);
  const { rows: [doc] } = await db.pool.query('select source, review_pages from ingest_documents where id=$1', [both[0].documentId]);
  assert.equal(doc.source, 'layout_pdf_v1');
  assert.deepEqual(doc.review_pages, draft.pages);
  const { rows } = await db.pool.query('select result_text, result_num::float, ref_low::float, ref_high::float, source_location from ingest_observations_raw order by test_name_raw');
  assert.deepEqual(rows.map(r => [r.result_text, r.result_num, r.ref_low, r.ref_high]), [['<2,5', 2.5, 1.2, 3.5], ['negative', null, null, null]]);
  assert.deepEqual(rows.map(r => r.source_location), draft.observations.map(o => o.source_location));
  assert.equal((await commitLabsPdf({ ...args, layoutReview: true })).already, true);
});
