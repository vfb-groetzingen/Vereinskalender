-- Raise the private Composer outbox claim cap to 100 for paced serial-mail delivery.
-- Apply after migration-mail-composer.sql; safe to run again.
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
     limit greatest(1, least(coalesce(p_limit, 25), 100))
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

revoke all on function public.claim_mail_composer_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_mail_composer_outbox(integer) to service_role;
