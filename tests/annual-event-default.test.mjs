import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../assets/js/annual-events.js', import.meta.url), 'utf8');
const start = source.indexOf('function openEventForm(');
const end = source.indexOf('  const recipients =', start);
assert.ok(start >= 0 && end > start);
const setup = source.slice(start, end);

function init({event = null, initialDate = null, reminderMode = false, cursor = '2029-03-01T00:00:00'} = {}) {
  const context = {
    event, initialDate, reminderMode,
    monthCursor: new Date(cursor),
    crypto: {randomUUID: () => 'test-only'},
    document: {createElement: () => ({})},
  };
  vm.runInNewContext(`${setup}\n return {selectedRecurrence, dateValue, endDateValue};\n}\nresult = openEventForm(null, null, null, event, initialDate, reminderMode);`, context);
  return context.result;
}

test('new event defaults to once and uses today when no calendar date selected', () => {
  const result = init();
  const today = new Date();
  const expected = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  assert.equal(result.selectedRecurrence, 'once');
  assert.equal(result.dateValue, expected);
  assert.equal(result.endDateValue, expected);
});

test('new event on a chosen day preserves selected calendar year, including leap day', () => {
  const result = init({initialDate:{month:2,day:29}, cursor:'2028-02-29T00:00:00'});
  assert.equal(result.selectedRecurrence, 'once');
  assert.equal(result.dateValue, '2028-02-29');
  assert.equal(result.endDateValue, '2028-02-29');
});

test('existing annual and once recurrence and dates remain unchanged', () => {
  const annual = init({event:{id:'e1',recurrence:'annual',event_month:9,event_day:8}});
  const once = init({event:{id:'e2',recurrence:'once',event_date:'2027-01-03',event_end_date:'2027-01-05'}});
  assert.equal(annual.selectedRecurrence, 'annual');
  assert.equal(once.selectedRecurrence, 'once');
  assert.equal(once.dateValue, '2027-01-03');
  assert.equal(once.endDateValue, '2027-01-05');
});

test('legacy existing event fallback and annual reminder behaviour are preserved', () => {
  assert.equal(init({event:{id:'legacy'}}).selectedRecurrence, 'annual');
  assert.equal(init({reminderMode:true}).selectedRecurrence, 'annual');
  assert.equal(init({reminderMode:true,event:{id:'r',recurrence:'once'}}).selectedRecurrence, 'annual');
});

test('the select marks the chosen value and the help text names the new default', () => {
  assert.match(source, /value="once" \$\{selectedRecurrence === 'once' \? 'selected' : ''\}>Einmalig/);
  assert.match(source, /value="annual" \$\{selectedRecurrence === 'annual' \? 'selected' : ''\}>Jährliche Wiederholung/);
  assert.ok(source.includes('Standard ist „Einmalig“.'));
  assert.ok(!source.includes('Standard ist die jährliche Wiederholung.'));
});
