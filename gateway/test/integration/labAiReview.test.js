import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { utimes } from 'node:fs/promises';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import unzipper from 'unzipper';
import { CoreError, HTTP_STATUS, errorBody } from '../../src/lib/errors.js';
import * as files from '../../src/lib/files.js';
import { SKIP, setupDb, USER_ID, PDF } from './helpers.js';

let db, app, pending;
before(async () => {
  if (SKIP) return;
  db = await setupDb('ai_review');
  pending = await import('../../src/lib/labsCommit.js');
  app = Fastify();
  app.decorate('authenticate', async req => { req.user = { sub: USER_ID, tz: 'Europe/Moscow' }; });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof CoreError) return reply.code(HTTP_STATUS[err.kind]).send(errorBody(err));
    throw err;
  });
  await app.register(multipart);
  await app.register((await import('../../src/routes/labs.js')).default);
  await app.register((await import('../../src/routes/export.js')).default);
});
after(async () => { await app?.close(); await db?.teardown(); });

const digest = pdf => createHash('sha256').update(pdf).digest('hex');
const original = { filename: 'original.pdf', lab_name: 'Example', doc_date: '2026-02-01',
  observations: [{ test_name_raw: 'WBC', result_num: 10 }] };
const save = payload => app.inject({ method: 'POST', url: '/labs/commit-review', payload });
function restore(pdf, draft) {
  const payload = Buffer.concat([
    Buffer.from('--test\r\nContent-Disposition: form-data; name="draft"\r\n\r\n' + JSON.stringify(draft)),
    Buffer.from('\r\n--test\r\nContent-Disposition: form-data; name="file"; filename="restored.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
    pdf, Buffer.from('\r\n--test--\r\n'),
  ]);
  return app.inject({ method: 'POST', url: '/labs/commit-review-pdf', payload,
    headers: { 'content-type': 'multipart/form-data; boundary=test' } });
}

test('existing pending PDF still accepts just the edited JSON and clears the draft', { skip: SKIP }, async () => {
  const sha256 = digest(PDF);
  await pending.savePending(PDF, { ...original, sha256 });
  const result = await save({ sha256, observations: original.observations });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().inserted, 1);
  assert.equal(result.json().labName, original.lab_name);
  assert.equal(await pending.loadPending(sha256), null);
});

test('expired AI draft saves edited values with exactly its original PDF and no new parsing', { skip: SKIP }, async () => {
  const pdf = Buffer.concat([PDF, Buffer.from('second')]);
  const sha256 = digest(pdf);
  await pending.savePending(pdf, { ...original, sha256 });
  for (const f of await files.list('uploads/pending')) await utimes(f.ref, new Date(0), new Date(0));
  assert.equal(await pending.sweepPending(7, db.quiet), 2);
  const draft = { sha256, lab_name: 'Corrected', doc_date: '2026-02-05',
    observations: [{ test_name_raw: 'WBC', result_text: '6,2', result_num: 6.2, ref_low: 4, ref_high: 9 }] };
  const missing = await save(draft);
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, 'pending_not_found');
  const mismatch = await restore(PDF, draft);
  assert.equal(mismatch.statusCode, 400);
  assert.equal(mismatch.json().error, 'lab_layout_file_mismatch');
  assert.equal((await restore(pdf, { ...draft, doc_date: '2026-02-31' })).json().error, 'invalid_body');
  assert.equal((await db.pool.query('select id from ingest_documents where sha256=$1', [sha256])).rows.length, 0);

  const result = await restore(pdf, draft);
  assert.equal(result.statusCode, 200, result.body);
  const { inserted, documentId } = result.json();
  assert.equal(inserted, 1);
  const { rows } = await db.pool.query(`select d.source, d.filename, d.lab_name, d.doc_date::text, o.test_name_raw,
    o.result_text, o.result_num::float, o.ref_low::float, o.ref_high::float from ingest_documents d
    join ingest_observations_raw o on o.document_id=d.id where d.id=$1`, [documentId]);
  assert.deepEqual(rows, [{ source: 'ai_pdf_v1', filename: 'restored.pdf', lab_name: draft.lab_name,
    doc_date: draft.doc_date, ...draft.observations[0] }]);
  assert.deepEqual(await files.read(files.refOf('uploads', sha256 + '.pdf')), pdf);
  const retry = (await restore(pdf, draft)).json();
  assert.equal(retry.already, true);
  assert.equal(retry.documentId, documentId);
  assert.equal(retry.inserted, 0);
});

test('ZIP includes saved files but no pending PDFs, AI drafts or import staging files', { skip: SKIP }, async () => {
  const sha256 = digest(PDF);
  await pending.savePending(PDF, { ...original, sha256 });
  await files.put('uploads/milestones', 'import-example.tmp', PDF);
  await files.put('uploads/milestones', 'retained.pdf', PDF);
  const res = await app.inject('/export/all.zip');
  assert.equal(res.statusCode, 200);
  const zip = await unzipper.Open.buffer(res.rawPayload);
  const manifest = JSON.parse(await zip.files.find(f => f.path === 'manifest.json').buffer());
  for (const names of [zip.files.map(f => f.path), Object.keys(manifest.files)]) {
    assert.ok(names.includes('files/milestones/retained.pdf'));
    assert.ok(!names.some(n => n.startsWith('files/pending/') || n.endsWith('.tmp')));
  }
  assert.ok(await pending.loadPending(sha256));
});
