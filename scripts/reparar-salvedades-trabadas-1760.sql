-- Reparación de #1760: saca la marca de salvedades que una edición posterior ya corrigió (el caso que
-- anular_salvedad rechaza con 'pedido_editado'), con anular_salvedad_solo_marca. Requiere la migración
-- 579_ola3_salvedad_anular_desde_pedido aplicada.
--
-- La corre quien coordina, con el OK del dueño. Sin ids en el repo (el repo es público): se completan los
-- tres valores de `params` antes de correrla. Va en una transacción; el primer bloque sólo mira, el segundo
-- anula y verifica, y si algo no da, el ROLLBACK deja todo como estaba.
--
--   salvedades: los ids de las salvedades a anular (las del pedido del caso).
--   admin:      el uuid de un admin activo de la sucursal (queda como quien la anuló en salvedad_historial).
--   motivo:     el motivo que queda en la salvedad y en su historial.

BEGIN;

CREATE TEMP TABLE params ON COMMIT DROP AS
SELECT ARRAY[]::bigint[]                             AS salvedades,  -- completar: ARRAY[<id>, <id>]
       NULL::uuid                                    AS admin,       -- completar
       'La edición posterior del pedido ya corrigió las cantidades, el stock y la plata (#1760).'::text AS motivo;

-- 1 · Mirar: cada salvedad tiene que estar viva, con una edición posterior de los renglones; el admin tiene que
--     serlo en la sucursal de cada una. Si tiene merma o rotura viva, la anulación la anula (las unidades vuelven
--     al stock) y compensa la rotura (decisión del dueño del 07/12).
SELECT s.id, s.pedido_id, s.sucursal_id, s.motivo, s.estado_resolucion,
       EXISTS (SELECT 1 FROM pedido_historial h
                WHERE h.pedido_id = s.pedido_id AND h.sucursal_id = s.sucursal_id
                  AND h.campo_modificado = 'items' AND h.created_at > s.created_at) AS editado_despues,
       EXISTS (SELECT 1 FROM mermas_stock m WHERE m.salvedad_id = s.id AND m.anulada_at IS NULL) AS merma_viva,
       EXISTS (SELECT 1 FROM empleado_movimientos m
                WHERE m.salvedad_id = s.id AND m.tipo = 'rotura' AND m.revierte_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM empleado_movimientos rv WHERE rv.revierte_id = m.id)) AS rotura_viva
  FROM salvedades_items s, params p
 WHERE s.id = ANY (p.salvedades)
 ORDER BY s.id;

-- 2 · Anular, como el admin en la sucursal de cada salvedad, y verificar.
DO $reparar$
DECLARE
  p   record;
  r   record;
  v_j jsonb;
BEGIN
  SELECT * INTO p FROM params;
  IF cardinality(p.salvedades) = 0 OR p.admin IS NULL THEN
    RAISE EXCEPTION 'completar los parámetros (salvedades y admin)';
  END IF;
  IF (SELECT count(*) FROM salvedades_items WHERE id = ANY (p.salvedades)) <> cardinality(p.salvedades) THEN
    RAISE EXCEPTION 'alguna salvedad no existe';
  END IF;

  FOR r IN SELECT s.id, s.sucursal_id FROM salvedades_items s WHERE s.id = ANY (p.salvedades) ORDER BY s.id LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p.admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p.admin::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', r.sucursal_id::text)::text, true);
    v_j := public.anular_salvedad_solo_marca(r.id, p.motivo);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'salvedad %: %', r.id, v_j;
    END IF;
    RAISE NOTICE 'salvedad % anulada (sólo la marca)', r.id;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.headers', '', true);

  IF EXISTS (SELECT 1 FROM salvedades_items WHERE id = ANY (p.salvedades) AND estado_resolucion <> 'anulada')
     OR (SELECT count(*) FROM salvedad_historial
          WHERE salvedad_id = ANY (p.salvedades) AND accion = 'anulacion_solo_marca') <> cardinality(p.salvedades) THEN
    RAISE EXCEPTION 'la verificación no da: no se anula nada';
  END IF;
END
$reparar$;

-- Si el bloque 2 terminó sin error y lo de arriba da lo esperado: COMMIT. Si no: ROLLBACK.
-- COMMIT;
