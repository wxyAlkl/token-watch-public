const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const { isOfficialStation, officialAccounts, selectedOfficialAccount } = require('../public/monitor-channels');
const { workBuddyUsageSummary } = require('../workbuddy-usage');

const deepseek = { id: 'direct', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' };
const relay = { id: 'relay', name: 'DeepSeek reseller', baseUrl: 'https://api.deepseek.com.example.org' };
test('official mode identifies the actual DeepSeek host and distinguishes missing, zero and stale readings', () => {
  assert.equal(isOfficialStation(relay), false);
  assert.equal(isOfficialStation({ ...deepseek, ghost: true }), false);
  const accounts = officialAccounts([{ ...deepseek, balance: 0, balanceKnown: true, balanceUnit: 'CNY', usageStatus: 'error' }, relay], {
    status: 'connected', windows: [{ bucket: 'codex', kind: 'primary', minutes: 10080, remaining: 0 }]
  });
  assert.deepEqual(accounts.map(a => a.value), ['0%', '¥0.00']);
  assert.equal(accounts[1].label, '上次余额');
  const [loggedOut] = officialAccounts([], { status: 'login-required' });
  assert.equal(loggedOut.value, '—');
  assert.match(loggedOut.details[0], /登录/);
});

test('the floating account uses one stable ID across reordering, renames and unavailable readings', () => {
  const stations = [deepseek, { ...deepseek, id: 'second', balanceKnown: true, balance: 0, balanceUnit: 'USD' }];
  const workBuddy = { calls: 4, tokens: 1200, status: 'online' };
  const accounts = officialAccounts(stations, null, workBuddy);
  assert.deepEqual(accounts.map(a => a.id), ['codex', 'deepseek:direct', 'deepseek:second', 'workbuddy']);
  assert.equal(selectedOfficialAccount(accounts).name, 'Codex');
  assert.equal(selectedOfficialAccount(accounts, 'workbuddy').value, '1.2K');
  const reordered = officialAccounts([{ ...stations[1], name: 'Renamed' }, stations[0]], null, workBuddy);
  const selected = selectedOfficialAccount(reordered, 'deepseek:second');
  assert.equal(selected.value, '$0.00');
  assert.equal(selected.name, 'DeepSeek · Renamed');
  const unavailable = selectedOfficialAccount(accounts.slice(0, 1), 'deepseek:second');
  assert.equal(unavailable.id, selected.id);
  assert.equal(unavailable.value, '—');
  assert.equal(unavailable.state, 'unknown');
});

test('official WorkBuddy usage reads old and unassigned sessions once and preserves the station ledger', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-official-wb-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const old = { id: 'w1', importKey: 'workbuddy:first', sourceType: 'workbuddy', tokens: 120, source: '旧名称' };
  const recent = { id: 'w2', importKey: 'workbuddy:second', sourceType: 'workbuddy', inputTokens: 20, outputTokens: 5 };
  const state = { cliCalls: [recent], stations: [
    { id: 'history', name: '旧名称', ghost: true, calls: [old] },
    { id: 'unrelated', name: 'WorkBuddy', ghost: true, calls: [{ id: 'other', sourceType: 'claude-cli', tokens: 40 }] }
  ], cliSync: { workBuddy: { status: 'missing' } } };
  assert.equal(workBuddyUsageSummary({ ...state, cliCalls: [old, recent] }).tokens, 145);
  fs.writeFileSync(path.join(dataDir, 'stations.json'), JSON.stringify(state));
  const app = createServer({ dataDir, port: 0, sqliteEnabled: true });
  try {
    await app.ready;
    const url = 'http://127.0.0.1:' + app.port + '/api/stations';
    const result = await (await fetch(url)).json();
    assert.equal(result.aggregate.totalTokens, 160);
    assert.equal(result.workBuddyUsage.calls, 2);
    assert.equal(result.workBuddyUsage.tokens, 145);
    assert.deepEqual(result.stations.filter(isOfficialStation).map(s => s.id), ['history']);
    const account = officialAccounts(result.stations, null, result.workBuddyUsage).find(a => a.provider === 'workbuddy');
    assert.equal(account.value, '145');
    assert.equal(account.state, 'unknown');
    assert.match(account.details.join(' '), /未找到/);
    for (const [scope, expected] of [['official', 'history'], ['relay', 'unrelated']]) {
      const response = await fetch(url + '/refresh-all?channel=' + scope, { method: 'POST' });
      assert.deepEqual((await response.json()).refreshResults.map(r => r.id), [expected]);
    }
  } finally { await app.close(); }
});

test('scoped refreshes select only the requested channel including paused and legacy stations', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-channels-'));
  fs.writeFileSync(path.join(dataDir, 'stations.json'), JSON.stringify({ stations: [
    { ...deepseek, disabled: true }, { ...relay }, { id: 'ghost', name: 'OpenAI Official', ghost: true, disabled: true }
  ] }));
  const app = createServer({ dataDir, port: 0 });
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  const refresh = async scope => fetch('http://127.0.0.1:' + app.port + '/api/stations/refresh-all' + scope, { method: 'POST' });
  for (const [scope, ids] of [['?channel=official', ['direct']], ['?channel=relay', ['ghost', 'relay']], ['', ['direct', 'ghost', 'relay']]]) {
    const result = await (await refresh(scope)).json();
    assert.deepEqual(result.refreshResults.map(x => x.id).sort(), ids);
  }
  assert.equal((await refresh('?channel=typo')).status, 400);
});
