import { calendarColorsForResources, calendarColorStyles } from './calendar-colors.js';
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const MAX_BYTES = 5 * 1024 * 1024;
const BUCKET = 'annual-event-files';
let monthCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let annualView = 'month';
let currentEvents = [];
let rerenderPage = null;
let siteConfiguration = null;
let eventDocuments = [];
let eventResources = [];
let eventCategories = [];

function safeHtml(input) {
  const parsed = new DOMParser().parseFromString(`<div>${input || ''}</div>`, 'text/html');
  const allowed = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'H2', 'H3', 'A', 'IMG', 'BLOCKQUOTE']);
  const walk = (node) => {
    const out = document.createDocumentFragment();
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) { out.append(document.createTextNode(child.textContent)); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (!allowed.has(child.tagName)) { out.append(...walk(child).childNodes); continue; }
      const el = document.createElement(child.tagName.toLowerCase());
      if (child.tagName === 'A') {
        const href = child.getAttribute('href') || '';
        if (/^(https?:|mailto:)/i.test(href)) { el.setAttribute('href', href); el.setAttribute('rel', 'noopener noreferrer'); }
      }
      if (child.tagName === 'IMG') {
        const cid = child.getAttribute('data-inline-cid');
        if (!cid) continue;
        el.setAttribute('src', `cid:${cid}`);
        el.setAttribute('alt', child.getAttribute('alt') || 'Eingebettetes Bild');
        el.setAttribute('data-inline-cid', cid);
      } else el.append(...walk(child).childNodes);
      out.append(el);
    }
    return out;
  };
  const holder = document.createElement('div');
  holder.append(...walk(parsed.body.firstElementChild).childNodes);
  return holder.innerHTML;
}

function htmlTextForCompare(source) {
  const parsed = new DOMParser().parseFromString(`<div>${source || ''}</div>`, 'text/html');
  return (parsed.body.firstElementChild?.textContent || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('de-DE');
}
function bodyIncludesSignature(bodyHtml, signatureHtml) {
  const signatureText = htmlTextForCompare(signatureHtml);
  return Boolean(signatureText && htmlTextForCompare(bodyHtml).endsWith(signatureText));
}
function fileTotal(assets) { return assets.reduce((sum, asset) => sum + Number(asset.size || 0), 0); }
function monthName(date) { return date.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }); }
function eventCalendarStyle(event) {
  const colors = calendarColorsForResources(event?.resource_ids, eventResources);
  if (!colors.length) return '';
  const style = calendarColorStyles(colors);
  return `style="--annual-event-color:${style.border};--annual-event-background:${style.background}"`;
}

export function endDateAfterStartChange(previousStart, nextStart, currentEnd, recurrence) {
  const dayKey = (value) => recurrence === 'annual' ? String(value || '').slice(5) : String(value || '');
  return dayKey(currentEnd) === dayKey(previousStart) ? nextStart : currentEnd;
}

function eventLabel(event) {
  const format = (date) => `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}`;
  if (event.email_on_date === true) {
    const date = `${String(event.event_day).padStart(2, '0')}.${String(event.event_month).padStart(2, '0')}.`;
    return `${date} · jährliche Erinnerung · ${event.title}`;
  }
  if (event.recurrence === 'once' && event.event_date) {
    const start = new Date(`${event.event_date}T00:00:00`);
    const end = new Date(`${event.event_end_date || event.event_date}T00:00:00`);
    const span = event.event_end_date && event.event_end_date !== event.event_date ? `${format(start)}–${format(end)}` : format(start);
    return `${span} · einmalig · ${event.title}`;
  }
  const start = `${String(event.event_day).padStart(2, '0')}.${String(event.event_month).padStart(2, '0')}.`;
  const end = `${String(event.event_end_day || event.event_day).padStart(2, '0')}.${String(event.event_end_month || event.event_month).padStart(2, '0')}.`;
  return `${start}${start === end ? '' : `–${end}`} · jährlich · ${event.title}`;
}

export function annualOccurrenceRange(event, startYear) {
  if (event.recurrence === 'once') {
    return event.event_date ? { start: event.event_date, end: event.event_end_date || event.event_date } : null;
  }
  const startMonth = Number(event.event_month), startDay = Number(event.event_day);
  const endMonth = Number(event.event_end_month || startMonth), endDay = Number(event.event_end_day || startDay);
  const make = (year, month, day) => {
    const d = new Date(year, month - 1, day);
    return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day
      ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null;
  };
  const start = make(startYear, startMonth, startDay);
  const wraps = endMonth < startMonth || (endMonth === startMonth && endDay < startDay);
  const end = make(startYear + (wraps ? 1 : 0), endMonth, endDay);
  return start && end && end >= start ? { start, end } : null;
}

function eventDateFromLog(row, fallback = null) {
  if (row.event_date) {
    const startDate = String(row.event_date).slice(0, 10);
    let endDate = row.event_end_date ? String(row.event_end_date).slice(0, 10) : fallback?.event_end_date || startDate;
    if (!row.event_end_date && row.recurrence === 'annual' && fallback?.event_end_month && fallback?.event_end_day) {
      const [year, month, day] = startDate.split('-').map(Number);
      const endMonth = Number(fallback.event_end_month), endDay = Number(fallback.event_end_day);
      const wraps = endMonth < month || (endMonth === month && endDay < day);
      const endYear = year + (wraps ? 1 : 0);
      const candidate = new Date(endYear, endMonth - 1, endDay);
      if (candidate.getFullYear() === endYear && candidate.getMonth() === endMonth - 1 && candidate.getDate() === endDay) {
        endDate = `${endYear}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
      }
    }
    const format = (value) => { const [year, month, day] = value.split('-'); return `${day}.${month}.${year}`; };
    return endDate === startDate ? format(startDate) : `${format(startDate)}–${format(endDate)}`;
  }
  const month = Number(row.event_month ?? fallback?.event_month);
  const day = Number(row.event_day ?? fallback?.event_day);
  const endMonth = Number(row.event_end_month ?? fallback?.event_end_month ?? month);
  const endDay = Number(row.event_end_day ?? fallback?.event_end_day ?? day);
  if (!month || !day) return 'Datum nicht erfasst';
  const start = `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.`;
  const end = `${String(endDay).padStart(2, '0')}.${String(endMonth).padStart(2, '0')}.`;
  return `${start}${start === end ? '' : `–${end}`} (jährlich)`;
}

function eventLogHtml(rows, fallbackEvent = null) {
  if (!rows.length) return 'Noch keine Versandversuche protokolliert.';
  return `<ul>${rows.map((row) => {
    const title = row.event_title || fallbackEvent?.title || 'Ereignis';
    const kind = row.kind === 'test' ? 'Testmail' : row.kind === 'confirmation' ? 'Buchungsbestätigung' : row.kind === 'changed' ? 'Änderungsmitteilung' : row.kind === 'cancelled' ? 'Absage' : row.kind === 'individual' ? 'Individuelle Nachricht' : row.kind === 'annual' ? (row.recurrence === 'once' ? 'Einmalige Erinnerung' : `Jahres-Erinnerung ${esc(row.occurrence_year || '')}`) : row.recurrence === 'once' ? 'Einmaliges Ereignis' : `Jahresmail ${esc(row.occurrence_year || '')}`;
    const status = row.status === 'sent' ? 'Vom SMTP-Server angenommen' : row.status === 'failed' ? 'Fehler' : row.status === 'sending' ? 'Wird verarbeitet' : row.status === 'skipped' ? 'Übersprungen' : 'Ausstehend';
    return `<li><strong>${esc(title)}</strong> · Ereignisdatum ${esc(eventDateFromLog(row, fallbackEvent))}<br>${kind} · ${esc(row.recipient)} · ${status}${row.log_time ? ` · ${esc(new Date(row.log_time).toLocaleString('de-DE'))}` : ''}${row.error ? `<br><span class="notice-error">${esc(row.error)}</span>` : ''}</li>`;
  }).join('')}</ul>`;
}

export async function renderAnnualEvents(app, store, setNotice) {
  if (store.mode !== 'supabase' || !store.isEditor()) {
    app.innerHTML = '<section class="section"><h1>Ereignisse</h1><p class="notice notice-error">Dieser Bereich ist nur für angemeldete Bearbeiter und Administratoren verfügbar.</p></section>';
    return;
  }
  const requestedEventId = new URLSearchParams(location.search).get('event');
  currentEvents = await store.getAnnualEvents();
  try { siteConfiguration = await store.getSiteConfiguration(); } catch { siteConfiguration = null; }
  try { eventDocuments = await store.getEventDocuments({ activeOnly: false }); } catch { eventDocuments = []; }
  try {
    [eventResources, eventCategories] = await Promise.all([store.getResources(), store.getCategories()]);
  } catch {
    eventResources = [];
    eventCategories = [];
  }
  rerenderPage = () => renderAnnualEvents(app, store, setNotice);
  drawCalendar(app, store, setNotice);
  if (requestedEventId) {
    const url = new URL(location.href);
    url.searchParams.delete('event');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
    const requestedEvent = currentEvents.find((event) => String(event.id) === requestedEventId);
    if (requestedEvent) openEventForm(app, store, setNotice, requestedEvent);
    else setNotice('error', 'Dieses Ereignis ist nicht mehr im Ereigniskalender vorhanden.');
  }
}

function bindAnnualDateButtons(app, store, setNotice) {
  app.querySelectorAll('[data-annual-date]').forEach((button) => {
    button.onclick = () => {
      const [year, month, day] = button.dataset.annualDate.split('-').map(Number);
      monthCursor = new Date(year, month - 1, day);
      annualView = 'day';
      drawCalendar(app, store, setNotice);
    };
  });
}

// On mobile the create controls fold away, just like the Gesamtplan actions.
function annualHeader() {
  return `<section class="hero annual-hero"><div><p class="crumbs">Verwaltung</p><h1>Ereignisse</h1><p>Einmalige und jährlich wiederkehrende Ereignisse mit automatischen E-Mail-Erinnerungen.</p></div>
    <button type="button" class="btn btn-primary mobile-disclosure-toggle annual-create-toggle" id="annual-create-toggle" aria-label="Ereignis oder Erinnerung anlegen" aria-controls="annual-create-actions" aria-expanded="false" title="Ereignis oder Erinnerung anlegen"><span aria-hidden="true">+</span></button>
    <div id="annual-create-actions" class="annual-hero-actions mobile-disclosure"><button type="button" class="btn" id="annual-reminder-new">Erinnerung anlegen</button><button type="button" class="btn btn-primary" id="annual-new">Ereignis anlegen</button></div></section>`;
}
function bindAnnualCreateMenu(app) {
  const button = app.querySelector('#annual-create-toggle');
  const panel = app.querySelector('#annual-create-actions');
  button.onclick = () => {
    const open = panel.classList.toggle('is-mobile-open');
    button.setAttribute('aria-expanded', String(open));
  };
}

function drawAnnualRangeView(app, store, setNotice) {
  const base = new Date(monthCursor);
  const start = annualView === 'day' ? base : new Date(base.getFullYear(), base.getMonth(), base.getDate() - ((base.getDay() + 6) % 7));
  const days = annualView === 'day' ? [start] : Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const keys = days.map((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const visible = currentEvents.map((event) => {
    const years = event.recurrence === 'once' ? [start.getFullYear()] : [start.getFullYear() - 1, start.getFullYear()];
    const range = years.map((year) => annualOccurrenceRange(event, year)).find((r) => r && r.start <= keys[keys.length - 1] && r.end >= keys[0]);
    return range ? { event, range } : null;
  }).filter(Boolean);
  const cells = days.map((day, i) => {
    const isToday = keys[i] === todayKey;
    return `<div class="annual-day ${isToday ? 'is-today' : ''}" data-date="${keys[i]}"><button type="button" class="annual-day-number annual-date-button" data-annual-date="${keys[i]}" aria-label="${esc(day.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} in Tagesansicht öffnen">${day.getDate()}.${day.getMonth() + 1}.</button>${visible.filter(({ range }) => range.start <= keys[i] && range.end >= keys[i]).map(({ event }) => `<button class="annual-event-chip" type="button" ${eventCalendarStyle(event)} data-edit-event="${esc(event.id)}">${esc(event.email_on_date ? `Erinnerung: ${event.title}` : event.title)}</button>`).join('')}</div>`;
  }).join('');
  const title = annualView === 'day' ? start.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }) : `${days[0].toLocaleDateString('de-DE')} – ${days[6].toLocaleDateString('de-DE')}`;
  const inputDate = `${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, '0')}-${String(monthCursor.getDate()).padStart(2, '0')}`;
  app.innerHTML = `${annualHeader()}<section class="section annual-section"><div class="annual-toolbar"><button type="button" class="btn" id="annual-prev" aria-label="Zurück">‹</button><button type="button" class="btn btn-small" id="annual-today">Heute</button><button type="button" class="btn" id="annual-next" aria-label="Weiter">›</button><h2>${esc(title)}</h2><label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="annual-date" class="input" value="${inputDate}"></label><div class="btn-group" role="group" aria-label="Ansicht">${['day','week','month'].map((v) => `<button type="button" class="btn ${annualView === v ? 'btn-active' : ''}" data-annual-view="${v}" aria-pressed="${annualView === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}</div></div>${annualView === 'week' ? '<p class="annual-scroll-hint">Kalender seitlich wischen, um alle Tage zu sehen.</p>' : ''}<div class="annual-calendar-viewport" role="region" tabindex="0" aria-label="Ereigniskalender, bei Bedarf seitlich scrollen"><div class="annual-calendar annual-range-calendar ${annualView === 'week' ? 'annual-week-range' : 'annual-day-range'}" style="--annual-cols:${days.length}" role="grid">${days.map((day, i) => `<div class="annual-weekday ${keys[i] === todayKey ? 'is-today' : ''}">${day.toLocaleDateString('de-DE', { weekday: 'short' })}</div>`).join('')}${cells}</div></div><h2 class="annual-list-heading">Ereignisse im gewählten Zeitraum</h2>${visible.length ? `<ul class="annual-event-list">${visible.map(({ event }) => `<li><button type="button" class="link-btn" data-edit-event="${esc(event.id)}">${esc(eventLabel(event))}</button><span>${event.recipients.length} Empfänger · ${event.active ? 'aktiv' : 'pausiert'}</span></li>`).join('')}</ul>` : '<p class="empty">Keine Ereignisse im gewählten Zeitraum.</p>'}</section><section class="section annual-error-panel"><div class="annual-error-head"><div><h2>Fehlerprotokoll</h2><p class="hint">Hier stehen SMTP-Ablehnungen und Fehler bei Test-, Lifecycle- und Erinnerungsmails.</p></div><button class="btn btn-small" id="annual-errors-refresh" type="button">Aktualisieren</button></div><div id="annual-errors-list"><p class="muted">Fehlerprotokoll wird geladen …</p></div></section>`;
  bindAnnualCreateMenu(app);
  app.querySelector('#annual-prev').onclick = () => { monthCursor.setDate(monthCursor.getDate() - (annualView === 'day' ? 1 : 7)); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-next').onclick = () => { monthCursor.setDate(monthCursor.getDate() + (annualView === 'day' ? 1 : 7)); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-today').onclick = () => { monthCursor = new Date(); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-date').onchange = (e) => { if (!e.target.value) return; monthCursor = new Date(`${e.target.value}T00:00:00`); drawCalendar(app, store, setNotice); };
  app.querySelectorAll('[data-annual-view]').forEach((b) => b.onclick = () => { annualView = b.dataset.annualView; if (annualView === 'month') monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1); drawCalendar(app, store, setNotice); });
  bindAnnualDateButtons(app, store, setNotice);
  app.querySelector('#annual-reminder-new').onclick = () => annualView === 'day'
    ? openEventForm(app, store, setNotice, null, { month: monthCursor.getMonth() + 1, day: monthCursor.getDate() }, true)
    : openEventForm(app, store, setNotice, null, null, true);
  app.querySelector('#annual-new').onclick = () => openEventForm(app, store, setNotice, null,
    annualView === 'day' ? { month: monthCursor.getMonth() + 1, day: monthCursor.getDate() } : null);
  app.querySelectorAll('[data-edit-event]').forEach((b) => b.onclick = () => openEventForm(app, store, setNotice, currentEvents.find((e) => e.id === b.dataset.editEvent)));
  app.querySelector('#annual-errors-refresh').onclick = () => loadErrorLog(app, store); loadErrorLog(app, store);
}

function drawCalendar(app, store, setNotice) {
  if (annualView !== 'month') return drawAnnualRangeView(app, store, setNotice);
  const firstDay = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1);
  const lastDay = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0);
  const monthStartStr = `${firstDay.getFullYear()}-${String(firstDay.getMonth() + 1).padStart(2, '0')}-01`;
  const monthEndStr = `${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, '0')}-${String(lastDay.getDate()).padStart(2, '0')}`;
  const monthEvents = currentEvents.map((event) => {
    const years = event.recurrence === 'once' ? [monthCursor.getFullYear()] : [monthCursor.getFullYear() - 1, monthCursor.getFullYear()];
    const range = years.map((year) => annualOccurrenceRange(event, year)).find((candidate) => candidate && candidate.start <= monthEndStr && candidate.end >= monthStartStr);
    return range ? { event, range } : null;
  }).filter(Boolean).sort((a, b) => a.range.start.localeCompare(b.range.start));
  const startOffset = (firstDay.getDay() + 6) % 7;
  const days = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0).getDate();
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const cells = [];
  for (let i = 0; i < startOffset; i++) cells.push('<div class="annual-day annual-day-empty" aria-hidden="true"></div>');
  for (let day = 1; day <= days; day++) {
    const dateStr = `${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const events = monthEvents.filter(({ range }) => range.start <= dateStr && range.end >= dateStr);
    const isToday = dateStr === todayKey;
    cells.push(`<div class="annual-day ${isToday ? 'is-today' : ''}" data-month="${monthCursor.getMonth() + 1}" data-day="${day}"><button type="button" class="annual-day-number annual-date-button" data-annual-date="${dateStr}" aria-label="${day}.${monthCursor.getMonth() + 1}.${monthCursor.getFullYear()} in Tagesansicht öffnen">${day}</button>${events.map(({ event }) => `<button class="annual-event-chip" type="button" ${eventCalendarStyle(event)} data-edit-event="${esc(event.id)}">${esc(event.email_on_date ? `Erinnerung: ${event.title}` : event.title)}</button>`).join('')}</div>`);
  }
  app.innerHTML = `
    ${annualHeader()}
    <section class="section annual-section">
      <div class="annual-toolbar"><button type="button" class="btn" id="annual-prev" aria-label="Zurück">‹</button><button type="button" class="btn btn-small" id="annual-today">Heute</button><button type="button" class="btn" id="annual-next" aria-label="Weiter">›</button><h2>${esc(monthName(monthCursor))}</h2><label class="date-pick"><span class="sr-only">Datum wählen</span><input type="date" id="annual-date" class="input" value="${monthCursor.getFullYear()}-${String(monthCursor.getMonth() + 1).padStart(2, '0')}-01"></label><div class="btn-group" role="group" aria-label="Ansicht">${['day', 'week', 'month'].map((v) => `<button type="button" class="btn ${annualView === v ? 'btn-active' : ''}" data-annual-view="${v}" aria-pressed="${annualView === v}">${{day:'Tag',week:'Woche',month:'Monat'}[v]}</button>`).join('')}</div></div>
      <p class="hint">Datum auswählen für die Tagesansicht. Doppelklick oder Rechtsklick auf ein freies Datumsfeld legt dort ein Ereignis an.</p>
      <p class="annual-scroll-hint">Kalender seitlich wischen, um alle Tage zu sehen.</p>
      <div class="annual-calendar-viewport" role="region" tabindex="0" aria-label="Ereigniskalender, bei Bedarf seitlich scrollen"><div class="annual-calendar" role="grid" aria-label="Kalender für ${esc(monthName(monthCursor))}">
        ${['Mo','Di','Mi','Do','Fr','Sa','So'].map((day) => `<div class="annual-weekday" role="columnheader">${day}</div>`).join('')}
        ${cells.join('')}
      </div></div>
      <h2 class="annual-list-heading">Ereignisse im ${esc(monthName(monthCursor))}</h2>
      ${monthEvents.length ? `<ul class="annual-event-list">${monthEvents.map(({ event }) => `<li><button type="button" class="link-btn" data-edit-event="${esc(event.id)}">${esc(eventLabel(event))}</button><span>${event.recipients.length} Empfänger · ${event.active ? 'aktiv' : 'pausiert'}</span></li>`).join('')}</ul>` : '<p class="empty">Keine Ereignisse in diesem Monat.</p>'}
    </section>
    <section class="section annual-error-panel" aria-labelledby="annual-errors-title">
      <div class="annual-error-head"><div><h2 id="annual-errors-title">Fehlerprotokoll</h2><p class="hint">Hier stehen SMTP-Ablehnungen und Fehler bei Test-, Lifecycle- und Erinnerungsmails.</p></div><button class="btn btn-small" id="annual-errors-refresh" type="button">Aktualisieren</button></div>
      <div id="annual-errors-list" aria-live="polite"><p class="muted">Fehlerprotokoll wird geladen …</p></div>
    </section>`;
  bindAnnualCreateMenu(app);
  app.querySelector('#annual-prev').onclick = () => { monthCursor.setMonth(monthCursor.getMonth() - 1); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-next').onclick = () => { monthCursor.setMonth(monthCursor.getMonth() + 1); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-today').onclick = () => { monthCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1); drawCalendar(app, store, setNotice); };
  app.querySelector('#annual-date').onchange = (e) => { if (!e.target.value) return; const d = new Date(`${e.target.value}T00:00:00`); monthCursor = new Date(d.getFullYear(), d.getMonth(), 1); drawCalendar(app, store, setNotice); };
  bindAnnualDateButtons(app, store, setNotice);
  app.querySelector('#annual-reminder-new').onclick = () => annualView === 'day'
    ? openEventForm(app, store, setNotice, null, { month: monthCursor.getMonth() + 1, day: monthCursor.getDate() }, true)
    : openEventForm(app, store, setNotice, null, null, true);
  app.querySelector('#annual-new').onclick = () => openEventForm(app, store, setNotice, null,
    annualView === 'day' ? { month: monthCursor.getMonth() + 1, day: monthCursor.getDate() } : null);
  app.querySelectorAll('[data-edit-event]').forEach((button) => button.onclick = () => openEventForm(app, store, setNotice, currentEvents.find((event) => event.id === button.dataset.editEvent)));
  app.querySelector('#annual-errors-refresh').onclick = () => loadErrorLog(app, store);
  app.querySelectorAll('[data-annual-view]').forEach((b) => b.onclick = () => { annualView = b.dataset.annualView; if (annualView === 'month') monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1); drawCalendar(app, store, setNotice); });
  loadErrorLog(app, store);
  const calendar = app.querySelector('.annual-calendar');
  const createFromCell = (event) => {
    if (event.target.closest('[data-edit-event], [data-annual-date]')) return;
    const cell = event.target.closest('.annual-day[data-month][data-day]');
    if (!cell) return;
    event.preventDefault();
    openEventForm(app, store, setNotice, null, { month: Number(cell.dataset.month), day: Number(cell.dataset.day) });
  };
  calendar.addEventListener('dblclick', createFromCell);
  calendar.addEventListener('contextmenu', createFromCell);
}

async function loadErrorLog(app, store) {
  const container = app.querySelector('#annual-errors-list');
  if (!container) return;
  container.innerHTML = '<p class="muted">Fehlerprotokoll wird geladen …</p>';
  try {
    const rows = await store.getAnnualEmailErrors();
    if (!container.isConnected) return;
    if (!rows.length) { container.innerHTML = '<p class="empty">Keine Versandfehler protokolliert.</p>'; return; }
    container.innerHTML = `<ul class="annual-error-list">${rows.map((row) => {
      const event = currentEvents.find((item) => item.id === row.event_id);
      const title = row.event_title || event?.title || 'Ereignis';
      const when = row.updated_at ? new Date(row.updated_at).toLocaleString('de-DE') : '';
      return `<li><div><strong>${esc(title)} · Ereignisdatum ${esc(eventDateFromLog(row, event))}</strong><span>${row.kind === 'test' ? 'Testmail' : row.kind === 'confirmation' ? 'Buchungsbestätigung' : row.kind === 'changed' ? 'Änderungsmitteilung' : row.kind === 'cancelled' ? 'Absage' : row.kind === 'individual' ? 'Individuelle Nachricht' : row.kind === 'annual' ? (row.recurrence === 'once' ? 'Einmalige Erinnerung' : `Jahres-Erinnerung ${esc(row.occurrence_year || '')}`) : row.recurrence === 'once' ? 'Einmaliges Ereignis' : `Jahresmail ${esc(row.occurrence_year || '')}`} · ${esc(row.recipient)}${when ? ` · Fehlerzeitpunkt ${esc(when)}` : ''}</span></div><p class="notice notice-error">${esc(row.error || 'Unbekannter Versandfehler')}</p></li>`;
    }).join('')}</ul>`;
  } catch (error) {
    if (container.isConnected) container.innerHTML = `<p class="notice notice-error">Fehlerprotokoll konnte nicht geladen werden: ${esc(error.message || 'Unbekannter Fehler')}</p>`;
  }
}

function openEventForm(app, store, setNotice, event, initialDate = null, reminderMode = event?.email_on_date === true) {
  const id = event?.id || crypto.randomUUID();
  let assets = (event?.assets || []).map((asset) => ({ ...asset }));
  const newlyUploaded = [];
  const removedAssets = [];
  let saved = false;
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog dialog-wide';
  dialog.id = 'annual-event-dialog';
  const selectedRecurrence = reminderMode ? 'annual' : (event ? (event.recurrence || 'annual') : 'once');
  const today = new Date();
  const selectedMonth = event?.event_month || initialDate?.month || (today.getMonth() + 1);
  const selectedDay = event?.event_day || initialDate?.day || today.getDate();
  const selectedEndMonth = event?.event_end_month || selectedMonth;
  const selectedEndDay = event?.event_end_day || selectedDay;
  const validDateYear = (month, day, firstYear) => {
    let year = firstYear;
    let date = new Date(year, month - 1, day);
    while (date.getMonth() !== month - 1 || date.getDate() !== day) {
      year++;
      date = new Date(year, month - 1, day);
    }
    return year;
  };
  const defaultYear = selectedRecurrence === 'once'
    ? (!event && !initialDate ? today.getFullYear() : monthCursor.getFullYear())
    : validDateYear(selectedMonth, selectedDay, today.getFullYear());
  const annualEndWraps = selectedEndMonth < selectedMonth || (selectedEndMonth === selectedMonth && selectedEndDay < selectedDay);
  const endDefaultYear = selectedRecurrence === 'annual'
    ? validDateYear(selectedEndMonth, selectedEndDay, defaultYear + (annualEndWraps ? 1 : 0))
    : defaultYear + (annualEndWraps ? 1 : 0);
  const dateValue = selectedRecurrence === 'once' && event?.event_date
    ? event.event_date
    : `${defaultYear}-${String(selectedMonth).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`;
  const endDateValue = selectedRecurrence === 'once' && event?.event_end_date
    ? event.event_end_date
    : `${endDefaultYear}-${String(selectedEndMonth).padStart(2, '0')}-${String(selectedEndDay).padStart(2, '0')}`;
  const recipients = event?.recipients?.length ? event.recipients : [''];
  const profiles = Array.isArray(siteConfiguration?.mail_profiles) && siteConfiguration.mail_profiles.length
    ? siteConfiguration.mail_profiles : [{ id: 'default', label: 'VfB Grötzingen', display_name: 'VfB Grötzingen', reply_to: 'vfb-app@vfb-groetzingen.de' }];
  const selectedProfileId = event?.sender_profile_id || profiles[0]?.id;
  const profileOptions = profiles.map((profile) => `<option value="${esc(profile.id)}" ${profile.id === selectedProfileId ? 'selected' : ''}>${esc(profile.label)} · Antworten an ${esc(profile.reply_to)}</option>`).join('');
  const selectedDocumentIds = new Set(event?.document_ids || []);
  const availableDocuments = eventDocuments.filter((document) => document.active || selectedDocumentIds.has(document.id));
  const documentOptions = availableDocuments.map((document) => `<label class="check annual-library-document"><input type="checkbox" data-library-document="${esc(document.id)}" ${selectedDocumentIds.has(document.id) ? 'checked' : ''}><span>${esc(document.title)} — ${esc(document.file_name)} (${(Number(document.file_size) / 1024).toFixed(0)} KB)${document.active ? '' : ' · archiviert'}</span></label>`).join('');
  const selectedResourceIds = new Set(event?.resource_ids || []);
  const resourceGroups = [['Räume', eventResources.filter((resource) => resource.type === 'raum')], ['Plätze', eventResources.filter((resource) => resource.type === 'platz')]];
  const resourceOptions = resourceGroups.map(([label, resources]) => resources.length ? `<div class="annual-resource-group"><strong>${label}</strong>${resources.map((resource) => `<label class="check annual-event-resource-option"><input type="checkbox" data-event-resource="${esc(resource.id)}" ${selectedResourceIds.has(resource.id) ? 'checked' : ''}><span class="combined-color-swatch" style="--resource-color:${esc(resource.color || '#4a5568')}" aria-hidden="true"></span><span>${esc(resource.name)}</span></label>`).join('')}</div>` : '').join('');
  const eventOnlyOption = `<div class="annual-event-only-option"><label class="check"><input id="ae-event-only" type="radio" name="ae-calendar-target" value="event" ${selectedResourceIds.size ? '' : 'checked'}><span>Ereignis (nur im Ereigniskalender)</span></label></div>`;
  const selectedCategoryId = reminderMode ? '' : (event?.category_id || eventCategories.find((category) => category.name?.toLocaleLowerCase('de-DE') === 'veranstaltung')?.id || eventCategories[0]?.id || '');
  const categoryOptions = eventCategories.map((category) => `<option value="${esc(category.id)}" ${category.id === selectedCategoryId ? 'selected' : ''}>${esc(category.name)}</option>`).join('');
  const defaultSignature = siteConfiguration?.event_signature_html || '<p>Mit freundlichen Grüßen<br>VfB Grötzingen</p><p>Internet: <a href="http://www.vfb-groetzingen.de/">http://www.vfb-groetzingen.de/</a></p>';
  const originalBody = event?.body_html || '';
  const initialBody = event
    ? (event.append_signature === true && !bodyIncludesSignature(originalBody, defaultSignature) ? `${originalBody}${safeHtml(defaultSignature)}` : originalBody)
    : defaultSignature;
  dialog.innerHTML = `<div class="dialog-inner"><header class="dialog-head"><h2>${reminderMode ? (event ? 'Erinnerung bearbeiten' : 'Erinnerung anlegen') : (event ? 'Ereignis bearbeiten' : 'Ereignis anlegen')}</h2><button class="btn btn-ghost" type="button" data-close aria-label="Schließen">×</button></header>
    <div class="dialog-body"><form id="annual-event-form" class="form" novalidate>
      <div class="field"><label for="ae-title">${reminderMode ? 'Erinnerungsname *' : 'Ereignisname *'}</label><input id="ae-title" class="input" maxlength="160" required value="${esc(event?.title || '')}"></div>
      ${reminderMode ? '' : `<div class="field"><label for="ae-recurrence">Wiederholung *</label><select id="ae-recurrence" class="input"><option value="annual" ${selectedRecurrence === 'annual' ? 'selected' : ''}>Jährliche Wiederholung</option><option value="once" ${selectedRecurrence === 'once' ? 'selected' : ''}>Einmalig</option></select><p class="hint">Standard ist „Einmalig“. Einmalige Ereignisse werden nach drei Jahren gelöscht; bei Jahresereignissen bleiben Wiederholung und Zukunft erhalten, alte Durchläufe und Protokolle werden nach drei Jahren entfernt.</p></div>`}
      <div class="field-row annual-event-location-row ${reminderMode ? 'annual-reminder-hidden' : ''}"><fieldset class="field annual-resource-picker"><legend>Kalender / Plätze / Räume</legend><label class="sr-only" for="ae-resource-search">Räume und Plätze suchen</label><input id="ae-resource-search" class="input" type="search" placeholder="Räume und Plätze suchen"><div id="ae-resource-list" class="annual-resource-list">${eventOnlyOption}${resourceOptions || '<p class="hint">Keine aktiven Räume oder Plätze gefunden.</p>'}</div><p id="ae-resource-count" class="hint" aria-live="polite">${selectedResourceIds.size ? `${selectedResourceIds.size} Kalender ausgewählt.` : 'Nur im Ereigniskalender.'}</p><p class="hint">„Ereignis“ oder keine Raum-/Platz-Auswahl bedeutet nur Ereigniskalender. Eine oder mehrere echte Ressourcen zeigen den ganztägigen, nicht blockierenden Hinweis in den jeweiligen Kalendern.</p></fieldset><div class="field"><label for="ae-category">Kategorie *</label><select id="ae-category" class="input" required>${categoryOptions || '<option value="">Keine Kategorien verfügbar</option>'}</select><p class="hint">Die Kategorie steuert die Farbe des Eintrags und den Kategorienfilter.</p></div></div>
      <div class="field-row annual-event-date-row"><div class="field"><label id="ae-date-label" for="ae-date">${reminderMode ? 'Mailversandzeitpunkt *' : (selectedRecurrence === 'once' ? 'Startdatum *' : 'Jährlicher Starttag *')}</label><input id="ae-date" class="input ${reminderMode ? 'annual-reminder-date' : ''}" type="date" value="${dateValue}" required><p id="ae-date-hint" class="hint">${reminderMode ? 'Die E-Mail wird jährlich am gewählten Datum gegen 06:00 Uhr deutscher Zeit an die eingetragenen Empfänger versendet. Der 29. Februar gilt nur in Schaltjahren.' : 'Die aktivierte Erinnerung wird 1, 2 oder 7 Tage vor dem Starttag um etwa 06:00 Uhr deutscher Zeit versendet. Der 29. Februar gilt nur in Schaltjahren.'}</p></div>
      <div class="field ${reminderMode ? 'annual-reminder-hidden' : ''}"><label id="ae-end-date-label" for="ae-end-date">${selectedRecurrence === 'once' ? 'Enddatum *' : 'Jährlicher Endtag *'}</label><input id="ae-end-date" class="input" type="date" value="${endDateValue}" required><p id="ae-end-date-hint" class="hint">Der Eintrag erscheint einschließlich Start- und Endtag. Ein jährlicher Zeitraum darf über den Jahreswechsel gehen.</p></div>
      ${reminderMode ? '' : `<div class="field"><label for="ae-subject">Betreffzeile *</label><input id="ae-subject" class="input" maxlength="200" required value="${esc(event?.subject || '')}"></div>`}</div>
      ${reminderMode ? `<div class="field annual-reminder-subject"><label for="ae-subject">Betreffzeile *</label><input id="ae-subject" class="input" maxlength="200" required value="${esc(event?.subject || '')}"></div>` : ''}
      <div class="field"><label for="ae-mail-profile">Antwortprofil</label><select id="ae-mail-profile" class="input">${profileOptions}</select><p class="hint">Der technische Absender bleibt das Strato-Postfach. Antworten gehen an die ausgewählte Adresse.</p></div>
      <div class="field"><fieldset class="annual-recipients"><legend>E-Mail-Empfänger (bis zu 10) *</legend><div id="ae-recipients">${recipients.map((email, i) => recipientRow(email, i)).join('')}</div><button type="button" class="btn btn-small" id="ae-add-recipient">Empfänger hinzufügen</button></fieldset></div>
      ${reminderMode ? `<fieldset class="field annual-automation"><legend>Automatischer jährlicher Versand</legend><p class="hint">Die E-Mail wird am gewählten Datum jedes Jahr automatisch an alle hinterlegten Empfänger versendet. Deaktiviere die Erinnerung, wenn sie nicht mehr versendet werden soll.</p></fieldset>` : `<fieldset class="field annual-automation"><legend>Automatische Ereignis-E-Mails</legend>
        <p class="hint">Jeder Versandtyp ist einzeln steuerbar. Neue Ereignisse starten mit allen Schaltern aus. Der Ereignistext unten wird an die passende Mailvorlage angehängt.</p>
        <label class="check"><input id="ae-confirmation-enabled" type="checkbox" ${event?.confirmation_enabled === true ? 'checked' : ''}> Buchungsbestätigung beim erstmaligen Speichern oder Aktivieren</label>
        <label class="check"><input id="ae-changed-enabled" type="checkbox" ${event?.changed_enabled === true ? 'checked' : ''}> Änderungsmitteilung bei inhaltlichen Änderungen</label>
        <label class="check"><input id="ae-cancelled-enabled" type="checkbox" ${event?.cancelled_enabled === true ? 'checked' : ''}> Absage beim Deaktivieren oder Löschen</label>
        <label class="check"><input id="ae-reminder-enabled" type="checkbox" ${event?.reminder_enabled === true ? 'checked' : ''}> Erinnerung vor dem Starttag</label>
        <div class="field-row"><div class="field"><label for="ae-reminder-days">Erinnerungsvorlauf</label><select id="ae-reminder-days" class="input"><option value="1" ${Number(event?.reminder_days || 1) === 1 ? 'selected' : ''}>1 Tag vorher</option><option value="2" ${Number(event?.reminder_days || 1) === 2 ? 'selected' : ''}>2 Tage vorher</option><option value="7" ${Number(event?.reminder_days || 1) === 7 ? 'selected' : ''}>7 Tage vorher</option></select></div></div>
        <p class="hint">Die Standardsignatur steht bei neuen Ereignissen direkt im Nachrichtentext und kann dort bearbeitet oder entfernt werden. Bei älteren Ereignissen wird eine bisherige Versand-Signatur beim Bearbeiten in den Text übernommen. Die globale Aktivierung der Buchungsvorlagen steuert diese Ereignis-Schalter nicht. „Ereignis aktiv“ ist zusätzlich der Master.</p>
      </fieldset>`}
      <div class="field"><div class="annual-message-heading"><label>Nachricht *</label>${reminderMode ? '' : '<label class="check annual-send-after-save"><input id="ae-send-after-save" type="checkbox"> Wird direkt nach dem Speichern verschickt.</label>'}</div><div class="annual-editor-toolbar" role="toolbar" aria-label="Text formatieren">
        <button type="button" class="btn btn-small" data-command="bold" aria-label="Fett">Fett</button><button type="button" class="btn btn-small" data-command="italic" aria-label="Kursiv">Kursiv</button><button type="button" class="btn btn-small" data-command="underline" aria-label="Unterstrichen">Unterstrichen</button><button type="button" class="btn btn-small" data-command="insertUnorderedList">Aufzählung</button><button type="button" class="btn btn-small" data-command="insertOrderedList">Nummerierung</button>
        <button type="button" class="btn btn-small" id="ae-add-link">Link</button><button type="button" class="btn btn-small" id="ae-add-image">Bild einbetten</button><button type="button" class="btn btn-small" id="ae-add-file">Anhang hinzufügen</button><button type="button" class="btn btn-small" id="ae-insert-signature">Signatur einfügen</button></div>
        <div id="ae-body" class="annual-editor" contenteditable="true" role="textbox" aria-label="Formatierte E-Mail-Nachricht" aria-multiline="true">${safeHtml(initialBody)}</div><p class="hint">${reminderMode ? 'Die Nachricht wird am jährlichen Fälligkeitstag automatisch an die gespeicherten Empfänger gesendet. Bilder werden auf maximal 1600 Pixel verkleinert; Bilder und Anhänge zusammen höchstens 5 MB.' : 'Die Standardsignatur ist bei neuen Ereignissen bereits eingefügt. Wenn das Kästchen aktiviert ist, wird die Nachricht nach erfolgreichem Speichern einmalig eingereiht; der tatsächliche Versand erfolgt beim nächsten Workflow-Lauf (üblicherweise innerhalb von etwa 5 Minuten). Ohne Häkchen wird beim Speichern nichts zusätzlich versendet. Bilder werden auf maximal 1600 Pixel verkleinert; Bilder und Anhänge zusammen höchstens 5 MB.'}</p>
      </div>
      <input type="file" id="ae-image-file" accept="image/*" hidden><input type="file" id="ae-attach-file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden>
      <div class="field"><strong>Dateien des Ereignisses</strong><ul id="ae-assets" class="annual-assets"></ul><p id="ae-size" class="hint"></p></div>
      <fieldset class="field annual-document-picker"><legend>Dokumente aus der Ablage</legend><div id="ae-library-documents">${documentOptions || '<p class="hint">Keine aktiven Dokumente in der Ablage.</p>'}</div><p class="hint">Ausgewählte Originale bleiben in der Ablage erhalten, auch wenn das Ereignis gelöscht wird. Gesamtlimit mit allen Anhängen: 5 MB.</p></fieldset>
      <label class="check"><input id="ae-active" type="checkbox" ${event?.active === false ? '' : 'checked'}> ${reminderMode ? 'Erinnerung aktiv – Masterfreigabe für den jährlichen Versand' : 'Ereignis aktiv – Masterfreigabe für automatische E-Mails'}</label>
      ${event ? `<section class="annual-test-mail annual-individual-mail"><h3>Individuelle Nachricht versenden</h3><p class="hint">Der zuletzt gespeicherte Betreff und Nachrichtentext werden einmalig an alle gespeicherten Ereignis-Empfänger jeweils separat gesendet. Speichere Änderungen zuerst; das Ereignis muss aktiv sein.</p><button class="btn btn-small btn-primary" type="button" id="ae-send-individual">Individuelle Nachricht an alle senden</button><p id="ae-individual-status" class="hint" role="status" aria-live="polite"></p></section>` : ''}
      ${event ? `<section class="annual-test-mail"><h3>Testmail versenden</h3><div class="field-row"><div class="field"><label for="ae-test-recipient">Test-Empfängeradresse</label><input id="ae-test-recipient" class="input" type="email" maxlength="254" placeholder="name@example.org"></div><div class="field annual-test-action"><span class="hint">Es wird der zuletzt gespeicherte Ereignisstand verwendet.</span><button class="btn btn-small btn-primary" type="button" id="ae-send-test">Testmail senden</button></div></div><p id="ae-test-status" class="hint" role="status" aria-live="polite"></p></section>` : '<p class="hint">Eine Testmail ist verfügbar, sobald das Ereignis gespeichert wurde.</p>'}
      ${event ? '<details class="annual-log"><summary>Letzte Versandversuche</summary><div id="ae-log" class="hint">Versandprotokoll wird geladen …</div></details>' : ''}
      <p class="msg" id="ae-msg" role="alert"></p><div class="dialog-actions"><button type="button" class="btn" data-close>Abbrechen</button>${event ? '<button type="button" class="btn btn-danger" id="ae-delete">Löschen</button>' : ''}<button type="submit" class="btn btn-primary" id="ae-save">Speichern</button></div>
    </form></div></div>`;
  document.body.appendChild(dialog);
  dialog.querySelectorAll('[data-close]').forEach((button) => button.onclick = () => dialog.close());
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (!saved) newlyUploaded.forEach((asset) => store.deleteAnnualAsset(asset.path).catch(() => {}));
  });
  dialog.showModal();
  const q = (selector) => dialog.querySelector(selector);
  const msg = (text) => { q('#ae-msg').textContent = text; };
  let previousRecurrence = selectedRecurrence;
  const syncRecurrenceUI = () => {
    const recurrence = reminderMode ? 'annual' : q('#ae-recurrence').value;
    const dateInput = q('#ae-date');
    const endInput = q('#ae-end-date');
    const startParts = (dateInput.value || dateValue).split('-').map(Number);
    const endParts = (endInput.value || endDateValue).split('-').map(Number);
    if (recurrence !== previousRecurrence) {
      const [, month, day] = startParts;
      const [, endMonth, endDay] = endParts;
      if (month && day) {
        let year = recurrence === 'annual' ? today.getFullYear() : monthCursor.getFullYear();
        let date = new Date(year, month - 1, day);
        while (date.getMonth() !== month - 1 || date.getDate() !== day) { year++; date = new Date(year, month - 1, day); }
        dateInput.value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        let endYear = recurrence === 'annual' ? year : year;
        const wraps = endMonth < month || (endMonth === month && endDay < day);
        if (wraps) endYear++;
        let endDate = new Date(endYear, endMonth - 1, endDay);
        while (endDate.getMonth() !== endMonth - 1 || endDate.getDate() !== endDay) { endYear++; endDate = new Date(endYear, endMonth - 1, endDay); }
        endInput.value = `${endYear}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
      }
      previousRecurrence = recurrence;
    }
    const once = recurrence === 'once';
    q('#ae-date-label').textContent = reminderMode ? 'Mailversandzeitpunkt *' : (once ? 'Startdatum *' : 'Jährlicher Starttag *');
    q('#ae-end-date-label').textContent = once ? 'Enddatum *' : 'Jährlicher Endtag *';
    q('#ae-date-hint').textContent = reminderMode
      ? 'Die E-Mail wird jährlich am gewählten Datum gegen 06:00 Uhr deutscher Zeit an die eingetragenen Empfänger versendet. Der 29. Februar gilt nur in Schaltjahren.'
      : 'Die aktivierte Erinnerung wird 1, 2 oder 7 Tage vor dem Starttag um etwa 06:00 Uhr deutscher Zeit versendet. Der 29. Februar gilt nur in Schaltjahren.';
    if (!reminderMode) q('#ae-end-date-hint').textContent = 'Der Eintrag erscheint einschließlich Start- und Endtag. Ein jährlicher Zeitraum darf über den Jahreswechsel gehen.';
  };
  if (!reminderMode) q('#ae-recurrence').addEventListener('change', syncRecurrenceUI);
  syncRecurrenceUI();
  if (!event) {
    const startInput = q('#ae-date');
    const endInput = q('#ae-end-date');
    let previousStart = startInput.value;
    startInput.addEventListener('change', () => {
      const recurrence = reminderMode ? 'annual' : q('#ae-recurrence').value;
      endInput.value = endDateAfterStartChange(previousStart, startInput.value, endInput.value, recurrence);
      previousStart = startInput.value;
    });
    if (!reminderMode) q('#ae-recurrence').addEventListener('change', () => { previousStart = startInput.value; });
  }
  const updateAssets = () => {
    q('#ae-assets').innerHTML = assets.map((asset, i) => `<li><span>${esc(asset.inline ? 'Eingebettetes Bild' : 'Anhang')}: ${esc(asset.filename)} (${(asset.size / 1024).toFixed(0)} KB)</span><button class="link-btn" type="button" data-remove-asset="${i}">Entfernen</button></li>`).join('') || '<li>Keine Dateien hinzugefügt.</li>';
    const selectedDocs = [...q('#ae-library-documents').querySelectorAll('[data-library-document]:checked')].map((input) => eventDocuments.find((document) => document.id === input.dataset.libraryDocument)).filter(Boolean);
    const total = fileTotal(assets) + selectedDocs.reduce((sum, document) => sum + Number(document.file_size || 0), 0);
    q('#ae-size').textContent = `Gesamt: ${(total / 1024 / 1024).toFixed(2)} MB von 5 MB`;
    q('#ae-size').className = total > MAX_BYTES ? 'notice notice-error' : 'hint';
    q('#ae-assets').querySelectorAll('[data-remove-asset]').forEach((button) => button.onclick = async () => {
      const asset = assets[Number(button.dataset.removeAsset)];
      if (!confirm(`Datei „${asset.filename}“ entfernen?`)) return;
      assets = assets.filter((item) => item !== asset);
      removedAssets.push(asset);
      if (asset.inline) q('#ae-body').querySelectorAll(`[data-inline-cid="${CSS.escape(asset.cid)}"]`).forEach((img) => img.remove());
      updateAssets();
    });
  };
  updateAssets();
  q('#ae-library-documents').addEventListener('change', updateAssets);
  if (event) store.getAnnualDeliveryLog(event.id).then((rows) => {
    const log = q('#ae-log');
    if (!log) return;
    log.innerHTML = eventLogHtml(rows, event);
  }).catch(() => { if (q('#ae-log')) q('#ae-log').textContent = 'Versandprotokoll derzeit nicht verfügbar.'; });
  if (event) q('#ae-send-individual').onclick = async () => {
    const button = q('#ae-send-individual');
    const status = q('#ae-individual-status');
    if (!confirm(`Die zuletzt gespeicherte Nachricht wird einmalig an alle Empfänger des Ereignisses „${event.title}“ gesendet, jeweils als separate Mail. Fortfahren?`)) return;
    button.disabled = true;
    status.className = 'hint';
    status.textContent = 'Individuelle Nachrichten werden in die sichere Versandwarteschlange gestellt …';
    try {
      const result = await store.sendAnnualEventIndividualMessage(event.id);
      const count = Number(Array.isArray(result) ? result[0] : result);
      if (!Number.isFinite(count) || count < 1) throw new Error('Es wurden keine Empfänger in die Versandwarteschlange gestellt.');
      status.className = 'notice notice-ok';
      status.textContent = `${count} individuelle Nachricht${count === 1 ? '' : 'en'} eingereiht. Der Versand erfolgt beim nächsten Workflow-Lauf.`;
      button.disabled = true;
      try {
        const rows = await store.getAnnualDeliveryLog(event.id);
        if (q('#ae-log')) q('#ae-log').innerHTML = eventLogHtml(rows, event);
        await loadErrorLog(app, store);
      } catch (logError) {
        console.warn('Das Versandprotokoll konnte nach dem Einreihen nicht aktualisiert werden.', logError);
      }
    } catch (error) {
      status.className = 'notice notice-error';
      status.textContent = error.message || 'Individuelle Nachricht konnte nicht eingereiht werden.';
      button.disabled = false;
    }
  };

  if (event) q('#ae-send-test').onclick = async () => {
    const recipient = q('#ae-test-recipient').value.trim();
    const status = q('#ae-test-status');
    const button = q('#ae-send-test');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) { status.className = 'notice notice-error'; status.textContent = 'Bitte eine gültige Test-E-Mail-Adresse eingeben.'; return; }
    button.disabled = true;
    status.className = 'hint';
    status.textContent = 'Testmail wird in die sichere Versandwarteschlange gestellt …';
    try {
      const created = await store.createAnnualTestRequest(event, recipient);
      const request = Array.isArray(created) ? created[0] : created;
      if (!request?.id) throw new Error('Testmail-Anfrage wurde nicht bestätigt.');
      status.textContent = 'Angefordert. GitHub Actions prüft die Warteschlange etwa alle 5 Minuten.';
      const queuedLogs = await store.getAnnualDeliveryLog(event.id);
      if (q('#ae-log')) q('#ae-log').innerHTML = eventLogHtml(queuedLogs, event);
      await loadErrorLog(app, store);
      for (let attempt = 0; attempt < 36 && dialog.isConnected; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
        const result = await store.getAnnualTestRequest(request.id);
        if (!result) break;
        if (result.status === 'sent') {
          status.className = 'notice notice-ok';
          status.textContent = 'Der Strato-SMTP-Server hat die Testmail angenommen. Bitte auch den Spam-Ordner prüfen.';
          button.disabled = false;
          await loadErrorLog(app, store);
          const logs = await store.getAnnualDeliveryLog(event.id);
          const log = q('#ae-log');
          if (log) log.innerHTML = eventLogHtml(logs, event);
          return;
        }
        if (result.status === 'failed') {
          status.className = 'notice notice-error';
          status.textContent = `Testmail fehlgeschlagen: ${result.error || 'Der SMTP-Server hat den Versand abgelehnt.'}`;
          button.disabled = false;
          await loadErrorLog(app, store);
          const logs = await store.getAnnualDeliveryLog(event.id);
          if (q('#ae-log')) q('#ae-log').innerHTML = eventLogHtml(logs, event);
          return;
        }
        status.textContent = result.status === 'sending' ? 'Testmail wird gerade versendet …' : 'Testmail wartet auf den nächsten Workflow-Lauf …';
      }
      if (dialog.isConnected) {
        status.className = 'notice notice-warn';
        status.textContent = 'Noch keine Rückmeldung. Die Anfrage bleibt in der Warteschlange; aktualisiere später das Fehlerprotokoll.';
        button.disabled = false;
      }
    } catch (error) {
      status.className = 'notice notice-error';
      status.textContent = error.code === '23505' ? 'Für diese Adresse ist bereits eine Testmail in Bearbeitung.' : (error.message || 'Testmail konnte nicht angefordert werden.');
      button.disabled = false;
      await loadErrorLog(app, store);
    }
  };
  q('#ae-add-recipient').onclick = () => {
    const list = q('#ae-recipients');
    const count = list.querySelectorAll('input').length;
    if (count >= 10) return msg('Es sind höchstens 10 Empfänger möglich.');
    list.insertAdjacentHTML('beforeend', recipientRow('', count));
    bindRecipientRemove(list);
    list.querySelectorAll('input')[count].focus();
  };
  bindRecipientRemove(q('#ae-recipients'));
  const resourceList = q('#ae-resource-list');
  const resourceSearch = q('#ae-resource-search');
  const eventOnlyChoice = q('#ae-event-only');
  const resourceCheckboxes = [...resourceList.querySelectorAll('[data-event-resource]')];
  const updateResourceSelection = () => {
    const count = resourceCheckboxes.filter((checkbox) => checkbox.checked).length;
    eventOnlyChoice.checked = count === 0;
    q('#ae-resource-count').textContent = count ? `${count} Kalender ausgewählt.` : 'Nur im Ereigniskalender.';
  };
  resourceCheckboxes.forEach((checkbox) => checkbox.addEventListener('change', updateResourceSelection));
  eventOnlyChoice.addEventListener('change', () => {
    if (!eventOnlyChoice.checked) return;
    resourceCheckboxes.forEach((checkbox) => { checkbox.checked = false; });
    updateResourceSelection();
  });
  resourceSearch.addEventListener('input', () => {
    const query = resourceSearch.value.trim().toLocaleLowerCase('de-DE');
    resourceList.querySelectorAll('.annual-resource-group').forEach((group) => {
      let visible = 0;
      group.querySelectorAll('.annual-event-resource-option').forEach((option) => {
        option.hidden = Boolean(query && !option.textContent.toLocaleLowerCase('de-DE').includes(query));
        if (!option.hidden) visible += 1;
      });
      group.hidden = visible === 0;
    });
  });
  updateResourceSelection();
  const editor = q('#ae-body');
  const toolbar = dialog.querySelector('.annual-editor-toolbar');
  let savedEditorRange = null;
  const rememberEditorSelection = () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
      savedEditorRange = selection.getRangeAt(0).cloneRange();
    }
  };
  const restoreEditorSelection = () => {
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    if (savedEditorRange && editor.contains(savedEditorRange.startContainer) && editor.contains(savedEditorRange.endContainer)) {
      selection.addRange(savedEditorRange);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.addRange(range);
  };
  editor.addEventListener('keyup', rememberEditorSelection);
  editor.addEventListener('mouseup', rememberEditorSelection);
  editor.addEventListener('input', rememberEditorSelection);
  editor.addEventListener('blur', rememberEditorSelection);
  toolbar.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) {
      rememberEditorSelection();
      event.preventDefault();
    }
  });
  dialog.querySelectorAll('[data-command]').forEach((button) => button.onclick = () => {
    restoreEditorSelection();
    document.execCommand(button.dataset.command, false, null);
    rememberEditorSelection();
  });
  q('#ae-add-link').onclick = () => {
    const url = prompt('Webadresse des Links (https://...)');
    if (url && /^(https?:|mailto:)/i.test(url.trim())) {
      restoreEditorSelection();
      document.execCommand('createLink', false, url.trim());
      rememberEditorSelection();
    }
  };
  q('#ae-add-image').onclick = () => q('#ae-image-file').click();
  q('#ae-add-file').onclick = () => q('#ae-attach-file').click();
  q('#ae-insert-signature').onclick = () => {
    if (bodyIncludesSignature(editor.innerHTML, defaultSignature)) { msg('Die Standardsignatur ist bereits im Nachrichtentext enthalten.'); return; }
    restoreEditorSelection();
    document.execCommand('insertHTML', false, `<br><br>${safeHtml(defaultSignature)}`);
    rememberEditorSelection();
    msg('');
  };
  q('#ae-image-file').onchange = async (e) => { if (e.target.files[0]) await addAsset(e.target.files[0], true); e.target.value = ''; };
  q('#ae-attach-file').onchange = async (e) => { if (e.target.files[0]) await addAsset(e.target.files[0], false); e.target.value = ''; };

  async function addAsset(file, inline) {
    msg('');
    try {
      let prepared = file;
      if (file.type.startsWith('image/')) prepared = await resizeImage(file);
      else if (inline) throw new Error('Bitte eine Bilddatei auswählen.');
      const selectedBytes = [...q('#ae-library-documents').querySelectorAll('[data-library-document]:checked')]
        .reduce((sum, input) => sum + Number(eventDocuments.find((document) => document.id === input.dataset.libraryDocument)?.file_size || 0), 0);
      if (fileTotal(assets) + prepared.size + selectedBytes > MAX_BYTES) throw new Error('Die gemeinsame Dateigröße darf 5 MB nicht überschreiten.');
      if (!inline && !prepared.type) prepared = new File([prepared], prepared.name, { type: 'application/octet-stream' });
      const path = await store.uploadAnnualAsset(id, prepared);
      const asset = { path, filename: prepared.name, content_type: prepared.type || 'application/octet-stream', size: prepared.size, inline, cid: inline ? crypto.randomUUID() : null };
      assets.push(asset);
      newlyUploaded.push(asset);
      updateAssets();
      if (inline) {
        const image = document.createElement('img'); image.src = `cid:${asset.cid}`; image.alt = prepared.name; image.dataset.inlineCid = asset.cid; image.className = 'annual-inline-image';
        restoreEditorSelection();
        document.execCommand('insertHTML', false, image.outerHTML);
        rememberEditorSelection();
      }
    } catch (error) { msg(error.message || 'Datei konnte nicht verarbeitet werden.'); }
  }

  if (event) q('#ae-delete').onclick = async () => {
    if (!confirm(`Das Ereignis „${event.title}“ dauerhaft löschen?`)) return;
    q('#ae-delete').disabled = true;
    try {
      for (const asset of assets) await store.deleteAnnualAsset(asset.path);
      await store.deleteAnnualEvent(event.id);
      saved = true;
      dialog.close(); setNotice('ok', 'Ereignis wurde gelöscht.'); await rerenderPage();
    } catch (error) { msg(error.message || 'Ereignis konnte nicht gelöscht werden.'); q('#ae-delete').disabled = false; }
  };

  q('#annual-event-form').onsubmit = async (e) => {
    e.preventDefault(); msg('');
    const title = q('#ae-title').value.trim();
    const subject = q('#ae-subject').value.trim();
    const date = q('#ae-date').value;
    const endDate = reminderMode ? date : q('#ae-end-date').value;
    const [year, month, day] = date.split('-').map(Number);
    const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
    const emails = [...q('#ae-recipients').querySelectorAll('input')].map((input) => input.value.trim()).filter(Boolean);
    const resourceIds = reminderMode ? [] : [...q('#ae-resource-list').querySelectorAll('[data-event-resource]:checked')].map((input) => input.dataset.eventResource);
    const categoryId = reminderMode ? null : q('#ae-category').value;
    const body = safeHtml(q('#ae-body').innerHTML);
    const recurrence = reminderMode ? 'annual' : q('#ae-recurrence').value;
    if (!title || !subject || !date || !endDate || !body.replace(/<[^>]*>/g, '').trim()) return msg(reminderMode ? 'Bitte Erinnerungsname, Mailversandzeitpunkt, Betreff und Nachricht ausfüllen.' : 'Bitte Name, Start- und Enddatum, Betreff und Nachricht ausfüllen.');
    if (recurrence === 'once' && endDate < date) return msg('Das Enddatum darf nicht vor dem Startdatum liegen.');
    if (recurrence === 'annual') {
      const endCheck = new Date(2000, endMonth - 1, endDay);
      if (endMonth < 1 || endMonth > 12 || endDay < 1 || endDay > 31 || endCheck.getMonth() !== endMonth - 1 || endCheck.getDate() !== endDay) return msg('Bitte einen gültigen jährlichen Endtag eingeben.');
    }
    if (!emails.length || emails.length > 10 || emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return msg('Bitte 1 bis 10 gültige E-Mail-Adressen eingeben.');
    if (new Set(emails.map((email) => email.toLowerCase())).size !== emails.length) return msg('Eine E-Mail-Adresse ist mehrfach eingetragen.');
    if (!reminderMode && !categoryId) return msg('Bitte eine Kategorie auswählen.');
    const documentIds = [...q('#ae-library-documents').querySelectorAll('[data-library-document]:checked')].map((input) => input.dataset.libraryDocument);
    const selectedDocs = documentIds.map((documentId) => eventDocuments.find((document) => document.id === documentId)).filter(Boolean);
    const totalBytes = fileTotal(assets) + selectedDocs.reduce((sum, document) => sum + Number(document.file_size || 0), 0);
    if (totalBytes > MAX_BYTES) return msg('Bilder und Anhänge dürfen zusammen höchstens 5 MB groß sein.');
    q('#ae-save').disabled = true;
    const sendAfterSave = !reminderMode && q('#ae-send-after-save').checked;
    const eventActive = q('#ae-active').checked;
    try {
      const profile = profiles.find((item) => item.id === q('#ae-mail-profile').value) || profiles[0];
      await store.saveAnnualEvent({
        id, title, recurrence, event_date: recurrence === 'once' ? date : null,
        event_end_date: recurrence === 'once' ? endDate : null,
        event_month: month, event_day: day,
        event_end_month: reminderMode ? month : endMonth, event_end_day: reminderMode ? day : endDay,
        recipients: emails, subject, body_html: body,
        resource_ids: resourceIds, category_id: reminderMode ? null : categoryId,
        assets, document_ids: documentIds, sender_profile_id: profile.id,
        sender_display_name: profile.display_name, reply_to_email: profile.reply_to,
        active: q('#ae-active').checked,
        email_on_date: reminderMode,
        confirmation_enabled: reminderMode ? false : q('#ae-confirmation-enabled').checked,
        changed_enabled: reminderMode ? false : q('#ae-changed-enabled').checked,
        cancelled_enabled: reminderMode ? false : q('#ae-cancelled-enabled').checked,
        reminder_enabled: reminderMode ? false : q('#ae-reminder-enabled').checked,
        reminder_days: reminderMode ? 1 : Number(q('#ae-reminder-days').value),
        append_signature: false
      });
      saved = true;
      let cleanupWarning = false;
      for (const asset of removedAssets) {
        try { await store.deleteAnnualAsset(asset.path); }
        catch (cleanupError) { cleanupWarning = true; console.warn('Eine entfernte Ereignisdatei konnte nicht bereinigt werden.', cleanupError); }
      }
      let queuedCount = 0;
      if (sendAfterSave) {
        if (!eventActive) {
          msg('Ereignis wurde gespeichert, aber nicht versendet: Für den Versand muss es aktiv sein. Aktiviere es und speichere erneut mit gesetztem Kästchen.');
          q('#ae-save').disabled = false;
          return;
        }
        try {
          const result = await store.sendAnnualEventIndividualMessage(id);
          queuedCount = Number(Array.isArray(result) ? result[0] : result);
          if (!Number.isFinite(queuedCount) || queuedCount < 1) throw new Error('Es wurden keine Empfänger in die Versandwarteschlange gestellt.');
        } catch (sendError) {
          msg(`Ereignis wurde gespeichert, die Nachricht aber nicht bestätigt eingereiht: ${sendError.message || 'Unbekannter Fehler'}. Prüfe das Versandprotokoll, bevor du erneut speicherst.`);
          q('#ae-save').disabled = false;
          return;
        }
      }
      dialog.close();
      const successMessage = queuedCount ? `Ereignis gespeichert; ${queuedCount} individuelle Nachricht${queuedCount === 1 ? '' : 'en'} für den nächsten Workflow-Lauf eingereiht.` : (reminderMode ? 'Erinnerung wurde gespeichert. Der jährliche Versand ist aktiviert.' : 'Ereignis wurde gespeichert.');
      setNotice('ok', cleanupWarning ? `${successMessage} Eine entfernte Datei konnte nicht bereinigt werden.` : successMessage);
      monthCursor = new Date(recurrence === 'once' ? year : monthCursor.getFullYear(), month - 1, 1);
      await rerenderPage();
    } catch (error) { msg(error.message || 'Ereignis konnte nicht gespeichert werden.'); q('#ae-save').disabled = false; }
  };
  q('#ae-title').focus();
}

function recipientRow(email, index) {
  return `<div class="annual-recipient-row"><label for="ae-email-${index}">E-Mail ${index + 1}</label><input class="input" id="ae-email-${index}" type="email" maxlength="254" value="${esc(email)}" autocomplete="email"><button class="link-btn" type="button" data-remove-recipient aria-label="Empfänger ${index + 1} entfernen">Entfernen</button></div>`;
}
function bindRecipientRemove(container) {
  container.querySelectorAll('[data-remove-recipient]').forEach((button) => button.onclick = () => {
    if (container.querySelectorAll('input').length <= 1) { container.querySelector('input').value = ''; return; }
    button.closest('.annual-recipient-row').remove();
    container.querySelectorAll('.annual-recipient-row').forEach((row, index) => {
      row.querySelector('label').textContent = `E-Mail ${index + 1}`;
      row.querySelector('label').htmlFor = `ae-email-${index}`;
      row.querySelector('input').id = `ae-email-${index}`;
    });
  });
}

async function resizeImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Bitte eine Bilddatei auswählen.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  const blob = await new Promise((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Bild konnte nicht verkleinert werden.')), 'image/jpeg', 0.82));
  const base = file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'bild';
  return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}
