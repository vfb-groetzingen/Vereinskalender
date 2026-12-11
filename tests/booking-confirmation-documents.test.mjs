import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const data = readFileSync(new URL('../assets/js/data.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../scripts/send_booking_notifications.py', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migration-booking-confirmation-documents.sql', import.meta.url), 'utf8');

test('Buchungsformular zeigt Ablagedokumente nur mit Kontakt-E-Mail und begrenzt Auswahl', () => {
  assert.match(app, /Dokumente zur Buchungsbestätigung/);
  assert.match(app, /getEventDocuments\(\{ activeOnly: false \}\)/);
  assert.match(app, /documentsSection\.hidden = isEventCategory\(\) \|\| !contactEmailInput\.value\.trim\(\)/);
  assert.match(app, /MAX_BOOKING_DOCUMENTS = 5/);
  assert.match(app, /MAX_BOOKING_DOCUMENT_BYTES = 5 \* 1024 \* 1024/);
  assert.match(app, /confirmation_document_ids: confirmationDocumentIds/);
});

test('Speicherung deckt einzelne Buchungen und beide fortlaufenden Serien-RPCs ab', () => {
  assert.equal((data.match(/p_confirmation_document_ids: rule\.confirmation_document_ids \|\| \[\]/g) || []).length, 2);
  assert.match(data, /confirmation_document_ids: \[\.\.\.\(series\.confirmation_document_ids \|\| \[\]\)\]/);
});

test('Versandworker lädt Dokumente nur für Bestätigungen', () => {
  assert.match(worker, /load_confirmation_documents\(item\) if item\.get\("kind"\) == "confirmation" else \[\]/);
  assert.match(worker, /storage\/v1\/object\/event-documents/);
  assert.match(worker, /MAX_ATTACHMENT_BYTES = 5 \* 1024 \* 1024/);
  assert.match(worker, /MAX_BOOKING_ATTACHMENTS = 5/);
});

test('Migration validiert Auswahl und überträgt Dokumente in fortlaufende Termine', () => {
  assert.match(migration, /add column if not exists confirmation_document_ids uuid\[\] not null default '\{\}'/);
  assert.match(migration, /before insert or update of confirmation_document_ids on public\.bookings/);
  assert.match(migration, /before insert or update of confirmation_document_ids on public\.booking_series/);
  assert.match(migration, /s\.confirmation_document_ids, s\.id, v_index/);
  assert.match(migration, /drop constraint if exists booking_series_end_range_valid/);
  assert.match(migration, /migration-multiday-calendar-entries\.sql/);
  assert.match(migration, /p_end_day_offset integer/);
});
