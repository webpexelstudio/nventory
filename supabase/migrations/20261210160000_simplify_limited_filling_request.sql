ALTER TABLE public.filling_requests
  ALTER COLUMN batch_no DROP NOT NULL,
  ALTER COLUMN req_code DROP NOT NULL,
  ALTER COLUMN mfg_date DROP NOT NULL,
  ALTER COLUMN exp_date DROP NOT NULL,
  ALTER COLUMN retail_price DROP NOT NULL,
  ALTER COLUMN room_number DROP NOT NULL;

DROP POLICY IF EXISTS master_carton_options_requester_read
  ON public.master_carton_options;
CREATE POLICY master_carton_options_requester_read
  ON public.master_carton_options
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('transport_filling_requester'));
