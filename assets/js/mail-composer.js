const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
export const MAX_MAIL_MERGE_RECIPIENTS = 1000;
const MAX_MAIL_MERGE_FILE_BYTES = 1024 * 1024;
const ALLOWED_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const MAIL_FROM = 'vfb-app@vfb-groetzingen.de';
const RICH_MAIL_BODY_PREFIX = '<!--vfb-mail-html-v1-->';
const INLINE_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
export const isMailAddress = (value) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(value);
export const parseMailRecipients = (value) => String(value || '').split(/[;,\r\n]+/).map((part) => part.trim()).filter(Boolean);

function parseCsvRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field); field = '';
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new Error('Die CSV-Datei enthält ein nicht geschlossenes Anführungszeichen.');
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

const normalizeMailMergeHeader = (value) => String(value || '').normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function parseMailMergeRows(rows, formatName = 'Datei') {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) {
    throw new Error(`Die ${formatName}-Datei braucht eine Kopfzeile und mindestens einen Empfänger.`);
  }
  const aliases = {
    anrede: 'salutation', titel: 'salutation', salutation: 'salutation',
    vorname: 'first_name', firstname: 'first_name',
    nachname: 'last_name', lastname: 'last_name',
    name: 'name', fullname: 'name',
    email: 'email', emailadresse: 'email', mail: 'email', mailadresse: 'email'
  };
  const headers = rows[0].map((header) => aliases[normalizeMailMergeHeader(header)] || '');
  const indexes = {};
  headers.forEach((key, index) => {
    if (!key) return;
    if (indexes[key] !== undefined) throw new Error(`Die ${formatName}-Kopfzeile enthält die Spalte „${key}“ mehrfach.`);
    indexes[key] = index;
  });
  if (indexes.salutation === undefined || indexes.email === undefined
      || (indexes.name === undefined && indexes.first_name === undefined && indexes.last_name === undefined)) {
    throw new Error('Benötigte Spalten: Anrede, Vorname und/oder Nachname (alternativ Name) sowie E-Mail-Adresse.');
  }
  const recipients = [];
  const seen = new Set();
  rows.slice(1).forEach((cells, rowOffset) => {
    if (!Array.isArray(cells) || !cells.some((cell) => String(cell ?? '').trim())) return;
    const cell = (key) => indexes[key] === undefined ? '' : String(cells[indexes[key]] ?? '').trim();
    const recipient = {
      salutation: cell('salutation'),
      first_name: cell('first_name'),
      last_name: cell('last_name'),
      name: cell('name'),
      email: cell('email')
    };
    if (!recipient.name) recipient.name = [recipient.first_name, recipient.last_name].filter(Boolean).join(' ');
    const lineNumber = rowOffset + 2;
    if (!recipient.email || recipient.email.length > 254 || !isMailAddress(recipient.email)) {
      throw new Error(`Zeile ${lineNumber}: E-Mail-Adresse fehlt oder ist ungültig.`);
    }
    if (!recipient.name) throw new Error(`Zeile ${lineNumber}: Name fehlt.`);
    if ([recipient.salutation, recipient.first_name, recipient.last_name, recipient.name].some((value) => value.length > 120 || /[\r\n]/.test(value))) {
      throw new Error(`Zeile ${lineNumber}: Anrede oder Name ist zu lang oder enthält einen Zeilenumbruch.`);
    }
    const emailKey = recipient.email.toLowerCase();
    if (seen.has(emailKey)) throw new Error(`Zeile ${lineNumber}: E-Mail-Adresse ist doppelt vorhanden.`);
    seen.add(emailKey);
    recipients.push(recipient);
    if (recipients.length > MAX_MAIL_MERGE_RECIPIENTS) {
      throw new Error(`Höchstens ${MAX_MAIL_MERGE_RECIPIENTS} Empfänger pro Serienbrief.`);
    }
  });
  if (!recipients.length) throw new Error(`Die ${formatName}-Datei enthält keine Empfänger.`);
  return recipients;
}

export function parseMailMergeCsv(source) {
  const text = String(source || '').replace(/^\uFEFF/, '');
  if (!text.trim()) throw new Error('Die CSV-Datei ist leer.');
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] || '';
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  const delimiter = semicolons >= commas && semicolons > 0 ? ';' : ',';
  return parseMailMergeRows(parseCsvRows(text, delimiter), 'CSV');
}

export async function parseMailMergeFile(file) {
  const fileName = String(file?.name || '').toLowerCase();
  const extension = fileName.includes('.') ? fileName.split('.').pop() : '';
  if (!['csv', 'xls', 'xlsx'].includes(extension)) {
    throw new Error('Bitte eine CSV-, XLS- oder XLSX-Datei auswählen.');
  }
  const size = Number(file?.size);
  if (!Number.isFinite(size) || size < 1 || size > MAX_MAIL_MERGE_FILE_BYTES) {
    throw new Error('Die Datei ist leer oder größer als 1 MB.');
  }
  if (extension === 'csv') return parseMailMergeCsv(await file.text());

  let XLSX;
  let workbook;
  try {
    XLSX = await import('../vendor/xlsx.mjs');
    workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
  } catch {
    throw new Error('Die Excel-Datei konnte nicht gelesen werden. Bitte eine gültige XLS- oder XLSX-Datei auswählen.');
  }
  const firstSheetName = workbook?.SheetNames?.[0];
  const firstSheet = firstSheetName ? workbook.Sheets?.[firstSheetName] : null;
  if (!firstSheet) throw new Error('Die Excel-Datei enthält kein lesbares Tabellenblatt.');
  let rows;
  try {
    rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: true, blankrows: false, defval: '' });
  } catch {
    throw new Error('Das erste Tabellenblatt der Excel-Datei konnte nicht gelesen werden.');
  }
  return parseMailMergeRows(rows, 'Excel');
}
export function personalizeMailMergeTemplate(template, recipient) {
  const fullName = recipient.name || [recipient.first_name, recipient.last_name].filter(Boolean).join(' ');
  const values = {
    '{{Anrede}}': recipient.salutation || '',
    '{{Vorname}}': recipient.first_name || '',
    '{{Nachname}}': recipient.last_name || '',
    '{{Name}}': fullName || ''
  };
  return Object.entries(values).reduce((result, [token, value]) => result.split(token).join(value), String(template || ''));
}
const formatBytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const formatDate = (value) => value ? new Date(value).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';

function safeMailLink(value) {
  const href = String(value || '').trim();
  if (!/^(?:https?:\/\/|mailto:)/i.test(href) || /[\u0000-\u0020]/.test(href)) return '';
  try {
    const parsed = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}

function sanitizeMailComposerHtml(source) {
  const input = document.createElement('template');
  input.innerHTML = String(source || '');
  const allowed = new Set(['p', 'div', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'a', 'img']);
  const blocked = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template']);
  const copy = (node) => {
    if (node.nodeType === 3) return document.createTextNode(node.nodeValue || '');
    if (node.nodeType !== 1) return document.createDocumentFragment();
    const tag = node.tagName.toLowerCase();
    if (blocked.has(tag)) return document.createDocumentFragment();
    if (!allowed.has(tag)) {
      const fragment = document.createDocumentFragment();
      [...node.childNodes].forEach((child) => fragment.append(copy(child)));
      return fragment;
    }
    if (tag === 'img') {
      const sourceValue = node.getAttribute('src') || '';
      const match = sourceValue.match(/^cid:([0-9a-f-]{36})$/i);
      if (!match) return node.getAttribute('alt') ? document.createTextNode(node.getAttribute('alt')) : document.createDocumentFragment();
      const image = document.createElement('img');
      image.setAttribute('src', `cid:${match[1]}`);
      if (node.getAttribute('alt')) image.setAttribute('alt', node.getAttribute('alt').slice(0, 200));
      return image;
    }
    const clean = document.createElement(tag);
    if (tag === 'a') {
      const href = safeMailLink(node.getAttribute('href'));
      if (href) clean.setAttribute('href', href);
    }
    [...node.childNodes].forEach((child) => clean.append(copy(child)));
    return clean;
  };
  const output = document.createElement('div');
  [...input.content.childNodes].forEach((child) => output.append(copy(child)));
  return output.innerHTML;
}

function mailHtmlPlainText(source) {
  const clean = document.createElement('template');
  clean.innerHTML = sanitizeMailComposerHtml(source);
  return (clean.content.textContent || '').replace(/\u00a0/g, ' ').trim();
}

function mailEditorHtml(editor) {
  const clone = editor.cloneNode(true);
  clone.querySelectorAll('img[data-inline-id]').forEach((image) => {
    const id = image.getAttribute('data-inline-id') || '';
    if (/^[0-9a-f-]{36}$/i.test(id)) image.setAttribute('src', `cid:${id}`);
    image.removeAttribute('data-inline-id');
  });
  return sanitizeMailComposerHtml(clone.innerHTML);
}

function mailPreviewHtml(source, imageUrls) {
  const template = document.createElement('template');
  template.innerHTML = sanitizeMailComposerHtml(source);
  template.content.querySelectorAll('img[src^="cid:"]').forEach((image) => {
    const id = image.getAttribute('src').slice(4);
    const previewUrl = imageUrls.get(id);
    if (previewUrl) image.setAttribute('src', previewUrl);
    else image.remove();
  });
  const output = document.createElement('div');
  output.append(template.content);
  return output.innerHTML;
}

function inlineMailImageIds(source) {
  const clean = document.createElement('template');
  clean.innerHTML = sanitizeMailComposerHtml(source);
  return [...clean.content.querySelectorAll('img[src^="cid:"]')]
    .map((image) => image.getAttribute('src').slice(4));
}

function signatureToRichHtml(source) {
  const value = String(source || '');
  const isMarkup = /<\/?(?:p|div|br|strong|b|em|i|u|a|ul|ol|li)\b/i.test(value);
  const markup = isMarkup ? value : `<p>${esc(value).replace(/\r\n|\r|\n/g, '<br>')}</p>`;
  return sanitizeMailComposerHtml(markup);
}

function restoreMailEditorCaret(editor, savedRange) {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
    selection.removeAllRanges();
    selection.addRange(savedRange);
  } else {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

function insertMailHtmlAtCaret(editor, markup, savedRange) {
  restoreMailEditorCaret(editor, savedRange);
  document.execCommand('insertHTML', false, sanitizeMailComposerHtml(markup));
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function insertMailImageAtCaret(editor, imageId, alt, previewUrl, savedRange) {
  restoreMailEditorCaret(editor, savedRange);
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const image = document.createElement('img');
  image.setAttribute('src', previewUrl);
  image.setAttribute('data-inline-id', imageId);
  image.setAttribute('alt', String(alt || '').slice(0, 200));
  range.insertNode(image);
  range.setStartAfter(image);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}
function statusText(status) {
  return ({ pending: 'Warteschlange', sending: 'Wird versendet', sent: 'Versendet', failed: 'Fehler' })[status] || status || '–';
}

function buildHistoryRows(history) {
  const groups = new Map();
  for (const item of history) {
    const key = item.campaign_id || `single-${item.id}`;
    if (!groups.has(key)) groups.set(key, { campaign: Boolean(item.campaign_id), items: [], first: item });
    groups.get(key).items.push(item);
  }
  return [...groups.values()].slice(0, 20).map((group) => {
    const item = group.first;
    if (!group.campaign) {
      const recipientCount = [...(item.to_addresses || []), ...(item.cc_addresses || []), ...(item.bcc_addresses || [])].length;
      return `<tr><td>${esc(formatDate(item.created_at))}</td><td><strong>${esc(item.subject)}</strong><small>${recipientCount} Empfänger</small></td><td><span class="mail-status mail-status-${esc(item.status)}">${esc(statusText(item.status))}</span>${item.error ? `<small class="notice-error">${esc(item.error)}</small>` : ''}</td></tr>`;
    }
    const total = Number(item.campaign_size || group.items.length);
    const counts = group.items.reduce((all, row) => { all[row.status] = (all[row.status] || 0) + 1; return all; }, {});
    const sent = counts.sent || 0;
    const failed = counts.failed || 0;
    const active = (counts.pending || 0) + (counts.sending || 0);
    const isPartial = group.items.length < total;
    const status = active ? (counts.sending ? 'sending' : 'pending') : (failed ? 'failed' : (isPartial ? 'pending' : 'sent'));
    const statusLabel = isPartial && !active && !failed ? 'Teilansicht' : statusText(status);
    const details = [`${total} Empfänger`, `${sent} versendet`, `${active} offen`, `${failed} Fehler`].join(' · ');
    const partial = isPartial ? ` · Statusauszug ${group.items.length}/${total}` : '';
    const error = group.items.find((row) => row.error)?.error;
    return `<tr><td>${esc(formatDate(item.created_at))}</td><td><strong>${esc(item.campaign_label || 'Serienbrief')}</strong><small>${esc(details + partial)}</small></td><td><span class="mail-status mail-status-${status}">${esc(statusLabel)}</span>${error ? `<small class="notice-error">${esc(error)}</small>` : ''}</td></tr>`;
  }).join('');
}

export async function renderMailComposer(app, store, setNotice) {
  if (store.mode !== 'supabase' || !store.isEditor()) {
    app.innerHTML = '<section class="section"><h1>E-Mail versenden</h1><p class="notice notice-error">Dieser Bereich ist nur für angemeldete Bearbeiter und Administratoren verfügbar.</p></section>';
    return;
  }
  const initialUrl = location.pathname + location.search;
  app.innerHTML = '<section class="section"><p role="status">Maildaten werden geladen …</p></section>';
  const [configResult, documentsResult, historyResult] = await Promise.allSettled([
    store.getSiteConfiguration(),
    store.getEventDocuments({ activeOnly: true }),
    store.getMailComposerHistory()
  ]);
  if (location.pathname + location.search !== initialUrl) return;
  const config = configResult.status === 'fulfilled' ? configResult.value : null;
  const documents = documentsResult.status === 'fulfilled' && Array.isArray(documentsResult.value) ? documentsResult.value : [];
  const history = historyResult.status === 'fulfilled' && Array.isArray(historyResult.value) ? historyResult.value : [];
  const profiles = Array.isArray(config?.mail_profiles) && config.mail_profiles.length
    ? config.mail_profiles.filter((profile) => profile?.id && isMailAddress(String(profile.reply_to || '').trim()))
    : [{ id: 'default', label: 'VfB Grötzingen', display_name: 'VfB Grötzingen', reply_to: MAIL_FROM }];
  const usableProfiles = profiles.length ? profiles : [{ id: 'default', label: 'VfB Grötzingen', display_name: 'VfB Grötzingen', reply_to: MAIL_FROM }];
  const profileOptions = usableProfiles.map((profile) => `<option value="${esc(profile.id)}">${esc(profile.label || profile.display_name || 'Antwortprofil')} · Antworten an ${esc(profile.reply_to)}</option>`).join('');
  const signatureHtml = signatureToRichHtml(config?.event_signature_html ?? 'Mit freundlichen Grüßen\nVfB Grötzingen\n\nInternet: http://www.vfb-groetzingen.de/');
  const mailMergeSampleCsvUrl = new URL('../templates/serienbrief-empfaenger-beispiel.csv', import.meta.url).href;
  const mailMergeSampleXlsxUrl = new URL('../templates/serienbrief-empfaenger-beispiel.xlsx', import.meta.url).href;
  const mailMergeSampleXlsUrl = new URL('../templates/serienbrief-empfaenger-beispiel.xls', import.meta.url).href;
  const docOptions = documents.map((item) => `<label class="check mail-document-option"><input type="checkbox" data-mail-document="${esc(item.id)}"><span><strong>${esc(item.title)}</strong><small>${esc(item.file_name)} · ${(Number(item.file_size || 0) / 1024).toFixed(0)} KB</small></span></label>`).join('');
  const historyRows = buildHistoryRows(history);

  app.innerHTML = `<header class="page-head">
      <div><p class="eyebrow">Vereinskommunikation</p><h1>E-Mail versenden</h1><p class="muted">Verfasse eine Nachricht, prüfe die Empfänger und gib sie sicher in den Versand.</p></div>
    </header>
    ${configResult.status === 'rejected' ? '<p class="notice notice-warn">Mailprofile konnten nicht geladen werden. Es wird das Standardprofil verwendet.</p>' : ''}
    ${documentsResult.status === 'rejected' ? '<p class="notice notice-warn">Die Dokumentenablage ist momentan nicht erreichbar. Manuelle Anhänge bleiben verfügbar.</p>' : ''}
    ${historyResult.status === 'rejected' ? '<p class="notice notice-warn">Der Versandverlauf ist momentan nicht verfügbar.</p>' : ''}
    <form id="mail-composer-form" class="mail-composer-layout" novalidate>
      <section class="mail-compose-main">
        <div class="mail-panel">
          <div class="mail-panel-heading"><div><span class="mail-step">01</span><h2>Empfänger</h2></div><p>Adressen einzeln oder mit Komma bzw. Semikolon trennen.</p></div>
          <label class="check mail-series-toggle"><input type="checkbox" id="mc-series-toggle"><span><strong>Serienbrief aktivieren</strong><small>Jede Person erhält eine eigene, personalisierte E-Mail.</small></span></label>
          <div id="mc-single-recipients">
            <div class="mail-recipient-grid">
              <div class="field mail-recipient-wide"><label for="mc-to">An</label><textarea id="mc-to" class="input" rows="2" placeholder="mail@gmail.de, mail@web.de"></textarea><p class="hint">Direkt adressierte Empfänger.</p></div>
              <div class="field"><label for="mc-cc">CC</label><textarea id="mc-cc" class="input" rows="2" placeholder="mail@gmx.de; mail@web.de"></textarea><p class="hint">Alle Empfänger sehen diese Kopien.</p></div>
              <div class="field"><label for="mc-bcc">BCC (Blindkopie)</label><textarea id="mc-bcc" class="input" rows="2" placeholder="mail@gmail.de"></textarea><p class="hint">Adressen bleiben für andere Empfänger verborgen.</p></div>
            </div>
            <p class="hint mail-address-examples">Beispiele: <code>mail@gmail.de</code> · <code>mail@gmail.de, mail@web.de</code> · <code>mail@gmail.de; mail@web.de</code></p>
          </div>
          <div id="mc-series-fields" class="mail-series-fields" hidden>
            <div class="field"><label for="mc-series-csv">Empfängerliste als CSV oder Excel</label><input id="mc-series-csv" class="input" type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><p class="hint">Spalten: Anrede, Vorname, Nachname, E-Mail-Adresse. Alternativ ist eine Spalte „Name“ möglich. Bei Excel werden das erste Tabellenblatt und die erste Zeile als Kopfzeile verwendet. Maximal ${MAX_MAIL_MERGE_RECIPIENTS} Empfänger und 1 MB.</p>
              <div class="mail-sample-downloads" aria-label="Beispiel-Empfängerlisten herunterladen"><strong>Beispieldateien herunterladen:</strong><a class="btn btn-small" href="${esc(mailMergeSampleCsvUrl)}" download>CSV</a><a class="btn btn-small" href="${esc(mailMergeSampleXlsxUrl)}" download>Excel (.xlsx)</a><a class="btn btn-small" href="${esc(mailMergeSampleXlsUrl)}" download>Excel 97–2003 (.xls)</a></div>
            </div>
            <p id="mc-series-summary" class="mail-attachment-summary" role="status" aria-live="polite">Noch keine Empfängerliste geladen.</p>
            <div id="mc-series-preview" class="mail-series-preview" hidden><strong>Vorschau für den ersten Eintrag</strong><p id="mc-series-preview-subject"></p><div id="mc-series-preview-body" class="mail-series-preview-body"></div></div>
            <p class="hint">Platzhalter: <code>{{Anrede}}</code>, <code>{{Vorname}}</code>, <code>{{Nachname}}</code>, <code>{{Name}}</code>. CC/BCC sind im Serienbrief-Modus ausgeschaltet; Empfänger sehen einander nicht.</p>
          </div>
        </div>
        <div class="mail-panel">
          <div class="mail-panel-heading"><div><span class="mail-step">02</span><h2>Nachricht</h2></div><p>Die globale Signatur wird vorab eingesetzt und kann hier bearbeitet werden.</p></div>
          <div class="field"><label for="mc-subject">Betreff</label><input id="mc-subject" class="input" maxlength="200" placeholder="Betreff der Nachricht" required></div>
          <div class="field"><label id="mc-body-label">Nachricht und Signatur</label>
            <div class="mail-rich-toolbar" role="toolbar" aria-label="Nachricht formatieren">
              <button type="button" class="mail-editor-tool" data-rich-command="bold" aria-label="Fett" title="Fett"><strong>B</strong></button>
              <button type="button" class="mail-editor-tool" data-rich-command="italic" aria-label="Kursiv" title="Kursiv"><em>I</em></button>
              <button type="button" class="mail-editor-tool" data-rich-command="underline" aria-label="Unterstrichen" title="Unterstrichen"><u>U</u></button>
              <span class="mail-editor-divider" aria-hidden="true"></span>
              <button type="button" class="mail-editor-tool" data-rich-command="insertUnorderedList" aria-label="Aufzählung" title="Aufzählung">• Liste</button>
              <button type="button" class="mail-editor-tool" data-rich-command="insertOrderedList" aria-label="Nummerierung" title="Nummerierung">1. Liste</button>
              <span class="mail-editor-divider" aria-hidden="true"></span>
              <button type="button" class="mail-editor-tool" data-mail-link>Link</button>
              <button type="button" class="mail-editor-tool" data-mail-inline-image>Bild einbetten</button>
              <button type="button" class="mail-editor-tool" data-mail-attach>Anhang hinzufügen</button>
              <button type="button" class="mail-editor-tool" data-mail-signature>Signatur einfügen</button>
            </div>
            <input id="mc-inline-image" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" hidden>
            <div id="mc-body" class="input mail-body-input" contenteditable="true" role="textbox" aria-labelledby="mc-body-label" aria-multiline="true" aria-required="true" spellcheck="true">${signatureHtml}</div>
            <p class="hint">Formatierungen, Links und eingebettete Bilder werden in der E-Mail übernommen. Maximal 20.000 Zeichen einschließlich Formatierungsdaten.</p><p id="mc-body-count" class="mail-body-count" aria-live="polite">0 / 20.000 Zeichen</p>
          </div>
        </div>
        <div class="mail-panel mail-send-panel">
          <p class="msg" id="mc-msg" role="alert" aria-live="assertive"></p>
          <p class="hint" id="mc-limit-hint">Vor dem Versand werden alle Adressen geprüft.</p>
          <button type="submit" class="btn btn-primary" id="mc-send">E-Mail in den Versand geben</button>
        </div>
      </section>
      <aside class="mail-compose-aside">
        <section class="mail-panel mail-profile-panel">
          <div class="mail-panel-heading"><div><span class="mail-step">03</span><h2>Versandprofil</h2></div></div>
          <div class="field"><label for="mc-profile">Antwortprofil</label><select id="mc-profile" class="input">${profileOptions}</select></div>
          <p class="mail-from-line"><span class="mail-from-icon" aria-hidden="true">↗</span><span>Versand über<strong>${esc(MAIL_FROM)}</strong></span></p>
          <p class="hint" id="mc-profile-preview"></p>
        </section>
        <section class="mail-panel">
          <div class="mail-panel-heading"><div><span class="mail-step">04</span><h2>Anhänge</h2></div></div>
          <p class="hint">Bis zu fünf Dateien, zusammen höchstens 5 MB. Erlaubt: PDF, JPG, PNG und WebP.</p>
          <div class="mail-attachment-section"><h3>Dokumentenablage</h3>${docOptions || '<p class="empty">Keine aktiven Dokumente in der Ablage.</p>'}</div>
          <div class="mail-attachment-section"><h3>Eigene Dateien hinzufügen</h3>
            <label class="mail-upload-control"><span class="btn btn-small">Dateien auswählen</span><input id="mc-files" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"><span>PDF, JPG, PNG oder WebP</span></label>
            <ul id="mc-upload-list" class="mail-upload-list"><li class="hint">Noch keine eigenen Dateien hinzugefügt.</li></ul>
          </div>
          <p id="mc-attachment-summary" class="mail-attachment-summary" role="status" aria-live="polite">0 von ${MAX_ATTACHMENTS} Dateien · 0,00 MB von 5 MB</p>
        </section>
      </aside>
    </form>
    <section class="mail-history-section">
      <div class="mail-history-heading"><div><p class="eyebrow">Letzte 20 Sendungen oder Serienbriefe</p><h2>Versandverlauf</h2></div><button type="button" class="btn btn-small" id="mc-refresh-history">Aktualisieren</button></div>
      ${historyRows ? `<div class="table-wrap"><table class="mail-history-table"><thead><tr><th>Erstellt</th><th>Nachricht / Serienbrief</th><th>Status</th></tr></thead><tbody>${historyRows}</tbody></table></div>` : '<p class="empty">Noch keine Nachrichten versendet.</p>'}
    </section>`;

  const form = app.querySelector('#mail-composer-form');
  const message = app.querySelector('#mc-msg');
  const sendButton = app.querySelector('#mc-send');
  const fileInput = app.querySelector('#mc-files');
  const uploadList = app.querySelector('#mc-upload-list');
  const summary = app.querySelector('#mc-attachment-summary');
  const profileSelect = app.querySelector('#mc-profile');
  const seriesToggle = app.querySelector('#mc-series-toggle');
  const seriesFields = app.querySelector('#mc-series-fields');
  const singleRecipients = app.querySelector('#mc-single-recipients');
  const seriesFileInput = app.querySelector('#mc-series-csv');
  const seriesSummary = app.querySelector('#mc-series-summary');
  const seriesPreview = app.querySelector('#mc-series-preview');
  const bodyEditor = app.querySelector('#mc-body');
  const bodyCount = app.querySelector('#mc-body-count');
  const inlineImageInput = app.querySelector('#mc-inline-image');
  const richToolbar = app.querySelector('.mail-rich-toolbar');
  let savedEditorRange = null;
  const inlineImagePreviewUrls = new Map();
  let uploadedFiles = [];
  let uploading = false;
  let removingUpload = false;
  let loadingSeries = false;
  let submitting = false;
  let seriesRecipients = [];

  const selectedDocuments = () => [...app.querySelectorAll('[data-mail-document]:checked')].map((input) => documents.find((doc) => doc.id === input.dataset.mailDocument)).filter(Boolean);
  const selectedUploads = () => uploadedFiles.filter((file) => file.selected);
  const totalAttachmentBytes = () => selectedDocuments().reduce((sum, item) => sum + Number(item.file_size || 0), 0)
    + selectedUploads().reduce((sum, item) => sum + Number(item.file_size || 0), 0);
  const totalAttachmentCount = () => selectedDocuments().length + selectedUploads().length;
  const setError = (text) => { message.textContent = text || ''; };
  const updateSeriesPreview = () => {
    if (!seriesRecipients.length) { seriesPreview.hidden = true; return; }
    const first = seriesRecipients[0];
    app.querySelector('#mc-series-preview-subject').textContent = personalizeMailMergeTemplate(app.querySelector('#mc-subject').value, first);
    const previewHtml = personalizeMailMergeTemplate(mailEditorHtml(bodyEditor), first);
    app.querySelector('#mc-series-preview-body').innerHTML = mailPreviewHtml(previewHtml, inlineImagePreviewUrls);
    seriesPreview.hidden = false;
  };
  const setSubmitting = (active) => {
    submitting = active;
    form.setAttribute('aria-busy', active ? 'true' : 'false');
    form.querySelectorAll('#mc-files, #mc-series-csv, #mc-inline-image, #mc-series-toggle, #mc-profile, [data-mail-document], [data-upload-select], [data-upload-remove], .mail-rich-toolbar button')
      .forEach((control) => { control.disabled = active; });
    bodyEditor.setAttribute('contenteditable', active ? 'false' : 'true');
    updateSummary();
  };
  const updateSummary = () => {
    const count = totalAttachmentCount();
    const size = totalAttachmentBytes();
    summary.textContent = `${count} von ${MAX_ATTACHMENTS} Dateien · ${formatBytes(size)} von 5 MB`;
    summary.classList.toggle('is-error', count > MAX_ATTACHMENTS || size > MAX_ATTACHMENT_BYTES);
    app.querySelectorAll('[data-mail-document]').forEach((input) => {
      input.disabled = submitting || (!input.checked && count >= MAX_ATTACHMENTS);
    });
    sendButton.disabled = uploading || removingUpload || loadingSeries || submitting;
  };
  const updateProfilePreview = () => {
    const profile = usableProfiles.find((item) => item.id === profileSelect.value);
    app.querySelector('#mc-profile-preview').textContent = profile ? `Anzeigename: ${profile.display_name || profile.label || 'VfB Grötzingen'} · Antworten an: ${profile.reply_to}` : '';
  };
  const rememberEditorRange = () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && bodyEditor.contains(selection.anchorNode)) savedEditorRange = selection.getRangeAt(0).cloneRange();
  };
  const updateBodyCount = () => {
    const markup = RICH_MAIL_BODY_PREFIX + mailEditorHtml(bodyEditor);
    bodyCount.textContent = `${markup.length.toLocaleString('de-DE')} / 20.000 Zeichen`;
    bodyCount.classList.toggle('is-error', markup.length > 20000);
  };
  const updateToolbarState = () => {
    richToolbar.querySelectorAll('[data-rich-command]').forEach((button) => {
      let pressed = false;
      try { pressed = document.queryCommandState(button.dataset.richCommand); } catch { /* browser command state is optional */ }
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    });
  };
  const insertAtCaret = (markup) => {
    insertMailHtmlAtCaret(bodyEditor, markup, savedEditorRange);
    rememberEditorRange();
  };
  bodyEditor.addEventListener('keyup', () => { rememberEditorRange(); updateToolbarState(); });
  bodyEditor.addEventListener('mouseup', () => { rememberEditorRange(); updateToolbarState(); });
  bodyEditor.addEventListener('focus', rememberEditorRange);
  bodyEditor.addEventListener('input', () => { rememberEditorRange(); updateBodyCount(); updateSeriesPreview(); });
  bodyEditor.addEventListener('paste', (event) => {
    event.preventDefault();
    const pastedHtml = event.clipboardData?.getData('text/html');
    const pastedText = event.clipboardData?.getData('text/plain') || '';
    const markup = pastedHtml ? sanitizeMailComposerHtml(pastedHtml) : `<p>${esc(pastedText).replace(/\r\n|\r|\n/g, '<br>')}</p>`;
    insertAtCaret(markup);
  });
  richToolbar.querySelectorAll('[data-rich-command]').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      restoreMailEditorCaret(bodyEditor, savedEditorRange);
      document.execCommand(button.dataset.richCommand, false, null);
      rememberEditorRange();
      bodyEditor.dispatchEvent(new Event('input', { bubbles: true }));
      updateToolbarState();
    });
  });
  const linkButton = richToolbar.querySelector('[data-mail-link]');
  linkButton.addEventListener('mousedown', (event) => event.preventDefault());
  linkButton.addEventListener('click', () => {
    const requested = window.prompt('Linkadresse eingeben (https:// oder mailto:):');
    if (requested === null) return;
    const href = safeMailLink(requested);
    if (!href) return setError('Bitte eine gültige https://-, http://- oder mailto:-Adresse eingeben.');
    const selection = window.getSelection();
    const selectedText = savedEditorRange?.toString() || selection?.toString() || '';
    restoreMailEditorCaret(bodyEditor, savedEditorRange);
    if (selectedText) document.execCommand('createLink', false, href);
    else insertMailHtmlAtCaret(bodyEditor, `<a href="${esc(href)}">${esc(href)}</a>`, savedEditorRange);
    rememberEditorRange();
    bodyEditor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  richToolbar.querySelector('[data-mail-inline-image]').addEventListener('mousedown', (event) => event.preventDefault());
  richToolbar.querySelector('[data-mail-inline-image]').addEventListener('click', () => inlineImageInput.click());
  richToolbar.querySelector('[data-mail-attach]').addEventListener('mousedown', (event) => event.preventDefault());
  richToolbar.querySelector('[data-mail-attach]').addEventListener('click', () => fileInput.click());
  richToolbar.querySelector('[data-mail-signature]').addEventListener('mousedown', (event) => event.preventDefault());
  richToolbar.querySelector('[data-mail-signature]').addEventListener('click', () => {
    if (!signatureHtml) return setError('Es ist keine Signatur hinterlegt.');
    insertAtCaret(`<p><br></p>${signatureHtml}`);
    setError('');
  });
  inlineImageInput.addEventListener('change', async () => {
    const file = inlineImageInput.files?.[0];
    inlineImageInput.value = '';
    if (!file) return;
    if (!INLINE_IMAGE_MIME.has(file.type)) return setError('Für eingebettete Bilder bitte JPG, PNG oder WebP verwenden.');
    if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) return setError('Das Bild ist leer oder größer als 5 MB.');
    if (totalAttachmentCount() >= MAX_ATTACHMENTS || totalAttachmentBytes() + file.size > MAX_ATTACHMENT_BYTES) {
      return setError('Für das eingebettete Bild muss innerhalb der Grenzen von fünf Dateien und 5 MB Platz sein.');
    }
    uploading = true;
    updateSummary();
    try {
      const uploaded = await store.uploadMailComposerAttachment(file);
      uploadedFiles.push({ ...uploaded, selected: true });
      const previewUrl = URL.createObjectURL(file);
      inlineImagePreviewUrls.set(uploaded.id, previewUrl);
      renderUploaded();
      insertMailImageAtCaret(bodyEditor, uploaded.id, uploaded.file_name || file.name, previewUrl, savedEditorRange);
      rememberEditorRange();
      setError('');
    } catch (error) {
      setError(error?.message || `„${file.name}“ konnte nicht eingebettet werden.`);
    } finally {
      uploading = false;
      updateSummary();
    }
  });
  updateBodyCount();
  updateToolbarState();
  const renderUploaded = () => {
    uploadList.innerHTML = uploadedFiles.length ? uploadedFiles.map((file) => `<li><label class="check"><input type="checkbox" data-upload-select="${esc(file.id)}" ${file.selected ? 'checked' : ''}><span>${esc(file.file_name)} · ${(Number(file.file_size) / 1024).toFixed(0)} KB</span></label><button type="button" class="link-btn" data-upload-remove="${esc(file.id)}">Entfernen</button></li>`).join('') : '<li class="hint">Noch keine eigenen Dateien hinzugefügt.</li>';
    uploadList.querySelectorAll('[data-upload-select]').forEach((input) => input.addEventListener('change', () => {
      const file = uploadedFiles.find((item) => item.id === input.dataset.uploadSelect);
      if (file) file.selected = input.checked;
      const tooMany = totalAttachmentCount() > MAX_ATTACHMENTS;
      const tooLarge = totalAttachmentBytes() > MAX_ATTACHMENT_BYTES;
      if (tooMany || tooLarge) {
        if (file) file.selected = false;
        input.checked = false;
        setError(tooMany ? 'Höchstens fünf Dateien anhängen.' : 'Die Anhänge dürfen zusammen höchstens 5 MB groß sein.');
      } else setError('');
      updateSummary();
    }));
    uploadList.querySelectorAll('[data-upload-remove]').forEach((button) => button.addEventListener('click', async () => {
      button.disabled = true;
      removingUpload = true;
      updateSummary();
      try {
        await store.deleteMailComposerAttachment(button.dataset.uploadRemove);
        const previewUrl = inlineImagePreviewUrls.get(button.dataset.uploadRemove);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        inlineImagePreviewUrls.delete(button.dataset.uploadRemove);
        uploadedFiles = uploadedFiles.filter((item) => item.id !== button.dataset.uploadRemove);
        renderUploaded();
        updateSummary();
      } catch (error) { setError(error?.message || 'Datei konnte nicht entfernt werden.'); button.disabled = false; }
      finally { removingUpload = false; updateSummary(); }
    }));
    updateSummary();
  };

  app.querySelectorAll('[data-mail-document]').forEach((input) => input.addEventListener('change', () => {
    const tooMany = totalAttachmentCount() > MAX_ATTACHMENTS;
    const tooLarge = totalAttachmentBytes() > MAX_ATTACHMENT_BYTES;
    if (tooMany || tooLarge) {
      input.checked = false;
      setError(tooMany ? 'Höchstens fünf Dateien anhängen.' : 'Die Anhänge dürfen zusammen höchstens 5 MB groß sein.');
    } else setError('');
    updateSummary();
  }));
  profileSelect.addEventListener('change', updateProfilePreview);
  updateProfilePreview();
  seriesToggle.addEventListener('change', () => {
    const active = seriesToggle.checked;
    seriesFields.hidden = !active;
    singleRecipients.hidden = active;
    sendButton.textContent = active ? 'Serienbrief in den Versand geben' : 'E-Mail in den Versand geben';
    app.querySelector('#mc-limit-hint').textContent = active
      ? `Es werden bis zu ${MAX_MAIL_MERGE_RECIPIENTS} einzelne, personalisierte Nachrichten eingereiht.`
      : `Vor dem Versand werden alle Adressen geprüft. Höchstens ${MAX_RECIPIENTS} Empfänger insgesamt.`;
    updateSeriesPreview();
  });
  app.querySelector('#mc-subject').addEventListener('input', updateSeriesPreview);
  seriesFileInput.addEventListener('change', async () => {
    const file = seriesFileInput.files?.[0];
    seriesFileInput.value = '';
    if (!file) return;
    if (file.size < 1 || file.size > MAX_MAIL_MERGE_FILE_BYTES) {
      seriesRecipients = [];
      seriesSummary.textContent = 'Die Datei ist leer oder größer als 1 MB.';
      seriesPreview.hidden = true;
      setError('Bitte eine CSV- oder Excel-Datei bis 1 MB auswählen.');
      return;
    }
    loadingSeries = true;
    updateSummary();
    try {
      seriesRecipients = await parseMailMergeFile(file);
      seriesSummary.textContent = `${seriesRecipients.length} Empfänger geladen. Jede Person erhält eine separate E-Mail.`;
      setError('');
      updateSeriesPreview();
    } catch (error) {
      seriesRecipients = [];
      seriesSummary.textContent = 'Empfängerliste konnte nicht geladen werden.';
      seriesPreview.hidden = true;
      setError(error?.message || 'Datei konnte nicht gelesen werden.');
    } finally {
      loadingSeries = false;
      updateSummary();
    }
  });

  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    uploading = true;
    updateSummary();
    for (const file of files) {
      if (!ALLOWED_MIME.has(file.type)) { setError(`Dateityp von „${file.name}“ wird nicht unterstützt.`); continue; }
      if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) { setError(`„${file.name}“ ist leer oder größer als 5 MB.`); continue; }
      if (totalAttachmentCount() >= MAX_ATTACHMENTS || totalAttachmentBytes() + file.size > MAX_ATTACHMENT_BYTES) { setError('Höchstens fünf Anhänge mit zusammen maximal 5 MB sind erlaubt.'); continue; }
      try {
        const uploaded = await store.uploadMailComposerAttachment(file);
        uploadedFiles.push({ ...uploaded, selected: true });
        setError('');
        renderUploaded();
      } catch (error) {
        setError(error?.message || `„${file.name}“ konnte nicht hochgeladen werden.`);
      }
    }
    uploading = false;
    updateSummary();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    setError('');
    const seriesMode = seriesToggle.checked;
    const to = seriesMode ? [] : parseMailRecipients(app.querySelector('#mc-to').value);
    const cc = seriesMode ? [] : parseMailRecipients(app.querySelector('#mc-cc').value);
    const bcc = seriesMode ? [] : parseMailRecipients(app.querySelector('#mc-bcc').value);
    const all = [...to, ...cc, ...bcc];
    if (seriesMode) {
      if (!seriesRecipients.length) return setError('Bitte eine gültige CSV- oder Excel-Empfängerliste laden.');
    } else {
      if (!all.length) return setError('Bitte mindestens eine gültige Empfängeradresse in An, CC oder BCC eingeben.');
      if (all.some((address) => !isMailAddress(address))) return setError('Mindestens eine E-Mail-Adresse ist ungültig. Trenne Adressen mit Komma oder Semikolon.');
      if (all.length > MAX_RECIPIENTS) return setError(`Es sind höchstens ${MAX_RECIPIENTS} Empfänger pro Nachricht zulässig.`);
      if (new Set(all.map((address) => address.toLowerCase())).size !== all.length) return setError('Eine E-Mail-Adresse darf nur einmal über An, CC oder BCC eingetragen werden.');
    }
    const subject = app.querySelector('#mc-subject').value.trim();
    const bodyHtml = mailEditorHtml(bodyEditor);
    const bodyText = `${RICH_MAIL_BODY_PREFIX}${bodyHtml}`;
    const plainBodyText = mailHtmlPlainText(bodyHtml);
    const inlineIds = inlineMailImageIds(bodyHtml);
    const selectedUploadIds = new Set(selectedUploads().map((file) => file.id));
    if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return setError('Bitte einen gültigen Betreff eingeben (maximal 200 Zeichen).');
    if ((!plainBodyText && !inlineIds.length) || bodyText.length > 20000) return setError('Bitte eine Nachricht eingeben (maximal 20.000 Zeichen einschließlich Formatierung).');
    if (inlineIds.some((id) => !selectedUploadIds.has(id))) return setError('Ein eingebettetes Bild fehlt in der Anhangsliste. Bitte erneut einbetten oder wieder hinzufügen.');
    if (uploading) return setError('Bitte warten, bis die Anhänge hochgeladen wurden.');
    if (removingUpload) return setError('Bitte warten, bis der Anhang entfernt wurde.');
    if (totalAttachmentCount() > MAX_ATTACHMENTS || totalAttachmentBytes() > MAX_ATTACHMENT_BYTES) return setError('Bitte die Anhangsgrenze von fünf Dateien und 5 MB einhalten.');
    sendButton.disabled = true;
    sendButton.textContent = 'Wird eingereiht …';
    try {
      const documentIds = selectedDocuments().map((item) => item.id);
      const uploadIds = selectedUploads().map((item) => item.id);
      if (seriesMode) {
        if (!window.confirm(`Es werden ${seriesRecipients.length} einzelne E-Mails versendet. Jede Person sieht nur die eigene Adresse. Fortfahren?`)) {
          sendButton.disabled = false;
          sendButton.textContent = 'Serienbrief in den Versand geben';
          return;
        }
        setSubmitting(true);
        await store.queueComposerSeriesMail({
          recipients: seriesRecipients, profileId: profileSelect.value, subjectTemplate: subject, bodyTemplate: bodyText,
          documentIds, uploadIds
        });
        setNotice('ok', `Der Serienbrief mit ${seriesRecipients.length} persönlichen Nachrichten wurde in die Versandwarteschlange gestellt.`);
      } else {
        setSubmitting(true);
        await store.queueComposerMail({ to, cc, bcc, profileId: profileSelect.value, subject, bodyText, documentIds, uploadIds });
        setNotice('ok', 'Die Nachricht wurde sicher in die Versandwarteschlange gestellt.');
      }
      inlineImagePreviewUrls.forEach((url) => URL.revokeObjectURL(url));
      await renderMailComposer(app, store, setNotice);
    } catch (error) {
      setSubmitting(false);
      setError(error?.message || 'Die Nachricht konnte nicht eingereiht werden.');
      sendButton.disabled = false;
      sendButton.textContent = seriesToggle.checked ? 'Serienbrief in den Versand geben' : 'E-Mail in den Versand geben';
    }
  });
  app.querySelector('#mc-refresh-history').addEventListener('click', () => renderMailComposer(app, store, setNotice));
}
