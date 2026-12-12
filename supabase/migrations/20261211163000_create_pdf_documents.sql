CREATE TABLE IF NOT EXISTS public.pdf_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name text NOT NULL CHECK (btrim(file_name) <> ''),
  file_path text NOT NULL CHECK (btrim(file_path) <> ''),
  mime_type text NOT NULL DEFAULT 'application/pdf'
    CHECK (mime_type = 'application/pdf'),
  file_size bigint NOT NULL CHECK (file_size >= 0 AND file_size <= 26214400),
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS pdf_documents_file_path_uidx
  ON public.pdf_documents (file_path);

CREATE INDEX IF NOT EXISTS pdf_documents_created_at_idx
  ON public.pdf_documents (created_at DESC);

ALTER TABLE public.pdf_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pdf_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.pdf_documents TO authenticated;

DROP POLICY IF EXISTS pdf_documents_read_internal_roles ON public.pdf_documents;
CREATE POLICY pdf_documents_read_internal_roles
  ON public.pdf_documents
  FOR SELECT
  TO authenticated
  USING (public.has_app_role('admin', 'warehouse', 'inventory_viewer'));

DROP POLICY IF EXISTS pdf_documents_insert_internal_roles ON public.pdf_documents;
CREATE POLICY pdf_documents_insert_internal_roles
  ON public.pdf_documents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_app_role('admin', 'warehouse', 'inventory_viewer')
    AND uploaded_by = (SELECT auth.uid())
  );

DROP POLICY IF EXISTS pdf_documents_delete_internal_roles ON public.pdf_documents;
CREATE POLICY pdf_documents_delete_internal_roles
  ON public.pdf_documents
  FOR DELETE
  TO authenticated
  USING (public.has_app_role('admin', 'warehouse', 'inventory_viewer'));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'pdf_documents',
  'pdf_documents',
  false,
  26214400,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = 26214400,
  allowed_mime_types = ARRAY['application/pdf'];

DROP POLICY IF EXISTS pdf_documents_storage_read ON storage.objects;
CREATE POLICY pdf_documents_storage_read
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'pdf_documents'
    AND public.has_app_role('admin', 'warehouse', 'inventory_viewer')
  );

DROP POLICY IF EXISTS pdf_documents_storage_insert ON storage.objects;
CREATE POLICY pdf_documents_storage_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'pdf_documents'
    AND public.has_app_role('admin', 'warehouse', 'inventory_viewer')
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS pdf_documents_storage_delete ON storage.objects;
CREATE POLICY pdf_documents_storage_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'pdf_documents'
    AND public.has_app_role('admin', 'warehouse', 'inventory_viewer')
  );

NOTIFY pgrst, 'reload schema';
