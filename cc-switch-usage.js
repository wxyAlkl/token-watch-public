const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parse: parseToml } = require('smol-toml');

function ccSwitchDbPaths(override) {
  if (override) return [override];
  const home = process.env.USERPROFILE || os.homedir();
  return [process.env.CC_SWITCH_DB_PATH, path.join(home, '.cc-switch', 'cc-switch.db'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'com.ccswitch.desktop', 'cc-switch.db'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'com.ccswitch.desktop', 'cc-switch.db')].filter(Boolean);
}
const text = value => typeof value === 'string' ? value.trim() : '';
const count = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
const session = value => text(value).replace(/^codex_/, '');

function providerUrl(settings) {
  try {
    const config = parseToml(JSON.parse(settings || '{}').config || '');
    const id = config.model_provider || 'openai';
    const value = config.model_providers?.[id]?.base_url || config.openai_base_url || config.model_providers?.custom?.base_url;
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch { return ''; }
}

function routeUsage(row) {
  const cacheReadTokens = count(row.cache_read_tokens), cacheWriteTokens = count(row.cache_creation_tokens);
  let inputTokens = count(row.input_tokens);
  // CC Switch sql_helpers.rs: 0 = legacy (subtract reads), 1 = total
  // (subtract reads and writes), 2 = already fresh. Match its underflow guard.
  const deduction = Number(row.input_token_semantics) === 1 ? cacheReadTokens + cacheWriteTokens : cacheReadTokens;
  if (Number(row.input_token_semantics) !== 2 && inputTokens >= deduction) inputTokens -= deduction;
  const outputTokens = count(row.output_tokens);
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens };
}

function readCcSwitchUsage(override, checkpoint = {}) {
  const diagnostics = { status: 'missing', scanned: 0, warnings: [] };
  const dbPath = ccSwitchDbPaths(override).find(candidate => fs.existsSync(candidate));
  if (!dbPath) return { records: [], checkpoint, diagnostics };
  let db;
  try {
    const stat = fs.statSync(dbPath);
    const fingerprint = [dbPath, stat.birthtimeMs, stat.size, stat.mtimeMs];
    for (const suffix of ['-wal']) {
      try { const wal = fs.statSync(dbPath + suffix); fingerprint.push(wal.size, wal.mtimeMs); } catch { fingerprint.push(0, 0); }
    }
    const signature = JSON.stringify(fingerprint);
    if (checkpoint.signature === signature) return { records: [], checkpoint, diagnostics: { ...diagnostics, status: 'online' } };
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout=250; BEGIN');
    const columns = new Set(db.prepare('PRAGMA table_info(proxy_request_logs)').all().map(column => column.name));
    if (!['request_id', 'provider_id', 'app_type', 'created_at', 'input_tokens', 'output_tokens'].every(name => columns.has(name))) {
      return { records: [], checkpoint, diagnostics: { ...diagnostics, status: 'unsupported', warnings: ['此 CC Switch 数据库尚无兼容的路由请求日志'] } };
    }
    const maxRow = db.prepare('SELECT COALESCE(MAX(rowid),0) AS n FROM proxy_request_logs').get().n;
    const sameDatabase = checkpoint.dbPath === dbPath && checkpoint.birthtimeMs === stat.birthtimeMs && maxRow >= checkpoint.rowid;
    const cursor = sameDatabase ? checkpoint.rowid || 0 : 0;
    const since = sameDatabase ? (checkpoint.since || 0) - 120 : 0;
    const optional = { model: "''", request_model: "''", cache_read_tokens: '0', cache_creation_tokens: '0',
      input_token_semantics: '0', session_id: "''", status_code: 'NULL', is_streaming: 'NULL',
      latency_ms: 'NULL', duration_ms: 'NULL', first_token_ms: 'NULL' };
    const fields = ['rowid AS route_rowid', 'request_id', 'provider_id', 'created_at', 'input_tokens', 'output_tokens',
      ...Object.entries(optional).map(([name, fallback]) => columns.has(name) ? name : `${fallback} AS ${name}`)];
    const sourceFilter = columns.has('data_source') ? "AND COALESCE(data_source,'proxy')='proxy'" : '';
    const rows = db.prepare(`SELECT ${fields.join(',')} FROM proxy_request_logs WHERE app_type='codex' ${sourceFilter}
      AND (rowid>? OR created_at>=?) ORDER BY rowid`).all(cursor, since);
    const providers = new Map();
    const providerColumns = new Set(db.prepare('PRAGMA table_info(providers)').all().map(column => column.name));
    if (['id', 'app_type', 'name'].every(name => providerColumns.has(name))) {
      const settings = providerColumns.has('settings_config') ? 'settings_config' : "'{}' AS settings_config";
      for (const provider of db.prepare(`SELECT id,name,${settings} FROM providers WHERE app_type='codex'`).all()) {
        providers.set(provider.id, { name: text(provider.name), baseUrl: providerUrl(provider.settings_config) });
      }
    }
    const records = [];
    let sinceSeconds = sameDatabase ? checkpoint.since || 0 : 0;
    for (const row of rows) {
      sinceSeconds = Math.max(sinceSeconds, count(row.created_at));
      const date = new Date(Number(row.created_at) * 1000);
      if (!text(row.request_id) || !Number.isFinite(date.getTime())) continue;
      const provider = providers.get(row.provider_id);
      const responseId = text(row.request_id).match(/(?:^|:)(resp_[^:]+)(?::collision:.*)?$/)?.[1] || '';
      const seconds = value => value == null ? null : count(value) / 1000;
      records.push({ importKey: `cc-switch:codex:${row.request_id}`, requestId: row.request_id,
        responseId, sessionId: session(row.session_id), providerId: row.provider_id,
        source: provider?.name || `CC Switch · ${row.provider_id}`, baseUrl: provider?.baseUrl || '',
        model: text(row.model) || text(row.request_model) || '未知模型', requestModel: text(row.request_model),
        timestamp: date.toISOString(), usage: routeUsage(row), usageVersion: 'cc-switch-v1',
        sourceType: 'cc-switch', sourceApp: 'Codex', detail: 'CC Switch 路由 · 实际上游请求',
        stream: row.is_streaming == null ? null : Boolean(row.is_streaming), statusCode: row.status_code,
        duration: seconds(row.duration_ms ?? row.latency_ms), ttft: seconds(row.first_token_ms) });
    }
    return { records, checkpoint: { dbPath, birthtimeMs: stat.birthtimeMs, rowid: maxRow, since: sinceSeconds, signature },
      diagnostics: { ...diagnostics, status: 'online', scanned: records.length } };
  } catch {
    // Never forward database errors or provider configuration: they may contain credentials.
    return { records: [], checkpoint, diagnostics: { ...diagnostics, status: 'error', warnings: ['CC Switch 路由日志暂时无法读取，将自动重试'] } };
  } finally { if (db) db.close(); }
}

function cliIdentity(call) {
  const parts = text(call.importKey).match(/^codex:([^:]+):(.+)$/);
  return { responseId: text(call.responseId) || (parts?.[2]?.startsWith('resp_') ? parts[2] : ''),
    sessionId: session(call.sessionId || parts?.[1]) };
}

function reconcileCodexRouting(state, records = []) {
  const calls = [...state.stations.flatMap(station => station.calls || []), ...(state.cliCalls || [])];
  const routes = calls.filter(call => call.sourceType === 'cc-switch' && count(call.tokens) > 0);
  const candidates = new Map(calls.filter(call => call.sourceType === 'codex-cli' && call.importKey).map(call => [call.importKey, call]));
  for (const record of records) if (record.sourceType === 'codex-cli') candidates.set(record.importKey, record);
  const suppressed = new Set();
  const byResponse = new Set(routes.map(route => route.responseId).filter(Boolean));
  const bySession = new Map();
  for (const route of routes) {
    if (!bySession.has(route.sessionId)) bySession.set(route.sessionId, []);
    bySession.get(route.sessionId).push(route);
  }
  const fuzzy = new Map();
  for (const [key, call] of candidates) {
    const identity = cliIdentity(call);
    if (identity.responseId && byResponse.has(identity.responseId)) { suppressed.add(key); continue; }
    if (!identity.sessionId) continue;
    const usage = call.usage || call;
    const matches = (bySession.get(identity.sessionId) || []).filter(route => (!identity.responseId || !route.responseId || identity.responseId === route.responseId)
      && [route.model, route.requestModel].includes(call.model)
      && Math.abs(Date.parse(route.timestamp) - Date.parse(call.timestamp)) <= 5000
      && ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].every(field => count(route[field]) === count(usage[field])));
    if (matches.length === 1) fuzzy.set(key, matches[0].importKey);
  }
  const counts = new Map();
  for (const route of fuzzy.values()) counts.set(route, (counts.get(route) || 0) + 1);
  for (const [key, route] of fuzzy) if (counts.get(route) === 1) suppressed.add(key);
  const removedKeys = [];
  const keep = call => { if (call.sourceType === 'codex-cli' && suppressed.has(call.importKey)) { removedKeys.push(call.importKey); return false; } return true; };
  for (const station of state.stations) station.calls = (station.calls || []).filter(keep);
  state.cliCalls = (state.cliCalls || []).filter(keep);
  state.cliImportedKeys = [...new Set([...(state.cliImportedKeys || []), ...suppressed])];
  return { records: records.filter(record => !suppressed.has(record.importKey)), removed: removedKeys.length,
    removedKeys, suppressedKeys: suppressed, suppressed: suppressed.size };
}

module.exports = { ccSwitchDbPaths, readCcSwitchUsage, routeUsage, reconcileCodexRouting };
