UPDATE public.inventory
SET carton_count = NULL
WHERE lower(btrim(component_type)) IN (
    'carton',
    'cartons',
    'master_carton',
    'master_cartons',
    'master_carton_box',
    'master_carton_boxes'
  )
  AND NULLIF(btrim(carton_count::text), '') = '0';

ALTER TABLE public.inventory
  ALTER COLUMN carton_count DROP DEFAULT;

NOTIFY pgrst, 'reload schema';
