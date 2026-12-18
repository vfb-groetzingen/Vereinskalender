-- Geschützter E-Mail-Composer für Bearbeiter und Administratoren.
-- Nach allen bestehenden Mail-/Dokumenten-Migrationen aus dem Projektpaket ausführen,
-- insbesondere nach migration-admin-configuration-communications.sql, den Ereignis-Mail-
-- migrationen und migration-continuous-booking-series.sql. Direkt davor muss
-- migration-booking-confirmation-documents.sql ausgeführt worden sein.

begin;

create extension if not exists pg_cron;

do $preflight$
begin
  if to_regclass('public.site_configuration') is null or to_regclass('public.event_documents') is null
     or to_regclass('public.annual_email_events') is null then
    raise exception 'Mailprofile, Ereignis-Mails oder Dokumentenablage fehlen. Zuerst die vorhandenen Mail- und Dokumentenmigrationen ausführen.';
  end if;
  if to_regclass('public.bookings') is null or to_regclass('public.booking_series') is null then
    raise exception 'Buchungstabellen fehlen. Zuerst die bestehenden Buchungsmigrationen einschließlich migration-booking-confirmation-documents.sql ausführen.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_configuration' and column_name = 'mail_profiles')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'site_configuration' and column_name = 'event_signature_html')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'annual_email_events' and column_name = 'document_ids')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bookings' and column_name = 'confirmation_document_ids')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'booking_series' and column_name = 'confirmation_document_ids') then
    raise exception 'Erforderliche Mailprofil-, Signatur- oder Buchungsanhang-Spalten fehlen. Migrationen in der dokumentierten Reihenfolge ausführen.';
  end if;
end;
$preflight$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mail-composer-files', 'mail-composer-files', false, 5242880,
        array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists mail_composer_files_editor_read on storage.objects;
create policy mail_composer_files_editor_read on storage.objects
  for select to authenticated using (
    bucket_id = 'mail-composer-files' and public.is_editor()
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists mail_composer_files_editor_insert on storage.objects;
create policy mail_composer_files_editor_insert on storage.objects
  for insert to authenticated with check (
    bucket_id = 'mail-composer-files' and public.is_editor()
    and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists mail_composer_files_editor_delete on storage.objects;
create policy mail_composer_files_editor_delete on storage.objects
  for delete to authenticated using (
    bucket_id = 'mail-composer-files' and public.is_editor()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create table if not exists public.mail_composer_campaigns (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  recipient_count integer not null check (recipient_count between 1 and 1000),
  subject_template text not null check (char_length(subject_template) between 1 and 200),
  upload_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.mail_composer_outbox (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users(id) on delete set null,
  sender_display_name text not null check (char_length(sender_display_name) between 1 and 100),
  reply_to_email text not null check (char_length(reply_to_email) between 3 and 254),
  to_addresses text[] not null default '{}',
  cc_addresses text[] not null default '{}',
  bcc_addresses text[] not null default '{}',
  subject text not null check (char_length(subject) between 1 and 200),
  body_text text not null check (char_length(body_text) between 1 and 20000),
  document_ids uuid[] not null default '{}',
  upload_ids uuid[] not null default '{}',
  campaign_id uuid references public.mail_composer_campaigns(id) on delete set null,
  campaign_size integer check (campaign_size between 1 and 1000),
  campaign_label text,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  error text,
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  constraint mail_composer_subject_single_line check (position(chr(10) in subject) = 0 and position(chr(13) in subject) = 0)
);
alter table public.mail_composer_outbox alter column created_by drop not null;
alter table public.mail_composer_outbox
  add column if not exists campaign_id uuid references public.mail_composer_campaigns(id) on delete set null,
  add column if not exists campaign_size integer,
  add column if not exists campaign_label text;

create index if not exists mail_composer_outbox_campaign_idx
  on public.mail_composer_outbox(campaign_id, created_at desc) where campaign_id is not null;
create index if not exists mail_composer_outbox_pending_idx
  on public.mail_composer_outbox(next_attempt_at, created_at) where status = 'pending';
create index if not exists mail_composer_outbox_creator_idx
  on public.mail_composer_outbox(created_by, created_at desc);

create table if not exists public.mail_composer_uploads (
  id uuid primary key,
  created_by uuid not null references auth.users(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size integer not null check (file_size between 1 and 5242880),
  queued_mail_id uuid references public.mail_composer_outbox(id) on delete set null,
  queued_campaign_id uuid references public.mail_composer_campaigns(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '1 day')
);
alter table public.mail_composer_uploads
  add column if not exists queued_campaign_id uuid references public.mail_composer_campaigns(id) on delete set null;
alter table public.mail_composer_uploads drop constraint if exists mail_composer_uploads_one_queue_target;
alter table public.mail_composer_uploads add constraint mail_composer_uploads_one_queue_target
  check (not (queued_mail_id is not null and queued_campaign_id is not null));
create index if not exists mail_composer_uploads_expiry_idx on public.mail_composer_uploads(expires_at);
create index if not exists mail_composer_uploads_campaign_idx on public.mail_composer_uploads(queued_campaign_id) where queued_campaign_id is not null;

alter table public.mail_composer_campaigns enable row level security;
alter table public.mail_composer_outbox enable row level security;
alter table public.mail_composer_uploads enable row level security;
revoke all on public.mail_composer_campaigns from anon, authenticated;
revoke all on public.mail_composer_outbox from anon, authenticated;
revoke all on public.mail_composer_uploads from anon, authenticated;
grant select on public.mail_composer_campaigns to authenticated;
grant select on public.mail_composer_outbox to authenticated;
grant select on public.mail_composer_uploads to authenticated;
grant select, insert, update, delete on public.mail_composer_campaigns to service_role;
grant select, insert, update, delete on public.mail_composer_outbox to service_role;
grant select, insert, update, delete on public.mail_composer_uploads to service_role;

drop policy if exists mail_composer_campaigns_creator_read on public.mail_composer_campaigns;
create policy mail_composer_campaigns_creator_read on public.mail_composer_campaigns
  for select to authenticated using (public.is_editor() and (created_by = auth.uid() or public.is_admin()));
drop policy if exists mail_composer_outbox_creator_read on public.mail_composer_outbox;
create policy mail_composer_outbox_creator_read on public.mail_composer_outbox
  for select to authenticated using (public.is_editor() and (created_by = auth.uid() or public.is_admin()));
drop policy if exists mail_composer_uploads_creator_read on public.mail_composer_uploads;
create policy mail_composer_uploads_creator_read on public.mail_composer_uploads
  for select to authenticated using (public.is_editor() and created_by = auth.uid());

create or replace function public.register_mail_composer_upload(
  p_upload_id uuid,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_file_size integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result public.mail_composer_uploads;
begin
  if not public.is_editor() or auth.uid() is null then
    raise exception 'Nur angemeldete Bearbeiter und Administratoren können Anhänge hochladen.' using errcode = '42501';
  end if;
  if p_upload_id is null or p_storage_path is null
     or p_storage_path !~ ('^' || auth.uid()::text || '/' || p_upload_id::text || '/[^/]+$')
     or p_storage_path like '%..%'
     or p_file_name is null or char_length(p_file_name) not between 1 and 200
     or p_mime_type not in ('application/pdf','image/jpeg','image/png','image/webp')
     or p_file_size not between 1 and 5242880 then
    raise exception 'Datei oder Speicherpfad ist ungültig.' using errcode = '22023';
  end if;
  insert into public.mail_composer_uploads(id, created_by, storage_path, file_name, mime_type, file_size)
  values (p_upload_id, auth.uid(), p_storage_path, p_file_name, p_mime_type, p_file_size)
  returning * into v_result;
  return jsonb_build_object(
    'id', v_result.id, 'file_name', v_result.file_name, 'mime_type', v_result.mime_type,
    'file_size', v_result.file_size, 'storage_path', v_result.storage_path
  );
end;
$$;

create or replace function public.release_mail_composer_upload(p_upload_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_editor() or auth.uid() is null then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  delete from public.mail_composer_uploads
   where id = p_upload_id and created_by = auth.uid()
     and queued_mail_id is null and queued_campaign_id is null;
  if not found then raise exception 'Anhang ist nicht mehr verfügbar oder bereits in einer Mail.' using errcode = 'P0002'; end if;
end;
$$;

create or replace function public.queue_mail_composer_message(
  p_to_addresses text[],
  p_cc_addresses text[],
  p_bcc_addresses text[],
  p_profile_id text,
  p_subject text,
  p_body_text text,
  p_document_ids uuid[],
  p_upload_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_to text[] := coalesce(p_to_addresses, '{}'::text[]);
  v_cc text[] := coalesce(p_cc_addresses, '{}'::text[]);
  v_bcc text[] := coalesce(p_bcc_addresses, '{}'::text[]);
  v_all text[];
  v_documents uuid[] := coalesce(p_document_ids, '{}'::uuid[]);
  v_uploads uuid[] := coalesce(p_upload_ids, '{}'::uuid[]);
  v_unique_recipients integer;
  v_unique_documents integer;
  v_unique_uploads integer;
  v_recipient_count integer;
  v_doc_count integer;
  v_upload_count integer;
  v_doc_bytes bigint;
  v_upload_bytes bigint;
  v_profile jsonb;
  v_display_name text;
  v_reply_to text;
  v_mail_id uuid;
begin
  if not public.is_editor() or auth.uid() is null then
    raise exception 'Nur angemeldete Bearbeiter und Administratoren können E-Mails versenden.' using errcode = '42501';
  end if;
  if p_profile_id is null or nullif(btrim(p_subject), '') is null
     or char_length(p_subject) > 200 or position(chr(10) in p_subject) > 0 or position(chr(13) in p_subject) > 0
     or nullif(btrim(p_body_text), '') is null or char_length(p_body_text) > 20000 then
    raise exception 'Betreff oder Nachrichtentext ist ungültig.' using errcode = '22023';
  end if;

  v_all := v_to || v_cc || v_bcc;
  v_recipient_count := cardinality(v_all);
  if v_recipient_count < 1 or v_recipient_count > 50 then
    raise exception 'Es sind ein bis 50 Empfänger zulässig.' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_all) as recipient(address)
    where recipient.address is null or btrim(recipient.address) !~ '^[^[:space:]@,;]+@[^[:space:]@,;]+[.][^[:space:]@,;]+$'
  ) then
    raise exception 'Mindestens eine Empfängeradresse ist ungültig.' using errcode = '22023';
  end if;
  select count(distinct lower(btrim(recipient.address))) into v_unique_recipients
    from unnest(v_all) as recipient(address);
  if v_unique_recipients <> v_recipient_count then
    raise exception 'Eine Empfängeradresse darf nur einmal in An, CC oder BCC vorkommen.' using errcode = '22023';
  end if;
  select array_agg(btrim(address) order by position) into v_to
    from unnest(v_to) with ordinality as recipient(address, position);
  select array_agg(btrim(address) order by position) into v_cc
    from unnest(v_cc) with ordinality as recipient(address, position);
  select array_agg(btrim(address) order by position) into v_bcc
    from unnest(v_bcc) with ordinality as recipient(address, position);
  v_to := coalesce(v_to, '{}'::text[]);
  v_cc := coalesce(v_cc, '{}'::text[]);
  v_bcc := coalesce(v_bcc, '{}'::text[]);

  select profile into v_profile
    from public.site_configuration configuration,
         lateral jsonb_array_elements(coalesce(configuration.mail_profiles, '[]'::jsonb)) as profiles(profile)
   where configuration.singleton and profile->>'id' = p_profile_id
   limit 1;
  if v_profile is null then raise exception 'Das ausgewählte Antwortprofil wurde nicht gefunden.' using errcode = '22023'; end if;
  v_display_name := left(nullif(btrim(v_profile->>'display_name'), ''), 100);
  v_reply_to := btrim(coalesce(v_profile->>'reply_to', ''));
  if v_display_name is null or position(chr(10) in v_display_name) > 0 or position(chr(13) in v_display_name) > 0
     or v_reply_to !~ '^[^[:space:]@,;]+@[^[:space:]@,;]+[.][^[:space:]@,;]+$' then
    raise exception 'Das ausgewählte Antwortprofil ist ungültig.' using errcode = '22023';
  end if;

  if cardinality(v_documents) + cardinality(v_uploads) > 5 then
    raise exception 'Höchstens fünf Anhänge sind zulässig.' using errcode = '22023';
  end if;
  select count(distinct selected.id) into v_unique_documents
    from unnest(v_documents) as selected(id);
  select count(distinct selected.id) into v_unique_uploads
    from unnest(v_uploads) as selected(id);
  if v_unique_documents <> cardinality(v_documents) or v_unique_uploads <> cardinality(v_uploads) then
    raise exception 'Ein Anhang wurde mehrfach ausgewählt.' using errcode = '22023';
  end if;
  if cardinality(v_documents) > 0 then
    perform 1 from public.event_documents document
     where document.id = any(v_documents) and document.active
     order by document.id for share;
  end if;
  select count(*), coalesce(sum(document.file_size), 0)
    into v_doc_count, v_doc_bytes
    from public.event_documents document
   where document.id = any(v_documents) and document.active;
  if v_doc_count <> cardinality(v_documents) then
    raise exception 'Ein ausgewähltes Ablagedokument ist nicht mehr aktiv oder nicht verfügbar.' using errcode = '23503';
  end if;
  if cardinality(v_uploads) > 0 then
    perform 1 from public.mail_composer_uploads upload
     where upload.id = any(v_uploads) and upload.created_by = auth.uid()
       and upload.queued_mail_id is null and upload.queued_campaign_id is null and upload.expires_at > now()
     order by upload.id for update;
  end if;
  select count(*), coalesce(sum(upload.file_size), 0)
    into v_upload_count, v_upload_bytes
    from public.mail_composer_uploads upload
   where upload.id = any(v_uploads) and upload.created_by = auth.uid()
     and upload.queued_mail_id is null and upload.queued_campaign_id is null and upload.expires_at > now();
  if v_upload_count <> cardinality(v_uploads) then
    raise exception 'Ein eigener Anhang ist nicht mehr verfügbar.' using errcode = '23503';
  end if;
  if v_doc_bytes + v_upload_bytes > 5242880 then
    raise exception 'Die Gesamtgröße aller Anhänge darf 5 MB nicht überschreiten.' using errcode = '22023';
  end if;

  insert into public.mail_composer_outbox(
    created_by, sender_display_name, reply_to_email, to_addresses, cc_addresses, bcc_addresses,
    subject, body_text, document_ids, upload_ids
  ) values (
    auth.uid(), v_display_name, v_reply_to, v_to, v_cc, v_bcc,
    btrim(p_subject), btrim(p_body_text), v_documents, v_uploads
  ) returning id into v_mail_id;
  if cardinality(v_uploads) > 0 then
    update public.mail_composer_uploads
       set queued_mail_id = v_mail_id, expires_at = now() + interval '30 days'
     where id = any(v_uploads) and created_by = auth.uid()
         and queued_mail_id is null and queued_campaign_id is null;
  end if;
  return v_mail_id;
end;
$$;

create or replace function public.queue_mail_composer_series(
  p_recipients jsonb,
  p_profile_id text,
  p_subject_template text,
  p_body_template text,
  p_document_ids uuid[],
  p_upload_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_documents uuid[] := coalesce(p_document_ids, '{}'::uuid[]);
  v_uploads uuid[] := coalesce(p_upload_ids, '{}'::uuid[]);
  v_recipient jsonb;
  v_recipient_count integer;
  v_unique_documents integer;
  v_unique_uploads integer;
  v_doc_count integer;
  v_upload_count integer;
  v_doc_bytes bigint;
  v_upload_bytes bigint;
  v_profile jsonb;
  v_display_name text;
  v_reply_to text;
  v_campaign_id uuid;
  v_email text;
  v_first_name text;
  v_last_name text;
  v_name text;
  v_salutation text;
  v_subject text;
  v_body text;
  v_seen_emails text[] := '{}'::text[];
  v_updated integer;
begin
  if not public.is_editor() or auth.uid() is null then
    raise exception 'Nur angemeldete Bearbeiter und Administratoren können Serienbriefe versenden.' using errcode = '42501';
  end if;
  if p_recipients is null or jsonb_typeof(p_recipients) is distinct from 'array' then
    raise exception 'Die Empfängerliste ist ungültig.' using errcode = '22023';
  end if;
  v_recipient_count := jsonb_array_length(p_recipients);
  if v_recipient_count < 1 or v_recipient_count > 1000 then
    raise exception 'Ein Serienbrief muss ein bis 1000 Empfänger enthalten.' using errcode = '22023';
  end if;
  if p_profile_id is null or nullif(btrim(p_subject_template), '') is null
     or char_length(p_subject_template) > 200
     or position(chr(10) in p_subject_template) > 0 or position(chr(13) in p_subject_template) > 0
     or nullif(btrim(p_body_template), '') is null or char_length(p_body_template) > 20000 then
    raise exception 'Betreffvorlage oder Nachrichtentext ist ungültig.' using errcode = '22023';
  end if;

  select profile into v_profile
    from public.site_configuration configuration,
         lateral jsonb_array_elements(coalesce(configuration.mail_profiles, '[]'::jsonb)) as profiles(profile)
   where configuration.singleton and profile->>'id' = p_profile_id
   limit 1;
  if v_profile is null then raise exception 'Das ausgewählte Antwortprofil wurde nicht gefunden.' using errcode = '22023'; end if;
  v_display_name := left(nullif(btrim(v_profile->>'display_name'), ''), 100);
  v_reply_to := btrim(coalesce(v_profile->>'reply_to', ''));
  if v_display_name is null or position(chr(10) in v_display_name) > 0 or position(chr(13) in v_display_name) > 0
     or v_reply_to !~ '^[^[:space:]@,;]+@[^[:space:]@,;]+[.][^[:space:]@,;]+$' then
    raise exception 'Das ausgewählte Antwortprofil ist ungültig.' using errcode = '22023';
  end if;

  if cardinality(v_documents) + cardinality(v_uploads) > 5 then
    raise exception 'Höchstens fünf Anhänge sind zulässig.' using errcode = '22023';
  end if;
  select count(distinct selected.id) into v_unique_documents from unnest(v_documents) as selected(id);
  select count(distinct selected.id) into v_unique_uploads from unnest(v_uploads) as selected(id);
  if v_unique_documents <> cardinality(v_documents) or v_unique_uploads <> cardinality(v_uploads) then
    raise exception 'Ein Anhang wurde mehrfach ausgewählt.' using errcode = '22023';
  end if;
  if cardinality(v_documents) > 0 then
    perform 1 from public.event_documents document
     where document.id = any(v_documents) and document.active
     order by document.id for share;
  end if;
  select count(*), coalesce(sum(document.file_size), 0)
    into v_doc_count, v_doc_bytes
    from public.event_documents document
   where document.id = any(v_documents) and document.active;
  if v_doc_count <> cardinality(v_documents) then
    raise exception 'Ein ausgewähltes Ablagedokument ist nicht mehr aktiv oder nicht verfügbar.' using errcode = '23503';
  end if;
  if cardinality(v_uploads) > 0 then
    perform 1 from public.mail_composer_uploads upload
     where upload.id = any(v_uploads) and upload.created_by = auth.uid()
       and upload.queued_mail_id is null and upload.queued_campaign_id is null and upload.expires_at > now()
     order by upload.id for update;
  end if;
  select count(*), coalesce(sum(upload.file_size), 0)
    into v_upload_count, v_upload_bytes
    from public.mail_composer_uploads upload
   where upload.id = any(v_uploads) and upload.created_by = auth.uid()
     and upload.queued_mail_id is null and upload.queued_campaign_id is null and upload.expires_at > now();
  if v_upload_count <> cardinality(v_uploads) then
    raise exception 'Ein eigener Anhang ist nicht mehr verfügbar.' using errcode = '23503';
  end if;
  if v_doc_bytes + v_upload_bytes > 5242880 then
    raise exception 'Die Gesamtgröße aller Anhänge darf 5 MB nicht überschreiten.' using errcode = '22023';
  end if;

  insert into public.mail_composer_campaigns(created_by, recipient_count, subject_template, upload_ids)
  values (auth.uid(), v_recipient_count, btrim(p_subject_template), v_uploads)
  returning id into v_campaign_id;

  for v_recipient in select value from jsonb_array_elements(p_recipients) as entries(value) loop
    if jsonb_typeof(v_recipient) is distinct from 'object' then
      raise exception 'Ein Empfängereintrag ist ungültig.' using errcode = '22023';
    end if;
    v_email := btrim(coalesce(v_recipient->>'email', ''));
    v_salutation := btrim(coalesce(v_recipient->>'salutation', ''));
    v_first_name := btrim(coalesce(v_recipient->>'first_name', ''));
    v_last_name := btrim(coalesce(v_recipient->>'last_name', ''));
    v_name := nullif(btrim(coalesce(v_recipient->>'name', '')), '');
    if v_name is null then v_name := nullif(concat_ws(' ', nullif(v_first_name, ''), nullif(v_last_name, '')), ''); end if;
    if v_email is null or char_length(v_email) > 254
       or v_email !~ '^[^[:space:]@,;]+@[^[:space:]@,;]+[.][^[:space:]@,;]+$' then
      raise exception 'Mindestens eine Empfängeradresse ist ungültig.' using errcode = '22023';
    end if;
    if lower(v_email) = any(v_seen_emails) then
      raise exception 'Eine E-Mail-Adresse ist in der Empfängerliste mehrfach vorhanden.' using errcode = '22023';
    end if;
    v_seen_emails := array_append(v_seen_emails, lower(v_email));
    if v_name is null or char_length(v_name) > 120
       or char_length(v_salutation) > 120 or char_length(v_first_name) > 120 or char_length(v_last_name) > 120
       or position(chr(10) in v_name) > 0 or position(chr(13) in v_name) > 0
       or position(chr(10) in v_salutation) > 0 or position(chr(13) in v_salutation) > 0
       or position(chr(10) in v_first_name) > 0 or position(chr(13) in v_first_name) > 0
       or position(chr(10) in v_last_name) > 0 or position(chr(13) in v_last_name) > 0 then
      raise exception 'Anrede oder Name eines Empfängers fehlt oder ist ungültig.' using errcode = '22023';
    end if;

    v_subject := replace(replace(replace(replace(btrim(p_subject_template), '{{Anrede}}', v_salutation), '{{Vorname}}', v_first_name), '{{Nachname}}', v_last_name), '{{Name}}', v_name);
    if left(btrim(p_body_template), char_length('<!--vfb-mail-html-v1-->')) = '<!--vfb-mail-html-v1-->' then
      v_body := replace(replace(replace(replace(btrim(p_body_template), '{{Anrede}}', replace(replace(replace(replace(replace(v_salutation, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), chr(34), '&quot;'), chr(39), '&#39;')), '{{Vorname}}', replace(replace(replace(replace(replace(v_first_name, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), chr(34), '&quot;'), chr(39), '&#39;')), '{{Nachname}}', replace(replace(replace(replace(replace(v_last_name, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), chr(34), '&quot;'), chr(39), '&#39;')), '{{Name}}', replace(replace(replace(replace(replace(v_name, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), chr(34), '&quot;'), chr(39), '&#39;'));
    else
      v_body := replace(replace(replace(replace(btrim(p_body_template), '{{Anrede}}', v_salutation), '{{Vorname}}', v_first_name), '{{Nachname}}', v_last_name), '{{Name}}', v_name);
    end if;
    if position('{{' in v_subject) > 0 or position('}}' in v_subject) > 0
       or position('{{' in v_body) > 0 or position('}}' in v_body) > 0 then
      raise exception 'Unbekannter Serienbrief-Platzhalter. Erlaubt sind {{Anrede}}, {{Vorname}}, {{Nachname}} und {{Name}}.' using errcode = '22023';
    end if;
    if nullif(v_subject, '') is null or char_length(v_subject) > 200
       or position(chr(10) in v_subject) > 0 or position(chr(13) in v_subject) > 0 then
      raise exception 'Ein personalisierter Betreff ist ungültig oder länger als 200 Zeichen.' using errcode = '22023';
    end if;
    if nullif(v_body, '') is null or char_length(v_body) > 20000 then
      raise exception 'Ein personalisierter Nachrichtentext ist ungültig oder länger als 20.000 Zeichen.' using errcode = '22023';
    end if;
    insert into public.mail_composer_outbox(
      created_by, sender_display_name, reply_to_email, to_addresses, cc_addresses, bcc_addresses,
      subject, body_text, document_ids, upload_ids, campaign_id, campaign_size, campaign_label
    ) values (
      auth.uid(), v_display_name, v_reply_to, array[v_email], '{}'::text[], '{}'::text[],
      v_subject, v_body, v_documents, '{}'::uuid[], v_campaign_id, v_recipient_count, btrim(p_subject_template)
    );
  end loop;

  if cardinality(v_uploads) > 0 then
    update public.mail_composer_uploads
       set queued_campaign_id = v_campaign_id, expires_at = now() + interval '30 days'
     where id = any(v_uploads) and created_by = auth.uid()
       and queued_mail_id is null and queued_campaign_id is null;
    get diagnostics v_updated = row_count;
    if v_updated <> cardinality(v_uploads) then
      raise exception 'Ein eigener Anhang wurde parallel einer anderen Mail zugeordnet.' using errcode = '23503';
    end if;
  end if;
  return v_campaign_id;
end;
$$;

create or replace function public.claim_mail_composer_outbox(p_limit integer default 25)
returns setof public.mail_composer_outbox
language plpgsql
security definer
set search_path = public
as $$
declare
  item public.mail_composer_outbox;
begin
  for item in
    select * from public.mail_composer_outbox
     where status = 'pending' and next_attempt_at <= now()
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 25), 500))
     for update skip locked
  loop
    update public.mail_composer_outbox
       set status = 'sending', error = null, updated_at = now(), attempt_count = attempt_count + 1
     where id = item.id
     returning * into item;
    return next item;
  end loop;
  return;
end;
$$;

-- Keep selected documents protected while a queued message is still being processed.
create or replace function public.prevent_removing_used_event_document()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from public.annual_email_events event where old.id = any(event.document_ids)) then
    raise exception 'Dieses Dokument ist noch einem Ereignis zugeordnet. Entferne es zuerst aus dem Ereignis.' using errcode = '23503';
  end if;
  if exists (select 1 from public.bookings booking where old.id = any(booking.confirmation_document_ids))
     or exists (select 1 from public.booking_series series where old.id = any(series.confirmation_document_ids)) then
    raise exception 'Dieses Dokument ist noch einer Buchung oder Serie zugeordnet. Entferne es zuerst aus der Auswahl.' using errcode = '23503';
  end if;
  if exists (select 1 from public.mail_composer_outbox mail where old.id = any(mail.document_ids) and mail.status in ('pending','sending')) then
    raise exception 'Dieses Dokument wird noch für eine ausstehende E-Mail benötigt.' using errcode = '23503';
  end if;
  return old;
end;
$$;

revoke all on function public.register_mail_composer_upload(uuid, text, text, text, integer) from public, anon;
revoke all on function public.release_mail_composer_upload(uuid) from public, anon;
revoke all on function public.queue_mail_composer_message(text[], text[], text[], text, text, text, uuid[], uuid[]) from public, anon;
revoke all on function public.queue_mail_composer_series(jsonb, text, text, text, uuid[], uuid[]) from public, anon;
revoke all on function public.claim_mail_composer_outbox(integer) from public, anon, authenticated;
grant execute on function public.register_mail_composer_upload(uuid, text, text, text, integer) to authenticated;
grant execute on function public.release_mail_composer_upload(uuid) to authenticated;
grant execute on function public.queue_mail_composer_message(text[], text[], text[], text, text, text, uuid[], uuid[]) to authenticated;
grant execute on function public.queue_mail_composer_series(jsonb, text, text, text, uuid[], uuid[]) to authenticated;
grant execute on function public.claim_mail_composer_outbox(integer) to service_role;

-- Only the creator and administrators can inspect message metadata; the service worker owns delivery.

-- Purge private message history after one year; temporary files are deleted by the worker.
DO $retention$
declare
  v_job_id bigint;
begin
  for v_job_id in select jobid from cron.job where jobname = 'vk-mail-composer-retention' loop
    perform cron.unschedule(v_job_id);
  end loop;
  perform cron.schedule('vk-mail-composer-retention', '47 4 * * *',
    $job$delete from public.mail_composer_outbox where created_at < now() - interval '1 year';$job$);
  for v_job_id in select jobid from cron.job where jobname = 'vk-mail-composer-campaign-retention' loop
    perform cron.unschedule(v_job_id);
  end loop;
  perform cron.schedule('vk-mail-composer-campaign-retention', '48 4 * * *',
    $job$delete from public.mail_composer_campaigns where created_at < now() - interval '1 year';$job$);
end;
$retention$;

notify pgrst, 'reload schema';
commit;
