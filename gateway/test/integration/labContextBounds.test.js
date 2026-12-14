import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PDF, SKIP, setupDb, USER_ID } from './helpers.js';
import { aiLabValue } from '../../src/lib/aiFormat.js';

test('lab bounds use the canonical value, retaining precision and the original comparator', () => {
  for (const sign of ['<', '>', '≤', '≥', '<=', '>=']) {
    const row = { value_numeric: '0.00012', value_text: sign + '0.12' };
    assert.equal(aiLabValue(row, 'ru'), sign + '0,00012');
    assert.equal(aiLabValue(row, 'en'), sign + '0.00012');
  }
  assert.equal(aiLabValue({ value_text: 'negative' }, 'en'), 'negative');
  assert.equal(aiLabValue({ value_numeric: '0' }, 'en'), '0');
});

let db;
before(async () => { if (!SKIP) db = await setupDb('lab_context_bounds'); });
after(async () => { if (db) await db.teardown(); });

test('lab document, monthly review, full profile and Markdown preserve current and previous bounds', { skip: SKIP }, async () => {
  const { commitManual, commitParsed } = await import('../../src/lib/labsCommit.js');
  const { buildLabDocumentContext } = await import('../../src/lib/labsAi.js');
  const { buildMonthContext } = await import('../../src/lib/labsMonthly.js');
  const { buildFullDossier } = await import('../../src/lib/patientProfile.js');
  const { buildDossierMarkdown } = await import('../../src/lib/dossierExport.js');
  await commitManual(USER_ID, { date: '2025-01-03', rows: [
    { key: 'ALT', value: '≥18.5' }, { key: 'HGB', value: '<130' },
  ] });
  const doc = await commitParsed({ userId: USER_ID, buf: PDF, filename: 'test.pdf', parsed: {
    doc_date: '2025-02-04', observations: [
      { key: 'ALT', test_name_raw: 'ALT', result_num: 45, result_text: '<45', ref_low: 8, ref_high: 40 },
      { key: 'AST', test_name_raw: 'AST', result_num: 40, result_text: '>40', ref_low: 8, ref_high: 40 },
      { test_name_raw: 'Example', result_num: 0.0002, result_text: '≤0.0002', ref_high: 0.0004 },
    ],
  } });
  const comment = await buildLabDocumentContext(USER_ID, doc.documentId, 'en');
  const month = await buildMonthContext(USER_ID, '2025-02', 'en');
  for (const context of [comment, month]) {
    assert.equal(context.flagged, 1);
    assert.match(context.text, /<45 .*\|\s*$/m); // Inconclusive, no high/low/normal label.
    assert.match(context.text, />40 .*\| [^\s]+/);
    assert.match(context.text, /≤0\.0002 .*≤0\.0004/);
    assert.match(context.text, /≥18\.5/);
  }
  assert.match(month.text, /<130/); // Previous month only.
  const profile = await buildFullDossier(USER_ID, { language: 'en' });
  assert.match(profile, /≥18\.5.*<45/);
  const markdown = await buildDossierMarkdown(USER_ID, { allLabs: true });
  assert.match(markdown, /\| ≥18,5 \|/);
  assert.match(markdown, /\| <45 \|/);
  assert.match(markdown, /\| ≤0,0002 \| .*≤ 0,0004/);
});
