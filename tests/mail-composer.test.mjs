import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isMailAddress, parseMailRecipients, parseMailMergeCsv, parseMailMergeRows, parseMailMergeFile, personalizeMailMergeTemplate, MAX_MAIL_MERGE_RECIPIENTS } from '../assets/js/mail-composer.js';

const migration = await readFile(new URL('../supabase/migration-mail-composer.sql', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../.github/workflows/booking-notifications.yml', import.meta.url), 'utf8');
const composerWorkflow = await readFile(new URL('../.github/workflows/mail-composer.yml', import.meta.url), 'utf8');
const maxMigration = await readFile(new URL('../supabase/migration-mail-composer-max-1000-batch-500.sql', import.meta.url), 'utf8');
const composerWorker = await readFile(new URL('../scripts/send_mail_composer.py', import.meta.url), 'utf8');
const storeSource = await readFile(new URL('../assets/js/data.js', import.meta.url), 'utf8');
const sampleCsv = await readFile(new URL('../assets/templates/serienbrief-empfaenger-beispiel.csv', import.meta.url), 'utf8');
const sampleXlsx = new Uint8Array(await readFile(new URL('../assets/templates/serienbrief-empfaenger-beispiel.xlsx', import.meta.url)));
const sampleXls = new Uint8Array(await readFile(new URL('./fixtures/serienbrief-empfaenger-beispiel.xls', import.meta.url)));
const spreadsheetFile = (name, bytes) => ({ name, size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
const sampleXlsxFile = (name = 'empfaenger.xlsx') => spreadsheetFile(name, sampleXlsx);

test('accepts one recipient and trims comma- and semicolon-separated lists', () => {
  assert.deepEqual(parseMailRecipients('  person@example.org  '), ['person@example.org']);
  assert.deepEqual(parseMailRecipients('one@example.org, two@example.org; three@example.org'), [
    'one@example.org', 'two@example.org', 'three@example.org'
  ]);
});

test('rejects malformed recipient addresses', () => {
  assert.equal(isMailAddress('person@example.org'), true);
  assert.equal(isMailAddress('not-an-address'), false);
  assert.equal(isMailAddress('one@example.org,two@example.org'), false);
});

test('database enforces editor access and attachment limits server-side', () => {
  assert.match(migration, /public\.is_editor\(\)/);
  assert.match(migration, /cardinality\(v_documents\) \+ cardinality\(v_uploads\) > 5/);
  assert.match(migration, /v_doc_bytes \+ v_upload_bytes > 5242880/);
  assert.match(migration, /order by upload\.id for update/i);
  assert.match(migration, /for share/i);
});

test('mail composer history policies are defined once and limited to owners/admins', () => {
  assert.equal((migration.match(/create policy mail_composer_outbox_creator_read/g) || []).length, 1);
  assert.equal((migration.match(/create policy mail_composer_uploads_creator_read/g) || []).length, 1);
  assert.match(migration, /created_by = auth\.uid\(\) or public\.is_admin\(\)/);
});

test('paced personal-mail workflow is separate from bookings and reminders', () => {
  assert.doesNotMatch(workflow, /send_mail_composer\.py/);
  assert.match(composerWorkflow, /schedule:[\s\S]*?cron: \"\*\/5 \* \* \* \*\"/);
  assert.match(composerWorkflow, /workflow_dispatch/);
  assert.match(composerWorkflow, /timeout-minutes: 240/);
  assert.match(composerWorkflow, /STRATO_SMTP_USER:[\s\S]*?STRATO_SMTP_PASSWORD:[\s\S]*?python3 scripts\/send_mail_composer\.py/);
  assert.match(composerWorker, /MAX_BATCH_SIZE = 500/);
  assert.match(composerWorker, /SEND_INTERVAL_SECONDS = 20/);
  assert.match(composerWorker, /claim_outbox\(MAX_BATCH_SIZE\)/);
  assert.match(composerWorker, /time\.sleep\(SEND_INTERVAL_SECONDS\)/);
  assert.equal(MAX_MAIL_MERGE_RECIPIENTS, 1000);
  assert.match(maxMigration, /limit greatest\(1, least\(coalesce\(p_limit, 25\), 500\)\)/);
  assert.match(maxMigration, /recipient_count between 1 and 1000/);
  assert.match(maxMigration, /campaign_size between 1 and 1000/);
  assert.match(maxMigration, /v_recipient_count > 1000/);
});


test('loads the provided German CSV sample and normalizes its recipients', () => {
  const recipients = parseMailMergeCsv(sampleCsv);
  assert.equal(recipients.length, 2);
  assert.deepEqual(recipients[0], {
    salutation: 'Frau', first_name: 'Maria', last_name: 'Muster',
    name: 'Maria Muster', email: 'maria.muster@example.org'
  });
});

test('reads the Excel example from its first worksheet and normalizes recipients', async () => {
  const recipients = await parseMailMergeFile(sampleXlsxFile());
  assert.equal(recipients.length, 2);
  assert.deepEqual(recipients[0], {
    salutation: 'Frau', first_name: 'Maria', last_name: 'Muster',
    name: 'Maria Muster', email: 'maria.muster@example.org'
  });
});

test('offers downloadable CSV, XLSX and legacy XLS sample files', async () => {
  const composer = await readFile(new URL('../assets/js/mail-composer.js', import.meta.url), 'utf8');
  const downloadableXls = new Uint8Array(await readFile(new URL('../assets/templates/serienbrief-empfaenger-beispiel.xls', import.meta.url)));
  assert.match(composer, /mailMergeSampleCsvUrl/);
  assert.match(composer, /mailMergeSampleXlsxUrl/);
  assert.match(composer, /mailMergeSampleXlsUrl/);
  assert.match(composer, /download>CSV/);
  assert.match(composer, /download>Excel \(\.xlsx\)/);
  assert.match(composer, /download>Excel 97–2003 \(\.xls\)/);
  assert.ok(downloadableXls.byteLength > 0);
  const recipients = await parseMailMergeFile(spreadsheetFile('serienbrief-empfaenger-beispiel.xls', downloadableXls));
  assert.equal(recipients.length, 2);
});

test('reads legacy XLS files and dispatches CSV uploads', async () => {
  const recipients = await parseMailMergeFile(spreadsheetFile('empfaenger.xls', sampleXls));
  assert.equal(recipients.length, 2);
  assert.equal(recipients[0].email, 'maria.muster@example.org');
  const csv = { name: 'empfaenger.csv', size: sampleCsv.length, text: async () => sampleCsv };
  assert.equal((await parseMailMergeFile(csv)).length, 2);
});

test('rejects oversized or unsupported recipient files', async () => {
  const csv = { name: 'empfaenger.csv', size: sampleCsv.length, text: async () => sampleCsv };
  assert.equal((await parseMailMergeFile(csv)).length, 2);
  await assert.rejects(() => parseMailMergeFile({ ...csv, name: 'empfaenger.txt' }), /CSV-, XLS- oder XLSX-Datei/);
  await assert.rejects(() => parseMailMergeFile({ ...csv, size: 1024 * 1024 + 1 }), /größer als 1 MB/);
});

test('mail editor exposes rich formatting, inline images, attachments, and signature insertion', async () => {
  const composer = await readFile(new URL('../assets/js/mail-composer.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../assets/css/style.css', import.meta.url), 'utf8');
  for (const command of ['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList']) {
    assert.match(composer, new RegExp(`data-rich-command="${command}"`));
  }
  for (const control of ['Link', 'Bild einbetten', 'Anhang hinzufügen', 'Signatur einfügen']) assert.ok(composer.includes(control));
  assert.match(composer, /contenteditable="true"/);
  assert.match(composer, /vfb-mail-html-v1/);
  assert.match(styles, /\.mail-rich-toolbar/);
});

test('series template escaping protects recipient values in rich HTML messages', () => {
  assert.match(migration, /left\(btrim\(p_body_template\), char_length\('<!--vfb-mail-html-v1-->'\)\)/);
  assert.match(migration, /replace\(v_salutation, '&', '&amp;'\)/);
  assert.match(migration, /replace\(v_first_name, '&', '&amp;'\)/);
  assert.match(migration, /chr\(34\), '&quot;'/);
  assert.match(migration, /chr\(39\), '&#39;'/);
});

test('validates shared row data and advertises the supported spreadsheet formats', async () => {
  const normalized = parseMailMergeRows([
    ['Anrede', 'Vorname', 'Nachname', 'E-Mail-Adresse'],
    ['Frau', 'Anna', 'Beispiel', 'anna@example.org']
  ], 'Excel');
  assert.equal(normalized[0].name, 'Anna Beispiel');
  assert.throws(() => parseMailMergeRows([['Anrede', 'Name', 'E-Mail-Adresse']], 'Excel'), /Excel-Datei braucht/);
  const composer = await readFile(new URL('../assets/js/mail-composer.js', import.meta.url), 'utf8');
  assert.match(composer, /\.xls,\.xlsx/);
  assert.match(composer, /erste Tabellenblatt und die erste Zeile als Kopfzeile/);
});

test('parses comma CSV with quoted names and rejects missing, duplicate, or invalid recipients', () => {
  const recipients = parseMailMergeCsv('Anrede,Vorname,Nachname,E-Mail-Adresse\nFrau,"Anna, Luise",Beispiel,anna@example.org');
  assert.equal(recipients[0].first_name, 'Anna, Luise');
  assert.throws(() => parseMailMergeCsv('Anrede;Name;E-Mail-Adresse\nFrau;Ohne Mail;'), /E-Mail-Adresse/);
  assert.throws(() => parseMailMergeCsv('Anrede;Name;E-Mail-Adresse\nFrau;Doppelt;a@example.org\nHerr;Doppelt;a@example.org'), /doppelt/);
  assert.throws(() => parseMailMergeCsv('Anrede;Name;E-Mail-Adresse\nFrau;Falsch;keine-mail'), /ungültig/);
});

test('personalizes all supported placeholders and enforces the 1,000-recipient ceiling', () => {
  const recipient = { salutation: 'Herr', first_name: 'Max', last_name: 'Beispiel', name: 'Max Beispiel' };
  assert.equal(personalizeMailMergeTemplate('{{Anrede}} {{Name}} / {{Vorname}} {{Nachname}}', recipient), 'Herr Max Beispiel / Max Beispiel');
  const rows = ['Anrede;Name;E-Mail-Adresse', ...Array.from({ length: MAX_MAIL_MERGE_RECIPIENTS + 1 }, (_, index) => `Frau;Person ${index};person${index}@example.org`)];
  assert.throws(() => parseMailMergeCsv(rows.join('\n')), /höchstens 1000/i);
});

test('server queues a series as independent, grouped outbox messages', () => {
  assert.match(migration, /create or replace function public\.queue_mail_composer_series/);
  assert.match(migration, /array\[v_email\], '\{\}'::text\[\], '\{\}'::text\[\]/);
  assert.match(migration, /campaign_size/);
  assert.match(migration, /queued_campaign_id/);
  assert.match(migration, /grant execute on function public\.queue_mail_composer_series/);
});


test('client queues campaigns through the dedicated secured RPC', () => {
  assert.match(storeSource, /queueComposerSeriesMail[\s\S]*?rpc\/queue_mail_composer_series/);
  assert.match(storeSource, /p_recipients: recipients/);
  assert.match(storeSource, /p_subject_template: subjectTemplate/);
});
