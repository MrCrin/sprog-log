const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const helpers = html.slice(html.indexOf('    const SLEEP_PENDING_KEY'), html.indexOf('    function NightDisplayRow('));
assert.ok(helpers.includes('sendSleepIntentViaBeacon'), 'pending helper slice is bounded');

const KEY = 'sprog-sleep-pending';

// The browser pieces the helpers touch: localStorage for the intent that has
// to survive a killed tab, and the beacon queue used during teardown.
function load(stored) {
  const state = Object.assign({}, stored);
  const beacons = [];
  const context = vm.createContext({
    localStorage: {
      getItem: key => Object.prototype.hasOwnProperty.call(state, key) ? state[key] : null,
      setItem: (key, value) => { state[key] = String(value); },
      removeItem: key => { delete state[key]; }
    },
    navigator: { sendBeacon: (url, body) => { beacons.push({ url, body }); return true; } },
    Blob: class { constructor(parts) { this.text = parts.join(''); } }
  });
  vm.runInContext(helpers +
    '\nthis.api = { readSleepPending, writeSleepPending, sleepRetryDelay, sleepPendingOutcome, sendSleepIntentViaBeacon };', context);
  return { api: context.api, state, beacons };
}

test('an unconfirmed timer intent survives a reload and junk is ignored', () => {
  const { api, state } = load();
  assert.equal(api.readSleepPending(), null);
  api.writeSleepPending({ action: 'start', at: 1700 });
  assert.deepEqual(JSON.parse(state[KEY]), { action: 'start', at: 1700 });
  const restored = api.readSleepPending();
  assert.equal(restored.action, 'start');
  assert.equal(restored.at, 1700);
  api.writeSleepPending(null);
  assert.equal(Object.prototype.hasOwnProperty.call(state, KEY), false);
  assert.equal(load({ [KEY]: 'not json' }).api.readSleepPending(), null);
  assert.equal(load({ [KEY]: JSON.stringify({ action: 'delete-sleep' }) }).api.readSleepPending(), null);
  assert.equal(load({ [KEY]: JSON.stringify({ action: 'stop' }) }).api.readSleepPending(), null);
});

test('retries back off and cap at the slowest interval', () => {
  const { api } = load();
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(delay => api.sleepRetryDelay(delay)), [1500, 4000, 10000, 30000, 60000, 60000]);
});

test('a conflict that already matches the intent stops the retry loop', () => {
  const { api } = load();
  assert.equal(api.sleepPendingOutcome({ status: 409, body: { error: 'Sleep is already active' } }), 'satisfied');
  assert.equal(api.sleepPendingOutcome({ status: 409, body: { error: 'Active sleep has changed' } }), 'satisfied');
  assert.equal(api.sleepPendingOutcome({ status: 409, body: { error: 'Sleep cannot end before it starts' } }), 'satisfied');
  // A genuine refusal must not be retried forever.
  assert.equal(api.sleepPendingOutcome({ status: 409, body: { error: 'Sleep overlaps an existing entry' } }), 'fail');
  assert.equal(api.sleepPendingOutcome({ status: 400, body: { error: 'Invalid sleep id' } }), 'fail');
  assert.equal(api.sleepPendingOutcome({ status: 401, body: { error: 'locked' } }), 'fail');
  // No status means fetch itself rejected: offline, aborted, or the tab died.
  assert.equal(api.sleepPendingOutcome({}), 'retry');
  assert.equal(api.sleepPendingOutcome({ status: undefined }), 'retry');
  assert.equal(api.sleepPendingOutcome({ status: 502, body: null }), 'retry');
  assert.equal(api.sleepPendingOutcome({ status: 500, body: { error: 'Server error updating sleep' } }), 'retry');
});

test('a pending intent is queued for delivery while the page is torn down', () => {
  const { api, beacons } = load();
  assert.equal(api.sendSleepIntentViaBeacon({ action: 'start' }), true);
  assert.equal(api.sendSleepIntentViaBeacon({ action: 'stop', id: 7 }), true);
  assert.deepEqual(beacons.map(queued => queued.url), ['/api/sleep/start', '/api/sleep/stop']);
  assert.equal(beacons[0].body.text, '{}');
  assert.equal(beacons[1].body.text, '{"id":7}');
  assert.equal(api.sendSleepIntentViaBeacon(null), false);
});

test('the sleep view replays pending timers and refreshes when the phone wakes', () => {
  assert.match(html, /const focus = \(\) => \{ setNow\(Date\.now\(\)\); refresh\(\); flushPending\(\); \}/);
  assert.match(html, /if \(intent\) \{ setPending\(intent\); flushPending\(\); \}/);
  assert.match(html, /document\.addEventListener\('visibilitychange', visibility\)/);
  assert.match(html, /window\.addEventListener\('pagehide', beacon\)/);
  assert.match(html, /if \(document\.hidden\) \{ beacon\(\); return; \}/);
  assert.match(html, /schedulePendingRetry\(sleepRetryDelay\(next\.attempts - 1\)\)/);
  assert.match(html, /clearTimeout\(retryTimer\.current\)/);
});

test('the timer button states an unconfirmed request and shows server confirmation', () => {
  assert.match(html, /onClick=\{toggleTimer\}/);
  assert.match(html, /'Starting sleep…' : 'Ending sleep…'/);
  assert.match(html, /\+ \(pending\.attempts \? ' retrying' : ''\)/);
  assert.match(html, /confirmed by the server/);
  assert.match(html, /still being sent to the server and will retry by itself/);
  // A stale PIN session used to fail every write with the bare word "locked".
  assert.match(html, /Your session expired\. Unlock the app again/);
  assert.match(html, /setError\(errorMessage\(err, 'Could not refresh sleep data\. Please try again\.'\)\)/);
  // The old one-shot call that dropped the intent on any failure is gone.
  assert.doesNotMatch(html, /mutate\('\/api\/sleep\/' \+ \(data\.active \? 'stop' : 'start'\)/);
});
