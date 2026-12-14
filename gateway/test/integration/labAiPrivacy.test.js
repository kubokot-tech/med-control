import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import PDFDocument from 'pdfkit';
import { SKIP, setupDb, USER_ID } from './helpers.js';
import { setSetting } from '../../src/lib/settings.js';
import { maskAiText } from '../../src/lib/aiPrivacy.js';

let db, app, llm;
before(async () => {
  if (SKIP) return;
  process.env.PDF_ENGINE = 'js';
  db = await setupDb('lab_ai_privacy');
  llm = await import('../../src/lib/llm.js');
  app = Fastify();
  app.decorate('authenticate', async req => { req.user = { sub: USER_ID }; });
  await app.register(multipart);
  await app.register((await import('../../src/routes/labs.js')).default);
  await setSetting('patient_name', 'Synthetic Jane');
  await setSetting('patient_birth', '1985-09-11');
  await setSetting('llm_provider', 'openai');
  await setSetting('cfg_openai_api_key', 'synthetic-only');
});
after(async () => { await app?.close(); await db?.teardown(); });

test('lab masking preserves dates, values, units and bounds, never rewrites the card', { skip: SKIP }, () => {
  const cleaned = maskAiText([
    'Ф.И.О.: Иванова Мария Сергеевна    Дата взятия: 01.11.2025 09:11',
    'Петров Иван Иванович', 'Врач Петров И.И.', 'Synthetic JANE 11.09.1985',
    'Номер заказа: AB-1234567', 'patient@example.net +7 (000) 555-88-99',
    'Пациент:', '', 'Имя Фамилия', 'Лейкоциты 7,67 ×10⁹/л 3,70 – 9,50', 'CRP <0.6 mg/L',
  ].join('\n'), { lab: true });
  assert.doesNotMatch(cleaned, /Иван|Петров|Synthetic|Jane|1985|1234567|patient|555|Фамилия/i);
  assert.match(cleaned, /01.11.2025 09:11/);
  assert.match(cleaned, /Лейкоциты 7,67 ×10⁹\/л 3,70 – 9,50\nCRP <0.6 mg\/L/);
  assert.equal(maskAiText(cleaned, { lab: true }), cleaned);
});

test('unknown upload stays local until reviewed, bound to file and AI destination, saved as draft only', { skip: SKIP }, async t => {
  const pdf = new PDFDocument();
  const chunks = [];
  pdf.on('data', chunk => chunks.push(chunk));
  const finished = new Promise(resolve => pdf.on('end', resolve));
  pdf.fontSize(11).text('Patient: Private Surname\nCollected: 12.02.2026\nJane Synthetic 1985-09-11\n' +
    'MRN: ID-2345678\nMail: unique@example.org\nKeepOutOfRequest\nCRP <0.6 mg/L (0-5)\n' +
    'White blood cells 5.4 10^9/L reference interval 3.8 to 10.1\n' +
    'Glucose 4.5 mmol/L reference interval 3.9 to 5.5\nEnd of synthetic test');
  pdf.end();
  await finished;
  const buf = Buffer.concat(chunks);
  const post = async (mode, approval) => {
    const payload = Buffer.concat([
      Buffer.from('--test\r\nContent-Disposition: form-data; name="file"; filename="Private.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
      buf, Buffer.from(approval ? '\r\n--test\r\nContent-Disposition: form-data; name="approval"\r\n\r\n' + JSON.stringify(approval) : ''),
      Buffer.from('\r\n--test--\r\n'),
    ]);
    const r = await app.inject({ method: 'POST', url: '/labs/commit-pdf' + (mode ? '?review=' + mode : ''),
      headers: { 'content-type': 'multipart/form-data; boundary=test' }, payload });
    return r.json();
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push({ url, body: opts.body });
    const data = { lab_name: null, doc_date: '2026-02-12', warnings: [], observations: [
      { test_name_raw: 'CRP', result_text: '<0.6', result_num: 0.6, unit_raw: 'mg/L', ref_low: 0, ref_high: 5, ref_text_raw: '0-5', category: 'blood' },
    ] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(data) }, finish_reason: 'stop' }] });
  });
  const enable = () => setSetting(llm.AI_CONSENT, llm.consentFor('openai'));
  assert.equal((await post('ai-preview')).error, 'ai_consent_needed');
  await enable();
  assert.equal((await post()).via, 'layout');
  const preview = await post('ai-preview');
  assert.match(preview.text, /CRP <0.6/);
  assert.match(preview.text, /12\.02\.2026/);
  assert.doesNotMatch(preview.text, /Private|Surname|Jane|1985|2345678|unique/);
  const send = patch => post('ai-text', { ...preview, confirmed: true, ...patch });
  assert.equal((await send({ confirmed: false })).error, 'invalid_body');
  assert.equal((await send({ sha256: 'wrong' })).error, 'lab_layout_file_mismatch');
  assert.equal((await send({ text: '' })).error, 'lab_ai_no_text');
  assert.equal((await send({ text: 'a'.repeat(100001) })).error, 'lab_ai_too_long');
  assert.equal((await send({ recipient: 'different' })).error, 'ai_consent_needed');
  await setSetting(llm.AI_CONSENT, '');
  assert.equal((await send()).error, 'ai_consent_needed');
  assert.equal(calls.length, 0);
  await enable();
  const result = await send({ text: preview.text.replace('KeepOutOfRequest', 'Reviewed') });
  assert.ok(result.needsReview, JSON.stringify(result));
  assert.equal(result.draft.observations[0].result_text, '<0.6');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.match(calls[0].body, /Reviewed/);
  assert.match(calls[0].body, /CRP <0.6/);
  assert.doesNotMatch(calls[0].body, /KeepOutOfRequest|Private|Surname|Jane|Synthetic|1985|unique|file_data|base64|application\/pdf/);
  assert.ok(await (await import('../../src/lib/labsCommit.js')).loadPending(preview.sha256));
  assert.equal((await db.pool.query('select count(*)::int as n from lab_results')).rows[0].n, 0);
});
