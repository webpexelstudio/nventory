ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS owner_scope text;

ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.filling_requests
  ALTER COLUMN owner_scope SET DEFAULT 'operations';

ALTER TABLE public.filling_requests
  ALTER COLUMN created_by SET DEFAULT auth.uid();

CREATE INDEX IF NOT EXISTS filling_requests_created_by_idx
  ON public.filling_requests (created_by);

DO $$
BEGIN
  ALTER TABLE public.filling_requests DISABLE TRIGGER filling_requests_guard_owner_scope;

  UPDATE public.filling_requests
  SET owner_scope = 'operations'
  WHERE owner_scope IS NULL;

  ALTER TABLE public.filling_requests ENABLE TRIGGER filling_requests_guard_owner_scope;
END;
$$;

DROP POLICY IF EXISTS filling_requests_transport_filling_requester_read
  ON public.filling_requests;

CREATE POLICY filling_requests_transport_filling_requester_read
  ON public.filling_requests
  FOR SELECT
  TO authenticated
  USING (
    owner_scope = 'operations'
    AND public.has_app_role('transport_filling_requester')
    AND (
      created_by = (SELECT auth.uid())
      OR (
        created_by IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.parties AS allowed_party
          WHERE allowed_party.id::text = filling_requests.party_id::text
            AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
        )
      )
    )
  );

NOTIFY pgrst, 'reload schema';
