CREATE OR REPLACE FUNCTION public.dispatch_filling_request(
  p_filling_request_id uuid,
  p_components jsonb,
  p_dispatched_at text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.filling_requests%ROWTYPE;
  v_component jsonb;
  v_component_type text;
  v_quantity numeric;
  v_actual_weight numeric;
  v_total_weight numeric := 0;
  v_batch_no text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_app_role('admin', 'warehouse') THEN
    RAISE EXCEPTION 'You are not allowed to dispatch filling requests.';
  END IF;

  IF jsonb_typeof(p_components) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Filling components must be provided as a list.';
  END IF;
  IF jsonb_array_length(p_components) = 0 THEN
    RAISE EXCEPTION 'At least one filling component is required for dispatch.';
  END IF;
  IF p_dispatched_at IS NULL OR btrim(p_dispatched_at) = '' THEN
    RAISE EXCEPTION 'A dispatch timestamp is required.';
  END IF;

  SELECT *
  INTO v_request
  FROM public.filling_requests
  WHERE id = p_filling_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Filling request could not be found.';
  END IF;
  IF v_request.status IS DISTINCT FROM 'PENDING_WAREHOUSE' THEN
    RAISE EXCEPTION 'This filling request has already been dispatched or is no longer pending.';
  END IF;
  IF nullif(btrim(v_request.party_id), '') IS NULL
    OR nullif(btrim(v_request.product_id), '') IS NULL THEN
    RAISE EXCEPTION 'This filling request is missing its party or product. Update the request before dispatching.';
  END IF;

  v_batch_no := coalesce(nullif(btrim(v_request.batch_no), ''), v_request.req_code, v_request.id::text);

  FOR v_component IN
    SELECT value
    FROM jsonb_array_elements(p_components)
  LOOP
    v_component_type := nullif(btrim(v_component ->> 'component_type'), '');
    v_quantity := nullif(v_component ->> 'pcs_requested', '')::numeric;
    v_actual_weight := coalesce(nullif(v_component ->> 'actual_issued_weight_kg', '')::numeric, 0);

    IF jsonb_typeof(v_component) <> 'object'
      OR v_component_type IS NULL THEN
      RAISE EXCEPTION 'Each filling component must have a component type.';
    END IF;
    IF v_quantity IS NULL OR v_quantity < 0 OR v_quantity <> trunc(v_quantity) OR v_quantity > 2147483647 THEN
      RAISE EXCEPTION 'Component quantity must be a whole number between 0 and 2,147,483,647.';
    END IF;
    IF v_actual_weight < 0 THEN
      RAISE EXCEPTION 'Actual issued component weight cannot be negative.';
    END IF;

    v_total_weight := v_total_weight + v_actual_weight;

    IF v_quantity > 0 THEN
      PERFORM public.record_inventory_movement(
        'OUT',
        v_request.party_id::uuid,
        v_request.product_id::uuid,
        v_component_type,
        v_quantity::integer,
        'Dispatched for Batch: ' || v_batch_no
      );
    END IF;
  END LOOP;

  UPDATE public.filling_requests
  SET status = 'DISPATCHED_BY_WAREHOUSE',
      actual_dispatched_weight_kg = v_total_weight,
      dispatched_at = p_dispatched_at,
      components = p_components
  WHERE id = v_request.id;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_filling_request(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_filling_request(uuid, jsonb, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
