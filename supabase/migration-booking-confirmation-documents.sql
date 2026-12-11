-- Buchungsbestätigungen können bis zu fünf Dokumente aus event_documents anhängen.
-- Nach migration-admin-configuration-communications.sql,
-- migration-continuous-booking-series.sql und migration-multiday-calendar-entries.sql
-- im Supabase SQL Editor ausführen.

begin;

do $preflight$
begin
  if to_regclass('public.event_documents') is null then
    raise exception 'event_documents fehlt. Zuerst migration-admin-configuration-communications.sql ausführen.';
  end if;
  if to_regclass('public.booking_email_outbox') is null then
    raise exception 'booking_email_outbox fehlt. Zuerst die Buchungs-E-Mail-Migrationen ausführen.';
  end if;
  if to_regclass('public.booking_series') is null then
    raise exception 'booking_series fehlt. Zuerst migration-continuous-booking-series.sql ausführen.';
  end if;
end;
$preflight$;

alter table public.bookings
  add column if not exists confirmation_document_ids uuid[] not null default '{}';

alter table public.booking_series
  add column if not exists confirmation_document_ids uuid[] not null default '{}',
  add column if not exists end_day_offset integer not null default 0;

alter table public.booking_series
  drop constraint if exists booking_series_end_after_start,
  drop constraint if exists booking_series_end_range_valid,
  drop constraint if exists booking_series_end_day_offset_valid;
alter table public.booking_series
  add constraint booking_series_end_range_valid check (
    end_day_offset >= 0 and (end_day_offset > 0 or end_time > start_time)
  );

create or replace function public.validate_booking_confirmation_documents()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
  v_unique integer;
  v_total bigint;
begin
  if new.confirmation_document_ids is null then
    new.confirmation_document_ids := '{}'::uuid[];
  end if;
  if new.contact_email is null and cardinality(new.confirmation_document_ids) > 0 then
    raise exception 'Dokumente zur Buchungsbestätigung erfordern eine Kontakt-E-Mail.' using errcode = '23514';
  end if;
  if cardinality(new.confirmation_document_ids) > 5 then
    raise exception 'Höchstens fünf Dokumente dürfen an eine Buchungsbestätigung angehängt werden.' using errcode = '23514';
  end if;
  if array_position(new.confirmation_document_ids, null) is not null then
    raise exception 'Die Dokumentenauswahl enthält eine ungültige ID.' using errcode = '23514';
  end if;
  select count(distinct selected.id) into v_unique
    from unnest(new.confirmation_document_ids) as selected(id);
  if v_unique <> cardinality(new.confirmation_document_ids) then
    raise exception 'Ein Dokument wurde mehrfach ausgewählt.' using errcode = '23514';
  end if;
  select count(*), coalesce(sum(document.file_size), 0)
    into v_count, v_total
    from public.event_documents document
    where document.id = any(new.confirmation_document_ids);
  if v_count <> cardinality(new.confirmation_document_ids) then
    raise exception 'Mindestens ein ausgewähltes Dokument fehlt in der Ablage.' using errcode = '23503';
  end if;
  if v_total > 5242880 then
    raise exception 'Die Gesamtgröße der Buchungsanhänge darf 5 MB nicht überschreiten.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists bookings_validate_confirmation_documents_trg on public.bookings;
create trigger bookings_validate_confirmation_documents_trg
before insert or update of confirmation_document_ids on public.bookings
for each row execute function public.validate_booking_confirmation_documents();

drop trigger if exists booking_series_validate_confirmation_documents_trg on public.booking_series;
create trigger booking_series_validate_confirmation_documents_trg
before insert or update of confirmation_document_ids on public.booking_series
for each row execute function public.validate_booking_confirmation_documents();

-- Keep a queued initial confirmation aligned with edits made before the worker sends it.
-- This does not enqueue a change notice and does not add files to any non-confirmation mail.
create or replace function public.sync_pending_booking_confirmation_documents()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.confirmation_document_ids is distinct from old.confirmation_document_ids then
    update public.booking_email_outbox
       set payload = jsonb_set(coalesce(payload, '{}'::jsonb), '{confirmation_document_ids}',
                               to_jsonb(new.confirmation_document_ids), true)
     where booking_id = new.id and kind = 'confirmation' and status = 'pending';
  end if;
  return new;
end;
$$;

drop trigger if exists bookings_sync_pending_confirmation_documents_trg on public.bookings;
create trigger bookings_sync_pending_confirmation_documents_trg
after update of confirmation_document_ids on public.bookings
for each row execute function public.sync_pending_booking_confirmation_documents();

-- An archive (active=false) remains usable for previously selected confirmations;
-- deletion is blocked until every booking and series has released the document.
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
  return old;
end;
$$;

-- Preserve existing recurrence behavior while persisting attachments and end-day offsets.
create or replace function public.extend_booking_series(p_series_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.booking_series%rowtype;
  v_today date;
  v_horizon date;
  v_days integer;
  v_periods integer;
  v_max_index integer;
  v_index integer;
  v_date date;
  v_created integer := 0;
  v_count integer;
begin
  if auth.uid() is not null and not public.is_editor() then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;

  for s in
    select * from public.booking_series
    where is_active and (p_series_id is null or id = p_series_id)
    order by id
    for update
  loop
    v_today := (now() at time zone s.timezone)::date;
    v_horizon := v_today + 183;
    v_days := v_horizon - s.starts_on - s.date_offset_days;
    if s.frequency = 'weekly' then
      v_periods := floor(v_days::numeric / 7)::integer;
    elsif s.frequency = 'biweekly' then
      v_periods := floor(v_days::numeric / 14)::integer;
    elsif s.frequency = 'monthly' then
      v_periods := (extract(year from v_horizon)::integer - extract(year from s.starts_on)::integer) * 12
        + extract(month from v_horizon)::integer - extract(month from s.starts_on)::integer;
      if s.date_offset_days < 0 then
        v_periods := v_periods + ceil((-s.date_offset_days)::numeric / 28)::integer;
      end if;
    else
      v_periods := extract(year from v_horizon)::integer - extract(year from s.starts_on)::integer;
      if s.date_offset_days < 0 then
        v_periods := v_periods + ceil((-s.date_offset_days)::numeric / 365)::integer;
      end if;
    end if;
    v_max_index := s.anchor_occurrence_index + v_periods;
    if v_max_index < s.first_occurrence_index then continue; end if;

    for v_index in s.first_occurrence_index..v_max_index loop
      v_date := public.booking_series_occurrence_date(
        s.starts_on, s.frequency, v_index - s.anchor_occurrence_index
      ) + s.date_offset_days;
      if v_date < v_today or v_date > v_horizon or (s.end_date is not null and v_date > s.end_date) then continue; end if;
      if exists (
        select 1 from public.booking_series_skips skipped
        where skipped.series_id = s.id and skipped.occurrence_index = v_index
      ) then continue; end if;

      insert into public.bookings (
        resource_id, resource_ids, category_id, title, starts_at, ends_at, notes,
        contact_email, reminder_days, confirmation_document_ids, series_id, series_occurrence
      ) values (
        s.resource_id, s.resource_ids, s.category_id, s.title,
        ((v_date + s.start_time) at time zone s.timezone),
        ((v_date + s.end_day_offset + s.end_time) at time zone s.timezone),
        s.notes, s.contact_email, s.reminder_days, s.confirmation_document_ids, s.id, v_index
      ) on conflict do nothing;
      get diagnostics v_count = row_count;
      v_created := v_created + v_count;
    end loop;
  end loop;
  return v_created;
end;
$$;

-- Replace legacy RPC signatures (the client has always supplied day offsets).
drop function if exists public.create_booking_series(uuid, uuid[], uuid, text, text, text, smallint, date, time, time, text, text);
drop function if exists public.create_booking_series(uuid, uuid[], uuid, text, text, text, smallint, date, time, time, integer, text, text);
drop function if exists public.create_booking_series(uuid, uuid[], uuid, text, text, text, smallint, date, time, time, integer, text, text, uuid[]);
drop function if exists public.update_booking_series(uuid, integer, text, date, time, time, text, uuid, uuid[], uuid, text, text, smallint);
drop function if exists public.update_booking_series(uuid, integer, text, date, time, time, integer, text, uuid, uuid[], uuid, text, text, smallint);
drop function if exists public.update_booking_series(uuid, integer, text, date, time, time, integer, text, uuid, uuid[], uuid, text, text, smallint, uuid[]);

create function public.create_booking_series(
  p_resource_id uuid,
  p_resource_ids uuid[],
  p_category_id uuid,
  p_title text,
  p_notes text,
  p_contact_email text,
  p_reminder_days smallint,
  p_starts_on date,
  p_start_time time,
  p_end_time time,
  p_end_day_offset integer,
  p_frequency text,
  p_timezone text default 'Europe/Berlin',
  p_confirmation_document_ids uuid[] default '{}'::uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not public.is_editor() then
    raise exception 'Keine Berechtigung.' using errcode = '42501';
  end if;
  if p_frequency not in ('weekly', 'biweekly', 'monthly', 'yearly') then
    raise exception 'Unbekanntes Wiederholungsintervall.' using errcode = '22023';
  end if;
  if p_end_day_offset is null or p_end_day_offset < 0 or (p_end_day_offset = 0 and p_end_time <= p_start_time) then
    raise exception 'Die Endzeit muss nach dem Startzeitpunkt liegen.' using errcode = '23514';
  end if;
  if p_resource_ids is null or cardinality(p_resource_ids) = 0 or p_resource_ids[1] is distinct from p_resource_id
     or array_position(p_resource_ids, null) is not null
     or cardinality(p_resource_ids) <> (select count(distinct selected.id) from unnest(p_resource_ids) as selected(id))
     or exists (select 1 from unnest(p_resource_ids) as selected(id) left join public.resources resource on resource.id = selected.id where resource.id is null) then
    raise exception 'Die Ressourcenauswahl ist ungültig.' using errcode = '23514';
  end if;
  if p_reminder_days not in (0, 1, 2, 7) or (p_reminder_days > 0 and p_contact_email is null) then
    raise exception 'Erinnerung oder Kontakt-E-Mail ist ungültig.' using errcode = '23514';
  end if;
  if p_contact_email is not null and char_length(p_contact_email) not between 3 and 254 then
    raise exception 'Die Kontakt-E-Mail ist ungültig.' using errcode = '23514';
  end if;
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'Die Zeitzone ist ungültig.' using errcode = '22023';
  end if;

  insert into public.booking_series (
    resource_id, resource_ids, category_id, title, notes, contact_email, reminder_days,
    end_day_offset, confirmation_document_ids, frequency, starts_on, start_time, end_time, timezone, created_by
  ) values (
    p_resource_id, p_resource_ids, p_category_id, p_title, p_notes, p_contact_email, p_reminder_days,
    p_end_day_offset, coalesce(p_confirmation_document_ids, '{}'::uuid[]), p_frequency,
    p_starts_on, p_start_time, p_end_time, p_timezone, auth.uid()
  ) returning id into v_id;
  perform public.extend_booking_series(v_id);
  return v_id;
end;
$$;

create function public.update_booking_series(
  p_series_id uuid,
  p_occurrence_index integer,
  p_scope text,
  p_starts_on date,
  p_start_time time,
  p_end_time time,
  p_end_day_offset integer,
  p_title text,
  p_resource_id uuid,
  p_resource_ids uuid[],
  p_category_id uuid,
  p_notes text,
  p_contact_email text,
  p_reminder_days smallint,
  p_confirmation_document_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.booking_series%rowtype;
  v_anchor_date date;
  v_anchor_index integer;
  v_first_index integer;
  v_offset_days integer;
  v_selected_date date;
  v_updated integer;
begin
  if not public.is_editor() then raise exception 'Keine Berechtigung.' using errcode = '42501'; end if;
  if p_scope not in ('following', 'all') or p_occurrence_index < 0
     or p_end_day_offset is null or p_end_day_offset < 0
     or (p_end_day_offset = 0 and p_end_time <= p_start_time) then
    raise exception 'Die Serienangaben sind ungültig.' using errcode = '22023';
  end if;
  if p_resource_ids is null or cardinality(p_resource_ids) = 0 or p_resource_ids[1] is distinct from p_resource_id
     or array_position(p_resource_ids, null) is not null
     or cardinality(p_resource_ids) <> (select count(distinct selected.id) from unnest(p_resource_ids) as selected(id))
     or exists (select 1 from unnest(p_resource_ids) as selected(id) left join public.resources resource on resource.id = selected.id where resource.id is null) then
    raise exception 'Die Ressourcenauswahl ist ungültig.' using errcode = '23514';
  end if;
  if p_reminder_days not in (0, 1, 2, 7) or (p_reminder_days > 0 and p_contact_email is null) then
    raise exception 'Erinnerung oder Kontakt-E-Mail ist ungültig.' using errcode = '23514';
  end if;
  if p_contact_email is not null and char_length(p_contact_email) not between 3 and 254 then
    raise exception 'Die Kontakt-E-Mail ist ungültig.' using errcode = '23514';
  end if;

  select * into s from public.booking_series where id = p_series_id for update;
  if not found then raise exception 'Serie nicht gefunden.' using errcode = 'P0002'; end if;
  if not s.is_active then raise exception 'Diese Serie wurde bereits beendet.' using errcode = '22023'; end if;
  select (booking.starts_at at time zone s.timezone)::date into v_selected_date
    from public.bookings booking
    where booking.series_id = p_series_id and booking.series_occurrence = p_occurrence_index
    limit 1;
  if v_selected_date is null then
    v_selected_date := public.booking_series_occurrence_date(
      s.starts_on, s.frequency, p_occurrence_index - s.anchor_occurrence_index
    ) + s.date_offset_days;
  end if;

  if p_scope = 'following' then
    v_anchor_date := p_starts_on;
    v_anchor_index := p_occurrence_index;
    v_first_index := p_occurrence_index;
    v_offset_days := 0;
  else
    v_anchor_date := s.starts_on;
    v_anchor_index := s.anchor_occurrence_index;
    v_first_index := 0;
    v_offset_days := s.date_offset_days + (p_starts_on - v_selected_date);
  end if;

  update public.booking_series set
    resource_id = p_resource_id, resource_ids = p_resource_ids, category_id = p_category_id,
    title = p_title, notes = p_notes, contact_email = p_contact_email, reminder_days = p_reminder_days,
    confirmation_document_ids = coalesce(p_confirmation_document_ids, '{}'::uuid[]),
    end_day_offset = p_end_day_offset,
    starts_on = v_anchor_date, start_time = p_start_time, end_time = p_end_time,
    anchor_occurrence_index = v_anchor_index, first_occurrence_index = v_first_index,
    date_offset_days = v_offset_days, updated_at = now()
  where id = p_series_id;

  update public.bookings booking set
    resource_id = p_resource_id, resource_ids = p_resource_ids, category_id = p_category_id,
    title = p_title, notes = p_notes, contact_email = p_contact_email, reminder_days = p_reminder_days,
    confirmation_document_ids = coalesce(p_confirmation_document_ids, '{}'::uuid[]),
    starts_at = ((public.booking_series_occurrence_date(v_anchor_date, s.frequency, booking.series_occurrence - v_anchor_index) + v_offset_days + p_start_time) at time zone s.timezone),
    ends_at = ((public.booking_series_occurrence_date(v_anchor_date, s.frequency, booking.series_occurrence - v_anchor_index) + v_offset_days + p_end_day_offset + p_end_time) at time zone s.timezone)
  where booking.series_id = p_series_id and (p_scope = 'all' or booking.series_occurrence >= p_occurrence_index);
  get diagnostics v_updated = row_count;

  perform public.extend_booking_series(p_series_id);
  return v_updated;
end;
$$;

revoke all on function public.validate_booking_confirmation_documents() from public, anon, authenticated;
revoke all on function public.sync_pending_booking_confirmation_documents() from public, anon, authenticated;
revoke all on function public.create_booking_series(uuid, uuid[], uuid, text, text, text, smallint, date, time, time, integer, text, text, uuid[]) from public, anon;
revoke all on function public.update_booking_series(uuid, integer, text, date, time, time, integer, text, uuid, uuid[], uuid, text, text, smallint, uuid[]) from public, anon;
grant execute on function public.create_booking_series(uuid, uuid[], uuid, text, text, text, smallint, date, time, time, integer, text, text, uuid[]) to authenticated;
grant execute on function public.update_booking_series(uuid, integer, text, date, time, time, integer, text, uuid, uuid[], uuid, text, text, smallint, uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;
