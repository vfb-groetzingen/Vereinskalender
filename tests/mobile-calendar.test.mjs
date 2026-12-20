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
