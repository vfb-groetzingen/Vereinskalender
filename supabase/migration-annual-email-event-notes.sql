-- Private internal notes for annual events and separate reminders.
-- Safe to run repeatedly. Existing editor-only table policies remain unchanged.
ALTER TABLE public.annual_email_events
  ADD COLUMN IF NOT EXISTS notes text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'annual_email_events_notes_length_check'
      AND conrelid = 'public.annual_email_events'::regclass
  ) THEN
    ALTER TABLE public.annual_email_events
      ADD CONSTRAINT annual_email_events_notes_length_check
      CHECK (notes IS NULL OR char_length(notes) <= 1000);
  END IF;
END;
$$;

COMMENT ON COLUMN public.annual_email_events.notes IS
  'Interne Notiz; nur über den geschützten Bearbeiterbereich sichtbar und nicht für E-Mail-Inhalte bestimmt.';
