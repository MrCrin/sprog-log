const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const startRoute = source.slice(source.indexOf("app.post('/api/sleep/start'"), source.indexOf("app.put('/api/sleep/active/start'"));
const stopRoute = source.slice(source.indexOf("app.post('/api/sleep/stop'"), source.indexOf("app.post('/api/sleep',"));
const logHelper = source.slice(source.indexOf('function logSleepAttempt'), source.indexOf('// Explicit offsets'));

assert.ok(startRoute.includes("app.post('/api/sleep/start'"), 'start route slice is bounded');
assert.ok(stopRoute.includes("app.post('/api/sleep/stop'"), 'stop route slice is bounded');
assert.ok(logHelper.includes('console.log'), 'log helper slice is bounded');

const activeEntry = () => ({ id: 7, start_time: new Date('2024-01-02T20:00:00Z'), end_time: null, classification_override: null });

// `logs` collects the one-line breadcrumb each request emits; the real helper
// is exercised separately below so these route tests stay about behaviour.
function setup({ active = null, futureOverlap = false, stopMatches = true } = {}) {
  const handlers = {};
  const queries = [];
  const logs = [];
  const started = { id: 42, start_time: new Date('2024-01-02T20:00:00Z'), end_time: null };
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.startsWith('SELECT 1')) return { rows: futureOverlap ? [{}] : [] };
      if (sql.startsWith('INSERT INTO sleep_entries')) return { rows: [started] };
      if (sql.startsWith('UPDATE sleep_entries')) {
        if (!stopMatches) return { rows: [] };
        return { rows: [{ ...active, end_time: new Date('2024-01-03T06:30:00Z') }] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    }
  };
  const context = vm.createContext({
    app: { post: (route, fn) => { handlers[route] = fn; } },
    activeSleep: async () => active,
    sleepConflict: async (client, error) => ({ status: 409, body: { error, active } }),
    logSleepAttempt: (action, outcome, detail, entry, ip) => { logs.push({ action, outcome, detail, entry, ip }); },
    sleepMutation: async (res, operation) => {
      const result = await operation(client);
      res.status(result.status || 200).json(result.body);
    }
  });
  vm.runInContext(startRoute + stopRoute, context);
  return { handlers, queries, logs };
}

async function request(handler, body = {}) {
  const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
  await handler({ body, ip: '203.0.113.7' }, res);
  return res;
}

const writes = queries => queries.filter(q => /^(INSERT|UPDATE)/.test(q.sql)).length;

test('an accepted start returns the server timestamp', async () => {
  const { handlers, logs } = setup();
  const res = await request(handlers['/api/sleep/start']);
  assert.equal(res.code, 200);
  assert.equal(res.body.start_time.toISOString(), '2024-01-02T20:00:00.000Z');
  assert.equal(res.body.end_time, null);
  assert.deepEqual([logs[0].action, logs[0].outcome, logs[0].entry.id], ['start', 'ok', 42]);
});

test('a start that races an existing timer is refused and writes nothing', async () => {
  const active = activeEntry();
  const { handlers, queries, logs } = setup({ active });
  const res = await request(handlers['/api/sleep/start']);
  assert.equal(res.code, 409);
  assert.match(res.body.error, /already active/);
  assert.equal(res.body.active, active);
  assert.equal(writes(queries), 0);
  assert.deepEqual([logs[0].action, logs[0].outcome, logs[0].detail, logs[0].entry], ['start', 'conflict', 'Sleep is already active', active]);
});

test('a start blocked by a future interval is refused without an entry', async () => {
  const { handlers, queries, logs } = setup({ futureOverlap: true });
  const res = await request(handlers['/api/sleep/start']);
  assert.equal(res.code, 409);
  assert.equal(writes(queries), 0);
  assert.deepEqual([logs[0].action, logs[0].outcome, logs[0].detail, logs[0].entry],
    ['start', 'conflict', 'Sleep overlaps an existing entry', null]);
});

test('stop closes the matching timer and reports the completed row', async () => {
  const { handlers, logs } = setup({ active: activeEntry() });
  const res = await request(handlers['/api/sleep/stop'], { id: 7 });
  assert.equal(res.code, 200);
  assert.equal(res.body.end_time.toISOString(), '2024-01-03T06:30:00.000Z');
  assert.equal(res.body.id, 7);
  assert.deepEqual([logs[0].action, logs[0].outcome, logs[0].entry.id], ['stop', 'ok', 7]);
});

test('a stale stop id is refused without ending the current timer', async () => {
  const active = activeEntry();
  const { handlers, queries, logs } = setup({ active });
  const res = await request(handlers['/api/sleep/stop'], { id: 4 });
  assert.equal(res.code, 409);
  assert.equal(writes(queries), 0);
  assert.deepEqual([logs[0].action, logs[0].outcome, logs[0].detail], ['stop', 'conflict', 'Active sleep has changed']);
  assert.equal(logs[0].entry, active);
});

test('a stop with no timer running and an unmatchable update are both refused', async () => {
  const missing = setup();
  assert.equal((await request(missing.handlers['/api/sleep/stop'], { id: 7 })).code, 409);
  assert.deepEqual([missing.logs[0].action, missing.logs[0].outcome, missing.logs[0].entry], ['stop', 'conflict', null]);

  const refused = setup({ active: activeEntry(), stopMatches: false });
  assert.equal((await request(refused.handlers['/api/sleep/stop'], { id: 7 })).code, 409);
  assert.deepEqual([refused.logs[0].action, refused.logs[0].outcome, refused.logs[0].detail],
    ['stop', 'conflict', 'Sleep cannot end before it starts']);
});

test('the breadcrumb is a single log line that caps the client address', () => {
  const lines = [];
  const context = vm.createContext({ console: { log: line => lines.push(line) } });
  vm.runInContext(logHelper + '\nthis.log = logSleepAttempt;', context);
  context.log('start', 'ok', null, { id: 9 }, 'a'.repeat(300));
  context.log('stop', 'conflict', 'Active sleep has changed', null);
  assert.deepEqual(Array.from(lines), [
    '[sleep] start ok id=9 ip=' + 'a'.repeat(100),
    '[sleep] stop conflict (Active sleep has changed) ip='
  ]);
});

test('the audit table, helper and payload field stay gone', () => {
  assert.doesNotMatch(source, /sleep_audit/);
  assert.doesNotMatch(source, /recordSleepAudit/);
  const getRoute = source.slice(source.indexOf("app.get('/api/sleep'"), source.indexOf("app.put('/api/sleep/day-start'"));
  assert.doesNotMatch(getRoute, /audit/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
  assert.doesNotMatch(html, /data\.audit|sleepAuditLabel|Timer log/);
});
