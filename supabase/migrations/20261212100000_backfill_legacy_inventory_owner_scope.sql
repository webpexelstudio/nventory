DO $$
BEGIN
  ALTER TABLE public.inventory DISABLE TRIGGER inventory_guard_owner_scope;
  ALTER TABLE public.inventory_logs DISABLE TRIGGER inventory_logs_guard_owner_scope;

  UPDATE public.inventory
  SET owner_scope = 'operations'
  WHERE owner_scope IS NULL;

  UPDATE public.inventory_logs
  SET owner_scope = 'operations'
  WHERE owner_scope IS NULL;

  ALTER TABLE public.inventory ENABLE TRIGGER inventory_guard_owner_scope;
  ALTER TABLE public.inventory_logs ENABLE TRIGGER inventory_logs_guard_owner_scope;
END;
$$;
