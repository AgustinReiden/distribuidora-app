-- Control negativo de scripts/concurrencia/r1744-comprobante-y-cierre.sh (#1744). Saca la toma de la
-- rendición de cambiar_tipo_factura_pedido (la deja como antes de NNN_ola3_rendicion_cambio_comprobante) en
-- la copia LOCAL de Docker. Con esto los dos escenarios del guion tienen que dar FALLA. NUNCA contra prod.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -v ON_ERROR_STOP=1 < scripts/concurrencia/controles-negativos-r1744.sql
DO $neg$
DECLARE
  v_def text := pg_get_functiondef('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)'::regprocedure);
  v_de  text := '     AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'control negativo r1744: la toma no está una vez en cambiar_tipo_factura_pedido (¿falta la migración?)';
  END IF;
  EXECUTE replace(v_def, v_de, '     AND false AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(');
END
$neg$;
