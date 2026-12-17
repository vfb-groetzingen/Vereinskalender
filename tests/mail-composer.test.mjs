import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isMailAddress, parseMailRecipients } from '../assets/js/mail-composer.js';

const migration = await readFile(new URL('../supabase/migration-mail-composer.sql', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../.github/workflows/booking-notifications.yml', import.meta.url), 'utf8');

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

test('existing workflow invokes the composer worker with the existing SMTP secrets', () => {
  assert.match(workflow, /Persönliche Composer-Mails verarbeiten[\s\S]*?if: always\(\)[\s\S]*?STRATO_SMTP_USER:[\s\S]*?STRATO_SMTP_PASSWORD:[\s\S]*?python3 scripts\/send_mail_composer\.py/);
});
