const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
const ALLOWED_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const MAIL_FROM = 'vfb-app@vfb-groetzingen.de';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
export const isMailAddress = (value) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(value);
export const parseMailRecipients = (value) => String(value || '').split(/[;,\r\n]+/).map((part) => part.trim()).filter(Boolean);
const formatBytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const formatDate = (value) => value ? new Date(value).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';

function signatureToPlain(source) {
  const element = document.createElement('div');
  element.innerHTML = String(source || '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6])\s*>/gi, '\n\n');
  return (element.textContent || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function statusText(status) {
  return ({ pending: 'Warteschlange', sending: 'Wird versendet', sent: 'Versendet', failed: 'Fehler' })[status] || status || '–';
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
  const signature = signatureToPlain(config?.event_signature_html ?? 'Mit freundlichen Grüßen\nVfB Grötzingen\n\nInternet: http://www.vfb-groetzingen.de/');
  const docOptions = documents.map((item) => `<label class="check mail-document-option"><input type="checkbox" data-mail-document="${esc(item.id)}"><span><strong>${esc(item.title)}</strong><small>${esc(item.file_name)} · ${(Number(item.file_size || 0) / 1024).toFixed(0)} KB</small></span></label>`).join('');
  const historyRows = history.map((item) => {
    const recipientCount = [...(item.to_addresses || []), ...(item.cc_addresses || []), ...(item.bcc_addresses || [])].length;
    return `<tr><td>${esc(formatDate(item.created_at))}</td><td><strong>${esc(item.subject)}</strong><small>${recipientCount} Empfänger</small></td><td><span class="mail-status mail-status-${esc(item.status)}">${esc(statusText(item.status))}</span>${item.error ? `<small class="notice-error">${esc(item.error)}</small>` : ''}</td></tr>`;
  }).join('');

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
          <div class="mail-recipient-grid">
            <div class="field mail-recipient-wide"><label for="mc-to">An</label><textarea id="mc-to" class="input" rows="2" placeholder="mail@gmail.de, mail@web.de"></textarea><p class="hint">Direkt adressierte Empfänger.</p></div>
            <div class="field"><label for="mc-cc">CC</label><textarea id="mc-cc" class="input" rows="2" placeholder="mail@gmx.de; mail@web.de"></textarea><p class="hint">Alle Empfänger sehen diese Kopien.</p></div>
            <div class="field"><label for="mc-bcc">BCC (Blindkopie)</label><textarea id="mc-bcc" class="input" rows="2" placeholder="mail@gmail.de"></textarea><p class="hint">Adressen bleiben für andere Empfänger verborgen.</p></div>
          </div>
          <p class="hint mail-address-examples">Beispiele: <code>mail@gmail.de</code> · <code>mail@gmail.de, mail@web.de</code> · <code>mail@gmail.de; mail@web.de</code></p>
        </div>
        <div class="mail-panel">
          <div class="mail-panel-heading"><div><span class="mail-step">02</span><h2>Nachricht</h2></div><p>Die globale Signatur wird vorab eingesetzt und kann hier bearbeitet werden.</p></div>
          <div class="field"><label for="mc-subject">Betreff</label><input id="mc-subject" class="input" maxlength="200" placeholder="Betreff der Nachricht" required></div>
          <div class="field"><label for="mc-body">Nachricht und Signatur</label><textarea id="mc-body" class="input mail-body-input" rows="14" maxlength="20000" required>${esc(signature)}</textarea><p class="hint">Der Text wird mit Absätzen und Zeilenumbrüchen versendet.</p></div>
        </div>
        <div class="mail-panel mail-send-panel">
          <p class="msg" id="mc-msg" role="alert" aria-live="assertive"></p>
          <p class="hint">Vor dem Versand werden alle Adressen geprüft. Empfängergrenze: ${MAX_RECIPIENTS} insgesamt.</p>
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
      <div class="mail-history-heading"><div><p class="eyebrow">Letzte 20 Sendungen</p><h2>Versandverlauf</h2></div><button type="button" class="btn btn-small" id="mc-refresh-history">Aktualisieren</button></div>
      ${historyRows ? `<div class="table-wrap"><table class="mail-history-table"><thead><tr><th>Erstellt</th><th>Nachricht</th><th>Status</th></tr></thead><tbody>${historyRows}</tbody></table></div>` : '<p class="empty">Noch keine Nachrichten versendet.</p>'}
    </section>`;

  const form = app.querySelector('#mail-composer-form');
  const message = app.querySelector('#mc-msg');
  const sendButton = app.querySelector('#mc-send');
  const fileInput = app.querySelector('#mc-files');
  const uploadList = app.querySelector('#mc-upload-list');
  const summary = app.querySelector('#mc-attachment-summary');
  const profileSelect = app.querySelector('#mc-profile');
  let uploadedFiles = [];
  let uploading = false;

  const selectedDocuments = () => [...app.querySelectorAll('[data-mail-document]:checked')].map((input) => documents.find((doc) => doc.id === input.dataset.mailDocument)).filter(Boolean);
  const selectedUploads = () => uploadedFiles.filter((file) => file.selected);
  const totalAttachmentBytes = () => selectedDocuments().reduce((sum, item) => sum + Number(item.file_size || 0), 0)
    + selectedUploads().reduce((sum, item) => sum + Number(item.file_size || 0), 0);
  const totalAttachmentCount = () => selectedDocuments().length + selectedUploads().length;
  const setError = (text) => { message.textContent = text || ''; };
  const updateSummary = () => {
    const count = totalAttachmentCount();
    const size = totalAttachmentBytes();
    summary.textContent = `${count} von ${MAX_ATTACHMENTS} Dateien · ${formatBytes(size)} von 5 MB`;
    summary.classList.toggle('is-error', count > MAX_ATTACHMENTS || size > MAX_ATTACHMENT_BYTES);
    app.querySelectorAll('[data-mail-document]').forEach((input) => {
      input.disabled = !input.checked && count >= MAX_ATTACHMENTS;
    });
    sendButton.disabled = uploading;
  };
  const updateProfilePreview = () => {
    const profile = usableProfiles.find((item) => item.id === profileSelect.value);
    app.querySelector('#mc-profile-preview').textContent = profile ? `Anzeigename: ${profile.display_name || profile.label || 'VfB Grötzingen'} · Antworten an: ${profile.reply_to}` : '';
  };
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
      try {
        await store.deleteMailComposerAttachment(button.dataset.uploadRemove);
        uploadedFiles = uploadedFiles.filter((item) => item.id !== button.dataset.uploadRemove);
        renderUploaded();
        updateSummary();
      } catch (error) { setError(error?.message || 'Datei konnte nicht entfernt werden.'); button.disabled = false; }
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
    setError('');
    const to = parseMailRecipients(app.querySelector('#mc-to').value);
    const cc = parseMailRecipients(app.querySelector('#mc-cc').value);
    const bcc = parseMailRecipients(app.querySelector('#mc-bcc').value);
    const all = [...to, ...cc, ...bcc];
    if (!all.length) return setError('Bitte mindestens eine gültige Empfängeradresse in An, CC oder BCC eingeben.');
    if (all.some((address) => !isMailAddress(address))) return setError('Mindestens eine E-Mail-Adresse ist ungültig. Trenne Adressen mit Komma oder Semikolon.');
    if (all.length > MAX_RECIPIENTS) return setError(`Es sind höchstens ${MAX_RECIPIENTS} Empfänger pro Nachricht zulässig.`);
    if (new Set(all.map((address) => address.toLowerCase())).size !== all.length) return setError('Eine E-Mail-Adresse darf nur einmal über An, CC oder BCC eingetragen werden.');
    const subject = app.querySelector('#mc-subject').value.trim();
    const bodyText = app.querySelector('#mc-body').value.trim();
    if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return setError('Bitte einen gültigen Betreff eingeben (maximal 200 Zeichen).');
    if (!bodyText || bodyText.length > 20000) return setError('Bitte einen Nachrichtentext eingeben (maximal 20.000 Zeichen).');
    if (uploading) return setError('Bitte warten, bis die Anhänge hochgeladen wurden.');
    if (totalAttachmentCount() > MAX_ATTACHMENTS || totalAttachmentBytes() > MAX_ATTACHMENT_BYTES) return setError('Bitte die Anhangsgrenze von fünf Dateien und 5 MB einhalten.');
    sendButton.disabled = true;
    sendButton.textContent = 'Wird eingereiht …';
    try {
      await store.queueComposerMail({
        to, cc, bcc, profileId: profileSelect.value, subject, bodyText,
        documentIds: selectedDocuments().map((item) => item.id),
        uploadIds: selectedUploads().map((item) => item.id)
      });
      setNotice('ok', 'Die Nachricht wurde sicher in die Versandwarteschlange gestellt.');
      await renderMailComposer(app, store, setNotice);
    } catch (error) {
      setError(error?.message || 'Die Nachricht konnte nicht eingereiht werden.');
      sendButton.disabled = false;
      sendButton.textContent = 'E-Mail in den Versand geben';
    }
  });
  app.querySelector('#mc-refresh-history').addEventListener('click', () => renderMailComposer(app, store, setNotice));
}
