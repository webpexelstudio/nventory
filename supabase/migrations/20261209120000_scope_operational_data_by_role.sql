ALTER TABLE public.filling_requests
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.filling_requests
  ALTER COLUMN owner_scope SET DEFAULT 'operations';

ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.inventory
  ALTER COLUMN owner_scope SET DEFAULT 'operations';

ALTER TABLE public.inventory_logs
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.inventory_logs
  ALTER COLUMN owner_scope SET DEFAULT 'operations';

ALTER TABLE public.filling_material_returns
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.filling_material_returns
  ALTER COLUMN owner_scope SET DEFAULT 'operations';

ALTER TABLE public.transportation_rents
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.transportation_rents
  ALTER COLUMN owner_scope SET DEFAULT 'warehouse';

ALTER TABLE public.production_data_sheets
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.production_data_sheets
  ALTER COLUMN owner_scope SET DEFAULT 'filling';

ALTER TABLE public.filling_hourly_production_reports
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.filling_hourly_production_reports
  ALTER COLUMN owner_scope SET DEFAULT 'filling';

ALTER TABLE public.madam_salma_manual_hourly_reports
  ADD COLUMN IF NOT EXISTS owner_scope text;
ALTER TABLE public.madam_salma_manual_hourly_reports
  ALTER COLUMN owner_scope SET DEFAULT 'filling';

CREATE OR REPLACE FUNCTION public.guard_operational_data_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  expected_scope text := TG_ARGV[0];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.owner_scope IS NULL THEN
      NEW.owner_scope := expected_scope;
    END IF;
    IF NOT public.has_app_role('admin') AND NEW.owner_scope <> expected_scope THEN
      RAISE EXCEPTION 'You are not allowed to assign this record to another data group.';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT public.has_app_role('admin')
     AND OLD.owner_scope IS DISTINCT FROM expected_scope THEN
    RAISE EXCEPTION 'This operational record is not available to your account.';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NOT public.has_app_role('admin')
       AND NEW.owner_scope IS DISTINCT FROM OLD.owner_scope THEN
      RAISE EXCEPTION 'You are not allowed to change this record''s data group.';
    END IF;
    RETURN NEW;
  END IF;

  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_operational_data_scope() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_operational_data_scope() TO authenticated;

DROP TRIGGER IF EXISTS filling_requests_guard_owner_scope ON public.filling_requests;
CREATE TRIGGER filling_requests_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.filling_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('operations');

DROP TRIGGER IF EXISTS inventory_guard_owner_scope ON public.inventory;
CREATE TRIGGER inventory_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('operations');

DROP TRIGGER IF EXISTS inventory_logs_guard_owner_scope ON public.inventory_logs;
CREATE TRIGGER inventory_logs_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_logs
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('operations');

DROP TRIGGER IF EXISTS filling_material_returns_guard_owner_scope ON public.filling_material_returns;
CREATE TRIGGER filling_material_returns_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.filling_material_returns
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('operations');

DROP TRIGGER IF EXISTS transportation_rents_guard_owner_scope ON public.transportation_rents;
CREATE TRIGGER transportation_rents_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.transportation_rents
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('warehouse');

DROP TRIGGER IF EXISTS production_data_sheets_guard_owner_scope ON public.production_data_sheets;
CREATE TRIGGER production_data_sheets_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.production_data_sheets
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('filling');

DROP TRIGGER IF EXISTS filling_hourly_production_reports_guard_owner_scope
  ON public.filling_hourly_production_reports;
CREATE TRIGGER filling_hourly_production_reports_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.filling_hourly_production_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('filling');

DROP TRIGGER IF EXISTS madam_salma_manual_hourly_reports_guard_owner_scope
  ON public.madam_salma_manual_hourly_reports;
CREATE TRIGGER madam_salma_manual_hourly_reports_guard_owner_scope
  BEFORE INSERT OR UPDATE OR DELETE ON public.madam_salma_manual_hourly_reports
  FOR EACH ROW EXECUTE FUNCTION public.guard_operational_data_scope('filling');

DO $$
DECLARE
  app_table text;
  policy_row record;
  app_tables text[] := ARRAY[
    'filling_requests',
    'inventory',
    'inventory_logs',
    'filling_material_returns',
    'transportation_rents',
    'production_data_sheets',
    'filling_hourly_production_reports',
    'madam_salma_manual_hourly_reports'
  ];
BEGIN
  FOREACH app_table IN ARRAY app_tables
  LOOP
    FOR policy_row IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = app_table
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', policy_row.policyname, app_table);
    END LOOP;
  END LOOP;
END;
$$;

CREATE POLICY inventory_read_scoped
  ON public.inventory
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'operations'
      AND public.has_app_role('warehouse', 'filling', 'inventory_viewer')
    )
    OR (
      owner_scope = 'operations'
      AND (
        public.is_current_party(party_id)
        OR public.is_current_party_name(party_name)
      )
    )
  );
CREATE POLICY inventory_internal_manage
  ON public.inventory
  FOR ALL
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  );

CREATE POLICY inventory_logs_read_scoped
  ON public.inventory_logs
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'operations'
      AND public.has_app_role('admin', 'warehouse', 'filling', 'inventory_viewer')
    )
    OR (
      owner_scope = 'operations'
      AND public.is_current_party_name(party_name)
    )
  );
CREATE POLICY inventory_logs_internal_manage
  ON public.inventory_logs
  FOR ALL
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  );

CREATE POLICY filling_requests_read_scoped
  ON public.filling_requests
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'operations'
      AND public.has_app_role('warehouse', 'filling')
    )
  );
CREATE POLICY filling_requests_filling_insert
  ON public.filling_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'operations'
    AND public.has_app_role('admin', 'filling')
  );
CREATE POLICY filling_requests_internal_update
  ON public.filling_requests
  FOR UPDATE
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse', 'filling'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse', 'filling'))
  );
CREATE POLICY filling_requests_admin_delete
  ON public.filling_requests
  FOR DELETE
  TO authenticated
  USING (public.has_app_role('admin'));

CREATE POLICY filling_material_returns_read_scoped
  ON public.filling_material_returns
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'operations'
      AND public.has_app_role('warehouse', 'filling')
    )
    OR (
      owner_scope = 'operations'
      AND public.is_current_party(party_id::text)
    )
  );
CREATE POLICY filling_material_returns_filling_insert
  ON public.filling_material_returns
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'operations'
    AND public.has_app_role('admin', 'filling')
  );
CREATE POLICY filling_material_returns_internal_update
  ON public.filling_material_returns
  FOR UPDATE
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'operations' AND public.has_app_role('warehouse'))
  );
CREATE POLICY filling_material_returns_admin_delete
  ON public.filling_material_returns
  FOR DELETE
  TO authenticated
  USING (public.has_app_role('admin'));

CREATE POLICY transportation_rents_read_scoped
  ON public.transportation_rents
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'warehouse' AND public.has_app_role('warehouse', 'inventory_viewer'))
  );
CREATE POLICY transportation_rents_insert_scoped
  ON public.transportation_rents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    owner_scope = 'warehouse'
    AND public.has_app_role('admin', 'warehouse', 'inventory_viewer')
  );
CREATE POLICY transportation_rents_update_scoped
  ON public.transportation_rents
  FOR UPDATE
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'warehouse' AND public.has_app_role('warehouse'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'warehouse' AND public.has_app_role('warehouse'))
  );
CREATE POLICY transportation_rents_admin_delete
  ON public.transportation_rents
  FOR DELETE
  TO authenticated
  USING (public.has_app_role('admin'));

CREATE POLICY production_data_sheets_filling_access
  ON public.production_data_sheets
  FOR ALL
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (owner_scope = 'filling' AND public.has_app_role('filling'))
  )
  WITH CHECK (
    public.has_app_role('admin')
    OR (owner_scope = 'filling' AND public.has_app_role('filling'))
  );

CREATE POLICY filling_hourly_production_reports_read_scoped
  ON public.filling_hourly_production_reports
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'filling'
      AND EXISTS (
        SELECT 1
        FROM public.filling_production_users AS report_user
        WHERE report_user.is_active
          AND lower(report_user.email) = lower(auth.jwt() ->> 'email')
      )
    )
  );

CREATE POLICY madam_salma_manual_hourly_reports_read_scoped
  ON public.madam_salma_manual_hourly_reports
  FOR SELECT
  TO authenticated
  USING (
    public.has_app_role('admin')
    OR (
      owner_scope = 'filling'
      AND EXISTS (
        SELECT 1
        FROM public.filling_production_users AS report_user
        WHERE report_user.is_active
          AND lower(report_user.email) = lower(auth.jwt() ->> 'email')
      )
    )
  );

CREATE OR REPLACE FUNCTION public.record_inventory_movement(
  p_action_type text,
  p_party_id uuid,
  p_product_id uuid,
  p_component_type text,
  p_quantity integer,
  p_remarks text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_party_name text;
  v_product_name text;
  v_actor_name text;
  v_stock_id public.inventory.id%TYPE;
  v_available numeric := 0;
  v_remaining numeric;
  v_stock record;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_app_role('admin', 'warehouse', 'inventory_viewer') THEN
    RAISE EXCEPTION 'You are not allowed to record inventory movements.';
  END IF;

  IF p_action_type IS NULL OR upper(btrim(p_action_type)) NOT IN ('IN', 'OUT') THEN
    RAISE EXCEPTION 'Movement type must be IN or OUT.';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be a whole number greater than zero.';
  END IF;
  IF nullif(btrim(p_component_type), '') IS NULL THEN
    RAISE EXCEPTION 'Component type is required.';
  END IF;

  SELECT name
  INTO v_party_name
  FROM public.parties
  WHERE id::text = p_party_id::text;
  IF v_party_name IS NULL THEN
    RAISE EXCEPTION 'Selected party could not be found.';
  END IF;

  SELECT product_name
  INTO v_product_name
  FROM public.products
  WHERE id::text = p_product_id::text
    AND party_id::text = p_party_id::text;
  IF v_product_name IS NULL THEN
    RAISE EXCEPTION 'Selected product does not belong to the selected party.';
  END IF;

  v_actor_name := coalesce(
    nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'full_name'), ''),
    nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'name'), ''),
    nullif(btrim(auth.jwt() ->> 'email'), ''),
    auth.uid()::text
  );

  IF upper(btrim(p_action_type)) = 'IN' THEN
    SELECT id
    INTO v_stock_id
    FROM public.inventory
    WHERE (owner_scope = 'operations' OR public.has_app_role('admin'))
      AND (party_id::text = p_party_id::text OR (party_id IS NULL AND lower(btrim(party_name)) = lower(btrim(v_party_name))))
      AND (product_id::text = p_product_id::text OR (product_id IS NULL AND lower(btrim(product_name)) = lower(btrim(v_product_name))))
      AND lower(btrim(component_type)) = lower(btrim(p_component_type))
      AND (carton_count IS NULL OR btrim(carton_count::text) = '0')
      AND carton_name IS NULL
    ORDER BY id
    LIMIT 1
    FOR UPDATE;

    IF v_stock_id IS NULL THEN
      INSERT INTO public.inventory (
        party_id,
        party_name,
        product_id,
        product_name,
        component_type,
        quantity,
        owner_scope
      )
      VALUES (
        p_party_id,
        v_party_name,
        p_product_id,
        v_product_name,
        btrim(p_component_type),
        p_quantity,
        'operations'
      );
    ELSE
      UPDATE public.inventory
      SET quantity = quantity + p_quantity
      WHERE id::text = v_stock_id::text;
    END IF;
  ELSE
    FOR v_stock IN
      SELECT id, quantity
      FROM public.inventory
      WHERE (owner_scope = 'operations' OR public.has_app_role('admin'))
        AND (party_id::text = p_party_id::text OR (party_id IS NULL AND lower(btrim(party_name)) = lower(btrim(v_party_name))))
        AND (product_id::text = p_product_id::text OR (product_id IS NULL AND lower(btrim(product_name)) = lower(btrim(v_product_name))))
        AND lower(btrim(component_type)) = lower(btrim(p_component_type))
        AND (carton_count IS NULL OR btrim(carton_count::text) = '0')
        AND carton_name IS NULL
        AND quantity > 0
      ORDER BY id
      FOR UPDATE
    LOOP
      v_available := v_available + v_stock.quantity;
    END LOOP;

    IF v_available < p_quantity THEN
      RAISE EXCEPTION 'Insufficient stock. Available quantity: %.', v_available;
    END IF;

    v_remaining := p_quantity;
    FOR v_stock IN
      SELECT id, quantity
      FROM public.inventory
      WHERE (owner_scope = 'operations' OR public.has_app_role('admin'))
        AND (party_id::text = p_party_id::text OR (party_id IS NULL AND lower(btrim(party_name)) = lower(btrim(v_party_name))))
        AND (product_id::text = p_product_id::text OR (product_id IS NULL AND lower(btrim(product_name)) = lower(btrim(v_product_name))))
        AND lower(btrim(component_type)) = lower(btrim(p_component_type))
        AND (carton_count IS NULL OR btrim(carton_count::text) = '0')
        AND carton_name IS NULL
        AND quantity > 0
      ORDER BY id
      FOR UPDATE
    LOOP
      EXIT WHEN v_remaining = 0;
      UPDATE public.inventory
      SET quantity = quantity - least(v_stock.quantity, v_remaining)
      WHERE id::text = v_stock.id::text;
      v_remaining := v_remaining - least(v_stock.quantity, v_remaining);
    END LOOP;
  END IF;

  INSERT INTO public.inventory_logs (
    action_type,
    party_id,
    party_name,
    product_id,
    product_name,
    component_type,
    quantity,
    remarks,
    created_at,
    owner_scope
  )
  VALUES (
    upper(btrim(p_action_type)),
    p_party_id,
    v_party_name,
    p_product_id,
    v_product_name,
    btrim(p_component_type),
    p_quantity,
    'By: ' || v_actor_name ||
      CASE WHEN nullif(btrim(p_remarks), '') IS NULL THEN '' ELSE ' | ' || btrim(p_remarks) END,
    now(),
    'operations'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_inventory_movement(text, uuid, uuid, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_inventory_movement(text, uuid, uuid, text, integer, text) TO authenticated;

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
  WHERE id::text = p_filling_request_id::text
    AND (owner_scope = 'operations' OR public.has_app_role('admin'))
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

  FOR v_component IN SELECT value FROM jsonb_array_elements(p_components)
  LOOP
    v_component_type := nullif(btrim(v_component ->> 'component_type'), '');
    v_quantity := nullif(v_component ->> 'pcs_requested', '')::numeric;
    v_actual_weight := coalesce(nullif(v_component ->> 'actual_issued_weight_kg', '')::numeric, 0);

    IF jsonb_typeof(v_component) <> 'object' OR v_component_type IS NULL THEN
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

CREATE OR REPLACE FUNCTION public.receive_filling_material_return(p_return_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  material_return public.filling_material_returns%ROWTYPE;
  component jsonb;
  component_type text;
  component_quantity integer;
  inventory_id public.inventory.id%TYPE;
BEGIN
  IF NOT public.has_app_role('admin', 'warehouse') THEN
    RAISE EXCEPTION 'Only warehouse staff can receive returned materials.';
  END IF;

  SELECT *
  INTO material_return
  FROM public.filling_material_returns
  WHERE id::text = p_return_id::text
    AND (owner_scope = 'operations' OR public.has_app_role('admin'))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return or damage record was not found.';
  END IF;
  IF material_return.status <> 'PENDING_WAREHOUSE' THEN
    RAISE EXCEPTION 'This record has already been received by the warehouse.';
  END IF;
  IF material_return.destination <> 'WAREHOUSE' THEN
    RAISE EXCEPTION 'This record is being returned to the party, not received by the warehouse.';
  END IF;

  IF material_return.kind = 'RETURN' THEN
    FOR component IN SELECT value FROM jsonb_array_elements(material_return.components)
    LOOP
      component_type := lower(btrim(component ->> 'component_type'));
      component_quantity := (component ->> 'quantity')::integer;
      IF component_type = '' OR component_quantity <= 0 THEN
        RAISE EXCEPTION 'A component has an invalid type or quantity.';
      END IF;

      PERFORM pg_advisory_xact_lock(
        hashtextextended(
          material_return.party_id::text || ':' ||
          material_return.product_id::text || ':' ||
          component_type,
          0
        )
      );

      SELECT stock.id
      INTO inventory_id
      FROM public.inventory AS stock
      WHERE (stock.owner_scope = 'operations' OR public.has_app_role('admin'))
        AND (
          stock.party_id::text = material_return.party_id::text
          OR (stock.party_id IS NULL AND lower(stock.party_name) = lower(material_return.party_name))
        )
        AND (
          stock.product_id::text = material_return.product_id::text
          OR (stock.product_id IS NULL AND lower(stock.product_name) = lower(material_return.product_name))
        )
        AND lower(btrim(stock.component_type)) = component_type
      ORDER BY
        CASE WHEN stock.party_id::text = material_return.party_id::text THEN 1 ELSE 0 END DESC,
        CASE WHEN stock.product_id::text = material_return.product_id::text THEN 1 ELSE 0 END DESC
      LIMIT 1
      FOR UPDATE;

      IF inventory_id IS NULL THEN
        INSERT INTO public.inventory (
          party_id, party_name, product_id, product_name, component_type, quantity, owner_scope
        )
        VALUES (
          material_return.party_id,
          material_return.party_name,
          material_return.product_id,
          material_return.product_name,
          component_type,
          component_quantity,
          'operations'
        );
      ELSE
        UPDATE public.inventory
        SET quantity = quantity + component_quantity
        WHERE id::text = inventory_id::text;
      END IF;

      INSERT INTO public.inventory_logs (
        action_type, party_name, product_name, component_type, quantity, remarks, created_at, owner_scope
      )
      VALUES (
        'IN',
        material_return.party_name,
        material_return.product_name,
        component_type,
        component_quantity,
        'Filling return received for batch ' || coalesce(material_return.batch_no, 'N/A'),
        now(),
        'operations'
      );
    END LOOP;
  END IF;

  UPDATE public.filling_material_returns
  SET status = 'RECEIVED_BY_WAREHOUSE',
      received_at = now()
  WHERE id::text = p_return_id::text;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_filling_material_return(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_filling_material_return(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.prevent_duplicate_filling_request_batch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  normalized_batch text := lower(btrim(NEW.batch_no));
  configured_batch_qty integer;
BEGIN
  IF TG_OP = 'INSERT'
    OR NEW.pcs_requested IS DISTINCT FROM OLD.pcs_requested
    OR NEW.party_id IS DISTINCT FROM OLD.party_id
    OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    SELECT mrp.batch_qty
    INTO configured_batch_qty
    FROM public.party_product_mrps AS mrp
    WHERE mrp.party_id = NEW.party_id
      AND mrp.product_id = NEW.product_id;

    IF configured_batch_qty IS NOT NULL
      AND NEW.pcs_requested IS DISTINCT FROM configured_batch_qty THEN
      RAISE EXCEPTION 'The fixed batch quantity for this product is % Pcs.', configured_batch_qty
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF normalized_batch IS NULL OR normalized_batch = '' THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(normalized_batch, 0));

  IF EXISTS (
    SELECT 1
    FROM public.filling_requests AS request
    WHERE (request.owner_scope = 'operations' OR public.has_app_role('admin'))
      AND lower(btrim(request.batch_no)) = normalized_batch
      AND request.id IS DISTINCT FROM NEW.id
  ) THEN
    RAISE EXCEPTION 'This batch number has already been issued. Enter a new batch number.'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.try_attach_madam_salma_manual_hourly_reports(
  p_party_id uuid,
  p_product_id uuid,
  p_report_date date,
  p_room_number integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  matched_request public.filling_requests%ROWTYPE;
  matching_request_count integer;
  manual_pcs integer;
  manual_cartons integer;
  manual_carton_pcs integer;
  saved_pcs integer;
  saved_cartons integer;
  saved_carton_pcs integer;
  has_incomplete_earlier_request boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      p_party_id::text || ':' || p_product_id::text || ':' ||
      p_report_date::text || ':' || p_room_number::text,
      0
    )
  );

  SELECT COUNT(*)::integer
  INTO matching_request_count
  FROM public.filling_requests AS request
  WHERE request.owner_scope = 'operations'
    AND request.party_id = p_party_id
    AND request.product_id = p_product_id
    AND request.required_date = p_report_date
    AND request.room_number = p_room_number;

  IF matching_request_count <> 1 THEN
    RETURN;
  END IF;

  SELECT *
  INTO matched_request
  FROM public.filling_requests AS request
  WHERE request.owner_scope = 'operations'
    AND request.party_id = p_party_id
    AND request.product_id = p_product_id
    AND request.required_date = p_report_date
    AND request.room_number = p_room_number
  LIMIT 1
  FOR UPDATE;

  IF matched_request.status NOT IN ('RECEIVED_BY_FILLING_INCHARGE', 'RECEIVED_AND_VERIFIED') THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.madam_salma_manual_hourly_reports AS manual_report
    WHERE manual_report.owner_scope = 'filling'
      AND manual_report.party_id = p_party_id
      AND manual_report.product_id = p_product_id
      AND manual_report.report_date = p_report_date
      AND manual_report.room_number = p_room_number
      AND manual_report.filling_request_id IS NULL
      AND (
        manual_report.mfg_date IS DISTINCT FROM matched_request.mfg_date
        OR manual_report.exp_date IS DISTINCT FROM matched_request.exp_date
      )
  ) THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.filling_requests AS earlier_request
    WHERE earlier_request.owner_scope = 'operations'
      AND earlier_request.required_date = matched_request.required_date
      AND earlier_request.room_number = matched_request.room_number
      AND (earlier_request.created_at, earlier_request.id) <
          (matched_request.created_at, matched_request.id)
      AND COALESCE((
        SELECT SUM(report.produced_pcs)
        FROM public.filling_hourly_production_reports AS report
        WHERE report.owner_scope = 'filling'
          AND report.filling_request_id = earlier_request.id
          AND report.report_date = p_report_date
      ), 0) < earlier_request.pcs_requested
  )
  INTO has_incomplete_earlier_request;

  IF has_incomplete_earlier_request THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.madam_salma_manual_hourly_reports AS manual_report
    JOIN public.filling_hourly_production_reports AS saved_report
      ON saved_report.owner_scope = 'filling'
     AND saved_report.filling_request_id = matched_request.id
     AND saved_report.report_date = p_report_date
     AND saved_report.hour_start = manual_report.hour_start
    WHERE manual_report.owner_scope = 'filling'
      AND manual_report.party_id = p_party_id
      AND manual_report.product_id = p_product_id
      AND manual_report.report_date = p_report_date
      AND manual_report.room_number = p_room_number
      AND manual_report.filling_request_id IS NULL
  ) THEN
    RETURN;
  END IF;

  SELECT
    COALESCE(SUM(manual_report.produced_pcs), 0)::integer,
    COALESCE(SUM(manual_report.cartons_completed), 0)::integer,
    MIN(manual_report.carton_pcs)
  INTO manual_pcs, manual_cartons, manual_carton_pcs
  FROM public.madam_salma_manual_hourly_reports AS manual_report
  WHERE manual_report.owner_scope = 'filling'
    AND manual_report.party_id = p_party_id
    AND manual_report.product_id = p_product_id
    AND manual_report.report_date = p_report_date
    AND manual_report.room_number = p_room_number
    AND manual_report.filling_request_id IS NULL;

  IF manual_carton_pcs IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.madam_salma_manual_hourly_reports AS manual_report
    WHERE manual_report.owner_scope = 'filling'
      AND manual_report.party_id = p_party_id
      AND manual_report.product_id = p_product_id
      AND manual_report.report_date = p_report_date
      AND manual_report.room_number = p_room_number
      AND manual_report.filling_request_id IS NULL
      AND manual_report.carton_pcs <> manual_carton_pcs
  ) THEN
    RETURN;
  END IF;

  SELECT
    COALESCE(SUM(saved_report.produced_pcs), 0)::integer,
    COALESCE(SUM(saved_report.cartons_completed), 0)::integer,
    MIN(saved_report.carton_pcs)
  INTO saved_pcs, saved_cartons, saved_carton_pcs
  FROM public.filling_hourly_production_reports AS saved_report
  WHERE saved_report.owner_scope = 'filling'
    AND saved_report.filling_request_id = matched_request.id
    AND saved_report.report_date = p_report_date;

  IF saved_carton_pcs IS NOT NULL AND saved_carton_pcs <> manual_carton_pcs THEN
    RETURN;
  END IF;
  IF saved_pcs + manual_pcs > matched_request.pcs_requested
     OR saved_cartons + manual_cartons >
       CEIL((saved_pcs + manual_pcs)::numeric / manual_carton_pcs)::integer
     OR saved_cartons + manual_cartons >
       CEIL(matched_request.pcs_requested::numeric / manual_carton_pcs)::integer THEN
    RETURN;
  END IF;

  UPDATE public.madam_salma_manual_hourly_reports
  SET filling_request_id = matched_request.id,
      updated_at = now()
  WHERE owner_scope = 'filling'
    AND party_id = p_party_id
    AND product_id = p_product_id
    AND report_date = p_report_date
    AND room_number = p_room_number
    AND filling_request_id IS NULL;

  INSERT INTO public.filling_hourly_production_reports (
    filling_request_id,
    report_date,
    hour_start,
    incharge_name,
    produced_pcs,
    carton_pcs,
    cartons_completed,
    created_by,
    updated_at,
    owner_scope
  )
  SELECT
    matched_request.id,
    manual_report.report_date,
    manual_report.hour_start,
    manual_report.incharge_name,
    manual_report.produced_pcs,
    manual_report.carton_pcs,
    manual_report.cartons_completed,
    manual_report.created_by,
    now(),
    'filling'
  FROM public.madam_salma_manual_hourly_reports AS manual_report
  WHERE manual_report.owner_scope = 'filling'
    AND manual_report.party_id = p_party_id
    AND manual_report.product_id = p_product_id
    AND manual_report.report_date = p_report_date
    AND manual_report.room_number = p_room_number
    AND manual_report.filling_request_id = matched_request.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.attach_madam_salma_manual_reports_to_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  candidate record;
BEGIN
  IF NEW.required_date IS NOT NULL AND NEW.room_number IS NOT NULL THEN
    FOR candidate IN
      SELECT
        manual_report.party_id,
        manual_report.product_id,
        manual_report.report_date,
        manual_report.room_number
      FROM public.madam_salma_manual_hourly_reports AS manual_report
      JOIN public.filling_requests AS request
        ON request.owner_scope = 'operations'
       AND request.party_id = manual_report.party_id
       AND request.product_id = manual_report.product_id
       AND request.required_date = manual_report.report_date
       AND request.room_number = manual_report.room_number
      WHERE manual_report.owner_scope = 'filling'
        AND manual_report.filling_request_id IS NULL
        AND manual_report.report_date = NEW.required_date
        AND manual_report.room_number = NEW.room_number
      GROUP BY
        manual_report.party_id,
        manual_report.product_id,
        manual_report.report_date,
        manual_report.room_number
      ORDER BY MIN(request.created_at)
    LOOP
      PERFORM public.try_attach_madam_salma_manual_hourly_reports(
        candidate.party_id,
        candidate.product_id,
        candidate.report_date,
        candidate.room_number
      );
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.retry_madam_salma_manual_report_links()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target_room integer;
  candidate record;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  SELECT request.room_number
  INTO target_room
  FROM public.filling_requests AS request
  WHERE request.owner_scope = 'operations'
    AND request.id = NEW.filling_request_id;

  IF target_room IS NULL THEN
    RETURN NEW;
  END IF;

  FOR candidate IN
    SELECT
      manual_report.party_id,
      manual_report.product_id,
      manual_report.report_date,
      manual_report.room_number
    FROM public.madam_salma_manual_hourly_reports AS manual_report
    JOIN public.filling_requests AS request
      ON request.owner_scope = 'operations'
     AND request.party_id = manual_report.party_id
     AND request.product_id = manual_report.product_id
     AND request.required_date = manual_report.report_date
     AND request.room_number = manual_report.room_number
    WHERE manual_report.owner_scope = 'filling'
      AND manual_report.filling_request_id IS NULL
      AND manual_report.report_date = NEW.report_date
      AND manual_report.room_number = target_room
    GROUP BY
      manual_report.party_id,
      manual_report.product_id,
      manual_report.report_date,
      manual_report.room_number
    ORDER BY MIN(request.created_at)
  LOOP
    PERFORM public.try_attach_madam_salma_manual_hourly_reports(
      candidate.party_id,
      candidate.product_id,
      candidate.report_date,
      candidate.room_number
    );
  END LOOP;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_madam_salma_manual_report_from_request_report()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.madam_salma_manual_hourly_reports
  SET incharge_name = NEW.incharge_name,
      produced_pcs = NEW.produced_pcs,
      carton_pcs = NEW.carton_pcs,
      cartons_completed = NEW.cartons_completed,
      updated_at = now()
  WHERE owner_scope = 'filling'
    AND filling_request_id = NEW.filling_request_id
    AND report_date = NEW.report_date
    AND hour_start = NEW.hour_start;
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
