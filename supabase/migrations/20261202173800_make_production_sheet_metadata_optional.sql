ALTER TABLE public.production_data_sheets
  ALTER COLUMN room_name DROP NOT NULL,
  ALTER COLUMN packing_incharge DROP NOT NULL,
  ALTER COLUMN production_incharge DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS production_data_sheets_room_name_check,
  DROP CONSTRAINT IF EXISTS production_data_sheets_packing_incharge_check,
  DROP CONSTRAINT IF EXISTS production_data_sheets_production_incharge_check;

NOTIFY pgrst, 'reload schema';
