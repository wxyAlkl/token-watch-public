const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { createServer, decorateCall, publicLogs } = require('../server');
const { UsageStore } = require('../usage-store');
const { normalizeUsage } = require('../usage-normalization');
const accounting = require('../station-accounting');

async function fixture(t, initial = { stations: [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-chain-'));
  fs.writeFileSync(path.join(root, 'stations.json'), JSON.stringify(initial));
  const codex = path.join(root, 'codex'), claude = path.join(root, 'claude');
  fs.mkdirSync(codex); fs.mkdirSync(claude);
  const app = createServer({ runtime: 'web', dataDir: root, port: 0, sqliteEnabled: true,
    cliPaths: { codexSessions: codex, claudeProjects: claude, codexConfig: path.join(root, 'config.toml'), harnessSessions: path.join(root, 'absent') } });
  await app.ready;
  t.after(async () => { await app.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${app.port}${route}`, { method,
      headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { root, codex, claude, app, api };
}

test('protocol normalization keeps cache buckets disjoint and labels total-only estimates', () => {
  const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 140, cache_creation_input_tokens: 5 };
  assert.equal(normalizeUsage({ usage }, 'claude').totalTokens, 265);
  assert.equal(normalizeUsage({ usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } }, 'codex').totalTokens, 120);
  assert.equal(normalizeUsage({ usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20 } }).totalTokens, 120);
  assert.equal(normalizeUsage({ usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens: 20 } }).totalTokens, 120);
  const total = normalizeUsage({ usage: { total_tokens: 120 } });
  assert.equal(accounting.tokenBreakdown(total).total, 120);
  assert.equal(accounting.breakdownEstimated(total), true);
});

test('proxy JSON, Responses SSE (including split frames) and total-only responses agree', async t => {
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20, total_tokens: 120 };
  const upstream = http.createServer((req, res) => {
    if (req.url === '/responses-stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: response.completed\ndata: {"type":"response.completed","response":');
      setImmediate(() => res.end(JSON.stringify({ model: 'responses', usage }) + '}\n\n'));
    } else {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ model: req.url, usage: req.url === '/total-only' ? { total_tokens: 120 } : usage }));
    }
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const f = await fixture(t, { stations: [{ id: 'a', name: 'A', apiKey: 'fixture', baseUrl: `http://127.0.0.1:${upstream.address().port}`, calls: [] }] });
  for (const route of ['responses', 'responses-stream', 'total-only']) {
    const response = await fetch(`http://127.0.0.1:${f.app.port}/api/stations/a/proxy/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: route, stream: route.endsWith('stream') }) });
    assert.equal(response.status, 200); await response.text();
  }
  const logs = await f.api('/api/logs?range=all');
  assert.equal(logs.summary.tokenCount, 360);
  assert.ok(logs.logs.every(log => log.tokens === 120));
  assert.equal(logs.logs.find(log => log.model === '/total-only').breakdownEstimated, true);
  assert.equal((await f.api('/api/stations')).aggregate.totalTokens, 360);
});

test('CLI scans beyond 200 files and repeated sync neither duplicates logs nor totals', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(f.codex, `${String(i).padStart(3, '0')}.jsonl`),
    JSON.stringify({ type: 'token_usage_record', timestamp: new Date().toISOString(), payload: {
      session_id: `s${i}`, response_id: `r${i}`, usage: { input_tokens: 10, output_tokens: 2 } } }) + '\n');
  let result = await f.api('/api/logs/sync-cli', 'POST', {});
  assert.equal(result.scanned, 205); assert.equal(result.unmatched.length, 205);
  assert.equal(result.aggregate.totalTokens, 0);
  result = await f.api('/api/logs/sync-cli', 'POST', {});
  assert.equal(result.unmatched.length, 0);
  assert.equal((await f.api('/api/logs?range=all')).summary.tokenCount, 2460);
});

test('legacy Claude repairs are auditable and idempotent; overview equals station totals plus corrections', async t => {
  const now = new Date().toISOString();
  const source = 'Claude Code · claude-test';
  const old = { id: 'old', importKey: 'claude:one', sourceType: 'claude-cli', source, model: 'claude-test', timestamp: now,
    inputTokens: 60, cacheReadTokens: 40, cacheWriteTokens: 5, outputTokens: 20, tokens: 125 };
  const correction = { id: 'correction', stationId: 'a', createdAt: now, unit: 'USD', amount: 7, tokens: 30, source: 'manual' };
  const f = await fixture(t, { stations: [{ id: 'a', name: 'A', calls: [] }, { id: 'b', name: 'B', calls: [] }], cliCalls: [old],
    historyCorrections: [correction], quotaConsumptionLogs: [{ id: 'q', stationId: 'a', stationName: 'A', periodEndAt: now,
      previousBalance: 20, currentBalance: 18, amount: 2, unit: 'USD' }] });
  fs.writeFileSync(path.join(f.claude, 'one.jsonl'), JSON.stringify({ type: 'assistant', uuid: 'one', timestamp: now,
    message: { model: 'claude-test', usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 5, output_tokens: 20 } } }) + '\n');
  const first = await f.api('/api/logs/sync-cli', 'POST', {});
  assert.equal(first.aggregate.totalTokens, 30); // only A's correction until attribution
  assert.equal(first.imported.length + first.unmatched.length, 0);
  assert.equal((await f.api('/api/logs?range=all')).summary.tokenCount, 165);
  const mapped = await f.api('/api/source-attribution', 'POST', { source, stationId: 'a' });
  assert.equal(mapped.stations[0].tokens, 195);
  assert.equal(mapped.aggregate.totalTokens, mapped.stations.reduce((sum, station) => sum + station.tokens, 0));
  assert.deepEqual(mapped.aggregate.totalSpendByUnit, { USD: 9 });
  const repeat = await f.api('/api/logs/sync-cli', 'POST', {});
  assert.equal(repeat.migratedCount, 0); assert.equal(repeat.aggregate.totalTokens, 195);
  const moved = await f.api('/api/source-attribution', 'POST', { source, stationId: 'b' });
  assert.equal(moved.stations[0].tokens, 30); assert.equal(moved.stations[1].tokens, 165);
  assert.equal(moved.aggregate.totalTokens, 195);
  assert.deepEqual((await f.api('/api/history/corrections')).logs, [correction]);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(f.root, 'usage.db'), { readOnly: true });
  try {
    const call = JSON.parse(db.prepare("SELECT payload FROM logs WHERE import_key='claude:one'").get().payload);
    assert.equal(call.usageRepairs.length, 1); assert.equal(call.usageRepairs[0].previous.inputTokens, 60);
    assert.equal(call.usageRepairs[0].next.inputTokens, 100);
    const backup = JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='usage-repair-v2-backup'").get().value);
    const snapshot = new DatabaseSync(backup.path, { readOnly: true });
    try { assert.equal(JSON.parse(snapshot.prepare("SELECT payload FROM logs WHERE import_key='claude:one'").get().payload).inputTokens, 60); }
    finally { snapshot.close(); }
    const metadata = JSON.parse(db.prepare("SELECT value FROM metadata WHERE key='state'").get().value);
    assert.deepEqual(metadata.cliFileCache, { codex: {}, claude: {} });
    assert.equal(db.prepare('SELECT count(*) n FROM cli_file_cache').get().n, 1);
  } finally { db.close(); }
});

test('an old SQLite snapshot cannot overwrite a new commit from another process', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-conflict-'));
  fs.writeFileSync(path.join(root, 'stations.json'), JSON.stringify({ settings: {}, stations: [{ id: 'a', name: 'A', calls: [] }] }));
  const store = new UsageStore(root, { normalize: value => value, decorate: decorateCall });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const stale = store.load();
  const script = `const {UsageStore}=require('./usage-store'); const {decorateCall}=require('./server');
    const store=new UsageStore(process.argv[1],{normalize:s=>s,decorate:decorateCall}); const s=store.load();
    s.stations[0].calls.push({id:'new',model:'test',tokens:12,timestamp:new Date().toISOString()}); store.save(s);store.close();`;
  const child = spawnSync(process.execPath, ['-e', script, root], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  stale.settings.refreshMinutes = 10;
  assert.throws(() => store.save(stale), { code: 'STATE_CONFLICT' });
  assert.equal(store.load().stations[0].calls.length, 1);
  const current = store.load(); current.settings.refreshMinutes = 10; store.save(current);
  assert.equal(store.load().stations[0].calls[0].id, 'new');
});

test('adding one call leaves historical log rows unchanged', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-watch-incremental-'));
  fs.writeFileSync(path.join(root, 'stations.json'), JSON.stringify({ stations: [{ id: 'a', name: 'A', calls:
    Array.from({ length: 1000 }, (_, i) => ({ id: String(i), model: 'test', inputTokens: 10, timestamp: new Date().toISOString() })) }] }));
  const store = new UsageStore(root, { normalize: value => value, decorate: decorateCall });
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  store.db.exec('CREATE TABLE changed_logs (key TEXT); CREATE TRIGGER count_updates AFTER UPDATE ON logs BEGIN INSERT INTO changed_logs VALUES (new.key); END;');
  const s = store.load(); s.stations[0].calls.unshift({ id: 'new', model: 'test', inputTokens: 1, timestamp: new Date().toISOString() }); store.save(s);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM changed_logs').get().n, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM logs').get().n, 1001);
});

test('log estimate summaries round only after summing all records', () => {
  const state = { stations: [{ id: 'a', calls: Array.from({ length: 10 }, (_, i) => ({ id: String(i), model: 'tiny',
    timestamp: new Date().toISOString(), inputTokens: 1, cost: 0.0000004, costUnit: 'USD' })) }] };
  assert.equal(publicLogs(state, new URL('http://localhost/api/logs?range=all')).summary.usageByUnit.USD, 0.000004);
});

test('CLI file IO does not hold the mutation queue or overwrite concurrent settings', async t => {
  const f = await fixture(t);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const scanning = new Promise(resolve => { entered = resolve; });
  const original = fs.promises.readdir;
  fs.promises.readdir = async function(directory, options) {
    if (directory === f.codex) { entered(); await gate; }
    return original.call(this, directory, options);
  };
  let sync;
  try {
    sync = f.api('/api/logs/sync-cli', 'POST', {});
    await scanning;
    const response = await fetch(`http://127.0.0.1:${f.app.port}/api/settings`, { method: 'PATCH',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshMinutes: 60 }), signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200); assert.equal((await response.json()).settings.refreshMinutes, 60);
  } finally { release(); fs.promises.readdir = original; if (sync) await sync; }
  assert.equal((await f.api('/api/stations')).settings.refreshMinutes, 60);
});

test('adding a uniquely named station attributes old unmatched usage without duplicating log summary', async t => {
  const f = await fixture(t, { stations: [], cliCalls: [{ id: 'old', source: 'Later', inputTokens: 10,
    outputTokens: 2, timestamp: new Date().toISOString(), model: 'test', sourceType: 'codex-cli' }] });
  const before = await f.api('/api/logs?range=all');
  const response = await fetch(`http://127.0.0.1:${f.app.port}/api/stations`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Later', baseUrl: 'https://example.invalid/v1' }) });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.stations[0].tokens, 12); assert.equal(result.aggregate.totalTokens, 12);
  assert.equal(result.sourceAttribution.unresolvedCount, 0);
  assert.equal((await f.api('/api/logs?range=all')).summary.tokenCount, before.summary.tokenCount);
});
