CREATE SEQUENCE IF NOT EXISTS public.filling_dispatch_tracking_seq;

ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS dispatch_tracking_no text;

CREATE UNIQUE INDEX IF NOT EXISTS filling_requests_dispatch_tracking_no_key
  ON public.filling_requests (dispatch_tracking_no)
  WHERE dispatch_tracking_no IS NOT NULL;

CREATE OR REPLACE FUNCTION public.assign_filling_dispatch_tracking_no()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.dispatch_tracking_no IS NOT NULL THEN
    RAISE EXCEPTION 'Dispatch tracking numbers are assigned automatically by the warehouse.';
  END IF;

  IF TG_OP = 'UPDATE'
    AND NEW.dispatch_tracking_no IS DISTINCT FROM OLD.dispatch_tracking_no THEN
    RAISE EXCEPTION 'Dispatch tracking numbers cannot be changed manually.';
  END IF;

  IF NEW.status = 'DISPATCHED_BY_WAREHOUSE'
    AND NEW.dispatch_tracking_no IS NULL THEN
    NEW.dispatch_tracking_no :=
      'DSP-' ||
      to_char(clock_timestamp(), 'YYYYMMDD') ||
      '-' ||
      lpad(nextval('public.filling_dispatch_tracking_seq')::text, 6, '0');
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_filling_dispatch_tracking_no() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_filling_dispatch_tracking_no() TO authenticated;

DROP TRIGGER IF EXISTS filling_requests_assign_dispatch_tracking_no
  ON public.filling_requests;
CREATE TRIGGER filling_requests_assign_dispatch_tracking_no
  BEFORE INSERT OR UPDATE ON public.filling_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_filling_dispatch_tracking_no();

NOTIFY pgrst, 'reload schema';
