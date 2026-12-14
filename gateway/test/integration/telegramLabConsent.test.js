import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import PDFDocument from 'pdfkit';
import { SKIP, setupDb, USER_ID } from './helpers.js';
import { setSetting } from '../../src/lib/settings.js';
import { readFileSync } from 'node:fs';

let db, app, llm;
before(async () => {
  if (SKIP) return;
  process.env.PDF_ENGINE = 'js';
  process.env.TELEGRAM_CHAT_ID = '111';
  process.env.APP_URL = 'https://dtc.test';
  db = await setupDb('tg_lab_consent');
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


async function setup(t) {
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
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push({ url, body: opts.body });
    const data = { lab_name: null, doc_date: '2026-02-12', warnings: [], observations: [
      { test_name_raw: 'CRP', result_text: '<0.6', result_num: 0.6, unit_raw: 'mg/L', ref_low: 0, ref_high: 5, ref_text_raw: '0-5', category: 'blood' },
    ] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(data) }, finish_reason: 'stop' }] });
  });

  await setSetting(llm.AI_CONSENT, llm.consentFor('openai'));
  const { createTelegramBot } = await import('../../src/lib/telegramBot.js');
  const out = [];
  let pdfBytes;
  const bot = createTelegramBot({
    userId: USER_ID, log: db.quiet,
    fetchImpl: async url => url.endsWith('/getFile')
      ? Response.json({ ok: true, result: { file_path: 'fake.pdf' } }) : new Response(pdfBytes),
    tg: {
      send: async (text, chat, extra) => out.push({ text, buttons: extra?.reply_markup?.inline_keyboard.flat() || [] }),
      answer: async () => {}, edit: async () => {},
    },
  });
  const upload = async (pdf = buf) => {
    pdfBytes = pdf;
    await bot.handle({ chat: { id: 111 }, from: { id: 111 },
      document: { file_id: 'a', file_name: 'Filename<secret>.pdf', mime_type: 'application/pdf' } });
    return out.at(-1);
  };
  const button = action => out.at(-1).buttons.find(b => b.callback_data?.startsWith('labs:' + action + ':'))?.callback_data;
  const click = (data, sender = 111, chat = 111) => bot.handleCallback({ id: 'cb', data, from: { id: sender },
    message: { chat: { id: chat }, message_id: 7, text: 'synthetic' } });
  return { calls, upload, buf, click, button, out };
}

const count = async () => (await db.pool.query('select count(*)::int as n from ingest_documents')).rows[0].n;

test('Telegram: global AI permission does not imply consent for any PDF', { skip: SKIP }, async t => {
  const { buf, calls, upload, click, button, out } = await setup(t);
  const { commitLabsPdf } = await import('../../src/lib/labsCommit.js');
  await assert.rejects(commitLabsPdf({ userId: USER_ID, buf, filename: 'lab.pdf' }), { code: 'ingestion_failed' });
  const offer = await upload();
  assert.match(offer.buttons[0].url, /^https:\/\/dtc\.test\/labs\/upload\?telegram=[0-9a-f]{24}$/);
  assert.match(offer.text, /&lt;secret&gt;/);
  const ai = button('ai');
  await click(ai);
  assert.ok(out.at(-1).text.includes(llm.llmConfig().label));
  assert.ok(out.at(-1).text.includes(llm.llmConfig().model));
  const first = button('send');
  assert.ok(first && Buffer.byteLength(first) <= 64);
  await click(first, 111, 999);
  await click(first, 999);
  await click(first.slice(0, -1));
  await click(button('decline'));
  await click(first);
  await click(ai);
  const old = button('send');
  await setSetting(llm.AI_CONSENT, '');
  await setSetting(llm.AI_CONSENT, llm.consentFor('openai'));
  await click(old);
  await click(ai);
  const revoked = button('send');
  await setSetting(llm.AI_CONSENT, '');
  await click(revoked);
  await setSetting(llm.AI_CONSENT, llm.consentFor('openai'));
  await click(revoked);
  await click(ai);
  const changed = button('send');
  await setSetting('llm_model', 'other-model');
  await click(changed);
  await setSetting('llm_model', '');
  await click(changed);
  await click(ai);
  const expired = button('send');
  const later = Date.now() + 11 * 60000;
  const clock = t.mock.method(Date, 'now', () => later);
  await click(expired);
  clock.mock.restore();
  await click(expired);
  assert.equal(calls.length, 0);
  assert.equal(await count(), 0);
  await click(ai);
  const send = button('send');
  assert.notEqual(send, first);
  await click(first);
  assert.equal(calls.length, 0);
  await Promise.all([click(send), click(send)]);
  await click(send);
  assert.equal(calls.length, 1);
  assert.match(calls[0].body, /CRP <0.6/);
  assert.doesNotMatch(calls[0].body, /Filename|Private|Surname|Jane|Synthetic|1985|unique|file_data|base64|application\/pdf/);
  assert.equal(await count(), 0);
  assert.ok(button('save'));
  await click(button('save'));
  assert.equal(await count(), 1);
  assert.equal(calls.length, 1);
});

test('Telegram: review revokes the prompt and survives until the client acknowledges the PDF', { skip: SKIP }, async t => {
  const { buf, calls, upload, click, button } = await setup(t);
  const offer = await upload();
  const id = new URL(offer.buttons[0].url).searchParams.get('telegram');
  await click(button('ai'));
  const stale = button('send');
  const list = async () => (await app.inject('/labs/telegram')).json().files;
  assert.deepEqual((await list()).map(f => f.id), [id]);
  const url = '/labs/telegram/' + id;
  const review = await app.inject({ method: 'POST', url: url + '/review' });
  assert.equal(review.headers['cache-control'], 'no-store');
  assert.deepEqual(review.rawPayload, buf);
  await click(stale);
  assert.equal((await list()).length, 1);
  assert.equal((await app.inject({ method: 'DELETE', url })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: url + '/review' })).statusCode, 404);
  await setSetting(llm.AI_CONSENT, '');
  await upload();
  assert.equal(button('ai'), undefined);
  await click(button('discard'));
  assert.deepEqual(await list(), []);
  assert.equal(calls.length, 0);
});

test('Telegram: known reports and duplicates use only the local parser', { skip: SKIP }, async t => {
  const { calls, upload } = await setup(t);
  const known = readFileSync(new URL('../../../ingestion/tests/fixtures/pdf/rows.pdf', import.meta.url));
  const before = await count();
  await upload(known);
  await upload(known);
  assert.equal(await count(), before + 1);
  assert.equal(calls.length, 0);
});

test('Telegram: prompts cannot be transferred between uploads or used after replacing a PDF', { skip: SKIP }, async t => {
  const { calls, upload, click, button } = await setup(t);
  const files = await import('../../src/lib/files.js');
  const first = await upload();
  const id = new URL(first.buttons[0].url).searchParams.get('telegram');
  const discard = button('discard');
  await click(button('ai'));
  const send = button('send');
  const next = await upload();
  const otherId = new URL(next.buttons[0].url).searchParams.get('telegram');
  const discardOther = button('discard');
  await click(button('ai'));
  await click(send.replace(id, otherId));
  await click(discardOther);
  await files.put('uploads/pending', 'tg-' + id + '.pdf', Buffer.from('%PDF-1.4 replacement'));
  await click(send);
  await click(discard);
  assert.equal(calls.length, 0);
  assert.deepEqual((await app.inject('/labs/telegram')).json().files, []);
});
