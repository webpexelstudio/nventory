CREATE TABLE public.filling_batch_tracker_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  party_id uuid NOT NULL REFERENCES public.parties(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  party_name text NOT NULL,
  product_name text NOT NULL,
  batch_no text NOT NULL CHECK (length(btrim(batch_no)) BETWEEN 1 AND 120),
  created_by uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX filling_batch_tracker_entries_identity_key
  ON public.filling_batch_tracker_entries (
    party_id,
    product_id,
    lower(btrim(batch_no))
  );
CREATE INDEX filling_batch_tracker_entries_created_at_idx
  ON public.filling_batch_tracker_entries (created_at DESC);

ALTER TABLE public.filling_batch_tracker_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.filling_batch_tracker_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.filling_batch_tracker_entries TO authenticated;

CREATE POLICY filling_batch_tracker_entries_read
  ON public.filling_batch_tracker_entries
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('admin', 'warehouse', 'filling'));

CREATE POLICY filling_batch_tracker_entries_admin_insert
  ON public.filling_batch_tracker_entries
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_app_role('admin')
    AND created_by = (SELECT auth.uid())
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication
    WHERE pubname = 'supabase_realtime'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'filling_batch_tracker_entries'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.filling_batch_tracker_entries;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'filling_requests'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.filling_requests;
    END IF;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS filling_requests_qc_history_on_insert ON public.filling_requests;
DROP TRIGGER IF EXISTS filling_requests_qc_history_on_update ON public.filling_requests;
DROP FUNCTION IF EXISTS public.log_filling_request_qc_history();
DROP TABLE IF EXISTS public.filling_request_qc_history;

NOTIFY pgrst, 'reload schema';
