CREATE OR REPLACE FUNCTION public.get_limited_filling_component_shortages(
  p_party_id text,
  p_product_id text,
  p_requested_pcs integer
)
RETURNS TABLE (
  component_type text,
  required_quantity numeric,
  available_quantity numeric,
  shortage_quantity numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR NOT public.has_app_role('transport_filling_requester') THEN
    RAISE EXCEPTION 'You are not allowed to check filling component stock.'
      USING ERRCODE = '42501';
  END IF;

  IF p_requested_pcs IS NULL OR p_requested_pcs < 0 THEN
    RAISE EXCEPTION 'Requested quantity cannot be negative.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.parties AS allowed_party
    JOIN public.products AS allowed_product
      ON allowed_product.party_id::text = allowed_party.id::text
    WHERE allowed_party.id::text = p_party_id
      AND allowed_product.id::text = p_product_id
      AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
  ) THEN
    RAISE EXCEPTION 'This party and product are not available to this account.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH selected_product AS (
    SELECT allowed_party.name AS party_name, allowed_product.product_name
    FROM public.parties AS allowed_party
    JOIN public.products AS allowed_product
      ON allowed_product.party_id::text = allowed_party.id::text
    WHERE allowed_party.id::text = p_party_id
      AND allowed_product.id::text = p_product_id
      AND lower(btrim(allowed_party.name)) IN ('nigehban', 'maxitech')
  ),
  bom_rows AS (
    SELECT
      lower(coalesce(nullif(btrim(bom.component_type::text), ''), 'component')) AS item_type,
      coalesce(
        nullif(to_jsonb(bom)->>'qty_per_unit', '')::numeric,
        nullif(to_jsonb(bom)->>'quantity', '')::numeric,
        1::numeric
      ) AS configured_qty
    FROM public.product_bom AS bom
    WHERE bom.product_id::text = p_product_id
  ),
  components AS (
    SELECT
      bom.item_type,
      CASE WHEN bom.configured_qty > 0 THEN bom.configured_qty ELSE 1::numeric END AS qty_per_unit
    FROM bom_rows AS bom

    UNION ALL

    SELECT fallback.item_type, fallback.qty_per_unit
    FROM (VALUES
      ('bottle'::text, 1::numeric),
      ('cap'::text, 1::numeric),
      ('nozzle'::text, 1::numeric),
      ('seal'::text, 1::numeric),
      ('carton'::text, 0.1::numeric)
    ) AS fallback(item_type, qty_per_unit)
    WHERE NOT EXISTS (SELECT 1 FROM bom_rows)
  ),
  stock AS (
    SELECT
      lower(btrim(inventory.component_type::text)) AS item_type,
      sum(coalesce(inventory.quantity, 0)::numeric) AS quantity
    FROM public.inventory AS inventory
    CROSS JOIN selected_product
    WHERE (
      inventory.party_id::text = p_party_id
      OR (
        inventory.party_id IS NULL
        AND lower(btrim(inventory.party_name)) = lower(btrim(selected_product.party_name))
      )
    )
      AND (
        inventory.product_id::text = p_product_id
        OR (
          inventory.product_id IS NULL
          AND lower(btrim(inventory.product_name)) = lower(btrim(selected_product.product_name))
        )
      )
    GROUP BY lower(btrim(inventory.component_type::text))
  )
  SELECT
    components.item_type,
    p_requested_pcs::numeric * components.qty_per_unit,
    coalesce(stock.quantity, 0::numeric),
    greatest(
      p_requested_pcs::numeric * components.qty_per_unit - coalesce(stock.quantity, 0::numeric),
      0::numeric
    )
  FROM components
  LEFT JOIN stock ON stock.item_type = components.item_type
  ORDER BY components.item_type;
END;
$$;

REVOKE ALL ON FUNCTION public.get_limited_filling_component_shortages(text, text, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_limited_filling_component_shortages(text, text, integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
