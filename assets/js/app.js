import { fitBookingDialogToVisualViewport } from './booking-viewport.js';
import { CONFIG } from './config.js';
import * as L from './logic.js';
import * as LY from './layout.js';
import { ROOT, loadSeed, createStore, friendlyError } from './data.js';
import { createQrMatrix, qrMatrixToSvgDataUrl, qrMatrixToPngDataUrl } from './qr-generator.js';
import { renderAnnualEvents } from './annual-events.js';
import { renderMailComposer } from './mail-composer.js';
import { calendarColorsForResources, calendarColorStyles, normalizeCalendarColor } from './calendar-colors.js';
import { DEFAULT_ADMIN_NAV, DEFAULT_CONFIG_NAV, normaliseMenu, mountConfiguration } from './admin-config.js';

const HOUR_PX = 48;          // Kalender: Pixel je Stunde
const TL_HOUR_PX = 40;       // Belegungsplan: Pixel je Stunde
const TL_ROW_LANE = 26;      // Belegungsplan: Höhe je Spur
const DS = CONFIG.DAY_START;
const DE = CONFIG.DAY_END;
const BASE = CONFIG.BASE_PATH.replace(/\/$/, '');
const HOME = BASE + '/';
const LOGO_URL = new URL('assets/images/vfb-groetzingen-logo.jpg', ROOT).href;
const $ = (s, r = document) => r.querySelector(s);
const esc = L.escapeHtml;
const app = $('#app');
const newUuid = () => globalThis.crypto?.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0;
  return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});

const S = {
  store: null,
  seed: null,
  resources: [],
  allResources: [],
  categories: [],
  bookings: [],
  calendarEvents: [],
  futureList: [],
  roomView: 'week',
  roomAnchor: new Date(),
  planRange: 'week',
  planAnchor: new Date(),
  combinedRange: 'week',
  combinedAnchor: new Date(),
  mobileFiltersOpen: false,
  hiddenRes: new Set(),
  catFilter: '',
  notice: null,
  publicContent: null
};

const PRESENCE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
let presenceHeartbeatTimer = null;
let adminPresencePollTimer = null;
let adminPresenceRequestInFlight = false;
let adminPresencePollGeneration = 0;

// ---------- Routing ----------
function relPath() {
  let p = location.pathname;
  if (BASE && p.startsWith(BASE)) p = p.slice(BASE.length);
  return p.replace(/\/+$/, '') || '/';
}

function parseRoute() {
  const p = relPath();
  if (p === '/') return { name: 'home' };
  if (p === '/belegungsplan') return { name: 'plan' };
  if (p === '/belegungsplan/gesamt') return { name: 'combinedPlan' };
  if (p === '/admin') return { name: 'admin', section: new URLSearchParams(location.search).get('section') || 'overview', config: new URLSearchParams(location.search).get('config') || 'general' };
  if (p === '/ereignisse') return { name: 'annualEvents' };
  if (p === '/mail') return { name: 'mailComposer' };
  if (p === '/kalender-abonnieren') return { name: 'calendarSubscription' };
  const m = p.match(/^\/raeume\/([a-z0-9-]+)$/);
  if (m) {
    const res = S.resources.find((r) => r.slug === m[1]);
    return res ? { name: 'room', res } : { name: '404' };
  }
  return { name: '404' };
}

function go(path, { replace = false } = {}) {
  const url = BASE + path;
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  window.scrollTo(0, 0);
  render();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  go(a.getAttribute('data-link'));
});
document.addEventListener('click', (e) => {
  const exportButton = e.target.closest('[data-export-target]');
  if (exportButton) { e.preventDefault(); openExportDialog(exportButton.dataset.exportTarget || 'all'); return; }
  const printButton = e.target.closest('[data-print-view]');
  if (printButton) { e.preventDefault(); window.print(); return; }
  const bulkDeleteButton = e.target.closest('[data-bulk-delete]');
  if (bulkDeleteButton) { e.preventDefault(); openBulkDeleteDialog(); }
});
window.addEventListener('popstate', () => render());

// ---------- Hilfen ----------
function setNotice(type, text) {
  S.notice = { type, text };
  renderNotice();
}
function renderNotice() {
  const el = $('#notice');
  if (!el) return;
  if (!S.notice) { el.hidden = true; el.textContent = ''; return; }
  el.hidden = false;
  el.className = 'notice notice-' + S.notice.type;
  el.textContent = S.notice.text;
  if (S.notice.type !== 'error') setTimeout(() => { if (S.notice && S.notice.text === el.textContent) { S.notice = null; renderNotice(); } }, 4000);
}

const isEditor = () => S.store.isEditor();
const resById = (id) => S.resources.find((r) => r.id === id);
const catById = (id) => S.categories.find((c) => c.id === id);
const catColor = (id) => catById(id)?.color || '#4a5568';
const dayName = (d) => d.toLocaleDateString('de-DE', { weekday: 'short' });

async function loadCalendarEventOccurrences({ from, to, resourceIds = null }) {
  try {
    S.calendarEvents = await S.store.getAnnualEventCalendarOccurrences({ from, to, resourceIds });
  } catch (error) {
    // Calendar data remains usable if the optional event-calendar migration has not been applied yet.
    console.warn('Ereignisse konnten für den Kalender nicht geladen werden.', error);
    S.calendarEvents = [];
  }
}

function calendarEventsForDay(day, resourceId = null, categoryId = '') {
  const date = L.ymd(day);
  return (S.calendarEvents || []).filter((marker) => String(marker.event_date).slice(0, 10) === date
    && (!resourceId || marker.resource_id === resourceId)
    && (!categoryId || marker.category_id === categoryId));
}

function calendarEventMarker(marker, resourceLabel = '') {
  const title = `${resourceLabel ? `${resourceLabel} · ` : ''}${marker.title}`;
  const category = catById(marker.category_id)?.name || marker.category_name || 'Kategorie nicht gesetzt';
  const resourceColors = Array.isArray(marker.resource_colors) && marker.resource_colors.length
    ? marker.resource_colors.map((color) => normalizeCalendarColor(color)).filter(Boolean)
    : calendarColorsForResources([marker.resource_id], S.resources);
  const style = resourceColors.length
    ? calendarColorStyles(resourceColors)
    : { border: normalizeCalendarColor(marker.category_color || catColor(marker.category_id), '#4a5568'), background: '#f1f4f8' };
  return `<span class="calendar-marker" style="--marker-color:${style.border};--marker-background:${style.background}" title="${esc(`${title} · ${category} · ganztägig, blockiert keine Buchung`)}">${esc(title)}</span>`;
}

function calendarEventMarkerList(markers, { max = 2, resourceLabel = (marker) => marker.resource_name || '' } = {}) {
  if (!markers.length) return '';
  const shown = markers.slice(0, max).map((marker) => calendarEventMarker(marker, resourceLabel(marker))).join('');
  const more = markers.length > max ? `<span class="calendar-marker-more">+${markers.length - max} weitere</span>` : '';
  return `${shown}${more}`;
}

function combinedCalendarEventsForDay(day, resourceIds, categoryId = '') {
  const selected = new Set(resourceIds);
  const grouped = new Map();
  for (const marker of calendarEventsForDay(day, null, categoryId)) {
    if (!selected.has(marker.resource_id)) continue;
    const key = `${marker.event_id}:${String(marker.event_date).slice(0, 10)}`;
    let item = grouped.get(key);
    if (!item) {
      item = { ...marker, _resources: new Map() };
      grouped.set(key, item);
    }
    const resource = resById(marker.resource_id);
    if (resource) item._resources.set(resource.id, { name: resource.name, color: normalizeCalendarColor(resource.color) });
  }
  return [...grouped.values()].map((item) => {
    const resources = [...item._resources.values()];
    return { ...item, resource_name: resources.map((resource) => resource.name).join(', '), resource_colors: resources.map((resource) => resource.color).filter(Boolean) };
  });
}
const dayLong = (d) => d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
const monthLabel = (d) => d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
const hhmm = (d) => L.fmtTime(d);

function roomUrl(slug) { return BASE + '/raeume/' + slug; }
function roomAbsoluteUrl(slug) { return new URL(`raeume/${encodeURIComponent(slug)}`, ROOT).href; }

// ---------- Kopfbereich ----------
function renderHeader() {
  const s = S.store;
  const who = s.isEditor()
    ? `<span class="badge badge-role">${s.role === 'admin' ? 'Administrator' : 'Bearbeiter'}</span>`
    : '<span class="badge">Besucher</span>';
  const demo = s.mode === 'demo' ? '<span class="badge badge-demo" title="Beispieldaten im Browser. Keine echte Anmeldung und keine echte Sicherheit.">Demo-Modus</span>' : '';
  const authBtn = s.isEditor() || (s.mode === 'supabase' && s.session)
    ? '<button type="button" class="btn btn-ghost" id="btn-logout">Abmelden</button>'
    : '<button type="button" class="btn btn-ghost" id="btn-login">Anmelden</button>';
  const adminLink = s.mode === 'supabase' && s.isAdmin() ? `<a href="${BASE}/admin" data-link="/admin">Administration</a>` : '';
  const eventsLink = s.mode === 'supabase' && s.isEditor() ? `<a href="${BASE}/ereignisse" data-link="/ereignisse">Ereignisse</a>` : '';
  const mailLink = s.mode === 'supabase' && s.isEditor() ? `<a href="${BASE}/mail" data-link="/mail">E-Mail</a>` : '';
  const passwordBtn = s.mode === 'supabase' && s.session ? '<button type="button" class="btn btn-ghost" id="btn-password">Passwort</button>' : '';
  $('#header').innerHTML = `
    <div class="wrap topbar">
      <a class="brand" href="${HOME}" data-link="/" aria-label="Zur Startseite"><img class="brand-logo" src="${esc(LOGO_URL)}" alt="VfB 04 Grötzingen e. V. – Hier ist Sport daheim"></a>
      <button type="button" class="mobile-menu-toggle" aria-controls="header-menu" aria-expanded="false" aria-label="Menü öffnen"><span aria-hidden="true">☰</span></button>
      <div class="header-menu" id="header-menu">
      <nav class="nav" aria-label="Hauptnavigation">
        <a href="${HOME}" data-link="/">Start</a>
        <a href="${BASE}/belegungsplan/gesamt" data-link="/belegungsplan/gesamt" aria-label="Gesamtbelegungsplan">Gesamtbelegungsplan</a>
        <a href="${BASE}/kalender-abonnieren" data-link="/kalender-abonnieren">Kalender abonnieren</a>
        ${eventsLink}
        ${mailLink}
        ${adminLink}
      </nav>
      <div class="auth">${demo}${who}${passwordBtn}${authBtn}</div>
      </div>
    </div>`;
  const menuButton = $('.mobile-menu-toggle');
  const menu = $('#header-menu');
  menuButton.addEventListener('click', () => {
    const open = menu.classList.toggle('is-mobile-open');
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.classList.contains('is-mobile-open')) {
      menu.classList.remove('is-mobile-open');
      menuButton.setAttribute('aria-expanded', 'false');
      menuButton.setAttribute('aria-label', 'Menü öffnen');
      menuButton.focus();
    }
  });
  const li = $('#btn-login'); if (li) li.addEventListener('click', openLogin);
  const pw = $('#btn-password'); if (pw) pw.addEventListener('click', () => openPasswordDialog({ title: 'Passwort ändern' }));
  const lo = $('#btn-logout'); if (lo) lo.addEventListener('click', async () => { stopPresenceHeartbeat(); await s.signOut(); setNotice('ok', 'Sie sind abgemeldet.'); render(); });
}

// ---------- Startseite ----------
function renderHome() {
  const rooms = S.resources.filter((r) => r.type === 'raum');
  const plaetze = S.resources.filter((r) => r.type === 'platz');
  const list = (arr) => arr.map((r) => `
    <li class="room-item">
      <span class="chip" style="background:${esc(r.color)}" aria-hidden="true"></span>
      <a class="room-name" href="${roomUrl(r.slug)}" data-link="/raeume/${esc(r.slug)}">${esc(r.name)}</a>
      <span class="room-actions">
        <span class="qr-downloads" data-qr-downloads="${esc(r.slug)}"><a class="btn btn-small" data-qr-svg href="#" download="qr-${esc(r.slug)}.svg">QR SVG</a><a class="btn btn-small" data-qr-png href="#" download="qr-${esc(r.slug)}.png">QR PNG</a><span class="hint" data-qr-error role="status" hidden></span></span>
        <button type="button" class="btn btn-small btn-ghost" data-poster-slug="${esc(r.slug)}" disabled aria-label="QR-Plakat für ${esc(r.name)} drucken">Plakat drucken</button>
        <button type="button" class="btn btn-small btn-ghost" data-copy="${esc(roomAbsoluteUrl(r.slug))}">Link kopieren</button>
      </span>
    </li>`).join('');
  app.innerHTML = `
    <section class="hero">
      <h1>${esc(S.publicContent?.home_title || 'Räume und Plätze auf einen Blick')}</h1>
      <p>${esc(S.publicContent?.home_intro || 'Alle Termine sind ohne Anmeldung einsehbar. Änderungen sind nur für berechtigte Mitglieder möglich.')}</p>
    </section>
    <div class="cards">
      <a class="card" href="#raeume"><h2>Raumverwaltung</h2><p>Eigener Kalender für jeden Raum, mit Tages-, Wochen- und Monatsansicht.</p><span class="card-link">Zu den Raumkalendern</span></a>
      <a class="card" href="${BASE}/belegungsplan" data-link="/belegungsplan"><h2>Belegungsplan</h2><p>Plätze und Räume im Zeitstrahl. Mit Filter nach Datum, Platz und Kategorie.</p><span class="card-link">Zum Belegungsplan</span></a>
    </div>
    <section id="raeume" class="section">
      <h2>${esc(S.publicContent?.rooms_title || 'Raumkalender')}</h2>
      <p class="muted">${esc(S.publicContent?.rooms_intro || 'Jeder Raum hat einen dauerhaften Link und einen QR-Code, der direkt zum Kalender führt.')}</p>
      <h3>Räume</h3>
      <ul class="room-list">${list(rooms)}</ul>
      <h3>Plätze</h3>
      <ul class="room-list">${list(plaetze)}</ul>
    </section>`;
  bindCopy();
  bindQrDownloads();
  bindPosterButtons();
}

function fallbackCopyText(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '0';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand('copy');
  textarea.remove();
  return copied;
}

function bindCopy() {
  document.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const url = button.dataset.copy;
    try {
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard API nicht verfügbar');
        await navigator.clipboard.writeText(url);
      } catch {
        if (!fallbackCopyText(url)) throw new Error('Kopieren durch Browser- oder Iframe-Berechtigungen blockiert');
      }
      setNotice('ok', 'Direktlink zum Kalender wurde kopiert.');
    } catch {
      setNotice('error', 'Der Direktlink konnte nicht automatisch kopiert werden: ' + url);
    }
  }));
}

function bindQrDownloads() {
  document.querySelectorAll('[data-qr-downloads]').forEach((container) => {
    const slug = container.dataset.qrDownloads;
    const svgLink = container.querySelector('[data-qr-svg]');
    const pngLink = container.querySelector('[data-qr-png]');
    const error = container.querySelector('[data-qr-error]');
    try {
      const matrix = createQrMatrix(roomAbsoluteUrl(slug));
      svgLink.href = qrMatrixToSvgDataUrl(matrix);
      pngLink.addEventListener('click', (event) => {
        if (pngLink.dataset.generated === 'true') return;
        event.preventDefault();
        try {
          pngLink.href = qrMatrixToPngDataUrl(matrix);
          pngLink.dataset.generated = 'true';
          pngLink.click();
        } catch (err) {
          pngLink.hidden = true;
          if (error) { error.hidden = false; error.textContent = `PNG konnte nicht erstellt werden: ${err.message}`; }
        }
      });
      document.querySelectorAll('[data-poster-slug]').forEach((button) => {
        if (button.dataset.posterSlug === slug) button.disabled = false;
      });
    } catch (err) {
      svgLink.hidden = true;
      pngLink.hidden = true;
      if (error) { error.hidden = false; error.textContent = `QR-Code konnte nicht erzeugt werden: ${err.message}`; }
      document.querySelectorAll('[data-poster-slug]').forEach((button) => {
        if (button.dataset.posterSlug === slug) button.disabled = true;
      });
    }
  });
}

function bindPosterButtons() {
  document.querySelectorAll('[data-poster-slug]').forEach((button) => {
    button.addEventListener('click', () => openQrPoster(button.dataset.posterSlug));
  });
}

function openQrPoster(slug) {
  const resource = S.resources.find((r) => r.slug === slug);
  if (!resource) return;
  const target = roomAbsoluteUrl(resource.slug);
  let qr;
  try {
    qr = qrMatrixToSvgDataUrl(createQrMatrix(target));
  } catch (err) {
    setNotice('error', `QR-Code konnte nicht erstellt werden. Das Plakat wird nicht gedruckt. ${err.message}`);
    return;
  }
  const poster = window.open('', '_blank');
  if (!poster) { setNotice('error', 'Das Plakatfenster wurde blockiert. Bitte Pop-ups für diese Website erlauben.'); return; }
  const logo = LOGO_URL;
  poster.document.open();
  poster.document.write(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>QR-Plakat – ${esc(resource.name)}</title>
<style>
@page{size:A4 portrait;margin:0}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;font-family:Inter,"Open Sans",Arial,sans-serif;color:#20242a}
body{background:#f3f3f3}
.screen-actions{display:flex;justify-content:center;gap:10px;padding:14px}
.screen-actions button{font:600 16px Inter,"Open Sans",Arial,sans-serif;padding:10px 20px;border:0;border-radius:4px;background:#c8102e;color:#fff;cursor:pointer}
.screen-actions button:hover{background:#a90d27}
.screen-actions button:focus-visible{outline:3px solid #20242a;outline-offset:3px}
.screen-actions button:disabled{opacity:.58;cursor:wait}
.screen-actions button.secondary{background:#fff;color:#a90d27;border:1px solid #c8102e}
.poster{position:relative;width:210mm;height:297mm;margin:0 auto;overflow:hidden;background:#fff;box-shadow:0 8px 32px #0002}
.poster:before{content:"";position:absolute;inset:7mm;border:.6mm solid #c8102e;pointer-events:none}
.poster-content{position:relative;z-index:1;height:100%;display:flex;flex-direction:column;align-items:center;text-align:center;padding:11mm 14mm 10mm}
.club-logo{display:block;width:auto;height:auto;max-width:169mm;max-height:37.5mm;object-fit:contain;margin:0 auto 5mm}
.poster-rule{width:36mm;height:1.5mm;background:#c8102e;margin:6mm auto 0}
.qr-zone{display:grid;place-items:center;width:136mm;height:136mm;padding:10mm;background:#fff;border:.45mm solid #ead5d9}
.qr-image{display:block;width:100%;height:100%;object-fit:contain;filter:none;transform:none;image-rendering:auto}
.qr-status{margin:2mm auto;color:#a90d27;font-weight:700;font-size:10pt}
.qr-error{display:none;margin:3mm auto 0;color:#a90d27;font-weight:700;font-size:11pt}
.motto{max-width:174mm;margin:8mm 0 3mm;color:#b10f2d;font-weight:800;font-size:25pt;line-height:1.12;letter-spacing:.005em}
.resource-label{margin:0 0 1.5mm;color:#656b73;font-size:9.5pt;font-weight:700;letter-spacing:.15em;text-transform:uppercase}
.resource-name{margin:0;color:#20242a;font-size:19pt;font-weight:800;line-height:1.15}
.scan-copy{margin:3mm 0 0;color:#41464d;font-size:12pt;font-weight:600}
.poster-link{margin:3mm 0 0;color:#6b7077;font-size:9pt;overflow-wrap:anywhere}
.poster-footer{margin-top:auto;padding-top:5mm;color:#a90d27;font-size:10pt;font-weight:700;letter-spacing:.08em}
.poster-footer:before{content:"";display:block;width:28mm;height:1mm;margin:0 auto 3mm;background:#c8102e}
@media screen{
  .poster{width:min(210mm,calc(100vw - 24px));height:auto;aspect-ratio:210/297}
  .poster-content{min-height:100%;padding:5.3% 6.7% 4.5%}
  .club-logo{max-width:84%;max-height:13%;margin-bottom:2.2%}
  .poster-rule{width:18%;height:3px;margin-top:2.2%}
  .qr-zone{width:min(136mm,66vw);height:auto;aspect-ratio:1;padding:4.8%;border-width:1px}
  .motto{font-size:clamp(20px,3.8vw,34px);margin:3.8% 0 1.5%}
  .resource-label{font-size:clamp(8px,1.3vw,12px)}
  .resource-name{font-size:clamp(18px,2.6vw,26px)}
  .scan-copy{font-size:clamp(11px,1.7vw,16px);margin-top:1.6%}
  .poster-link{font-size:clamp(8px,1.15vw,11px);margin-top:1.5%}
  .poster-footer{font-size:clamp(9px,1.35vw,12px);padding-top:2.5%}
  .poster-footer:before{height:2px;margin-bottom:1.5%}
}
@media print{
  html,body{width:210mm;height:297mm;background:#fff}
  .screen-actions{display:none!important}
  body:not(.qr-ready) .poster{display:none!important}
  body:not(.qr-ready):after{content:"QR-Code nicht geladen – Druck abgebrochen.";display:block;margin:35mm auto;text-align:center;color:#a90d27;font-size:18pt;font-weight:700}
  .poster{width:210mm;height:297mm;margin:0;box-shadow:none}
  .poster-content{padding:11mm 14mm 10mm}
  .club-logo{max-width:169mm;max-height:37.5mm;margin-bottom:5mm}
  .poster-rule{width:36mm;height:1.5mm;margin-top:6mm}
  .qr-zone{width:136mm;height:136mm;padding:10mm}
  .motto{font-size:25pt;margin:8mm 0 3mm}
  .resource-label{font-size:9.5pt}
  .resource-name{font-size:19pt}
  .scan-copy{font-size:12pt;margin-top:3mm}
  .poster-link{font-size:9pt;margin-top:3mm}
  .poster-footer{font-size:10pt;padding-top:5mm}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}
</style></head><body>
<div class="screen-actions"><button id="print-poster" type="button" disabled>QR-Code wird geprüft …</button><button class="secondary" type="button" onclick="window.close()">Schließen</button></div>
<main class="poster"><div class="poster-content">
<img class="club-logo" src="${esc(logo)}" alt="VfB 04 Grötzingen e. V. – Hier ist Sport daheim">
<div class="qr-zone"><img id="poster-qr" class="qr-image" src="${esc(qr)}" alt="Original-QR-Code für ${esc(resource.name)}"></div>
<p id="qr-status" class="qr-status" role="status" aria-live="polite">QR-Code wird geprüft …</p>
<div class="poster-rule" aria-hidden="true"></div>
<h1 class="motto">Schaue dir die aktuelle Belegung an</h1>
<p class="resource-label">Belegungskalender</p><h2 class="resource-name">${esc(resource.name)}</h2>
<p class="scan-copy">Mit der Smartphone-Kamera scannen</p><p class="poster-link">${esc(target)}</p>
<p class="poster-footer">VfB 04 Grötzingen e. V.</p></div></main></body></html>`);
  poster.document.close();
  const printButton = poster.document.getElementById('print-poster');
  const qrImage = poster.document.getElementById('poster-qr');
  const qrStatus = poster.document.getElementById('qr-status');
  const markQrReady = () => {
    if (!qrImage.naturalWidth || !qrImage.naturalHeight) return markQrFailed();
    poster.document.body.classList.add('qr-ready');
    qrStatus.style.display = 'none';
    printButton.disabled = false;
    printButton.textContent = 'Drucken';
  };
  const markQrFailed = () => {
    qrStatus.textContent = 'QR-Code konnte nicht angezeigt werden. Drucken ist gesperrt.';
    qrStatus.style.display = 'block';
    printButton.disabled = true;
    printButton.textContent = 'QR-Code fehlt';
  };
  qrImage.addEventListener('load', markQrReady);
  qrImage.addEventListener('error', markQrFailed);
  if (qrImage.complete) {
    if (qrImage.naturalWidth && qrImage.naturalHeight) markQrReady();
    else markQrFailed();
  }
  printButton.addEventListener('click', () => {
    if (poster.document.body.classList.contains('qr-ready')) poster.print();
  });
}

// ---------- Zeitfenster ----------
function roomRange() {
  const a = S.roomAnchor;
  if (S.roomView === 'day') { const f = new Date(a.getFullYear(), a.getMonth(), a.getDate()); return { from: f, to: L.addDays(f, 1), days: [f] }; }
  if (S.roomView === 'week') { const f = L.weekStart(a); return { from: f, to: L.addDays(f, 7), days: [...Array(7)].map((_, i) => L.addDays(f, i)) }; }
  const first = L.monthStart(a);
  const f = L.weekStart(first);
  return { from: f, to: L.addDays(f, 42), days: [...Array(42)].map((_, i) => L.addDays(f, i)), month: first.getMonth() };
}

function planRange() {
  const a = S.planAnchor;
  if (S.planRange === 'day') { const f = new Date(a.getFullYear(), a.getMonth(), a.getDate()); return { from: f, to: L.addDays(f, 1), days: [f] }; }
  if (S.planRange === 'month') {
    const first = L.monthStart(a);
    const from = L.weekStart(first);
    return { from, to: L.addDays(from, 42), days: [...Array(42)].map((_, i) => L.addDays(from, i)), month: first.getMonth() };
  }
  const f = L.weekStart(a);
  return { from: f, to: L.addDays(f, 7), days: [...Array(7)].map((_, i) => L.addDays(f, i)) };
}
function combinedRange() {
  const a = S.combinedAnchor;
  if (S.combinedRange === 'day') { const f = new Date(a.getFullYear(), a.getMonth(), a.getDate()); return { from: f, to: L.addDays(f, 1), days: [f] }; }
  if (S.combinedRange === 'month') { const first = L.monthStart(a); const from = L.weekStart(first); return { from, to: L.addDays(from, 42), days: [...Array(42)].map((_, i) => L.addDays(from, i)), month: first.getMonth() }; }
  const f = L.weekStart(a); return { from: f, to: L.addDays(f, 7), days: [...Array(7)].map((_, i) => L.addDays(f, i)) };
}


function applyRoomQueryState() {
  const params = new URLSearchParams(location.search);
  const rawDate = params.get('date');
  if (!rawDate && !params.has('view')) return;

  const match = rawDate?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const [year, month, day] = match.slice(1).map(Number);
    const target = new Date(year, month - 1, day);
    const isRealDate = target.getFullYear() === year && target.getMonth() === month - 1 && target.getDate() === day;
    if (isRealDate) {
      S.roomAnchor = target;
      const requestedView = params.get('view');
      S.roomView = ['day', 'week', 'month'].includes(requestedView) ? requestedView : 'week';
    }
  }

  // Consume the one-time jump parameters so calendar controls can navigate normally afterward.
  params.delete('date');
  params.delete('view');
  const query = params.toString();
  history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash || ''}`);
}

// ---------- Raumseite ----------
async function renderRoom(res) {
  applyRoomQueryState();
  const range = roomRange();
  const all = await S.store.getBookings({ from: range.from, to: range.to });
  S.bookings = all;
  await loadCalendarEventOccurrences({ from: range.from, to: range.to, resourceIds: [res.id] });
  const mine = all.filter((b) => b.resource_id === res.id);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  S.futureList = await S.store.getAllFuture(today, 300, res.id);

  const label = S.roomView === 'day' ? dayLong(range.days[0])
    : S.roomView === 'week' ? `${range.days[0].toLocaleDateString('de-DE')} – ${range.days[6].toLocaleDateString('de-DE')}`
    : monthLabel(S.roomAnchor);

  app.innerHTML = `
    <nav class="crumbs" aria-label="Pfad"><a href="${HOME}" data-link="/">Start</a> / <span>${esc(res.name)}</span></nav>
    <header class="page-head room-page-head">
      <div>
        <h1><span class="chip chip-lg" style="background:${esc(res.color)}" aria-hidden="true"></span>${esc(res.name)}</h1>
        <p class="muted">${res.type === 'raum' ? 'Raum' : 'Platz'} · Direktlink: <a href="${roomUrl(res.slug)}" data-link="/raeume/${esc(res.slug)}">${esc(roomUrl(res.slug))}</a></p>
      </div>
      ${isEditor() ? '<button type="button" class="btn btn-primary mobile-disclosure-toggle" id="btn-new-mobile">Neuer Termin</button>' : ''}
      <button type="button" class="btn mobile-disclosure-toggle" data-mobile-toggle="room-actions" aria-controls="room-actions" aria-expanded="false">Weitere Aktionen</button>
      <div class="page-actions mobile-disclosure" id="room-actions">
        <button type="button" class="btn btn-ghost" data-poster-slug="${esc(res.slug)}" disabled aria-label="QR-Plakat für ${esc(res.name)} drucken">QR-Plakat drucken</button>
        <span class="qr-downloads" data-qr-downloads="${esc(res.slug)}"><a class="btn btn-ghost" data-qr-svg href="#" download="qr-${esc(res.slug)}.svg">QR SVG laden</a><a class="btn btn-ghost" data-qr-png href="#" download="qr-${esc(res.slug)}.png">QR PNG laden</a><span class="hint" data-qr-error role="status" hidden></span></span>
        <button type="button" class="btn btn-ghost" data-copy="${esc(roomAbsoluteUrl(res.slug))}">Link kopieren</button>
        ${isEditor() ? `<button type="button" class="btn" id="btn-import-room" data-res="${esc(res.id)}">Spiele importieren</button>` : ''}
        <button type="button" class="btn btn-ghost" data-export-target="${esc(res.id)}">Exportieren</button>
        ${isEditor() ? `<button type="button" class="btn btn-primary" id="btn-new" data-res="${esc(res.id)}">Neuer Termin</button>` : ''}
      </div>
    </header>
    <div class="toolbar room-toolbar" role="toolbar" aria-label="Kalender steuern">
      <div class="btn-group">
        <button type="button" class="btn" id="prev" aria-label="Zurück">‹</button>
        <button type="button" class="btn" id="today">Heute</button>
        <button type="button" class="btn" id="next" aria-label="Weiter">›</button>
      </div>
      <p class="range-label" aria-live="polite">${esc(label)}</p>
      <div class="btn-group" role="group" aria-label="Ansicht">
        ${['day', 'week', 'month'].map((v) => `<button type="button" class="btn ${S.roomView === v ? 'btn-active' : ''}" data-view="${v}" aria-pressed="${S.roomView === v}">${{ day: 'Tag', week: 'Woche', month: 'Monat' }[v]}</button>`).join('')}
      </div>
    </div>
    ${S.roomView === 'month' ? '' : calendarJumpButton('end')}
    <div class="cal-wrap ${S.roomView === 'month' ? '' : 'time-grid-wrap'}">
      ${S.roomView === 'month' ? monthGrid(range, mine, res.id) : timeGrid(range, mine, res.id)}
    </div>
    ${S.roomView === 'month' ? '' : calendarJumpButton('start')}
    ${isEditor() ? '<p class="hint calendar-create-hint">Tipp: Doppelklick oder Rechtsklick auf eine freie Kalenderfläche legt einen Termin an. Im Zeitraster wird die angeklickte Uhrzeit übernommen.</p>' : ''}
    <section class="section">
      <h2>Aktuelle und kommende Termine</h2>
      ${futureTable(S.futureList)}
    </section>`;
  bindCopy();
  bindQrDownloads();
  bindPosterButtons();
  bindMobileDisclosures();
  bindCalendarJumps();
  bindRoomControls(res);
}

function calendarJumpButton(direction) {
  const label = direction === 'end' ? '↓ Zum Tagesende' : '↑ Zum Kalenderanfang';
  return `<div class="calendar-jump"><button type="button" class="btn" data-calendar-jump="${direction}">${label}</button></div>`;
}

function bindCalendarJumps() {
  document.querySelectorAll('[data-calendar-jump]').forEach((button) => {
    button.onclick = () => {
      const grid = document.querySelector('.tg-mobile-fit');
      if (button.dataset.calendarJump === 'end') {
        const end = grid?.querySelector('.tg-axis > .tg-body');
        if (end) end.scrollIntoView({ block: 'end', behavior: 'auto' });
        return;
      }
      // Target the small, existing top button rather than the tall time grid.
      // Like the working end jump, scrollIntoView can move a scrollable ancestor.
      const start = document.querySelector('[data-calendar-jump="end"]');
      if (start) start.scrollIntoView({ block: 'start', behavior: 'auto' });
    };
  });
}

function timeGrid(range, bookings, resourceId) {
  const hours = [...Array(DE - DS + 1)].map((_, i) => DS + i);
  const height = (DE - DS) * HOUR_PX;
  const colW = S.roomView === 'day' ? 1 : 7;
  const cols = range.days.map((d, idx) => {
    const segs = bookings.flatMap((b) => LY.segmentsForDays(b, [d], DS, DE).map((s) => ({ ...s, dayIndex: idx })));
    const blocks = LY.timeGridBlocks(segs, DS, HOUR_PX);
    const dayMarkers = calendarEventsForDay(d, resourceId);
    const isToday = d.toDateString() === new Date().toDateString();
    const evs = blocks.map((bl) => {
      const b = bl.booking;
      const note = isEditor() && b.notes ? ` – ${esc(b.notes)}` : '';
      return `<button type="button" class="event" data-id="${esc(b.id)}"
        style="top:${bl.top}px;height:${bl.height}px;left:${bl.left}%;width:calc(${bl.width}% - 4px);background:${catColor(b.category_id)}"
        aria-label="${esc(b.title)}, ${hhmm(new Date(b.starts_at))} bis ${hhmm(new Date(b.ends_at))}${note}">
        <span class="ev-time">${hhmm(bl.startDate)}–${hhmm(bl.endDate)}</span>
        <span class="ev-title">${seriesMark(b)}${esc(b.title)}</span></button>`;
    }).join('');
    return `<div class="tg-col ${isToday ? 'is-today' : ''}" data-date="${L.ymd(d)}" role="group" aria-label="${esc(dayLong(d))}">
      <button type="button" class="tg-head tg-day-button" data-goto="${L.ymd(d)}" aria-label="${esc(dayLong(d))} in Tagesansicht öffnen"><span class="tg-dow">${esc(dayName(d))}</span><span class="tg-date">${d.getDate()}.${d.getMonth() + 1}.</span></button>
      <div class="calendar-all-day-slot" aria-label="${dayMarkers.length} ganztägige Ereignisse">${calendarEventMarkerList(dayMarkers) || '<span class="calendar-all-day-empty">–</span>'}</div>
      <div class="tg-body" style="height:${height}px">${hours.slice(0, -1).map(() => `<div class="tg-hour" style="height:${HOUR_PX}px"></div>`).join('')}${evs}</div>
    </div>`;
  }).join('');
  return `<div class="tg tg-mobile-fit" style="--cols:${colW}">
    <div class="tg-axis" aria-hidden="true"><div class="tg-head combined-week-number">${S.roomView === 'week' ? `W${String(isoWeekNumber(range.days[0])).padStart(2, '0')}` : ''}</div><div class="tg-all-day-axis">Ganztägig</div><div class="tg-body" style="height:${height}px">${hours.map((h) => `<div class="tg-label" style="height:${h === DE ? 0 : HOUR_PX}px">${String(h).padStart(2, '0')}:00</div>`).join('')}</div></div>
    <div class="tg-cols">${cols}</div>
  </div>`;
}

function monthGrid(range, bookings, resourceId) {
  const names = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((n) => `<div class="mg-dow">${n}</div>`).join('');
  const cells = range.days.map((d) => {
    const inMonth = d.getMonth() === range.month;
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayEnd = L.addDays(dayStart, 1);
    const list = bookings.filter((b) => new Date(b.ends_at) > dayStart && new Date(b.starts_at) < dayEnd)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const dayMarkers = calendarEventsForDay(d, resourceId);
    const markerHtml = calendarEventMarkerList(dayMarkers, { max: 2 });
    const shown = list.slice(0, 3).map((b) => {
      const starts = new Date(b.starts_at), ends = new Date(b.ends_at);
      const startDay = L.ymd(starts), endDay = L.ymd(ends), currentDay = L.ymd(d);
      const timeLabel = startDay === endDay ? hhmm(starts) : currentDay === startDay ? `ab ${hhmm(starts)}` : currentDay === endDay ? `bis ${hhmm(ends)}` : 'ganztägig';
      return `<button type="button" class="chip-ev" data-id="${esc(b.id)}" style="background:${catColor(b.category_id)}" aria-label="${esc(b.title)}, ${timeLabel}">${timeLabel} ${seriesMark(b)}${esc(b.title)}</button>`;
    }).join('');
    const more = list.length > 3 ? `<button type="button" class="link-btn" data-goto="${L.ymd(d)}">+${list.length - 3} weitere</button>` : '';
    const isToday = d.toDateString() === new Date().toDateString();
    return `<div class="mg-cell ${inMonth ? '' : 'is-out'} ${isToday ? 'is-today' : ''}" data-date="${L.ymd(d)}">
      <button type="button" class="mg-date" data-goto="${L.ymd(d)}" aria-label="${esc(dayLong(d))} in Tagesansicht öffnen">${d.getDate()}</button>
      ${markerHtml}${shown}${more}</div>`;
  }).join('');
  return `<div class="mg"><div class="mg-head">${names}</div><div class="mg-grid">${cells}</div></div>`;
}

function futureTable(list) {
  if (!list.length) return '<p class="empty">Keine kommenden Termine eingetragen.</p>';
  const rows = list.map((b) => {
    const starts = new Date(b.starts_at), ends = new Date(b.ends_at);
    const dateFormat = { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' };
    const startDate = starts.toLocaleDateString('de-DE', dateFormat);
    const endDate = ends.toLocaleDateString('de-DE', dateFormat);
    const dateLabel = L.ymd(starts) === L.ymd(ends) ? startDate : `${startDate}–${endDate}`;
    return `<tr>
      <td>${esc(dateLabel)}</td>
      <td>${hhmm(starts)}–${hhmm(ends)}</td>
      <td><span class="chip" style="background:${catColor(b.category_id)}" aria-hidden="true"></span>${seriesMark(b)}${esc(b.title)}</td>
      <td>${esc(catById(b.category_id)?.name || '')}</td>
      ${isEditor() ? `<td>${esc(b.notes || '')}</td>` : ''}
      ${isEditor() ? `<td><button type="button" class="btn btn-small btn-ghost" data-id="${esc(b.id)}">Bearbeiten</button></td>` : ''}
    </tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="table">
    <thead><tr><th scope="col">Datum</th><th scope="col">Zeit</th><th scope="col">Titel</th><th scope="col">Kategorie</th>${isEditor() ? '<th scope="col">Notiz</th><th scope="col"><span class="sr-only">Aktion</span></th>' : ''}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function formatClock(totalMinutes) {
  const safe = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function defaultEndClock(startTime) {
  const [hours, minutes] = startTime.split(':').map(Number);
  return formatClock(Math.min(hours * 60 + minutes + 60, DE * 60));
}

function snappedTimeFromY(event, element, pixelsPerHour) {
  const rect = element.getBoundingClientRect();
  const rawMinutes = ((event.clientY - rect.top) / pixelsPerHour) * 60;
  const visibleMinutes = (DE - DS - 1) * 60;
  const minutes = Math.max(0, Math.min(visibleMinutes, Math.round(rawMinutes / 15) * 15));
  return formatClock(DS * 60 + minutes);
}

function bindCalendarCreate(selector, resolveOptions) {
  if (!isEditor()) return;
  const ignored = 'button, a, .event, .chip-ev, .plan-month-event, .week-booking, .bar, .plan-month-more';
  document.querySelectorAll(selector).forEach((surface) => {
    const openFromGesture = (event) => {
      if (event.type === 'dblclick' && event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (!target || target.closest(ignored)) return;
      const options = resolveOptions(event, surface);
      if (!options?.resource_id || !options.date) return;
      event.preventDefault();
      openBookingForm({ ...options, startTime: options.startTime || '17:00', endTime: options.endTime || defaultEndClock(options.startTime || '17:00') });
    };
    surface.addEventListener('dblclick', openFromGesture);
    surface.addEventListener('contextmenu', openFromGesture);
  });
}

function bindMobileDisclosures() {
  document.querySelectorAll('[data-mobile-toggle]').forEach((button) => {
    const panel = document.getElementById(button.dataset.mobileToggle);
    if (!panel) return;
    button.onclick = () => {
      const open = panel.classList.toggle('is-mobile-open');
      button.setAttribute('aria-expanded', String(open));
      if (panel.id === 'combined-filter-options') S.mobileFiltersOpen = open;
    };
  });
}

function bindRoomControls(res) {
  const shift = (n) => {
    const a = S.roomAnchor;
    if (S.roomView === 'day') S.roomAnchor = L.addDays(a, n);
    else if (S.roomView === 'week') S.roomAnchor = L.addDays(a, 7 * n);
    else S.roomAnchor = new Date(a.getFullYear(), a.getMonth() + n, 1);
    render();
  };
  $('#prev').onclick = () => shift(-1);
  $('#next').onclick = () => shift(1);
  $('#today').onclick = () => { S.roomAnchor = new Date(); render(); };
  document.querySelectorAll('[data-view]').forEach((b) => b.onclick = () => { S.roomView = b.dataset.view; render(); });
  document.querySelectorAll('[data-goto]').forEach((b) => b.onclick = () => {
    const [y, m, d] = b.dataset.goto.split('-').map(Number);
    S.roomAnchor = new Date(y, m - 1, d); S.roomView = 'day'; render();
  });
  document.querySelectorAll('.event, .chip-ev').forEach((b) => b.onclick = () => openDetail(b.dataset.id));
  document.querySelectorAll('.table button[data-id]').forEach((b) => b.onclick = () => openDetail(b.dataset.id, true));
  bindCalendarCreate('.tg-body', (event, surface) => {
    const col = surface.closest('.tg-col');
    const startTime = snappedTimeFromY(event, surface, HOUR_PX);
    return { resource_id: res.id, date: L.parseISODate(col.dataset.date), startTime };
  });
  bindCalendarCreate('.mg-cell', (event, cell) => ({
    resource_id: res.id, date: L.parseISODate(cell.dataset.date), startTime: '17:00'
  }));
  const nb = $('#btn-new'); if (nb) nb.onclick = () => openBookingForm({ resource_id: res.id, date: S.roomAnchor });
  const nbMobile = $('#btn-new-mobile'); if (nbMobile) nbMobile.onclick = () => openBookingForm({ resource_id: res.id, date: S.roomAnchor });
  const ib = $('#btn-import-room'); if (ib) ib.onclick = () => openImport(res);
}

function planMonthGrid(range, bookings, useCategoryFilter = true) {
  const weekdays = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((name) => `<div class="mg-dow">${name}</div>`).join('');
  const cells = range.days.map((day) => {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const end = L.addDays(start, 1);
    const rows = bookings.filter((b) => !S.hiddenRes.has(b.resource_id) && (!S.catFilter || b.category_id === S.catFilter)
      && (!useCategoryFilter || !S.catFilter || b.category_id === S.catFilter)
      && new Date(b.ends_at) > start && new Date(b.starts_at) < end)
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const dayMarkers = S.calendarEvents.filter((marker) => String(marker.event_date).slice(0, 10) === L.ymd(day)
      && !S.hiddenRes.has(marker.resource_id) && (!useCategoryFilter || !S.catFilter || marker.category_id === S.catFilter));
    const markerHtml = calendarEventMarkerList(dayMarkers, {
      max: 3,
      resourceLabel: (marker) => resById(marker.resource_id)?.name || ''
    });
    const shown = rows.slice(0, 4).map((b) => {
      const resource = resById(b.resource_id);
      return `<button type="button" class="plan-month-event" data-id="${esc(b.id)}" style="--resource-color:${esc(resource?.color || '#4a5568')}" title="${esc(resource?.name || '')}: ${esc(b.title)}">${hhmm(new Date(b.starts_at))} · ${esc(resource?.name || '')}: ${seriesMark(b)}${esc(b.title)}</button>`;
    }).join('');
    const more = rows.length > 4 ? `<span class="plan-month-more">+${rows.length - 4} weitere</span>` : '';
    const out = day.getMonth() !== range.month;
    const today = day.toDateString() === new Date().toDateString();
    return `<div class="mg-cell ${out ? 'is-out' : ''} ${today ? 'is-today' : ''}" data-date="${L.ymd(day)}">
      <button type="button" class="mg-date" data-plan-goto="${L.ymd(day)}" aria-label="${esc(dayLong(day))} in Tagesansicht öffnen">${day.getDate()}</button>${markerHtml}${shown}${more}</div>`;
  }).join('');
  return `<div class="mg plan-month-grid"><div class="mg-head">${weekdays}</div><div class="mg-grid">${cells}</div></div>`;
}

// Wochenübersicht: sieben feste Tages-Spalten, damit Montag bis Sonntag
// gemeinsam sichtbar sind, statt eine breite horizontale Stundentimeline.
function planWeekBoard(range, groups) {
  const headers = range.days.map((day) => {
    const isToday = day.toDateString() === new Date().toDateString();
    return `
    <div class="week-day-head ${isToday ? 'is-today' : ''}" data-date="${L.ymd(day)}" role="columnheader">
      <span>${esc(dayName(day))}</span>
      <time datetime="${L.ymd(day)}">${day.getDate()}.${day.getMonth() + 1}.</time>
    </div>`;
  }).join('');
  const groupRows = groups.map(([title, list]) => {
    if (!list.length) return '';
    const rows = list.map((resource) => {
      const segments = S.bookings
        .filter((booking) => booking.resource_id === resource.id && (!S.catFilter || booking.category_id === S.catFilter))
        .flatMap((booking) => LY.segmentsForDays(booking, range.days, DS, DE));
      const cells = range.days.map((day, dayIndex) => {
        const daySegments = segments.filter((segment) => segment.dayIndex === dayIndex)
          .sort((a, b) => a.start - b.start);
        const dayMarkers = calendarEventsForDay(day, resource.id, S.catFilter);
        const markerHtml = calendarEventMarkerList(dayMarkers, { max: 2 });
        const events = daySegments.map((segment) => {
          const booking = segment.booking;
          const category = catById(booking.category_id)?.name || 'Sonstige';
          const time = `${hhmm(segment.start)}–${hhmm(segment.end)}`;
          return `<button type="button" class="week-booking" data-id="${esc(booking.id)}"
            style="border-left-color:${esc(catColor(booking.category_id))}"
            title="${esc(booking.title)} · ${esc(category)} · ${esc(time)}"
            aria-label="${esc(resource.name)}, ${esc(dayLong(day))}: ${esc(booking.title)}, ${esc(category)}, ${esc(time)}">
            <span class="week-booking-time">${time}</span>
            <span class="week-booking-title">${seriesMark(booking)}${esc(booking.title)}</span>
          </button>`;
        }).join('');
        const status = daySegments.length ? `${daySegments.length} Belegung(en)` : 'frei';
        const markerCount = dayMarkers.length ? `; ${dayMarkers.length} ganztägige Ereignis(se)` : '';
        const isToday = day.toDateString() === new Date().toDateString();
        return `<div class="week-day-cell ${isToday ? 'is-today' : ''}" data-date="${L.ymd(day)}" data-resource-id="${esc(resource.id)}" role="cell" aria-label="${esc(dayLong(day))}: ${status}${markerCount}">${markerHtml}${events || '<span class="week-free">Frei</span>'}</div>`;
      }).join('');
      return `<div class="week-resource-row" role="row">
        <div class="week-resource-label" role="rowheader"><span class="chip" style="background:${esc(resource.color)}" aria-hidden="true"></span><span>${esc(resource.name)}</span></div>
        ${cells}
      </div>`;
    }).join('');
    return `<div class="week-group-title" role="rowheader">${title}</div>${rows}`;
  }).join('');
  return `<div class="week-board" role="table" aria-label="Belegungsplan von Montag bis Sonntag">
    <div class="week-grid-header" role="row">
      <div class="week-resource-head" role="columnheader">Platz / Raum</div>${headers}
    </div>${groupRows || '<p class="empty">Keine Räume oder Plätze vorhanden.</p>'}
  </div>`;
}

function isoWeekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

function combinedRangeLabel(days) {
  const first = days[0], last = days[days.length - 1];
  if (days.length === 1) return first.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()) {
    return `${first.getDate()}. – ${last.getDate()}. ${last.toLocaleDateString('de-DE', { month: 'short', year: 'numeric' })}`;
  }
  return `${first.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} – ${last.toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function combinedTimeGrid(range, resources) {
  const selectedIds = new Set(resources.map((resource) => resource.id));
  const bookingsById = new Map();
  for (const booking of S.bookings) {
    if (!selectedIds.has(booking.resource_id)) continue;
    let combined = bookingsById.get(booking.id);
    if (!combined) {
      combined = { ...booking, _selectedResourceIds: new Set() };
      bookingsById.set(booking.id, combined);
    }
    combined._selectedResourceIds.add(booking.resource_id);
  }
  const bookings = [...bookingsById.values()].map((booking) => ({
    ...booking,
    _selectedResources: [...booking._selectedResourceIds].map(resById).filter(Boolean)
  }));
  const calendarMarkers = (S.calendarEvents || []).filter((marker) => selectedIds.has(marker.resource_id));
  const segments = bookings.flatMap((booking) => LY.segmentsForDays(booking, range.days, DS, DE));
  const blocks = LY.timeGridBlocks(segments, DS, HOUR_PX);
  const hours = [...Array(DE - DS + 1)].map((_, i) => DS + i);
  const height = (DE - DS) * HOUR_PX;
  const byDay = range.days.map((_, dayIndex) => blocks.filter((block) => block.dayIndex === dayIndex));
  const cols = range.days.map((day, dayIndex) => {
    const dayMarkers = combinedCalendarEventsForDay(day, selectedIds);
    const markerHtml = calendarEventMarkerList(dayMarkers, { max: 2 });
    const events = byDay[dayIndex].map((block) => {
      const booking = block.booking;
      const colors = booking._selectedResources.map((resource) => resource.color || '#4a5568');
      const gradient = colors.length > 1
        ? `repeating-linear-gradient(135deg, ${colors.map((color, i) => `${color} ${i * 18}px ${(i + 1) * 18}px`).join(', ')})`
        : (colors[0] || '#4a5568');
      const resourceNames = booking._selectedResources.map((resource) => resource.name).join(', ');
      const start = new Date(booking.starts_at), end = new Date(booking.ends_at);
      return `<button type="button" class="event combined-event" data-id="${esc(booking.id)}"
        style="top:${block.top}px;height:${block.height}px;left:${block.left}%;width:calc(${block.width}% - 4px);background:${esc(gradient)};border-left-color:${esc(colors[0] || '#4a5568')}"
        title="${esc(resourceNames)} · ${esc(booking.title)} · ${hhmm(start)}–${hhmm(end)}"
        aria-label="${esc(resourceNames)}: ${esc(booking.title)}, ${hhmm(start)} bis ${hhmm(end)}">
        <span class="ev-time">${hhmm(start)}</span><span class="ev-title">${seriesMark(booking)}${esc(booking.title)}</span></button>`;
    }).join('');
    const isToday = day.toDateString() === new Date().toDateString();
    return `<div class="tg-col ${isToday ? 'is-today' : ''}" role="group" aria-label="${esc(dayLong(day))}">
      <button type="button" class="tg-head tg-day-button" data-plan-goto="${L.ymd(day)}" aria-label="${esc(dayLong(day))} in Tagesansicht öffnen"><span class="tg-dow">${esc(dayName(day))}</span><span class="tg-date">${day.getDate()}. <span class="tg-month">${esc(day.toLocaleDateString('de-DE', { month: 'short' }))}</span></span></button>
      <div class="calendar-all-day-slot" aria-label="${dayMarkers.length} ganztägige Ereignisse">${markerHtml || '<span class="calendar-all-day-empty">–</span>'}</div>
      <div class="tg-body" data-date="${L.ymd(day)}" style="height:${height}px">${hours.slice(0, -1).map(() => `<div class="tg-hour" style="height:${HOUR_PX}px"></div>`).join('')}${events}</div>
    </div>`;
  }).join('');
  return `<div class="combined-calendar-wrap"><div class="tg combined-time-grid tg-mobile-fit" style="--cols:${range.days.length}">
    <div class="tg-axis" aria-hidden="true"><div class="tg-head combined-week-number">W${String(isoWeekNumber(range.days[0])).padStart(2, '0')}</div><div class="tg-all-day-axis">Ganztägig</div><div class="tg-body" style="height:${height}px">${hours.map((hour) => `<div class="tg-label" style="height:${hour === DE ? 0 : HOUR_PX}px">${String(hour).padStart(2, '0')}:00</div>`).join('')}</div></div>
    <div class="tg-cols">${cols}</div>
  </div>${bookings.length || calendarMarkers.length ? '' : '<p class="combined-no-bookings">Keine Termine im gewählten Zeitraum für die ausgewählten Rubriken.</p>'}</div>`;
}

async function renderCombinedPlan() {
  const range = combinedRange();
  S.bookings = await S.store.getBookings({ from: range.from, to: range.to });
  const visible = S.resources.filter((resource) => !S.hiddenRes.has(resource.id));
  await loadCalendarEventOccurrences({ from: range.from, to: range.to, resourceIds: visible.map((resource) => resource.id) });
  const dateLabel = S.combinedRange === 'month'
    ? S.combinedAnchor.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })
    : combinedRangeLabel(range.days);
  const resourceGroups = [['Räume', S.resources.filter((r) => r.type === 'raum')], ['Plätze', S.resources.filter((r) => r.type === 'platz')]];
  const filters = resourceGroups.map(([title, list]) => list.length ? `<fieldset class="combined-filter-group"><legend>${title}</legend><ul class="check-list">${list.map((resource) => `<li><label class="check"><input type="checkbox" data-combined-resource="${esc(resource.id)}" ${S.hiddenRes.has(resource.id) ? '' : 'checked'}><span class="combined-color-swatch" style="--resource-color:${esc(resource.color || '#4a5568')}" aria-hidden="true"></span><span>${esc(resource.name)}</span></label></li>`).join('')}</ul></fieldset>` : '').join('');
  const legend = visible.map((resource) => `<li><span class="combined-color-swatch" style="--resource-color:${esc(resource.color || '#4a5568')}" aria-hidden="true"></span>${esc(resource.name)}</li>`).join('');
  app.innerHTML = `
    <header class="page-head combined-page-head"><div><p class="crumbs">Belegungsplan</p><h1><span class="combined-title-full">Gesamtbelegungsplan</span><span class="combined-title-short">Gesamtplan</span></h1><p class="muted">Alle ausgewählten Räume und Plätze gemeinsam in der gewählten Ansicht. Ereignisse erscheinen ganztägig, ohne Buchungen zu blockieren.</p></div>
      ${isEditor() ? '<button type="button" class="btn btn-primary mobile-disclosure-toggle combined-icon-button" id="combined-new-mobile" aria-label="Neuer Termin" title="Neuer Termin"><span aria-hidden="true">+</span></button>' : ''}
      <button type="button" class="btn mobile-disclosure-toggle combined-filter-button" data-mobile-toggle="combined-filter-options" aria-controls="combined-filter-options" aria-expanded="${S.mobileFiltersOpen}">Rubriken</button>
      <button type="button" class="btn mobile-disclosure-toggle combined-icon-button" data-mobile-toggle="combined-actions" aria-controls="combined-actions" aria-expanded="false" aria-label="Weitere Aktionen" title="Weitere Aktionen"><span aria-hidden="true">⋯</span></button>
      <div id="combined-actions" class="page-actions combined-actions mobile-disclosure"><a class="btn btn-ghost" href="${BASE}/belegungsplan" data-link="/belegungsplan">Zum Belegungsplan</a><button type="button" class="btn btn-ghost" data-export-target="all">Kalender exportieren</button>${isEditor() ? '<button type="button" class="btn" id="combined-import">Spiele importieren</button>' : ''}${S.store.isAdmin() ? '<button type="button" class="btn btn-danger" data-bulk-delete>Mehrere löschen</button>' : ''}${isEditor() ? '<button type="button" class="btn btn-primary" id="combined-new">Neuer Termin</button>' : ''}<button type="button" class="btn btn-ghost" data-print-view>Drucken / als PDF speichern</button></div>
    </header>
    <div class="combined-layout">
      <aside class="sidebar combined-filter" aria-label="Angezeigte Rubriken">
        <section id="combined-filter-options" class="filter-box mobile-disclosure ${S.mobileFiltersOpen ? 'is-mobile-open' : ''}"><h2>Rubriken auswählen</h2><div class="filter-actions"><button type="button" class="link-btn" id="combined-show-all">Alle einblenden</button><button type="button" class="link-btn" id="combined-hide-all">Alle ausblenden</button></div>${filters || '<p class="muted">Keine Ressourcen vorhanden.</p>'}</section>
      </aside>
      <section class="combined-main">
        <div class="toolbar combined-toolbar" role="toolbar" aria-label="Zeitraum steuern">
          <div class="btn-group"><button type="button" class="btn" id="combined-prev" aria-label="Zurück">‹</button><button type="button" class="btn" id="combined-today">Heute</button><button type="button" class="btn" id="combined-next" aria-label="Weiter">›</button></div>
          <label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="combined-date" class="input" value="${L.ymd(S.combinedAnchor)}"></label>
          <p class="range-label" aria-live="polite">${esc(dateLabel)}</p>
          <div class="btn-group" role="group" aria-label="Zeitraum">${['day','week','month'].map((v) => `<button type="button" class="btn ${S.combinedRange === v ? 'btn-active' : ''}" data-combined-range="${v}" aria-pressed="${S.combinedRange === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}</div>
        </div>
        <p class="combined-print-period">${S.combinedRange === 'week' ? `Woche ${String(isoWeekNumber(range.days[0])).padStart(2, '0')}: ` : ''}${esc(dateLabel)}</p>
        <section class="combined-legend" aria-label="Farblegende"><h2>Farblegende</h2><ul>${legend || '<li>Keine Rubriken ausgewählt</li>'}</ul></section>
        ${S.combinedRange === 'month' ? '' : calendarJumpButton('end')}
        ${S.combinedRange === 'month' ? planMonthGrid(range, S.bookings, false) : combinedTimeGrid(range, visible)}
        ${S.combinedRange === 'month' ? '' : calendarJumpButton('start')}
      </section>
    </div>`;

  bindMobileDisclosures();
  bindCalendarJumps();
  const defaultResourceId = () => visible[0]?.id || S.resources[0]?.id;
  const newButton = $('#combined-new');
  if (newButton) newButton.onclick = () => {
    const resource_id = defaultResourceId();
    if (!resource_id) return setNotice('error', 'Bitte zuerst eine Ressource anlegen.');
    openBookingForm({ resource_id, date: S.combinedAnchor, startTime: '17:00' });
  };
  const newMobile = $('#combined-new-mobile');
  if (newMobile) newMobile.onclick = () => newButton?.click();
  const combinedImport = $('#combined-import');
  if (combinedImport) combinedImport.onclick = () => openImport(null);
  bindCalendarCreate('.combined-time-grid .tg-body[data-date]', (event, body) => ({
    resource_id: defaultResourceId(), date: L.parseISODate(body.dataset.date),
    startTime: snappedTimeFromY(event, body, HOUR_PX)
  }));
  bindCalendarCreate('.combined-main .plan-month-grid .mg-cell', (event, cell) => ({
    resource_id: defaultResourceId(), date: L.parseISODate(cell.dataset.date), startTime: '17:00'
  }));
  document.querySelectorAll('.combined-main .plan-month-event').forEach((button) => button.onclick = () => openDetail(button.dataset.id));
  document.querySelectorAll('.combined-main [data-plan-goto]').forEach((button) => button.onclick = () => {
    const [year, month, day] = button.dataset.planGoto.split('-').map(Number);
    S.combinedAnchor = new Date(year, month - 1, day); S.combinedRange = 'day'; render();
  });
  const move = (amount) => {
    if (S.combinedRange === 'month') S.combinedAnchor = new Date(S.combinedAnchor.getFullYear(), S.combinedAnchor.getMonth() + amount, 1);
    else S.combinedAnchor = L.addDays(S.combinedAnchor, (S.combinedRange === 'day' ? 1 : 7) * amount);
    render();
  };
  $('#combined-prev').onclick = () => move(-1);
  $('#combined-next').onclick = () => move(1);
  $('#combined-today').onclick = () => { S.combinedAnchor = new Date(); render(); };
  document.querySelectorAll('[data-combined-range]').forEach((button) => button.onclick = () => { S.combinedRange = button.dataset.combinedRange; render(); });
  $('#combined-date').onchange = (event) => {
    if (!event.target.value) return;
    const [year, month, day] = event.target.value.split('-').map(Number);
    S.combinedAnchor = new Date(year, month - 1, day);
    render();
  };
  document.querySelectorAll('[data-combined-resource]').forEach((checkbox) => checkbox.onchange = () => {
    if (checkbox.checked) S.hiddenRes.delete(checkbox.dataset.combinedResource);
    else S.hiddenRes.add(checkbox.dataset.combinedResource);
    render();
  });
  $('#combined-show-all').onclick = () => { S.hiddenRes.clear(); render(); };
  $('#combined-hide-all').onclick = () => { S.resources.forEach((resource) => S.hiddenRes.add(resource.id)); render(); };
  document.querySelectorAll('.combined-event').forEach((button) => button.onclick = () => openDetail(button.dataset.id));
}

// ---------- Belegungsplan ----------
async function renderPlan() {
  const range = planRange();
  S.bookings = await S.store.getBookings({ from: range.from, to: range.to });
  await loadCalendarEventOccurrences({ from: range.from, to: range.to, resourceIds: S.resources.map((resource) => resource.id) });
  if (S.planRange === 'month') {
    const visible = S.resources.filter((r) => !S.hiddenRes.has(r.id));
    const rubriken = S.resources.map((r) => `<li><label class="check"><input type="checkbox" data-res-toggle="${esc(r.id)}" ${S.hiddenRes.has(r.id) ? '' : 'checked'}><span class="chip" style="background:${esc(r.color)}" aria-hidden="true"></span><span>${esc(r.name)}</span></label></li>`).join('');
    app.innerHTML = `
      <header class="page-head"><div><h1>${esc(S.publicContent?.plan_title || 'Belegungsplan')}</h1><p class="muted">${esc(S.publicContent?.plan_intro || 'Monatsübersicht aller Räume und Plätze.')}</p></div>
        <div class="page-actions">
          <a class="btn btn-ghost" href="${BASE}/belegungsplan/gesamt" data-link="/belegungsplan/gesamt">Gesamtplan</a>
          <button type="button" class="btn btn-ghost" data-export-target="all">Kalender exportieren</button>
          <button type="button" class="btn btn-ghost" data-print-view>Drucken / als PDF speichern</button>
          ${isEditor() ? '<button type="button" class="btn" id="btn-import-plan">Spiele importieren</button>' : ''}
          ${S.store.isAdmin() ? '<button type="button" class="btn btn-danger" data-bulk-delete>Mehrere löschen</button>' : ''}
          ${isEditor() ? '<button type="button" class="btn btn-primary" id="btn-new-plan">Neuer Termin</button>' : ''}
        </div>
      </header>
      <div class="plan-layout"><aside class="sidebar" aria-label="Filter">
        <section class="filter-box"><h2>Räume und Plätze</h2><div class="filter-actions"><button type="button" class="link-btn" id="show-all">Alle einblenden</button><button type="button" class="link-btn" id="hide-all">Alle ausblenden</button></div><ul class="check-list">${rubriken}</ul></section>
        <section class="filter-box"><h2><label for="cat-filter">Kategorie</label></h2><select id="cat-filter" class="input"><option value="">Alle Kategorien</option>${S.categories.map((c) => `<option value="${esc(c.id)}" ${S.catFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></section>
      </aside><section class="plan-main">
        <div class="toolbar" role="toolbar" aria-label="Zeitraum steuern"><div class="btn-group"><button type="button" class="btn" id="p-prev" aria-label="Zurück">‹</button><button type="button" class="btn" id="p-today">Heute</button><button type="button" class="btn" id="p-next" aria-label="Weiter">›</button></div><label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="p-date" class="input" value="${L.ymd(S.planAnchor)}"></label><p class="range-label" aria-live="polite">${esc(monthLabel(S.planAnchor))}</p><div class="btn-group" role="group" aria-label="Zeitraum">${['day','week','month'].map((v) => `<button type="button" class="btn ${S.planRange === v ? 'btn-active' : ''}" data-prange="${v}" aria-pressed="${S.planRange === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}</div></div>
        ${planMonthGrid(range, S.bookings)}</section></div>`;
    bindPlan();
    return;
  }
  if (S.planRange === 'week') {
    const visible = S.resources.filter((r) => !S.hiddenRes.has(r.id));
    const groups = [['Räume', visible.filter((r) => r.type === 'raum')], ['Plätze', visible.filter((r) => r.type === 'platz')]];
    const label = `${range.days[0].toLocaleDateString('de-DE')} – ${range.days[6].toLocaleDateString('de-DE')}`;
    const rubriken = S.resources.map((r) => `
      <li><label class="check">
        <input type="checkbox" data-res-toggle="${esc(r.id)}" ${S.hiddenRes.has(r.id) ? '' : 'checked'}>
        <span class="chip" style="background:${esc(r.color)}" aria-hidden="true"></span>
        <span>${esc(r.name)}</span></label></li>`).join('');
    app.innerHTML = `
      <header class="page-head">
        <div><h1>${esc(S.publicContent?.plan_title || 'Belegungsplan')}</h1><p class="muted">${esc(S.publicContent?.plan_intro || 'Wochenübersicht von Montag bis Sonntag. Farbe am Eintrag = Kategorie.')}</p></div>
        <div class="page-actions">
          <a class="btn btn-ghost" href="${BASE}/belegungsplan/gesamt" data-link="/belegungsplan/gesamt">Gesamtplan</a>
          <button type="button" class="btn btn-ghost" data-export-target="all">Kalender exportieren</button>
          <button type="button" class="btn btn-ghost" data-print-view>Drucken / als PDF speichern</button>
          ${isEditor() ? '<button type="button" class="btn" id="btn-import-plan">Spiele importieren</button>' : ''}
          ${S.store.isAdmin() ? '<button type="button" class="btn btn-danger" data-bulk-delete>Mehrere löschen</button>' : ''}
          ${isEditor() ? '<button type="button" class="btn btn-primary" id="btn-new-plan">Neuer Termin</button>' : ''}
        </div>
      </header>
      <div class="plan-layout">
        <aside class="sidebar" aria-label="Filter">
          <section class="filter-box">
            <h2>Rubriken</h2>
            <div class="filter-actions"><button type="button" class="link-btn" id="show-all">Alle einblenden</button><button type="button" class="link-btn" id="hide-all">Alle ausblenden</button></div>
            <ul class="check-list">${rubriken}</ul>
          </section>
          <section class="filter-box">
            <h2><label for="cat-filter">Kategorie</label></h2>
            <select id="cat-filter" class="input"><option value="">Alle Kategorien</option>${S.categories.map((c) => `<option value="${esc(c.id)}" ${S.catFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
            <ul class="legend">${S.categories.map((c) => `<li><span class="chip" style="background:${esc(c.color)}" aria-hidden="true"></span>${esc(c.name)}</li>`).join('')}</ul>
          </section>
        </aside>
        <section class="plan-main">
          <div class="toolbar" role="toolbar" aria-label="Zeitraum steuern">
            <div class="btn-group"><button type="button" class="btn" id="p-prev" aria-label="Vorherige Woche">‹</button><button type="button" class="btn" id="p-today">Heute</button><button type="button" class="btn" id="p-next" aria-label="Nächste Woche">›</button></div>
            <label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="p-date" class="input" value="${L.ymd(S.planAnchor)}"></label>
            <p class="range-label" aria-live="polite">${esc(label)}</p>
            <div class="btn-group" role="group" aria-label="Zeitraum">${['day','week','month'].map((v) => `<button type="button" class="btn ${S.planRange === v ? 'btn-active' : ''}" data-prange="${v}" aria-pressed="${S.planRange === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}</div>
          </div>
          ${planWeekBoard(range, groups)}
        </section>
      </div>`;
    bindPlan();
    return;
  }

  const visible = S.resources.filter((r) => !S.hiddenRes.has(r.id));
  const groups = [['Räume', visible.filter((r) => r.type === 'raum')], ['Plätze', visible.filter((r) => r.type === 'platz')]];
  const cats = S.categories;
  const label = S.planRange === 'day' ? dayLong(range.days[0])
    : `${range.days[0].toLocaleDateString('de-DE')} – ${range.days[6].toLocaleDateString('de-DE')}`;
  const dayW = (DE - DS) * TL_HOUR_PX;

  const rowsHtml = groups.map(([title, list]) => {
    if (!list.length) return '';
    const rows = list.map((r) => {
      let segs = S.bookings.filter((b) => b.resource_id === r.id && (!S.catFilter || b.category_id === S.catFilter))
        .flatMap((b) => LY.segmentsForDays(b, range.days, DS, DE));
      const tl = LY.timelineRow(segs, range.days.length, DS, DE, TL_HOUR_PX);
      const h = Math.max(tl.lanes, 1) * TL_ROW_LANE + 10;
      const bars = tl.bars.map((bar) => {
        const b = bar.booking;
        const cat = catById(b.category_id)?.name || '';
        return `<button type="button" class="bar" data-id="${esc(b.id)}"
          style="left:${bar.x}px;width:${bar.width}px;top:${bar.lane * TL_ROW_LANE + 5}px;background:${esc(r.color)};border-left-color:${catColor(b.category_id)}"
          title="${esc(b.title)} · ${esc(cat)} · ${hhmm(new Date(b.starts_at))}–${hhmm(new Date(b.ends_at))}"
          aria-label="${esc(r.name)}: ${esc(b.title)}, ${esc(cat)}, ${L.fmtDateDE(new Date(b.starts_at))} ${hhmm(new Date(b.starts_at))} bis ${hhmm(new Date(b.ends_at))}">
          <span class="bar-text">${hhmm(new Date(b.starts_at))} ${seriesMark(b)}${esc(b.title)}</span></button>`;
      }).join('');
      const grid = range.days.map((_, i) => `<span class="tl-daysep" style="left:${i * dayW}px"></span>`).join('');
      return `<div class="tl-row" role="row">
        <div class="tl-label" role="rowheader"><span class="chip" style="background:${esc(r.color)}" aria-hidden="true"></span><span>${esc(r.name)}</span></div>
        <div class="tl-track" data-resource-id="${esc(r.id)}" data-first-date="${L.ymd(range.days[0])}" data-days="${range.days.length}" style="width:${tl.width}px;height:${h}px" role="cell">${grid}${bars}${tl.bars.length ? '' : '<span class="tl-empty">Keine Belegung</span>'}</div>
      </div>`;
    }).join('');
    return `<div class="tl-group" role="rowgroup"><div class="tl-group-title">${title}</div>${rows}</div>`;
  }).join('');

  const heads = range.days.map((d) => `<div class="tl-day" style="width:${dayW}px"><span>${esc(dayName(d))} ${d.getDate()}.${d.getMonth() + 1}.</span>
     <span class="tl-hours" aria-hidden="true">${[...Array(DE - DS)].map((_, i) => `<i style="left:${i * TL_HOUR_PX}px">${String(DS + i).padStart(2, '0')}</i>`).join('')}</span></div>`).join('');

  const rubriken = S.resources.map((r) => `
    <li><label class="check">
      <input type="checkbox" data-res-toggle="${esc(r.id)}" ${S.hiddenRes.has(r.id) ? '' : 'checked'}>
      <span class="chip" style="background:${esc(r.color)}" aria-hidden="true"></span>
      <span>${esc(r.name)}</span></label></li>`).join('');

  app.innerHTML = `
    <header class="page-head">
      <div><h1>${esc(S.publicContent?.plan_title || 'Belegungsplan')}</h1><p class="muted">${esc(S.publicContent?.plan_intro || 'Plätze und Räume nach Datum und Uhrzeit. Farbe = Rubrik, linker Rand = Kategorie.')}</p></div>
      <div class="page-actions">
        <a class="btn btn-ghost" href="${BASE}/belegungsplan/gesamt" data-link="/belegungsplan/gesamt">Gesamtplan</a>
          <button type="button" class="btn btn-ghost" data-export-target="all">Kalender exportieren</button>
          <button type="button" class="btn btn-ghost" data-print-view>Drucken / als PDF speichern</button>
        ${isEditor() ? '<button type="button" class="btn" id="btn-import-plan">Spiele importieren</button>' : ''}
        ${S.store.isAdmin() ? '<button type="button" class="btn btn-danger" data-bulk-delete>Mehrere löschen</button>' : ''}
        ${isEditor() ? '<button type="button" class="btn btn-primary" id="btn-new-plan">Neuer Termin</button>' : ''}
      </div>
    </header>
    <div class="plan-layout">
      <aside class="sidebar" aria-label="Filter">
        <section class="filter-box">
          <h2>Rubriken</h2>
          <div class="filter-actions"><button type="button" class="link-btn" id="show-all">Alle einblenden</button><button type="button" class="link-btn" id="hide-all">Alle ausblenden</button></div>
          <ul class="check-list">${rubriken}</ul>
        </section>
        <section class="filter-box">
          <h2><label for="cat-filter">Kategorie</label></h2>
          <select id="cat-filter" class="input">
            <option value="">Alle Kategorien</option>
            ${cats.map((c) => `<option value="${esc(c.id)}" ${S.catFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          <ul class="legend">${cats.map((c) => `<li><span class="chip" style="background:${esc(c.color)}" aria-hidden="true"></span>${esc(c.name)}</li>`).join('')}</ul>
        </section>
      </aside>
      <section class="plan-main">
        <div class="toolbar" role="toolbar" aria-label="Zeitraum steuern">
          <div class="btn-group">
            <button type="button" class="btn" id="p-prev" aria-label="Zurück">‹</button>
            <button type="button" class="btn" id="p-today">Heute</button>
            <button type="button" class="btn" id="p-next" aria-label="Weiter">›</button>
          </div>
          <label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="p-date" class="input" value="${L.ymd(S.planAnchor)}"></label>
          <p class="range-label" aria-live="polite">${esc(label)}</p>
          <div class="btn-group" role="group" aria-label="Zeitraum">
            ${['day', 'week', 'month'].map((v) => `<button type="button" class="btn ${S.planRange === v ? 'btn-active' : ''}" data-prange="${v}" aria-pressed="${S.planRange === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}
          </div>
        </div>
        <div class="timeline" tabindex="0" aria-label="Zeitleiste, mit Pfeiltasten scrollbar">
          <div class="tl-head" role="row">
            <div class="tl-corner" role="columnheader">Platz / Raum</div>
            <div class="tl-days" style="width:${range.days.length * dayW}px">${heads}</div>
          </div>
          ${rowsHtml || '<p class="empty">Alle Rubriken sind ausgeblendet. Bitte links mindestens eine Rubrik einblenden.</p>'}
        </div>
      </section>
    </div>`;
  bindPlan();
}

function bindPlan() {
  const shift = (n) => {
    if (S.planRange === 'month') S.planAnchor = new Date(S.planAnchor.getFullYear(), S.planAnchor.getMonth() + n, 1);
    else S.planAnchor = L.addDays(S.planAnchor, (S.planRange === 'day' ? 1 : 7) * n);
    render();
  };
  $('#p-prev').onclick = () => shift(-1);
  $('#p-next').onclick = () => shift(1);
  $('#p-today').onclick = () => { S.planAnchor = new Date(); render(); };
  $('#p-date').onchange = (e) => { if (e.target.value) { const [y, m, d] = e.target.value.split('-').map(Number); S.planAnchor = new Date(y, m - 1, d); render(); } };
  document.querySelectorAll('[data-prange]').forEach((b) => b.onclick = () => { S.planRange = b.dataset.prange; render(); });
  document.querySelectorAll('[data-res-toggle]').forEach((c) => c.onchange = () => {
    const id = c.dataset.resToggle;
    if (c.checked) S.hiddenRes.delete(id); else S.hiddenRes.add(id);
    render();
  });
  $('#show-all').onclick = () => { S.hiddenRes.clear(); render(); };
  $('#hide-all').onclick = () => { S.resources.forEach((r) => S.hiddenRes.add(r.id)); render(); };
  $('#cat-filter').onchange = (e) => { S.catFilter = e.target.value; render(); };
  document.querySelectorAll('.bar, .plan-month-event, .week-booking').forEach((b) => b.onclick = () => openDetail(b.dataset.id));
  document.querySelectorAll('[data-plan-goto]').forEach((b) => b.onclick = () => { const [y, m, d] = b.dataset.planGoto.split('-').map(Number); S.planAnchor = new Date(y, m - 1, d); S.planRange = 'day'; render(); });
  bindCalendarCreate('.week-day-cell', (event, cell) => ({
    resource_id: cell.dataset.resourceId, date: L.parseISODate(cell.dataset.date), startTime: '17:00'
  }));
  bindCalendarCreate('.tl-track', (event, track) => {
    const days = Number(track.dataset.days);
    const dayWidth = (DE - DS) * TL_HOUR_PX;
    const rect = track.getBoundingClientRect();
    const x = Math.max(0, Math.min(track.clientWidth, event.clientX - rect.left));
    const dayIndex = Math.min(days - 1, Math.floor(x / dayWidth));
    const withinDay = x - dayIndex * dayWidth;
    const visibleMinutes = (DE - DS - 1) * 60;
    const minuteOfDay = Math.max(0, Math.min(visibleMinutes, Math.round((withinDay / TL_HOUR_PX * 60) / 15) * 15));
    return {
      resource_id: track.dataset.resourceId,
      date: L.addDays(L.parseISODate(track.dataset.firstDate), dayIndex),
      startTime: formatClock(DS * 60 + minuteOfDay)
    };
  });
  bindCalendarCreate('.plan-month-grid .mg-cell', (event, cell) => ({
    resource_id: S.resources.find((resource) => !S.hiddenRes.has(resource.id))?.id,
    date: L.parseISODate(cell.dataset.date), startTime: '17:00'
  }));
  const ib = $('#btn-import-plan'); if (ib) ib.onclick = () => openImport(null);
  const nb = $('#btn-new-plan'); if (nb) nb.onclick = () => openBookingForm({ resource_id: S.resources[0]?.id, date: S.planAnchor });
}

// ---------- Dialoge ----------
let disposeBookingViewport = null;
function makeDialog(title, bodyHtml, cls = '') {
  if (disposeBookingViewport) { disposeBookingViewport(); disposeBookingViewport = null; }
  const old = $('#dlg'); if (old) old.remove();
  const d = document.createElement('dialog');
  d.id = 'dlg';
  d.className = 'dialog ' + cls;
  d.setAttribute('aria-labelledby', 'dlg-title');
  d.innerHTML = `<div class="dialog-inner">
      <header class="dialog-head"><h2 id="dlg-title">${esc(title)}</h2>
      <button type="button" class="btn btn-ghost" data-close aria-label="Schließen">×</button></header>
      <div class="dialog-body">${bodyHtml}</div></div>`;
  document.body.appendChild(d);
  d.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => d.close());
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return d;
}

function seriesMark(booking) {
  if (!booking?.series_id) return '';
  return `<span class="series-mark" role="img" aria-label="Wiederkehrender Termin" title="Wiederkehrender Termin">↻</span>`;
}

function openDetail(id, editFirst = false) {
  const b = S.bookings.find((x) => x.id === id) || S.futureList.find((x) => x.id === id);
  if (!b) return;
  const resourceIds = b.resource_ids?.length ? b.resource_ids : [b.resource_id];
  const resourceNames = resourceIds.map((id) => resById(id)?.name).filter(Boolean).join(', ');
  const cat = catById(b.category_id);
  const start = new Date(b.starts_at), end = new Date(b.ends_at);
  const d = makeDialog(b.title, `
    <dl class="details">
      <dt>Ressourcen</dt><dd>${esc(resourceNames)}</dd>
      <dt>Kategorie</dt><dd><span class="chip" style="background:${catColor(b.category_id)}"></span>${esc(cat?.name || '')}</dd>
      <dt>Datum</dt><dd>${esc(dayLong(start))}</dd>
      <dt>Zeit</dt><dd>${hhmm(start)} – ${hhmm(end)} Uhr</dd>
      ${isEditor() && b.notes ? `<dt>Notiz</dt><dd>${esc(b.notes)}</dd>` : ''}
      ${b.series_id ? `<dt>Serie</dt><dd>${seriesMark(b)} Teil einer Terminserie</dd>` : ''}
    </dl>
    ${isEditor() ? `<div class="dialog-actions">
      <button type="button" class="btn btn-danger" id="d-del">Löschen</button>
      <button type="button" class="btn btn-primary" id="d-edit">Bearbeiten</button></div>` : '<p class="muted">Änderungen sind nur mit einem berechtigten Konto möglich.</p>'}
    <p class="msg" id="d-msg" role="alert"></p>`, 'dialog-narrow');
  if (!isEditor()) return;
  const msg = (t) => { $('#d-msg', d).textContent = t; };
  $('#d-edit', d).onclick = () => {
    if (b.series_id) {
      d.addEventListener('close', () => openSeriesScopeDialog(b, 'edit'), { once: true });
      d.close();
    } else {
      d.close();
      openBookingForm({ booking: b });
    }
  };
  $('#d-del', d).onclick = async () => {
    if (b.series_id) {
      d.addEventListener('close', () => openSeriesScopeDialog(b, 'delete'), { once: true });
      d.close();
      return;
    }
    if (!confirm('Diesen Termin wirklich löschen?')) return;
    try { await S.store.deleteBookings([b.id]); d.close(); setNotice('ok', 'Termin wurde gelöscht.'); render(); }
    catch (e) { msg(friendlyError(e)); }
  };
}

function openSeriesScopeDialog(booking, action) {
  const isEdit = action === 'edit';
  const isContinuous = booking.series_id && booking.series_occurrence !== null && booking.series_occurrence !== undefined;
  const dateLabel = L.fmtDateDE(new Date(booking.starts_at));
  const d = makeDialog(
    isEdit ? 'Wiederholung bearbeiten' : 'Wiederholung löschen',
    `
      <p>Dieser Termin gehört zu einer Terminserie. Ausgewählter Termin: <strong>${esc(dateLabel)}</strong>.</p>
      <p>${isEdit ? 'Welche Termine sollen geändert werden?' : 'Wie soll mit der Serie weiter verfahren werden?'}</p>
      <div class="dialog-actions series-scope-actions">
        <button type="button" class="btn ${isEdit ? '' : 'btn-danger'}" id="series-only">Nur diesen Termin ${isEdit ? 'bearbeiten' : 'löschen'}</button>
        <button type="button" class="btn ${isEdit ? 'btn-primary' : 'btn-danger'}" id="series-following">${isEdit ? 'Diesen und folgende bearbeiten' : (isContinuous ? 'Ab diesem Termin beenden' : 'Diesen und alle folgenden löschen')}</button>
        ${isEdit && isContinuous ? '<button type="button" class="btn" id="series-all">Gesamte Serie bearbeiten</button>' : ''}
        <button type="button" class="btn" data-close>Abbrechen</button>
      </div>
      <p class="msg" id="series-scope-msg" role="alert"></p>`, 'dialog-narrow'
  );
  const msg = (text) => { $('#series-scope-msg', d).textContent = text; };
  const buttons = [...d.querySelectorAll('.series-scope-actions .btn:not([data-close])')];
  const editScope = (scope) => {
    d.addEventListener('close', () => openBookingForm({ booking, seriesScope: scope }), { once: true });
    d.close();
  };
  const deleteScope = async (scope) => {
    buttons.forEach((button) => { button.disabled = true; });
    msg(scope === 'following' ? 'Folgende Termine werden ermittelt …' : 'Termin wird gelöscht …');
    try {
      if (isContinuous && scope === 'single') {
        await S.store.deleteRecurringOccurrence(booking.series_id, Number(booking.series_occurrence), booking.id);
        d.close();
        setNotice('ok', 'Der Einzeltermin wurde gelöscht und wird nicht erneut angelegt.');
        render();
        return;
      }
      if (isContinuous && scope === 'following') {
        await S.store.endRecurringSeries(booking.series_id, Number(booking.series_occurrence));
        d.close();
        setNotice('ok', 'Die Serie wurde ab diesem Datum beendet; vorgemerkte Folgetermine wurden entfernt.');
        render();
        return;
      }
      let targets = [booking];
      if (scope === 'following') {
        const series = await S.store.getSeriesBookings(booking.series_id);
        targets = L.followingSeriesBookings(series, booking);
      }
      if (!targets.length) {
        msg('Für diesen Termin wurden keine zugehörigen Wiederholungen gefunden.');
        buttons.forEach((button) => { button.disabled = false; });
        return;
      }
      msg(targets.length === 1 ? 'Termin wird gelöscht …' : `${targets.length} Termine werden gelöscht …`);
      await S.store.deleteBookings(targets.map((item) => item.id));
      d.close();
      setNotice('ok', targets.length === 1 ? 'Termin wurde gelöscht.' : `${targets.length} Termine ab diesem Datum wurden gelöscht.`);
      render();
    } catch (err) {
      msg(friendlyError(err));
      buttons.forEach((button) => { button.disabled = false; });
    }
  };
  if (isEdit) {
    $('#series-only', d).onclick = () => editScope('single');
    $('#series-following', d).onclick = () => editScope('following');
    const allButton = $('#series-all', d);
    if (allButton) allButton.onclick = () => editScope('all');
  } else {
    $('#series-only', d).onclick = () => deleteScope('single');
    $('#series-following', d).onclick = () => deleteScope('following');
  }
}

function resOptions(selectedIds) {
  const selected = new Set(Array.isArray(selectedIds) ? selectedIds : selectedIds ? [selectedIds] : []);
  return S.resources.map((r) => `<label class="check resource-check"><input type="checkbox" name="bf-res" value="${esc(r.id)}" ${selected.has(r.id) ? 'checked' : ''}><span>${esc(r.name)}</span></label>`).join('');
}
function catOptions(selected) {
  return S.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
}

function openBookingForm({ booking = null, resource_id = null, date = new Date(), seriesScope = 'single', startTime = null, endTime = null } = {}) {
  const isEdit = !!booking;
  const selectedResourceIds = booking?.resource_ids?.length ? booking.resource_ids : [booking?.resource_id || resource_id].filter(Boolean);
  const start = booking ? new Date(booking.starts_at) : null;
  const end = booking ? new Date(booking.ends_at) : null;
  const dateVal = booking ? L.ymd(start) : L.ymd(date);
  const endDateVal = booking ? L.ymd(end) : dateVal;
  const initialStartTime = start ? hhmm(start) : (startTime || '17:00');
  const initialEndTime = end ? hhmm(end) : (endTime || defaultEndClock(initialStartTime));
  const d = makeDialog(isEdit ? 'Termin bearbeiten' : 'Neuer Termin', `
    <form id="bf" class="form" novalidate>
      ${isEdit && booking.series_id && seriesScope === 'following' ? '<p class="notice notice-warn">Die Änderungen gelten ab diesem Termin. Künftige Vorkommen werden automatisch angepasst.</p>' : ''}${isEdit && booking.series_id && seriesScope === 'all' ? '<p class="notice notice-warn">Die Änderungen gelten für die gesamte Serie.</p>' : ''}
      <div class="field"><label for="bf-title">Titel <span class="req">*</span></label>
        <input id="bf-title" class="input" required maxlength="120" value="${esc(booking?.title || '')}" autocomplete="off">
        <p class="hint">Öffentlich sichtbar. Bitte allgemein formulieren.</p></div>
      <div class="field-row">
        <fieldset class="field resource-picker"><legend>Kalender / Plätze / Räume <span class="req">*</span></legend>
          <div class="resource-checkboxes">${resOptions(selectedResourceIds)}</div><p class="hint">Mehrere Ressourcen auswählen; der Termin erscheint in jedem ausgewählten Kalender.</p></fieldset>
        <div class="field"><label for="bf-cat">Kategorie <span class="req">*</span></label>
          <select id="bf-cat" class="input">${catOptions(booking?.category_id)}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="bf-date">Startdatum <span class="req">*</span></label>
          <input id="bf-date" type="date" class="input" value="${dateVal}" required></div>
        <div class="field"><label for="bf-start">Startzeit <span class="req">*</span></label>
          <input id="bf-start" type="time" class="input" value="${initialStartTime}" required></div>
        <div class="field"><label for="bf-end-date">Enddatum <span class="req">*</span></label>
          <input id="bf-end-date" type="date" class="input" value="${endDateVal}" required></div>
        <div class="field"><label for="bf-end">Endzeit <span class="req">*</span></label>
          <input id="bf-end" type="time" class="input" value="${initialEndTime}" required></div>
      </div>
      ${isEdit ? '' : `<div class="field-row recurrence-row">
        <div class="field"><label for="bf-repeat">Wiederholung</label>
          <select id="bf-repeat" class="input"><option value="none">Keine Wiederholung</option><option value="weekly">Wöchentlich</option><option value="biweekly">Alle 2 Wochen</option><option value="monthly">Monatlich</option><option value="yearly">Jährlich</option></select></div>
        <div class="field"><label for="bf-count">Anzahl Termine insgesamt</label>
          <input id="bf-count" type="number" class="input" min="2" max="52" value="4" disabled><p class="hint" id="bf-count-hint">Der erste Termin zählt mit; höchstens 52 Termine.</p></div>
        <div class="field"><label class="check"><input id="bf-continuous" type="checkbox" disabled> Fortlaufend</label><p class="hint">Sechs Monate werden vorgemerkt und automatisch ergänzt.</p></div></div>`}
      <div class="field-row booking-notification-fields" id="bf-notification-fields">
        <div class="field"><label for="bf-contact-email">Kontakt-E-Mail für Buchungsnachrichten</label><input id="bf-contact-email" type="email" class="input" maxlength="254" autocomplete="email" value="${esc(booking?.contact_email || '')}"><p class="hint">Optional. Bestätigung, Änderungen, Absage und Erinnerung gehen an diese Adresse.</p></div>
        <div class="field"><label for="bf-reminder-days">Erinnerung</label><select id="bf-reminder-days" class="input"><option value="0" ${Number(booking?.reminder_days || 0) === 0 ? 'selected' : ''}>Keine Erinnerung</option><option value="1" ${Number(booking?.reminder_days || 0) === 1 ? 'selected' : ''}>1 Tag vorher</option><option value="2" ${Number(booking?.reminder_days || 0) === 2 ? 'selected' : ''}>2 Tage vorher</option><option value="7" ${Number(booking?.reminder_days || 0) === 7 ? 'selected' : ''}>7 Tage vorher</option></select><p class="hint">Wird nur mit Kontakt-E-Mail eingereiht.</p></div>
      </div>
      <p class="hint" id="bf-no-booking-mail" hidden>Bei der Kategorie Veranstaltung werden keine Buchungs-E-Mails oder Erinnerungen verschickt.</p>
      <fieldset class="field annual-document-picker" id="bf-documents-section" hidden>
        <legend>Dokumente zur Buchungsbestätigung</legend>
        <p class="hint">Diese Ablagedokumente werden nur an die automatische Buchungsbestätigung angehängt – nicht an Änderungen, Absagen oder Erinnerungen. Höchstens 5 Dokumente, zusammen maximal 5 MB.</p>
        <div id="bf-confirmation-documents" class="annual-library-documents" aria-live="polite">Dokumentenablage wird geladen …</div>
        <p class="hint" id="bf-documents-summary" aria-live="polite"></p>
      </fieldset>
      <div class="field"><label for="bf-note">Notiz (nur für Mitglieder sichtbar)</label>
        <textarea id="bf-note" class="input" rows="3" maxlength="1000">${esc(booking?.notes || '')}</textarea></div>
      <p class="msg" id="bf-msg" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-close>Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? 'Speichern' : 'Termin anlegen'}</button>
      </div>
    </form>`, 'dialog-wide booking-dialog');

  const disposeViewport = fitBookingDialogToVisualViewport(d);
  disposeBookingViewport = disposeViewport;
  d.addEventListener('close', () => {
    disposeViewport();
    if (disposeBookingViewport === disposeViewport) disposeBookingViewport = null;
  }, { once: true });
  const form = $('#bf', d);
  const saveButton = form.querySelector('button[type="submit"]');
  const msg = (t) => { $('#bf-msg', d).textContent = t; };
  const repeat = $('#bf-repeat', d);
  const continuousInput = $('#bf-continuous', d);
  const categorySelect = $('#bf-cat', d);
  const notificationFields = $('#bf-notification-fields', d);
  const noBookingMailHint = $('#bf-no-booking-mail', d);
  const contactEmailInput = $('#bf-contact-email', d);
  const reminderInput = $('#bf-reminder-days', d);
  const documentsSection = $('#bf-documents-section', d);
  const documentsList = $('#bf-confirmation-documents', d);
  const documentsSummary = $('#bf-documents-summary', d);
  const MAX_BOOKING_DOCUMENTS = 5;
  const MAX_BOOKING_DOCUMENT_BYTES = 5 * 1024 * 1024;
  let bookingDocuments = [];
  let documentCatalogReady = S.store.mode !== 'supabase';
  let documentCatalogFailed = false;
  const selectedConfirmationDocuments = new Set(booking?.confirmation_document_ids || []);
  const isEventCategory = () => (S.categories.find((category) => category.id === categorySelect.value)?.name || '').trim().toLowerCase() === 'veranstaltung';
  const selectedDocumentInputs = () => [...documentsList.querySelectorAll('[data-booking-document]:checked')];
  const updateDocumentSummary = () => {
    const selected = selectedDocumentInputs().map((input) => bookingDocuments.find((item) => item.id === input.dataset.bookingDocument)).filter(Boolean);
    const total = selected.reduce((sum, item) => sum + Number(item.file_size || 0), 0);
    documentsSummary.textContent = `${selected.length} von ${MAX_BOOKING_DOCUMENTS} Dokumenten · ${(total / 1024 / 1024).toFixed(2)} MB von 5 MB`;
    documentsSummary.className = total > MAX_BOOKING_DOCUMENT_BYTES || selected.length > MAX_BOOKING_DOCUMENTS ? 'notice notice-error' : 'hint';
    documentsList.querySelectorAll('[data-booking-document]').forEach((input) => {
      const checkedCount = selectedDocumentInputs().length;
      input.disabled = !input.checked && checkedCount >= MAX_BOOKING_DOCUMENTS;
    });
  };
  const renderBookingDocuments = () => {
    const available = bookingDocuments.filter((item) => item.active || selectedConfirmationDocuments.has(item.id));
    if (!available.length) {
      documentsList.textContent = 'Keine aktiven Ablagedokumente vorhanden.';
      documentsSummary.textContent = '';
      return;
    }
    documentsList.innerHTML = available.map((item) => `<label class="check annual-library-document"><input type="checkbox" data-booking-document="${esc(item.id)}" ${selectedConfirmationDocuments.has(item.id) ? 'checked' : ''}><span>${esc(item.title)} — ${esc(item.file_name)} (${(Number(item.file_size || 0) / 1024).toFixed(0)} KB)${item.active ? '' : ' · archiviert'}</span></label>`).join('');
    documentsList.querySelectorAll('[data-booking-document]').forEach((input) => {
      input.addEventListener('change', () => {
        if (input.checked) selectedConfirmationDocuments.add(input.dataset.bookingDocument);
        else selectedConfirmationDocuments.delete(input.dataset.bookingDocument);
        const selected = selectedDocumentInputs().map((checkbox) => bookingDocuments.find((item) => item.id === checkbox.dataset.bookingDocument)).filter(Boolean);
        const total = selected.reduce((sum, item) => sum + Number(item.file_size || 0), 0);
        if (selected.length > MAX_BOOKING_DOCUMENTS || total > MAX_BOOKING_DOCUMENT_BYTES) {
          input.checked = false;
          selectedConfirmationDocuments.delete(input.dataset.bookingDocument);
          msg(selected.length > MAX_BOOKING_DOCUMENTS ? 'Höchstens 5 Dokumente auswählen.' : 'Die ausgewählten Dokumente dürfen zusammen höchstens 5 MB groß sein.');
        } else {
          msg('');
        }
        updateDocumentSummary();
      });
    });
    updateDocumentSummary();
  };
  const updateDocumentVisibility = () => {
    documentsSection.hidden = isEventCategory() || !contactEmailInput.value.trim();
  };
  const updateNotificationFields = () => {
    const eventCategory = isEventCategory();
    notificationFields.hidden = eventCategory;
    noBookingMailHint.hidden = !eventCategory;
    contactEmailInput.disabled = eventCategory;
    reminderInput.disabled = eventCategory;
    if (eventCategory) {
      contactEmailInput.value = '';
      reminderInput.value = '0';
      selectedConfirmationDocuments.clear();
      documentsList.querySelectorAll('[data-booking-document]').forEach((input) => { input.checked = false; });
    }
    updateDocumentVisibility();
    updateDocumentSummary();
  };
  contactEmailInput.addEventListener('input', updateDocumentVisibility);
  categorySelect.onchange = updateNotificationFields;
  updateNotificationFields();
  if (S.store.mode === 'supabase') {
    S.store.getEventDocuments({ activeOnly: false }).then((rows) => {
      if (!d.isConnected) return;
      bookingDocuments = Array.isArray(rows) ? rows : [];
      documentCatalogReady = true;
      renderBookingDocuments();
    }).catch(() => {
      if (!d.isConnected) return;
      documentCatalogReady = true;
      documentCatalogFailed = true;
      documentsList.textContent = 'Die Dokumentenablage konnte nicht geladen werden.';
    });
  } else {
    documentsList.textContent = 'Die Dokumentenauswahl ist im Demo-Modus nicht verfügbar.';
  }
  if (!isEdit) {
    const startDateInput = $('#bf-date', d);
    const endDateInput = $('#bf-end-date', d);
    let previousStartDate = startDateInput.value;
    startDateInput.addEventListener('change', () => {
      endDateInput.value = L.followEndDateIfLinked(previousStartDate, startDateInput.value, endDateInput.value);
      previousStartDate = startDateInput.value;
    });
  }
  const updateRepeatControls = () => {
    if (!repeat) return;
    const recurring = repeat.value !== 'none';
    continuousInput.disabled = !recurring;
    if (!recurring) continuousInput.checked = false;
    const continuous = recurring && continuousInput.checked;
    $('#bf-count', d).disabled = !recurring || continuous;
    $('#bf-count', d).parentElement.querySelector('label').textContent = continuous ? 'Vorlauf' : 'Anzahl Termine insgesamt';
    $('#bf-count-hint', d).textContent = continuous ? 'Ein fortlaufender Vorschauzeitraum von sechs Monaten.' : 'Der erste Termin zählt mit; höchstens 52 Termine.';
  };
  if (repeat) repeat.onchange = updateRepeatControls;
  if (continuousInput) continuousInput.onchange = updateRepeatControls;

  form.onsubmit = async (e) => {
    e.preventDefault();
    msg('');
    if (!documentCatalogReady) return msg('Die Dokumentenablage wird noch geladen. Bitte kurz warten.');
    if (documentCatalogFailed && booking?.confirmation_document_ids?.length) return msg('Die gespeicherten Dokumente konnten nicht geladen werden. Bitte neu laden und erneut versuchen.');
    const title = $('#bf-title', d).value.trim();
    const resourceIds = [...d.querySelectorAll('[name="bf-res"]:checked')].map((input) => input.value);
    const resId = resourceIds[0];
    const catId = $('#bf-cat', d).value;
    const dateStr = $('#bf-date', d).value;
    const endDateStr = $('#bf-end-date', d).value;
    const s = $('#bf-start', d).value;
    const en = $('#bf-end', d).value;
    const notes = $('#bf-note', d).value.trim() || null;
    const eventCategory = isEventCategory();
    const contactEmail = eventCategory ? null : ($('#bf-contact-email', d).value.trim() || null);
    const reminderDays = eventCategory ? 0 : Number($('#bf-reminder-days', d).value);
    const confirmationDocumentIds = contactEmail ? selectedDocumentInputs().map((input) => input.dataset.bookingDocument) : [];
    if (confirmationDocumentIds.length > MAX_BOOKING_DOCUMENTS) return msg('Höchstens 5 Dokumente auswählen.');
    const confirmationDocumentBytes = selectedDocumentInputs().reduce((sum, input) => sum + Number(bookingDocuments.find((item) => item.id === input.dataset.bookingDocument)?.file_size || 0), 0);
    if (confirmationDocumentBytes > MAX_BOOKING_DOCUMENT_BYTES) return msg('Die ausgewählten Dokumente dürfen zusammen höchstens 5 MB groß sein.');
    if (contactEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail) || contactEmail.length > 254)) return msg('Bitte eine gültige Kontakt-E-Mail-Adresse eingeben.');
    if (![0, 1, 2, 7].includes(reminderDays)) return msg('Bitte eine gültige Erinnerungsfrist auswählen.');
    if (reminderDays && !contactEmail) return msg('Für eine Erinnerung bitte eine Kontakt-E-Mail-Adresse eingeben.');
    if (!title) return msg('Bitte einen Titel eingeben.');
    if (!resourceIds.length) return msg('Bitte mindestens einen Kalender, Platz oder Raum auswählen.');
    if (!dateStr || !endDateStr || !s || !en) return msg('Bitte Startdatum, Startzeit, Enddatum und Endzeit eingeben.');
    if (endDateStr < dateStr) return msg('Das Enddatum darf nicht vor dem Startdatum liegen.');
    const endDayOffset = L.dateDifference(dateStr, endDateStr);
    const parsedS = L.combine(dateStr, s), parsedE = L.combine(endDateStr, en);
    if (parsedE <= parsedS) return msg('Der Endzeitpunkt muss nach dem Startzeitpunkt liegen.');
    const frequency = repeat?.value || 'none';
    const continuous = frequency !== 'none' && !!continuousInput?.checked;
    const countInput = Number($('#bf-count', d)?.value);
    if (frequency !== 'none' && !continuous && (!Number.isInteger(countInput) || countInput < 2 || countInput > 52)) return msg('Für eine begrenzte Wiederholung bitte 2 bis 52 Termine angeben.');
    const count = frequency === 'none' ? 1 : (continuous ? 0 : countInput);
    const dates = continuous ? [] : (count > 1 ? L.seriesDates(dateStr, count, frequency) : [dateStr]);
    const seriesId = count > 1 ? newUuid() : null;
    const rows = dates.map((ds) => ({
      resource_id: resId,
      resource_ids: resourceIds,
      category_id: catId,
      title,
      starts_at: L.combine(ds, s).toISOString(),
      ends_at: L.combine(L.shiftDateString(ds, endDayOffset), en).toISOString(),
      notes,
      contact_email: contactEmail,
      reminder_days: reminderDays,
      confirmation_document_ids: confirmationDocumentIds,
      series_id: seriesId
    }));
    saveButton.disabled = true;
    try {
      let successMessage;
      if (isEdit && booking.series_id && (seriesScope === 'following' || seriesScope === 'all')
          && booking.series_occurrence !== null && booking.series_occurrence !== undefined) {
        const occurrenceIndex = Number(booking.series_occurrence);
        await S.store.updateRecurringSeries(booking.series_id, occurrenceIndex, seriesScope, {
          starts_on: dateStr, start_time: s, end_time: en, end_day_offset: endDayOffset, title, resource_id: resId, resource_ids: resourceIds,
          category_id: catId, notes, contact_email: contactEmail, reminder_days: reminderDays,
          confirmation_document_ids: confirmationDocumentIds
        });
        successMessage = seriesScope === 'all' ? 'Die gesamte Serie wurde angepasst.' : 'Die Serie wurde ab diesem Termin angepasst.';
      } else if (isEdit && booking.series_id && seriesScope === 'following') {
        const series = await S.store.getSeriesBookings(booking.series_id);
        const updates = L.buildFollowingSeriesUpdates(series, booking, {
          dateStr,
          startTime: s,
          endTime: en,
          endDayOffset,
          fields: { title, resource_id: resId, resource_ids: resourceIds, category_id: catId, notes, contact_email: contactEmail, reminder_days: reminderDays, confirmation_document_ids: confirmationDocumentIds }
        });
        if (!updates.length) { saveButton.disabled = false; return msg('Ab diesem Termin wurden keine weiteren Serien-Termine gefunden.'); }
        const results = await Promise.allSettled(updates.map((update) => S.store.updateBooking(update.id, update.patch)));
        const savedCount = results.filter((result) => result.status === 'fulfilled').length;
        if (savedCount !== updates.length) throw new Error(`${savedCount} von ${updates.length} Terminen wurden gespeichert. Bitte die Seite neu laden und den Serienstand prüfen.`);
        successMessage = `${updates.length} Termine ab diesem Datum wurden angepasst.`;
      } else if (isEdit) {
        await S.store.updateBooking(booking.id, { title, resource_id: resId, resource_ids: resourceIds, category_id: catId, starts_at: rows[0].starts_at, ends_at: rows[0].ends_at, notes, contact_email: contactEmail, reminder_days: reminderDays, confirmation_document_ids: confirmationDocumentIds });
        successMessage = 'Termin wurde gespeichert.';
      } else if (continuous) {
        await S.store.createRecurringSeries({
          resource_id: resId, resource_ids: resourceIds, category_id: catId, title, notes,
          contact_email: contactEmail, reminder_days: reminderDays,
          confirmation_document_ids: confirmationDocumentIds,
          starts_on: dateStr, start_time: s, end_time: en, end_day_offset: endDayOffset,
          frequency, timezone: 'Europe/Berlin'
        });
        successMessage = `Fortlaufende ${{ weekly: 'wöchentliche', biweekly: 'zweiwöchentliche', monthly: 'monatliche', yearly: 'jährliche' }[frequency]} Serie wurde angelegt.`;
      } else {
        await S.store.createBookings(rows);
        successMessage = count > 1 ? `${count} Termine wurden angelegt.` : 'Termin wurde angelegt.';
      }
      d.close();
      setNotice('ok', successMessage);
      render();
    } catch (err) {
      msg(friendlyError(err));
      saveButton.disabled = false;
    }
  };
  $('#bf-title', d).focus();
}

function renderCalendarSubscription() {
  if (S.store.mode !== 'supabase') {
    app.innerHTML = '<section class="hero"><h1>Kalender abonnieren</h1><p>Ein öffentlicher iCalendar-Feed ist im Demo-Modus nicht verfügbar.</p></section>';
    return;
  }
  const options = ['<option value="">Alle Räume und Plätze</option>', ...S.resources.map((resource) => `<option value="${esc(resource.id)}">${esc(resource.name)}</option>`)].join('');
  app.innerHTML = `<header class="page-head"><div><h1>Kalender abonnieren</h1><p class="muted">Schreibgeschützte Kalenderfeeds für Kalenderprogramme.</p></div></header>
    <section class="section"><p>${esc(S.publicContent?.calendar_help || 'Kopiere den Link und füge ihn in deinem Kalenderprogramm unter „Kalender abonnieren“ oder „Kalender aus URL“ ein. Der Kalender wird regelmäßig aktualisiert.')}</p>
      <div class="field"><label for="calendar-feed-resource">Kalender auswählen</label><select class="input" id="calendar-feed-resource">${options}</select></div>
      <div class="calendar-feed-link"><code id="calendar-feed-url"></code><button type="button" class="btn btn-primary" id="calendar-feed-copy">Link kopieren</button></div>
      <p class="hint">Der Feed ist nur zum Lesen. Er enthält öffentliche Termindaten, aber keine internen Notizen, E-Mail-Adressen oder Kontaktdaten. Änderungen erscheinen nach einer Aktualisierung deines Kalenderprogramms.</p>
      <h2>So fügst du den Kalender hinzu</h2><ol><li>Wähle oben einen einzelnen Raum/Platz oder alle Kalender aus.</li><li>Kopiere den iCalendar-Link.</li><li>Füge ihn in deinem Kalenderprogramm über „Kalender abonnieren“, „Kalender aus URL“ oder eine vergleichbare Funktion ein.</li><li>Der Kalender wird vom Programm regelmäßig aktualisiert; die Aktualisierung kann etwas dauern.</li></ol>
      <p id="calendar-feed-error" class="notice notice-warn" hidden>Der Link konnte nicht in die Zwischenablage kopiert werden. Bitte markiere den angezeigten Link und kopiere ihn manuell.</p>
    </section>`;
  const select = $('#calendar-feed-resource');
  const urlEl = $('#calendar-feed-url');
  const copyButton = $('#calendar-feed-copy');
  const error = $('#calendar-feed-error');
  const update = () => {
    const url = `${S.store.url}/functions/v1/calendar-feed${select.value ? `?resource_id=${encodeURIComponent(select.value)}` : ''}`;
    urlEl.textContent = url;
    copyButton.dataset.copy = url;
  };
  update();
  select.onchange = update;
  copyButton.onclick = async () => {
    try { await navigator.clipboard.writeText(copyButton.dataset.copy); copyButton.textContent = 'Kopiert'; }
    catch { error.hidden = false; }
  };
}

// ---------- Import ----------
function openImport(selectedResource = null) {
  const defaultCategory = S.categories.find((c) => c.name.toLowerCase() === 'spiel') || S.categories[0];
  const categoryOptions = S.categories.map((c) => `<option value="${esc(c.id)}" ${defaultCategory?.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const resourceOptions = `<option value="">Kein Standardkalender ausgewählt</option>` +
    S.resources.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  const resourceField = selectedResource
    ? `<p class="notice notice-ok">Standardkalender: <strong>${esc(selectedResource.name)}</strong>. Eine gefüllte Spalte „Calendar Name“ kann den Zielkalender pro Zeile überschreiben.</p>`
    : `<div class="field"><label for="imp-resource">Zielkalender für Zeilen ohne gültigen Calendar Name</label><select id="imp-resource" class="input">${resourceOptions}</select><p class="hint">Wenn in der Datei kein Kalendername oder Slug steht, wähle hier den Kalender, in den diese Termine importiert werden sollen. Ein gültiger Calendar Name in der Datei hat Vorrang.</p></div>`;
  const d = makeDialog('Spielplan importieren', `
    <p>Pflichtspalten: <strong>Start Date</strong>, <strong>Start Time</strong> und <strong>Subject</strong>. Optional: <strong>End Date</strong>, <strong>End Time</strong> und <strong>Calendar Name</strong>.</p>
    <p class="hint">Wenn End Date oder End Time fehlt, werden 90 Minuten ab Startzeit angenommen. Calendar Name kann ein Kalendername oder Slug sein. Bei einem Import aus dem Belegungsplan musst du einen Zielkalender wählen, wenn Calendar Name fehlt oder unbekannt ist. Überschneidungen sind erlaubt. Unterstützt: Excel (.xlsx) und CSV.</p>
    <div class="page-actions">
      <a class="btn btn-small" href="${new URL('assets/templates/vorlage-spielplan.xlsx', ROOT).href}" download>Beispiel herunterladen (.xlsx)</a>
      <a class="btn btn-small" href="${new URL('assets/templates/vorlage-spielplan.csv', ROOT).href}" download>Beispiel herunterladen (.csv)</a>
    </div>
    ${resourceField}
    <div class="field"><label for="imp-category">Kategorie</label><select id="imp-category" class="input">${categoryOptions}</select></div>
    <div class="field"><label for="imp-file">Spielplandatei auswählen</label><input id="imp-file" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" class="input"></div>
    <div id="imp-result" aria-live="polite"></div>
    <div class="dialog-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="button" class="btn btn-primary" id="imp-go" disabled>Importieren</button></div>`, 'dialog-wide');

  let sourceTable = null;
  let prepared = null;
  const out = $('#imp-result', d);
  const go = $('#imp-go', d);
  const getSelection = () => ({
    resource: selectedResource || S.resources.find((r) => r.id === $('#imp-resource', d)?.value) || null,
    resources: S.resources,
    category: S.categories.find((c) => c.id === $('#imp-category', d)?.value)
  });
  const validate = async () => {
    go.disabled = true;
    prepared = null;
    if (!sourceTable) return;
    const { resource, resources, category } = getSelection();
    const result = L.validateMatchTable(sourceTable, { resource, resources, category, durationMinutes: 90 });
    prepared = result;
    out.innerHTML = renderImportResult(result);
    const needsDefault = !resource && result.errors.some((error) => /Calendar Name|Kalender/i.test(error.message));
    if (needsDefault) out.insertAdjacentHTML('afterbegin', '<p class="notice notice-warn">Für mindestens einen Termin fehlt eine gültige Kalenderzuordnung. Bitte oben den Zielkalender auswählen oder Calendar Name in der Datei ergänzen.</p>');
    go.disabled = !!(result.errors.length || !result.bookings.length);
    if (!go.disabled) out.insertAdjacentHTML('afterbegin', `<p class="notice notice-ok">${result.bookings.length} Termine sind gültig. Fehlende Endangaben erhalten 90 Minuten Dauer; Überschneidungen sind erlaubt.</p>`);
  };
  $('#imp-category', d).addEventListener('change', validate);
  const resourceSelect = $('#imp-resource', d);
  if (resourceSelect) resourceSelect.addEventListener('change', validate);
  $('#imp-file', d).onchange = async (e) => {
    const file = e.target.files[0];
    sourceTable = null;
    prepared = null;
    go.disabled = true;
    if (!file) return;
    try {
      if (/\.csv$/i.test(file.name)) {
        sourceTable = L.parseCSV(await file.text());
      } else if (/\.xlsx$/i.test(file.name)) {
        const XLSX = await import('../vendor/xlsx.mjs');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
        const ws = wb.Sheets[wb.SheetNames[0]];
        sourceTable = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, blankrows: false, defval: '' });
      } else {
        out.innerHTML = '<p class="notice notice-error">Bitte eine CSV- oder XLSX-Datei auswählen.</p>';
        return;
      }
      await validate();
    } catch (err) {
      out.innerHTML = `<p class="notice notice-error">Die Datei konnte nicht gelesen werden: ${esc(err.message || err)}</p>`;
    }
  };
  go.onclick = async () => {
    if (!prepared || go.disabled) return;
    const rows = prepared.bookings.map(({ _line, _resource, ...booking }) => booking);
    go.disabled = true;
    try {
      await S.store.createBookings(rows);
      d.close();
      setNotice('ok', `${rows.length} Termine wurden importiert.`);
      render();
    } catch (err) {
      out.innerHTML = `<p class="notice notice-error">${esc(friendlyError(err))} Es wurde nichts importiert.</p>`;
      go.disabled = false;
    }
  };
}

function renderImportResult(r) {
  let html = '';
  if (r.warnings?.length) {
    html += `<div class="notice notice-warn"><p><strong>Hinweise zur Kalenderzuordnung/Dauer:</strong></p><ul>${r.warnings.map((w) => `<li>${esc(w.message)}</li>`).join('')}</ul></div>`;
  }
  if (r.errors.length) {
    html += `<div class="notice notice-error"><p><strong>${r.errors.length} Fehler gefunden.</strong> Es wird nichts importiert, bis alle Fehler behoben sind.</p><ul>${r.errors.map((e) => `<li>${esc(e.message)}</li>`).join('')}</ul></div>`;
  }
  if (r.conflicts.length) {
    html += `<div class="notice notice-error"><p><strong>${r.conflicts.length} Überschneidung(en).</strong></p><ul>${r.conflicts.map((c) => `<li>${esc(c.message)}</li>`).join('')}</ul></div>`;
  }
  if (r.bookings.length) {
    const preview = r.bookings.slice(0, 20).map((b) => {
      const s = new Date(b.starts_at), e = new Date(b.ends_at);
      return `<tr><td>${L.fmtDateDE(s)}</td><td>${hhmm(s)}–${hhmm(e)}</td><td>${esc(b._resource)}</td><td>${esc(b.title)}</td></tr>`;
    }).join('');
    html += `<p>Vorschau (erste 20 von ${r.bookings.length}):</p>
      <div class="table-wrap"><table class="table"><thead><tr><th scope="col">Datum</th><th scope="col">Zeit</th><th scope="col">Ressource</th><th scope="col">Titel</th></tr></thead><tbody>${preview}</tbody></table></div>`;
  }
  return html;
}

function downloadBlob(content, mimeType, fileName) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function openExportDialog(defaultResourceId = 'all') {
  const resources = S.resources;
  const resourceMap = new Map(resources.map((r) => [r.id, r]));
  const selected = resourceMap.has(defaultResourceId) ? defaultResourceId : 'all';
  const options = `<option value="all" ${selected === 'all' ? 'selected' : ''}>Alle Plätze und Räume</option>` +
    resources.map((r) => `<option value="${esc(r.id)}" ${selected === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
  const d = makeDialog('Kalender exportieren', `
    <p>Exportiert alle Termine des ausgewählten Kalenders – unabhängig vom aktuell sichtbaren Zeitraum. Notizen werden nicht exportiert.</p>
    <div class="field"><label for="export-calendar">Kalender auswählen</label><select id="export-calendar" class="input">${options}</select></div>
    <div class="dialog-actions export-actions"><button type="button" class="btn" id="export-csv">CSV herunterladen</button><button type="button" class="btn btn-primary" id="export-xlsx">Excel herunterladen</button></div>
    <p id="export-status" class="msg" role="status" aria-live="polite"></p>`, 'dialog-narrow');
  const status = $('#export-status', d);
  const csvButton = $('#export-csv', d);
  const xlsxButton = $('#export-xlsx', d);
  const makeExport = async (format) => {
    csvButton.disabled = xlsxButton.disabled = true;
    status.className = 'msg muted';
    status.textContent = 'Termine werden geladen …';
    try {
      const targetId = $('#export-calendar', d).value;
      const targetResource = resourceMap.get(targetId);
      const bookings = await S.store.getAllBookings(targetId === 'all' ? null : targetId);
      const activeIds = new Set(resources.map((r) => r.id));
      const selectedBookings = bookings.filter((b) => activeIds.has(b.resource_id));
      if (!selectedBookings.length) {
        status.className = 'msg';
        status.textContent = 'Für diese Auswahl gibt es keine Termine zum Exportieren.';
        return;
      }
      const allResources = new Map([...(S.allResources || []), ...resources].map((r) => [r.id, r]));
      const rows = [
        ['Start Date', 'Start Time', 'End Date', 'End Time', 'Subject', 'Calendar Name'],
        ...selectedBookings.map((b) => {
          const start = new Date(b.starts_at), end = new Date(b.ends_at);
          const resource = allResources.get(b.resource_id);
          return [L.ymd(start), hhmm(start), L.ymd(end), hhmm(end), b.title, resource?.name || 'Unbekannter Kalender'];
        })
      ];
      const prefix = targetId === 'all' ? 'alle-kalender' : (targetResource?.slug || 'kalender');
      const baseName = `vfb-kalender-${prefix}-${L.ymd(new Date())}`;
      if (format === 'csv') {
        const csv = rows.map((row) => row.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
        downloadBlob(`\uFEFF${csv}`, 'text/csv;charset=utf-8', `${baseName}.csv`);
      } else {
        const XLSX = await import('../vendor/xlsx.mjs');
        const workbook = XLSX.utils.book_new();
        const sheet = XLSX.utils.aoa_to_sheet(rows);
        sheet['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 36 }, { wch: 28 }];
        XLSX.utils.book_append_sheet(workbook, sheet, 'Termine');
        await XLSX.writeFile(workbook, `${baseName}.xlsx`);
      }
      status.className = 'msg';
      status.textContent = `${selectedBookings.length} Termine exportiert.`;
    } catch (err) {
      status.className = 'msg';
      status.textContent = `Export fehlgeschlagen: ${friendlyError(err)}`;
    } finally {
      csvButton.disabled = xlsxButton.disabled = false;
    }
  };
  csvButton.onclick = () => makeExport('csv');
  xlsxButton.onclick = () => makeExport('xlsx');
}

async function openBulkDeleteDialog() {
  if (!S.store.isAdmin()) { setNotice('error', 'Mehrfachlöschen ist Administratoren vorbehalten.'); return; }
  const d = makeDialog('Termine mehrfach löschen', `
    <p>Wähle Termine aus allen Kalendern aus. Die Liste umfasst alle geladenen Termine, nicht nur den sichtbaren Zeitraum.</p>
    <p id="bulk-status" class="muted" role="status" aria-live="polite">Alle Termine werden geladen …</p>
    <div id="bulk-list"></div>
    <div class="dialog-actions"><button type="button" class="btn" data-close>Schließen</button><button type="button" class="btn btn-danger" id="bulk-delete-confirm" disabled>Ausgewählte löschen</button></div>`, 'dialog-wide');
  const status = $('#bulk-status', d);
  const list = $('#bulk-list', d);
  const deleteButton = $('#bulk-delete-confirm', d);
  try {
    const bookings = await S.store.getAllBookings();
    const resourceMap = new Map([...(S.allResources || []), ...S.resources].map((r) => [r.id, r]));
    const ordered = bookings.slice().sort((a, b) => b.starts_at.localeCompare(a.starts_at));
    if (!ordered.length) { status.textContent = 'Es sind keine Termine vorhanden.'; return; }
    status.textContent = `${ordered.length} Termine geladen.`;
    list.innerHTML = `
      <div class="bulk-select-all"><label class="check"><input type="checkbox" id="bulk-select-all"><span>Alle auswählen</span></label><span id="bulk-selected-count" class="muted">0 ausgewählt</span></div>
      <div class="table-wrap bulk-table-wrap"><table class="table"><thead><tr><th scope="col">Markieren</th><th scope="col">Datum</th><th scope="col">Zeit</th><th scope="col">Kalender</th><th scope="col">Titel</th></tr></thead><tbody>
      ${ordered.map((b) => {
        const start = new Date(b.starts_at), end = new Date(b.ends_at);
        const resource = resourceMap.get(b.resource_id)?.name || 'Archivierter/Unbekannter Kalender';
        return `<tr><td><input class="bulk-booking-check" type="checkbox" value="${esc(b.id)}" aria-label="Termin ${esc(b.title)} markieren"></td><td>${esc(L.fmtDateDE(start))}</td><td>${hhmm(start)}–${hhmm(end)}</td><td>${esc(resource)}</td><td>${esc(b.title)}</td></tr>`;
      }).join('')}
      </tbody></table></div>`;
    const checks = [...d.querySelectorAll('.bulk-booking-check')];
    const all = $('#bulk-select-all', d);
    const count = $('#bulk-selected-count', d);
    const updateCount = () => {
      const selectedCount = checks.filter((c) => c.checked).length;
      count.textContent = `${selectedCount} ausgewählt`;
      deleteButton.disabled = selectedCount === 0;
      all.checked = selectedCount > 0 && selectedCount === checks.length;
      all.indeterminate = selectedCount > 0 && selectedCount < checks.length;
    };
    checks.forEach((c) => c.addEventListener('change', updateCount));
    all.addEventListener('change', () => { checks.forEach((c) => { c.checked = all.checked; }); updateCount(); });
    deleteButton.onclick = async () => {
      const ids = checks.filter((c) => c.checked).map((c) => c.value);
      if (!ids.length || !S.store.isAdmin()) return;
      if (!window.confirm(`${ids.length} ausgewählte Termine unwiderruflich löschen?`)) return;
      deleteButton.disabled = true;
      status.textContent = 'Ausgewählte Termine werden gelöscht …';
      let deleted = 0;
      try {
        for (let i = 0; i < ids.length; i += 100) {
          await S.store.deleteBookings(ids.slice(i, i + 100));
          deleted += Math.min(100, ids.length - i);
        }
        d.close();
        setNotice('ok', `${deleted} Termine wurden gelöscht.`);
        render();
      } catch (err) {
        status.className = 'notice notice-error';
        status.textContent = `${deleted} von ${ids.length} Terminen gelöscht. Fehler: ${friendlyError(err)}`;
        deleteButton.disabled = false;
      }
    };
  } catch (err) {
    status.className = 'notice notice-error';
    status.textContent = `Termine konnten nicht geladen werden: ${friendlyError(err)}`;
  }
}

// ---------- Anmeldung ----------
function openPasswordDialog({ title = 'Passwort festlegen' } = {}) {
  if (!S.store.session) {
    setNotice('error', 'Der Passwort-Link ist abgelaufen oder die Sitzung fehlt. Bitte einen neuen Link anfordern.');
    return;
  }
  const d = makeDialog(title, `
    <form id="password-form" class="form" novalidate>
      <p class="muted">Verwende mindestens 10 Zeichen.</p>
      <div class="field"><label for="pw-new">Neues Passwort</label><input id="pw-new" class="input" type="password" autocomplete="new-password" minlength="10" required></div>
      <div class="field"><label for="pw-confirm">Passwort wiederholen</label><input id="pw-confirm" class="input" type="password" autocomplete="new-password" minlength="10" required></div>
      <p class="msg" id="pw-msg" role="alert"></p>
      <div class="dialog-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn btn-primary">Passwort speichern</button></div>
    </form>`, 'dialog-narrow');
  $('#password-form', d).onsubmit = async (e) => {
    e.preventDefault();
    const password = $('#pw-new', d).value;
    const confirmPassword = $('#pw-confirm', d).value;
    if (password.length < 10) return $('#pw-msg', d).textContent = 'Das Passwort muss mindestens 10 Zeichen lang sein.';
    if (password !== confirmPassword) return $('#pw-msg', d).textContent = 'Die Passwörter stimmen nicht überein.';
    try {
      await S.store.updatePassword(password);
      d.close();
      setNotice('ok', 'Das Passwort wurde gespeichert.');
      render();
    } catch (err) { $('#pw-msg', d).textContent = friendlyError(err); }
  };
  $('#pw-new', d).focus();
}

function openLogin() {
  const s = S.store;
  if (s.mode === 'demo') {
    const d = makeDialog('Anmelden (Demo-Modus)', `
      <p class="notice notice-warn">Demo-Modus: Hier wird nur die Ansicht simuliert. Die echte Berechtigungsprüfung findet in der Datenbank statt, sobald Supabase angebunden ist.</p>
      <form id="lf" class="form">
        <fieldset class="field"><legend>Rolle wählen</legend>
          <label class="check"><input type="radio" name="role" value="bearbeiter" checked> Bearbeiter (Termine pflegen)</label>
          <label class="check"><input type="radio" name="role" value="admin"> Administrator (zusätzlich Stammdaten)</label>
        </fieldset>
        <div class="dialog-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn btn-primary">Demo-Anmeldung</button></div>
      </form>`, 'dialog-narrow');
    $('#lf', d).onsubmit = async (e) => {
      e.preventDefault();
      await s.signIn({ role: d.querySelector('input[name="role"]:checked').value });
      d.close(); setNotice('ok', 'Demo-Anmeldung erfolgreich.'); render();
    };
    return;
  }
  const d = makeDialog('Anmelden', `
    <form id="lf" class="form">
      <p>Nur von einem Administrator eingeladene Konten können sich anmelden.</p>
      <div class="field"><label for="lf-mail">E-Mail-Adresse</label><input id="lf-mail" type="email" class="input" required autocomplete="email"></div>
      <fieldset class="field"><legend>Anmeldeart</legend>
        <label class="check"><input type="radio" name="login-mode" value="password" checked> E-Mail und Passwort</label>
        <label class="check"><input type="radio" name="login-mode" value="magic"> Magic-Link per E-Mail</label>
      </fieldset>
      <div class="field" id="lf-password-wrap"><label for="lf-password">Passwort</label><input id="lf-password" type="password" class="input" autocomplete="current-password"></div>
      <button type="button" class="link-btn" id="lf-forgot">Passwort vergessen?</button>
      <p class="msg" id="lf-msg" role="alert"></p>
      <div class="dialog-actions"><button type="button" class="btn" data-close>Abbrechen</button><button type="submit" class="btn btn-primary" id="lf-submit">Anmelden</button></div>
    </form>`, 'dialog-narrow');
  const modeInputs = [...d.querySelectorAll('input[name="login-mode"]')];
  const syncMode = () => {
    const mode = d.querySelector('input[name="login-mode"]:checked').value;
    $('#lf-password-wrap', d).hidden = mode !== 'password';
    $('#lf-forgot', d).hidden = mode !== 'password';
    $('#lf-submit', d).textContent = mode === 'password' ? 'Anmelden' : 'Magic-Link senden';
  };
  modeInputs.forEach((input) => input.addEventListener('change', syncMode));
  syncMode();
  $('#lf', d).onsubmit = async (e) => {
    e.preventDefault();
    const email = $('#lf-mail', d).value.trim();
    const mode = d.querySelector('input[name="login-mode"]:checked').value;
    try {
      if (mode === 'magic') {
        await s.signIn({ email });
        d.close();
        setNotice('ok', 'Falls das Konto eingeladen ist, wurde ein Magic-Link gesendet.');
      } else {
        await s.signInWithPassword({ email, password: $('#lf-password', d).value });
        d.close(); setNotice('ok', 'Sie sind angemeldet.'); render();
      }
    } catch { $('#lf-msg', d).textContent = 'Anmeldung nicht möglich. Prüfe E-Mail und Passwort oder fordere einen neuen Link an.'; }
  };
  $('#lf-forgot', d).onclick = async () => {
    const email = $('#lf-mail', d).value.trim();
    if (!email) { $('#lf-msg', d).textContent = 'Bitte zuerst die E-Mail-Adresse eingeben.'; return; }
    try {
      await s.requestPasswordReset(email);
      $('#lf-msg', d).textContent = 'Falls für diese Adresse ein Konto besteht, wurde ein Wiederherstellungslink gesendet.';
    } catch (error) {
      console.error('Passwort-Wiederherstellung fehlgeschlagen:', { status: error?.status, code: error?.code, message: error?.message });
      $('#lf-msg', d).textContent = 'Der Wiederherstellungslink konnte gerade nicht gesendet werden.';
    }
  };
}

function openAdmin() {
  if (S.store.mode !== 'supabase' || !S.store.isAdmin()) {
    setNotice('error', 'Der Admin-Bereich ist nur für Administratoren verfügbar.');
    return;
  }
  renderAdmin();
}

function memberActivityMarkup(lastSeenAt, available = true) {
  if (!available) return '<span class="presence-unavailable">Status nicht verfügbar – Migration fehlt</span>';
  if (!lastSeenAt) return '<span class="presence-never">Noch nicht erfasst</span>';
  const lastSeen = new Date(lastSeenAt);
  if (Number.isNaN(lastSeen.getTime())) return '<span class="presence-never">Zeitstempel nicht verfügbar</span>';
  const age = Date.now() - lastSeen.getTime();
  if (age >= 0 && age <= PRESENCE_ONLINE_WINDOW_MS) {
    return '<span class="presence-online"><span class="presence-dot" aria-hidden="true"></span>Gerade aktiv</span>';
  }
  const iso = lastSeen.toISOString();
  const label = lastSeen.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  return `<span class="presence-last-seen">Zuletzt online: <time datetime="${esc(iso)}">${esc(label)}</time></span>`;
}

function stopPresenceHeartbeat() {
  if (presenceHeartbeatTimer) clearInterval(presenceHeartbeatTimer);
  presenceHeartbeatTimer = null;
}

async function sendPresenceHeartbeat() {
  if (document.visibilityState !== 'visible' || S.store?.mode !== 'supabase' || !S.store.session || !S.store.userId || !S.store.isEditor()) return;
  try { await S.store.touchPresence(); }
  catch (error) { console.warn('Aktivitätszeitstempel konnte nicht aktualisiert werden.', error); }
}

function syncPresenceHeartbeat() {
  const eligible = S.store?.mode === 'supabase' && Boolean(S.store.session && S.store.userId && S.store.isEditor());
  if (!eligible || document.visibilityState !== 'visible') {
    stopPresenceHeartbeat();
    return;
  }
  if (!presenceHeartbeatTimer) {
    void sendPresenceHeartbeat();
    presenceHeartbeatTimer = setInterval(() => { void sendPresenceHeartbeat(); }, 60_000);
  }
}

function stopAdminPresencePolling() {
  if (adminPresencePollTimer) clearInterval(adminPresencePollTimer);
  adminPresencePollTimer = null;
  adminPresencePollGeneration++;
}

function adminUsersViewIsVisible() {
  const route = parseRoute();
  return document.visibilityState === 'visible'
    && route.name === 'admin'
    && route.section === 'users'
    && S.store?.mode === 'supabase'
    && S.store.isAdmin()
    && Boolean($('#member-presence-note'));
}

function updatePresenceCells(presence, available) {
  const byUser = new Map((presence || []).map((row) => [row.user_id, row.last_seen_at]));
  document.querySelectorAll('[data-member-presence]').forEach((cell) => {
    const userId = cell.dataset.memberPresence;
    const lastSeen = byUser.get(userId) || null;
    cell.dataset.lastSeen = lastSeen || '';
    cell.innerHTML = memberActivityMarkup(lastSeen, available);
  });
}

async function refreshAdminPresence() {
  if (!adminUsersViewIsVisible() || adminPresenceRequestInFlight) return;
  adminPresenceRequestInFlight = true;
  const generation = adminPresencePollGeneration;
  try {
    const result = await S.store.getMemberPresence();
    if (generation !== adminPresencePollGeneration || !adminUsersViewIsVisible()) return;
    const available = result?.presence_available !== false;
    updatePresenceCells(result?.presence || [], available);
    const note = $('#member-presence-refresh-status');
    if (note) note.textContent = available ? `Zuletzt aktualisiert: ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}.` : 'Status nicht verfügbar – bitte die Präsenzmigration ausführen.';
  } catch {
    if (generation !== adminPresencePollGeneration || !adminUsersViewIsVisible()) return;
    // Re-evaluate the cached timestamps so the 2-minute active label does not remain stale.
    document.querySelectorAll('[data-member-presence]').forEach((cell) => {
      cell.innerHTML = memberActivityMarkup(cell.dataset.lastSeen || null, true);
    });
    const note = $('#member-presence-refresh-status');
    if (note) note.textContent = 'Aktivitätsstatus konnte gerade nicht aktualisiert werden.';
  } finally {
    adminPresenceRequestInFlight = false;
  }
}

function startAdminPresencePolling() {
  if (!adminUsersViewIsVisible() || adminPresencePollTimer) return;
  void refreshAdminPresence();
  adminPresencePollTimer = setInterval(() => { void refreshAdminPresence(); }, 30_000);
}

document.addEventListener('visibilitychange', () => {
  syncPresenceHeartbeat();
  if (document.visibilityState === 'visible') startAdminPresencePolling();
  else stopAdminPresencePolling();
});

async function renderAdmin() {
  if (S.store.mode !== 'supabase' || !S.store.isAdmin()) {
    stopAdminPresencePolling();
    app.innerHTML = '<section class="hero"><h1>Kein Zugriff</h1><p>Der Admin-Bereich ist nur für Administratoren verfügbar.</p></section>';
    return;
  }
  app.innerHTML = '<p class="notice">Admin-Daten werden geladen …</p>';
  const params = new URLSearchParams(location.search);
  let section = params.get('section') || 'overview';
  let configSection = params.get('config') || 'general';
  const results = await Promise.allSettled([
    S.store.getAllResources(), S.store.listMembers(), S.store.getAuditLog(),
    S.store.getSiteConfiguration(), S.store.getPublicSiteContent(),
    section === 'audit' ? S.store.getAnnualEvents() : Promise.resolve([])
  ]);
  const failures = [];
  const resources = results[0].status === 'fulfilled' ? results[0].value || [] : (failures.push('Räume/Plätze: ' + friendlyError(results[0].reason)), []);
  const memberResult = results[1].status === 'fulfilled' ? results[1].value : null;
  const users = memberResult?.users || (results[1].status === 'rejected' ? (failures.push('Benutzerverwaltung: ' + friendlyError(results[1].reason)), []) : []);
  const presenceAvailable = memberResult?.presence_available !== false;
  const audit = results[2].status === 'fulfilled' ? results[2].value || [] : (failures.push('Änderungsprotokoll: ' + friendlyError(results[2].reason)), []);
  const annualEventsForAudit = results[5].status === 'fulfilled' ? results[5].value || [] : [];
  const annualEventsById = new Map(annualEventsForAudit.map((event) => [String(event.id), event]));
  const config = results[3].status === 'fulfilled' ? results[3].value : null;
  const publicContent = results[4].status === 'fulfilled' ? results[4].value : null;
  S.publicContent = publicContent;
  if (!config) failures.push('Konfiguration: Die Migration für Administration und Benachrichtigungen fehlt oder konnte nicht geladen werden.');
  S.allResources = resources;
  S.resources = resources.filter((resource) => resource.is_active !== false);
  const adminMenu = normaliseMenu(config?.admin_navigation, DEFAULT_ADMIN_NAV);
  const configMenu = normaliseMenu(config?.configuration_navigation, DEFAULT_CONFIG_NAV);
  const activeAdminSections = adminMenu.filter((item) => item.enabled).map((item) => item.id);
  if (section !== 'overview' && !activeAdminSections.includes(section)) section = 'overview';
  const activeConfigSections = configMenu.filter((item) => item.enabled).map((item) => item.id);
  if (!activeConfigSections.includes(configSection)) configSection = activeConfigSections.includes('navigation') ? 'navigation' : (activeConfigSections[0] || 'general');
  const adminLabel = (id) => adminMenu.find((item) => item.id === id)?.label || id;
  const configLabel = (id) => configMenu.find((item) => item.id === id)?.label || id;
  const sectionUrl = (id) => `${BASE}/admin?section=${encodeURIComponent(id)}`;
  const configUrl = (id) => `${BASE}/admin?section=config&config=${encodeURIComponent(id)}`;
  const adminNav = `<a href="${BASE}/admin" data-link="/admin" class="${section === 'overview' ? 'is-active' : ''}">Übersicht</a>${adminMenu.filter((item) => item.enabled).map((item) => `<a href="${sectionUrl(item.id)}" data-link="/admin?section=${encodeURIComponent(item.id)}" class="${section === item.id ? 'is-active' : ''}">${esc(item.label)}</a>`).join('')}`;
  const failuresHtml = failures.length ? `<div class="notice notice-warn"><strong>Einrichtung noch nicht vollständig:</strong><ul>${failures.map((message) => `<li>${esc(message)}</li>`).join('')}</ul><p>Bitte Datenbankmigrationen und die Supabase-Funktion gemäß Einrichtungsanleitung bereitstellen.</p></div>` : '';

  const resourceRows = resources.map((r) => `<tr>
    <td><input class="input" data-resource-name="${esc(r.id)}" value="${esc(r.name)}" aria-label="Name von ${esc(r.name)}"></td>
    <td><input class="input slug-input" data-resource-slug="${esc(r.id)}" value="${esc(r.slug)}" maxlength="80" pattern="[a-z0-9]+(-[a-z0-9]+)*" aria-label="Dauerhafter Slug von ${esc(r.name)}" title="Nur Kleinbuchstaben, Ziffern und Bindestriche; ohne Bindestrich am Anfang oder Ende."></td>
    <td>${r.type === 'raum' ? 'Raum' : 'Platz'}</td>
    <td><label class="order-field"><span class="sr-only">Reihenfolge für ${esc(r.name)}</span><input type="number" min="1" step="1" class="input order-input" data-resource-order="${esc(r.id)}" value="${Number(r.sort_order) || 1}"></label></td>
    <td><input type="color" class="input color-input" data-resource-color="${esc(r.id)}" value="${esc(r.color)}" aria-label="Farbe von ${esc(r.name)}"></td>
    <td>${r.is_active === false ? '<span class="badge">Inaktiv</span>' : '<span class="badge badge-role">Aktiv</span>'}</td>
    <td class="admin-actions"><button type="button" class="btn btn-small" data-resource-save="${esc(r.id)}">Speichern</button>${r.is_active === false ? `<button type="button" class="btn btn-small" data-resource-restore="${esc(r.id)}">Aktivieren</button>` : `<button type="button" class="btn btn-small btn-danger" data-resource-archive="${esc(r.id)}">Deaktivieren</button>`}<button type="button" class="btn btn-small btn-danger" data-resource-delete="${esc(r.id)}" data-resource-name-label="${esc(r.name)}">Endgültig löschen</button></td>
  </tr>`).join('');
  const userRows = users.map((u) => `<tr>
    <td>${esc(u.email || '—')}</td><td>${u.email_confirmed_at ? 'Bestätigt' : 'Einladung ausstehend'}</td>
    <td class="member-activity-cell" data-member-presence="${esc(u.id)}" data-last-seen="${esc(u.last_seen_at || '')}">${memberActivityMarkup(u.last_seen_at, presenceAvailable)}</td>
    <td><select class="input" data-member-role="${esc(u.id)}"><option value="bearbeiter" ${u.role === 'bearbeiter' ? 'selected' : ''}>Bearbeiter</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option></select></td>
    <td class="admin-actions"><button type="button" class="btn btn-small" data-member-save="${esc(u.id)}">Rolle speichern</button><button type="button" class="btn btn-small btn-danger" data-member-remove="${esc(u.id)}">Zugang entziehen</button></td>
  </tr>`).join('');
  const auditEntities = [...new Set(audit.map((entry) => entry.entity_type).filter(Boolean))].sort();
  const auditActions = [...new Set(audit.map((entry) => entry.action).filter(Boolean))].sort();
  const auditUsers = [...new Set(audit.map((entry) => entry.actor_email).filter(Boolean))].sort();
  const auditEntityLabel = (value) => ({
    annual_event: 'Kalenderereignis', annual_event_email: 'Ereignis-Mail', booking_email: 'Buchungs-E-Mail'
  })[value] || value;
  const auditActionLabel = (value) => ({
    created: 'Erstellt', updated: 'Ge\u00e4ndert', deleted: 'Gel\u00f6scht',
    mail_sending: 'Versand gestartet', mail_sent: 'Versand erfolgreich', mail_failed: 'Versand fehlgeschlagen', mail_skipped: 'Versand \u00fcbersprungen'
  })[value] || value;
  const auditMailKindLabel = (value) => ({
    confirmation: 'Buchungsbestätigung', changed: 'Änderungsmitteilung', cancelled: 'Absage', reminder: 'Erinnerung'
  })[value] || value || 'Buchungs-E-Mail';
  const auditResourceIds = (...snapshots) => [...new Set(snapshots.flatMap((snapshot) => {
    if (!snapshot) return [];
    const ids = Array.isArray(snapshot.resource_ids) ? snapshot.resource_ids : snapshot.resource_ids ? [snapshot.resource_ids] : [];
    return [...ids, ...(snapshot.resource_id ? [snapshot.resource_id] : [])].filter(Boolean).map(String);
  }))];
  const auditDateValue = (snapshot) => snapshot?.starts_at || snapshot?.event_date || snapshot?.starts_on || snapshot?.date || null;
  const parseAuditDate = (value) => {
    if (!value) return null;
    const raw = String(value);
    const dayOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const date = dayOnly
      ? new Date(Number(dayOnly[1]), Number(dayOnly[2]) - 1, Number(dayOnly[3]))
      : new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  };
  const formatAuditDate = (value) => {
    const date = parseAuditDate(value);
    if (!date) return '';
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
    const day = date.toLocaleDateString('de-DE', { dateStyle: 'medium' });
    return dayOnly ? day : `${day}, ${date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
  };
  const formatAuditSnapshotDate = (snapshot) => {
    if (!snapshot) return '';
    const startValue = auditDateValue(snapshot);
    if (startValue) {
      const startLabel = formatAuditDate(startValue);
      const endValue = snapshot.event_end_date || snapshot.ends_at || snapshot.ends_on || null;
      if (endValue && String(endValue).slice(0, 10) !== String(startValue).slice(0, 10)) {
        const endLabel = formatAuditDate(endValue);
        return endLabel ? `${startLabel}–${endLabel}` : startLabel;
      }
      return startLabel;
    }
    const month = Number(snapshot.event_month);
    const day = Number(snapshot.event_day);
    if (!month || month > 12 || !day || day > 31) return '';
    const endMonth = Number(snapshot.event_end_month || month);
    const endDay = Number(snapshot.event_end_day || day);
    const formatDay = (value, monthValue) => `${String(value).padStart(2, '0')}.${String(monthValue).padStart(2, '0')}.`;
    const startLabel = formatDay(day, month);
    const endLabel = formatDay(endDay, endMonth);
    const rangeLabel = startLabel === endLabel ? startLabel : `${startLabel}–${endLabel}`;
    return snapshot.recurrence === 'annual' ? `${rangeLabel} (jährlich)` : rangeLabel;
  };
  const auditDateKey = (value) => {
    const date = parseAuditDate(value);
    if (!date) return null;
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const auditRows = audit.map((entry) => {
    const before = entry.before_data || null;
    const after = entry.after_data || null;
    const snapshot = after || before || {};
    const auditEventId = String(entry.entity_id || after?.id || before?.id || '');
    const annualEvent = entry.entity_type === 'annual_event' ? annualEventsById.get(auditEventId) || null : null;
    const ids = auditResourceIds(before, after, annualEvent);
    const resourceNames = ids.map((id) => S.allResources.find((r) => r.id === id)?.name || id);
    const savedResourceNames = [...new Set([before, after, annualEvent].flatMap((data) => Array.isArray(data?.resource_names) ? data.resource_names : []))];
    const calendarLabel = resourceNames.join(', ') || savedResourceNames.join(', ') || snapshot.resource_name || (entry.entity_type === 'annual_event' ? 'Ereigniskalender' : '—');
    const isEmailDelivery = entry.entity_type === 'annual_event_email';
    const isBookingEmailDelivery = entry.entity_type === 'booking_email';
    const label = isEmailDelivery ? (snapshot.event_title || 'Ereignis-Mail') : isBookingEmailDelivery ? (snapshot.title || 'Buchungs-E-Mail') : entry.entity_type === 'annual_event' ? (snapshot.title || annualEvent?.title || 'Kalenderereignis') : entry.entity_type === 'booking' ? (snapshot.title || 'Termin') : entry.entity_type === 'site_configuration' ? 'Konfiguration' : entry.entity_type === 'public_site_content' ? 'Besucher-/Rechtstext' : entry.entity_type === 'event_documents' ? (snapshot.title || snapshot.file_name || 'Dokument') : entry.entity_type || 'Eintrag';
    const actionLabel = auditActionLabel(entry.action);
    const statusLabel = ({ sending: 'Wird versendet', sent: 'Versendet', failed: 'Fehlgeschlagen', skipped: '\u00dcbersprungen' })[snapshot.status] || snapshot.status || '';
    const subLabel = isEmailDelivery
      ? `${snapshot.recipient ? `Empfaenger: ${snapshot.recipient}` : 'Kein Empfaenger'}${statusLabel ? ` · Status: ${statusLabel}` : ''}`
      : isBookingEmailDelivery
        ? `Typ: ${auditMailKindLabel(snapshot.kind)}${snapshot.recipient ? ` · Empfänger: ${snapshot.recipient}` : ''}${statusLabel ? ` · Status: ${statusLabel}` : ''}`
        : '';
    const beforeDate = auditDateValue(before);
    const afterDate = auditDateValue(after);
    const beforeDateLabel = formatAuditSnapshotDate(before) || formatAuditSnapshotDate(annualEvent);
    const afterDateLabel = formatAuditSnapshotDate(after) || formatAuditSnapshotDate(annualEvent);
    const dateLabel = beforeDateLabel && afterDateLabel && beforeDateLabel !== afterDateLabel
      ? `${beforeDateLabel} → ${afterDateLabel}`
      : afterDateLabel || beforeDateLabel || '—';
    const destination = entry.action === 'deleted' ? (before || after) : (after || before);
    const destinationIds = auditResourceIds(destination);
    const destinationDate = auditDateValue(destination);
    const destinationResource = destinationIds.length === 1
      ? S.resources.find((resource) => resource.id === destinationIds[0])
      : null;
    const dateKey = auditDateKey(destinationDate);
    const jumpRoute = entry.entity_type === 'booking' && destinationResource?.slug && dateKey
      ? `/raeume/${encodeURIComponent(destinationResource.slug)}?date=${dateKey}&view=week`
      : null;
    const jumpHref = jumpRoute ? `${BASE}${jumpRoute}` : null;
    const jumpLink = jumpRoute
      ? `<a class="audit-calendar-jump" href="${esc(jumpHref)}" data-link="${esc(jumpRoute)}">Kalenderwoche öffnen</a>`
      : '';
    const annualEventLinkId = entry.entity_type === 'annual_event'
      ? String(entry.entity_id || after?.id || before?.id || annualEvent?.id || '')
      : '';
    const annualEventRoute = entry.entity_type === 'annual_event'
      ? entry.action === 'deleted' || !annualEventLinkId ? '/ereignisse' : `/ereignisse?event=${encodeURIComponent(annualEventLinkId)}`
      : null;
    const annualEventLink = annualEventRoute
      ? `<a class="audit-calendar-jump" href="${esc(`${BASE}${annualEventRoute}`)}" data-link="${esc(annualEventRoute)}">${entry.action === 'deleted' || !annualEventLinkId ? 'Ereigniskalender öffnen' : 'Ereignis bearbeiten'}</a>`
      : '';
    const detail = JSON.stringify({ vorher: entry.before_data, nachher: entry.after_data }, null, 2);
    return `<tr data-audit-row data-action="${esc(entry.action)}" data-entity="${esc(entry.entity_type)}" data-user="${esc(entry.actor_email || '')}" data-date="${esc(entry.occurred_at)}" data-resources="${esc(ids.join(','))}"><td>${esc(new Date(entry.occurred_at).toLocaleString('de-DE'))}</td><td>${esc(entry.actor_email || 'System')}</td><td>${esc(actionLabel)} · ${esc(auditEntityLabel(entry.entity_type))}</td><td>${esc(calendarLabel)}</td><td><span>${esc(dateLabel)}</span>${jumpLink}</td><td>${esc(label)}${annualEventLink ? `<br>${annualEventLink}` : ''}${subLabel ? `<br><span class="muted">${esc(subLabel)}</span>` : ''}</td><td><details><summary>Details</summary><pre class="audit-json">${esc(detail)}</pre></details></td></tr>`;
  }).join('');

  let content = '';
  if (section === 'overview') {
    const cards = adminMenu.filter((item) => item.enabled).map((item) => `<a class="admin-subpage-card" href="${sectionUrl(item.id)}" data-link="/admin?section=${encodeURIComponent(item.id)}"><h2>${esc(item.label)}</h2><span>Öffnen →</span></a>`).join('');
    content = `<section class="admin-subpage-grid">${cards}</section>`;
  } else if (section === 'resources') {
    content = `<section class="section admin-section"><h2>${esc(adminLabel('resources'))}</h2><form id="resource-form" class="form admin-resource-form">
      <div class="field"><label for="resource-name">Name</label><input id="resource-name" class="input" required maxlength="80"></div>
      <div class="field"><label for="resource-type">Typ</label><select id="resource-type" class="input"><option value="raum">Raum</option><option value="platz">Platz</option></select></div>
      <div class="field"><label for="resource-color">Farbe</label><input id="resource-color" type="color" class="input color-input" value="#1f5fa8"></div>
      <button type="submit" class="btn btn-primary">Hinzufügen</button><p class="msg" id="resource-msg" role="alert"></p></form>
      <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Dauerhafter Slug (Link)</th><th>Typ</th><th>Reihenfolge</th><th>Farbe</th><th>Status</th><th>Aktionen</th></tr></thead><tbody>${resourceRows || '<tr><td colspan="7">Keine Ressourcen vorhanden.</td></tr>'}</tbody></table></div>
      <p class="hint">Eine kleinere Reihenfolgenzahl erscheint weiter oben; die gespeicherte Reihenfolge gilt für alle. Deaktivierte Ressourcen verschwinden aus den Kalendern, ihre Buchungen bleiben erhalten. Endgültiges Löschen ist nur ohne aktuelle oder zukünftige Termine möglich; dabei werden alle vergangenen Buchungen gelöscht, Audit-Einträge bleiben erhalten.</p>
      <p class="hint">Der Name kann ohne Änderung des Links angepasst werden. Administratoren können auch den Slug bearbeiten. Eine Slug-Änderung ändert den Kalenderlink und bereits verteilte QR-Codes.</p></section>`;
  } else if (section === 'users') {
    content = `<section class="section admin-section"><h2>${esc(adminLabel('users'))}</h2><p class="hint">Neue Konten erhalten eine Einladung. Ein vorhandenes Supabase-Konto ohne Kalenderzugang wird wieder freigeschaltet.</p><form id="invite-form" class="form admin-invite-form">
      <div class="field"><label for="invite-email">E-Mail-Adresse</label><input id="invite-email" type="email" class="input" required autocomplete="email"></div>
      <div class="field"><label for="invite-role">Rolle</label><select id="invite-role" class="input"><option value="bearbeiter">Bearbeiter</option><option value="admin">Administrator</option></select></div>
      <button type="submit" class="btn btn-primary">Einladen / reaktivieren</button><p class="msg" id="invite-msg" role="alert"></p></form>
      <p class="hint presence-explanation" id="member-presence-note">Aktivitätsstatus: „Gerade aktiv“ bedeutet, dass in den letzten zwei Minuten ein Zeitstempel eingegangen ist. Er wird etwa jede Minute aktualisiert, solange die Kalenderseite angemeldet und sichtbar ist. Es werden ausschließlich Zeitstempel gespeichert – keine Klicks, Tastatureingaben oder Seiteninhalte.</p><p class="presence-refresh-status" id="member-presence-refresh-status" aria-live="polite"></p>
      <div class="table-wrap"><table class="table"><thead><tr><th>E-Mail</th><th>Status</th><th>Aktivität</th><th>Rolle</th><th>Aktionen</th></tr></thead><tbody>${userRows || '<tr><td colspan="5">Noch keine Mitglieder geladen.</td></tr>'}</tbody></table></div></section>`;
  } else if (section === 'audit') {
    content = `<section class="section admin-section"><h2>${esc(adminLabel('audit'))}</h2><p class="hint">Letzte 1000 Änderungen, unveränderlich protokolliert.</p>
      <div class="audit-filters"><label>Von <input class="input" id="audit-from" type="date"></label><label>Bis <input class="input" id="audit-to" type="date"></label><label>Aktion <select class="input" id="audit-action-filter"><option value="">Alle</option>${auditActions.map((a) => `<option value="${esc(a)}">${esc(auditActionLabel(a))}</option>`).join('')}</select></label><label>Bereich <select class="input" id="audit-entity-filter"><option value="">Alle</option>${auditEntities.map((v) => `<option value="${esc(v)}">${esc(auditEntityLabel(v))}</option>`).join('')}</select></label><label>Benutzer <select class="input" id="audit-user-filter"><option value="">Alle</option>${auditUsers.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</select></label><label>Raum/Platz <select class="input" id="audit-resource-filter"><option value="">Alle</option>${S.allResources.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select></label></div>
      <p id="audit-count" class="hint"></p><div class="table-wrap"><table class="table"><thead><tr><th>Zeitpunkt</th><th>Benutzer</th><th>Aktion</th><th>Kalender</th><th>Termin</th><th>Eintrag</th><th>Änderungen</th></tr></thead><tbody id="audit-results">${auditRows || '<tr><td colspan="7">Noch keine Protokolleinträge.</td></tr>'}</tbody></table></div></section>`;
  } else if (section === 'config') {
    const configLinks = configMenu.filter((item) => item.enabled).map((item) => `<a href="${configUrl(item.id)}" data-link="/admin?section=config&config=${encodeURIComponent(item.id)}" class="${configSection === item.id ? 'is-active' : ''}">${esc(item.label)}</a>`).join('');
    let docs = [], events = [];
    if (configSection === 'documents') {
      const [docsResult, eventsResult] = await Promise.allSettled([S.store.getEventDocuments({ activeOnly: false }), S.store.getAnnualEvents()]);
      if (docsResult.status === 'fulfilled') docs = docsResult.value || []; else failures.push('Dokumentenablage: ' + friendlyError(docsResult.reason));
      if (eventsResult.status === 'fulfilled') events = eventsResult.value || []; else failures.push('Ereignisse: ' + friendlyError(eventsResult.reason));
    }
    content = `<div class="admin-config-layout"><nav class="admin-config-nav" aria-label="Konfiguration">${configLinks}</nav><div class="admin-config-content" id="admin-config-content"></div></div>`;
    app.innerHTML = `<header class="page-head"><div><h1>Administration</h1><p class="muted">${esc(adminLabel('config'))}</p></div></header><nav class="admin-subnav" aria-label="Administrations-Unterseiten">${adminNav}</nav>${failuresHtml}<div id="admin-config-shell">${content}</div>`;
    const target = $('#admin-config-content');
    await mountConfiguration(target, {
      subpage: configSection, config, publicContent, documents: docs, events, store: S.store, setNotice,
      refresh: () => renderAdmin()
    });
    return;
  } else {
    content = '<section class="section"><p class="notice notice-warn">Diese Administrationsseite ist nicht verfügbar.</p></section>';
  }

  app.innerHTML = `<header class="page-head"><div><h1>Administration</h1><p class="muted">Verwaltung des Vereinskalenders.</p></div></header><nav class="admin-subnav" aria-label="Administrations-Unterseiten">${adminNav}</nav>${failuresHtml}${content}`;
  if (section === 'resources' || section === 'users') bindAdmin(resources);
  if (section === 'users') startAdminPresencePolling();
  else stopAdminPresencePolling();
  if (section === 'audit') bindAuditFilters();
}

function bindAuditFilters() {
  const table = $('#audit-results');
  if (!table) return;
  const rows = [...table.querySelectorAll('[data-audit-row]')];
  const inputs = ['audit-from', 'audit-to', 'audit-action-filter', 'audit-entity-filter', 'audit-user-filter', 'audit-resource-filter'].map((id) => $('#' + id));
  const update = () => {
    const from = $('#audit-from').value ? new Date($('#audit-from').value + 'T00:00:00') : null;
    const to = $('#audit-to').value ? new Date($('#audit-to').value + 'T23:59:59') : null;
    let count = 0;
    rows.forEach((row) => {
      const date = new Date(row.dataset.date);
      const resourceIds = row.dataset.resources.split(',').filter(Boolean);
      const visible = (!from || date >= from) && (!to || date <= to)
        && (!$('#audit-action-filter').value || row.dataset.action === $('#audit-action-filter').value)
        && (!$('#audit-entity-filter').value || row.dataset.entity === $('#audit-entity-filter').value)
        && (!$('#audit-user-filter').value || row.dataset.user === $('#audit-user-filter').value)
        && (!$('#audit-resource-filter').value || resourceIds.includes($('#audit-resource-filter').value));
      row.hidden = !visible;
      if (visible) count++;
    });
    $('#audit-count').textContent = `${count} von ${rows.length} Einträgen angezeigt.`;
  };
  inputs.forEach((input) => input?.addEventListener('change', update));
  update();
}

function slugifyResource(value) {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

function bindAdmin(resources) {
  const resourceForm = $('#resource-form');
  if (resourceForm) resourceForm.onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#resource-name').value.trim();
    if (!name) { $('#resource-msg').textContent = 'Bitte einen Namen eingeben.'; return; }
    const slugBase = slugifyResource(name) || 'ressource';
    const slug = `${slugBase}-${newUuid().slice(0, 6)}`;
    try {
      const nextOrder = Math.max(0, ...resources.map((r) => Number(r.sort_order) || 0)) + 1;
      await S.store.createResource({ name, slug, type: $('#resource-type').value, color: $('#resource-color').value, sort_order: nextOrder, is_active: true });
      await renderAdmin();
      setNotice('ok', `Ressource hinzugefügt. QR-Code und Plakat sind sofort verfügbar. Dauerhafter Slug: ${slug}.`);
    } catch (err) { $('#resource-msg').textContent = friendlyError(err); }
  };
  document.querySelectorAll('[data-resource-save]').forEach((button) => button.onclick = async () => {
    const id = button.dataset.resourceSave;
    try {
      const name = $(`[data-resource-name="${id}"]`).value.trim();
      const slug = $(`[data-resource-slug="${id}"]`).value.trim();
      const sort_order = Number($(`[data-resource-order="${id}"]`).value);
      const original = S.allResources.find((resource) => resource.id === id);
      if (!name) { setNotice('error', 'Der Ressourcenname darf nicht leer sein.'); return; }
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) {
        setNotice('error', 'Der Slug darf nur Kleinbuchstaben, Ziffern und einzelne Bindestriche enthalten; er darf nicht mit einem Bindestrich beginnen oder enden.');
        return;
      }
      if (!Number.isInteger(sort_order) || sort_order < 1) { setNotice('error', 'Die Reihenfolge muss eine positive ganze Zahl sein.'); return; }
      if (original && slug !== original.slug) {
        const oldLink = roomAbsoluteUrl(original.slug);
        const newLink = roomAbsoluteUrl(slug);
        const confirmed = window.confirm(`Slug wirklich ändern?\n\nBisheriger Link:\n${oldLink}\n\nNeuer Link:\n${newLink}\n\nBereits verteilte Links, Lesezeichen und gedruckte QR-Codes mit dem bisherigen Slug führen danach nicht mehr zu dieser Ressource. Ein neuer QR-Code wird automatisch erstellt. Fortfahren?`);
        if (!confirmed) return;
      }
      await S.store.updateResource(id, { name, slug, color: $(`[data-resource-color="${id}"]`).value, sort_order });
      await renderAdmin(); setNotice('ok', slug !== original?.slug ? 'Slug geändert. Verwende ab jetzt den neuen Link und erstelle neue QR-Plakate.' : 'Ressource wurde gespeichert.');
    } catch (err) {
      setNotice('error', err?.code === '23505' ? 'Dieser Slug ist bereits vergeben. Bitte einen anderen Slug wählen.' : friendlyError(err));
    }
  });
  document.querySelectorAll('[data-resource-archive]').forEach((button) => button.onclick = async () => {
    if (!confirm('Ressource deaktivieren? Bestehende Termine und Protokolle bleiben erhalten.')) return;
    try { await S.store.updateResource(button.dataset.resourceArchive, { is_active: false }); await renderAdmin(); setNotice('ok', 'Ressource wurde deaktiviert.'); }
    catch (err) { setNotice('error', friendlyError(err)); }
  });
  document.querySelectorAll('[data-resource-restore]').forEach((button) => button.onclick = async () => {
    try { await S.store.updateResource(button.dataset.resourceRestore, { is_active: true }); await renderAdmin(); setNotice('ok', 'Ressource wurde aktiviert.'); }
    catch (err) { setNotice('error', friendlyError(err)); }
  });
  document.querySelectorAll('[data-resource-delete]').forEach((button) => button.onclick = async () => {
    const name = button.dataset.resourceNameLabel || 'Diese Ressource';
    const warning = `${name} endgültig löschen? Das ist nur möglich, wenn keine aktuellen oder zukünftigen Termine mehr bestehen. Alle vergangenen Buchungen werden gelöscht; die Audit-Protokolle bleiben erhalten. Diese Aktion kann nicht rückgängig gemacht werden.`;
    if (!confirm(warning)) return;
    try { await S.store.deleteResource(button.dataset.resourceDelete); await renderAdmin(); setNotice('ok', 'Ressource und vergangene Buchungen wurden endgültig gelöscht.'); }
    catch (err) { setNotice('error', friendlyError(err)); }
  });
  const inviteForm = $('#invite-form');
  if (inviteForm) inviteForm.onsubmit = async (e) => {
    e.preventDefault();
    const msg = $('#invite-msg'); msg.textContent = '';
    try {
      const result = await S.store.inviteMember($('#invite-email').value.trim(), $('#invite-role').value);
      await renderAdmin();
      setNotice('ok', result?.restored
        ? 'Bestehendes Konto wurde für den Kalender freigeschaltet. Der Benutzer kann sich mit seiner vorhandenen E-Mail-Adresse anmelden.'
        : 'Einladung wurde versendet.');
    } catch (err) { msg.textContent = friendlyError(err); }
  };
  document.querySelectorAll('[data-member-save]').forEach((button) => button.onclick = async () => {
    const role = $(`[data-member-role="${button.dataset.memberSave}"]`).value;
    try { await S.store.setMemberRole(button.dataset.memberSave, role); await renderAdmin(); setNotice('ok', 'Rolle wurde gespeichert.'); }
    catch (err) { setNotice('error', friendlyError(err)); }
  });
  document.querySelectorAll('[data-member-remove]').forEach((button) => button.onclick = async () => {
    if (!confirm('Kalenderzugang entziehen? Das Supabase-Benutzerkonto bleibt bestehen und kann später wieder freigeschaltet werden.')) return;
    try { await S.store.removeMember(button.dataset.memberRemove); await renderAdmin(); setNotice('ok', 'Zugang wurde entzogen.'); }
    catch (err) { setNotice('error', friendlyError(err)); }
  });
}

// ---------- Hauptablauf ----------
function renderNotFound() {
  app.innerHTML = `<section class="hero"><h1>Seite nicht gefunden</h1><p>Der Raum oder die Seite existiert nicht.</p><p><a class="btn btn-primary" href="${HOME}" data-link="/">Zur Startseite</a></p></section>`;
}

async function render() {
  renderHeader();
  const route = parseRoute();
  syncPresenceHeartbeat();
  if (route.name !== 'admin' || route.section !== 'users') stopAdminPresencePolling();
  document.body.classList.toggle('combined-plan-active', route.name === 'combinedPlan');
  document.body.classList.toggle('booking-plan-active', route.name === 'plan');
  try {
    if (route.name === 'home') renderHome();
    else if (route.name === 'room') await renderRoom(route.res);
    else if (route.name === 'plan') await renderPlan();
    else if (route.name === 'combinedPlan') await renderCombinedPlan();
    else if (route.name === 'admin') await renderAdmin();
    else if (route.name === 'annualEvents') await renderAnnualEvents(app, S.store, setNotice);
    else if (route.name === 'mailComposer') await renderMailComposer(app, S.store, setNotice);
    else if (route.name === 'calendarSubscription') renderCalendarSubscription();
    else renderNotFound();
  } catch (err) {
    app.innerHTML = `<p class="notice notice-error">Die Daten konnten nicht geladen werden: ${esc(friendlyError(err))}</p>`;
  }
  renderNotice();
  document.title = (route.name === 'room' ? route.res.name + ' · ' : route.name === 'plan' ? 'Belegungsplan · ' : route.name === 'combinedPlan' ? 'Gesamtbelegungsplan · ' : route.name === 'admin' ? 'Administration · ' : route.name === 'annualEvents' ? 'Ereignisse · ' : route.name === 'mailComposer' ? 'E-Mail versenden · ' : route.name === 'calendarSubscription' ? 'Kalender abonnieren · ' : '') + S.seed.settings.vereins_name;
}

async function boot() {
  try {
    S.seed = await loadSeed();
    S.store = await createStore(S.seed);
    await S.store.init();
    syncPresenceHeartbeat();
    if (S.store.mode === 'supabase') {
      try { S.publicContent = await S.store.getPublicSiteContent(); } catch { S.publicContent = null; }
      S.resources = await S.store.getResources();
      S.allResources = S.resources;
      S.categories = await S.store.getCategories();
    } else {
      S.resources = S.store.resources;
      S.allResources = S.resources;
      S.categories = S.store.categories;
    }
    // Weiterleitung von 404.html (GitHub Pages) übernehmen
    const p = new URLSearchParams(location.search).get('p');
    if (p) history.replaceState(null, '', BASE + p);
    await render();
    if (S.store.authError) setNotice('error', S.store.authError);
    if (S.store.mode === 'supabase' && ['invite', 'recovery', 'signup'].includes(S.store.pendingAuthFlow) && S.store.session) {
      openPasswordDialog({ title: S.store.pendingAuthFlow === 'recovery' ? 'Neues Passwort festlegen' : 'Eigenes Passwort festlegen' });
    }
  } catch (err) {
    app.innerHTML = `<p class="notice notice-error">Die Anwendung konnte nicht gestartet werden: ${esc(err.message || err)}</p>`;
  }
}

boot();
