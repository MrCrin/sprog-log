const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('public/index.html', 'utf8');
const source = html.slice(html.indexOf('    const SECTION_STORAGE_KEY'), html.indexOf('    function App()'));

function helpers(localStorage) {
  return vm.runInNewContext(source + '\n({ readLastSection, writeLastSection })', { localStorage });
}

test('last selected section survives a reload and defaults to tracking', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const first = helpers(storage);
  assert.equal(first.readLastSection(), 'growth');
  first.writeLastSection('sleep');
  assert.equal(helpers(storage).readLastSection(), 'sleep');
  first.writeLastSection('growth');
  assert.equal(helpers(storage).readLastSection(), 'growth');
  values.set('sprog-last-section', 'invalid');
  assert.equal(first.readLastSection(), 'growth');
});

test('unavailable storage does not prevent navigation', () => {
  const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const { readLastSection, writeLastSection } = helpers(storage);
  assert.equal(readLastSection(), 'growth');
  assert.doesNotThrow(() => writeLastSection('sleep'));
});

test('navigation initializes and saves the selected section', () => {
  assert.match(html, /useState\(readLastSection\)/);
  assert.match(html, /setSection\(item\.key\); writeLastSection\(item\.key\)/);
});
