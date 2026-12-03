-- Adds editable public help content to public_site_content.
-- Run after migration-admin-configuration-communications.sql.
-- The standard manual and its screenshots stay in the static site as fallback content.

begin;

alter table public.public_site_content
  add column if not exists help_markdown text not null default '';

-- Keep column-level privileges aligned with the existing public-site text fields.
-- The existing public_site_content_admin_update policy restricts writes to administrators.
grant select (help_markdown) on public.public_site_content to anon, authenticated;
grant update (help_markdown) on public.public_site_content to authenticated;

-- Add the editor entry to existing saved navigation without overwriting other settings.
update public.site_configuration as cfg
set configuration_navigation = cfg.configuration_navigation ||
  jsonb_build_array(jsonb_build_object(
    'id', 'help',
    'label', 'Hilfe bearbeiten',
    'enabled', true,
    'order', 8
  ))
where cfg.singleton = true
  and not exists (
    select 1
    from jsonb_array_elements(cfg.configuration_navigation) as entries(nav_item)
    where entries.nav_item ->> 'id' = 'help'
  );

commit;
