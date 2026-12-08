import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const annualEvents = readFileSync(new URL('../assets/js/annual-events.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../assets/css/style.css', import.meta.url), 'utf8');

test('Gesamtbelegungsplan markiert den heutigen Tag in Wochenkopf und Tageszellen', () => {
  assert.match(app, /<div class="week-day-head \$\{isToday \? 'is-today' : ''\}"/);
  assert.match(app, /<div class="week-day-cell \$\{isToday \? 'is-today' : ''\}"/);
});

test('Ereigniskalender markiert den heutigen Tag in Tag-, Wochen- und Monatsansicht', () => {
  assert.match(annualEvents, /const isToday = keys\[i\] === todayKey;/);
  assert.match(annualEvents, /<div class="annual-day \$\{isToday \? 'is-today' : ''\}" data-date="\$\{keys\[i\]\}"/);
  assert.match(annualEvents, /const isToday = dateStr === todayKey;/);
  assert.match(annualEvents, /class="annual-day \$\{isToday \? 'is-today' : ''\}" data-month="\$\{monthCursor.getMonth\(\) \+ 1\}\" data-day="\$\{day\}\"/);
});

test('Hervorhebung des heutigen Tages besitzt sichtbare Styles', () => {
  assert.match(css, /\.week-day-head\.is-today\s*\{[^}]*background:\s*var\(--primary-soft\)/);
  assert.match(css, /\.week-day-cell\.is-today\s*\{[^}]*background:\s*var\(--primary-soft\)/);
  assert.match(css, /\.annual-day\.is-today\s*\{[^}]*background:\s*var\(--primary-soft\)/);
});
