-- ============================================================================
-- MÓDULO DE DESPACHOS Y RECEPCIÓN AUDITADA DE BULTOS DESDE EMPAQUE
-- Proyecto: CDI App (producción)
-- Script 100% idempotente: seguro para ejecutar múltiples veces sin pérdida de datos.
-- ============================================================================

BEGIN;

-- 1. Asegurar función trigger segura con search_path fijo
CREATE OR REPLACE FUNCTION public.update_modified_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 2. Columnas de auditoría de recepción en Despachos sobre `public.produccion_pedidos`
ALTER TABLE public.produccion_pedidos ADD COLUMN IF NOT EXISTS recibido_despachos_at TIMESTAMPTZ;
ALTER TABLE public.produccion_pedidos ADD COLUMN IF NOT EXISTS recibido_despachos_por TEXT;
ALTER TABLE public.produccion_pedidos ADD COLUMN IF NOT EXISTS recibido_despachos_obs TEXT;
ALTER TABLE public.produccion_pedidos ADD COLUMN IF NOT EXISTS estado_bulto TEXT;

CREATE INDEX IF NOT EXISTS idx_produccion_pedidos_recibido_despachos_at
  ON public.produccion_pedidos (recibido_despachos_at);

CREATE INDEX IF NOT EXISTS idx_produccion_pedidos_estado_bulto
  ON public.produccion_pedidos (estado_bulto);

-- 3. Asegurar tabla de auditoría logística por bulto `public.despachos_logistica`
CREATE TABLE IF NOT EXISTS public.despachos_logistica (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid()
);

ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS bulto_key TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS pedido_num TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS numero_empaque TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS codigo_remision TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS bulto_id TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS codigo_paquete TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS codigo_unico_bulto TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS bulto_consecutivo INTEGER;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS total_bultos INTEGER;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS tipo_empaque TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS cliente TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS estado_bulto TEXT DEFAULT 'PENDIENTE_RECEPCION';
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS empacado_por TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS empacado_at TIMESTAMPTZ;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS entregado_despachos_at TIMESTAMPTZ;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS entregado_despachos_por TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS recibido_despachos_at TIMESTAMPTZ;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS recibido_despachos_por TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS recibido_despachos_email TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS recibido_despachos_uid UUID;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS recibido_despachos_obs TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS metodo_recepcion TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS despachado_at TIMESTAMPTZ;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS despachado_por TEXT;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS datos_logistica JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS items_bulto JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS order_id UUID;
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS origen_registro TEXT DEFAULT 'BULTO_QR';
ALTER TABLE public.despachos_logistica ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 4. Índices de consulta rápida y trazabilidad
CREATE INDEX IF NOT EXISTS idx_despachos_logistica_bulto_key
  ON public.despachos_logistica (bulto_key);

CREATE INDEX IF NOT EXISTS idx_despachos_logistica_order_id
  ON public.despachos_logistica (order_id);

CREATE INDEX IF NOT EXISTS idx_despachos_logistica_pedido_num
  ON public.despachos_logistica (pedido_num);

CREATE INDEX IF NOT EXISTS idx_despachos_logistica_estado_bulto
  ON public.despachos_logistica (estado_bulto);

CREATE INDEX IF NOT EXISTS idx_despachos_logistica_recibido_at
  ON public.despachos_logistica (recibido_despachos_at);

CREATE INDEX IF NOT EXISTS idx_despachos_logistica_updated_at
  ON public.despachos_logistica (updated_at);

-- 5. Seguridad RLS y permisos mínimos (solo usuarios autenticados)
ALTER TABLE public.despachos_logistica ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.despachos_logistica FROM anon, PUBLIC;
REVOKE TRUNCATE ON TABLE public.despachos_logistica FROM authenticated;

DROP POLICY IF EXISTS "Permitir acceso app despachos" ON public.despachos_logistica;
DROP POLICY IF EXISTS "Acceso Exclusivo a Personal Autenticado" ON public.despachos_logistica;
CREATE POLICY "Acceso Exclusivo a Personal Autenticado"
  ON public.despachos_logistica
  FOR ALL
  TO authenticated
  USING ((SELECT auth.role()) = 'authenticated')
  WITH CHECK ((SELECT auth.role()) = 'authenticated');

-- 6. Trigger automático de `updated_at`
DROP TRIGGER IF EXISTS trg_despachos_logistica_updated_at ON public.despachos_logistica;
CREATE TRIGGER trg_despachos_logistica_updated_at
  BEFORE UPDATE ON public.despachos_logistica
  FOR EACH ROW
  WHEN (OLD IS DISTINCT FROM NEW)
  EXECUTE FUNCTION public.update_modified_column();

-- 7. Recargar caché de esquema de PostgREST
NOTIFY pgrst, 'reload schema';

COMMIT;
