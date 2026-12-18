ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS qc_received boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS qc_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS qc_received_by text;

CREATE OR REPLACE FUNCTION public.protect_filling_request_qc_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor_name text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.qc_received THEN
      IF NOT public.has_app_role('admin') THEN
        RAISE EXCEPTION 'Only administrators can change QC status.';
      END IF;

      v_actor_name := coalesce(
        nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'full_name'), ''),
        nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'name'), ''),
        nullif(btrim(auth.jwt() ->> 'email'), ''),
        auth.uid()::text
      );
      NEW.qc_received_at := now();
      NEW.qc_received_by := v_actor_name;
    ELSE
      NEW.qc_received_at := NULL;
      NEW.qc_received_by := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.qc_received IS DISTINCT FROM OLD.qc_received THEN
    IF NOT public.has_app_role('admin') THEN
      RAISE EXCEPTION 'Only administrators can change QC status.';
    END IF;

    IF NEW.qc_received THEN
      v_actor_name := coalesce(
        nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'full_name'), ''),
        nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'name'), ''),
        nullif(btrim(auth.jwt() ->> 'email'), ''),
        auth.uid()::text
      );
      NEW.qc_received_at := now();
      NEW.qc_received_by := v_actor_name;
    ELSE
      NEW.qc_received_at := NULL;
      NEW.qc_received_by := NULL;
    END IF;
  ELSIF NEW.qc_received_at IS DISTINCT FROM OLD.qc_received_at
    OR NEW.qc_received_by IS DISTINCT FROM OLD.qc_received_by THEN
    RAISE EXCEPTION 'QC receipt details are maintained automatically.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS filling_requests_protect_qc_fields ON public.filling_requests;
CREATE TRIGGER filling_requests_protect_qc_fields
  BEFORE INSERT OR UPDATE ON public.filling_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_filling_request_qc_fields();

REVOKE ALL ON FUNCTION public.protect_filling_request_qc_fields() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS filling_requests_qc_history_on_insert ON public.filling_requests;
DROP TRIGGER IF EXISTS filling_requests_qc_history_on_update ON public.filling_requests;
DROP FUNCTION IF EXISTS public.log_filling_request_qc_history();
DROP TABLE IF EXISTS public.filling_request_qc_history;

NOTIFY pgrst, 'reload schema';
