import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../assets/js/annual-events.js', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('function bindAnnualDateButtons('), source.indexOf('function drawAnnualRangeView('));

test('Datumsschaltfläche öffnet den gewählten lokalen Tag einschließlich Jahreswechsel', () => {
  const button = { dataset: { annualDate: '2027-01-01' } };
  const app = { querySelectorAll: selector => { assert.equal(selector, '[data-annual-date]'); return [button]; } };
  const store = {}, setNotice = () => {};
  const context = { app, store, setNotice };
  vm.runInNewContext(`let monthCursor = new Date(2026, 11, 1); let annualView = 'month'; let called = false;
    function drawCalendar(a, s, n) { called = a === app && s === store && n === setNotice; }
    ${helper}
    bindAnnualDateButtons(app, store, setNotice); app.querySelectorAll('[data-annual-date]')[0].onclick();
    result = [monthCursor.getFullYear(), monthCursor.getMonth() + 1, monthCursor.getDate(), annualView, called];`, context);
  assert.deepEqual(Array.from(context.result), [2027, 1, 1, 'day', true]);
});

test('Monats- und Wochenraster haben beschriftete Datumsschaltflächen', () => {
  assert.match(source, /data-annual-date="\$\{keys\[i\]\}" aria-label=/);
  assert.match(source, /data-annual-date="\$\{dateStr\}" aria-label=/);
  assert.equal((source.match(/bindAnnualDateButtons\(app, store, setNotice\);/g) || []).length, 2);
  assert.match(source, /closest\('\[data-edit-event\], \[data-annual-date\]'\)/);
  assert.match(source, /calendar\.addEventListener\('dblclick', createFromCell\)/);
  assert.match(source, /calendar\.addEventListener\('contextmenu', createFromCell\)/);
});

test('Erstellen übernimmt in der Tagesansicht das gewählte Datum', () => {
  assert.equal((source.match(/month: monthCursor\.getMonth\(\) \+ 1, day: monthCursor\.getDate\(\)/g) || []).length, 4);
  assert.match(source, /openEventForm\(app, store, setNotice, null, null, true\)/);
});
