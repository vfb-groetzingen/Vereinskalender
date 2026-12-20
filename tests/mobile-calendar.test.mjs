import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../assets/css/style.css', import.meta.url), 'utf8');
const mobile = css.slice(css.lastIndexOf('/* Kompakte Kalender- und Hauptnavigation'));

test('mobile navigation opens accessibly and the header scrolls with the page', () => {
  assert.match(app, /class="mobile-menu-toggle" aria-controls="header-menu" aria-expanded="false"/);
  assert.match(app, /menuButton\.setAttribute\('aria-expanded', String\(open\)\)/);
  assert.match(app, /event\.key === 'Escape'/);
  assert.match(mobile, /@media screen and \(max-width: 640px\)/);
  assert.match(mobile, /\.site-header\s*\{\s*position:\s*static/);
  assert.match(mobile, /\.header-menu\.is-mobile-open\s*\{\s*display:\s*flex/);
});

test('room and combined time grids fit the week on a narrow screen', () => {
  assert.match(app, /class="tg tg-mobile-fit"/);
  assert.match(app, /class="tg combined-time-grid tg-mobile-fit"/);
  assert.match(mobile, /\.combined-time-grid\.tg-mobile-fit\s*\{\s*min-width:\s*0;\s*width:\s*100%/);
  assert.match(mobile, /grid-template-columns:\s*repeat\(var\(--cols\),\s*minmax\(0,\s*1fr\)\)/);
  assert.doesNotMatch(app, /style="grid-template-columns:repeat\(\$\{range\.days\.length\},minmax\(110px,1fr\)\)"/);
});

test('day headings remain accessible and lead to the relevant day view', () => {
  assert.match(app, /class="tg-head tg-day-button" data-goto="\$\{L\.ymd\(d\)\}"/);
  assert.match(app, /class="tg-head tg-day-button" data-plan-goto="\$\{L\.ymd\(day\)\}"/);
  assert.match(app, /S\.roomAnchor = new Date\(y, m - 1, d\); S\.roomView = 'day'/);
  assert.match(app, /S\.combinedAnchor = new Date\(year, month - 1, day\); S\.combinedRange = 'day'/);
});

test('filters and extra actions can be opened and creation remains accessible', () => {
  assert.match(app, /data-mobile-toggle="combined-filter-options"/);
  assert.match(app, /S\.mobileFiltersOpen = open/);
  assert.match(app, /id="btn-new-mobile"/);
  assert.match(app, /id="combined-new-mobile"/);
  assert.match(mobile, /\.mobile-disclosure:not\(\.is-mobile-open\)\s*\{\s*display:\s*none/);
});

test('mobile combined view places filters and creation in a compact header', () => {
  assert.match(app, /combined-title-short">Gesamtplan/);
  assert.match(app, /class="btn mobile-disclosure-toggle combined-filter-button" data-mobile-toggle="combined-filter-options"/);
  assert.match(app, /id="combined-new-mobile" aria-label="Neuer Termin"/);
  const compact = css.slice(css.lastIndexOf('/* Gesamtplan am Handy:'));
  assert.match(compact, /\.combined-calendar-wrap,[\s\S]*?\.cal-wrap\s*\{\s*display:\s*block\s*!important/);
  assert.match(compact, /\.combined-legend\s*\{\s*display:\s*none/);
  assert.match(compact, /\.combined-toolbar\s*\{\s*display:\s*grid/);
});

test('landscape phones receive the compact menu and seven-column calendar', () => {
  const compact = css.slice(css.indexOf('/* Kompakte Kalender- und Hauptnavigation'));
  assert.match(compact, /screen and \(orientation: landscape\) and \(max-width: 1024px\) and \(max-height: 500px\)/);
  assert.match(compact, /\.room-toolbar\s*\{/);
  assert.match(compact, /\.combined-toolbar\s*\{\s*grid-template-columns: auto minmax\(0, 1fr\) auto auto/);
});

test('time-grid wrappers use page scrolling and the month view keeps its wrapper', () => {
  assert.match(app, /S\.roomView === 'month' \? '' : 'time-grid-wrap'/);
  assert.match(css, /\.cal-wrap\.time-grid-wrap,\s*\.combined-main \.combined-calendar-wrap\s*\{\s*overflow:\s*visible/);
});

test('both jump buttons move a scrollable ancestor to the correct edge', () => {
  assert.match(app, /calendarJumpButton\('end'\)/);
  assert.match(app, /calendarJumpButton\('start'\)/);
  const source = app.slice(app.indexOf('function bindCalendarJumps() {'), app.indexOf('\nfunction timeGrid('));
  for (const [width, height] of [[390, 844], [844, 390]]) {
    const area = { scrollTop: 400 };
    const calls = [];
    const timeBody = { scrollIntoView: (options) => { area.scrollTop = 800; calls.push(['end', options]); } };
    const grid = { querySelector: (selector) => selector === '.tg-axis > .tg-body' ? timeBody : null };
    const buttons = [
      { dataset: { calendarJump: 'end' }, scrollIntoView: (options) => { area.scrollTop = 0; calls.push(['start', options]); } },
      { dataset: { calendarJump: 'start' } }
    ];
    const fakeDocument = {
      querySelectorAll: () => buttons,
      querySelector: (selector) => selector === '.tg-mobile-fit' ? grid : selector === '[data-calendar-jump="end"]' ? buttons[0] : null
    };
    const fakeWindow = { innerWidth: width, innerHeight: height, scrollTo: () => { throw new Error('viewport-only scroll cannot move the nested ancestor'); } };
    new Function('document', 'window', `${source}; bindCalendarJumps();`)(fakeDocument, fakeWindow);
    buttons[0].onclick();
    assert.equal(area.scrollTop, 800);
    buttons[1].onclick();
    assert.equal(area.scrollTop, 0);
    assert.deepEqual(calls, [['end', { block: 'end', behavior: 'auto' }], ['start', { block: 'start', behavior: 'auto' }]]);
  }
});

test('missing scroll targets do not throw', () => {
  const source = app.slice(app.indexOf('function bindCalendarJumps() {'), app.indexOf('\nfunction timeGrid('));
  const buttons = [{ dataset: { calendarJump: 'end' } }, { dataset: { calendarJump: 'start' } }];
  const doc = { querySelectorAll: () => buttons, querySelector: () => null };
  new Function('document', `${source}; bindCalendarJumps();`)(doc);
  assert.doesNotThrow(() => buttons.forEach((button) => button.onclick()));
});

test('room and combined grids do not draw an extra hour over the lower button', () => {
  const roomSource = app.slice(app.indexOf('function timeGrid('), app.indexOf('\nfunction monthGrid('));
  const combinedSource = app.slice(app.indexOf('function combinedTimeGrid('), app.indexOf('\nasync function renderCombinedPlan('));
  const days = Array.from({ length: 7 }, (_, i) => new Date(2026, 11, 14 + i));
  const range = { days };
  const state = { roomView: 'week', bookings: [], calendarEvents: [] };
  const logic = { ymd: (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` };
  const layout = { timeGridBlocks: () => [], segmentsForDays: () => [] };
  const names = ['DS', 'DE', 'HOUR_PX', 'S', 'L', 'LY', 'calendarEventsForDay', 'combinedCalendarEventsForDay', 'calendarEventMarkerList', 'dayName', 'dayLong', 'isoWeekNumber', 'esc'];
  const values = [7, 23, 48, state, logic, layout, () => [], () => [], () => '', () => 'Mo', () => 'Datum', () => 51, String];
  const roomGrid = new Function(...names, `${roomSource}; return timeGrid;`)(...values)(range, [], 'room');
  const combinedGrid = new Function(...names, `${combinedSource}; return combinedTimeGrid;`)(...values)(range, []);
  for (const html of [roomGrid, combinedGrid]) {
    assert.equal((html.match(/class="tg-hour"/g) || []).length, 7 * 16);
    assert.equal((html.match(/class="tg-label"/g) || []).length, 17);
    assert.match(html, /class="tg-label" style="height:0px">23:00/);
    assert.match(html, /class="tg-body"(?: data-date="[^"]+")? style="height:768px"/);
  }
  assert.match(css, /\.calendar-jump\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*2/);
});
