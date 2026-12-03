-- Ergänzt editierbare Überschrift und Einführung für den Gesamtbelegungsplan.
-- Idempotent: kann bei Bedarf erneut ausgeführt werden.
begin;

alter table public.public_site_content
  add column if not exists combined_plan_title text not null default 'Gesamtbelegungsplan',
  add column if not exists combined_plan_intro text not null default 'Alle ausgewählten Räume und Plätze gemeinsam in der gewählten Ansicht. Ereignisse erscheinen ganztägig, ohne Buchungen zu blockieren.';

grant select (combined_plan_title, combined_plan_intro)
  on public.public_site_content to anon, authenticated;
grant update (combined_plan_title, combined_plan_intro)
  on public.public_site_content to authenticated;

commit;
