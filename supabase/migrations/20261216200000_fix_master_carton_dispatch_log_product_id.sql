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
  v_carton_option public.master_carton_options%ROWTYPE;
  v_carton_stock record;
  v_carton_warehouse_name text;
  v_carton_available numeric := 0;
  v_cartons_remaining integer;
  v_cartons_to_issue integer;
  v_actor_name text;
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
  WHERE id::text = p_filling_request_id::text
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Filling request could not be found.';
  END IF;
  IF v_request.status IS DISTINCT FROM 'PENDING_WAREHOUSE' THEN
    RAISE EXCEPTION 'This filling request has already been dispatched or is no longer pending.';
  END IF;
  IF nullif(btrim(v_request.party_id::text), '') IS NULL
    OR nullif(btrim(v_request.product_id::text), '') IS NULL THEN
    RAISE EXCEPTION 'This filling request is missing its party or product. Update the request before dispatching.';
  END IF;

  v_batch_no := coalesce(nullif(btrim(v_request.batch_no), ''), v_request.req_code, v_request.id::text);
  v_actor_name := coalesce(
    nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'full_name'), ''),
    nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'name'), ''),
    nullif(btrim(auth.jwt() ->> 'email'), ''),
    auth.uid()::text
  );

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
    IF v_quantity IS NULL OR v_quantity <= 0 OR v_quantity <> trunc(v_quantity) OR v_quantity > 2147483647 THEN
      RAISE EXCEPTION 'Component quantity must be a whole number between 1 and 2,147,483,647.';
    END IF;
    IF v_actual_weight < 0 THEN
      RAISE EXCEPTION 'Actual issued component weight cannot be negative.';
    END IF;

    v_total_weight := v_total_weight + v_actual_weight;

    PERFORM public.record_inventory_movement(
      'OUT',
      v_request.party_id::uuid,
      v_request.product_id::uuid,
      v_component_type,
      v_quantity::integer,
      'Dispatched for Batch: ' || v_batch_no
    );
  END LOOP;

  IF v_request.master_carton_option_id IS NOT NULL THEN
    IF v_request.master_cartons_required IS NULL OR v_request.master_cartons_required <= 0 THEN
      RAISE EXCEPTION 'This request has a master-carton type but no required carton quantity.';
    END IF;
    IF v_request.master_carton_warehouse_party_id IS NULL THEN
      RAISE EXCEPTION 'Select a master-carton warehouse before dispatching this request.';
    END IF;

    SELECT *
    INTO v_carton_option
    FROM public.master_carton_options
    WHERE id::text = v_request.master_carton_option_id::text;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The master-carton type saved on this request could not be found.';
    END IF;

    SELECT name
    INTO v_carton_warehouse_name
    FROM public.parties
    WHERE id::text = v_request.master_carton_warehouse_party_id::text;
    IF v_carton_warehouse_name IS NULL THEN
      RAISE EXCEPTION 'The master-carton warehouse saved on this request could not be found.';
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        v_request.master_carton_warehouse_party_id::text || ':' ||
        v_request.product_id::text || ':' ||
        v_request.master_carton_option_id::text,
        0
      )
    );

    FOR v_carton_stock IN
      SELECT stock.id, stock.quantity, stock.product_id
      FROM public.inventory AS stock
      WHERE (
          stock.party_id::text = v_request.master_carton_warehouse_party_id::text
          OR (
            stock.party_id IS NULL
            AND lower(btrim(stock.party_name)) = lower(btrim(v_carton_warehouse_name))
          )
        )
        AND (
          stock.product_id::text = v_request.product_id::text
          OR (
            stock.product_id IS NULL
            AND lower(btrim(stock.product_name)) IN (
              lower(btrim(v_request.product_name)),
              'all products'
            )
          )
        )
        AND lower(btrim(stock.component_type)) = 'master_carton'
        AND NULLIF(NULLIF(btrim(stock.carton_count::text), ''), '0') IS NOT DISTINCT FROM
          NULLIF(NULLIF(btrim(v_carton_option.carton_count::text), ''), '0')
        AND lower(btrim(coalesce(stock.carton_name, ''))) =
          lower(btrim(coalesce(v_carton_option.carton_name, '')))
        AND stock.quantity > 0
      ORDER BY
        CASE WHEN stock.product_id::text = v_request.product_id::text THEN 0 ELSE 1 END,
        stock.id
      FOR UPDATE
    LOOP
      IF v_carton_stock.quantity <> trunc(v_carton_stock.quantity) THEN
        RAISE EXCEPTION 'Master-carton stock contains a non-whole quantity and cannot be dispatched.';
      END IF;
      v_carton_available := v_carton_available + v_carton_stock.quantity;
    END LOOP;

    IF v_carton_available < v_request.master_cartons_required THEN
      RAISE EXCEPTION
        'Insufficient master-carton stock. Required: %, available: %.',
        v_request.master_cartons_required,
        v_carton_available;
    END IF;

    v_cartons_remaining := v_request.master_cartons_required;
    FOR v_carton_stock IN
      SELECT stock.id, stock.quantity
      FROM public.inventory AS stock
      WHERE (
          stock.party_id::text = v_request.master_carton_warehouse_party_id::text
          OR (
            stock.party_id IS NULL
            AND lower(btrim(stock.party_name)) = lower(btrim(v_carton_warehouse_name))
          )
        )
        AND (
          stock.product_id::text = v_request.product_id::text
          OR (
            stock.product_id IS NULL
            AND lower(btrim(stock.product_name)) IN (
              lower(btrim(v_request.product_name)),
              'all products'
            )
          )
        )
        AND lower(btrim(stock.component_type)) = 'master_carton'
        AND NULLIF(NULLIF(btrim(stock.carton_count::text), ''), '0') IS NOT DISTINCT FROM
          NULLIF(NULLIF(btrim(v_carton_option.carton_count::text), ''), '0')
        AND lower(btrim(coalesce(stock.carton_name, ''))) =
          lower(btrim(coalesce(v_carton_option.carton_name, '')))
        AND stock.quantity > 0
      ORDER BY
        CASE WHEN stock.product_id::text = v_request.product_id::text THEN 0 ELSE 1 END,
        stock.id
      FOR UPDATE
    LOOP
      EXIT WHEN v_cartons_remaining = 0;
      v_cartons_to_issue := least(v_carton_stock.quantity, v_cartons_remaining)::integer;

      UPDATE public.inventory
      SET quantity = quantity - v_cartons_to_issue
      WHERE id::text = v_carton_stock.id::text;

      INSERT INTO public.inventory_logs (
        action_type,
        party_id,
        party_name,
        product_id,
        product_name,
        component_type,
        quantity,
        carton_count,
        carton_name,
        remarks,
        created_at
      )
      VALUES (
        'OUT',
        v_request.master_carton_warehouse_party_id,
        v_carton_warehouse_name,
        v_request.product_id::uuid,
        v_request.product_name,
        'master_carton',
        v_cartons_to_issue,
        v_carton_option.carton_count,
        v_carton_option.carton_name,
        'By: ' || v_actor_name || ' | Dispatched for Batch: ' || v_batch_no,
        now()
      );

      v_cartons_remaining := v_cartons_remaining - v_cartons_to_issue;
    END LOOP;
  END IF;

  UPDATE public.filling_requests
  SET status = 'DISPATCHED_BY_WAREHOUSE',
      actual_dispatched_weight_kg = v_total_weight,
      dispatched_at = p_dispatched_at,
      components = p_components
  WHERE id::text = v_request.id::text;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_filling_request(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_filling_request(uuid, jsonb, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
