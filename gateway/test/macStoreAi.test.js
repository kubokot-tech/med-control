import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createServer } from 'node:http';
import { once } from 'node:events';

test('Store AI needs permission for this recipient, including after an upgrade', async (t) => {
  Object.assign(process.env, {
    MC_MAC_STORE: '1', DTC_EDITION: 'desktop', DB_DRIVER: 'pglite', PGLITE_DIR: 'memory://',
    YANDEX_API_KEY: 'legacy', YANDEX_FOLDER_ID: 'legacy', GIGACHAT_AUTH_KEY: 'legacy',
  });
  for (const key of ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY',
    'LLM_MODEL', 'LLM_MODEL_FAST', 'LLM_PROVIDER', 'LLM_BASE_URL', 'LLM_CUSTOM_API_KEY']) delete process.env[key];
  const { pool } = await import('../src/lib/db.js');
  t.after(() => pool.end());
  await pool.query('create table app_settings (key text primary key, value text, updated_at timestamptz default now())');
  const { setSetting, loadSettings } = await import('../src/lib/settings.js');
  const { llmChat, parseStructured, llmConfig, AI_CONSENT } = await import('../src/lib/llm.js');
  const { isSecretSetting } = await import('../src/lib/config.js');
  const app = Fastify();
  let fresh = true;
  app.decorate('authenticate', async req => { req.user = { pw: fresh ? Date.now() / 1000 : 0 }; });
  await app.register((await import('../src/routes/ai.js')).default);
  t.after(() => app.close());
  const status = async () => (await app.inject('/ai/status')).json();
  const put = async (payload, code = 200) => {
    const res = await app.inject({ method: 'PUT', url: '/ai/settings', payload });
    assert.equal(res.statusCode, code, res.body);
    return res.json();
  };
  assert.deepEqual((await status()).providers.map(p => p.id), ['openrouter', 'anthropic', 'openai', 'deepseek', 'custom']);
  assert.equal((await status()).provider, 'none');
  for (const provider of ['gigachat', 'yandex']) {
    await setSetting('llm_provider', provider);
    assert.equal((await status()).provider, 'none');
    await put({ provider, aiConsent: true }, 400);
  }
  for (const payload of [{ yandexApiKey: 'key' }, { gigachatAuthKey: 'key' }, { model: 'GigaChat-2-Max' },
    { modelFast: 'gpt://folder/yandexgpt/latest' }, { baseUrl: 'https://llm.api.cloud.yandex.net/v1' },
    { baseUrl: 'https://Gigachat.devices.sberbank.ru./api/v1' }]) await put(payload, 400);

  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ path: req.url, body: JSON.parse(body), auth: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  const custom = { provider: 'custom', model: 'local', baseUrl, customApiKey: 'old-token' };
  const chat = () => llmChat({ system: 'test', user: 'synthetic' });
  assert.equal((await put(custom)).enabled, false);
  await assert.rejects(chat, { code: 'no_api_key' });
  await assert.rejects(parseStructured({ text: 'synthetic' }), { code: 'no_api_key' });
  assert.equal(calls.length, 0);
  fresh = false;
  await put({ ...custom, aiConsent: true }, 403);
  fresh = true;
  assert.equal((await put({ ...custom, aiConsent: true })).enabled, true);
  await loadSettings();
  assert.equal(isSecretSetting(AI_CONSENT), true);
  assert.equal((await chat()).text, 'ok');
  assert.equal(calls[0].auth, 'Bearer old-token');
  assert.equal(calls[0].path, '/v1/chat/completions');
  assert.equal((await put({ aiConsent: false })).enabled, false);
  assert.equal((await status()).keySource.custom, 'settings');
  await assert.rejects(chat, { code: 'no_api_key' });
  assert.equal(calls.length, 1);
  assert.equal((await put({ provider: 'custom', baseUrl, aiConsent: true })).enabled, true);
  await setSetting('llm_base_url', baseUrl + '/other');
  assert.equal(llmConfig().enabled, false);
  await put({ provider: 'custom', baseUrl: baseUrl + '/new', aiConsent: true });
  await chat();
  assert.equal(calls[1].auth, undefined);
  assert.equal((await put({ provider: 'openai', openaiApiKey: 'unused' })).enabled, false);
  assert.equal((await put({ provider: 'openai', aiConsent: true })).enabled, true);
  assert.equal((await put({ openaiApiKey: '' })).enabled, false);
});
