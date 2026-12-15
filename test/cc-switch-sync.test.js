const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../server');
const { readCcSwitchUsage, routeUsage, reconcileCodexRouting } = require('../cc-switch-usage');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-routing-'));
  const data = path.join(root, 'data'), sessions = path.join(root, 'sessions'), dbPath = path.join(root, 'cc-switch.db');
  fs.mkdirSync(data); fs.mkdirSync(sessions);
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE providers (id TEXT,app_type TEXT,name TEXT,settings_config TEXT);
    CREATE TABLE proxy_request_logs (request_id TEXT PRIMARY KEY,provider_id TEXT,app_type TEXT DEFAULT 'codex',
      model TEXT DEFAULT 'gpt-test',request_model TEXT DEFAULT 'gpt-test',
      input_tokens INTEGER DEFAULT 100,output_tokens INTEGER DEFAULT 20,cache_read_tokens INTEGER DEFAULT 40,
      cache_creation_tokens INTEGER DEFAULT 0,input_token_semantics INTEGER DEFAULT 1,
      status_code INTEGER DEFAULT 200,session_id TEXT DEFAULT 'codex_session-a',data_source TEXT DEFAULT 'proxy',
      created_at INTEGER,is_streaming INTEGER DEFAULT 1,latency_ms INTEGER DEFAULT 2000,
      duration_ms INTEGER,first_token_ms INTEGER DEFAULT 500,error_message TEXT);`);
  for (const [id, name, base] of [['a', 'Relay A', 'https://a.example/v1'], ['b', 'Relay B', 'https://b.example/v1']]) {
    db.prepare('INSERT INTO providers VALUES (?,?,?,?)').run(id, 'codex', name,
      JSON.stringify({ config: `openai_base_url="${base}"\n`, auth: { OPENAI_API_KEY: 'PRIVATE-API-KEY' } }));
  }
  fs.writeFileSync(path.join(data, 'stations.json'), JSON.stringify({ stations: [
    { id: 'a', name: 'Station A', baseUrl: 'https://a.example/v1', calls: [] },
    { id: 'b', name: 'Station B', baseUrl: 'https://b.example/v1', calls: [] }
  ] }));
  fs.writeFileSync(path.join(root, 'config.toml'), 'openai_base_url="http://127.0.0.1:15721/v1"\n');
  const apps = [];
  t.after(async () => { for (const app of apps) await app.close(); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const add = (id, provider = 'a', values = {}) => {
    const row = { request_id: id, provider_id: provider, created_at: Math.floor(Date.now() / 1000), ...values };
    db.prepare(`INSERT INTO proxy_request_logs (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  };
  const start = async (extra = {}) => {
    const app = createServer({ runtime: 'web', dataDir: data, port: 0, sqliteEnabled: true,
      ccSwitchDbPath: dbPath, ccSwitchPollMs: 0,
      cliPaths: { codexSessions: sessions, codexConfig: path.join(root, 'config.toml'), claudeProjects: path.join(root, 'none') }, ...extra });
    apps.push(app); await app.ready;
    return app;
  };
  const api = async (app, url, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${app.port}${url}`, { method,
      headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    const payload = await response.json(); assert.equal(response.status, 200, JSON.stringify(payload)); return payload;
  };
  return { root, data, dbPath, db, sessions, add, start, api, apps };
}

test('CC Switch normalizes legacy, total-inclusive and fresh input semantics including cache writes', () => {
  const row = { input_tokens: 100, output_tokens: 20, cache_read_tokens: 40, cache_creation_tokens: 5 };
  assert.equal(routeUsage({ ...row, input_token_semantics: 0 }).inputTokens, 60);
  assert.equal(routeUsage({ ...row, input_token_semantics: 1 }).inputTokens, 55);
  assert.equal(routeUsage({ ...row, input_token_semantics: 1 }).totalTokens, 120);
  assert.equal(routeUsage({ ...row, input_token_semantics: 2 }).totalTokens, 165);
  assert.equal(routeUsage({ ...row, input_tokens: 10, input_token_semantics: 1 }).inputTokens, 10);
});

test('read-only routing reader sees WAL, filters session imports and other apps, and survives a missing provider', async t => {
  const f = fixture(t);
  f.add('session:codex:a:resp_one');
  f.add('session-import', 'a', { data_source: 'codex_session' });
  f.add('claude-request', 'a', { app_type: 'claude' });
  f.add('missing-provider', 'removed');
  const original = fs.readFileSync(f.dbPath);
  const read = readCcSwitchUsage(f.dbPath);
  assert.equal(read.diagnostics.status, 'online'); assert.equal(read.records.length, 2);
  assert.equal(read.records[0].responseId, 'resp_one');
  assert.equal(read.records[0].source, 'Relay A');
  assert.equal(read.records[0].baseUrl, 'https://a.example/v1');
  assert.match(read.records[1].source, /removed/);
  assert.doesNotMatch(JSON.stringify(read), /PRIVATE-API-KEY/);
  assert.deepEqual(fs.readFileSync(f.dbPath), original);
  assert.equal(readCcSwitchUsage(f.dbPath, read.checkpoint).records.length, 0);
});

test('routing sync replaces a previously assigned CLI response, preserves failover and persists dedup across restart', async t => {
  const f = fixture(t);
  const timestamp = new Date().toISOString();
  const old = JSON.parse(fs.readFileSync(path.join(f.data, 'stations.json')));
  old.stations[0].calls = [{ id: 'legacy', importKey: 'codex:session-a:resp_one', sourceType: 'codex-cli',
    model: 'gpt-test', timestamp, inputTokens: 60, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, tokens: 120 }];
  fs.writeFileSync(path.join(f.data, 'stations.json'), JSON.stringify(old));
  fs.writeFileSync(path.join(f.sessions, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'session-a', model_provider: 'openai' } },
    { type: 'token_usage_record', timestamp, payload: { response_id: 'resp_one', model: 'gpt-test',
      usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } } }
  ].map(row => JSON.stringify(row)).join('\n'));
  f.add('session:codex:b:resp_one', 'b');
  f.add('second-response', 'a');
  f.add('failed-attempt', 'b', { status_code: 503, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, error_message: 'PRIVATE-ERROR-BODY' });
  f.add('session-import', 'a', { data_source: 'codex_session' });
  let app = await f.start();
  await f.api(app, '/api/logs/sync-cli', 'POST');
  let logs = await f.api(app, '/api/logs?range=all');
  assert.equal(logs.logs.length, 3); assert.equal(logs.summary.tokenCount, 240);
  assert.ok(logs.logs.every(log => log.sourceType === 'cc-switch' && log.sourceApp === 'Codex'));
  const switched = logs.logs.find(log => log.responseId === 'resp_one');
  assert.equal(switched.source, 'Station B'); assert.equal(switched.providerId, 'b');
  assert.equal(switched.duration, 2); assert.equal(switched.ttft, 0.5); assert.equal(switched.tps, 13.3);
  assert.equal(logs.logs.find(log => log.statusCode === 503).tokens, 0);
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE-API-KEY|PRIVATE-ERROR-BODY/);
  const state = await f.api(app, '/api/stations');
  assert.equal(state.stations[0].tokens, 120); assert.equal(state.stations[1].tokens, 120);
  assert.equal((await f.api(app, '/api/history/tokens?range=all')).summary.total, 240);
  assert.equal((await f.api(app, '/api/logs?range=all&sourceApp=Codex&type=stream')).logs.length, 3);
  await f.api(app, '/api/logs/sync-cli', 'POST');
  assert.equal((await f.api(app, '/api/logs?range=all')).summary.tokenCount, 240);
  assert.ok(fs.readdirSync(path.join(f.data, 'backups')).some(name => name.includes('cc-switch-routing')));
  await app.close(); f.apps.pop();
  app = await f.start();
  f.add('new-after-restart', 'b');
  await f.api(app, '/api/logs/sync-cli', 'POST');
  logs = await f.api(app, '/api/logs?range=all');
  assert.equal(logs.logs.length, 4); assert.equal(logs.summary.tokenCount, 360);
});

test('background routing watcher imports without a browser or manual sync and reads late usage updates', async t => {
  const f = fixture(t);
  const app = await f.start({ ccSwitchPollMs: 50 });
  const until = async predicate => {
    const deadline = Date.now() + 4000;
    do { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 25)); } while (Date.now() < deadline);
    assert.fail('background routing sync timed out');
  };
  await until(async () => (await f.api(app, '/api/health')).routing?.status === 'online');
  f.add('background-request', 'b');
  await until(async () => (await f.api(app, '/api/logs?range=all')).logs.length === 1);
  assert.equal((await f.api(app, '/api/logs?range=all')).logs[0].source, 'Station B');
  f.db.prepare("UPDATE proxy_request_logs SET output_tokens=35 WHERE request_id='background-request'").run();
  await until(async () => (await f.api(app, '/api/logs?range=all')).summary.tokenCount === 135);
  assert.equal((await f.api(app, '/api/logs?range=all')).logs.length, 1);
});

test('a first sync receiving the same CLI and route response reports only the accepted request', async t => {
  const f = fixture(t);
  f.add('session:codex:a:resp_new');
  fs.writeFileSync(path.join(f.sessions, 'new.jsonl'), [
    { type: 'session_meta', payload: { id: 'session-a', model_provider: 'openai' } },
    { type: 'token_usage_record', timestamp: new Date().toISOString(), payload: { response_id: 'resp_new', model: 'gpt-test',
      usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } } }
  ].map(row => JSON.stringify(row)).join('\n'));
  const app = await f.start();
  const result = await f.api(app, '/api/logs/sync-cli', 'POST');
  assert.equal(result.imported.length, 1); assert.equal(result.unmatched.length, 0);
  assert.equal(result.migratedCount, 0);
  assert.equal((await f.api(app, '/api/logs?range=all')).summary.tokenCount, 120);
});

test('missing CC Switch files and incompatible schemas do not break CLI sync', async t => {
  const f = fixture(t);
  assert.equal(readCcSwitchUsage(path.join(f.root, 'missing')).diagnostics.status, 'missing');
  const app = await f.start({ ccSwitchDbPath: path.join(f.root, 'missing') });
  assert.equal((await f.api(app, '/api/logs/sync-cli', 'POST')).cliSync.ccSwitch.status, 'missing');
  f.db.exec('DROP TABLE proxy_request_logs');
  assert.equal(readCcSwitchUsage(f.dbPath).diagnostics.status, 'unsupported');
});

for (const sqliteEnabled of [false, true]) test(`routing switch persists, stops background/manual imports and resumes without duplicates (${sqliteEnabled ? 'SQLite' : 'JSON'})`, async t => {
  const f = fixture(t);
  f.add('switch-before');
  let app = await f.start({ sqliteEnabled, ccSwitchPollMs: 50 });
  const until = async predicate => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('routing switch did not take effect');
  };
  await until(async () => (await f.api(app, '/api/logs?range=all')).logs.length === 1);
  assert.equal((await f.api(app, '/api/stations')).settings.ccSwitchMonitoring, true);
  const disabled = await f.api(app, '/api/settings', 'PATCH', { ccSwitchMonitoring: false });
  assert.equal(disabled.settings.ccSwitchMonitoring, false);
  assert.equal(disabled.cliSync.ccSwitch.status, 'disabled');
  f.add('switch-during', 'b');
  fs.writeFileSync(path.join(f.sessions, 'direct.jsonl'), [
    { type: 'session_meta', payload: { id: 'direct-session', model_provider: 'openai' } },
    { type: 'token_usage_record', timestamp: new Date().toISOString(), payload: { response_id: 'resp_direct', model: 'direct',
      usage: { input_tokens: 10, output_tokens: 2 } } }
  ].map(row => JSON.stringify(row)).join('\n'));
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal((await f.api(app, '/api/logs?range=all')).logs.length, 1);
  const sync = await f.api(app, '/api/logs/sync-cli', 'POST');
  assert.equal(sync.cliSync.ccSwitch.status, 'disabled');
  assert.equal(sync.scanned, 1); // CLI sync continues, without reading routing records.
  assert.equal((await f.api(app, '/api/logs?range=all')).logs.length, 2);
  assert.equal((await f.api(app, '/api/health')).routing.status, 'disabled');
  const invalid = await fetch(`http://127.0.0.1:${app.port}/api/settings`, { method: 'PATCH',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ccSwitchMonitoring: 'false' }) });
  assert.equal(invalid.status, 400);
  await app.close(); f.apps.pop();
  app = await f.start({ sqliteEnabled, ccSwitchPollMs: 50 });
  assert.equal((await f.api(app, '/api/stations')).settings.ccSwitchMonitoring, false);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal((await f.api(app, '/api/logs?range=all')).logs.length, 2);
  await f.api(app, '/api/settings', 'PATCH', { ccSwitchMonitoring: true });
  await until(async () => (await f.api(app, '/api/logs?range=all')).logs.length === 3);
  assert.equal((await f.api(app, '/api/health')).routing.status, 'online');
  await f.api(app, '/api/logs/sync-cli', 'POST');
  const logs = await f.api(app, '/api/logs?range=all');
  assert.equal(logs.logs.length, 3); assert.equal(logs.summary.tokenCount, 252);
});

test('older schemas without source/semantics/provider tables still import routing usage', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-old-routing-'));
  const file = path.join(root, 'old.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE proxy_request_logs (request_id TEXT,provider_id TEXT,app_type TEXT,created_at INTEGER,input_tokens INTEGER,output_tokens INTEGER);
    INSERT INTO proxy_request_logs VALUES ('old-request','old-provider','codex',1794220000,10,2);`);
  db.close(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const read = readCcSwitchUsage(file);
  assert.equal(read.diagnostics.status, 'online'); assert.equal(read.records[0].usage.totalTokens, 12);
  assert.equal(read.records[0].statusCode, null); assert.equal(read.records[0].duration, null);
});

test('dedup requires an exact response or unique session/time/model/usage match, and keeps ambiguous direct usage', () => {
  const timestamp = new Date().toISOString();
  const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const route = { ...usage, tokens: 12, importKey: 'cc-switch:route', sourceType: 'cc-switch', sessionId: 'session', model: 'gpt-test', timestamp };
  const cli = { ...usage, tokens: 12, importKey: 'codex:session:turn-one', sourceType: 'codex-cli', model: 'gpt-test', timestamp };
  const state = { stations: [{ calls: [route] }], cliCalls: [cli] };
  assert.equal(reconcileCodexRouting(state).removed, 1);
  state.cliCalls = [cli, { ...cli, importKey: 'codex:session:turn-two' }];
  assert.equal(reconcileCodexRouting(state).removed, 0);
  state.cliCalls = [{ ...cli, importKey: 'codex:different-session:turn-one' }];
  assert.equal(reconcileCodexRouting(state).removed, 0);
});
