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

test('the timer button shows progress and success as icons, not message boxes', () => {
  // Three pulsing dots while unconfirmed, a tick when the server answers, then
  // the new action label fades in.
  assert.match(html, /function SleepDots\(/);
  assert.match(html, /function SleepTick\(/);
  assert.match(html, /\.sleep-dot \{/);
  assert.match(html, /@keyframes sleep-dot/);
  assert.match(html, /@keyframes sleep-tick-pop/);
  assert.match(html, /@keyframes sleep-label-in/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /onClick=\{toggleTimer\}/);
  assert.match(html, /<SleepDots tone=\{pending\.attempts \? 'text-amber-200' : undefined\} \/>/);
  assert.match(html, /<SleepTick \/>/);
  assert.match(html, /className="sleep-label"/);
  assert.match(html, /setTimeout\(\(\) => setFlash\(null\), 900\)/);
  assert.match(html, /disabled=\{busy \|\| !!flash\}/);
  assert.match(html, /Starting sleep, sending to the server/);
  assert.match(html, /title=\{pending \? 'Still sending to the server\. Tap to retry now\.' : undefined\}/);
  // The old message boxes are gone; only a compact inline error line remains.
  assert.doesNotMatch(html, /text-emerald-700 dark:text-emerald-300 bg-emerald-50/);
  assert.doesNotMatch(html, /still being sent to the server and will retry by itself/);
  assert.doesNotMatch(html, /Starting sleep…/);
  // Accessibility: the status is announced, not drawn.
  assert.match(html, /className="sr-only" role="status">\{notice\}/);
  assert.match(html, /setNotice\('Still sending to the server, attempt ' \+ next\.attempts \+ '\.'\)/);
  // The old one-shot call that dropped the intent on any failure is gone.
  assert.doesNotMatch(html, /mutate\('\/api\/sleep\/' \+ \(data\.active \? 'stop' : 'start'\)/);
});

test('the timer card keeps its height while the button changes state', () => {
  // Dots and tick are much shorter than the label, so the button height must
  // be fixed or the card (and everything below it) jumps on every tap.
  assert.match(html, /const timerButtonClass = 'h-10 /);
  // The edit affordance next to the timer is hidden rather than unmounted, so
  // the header row does not grow the moment a sleep starts.
  assert.match(html, /disabled=\{!data\.active \|\| busy\}/);
  assert.match(html, /\(data\.active \? '' : ' invisible'\)/);
  assert.doesNotMatch(html, /\{data\.active && <button type="button" disabled=\{busy\} aria-label="Edit active sleep start time"/);
});

test('failures surface as a compact inline line, not another box', () => {
  assert.match(html, /Your session expired\. Unlock the app again/);
  assert.match(html, /setError\(errorMessage\(err, 'Could not refresh sleep data\. Please try again\.'\)\)/);
  assert.match(html, /role="alert" className="flex items-start gap-2 text-sm text-red-600/);
});
