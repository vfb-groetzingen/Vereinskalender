-- Protokolliert CRUD-Aenderungen an Kalenderereignissen sowie Typ und Status von Buchungsmails.
-- Nach den bestehenden Migrationen fuer admin_audit_log, annual_email_events und booking_email_outbox ausfuehren.

begin;

create or replace function public.audit_annual_email_event_change()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_actor uuid := auth.uid();
  v_email text;
  v_id text;
  v_action text;
begin
  v_email := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email';

  if tg_op = 'INSERT' then
    v_after := to_jsonb(new) || jsonb_build_object(
      'resource_names', coalesce((
        select jsonb_agg(r.name order by r.name)
        from public.resources r where r.id = any(new.resource_ids)
      ), '[]'::jsonb)
    );
    v_id := new.id::text;
    v_action := 'created';
  elsif tg_op = 'UPDATE' then
    v_before := to_jsonb(old) || jsonb_build_object(
      'resource_names', coalesce((
        select jsonb_agg(r.name order by r.name)
        from public.resources r where r.id = any(old.resource_ids)
      ), '[]'::jsonb)
    );
    v_after := to_jsonb(new) || jsonb_build_object(
      'resource_names', coalesce((
        select jsonb_agg(r.name order by r.name)
        from public.resources r where r.id = any(new.resource_ids)
      ), '[]'::jsonb)
    );
    if (v_after - 'updated_at') is not distinct from (v_before - 'updated_at') then
      return new;
    end if;
    v_id := new.id::text;
    v_action := 'updated';
  else
    v_before := to_jsonb(old) || jsonb_build_object(
      'resource_names', coalesce((
        select jsonb_agg(r.name order by r.name)
        from public.resources r where r.id = any(old.resource_ids)
      ), '[]'::jsonb)
    );
    v_id := old.id::text;
    v_action := 'deleted';
  end if;

  insert into public.admin_audit_log (
    actor_id, actor_email, action, entity_type, entity_id, before_data, after_data
  ) values (
    v_actor, v_email, v_action, 'annual_event', v_id, v_before, v_after
  );

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists annual_email_events_audit_trg on public.annual_email_events;
create trigger annual_email_events_audit_trg
after insert or update or delete on public.annual_email_events
for each row execute function public.audit_annual_email_event_change();

create or replace function public.audit_booking_email_outbox_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text;
  v_snapshot jsonb;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return new;
  end if;

  v_action := case new.status
    when 'sending' then 'mail_sending'
    when 'sent' then 'mail_sent'
    when 'failed' then 'mail_failed'
    when 'skipped' then 'mail_skipped'
    else null
  end;
  if v_action is null then return new; end if;

  v_snapshot := jsonb_strip_nulls(jsonb_build_object(
    'booking_id', new.booking_id,
    'kind', new.kind,
    'recipient', new.recipient,
    'status', new.status,
    'title', coalesce(new.payload->>'title', new.payload->'previous'->>'title'),
    'resource_ids', new.payload->'resource_ids',
    'resource_id', new.payload->'resource_id',
    'starts_at', new.payload->'starts_at',
    'ends_at', new.payload->'ends_at',
    'error', new.error,
    'sent_at', new.sent_at
  ));

  insert into public.admin_audit_log (
    actor_email, action, entity_type, entity_id, after_data
  ) values (
    'System', v_action, 'booking_email', new.id::text, v_snapshot
  );
  return new;
end;
$$;

drop trigger if exists booking_email_outbox_audit_trg on public.booking_email_outbox;
create trigger booking_email_outbox_audit_trg
after insert or update on public.booking_email_outbox
for each row execute function public.audit_booking_email_outbox_status();

-- Bestehende erfolgreiche Buchungsmails einmalig mit ihrem gespeicherten Typ nachtragen.
insert into public.admin_audit_log (
  occurred_at, actor_email, action, entity_type, entity_id, after_data
)
select
  coalesce(o.sent_at, o.updated_at, o.created_at),
  'System',
  'mail_sent',
  'booking_email',
  o.id::text,
  jsonb_strip_nulls(jsonb_build_object(
    'booking_id', o.booking_id,
    'kind', o.kind,
    'recipient', o.recipient,
    'status', o.status,
    'title', coalesce(o.payload->>'title', o.payload->'previous'->>'title'),
    'resource_ids', o.payload->'resource_ids',
    'resource_id', o.payload->'resource_id',
    'starts_at', o.payload->'starts_at',
    'ends_at', o.payload->'ends_at',
    'sent_at', o.sent_at
  ))
from public.booking_email_outbox o
where o.status = 'sent'
  and not exists (
    select 1 from public.admin_audit_log a
    where a.entity_type = 'booking_email'
      and a.entity_id = o.id::text
      and a.action = 'mail_sent'
  );

commit;
notify pgrst, 'reload schema';
