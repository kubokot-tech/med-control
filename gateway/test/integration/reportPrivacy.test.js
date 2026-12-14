import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { CoreError, HTTP_STATUS, errorBody } from '../../src/lib/errors.js';
import { PDF, SKIP, setupDb, USER_ID } from './helpers.js';

const tz = 'America/Los_Angeles';
const day = '2025-03-09'; // 23 hours, from 08:00 UTC to 07:00 UTC the next day.
const period = 'from=' + day + '&to=' + day;
const markdown = '/export/dossier.md?';
const pdf = '/report/doctor.pdf?';
let db, app;

before(async () => {
  if (SKIP) return;
  db = await setupDb('report_privacy');
  app = Fastify();
  app.decorate('authenticate', async req => { req.user = { sub: USER_ID, tz }; });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof CoreError) return reply.code(HTTP_STATUS[err.kind]).send(errorBody(err));
    throw err;
  });
  await app.register((await import('../../src/routes/report.js')).default);
  await app.register((await import('../../src/routes/export.js')).default);
  const { setUserLocale } = await import('../../src/lib/userLocale.js');
  await setUserLocale(USER_ID, { timeZone: tz, language: 'en', prefs: { region: 'US', labUnits: 'si' } });
});
after(async () => { await app?.close(); await db?.teardown(); });

async function readMarkdown(query) {
  const response = await app.inject(markdown + period + '&' + query);
  assert.equal(response.statusCode, 200, response.body);
  return response.body;
}

test('invalid, impossible and reversed report dates are rejected before generating PDF or Markdown', { skip: SKIP }, async () => {
  for (const route of [pdf, markdown]) {
    for (const query of ['from=bad', 'to=2025-02-29', 'from=2025-04-31', 'from=2025-03-10&to=2025-03-09']) {
      const response = await app.inject(route + query);
      assert.equal(response.statusCode, 400, route + query);
      assert.equal(response.json().error, 'report_period_invalid');
    }
  }
});

test('requesting an unavailable brief never silently exports full anamnesis', { skip: SKIP }, async () => {
  const { setSetting } = await import('../../src/lib/settings.js');
  await setSetting('anamnesis', 'PrivateFullHistory');
  const response = await app.inject(pdf + period + '&sections=anamnesis&anamnesis=brief');
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error, 'report_brief_failed');
  assert.ok(!response.body.includes('PrivateFullHistory'));
});

test('with no labs or imaging, document extracts and AI reviews still follow independent switches exactly once', { skip: SKIP }, async () => {
  const { createMilestone } = await import('../../src/lib/milestones.js');
  const { storeAttachment } = await import('../../src/lib/attachmentsStore.js');
  for (const [date, prefix] of [[day, 'Private'], ['2025-04-01', 'Later']]) {
    const m = await createMilestone(USER_ID, { date, kind: 'histology', tone: 'neutral', title: 'Histology' }, { tz });
    const data = Buffer.concat([PDF, Buffer.from(prefix)]);
    const a = await storeAttachment(db.pool, USER_ID, m.eventId, data, 'application/pdf', prefix + 'File.pdf');
    await db.pool.query(`insert into attachment_extracts (user_id, sha256, method, text) values ($1,$2,'pdf_text',$3)`,
      [USER_ID, a.sha256, prefix + 'Extract']);
    await db.pool.query(`insert into ai_comments (user_id, subject_type, subject_id, model, text) values ($1,'labs_month',$2,'example',$3)`,
      [USER_ID, date.slice(0, 7), prefix + 'Review']);
  }
  for (const docs of [0, 1]) for (const ai of [0, 1]) {
    const query = 'docs=' + docs + '&ai=' + ai;
    const text = await readMarkdown(query);
    assert.doesNotMatch(text, /LaterFile|LaterExtract|LaterReview/);
    assert.equal(text.match(/PrivateFile\.pdf/g)?.length ?? 0, docs, query);
    assert.equal(text.match(/PrivateExtract/g)?.length ?? 0, docs, query);
    assert.equal(text.match(/PrivateReview/g)?.length ?? 0, ai, query);
  }
});

test('PDF and Markdown respect the local day across DST, all_labs expands only lab history in Markdown', { skip: SKIP }, async () => {
  const { commitManual } = await import('../../src/lib/labsCommit.js');
  const { createStudy } = await import('../../src/lib/imaging.js');
  const { pdfTextPages } = await import('../../src/lib/pdfText.js');
  for (const [date, stamp, value, labName] of [
    ['2025-03-08', '2025-03-09T07:59:59Z', '121', 'BeforeLab'],
    [day, '2025-03-09T08:00:00Z', '131', 'StartLab'],
    [day, '2025-03-10T06:59:59Z', '141', 'EndLab'],
    ['2025-03-10', '2025-03-10T07:00:00Z', '151', 'AfterLab'],
  ]) {
    const result = await commitManual(USER_ID, { date, labName, rows: [{ key: 'HGB', value, unit: 'г/л' }] }, { tz });
    await db.pool.query('update lab_results set collected_at=$1 where document_id=$2', [stamp, result.documentId]);
  }
  for (const [date, impression] of [['2025-03-08', 'BeforeScan'], [day, 'SelectedScan'], ['2025-03-10', 'AfterScan']]) {
    await createStudy(USER_ID, { date, modality: 'CT', impression }, { tz });
  }

  const response = await app.inject(pdf + period + '&sections=imaging,labs&labs=all');
  assert.equal(response.statusCode, 200);
  const text = (await pdfTextPages(response.rawPayload)).pages.join(' ').replace(/\s+/g, ' ');
  assert.match(text, /\b131\b/);
  assert.match(text, /\b141\b/);
  assert.doesNotMatch(text, /\b(?:121|151)\b/);
  assert.match(text, /SelectedScan/);
  assert.doesNotMatch(text, /BeforeScan|AfterScan/);

  for (const all of [0, 1]) {
    const md = await readMarkdown('all_labs=' + all + '&docs=0&ai=0');
    assert.match(md, /StartLab/);
    assert.match(md, /EndLab/);
    assert.equal(md.includes('BeforeLab'), !!all);
    assert.equal(md.includes('AfterLab'), !!all);
    assert.match(md, /SelectedScan/);
    assert.doesNotMatch(md, /BeforeScan|AfterScan|PrivateExtract|PrivateReview/);
  }
});

test('only courses started or administered in the selected period, counting those sessions', { skip: SKIP }, async () => {
  const { createAgent, createCourse, createInfusion } = await import('../../src/lib/infusions.js');
  const { id: agentId } = await createAgent(USER_ID, { name: 'Synthetic' });
  const course = (title, startDate) => createCourse(USER_ID, { title, agentId, startDate });
  await course('PastCourse', '2024-01-01');
  await course('FutureCourse', '2025-03-10');
  await course('NewCourse', day);
  const active = await course('IncludedCourse', '2025-03-08');
  for (const date of ['2025-03-08', day, '2025-03-10']) {
    await createInfusion(USER_ID, { agentId, courseId: active.id, date }, tz);
  }
  const md = await readMarkdown('docs=0');
  assert.match(md, /NewCourse/);
  assert.match(md, /IncludedCourse.*Sessions in period: 1/);
  assert.doesNotMatch(md, /PastCourse|FutureCourse/);
});
