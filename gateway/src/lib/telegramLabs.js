/** Temporary Telegram originals. Never expose them as AI drafts or permanent attachments.
 * The existing pending sweep and archive exclusion cover both files. */
import { createHash, randomBytes } from 'node:crypto';
import * as files from './files.js';
import { telegramConfig } from './telegram.js';
import { llmConfig } from './llm.js';
import { aiSettingsRevision } from './settings.js';
import { pool } from './db.js';

const AREA = 'uploads/pending';
const TTL = 7 * 86400000;
const idPattern = /^[a-f0-9]{24}$/;
const hash = data => createHash('sha256').update(data).digest('hex');
const ref = (id, ext) => files.refOf(AREA, 'tg-' + id + '.' + ext);
const active = new Set();
// One-use prompts live only in this gateway process. Restarting it invalidates every button.
const prompts = new Map();

function scope(userId) {
  const { token, chatId } = telegramConfig();
  return hash(JSON.stringify([userId, token, chatId]));
}

export function aiTarget() {
  const c = llmConfig();
  if (!c.enabled) return null;
  return { recipient: c.provider === 'custom' ? c.customUrl : c.label, model: c.model,
    fingerprint: hash(JSON.stringify([c.provider, c.baseUrl, c.model, c.folder, aiSettingsRevision])) };
}

export async function stageTelegramPdf(userId, sender, buf, filename, sha256) {
  const id = randomBytes(12).toString('hex');
  const entry = { id, scope: scope(userId), sender, sha256, filename, expires: Date.now() + TTL };
  await files.put(AREA, 'tg-' + id + '.pdf', buf);
  await files.put(AREA, 'tg-' + id + '.json', JSON.stringify(entry));
  return entry;
}

export async function dropTelegramPdf(id) {
  if (!idPattern.test(id)) return;
  prompts.delete(id);
  await files.remove(ref(id, 'json'));
  await files.remove(ref(id, 'pdf'));
}

async function readEntry(userId, id) {
  if (!idPattern.test(id)) return null;
  const entry = await files.readText(ref(id, 'json')).then(JSON.parse).catch(() => null);
  if (!entry || entry.id !== id || entry.scope !== scope(userId)) return null;
  if (!(Date.now() < entry.expires)) {
    await dropTelegramPdf(id);
    return null;
  }
  return entry;
}

export async function telegramInbox(userId) {
  const result = [];
  for (const { name } of await files.list(AREA)) {
    const id = /^tg-([a-f0-9]{24})\.json$/.exec(name)?.[1];
    if (!id) continue;
    const entry = await readEntry(userId, id);
    if (entry) result.push({ id, filename: entry.filename, sha256: entry.sha256 });
  }
  return result;
}

// One gateway owns the bot. Serialize mutations of a single ticket, including duplicate taps.
export async function withTelegramPdf(userId, id, action) {
  if (active.has(id)) return null;
  active.add(id);
  try {
    const entry = await readEntry(userId, id);
    if (!entry) return null;
    return await action(entry);
  } finally { active.delete(id); }
}

export async function originalPdf(userId, entry) {
  const buf = await files.read(ref(entry.id, 'pdf')).catch(() => null);
  if (!buf || hash(buf) !== entry.sha256) return null;
  const existing = await pool.query('select 1 from ingest_documents where user_id=$1 and sha256=$2', [userId, entry.sha256]);
  if (existing.rows.length) { await dropTelegramPdf(entry.id); return null; }
  return buf;
}

export function requestConfirmation(entry, target) {
  const nonce = randomBytes(8).toString('hex');
  const duration = 10 * 60000;
  const prompt = { nonce, target: target.fingerprint, sha256: entry.sha256, expires: Date.now() + duration };
  prompts.set(entry.id, prompt);
  setTimeout(() => {
    if (prompts.get(entry.id) === prompt) prompts.delete(entry.id);
  }, duration).unref();
  return nonce;
}

export function clearConfirmation(entry) {
  prompts.delete(entry.id);
}

export function consumeConfirmation(entry, nonce) {
  const prompt = prompts.get(entry.id);
  if (!prompt || prompt.nonce !== nonce || prompt.sha256 !== entry.sha256) return null;
  clearConfirmation(entry);
  return prompt;
}
