import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../assets/js/app.js', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/migration-audit-events-and-booking-mail-types.sql', import.meta.url), 'utf8');

test('Kalenderereignisse werden bei Erstellung, Aenderung und Loeschung protokolliert', () => {
  assert.match(migration, /after insert or update or delete on public\.annual_email_events/);
  assert.match(migration, /'annual_event', v_id, v_before, v_after/);
  assert.match(migration, /v_action := 'created'/);
  assert.match(migration, /v_action := 'updated'/);
  assert.match(migration, /v_action := 'deleted'/);
  assert.match(migration, /v_after - 'updated_at'\) is not distinct from \(v_before - 'updated_at'/);
  assert.match(app, /annual_event: 'Kalenderereignis'/);
});

test('Buchungs-Mailstatus protokolliert Versandtyp, Empfaenger und Termindaten', () => {
  assert.match(migration, /after insert or update on public\.booking_email_outbox/);
  assert.match(migration, /'kind', new\.kind/);
  assert.match(migration, /'recipient', new\.recipient/);
  assert.match(migration, /when 'sending' then 'mail_sending'/);
  assert.match(migration, /when 'sent' then 'mail_sent'/);
  assert.match(migration, /when 'failed' then 'mail_failed'/);
  assert.match(migration, /when 'skipped' then 'mail_skipped'/);
  assert.match(migration, /'booking_email', new\.id::text, v_snapshot/);
  assert.match(migration, /where o\.status = 'sent'/);
  assert.match(migration, /o\.sent_at, o\.updated_at, o\.created_at/);
  assert.match(app, /booking_email: 'Buchungs-E-Mail'/);
  assert.match(app, /isBookingEmailDelivery/);
  assert.match(app, /Typ: \$\{auditMailKindLabel\(snapshot\.kind\)\}/);
});

test('Bekannte Buchungs-Mailtypen werden lesbar angezeigt', () => {
  assert.match(app, /confirmation: 'Buchungsbestätigung'/);
  assert.match(app, /changed: 'Änderungsmitteilung'/);
  assert.match(app, /cancelled: 'Absage'/);
  assert.match(app, /reminder: 'Erinnerung'/);
  assert.match(app, /mail_sent: 'Versand erfolgreich'/);
  assert.match(app, /mail_failed: 'Versand fehlgeschlagen'/);
});
