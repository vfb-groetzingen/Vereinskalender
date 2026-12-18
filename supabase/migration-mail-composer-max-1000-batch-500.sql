-- Expand supported personal mail campaigns to 1,000 recipients and claim up to 500 per paced workflow run.
-- Apply after migration-mail-composer.sql and any earlier migration-mail-composer-batch-100.sql.
-- Safe to run again.
alter table public.mail_composer_campaigns
  drop constraint if exists mail_composer_campaigns_recipient_count_check;
alter table public.mail_composer_campaigns
  add constraint mail_composer_campaigns_recipient_count_check
  check (recipient_count between 1 and 1000);

alter table public.mail_composer_outbox
  drop constraint if exists mail_composer_outbox_campaign_size_check;
alter table public.mail_composer_outbox
  add constraint mail_composer_outbox_campaign_size_check
  check (campaign_size between 1 and 1000);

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

revoke all on function public.queue_mail_composer_series(jsonb, text, text, text, uuid[], uuid[]) from public, anon;
grant execute on function public.queue_mail_composer_series(jsonb, text, text, text, uuid[], uuid[]) to authenticated;
revoke all on function public.claim_mail_composer_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_mail_composer_outbox(integer) to service_role;
