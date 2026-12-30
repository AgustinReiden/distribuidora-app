-- Ensayo de la migración NNN_reponer_y_vencidos: productos_para_reponer(), o sea lo vendido en 30 días neto de
-- notas de crédito, el proveedor, el stock en la otra sucursal y quién la puede llamar.
--
-- Corre sobre la base local SIN dejar rastro: un único DO que termina SIEMPRE en RAISE EXCEPTION.
--   'ENSAYO OK …'    -> todas las aserciones pasaron.
--   'ENSAYO FALLÓ …' -> lista de lo que no se cumplió. Antes de la migración, falla.

DO $ensayo$
DECLARE
  v_ad uuid; h date := public._tablero_hoy();
  v_m date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date;
  p bigint; q bigint; z bigint; t1 bigint; t2 bigint; r jsonb; x jsonb; ped bigint; v_prov bigint; cli bigint; b1 bigint; b2 bigint;
BEGIN
  -- -------------------------------------------------------------------------
  -- Ayudantes (los mismos en los cuatro ensayos de conteos, reponer y vencidos)
  -- -------------------------------------------------------------------------
  CREATE FUNCTION pg_temp.como(p_user uuid, p_suc bigint, p_sql text)
  RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  END $f$;

  -- Una RPC que devuelve {success}: si no entró, el dato está mal armado y el ensayo corta ahí.
  CREATE FUNCTION pg_temp.rpc(p_suc bigint, p_que text, p_sql text)
  RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb := pg_temp.como(current_setting('acep.ad')::uuid, p_suc, p_sql)::jsonb;
  BEGIN
    IF NOT COALESCE((v->>'success')::boolean, true) THEN
      RAISE EXCEPTION 'DATO MAL ARMADO · %: %', p_que, v;
    END IF;
    RETURN v;
  END $f$;

  -- Anota cada punto: los que se cumplen y los que no, todos en la salida.
  CREATE TABLE pg_temp.puntos (n serial, ok boolean, que text);
  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text)
  RETURNS void LANGUAGE sql AS $f$
    INSERT INTO pg_temp.puntos (ok, que) VALUES (p_ok IS TRUE, p_que);
  $f$;
  CREATE FUNCTION pg_temp.veredicto(p_tema text)
  RETURNS text LANGUAGE sql AS $f$
    SELECT CASE WHEN bool_and(ok) THEN 'ENSAYO OK · ' ELSE 'ENSAYO FALLÓ · ' END || p_tema || E'\n'
           || string_agg(CASE WHEN ok THEN '  pasa   ' ELSE '  FALLA  ' END || que, E'\n' ORDER BY n)
      FROM pg_temp.puntos;
  $f$;

  -- El estado de resultados como lo pide la pantalla.
  CREATE FUNCTION pg_temp.er(p_suc bigint, p_mes date, p_user uuid DEFAULT NULL)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(COALESCE(p_user, current_setting('acep.ad')::uuid), COALESCE(p_suc, 1),
             format('SELECT public.estado_resultados(%s, %L::date)::text', COALESCE(p_suc::text, 'NULL'), p_mes))::jsonb;
  $f$;
  CREATE FUNCTION pg_temp.res(p_suc bigint, p_mes date)
  RETURNS numeric LANGUAGE sql AS $f$
    SELECT round((pg_temp.er(p_suc, p_mes)->'actual'->>'resultado_sucursal')::numeric, 2);
  $f$;
  -- Cuánto le resta el resultado a la contribución además de lo que ya resta hoy (envíos, ingresos
  -- brutos, gastos y sueldos): lo que mide el consumo interno y el IVA sin mirar cómo se llaman.
  CREATE FUNCTION pg_temp.resta_nueva(p jsonb)
  RETURNS numeric LANGUAGE sql AS $f$
    SELECT round((p->'contribucion'->>'total')::numeric + (p->>'envios')::numeric - (p->'ingresos_brutos'->>'total')::numeric
           - (p->'gastos'->>'total')::numeric - (p->'personal'->>'total')::numeric - (p->>'resultado_sucursal')::numeric, 2);
  $f$;
  CREATE FUNCTION pg_temp.resta(p_suc bigint, p_mes date)
  RETURNS numeric LANGUAGE sql AS $f$ SELECT pg_temp.resta_nueva(pg_temp.er(p_suc, p_mes)->'actual'); $f$;
  CREATE FUNCTION pg_temp.kpi(p_suc bigint, p_mes date)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(current_setting('acep.ad')::uuid, COALESCE(p_suc, 1),
             format('SELECT (public.reporte_gerencial(%s, %L::date, %L::date, false, false)->''kpis'')::text',
                    COALESCE(p_suc::text, 'NULL'), p_mes, (p_mes + interval '1 month')::date - 1))::jsonb;
  $f$;

  -- Un producto sin stock ni costo: todo lo que tenga sale de las compras del ensayo.
  CREATE FUNCTION pg_temp.prod(p_suc bigint, p_nombre text)
  RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO productos (nombre, sucursal_id, precio, stock, porcentaje_iva, condicion_iva)
    VALUES ('ZZ acep ' || p_nombre || ' ' || gen_random_uuid(), p_suc, 1500, 0, 21, 'gravado') RETURNING id;
  $f$;

  -- Todo el ensayo corre en una transacción, así que cada movimiento de stock nace con la misma hora.
  -- Esto le pone a lo último que se movió la hora del caso, para que el orden de los hechos se pueda leer.
  CREATE FUNCTION pg_temp.fechar(p_ts timestamptz)
  RETURNS void LANGUAGE sql AS $f$
    UPDATE stock_historico SET created_at = p_ts WHERE created_at = now();
  $f$;

  -- Una compra por la RPC del front. p_unit: el neto de una A; lo pagado, en B, C o ZZ.
  -- p_alic: la alícuota de IVA (0 = exento). p_flete: un flete gravado dentro de la misma factura A.
  CREATE FUNCTION pg_temp.compra(p_suc bigint, p_prod bigint, p_cant int, p_unit numeric, p_tipo text, p_letra text, p_dia date,
                                 p_alic numeric DEFAULT 21, p_flete numeric DEFAULT 0)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; v_id bigint; v_sub numeric := round(p_cant * p_unit, 2);
          v_iva numeric := CASE WHEN p_tipo = 'FC' AND p_letra IN ('A', 'M') THEN round((p_cant * p_unit + p_flete) * p_alic / 100, 2) ELSE 0 END;
  BEGIN
    v := pg_temp.rpc(p_suc, 'compra', format(
      'SELECT public.registrar_compra_completa(%s, %L, %L, %L::date, %s, %s, 0, %s, ''efectivo'', NULL, %L::uuid, %L::jsonb, %L, p_letra_comprobante => %L, p_bonificaciones => %s, p_cargos => %L::jsonb)::text',
      (SELECT id FROM proveedores WHERE sucursal_id = p_suc ORDER BY id LIMIT 1), 'Proveedor de ensayo', left(gen_random_uuid()::text, 18),
      p_dia, v_sub, v_iva, v_sub + p_flete + v_iva, current_setting('acep.ad'),
      jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'costo_unitario', p_unit, 'subtotal', v_sub,
        'bonificacion', 0, 'porcentaje_iva', CASE WHEN p_tipo = 'FC' THEN p_alic ELSE 0 END, 'impuestos_internos', 0,
        'condicion_iva', CASE WHEN p_alic = 0 THEN 'exento' ELSE 'gravado' END)),
      p_tipo, p_letra, p_flete,
      CASE WHEN p_flete = 0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('concepto', 'Flete', 'monto', p_flete,
        'condicion_iva', 'gravado', 'en_factura', true, 'prorratea_al_costo', true, 'base_prorrateo', 'unidades', 'pesos', '{"0": 1}'::jsonb)) END));
    v_id := (v->>'compra_id')::bigint;
    IF v_id IS NULL THEN RAISE EXCEPTION 'DATO MAL ARMADO · la compra no entró: %', v; END IF;
    -- La hora de carga, el mismo día de la factura.
    PERFORM pg_temp.fechar((p_dia + time '09:00') AT TIME ZONE 'America/Argentina/Buenos_Aires');
    UPDATE compras SET created_at = (p_dia + time '09:00') AT TIME ZONE 'America/Argentina/Buenos_Aires' WHERE id = v_id;
    UPDATE compra_items SET created_at = (p_dia + time '09:00') AT TIME ZONE 'America/Argentina/Buenos_Aires' WHERE compra_id = v_id;
    RETURN v_id;
  END $f$;

  CREATE FUNCTION pg_temp.linea(p_prod bigint, p_cant int, p_precio numeric)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio));
  $f$;

  -- Un pedido por la RPC del front, entregado ese día. ZZ (sin factura), FC o VB (consumo interno).
  CREATE FUNCTION pg_temp.venta(p_suc bigint, p_items jsonb, p_dia date, p_tipo text DEFAULT 'ZZ')
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; v_id bigint; v_t numeric; v_n numeric; v_cli bigint;
  BEGIN
    SELECT id INTO v_cli FROM clientes WHERE sucursal_id = p_suc AND activo ORDER BY id LIMIT 1;
    IF p_tipo = 'VB' THEN
      UPDATE clientes SET tipo_factura_default = 'VB' WHERE id = v_cli;
    END IF;
    SELECT SUM((x->>'cantidad')::numeric * (x->>'precio_unitario')::numeric) INTO v_t FROM jsonb_array_elements(p_items) x;
    v_n := CASE WHEN p_tipo = 'FC' THEN round(v_t / 1.21, 2) ELSE v_t END;
    v := pg_temp.rpc(p_suc, 'pedido ' || p_tipo, format(
      'SELECT public.crear_pedido_completo(%s, %s, %L::uuid, %L::jsonb, p_fecha => %L::date, p_tipo_factura => %L, p_total_neto => %s, p_total_iva => %s)::text',
      v_cli, v_t, current_setting('acep.ad'), p_items, p_dia, p_tipo, v_n, v_t - v_n));
    v_id := (v->>'pedido_id')::bigint;
    IF v_id IS NULL THEN RAISE EXCEPTION 'DATO MAL ARMADO · el pedido no entró: %', v; END IF;
    PERFORM pg_temp.fechar((p_dia + time '11:00') AT TIME ZONE 'America/Argentina/Buenos_Aires');
    UPDATE pedidos SET created_at = (p_dia + time '11:00') AT TIME ZONE 'America/Argentina/Buenos_Aires' WHERE id = v_id;
    IF p_tipo = 'VB' THEN
      UPDATE clientes SET tipo_factura_default = 'ZZ' WHERE id = v_cli;
    ELSE
      UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                         fecha_entrega = (p_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
       WHERE id = v_id;
    END IF;
    RETURN v_id;
  END $f$;

  -- El admin de las dos sucursales de la semilla.
  SELECT p.id INTO v_ad FROM perfiles p
   WHERE p.rol = 'admin' AND p.activo
     AND (SELECT array_agg(us.sucursal_id ORDER BY us.sucursal_id) FROM usuario_sucursales us WHERE us.usuario_id = p.id)
         @> ARRAY[1, 2]::bigint[]
   LIMIT 1;
  IF v_ad IS NULL THEN RAISE EXCEPTION 'DATO MAL ARMADO · no hay un admin de las sucursales 1 y 2'; END IF;
  PERFORM set_config('acep.ad', v_ad::text, true);
  IF pg_temp.resta(1, v_m) <> 0 OR pg_temp.resta(2, v_m) <> 0 THEN
    RAISE EXCEPTION 'DATO MAL ARMADO · el mes del ensayo no arranca vacío';
  END IF;


  -- ---- Ayudantes de este paquete ----
  -- Los usuarios de la semilla, por rol y sucursal.
  PERFORM set_config('acep.' || q.nombre, (
            SELECT p.id::text FROM perfiles p JOIN usuario_sucursales us ON us.usuario_id = p.id
             WHERE p.activo AND p.rol = q.rol AND us.sucursal_id = q.suc
               AND NOT EXISTS (SELECT 1 FROM usuario_sucursales o WHERE o.usuario_id = p.id AND o.sucursal_id <> q.suc)
             ORDER BY p.id LIMIT 1), true)
     FROM (VALUES ('enc', 'encargado', 1), ('prev', 'preventista', 1), ('dep', 'deposito', 1),
                  ('chofer', 'transportista', 1), ('prev2', 'preventista', 2)) AS q(nombre, rol, suc);
  -- Corre algo como un usuario y, si da error, lo devuelve como {"error": …}: lo que todavía no existe
  -- tiene que contar como «falla», no cortar el resto.
  CREATE FUNCTION pg_temp.intenta(p_quien text, p_suc bigint, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  BEGIN
    RETURN pg_temp.como(current_setting('acep.' || p_quien)::uuid, p_suc, p_sql)::jsonb;
  EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('error', SQLERRM, 'codigo', SQLSTATE);
  END $f$;
  -- Rechazado por permiso. «No existe la función» no es un rechazo.
  CREATE FUNCTION pg_temp.rechazado(j jsonb) RETURNS boolean LANGUAGE sql AS $f$
    SELECT j ? 'error' AND j->>'codigo' NOT IN ('42883', '42P01', '42703') $f$;
  CREATE FUNCTION pg_temp.de(j jsonb, p_prod bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT e FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j) = 'array' THEN j WHEN jsonb_typeof(j->'productos') = 'array' THEN j->'productos' ELSE '[]' END) e
     WHERE (e->>'producto_id')::bigint = p_prod $f$;
  -- Cuenta un producto con la planilla de verdad y la aplica. p_ts: cuándo fue el conteo.
  CREATE FUNCTION pg_temp.contar(p_suc bigint, p_prod bigint, p_contado int, p_ts timestamptz) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE pl jsonb; r jsonb;
  BEGIN
    pl := pg_temp.de(pg_temp.rpc(p_suc, 'planilla', 'SELECT public.planilla_control_stock()::text'), p_prod);
    IF pl IS NULL THEN RAISE EXCEPTION 'DATO MAL ARMADO · el producto no está en la planilla'; END IF;
    r := pg_temp.rpc(p_suc, 'conteo', format('SELECT public.aplicar_control_stock(%L::jsonb, ''ensayo'', gen_random_uuid())::text',
           jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'stock_real', p_contado,
             'stock_planilla', (pl->>'stock')::int, 'tiene_que_haber', (pl->>'tiene_que_haber')::int))));
    IF (r->>'total_items')::int <> 1 THEN RAISE EXCEPTION 'DATO MAL ARMADO · el conteo no ajustó: %', r; END IF;
    UPDATE control_stock_sesiones SET fecha = p_ts WHERE id = (r->>'sesion_id')::bigint;
    PERFORM pg_temp.fechar(p_ts);
    PERFORM set_config(k, '', true) FROM unnest(ARRAY['app.stock_origen','app.stock_ref_tipo','app.stock_ref_id','app.stock_user_id','app.stock_pedido_item_id']) k;
    RETURN r;
  END $f$;
  CREATE FUNCTION pg_temp.alas(d date, h time) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT (d + h) AT TIME ZONE 'America/Argentina/Buenos_Aires' $f$;
  SELECT id INTO cli FROM clientes WHERE sucursal_id = 1 AND activo ORDER BY id LIMIT 1;
  -- P1: 60 vendidos en los últimos 30 días; nada de esto cuenta: 7 hace 40 días, 5 sin entregar, 4 de consumo interno.
  p := pg_temp.prod(1, 'p1'); UPDATE productos SET stock = 76, costo_real = 1000, costo_promedio = 1000 WHERE id = p;
  PERFORM pg_temp.venta(1, pg_temp.linea(p, 40, 1500), h - 1); PERFORM pg_temp.venta(1, pg_temp.linea(p, 20, 1500), h - 20);
  PERFORM pg_temp.venta(1, pg_temp.linea(p, 7, 1500), h - 40); PERFORM pg_temp.venta(1, pg_temp.linea(p, 4, 0), h - 2, 'VB');
  PERFORM pg_temp.rpc(1, 'pendiente', format('SELECT public.crear_pedido_completo(%s, 7500, %L::uuid, %L::jsonb)::text', cli, v_ad, pg_temp.linea(p, 5, 1500)));
  UPDATE productos SET stock = 0, stock_minimo = 0 WHERE id = p;
  r := pg_temp.intenta('ad', 1, 'SELECT public.productos_para_reponer()::text'); x := pg_temp.de(r, p);
  PERFORM pg_temp.chk((x->>'vendido')::numeric = 60, format('P1 vendió 60 en 30 días y está en cero: dice 60; hoy %s', COALESCE(x->>'vendido', r->>'error')));
  PERFORM pg_temp.chk(x IS NOT NULL AND (SELECT stock_minimo FROM productos WHERE id = p) = 0, 'P2 y aparece aunque tenga el mínimo en 0');

  -- P3: devuelven 10 con una nota de crédito: quedan 50.
  SELECT i.pedido_id INTO ped FROM pedido_items i WHERE i.producto_id = p AND i.cantidad = 40;
  PERFORM pg_temp.rpc(1, 'nota', format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''cliente_rechaza'', NULL, gen_random_uuid())::text', ped, (SELECT cliente_id FROM pedidos WHERE id = ped),
    jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT id FROM pedido_items WHERE pedido_id = ped), 'producto_id', p, 'cantidad', 10, 'precio_unitario', 1500, 'mercaderia', true))));
  x := pg_temp.de(pg_temp.intenta('ad', 1, 'SELECT public.productos_para_reponer()::text'), p);
  PERFORM pg_temp.chk((x->>'vendido')::numeric = 50, format('P3 de esos 60 devolvieron 10: dice 50; hoy %s', COALESCE(x->>'vendido', 'nada')));

  -- P4/P5: el proveedor y la otra sucursal.
  SELECT id INTO v_prov FROM proveedores WHERE sucursal_id = 1 ORDER BY id LIMIT 1;
  q := pg_temp.prod(1, 'p4'); PERFORM pg_temp.compra(1, q, 20, 1000, 'ZZ', NULL, h - 10); PERFORM pg_temp.venta(1, pg_temp.linea(q, 20, 1500), h - 3);
  UPDATE productos SET codigo = 'ACEP-COLA' WHERE id = q;
  t1 := pg_temp.prod(2, 'p4 otra'); UPDATE productos SET codigo = 'acep-cola ', stock = 200 WHERE id = t1;
  UPDATE productos SET proveedor_id = v_prov WHERE id = p;
  r := pg_temp.intenta('ad', 1, 'SELECT public.productos_para_reponer()::text');
  PERFORM pg_temp.chk(pg_temp.de(r, p)->>'proveedor' = (SELECT nombre FROM proveedores WHERE id = v_prov), 'P4 dice el proveedor de la ficha');
  PERFORM pg_temp.chk(pg_temp.de(r, q)->>'proveedor' = (SELECT nombre FROM proveedores WHERE id = v_prov), 'P4 sin proveedor en la ficha, dice el de la última compra');
  PERFORM pg_temp.chk((pg_temp.de(r, q)->'otras'->0->>'stock')::int = 200 AND jsonb_array_length(pg_temp.de(r, q)->'otras') = 1, 'P5 en la otra sucursal hay 200 (mismo código)');
  PERFORM pg_temp.chk(jsonb_array_length(pg_temp.de(r, p)->'otras') = 0, 'P5 el que no está en la otra sucursal no inventa un número');
  -- Dos con el mismo nombre allá: no se sabe cuál es.
  z := pg_temp.prod(1, 'p6'); PERFORM pg_temp.compra(1, z, 5, 1000, 'ZZ', NULL, h - 10); PERFORM pg_temp.venta(1, pg_temp.linea(z, 5, 1500), h - 3);
  t1 := pg_temp.prod(2, 'a'); t2 := pg_temp.prod(2, 'b'); UPDATE productos SET nombre = (SELECT nombre FROM productos WHERE id = z), stock = 9 WHERE id IN (t1, t2);
  r := pg_temp.intenta('enc', 1, 'SELECT public.productos_para_reponer()::text');
  PERFORM pg_temp.chk(jsonb_array_length(pg_temp.de(r, z)->'otras') = 0, 'P5 si allá hay dos iguales, tampoco');
  PERFORM pg_temp.chk(pg_temp.de(r, z) IS NOT NULL AND r::text !~* 'costo', 'P6 el encargado la ve, y no trae costos');
  PERFORM pg_temp.chk(pg_temp.rechazado(pg_temp.intenta('prev', 1, 'SELECT public.productos_para_reponer()::text')), 'P6 el preventista no');
  UPDATE productos SET activo = false WHERE id = z;
  r := pg_temp.intenta('ad', 1, 'SELECT public.productos_para_reponer()::text');
  PERFORM pg_temp.chk(NOT r ? 'error' AND pg_temp.de(r, z) IS NULL AND pg_temp.de(r, t1) IS NULL, 'P7 ni el desactivado ni los de la otra sucursal');
  PERFORM pg_temp.chk((public.bot_metricas_admin_dia(h, 1)::jsonb->'stock_critico')::text !~ ('"id"\s*:\s*' || p), 'P8 (cuidar) con mínimo 0 sigue sin contar como «stock bajo» en el resumen del bot');
  -- P9 el trabajo: con el triple de productos sin proveedor y el triple de compras, no más del triple.
  -- Buscar la última compra producto por producto recorre las compras en cada vuelta: 9 veces.
  CREATE FUNCTION pg_temp.volumen(p_de int, p_a int) RETURNS void LANGUAGE sql AS $f$
    INSERT INTO productos (nombre, sucursal_id, precio, stock, activo) SELECT 'ZZ vol ' || g, 1, 1000, 0, true FROM generate_series(p_de, p_a) g;
    WITH c AS (INSERT INTO compras (sucursal_id, fecha_compra, created_at, total, subtotal, tipo_factura, estado, usuario_id, proveedor_nombre)
               SELECT 1, public._tablero_hoy() - (g % 300), now(), 0, 0, 'ZZ', 'recibida', current_setting('acep.ad')::uuid, 'Prov ' || g FROM generate_series(p_de, p_a) g RETURNING id),
         n AS (SELECT id, row_number() OVER (ORDER BY id) AS k FROM c),
         v AS (SELECT id, row_number() OVER (ORDER BY id) AS k, count(*) OVER () AS t FROM productos WHERE nombre LIKE 'ZZ vol %')
    INSERT INTO compra_items (compra_id, sucursal_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo)
    SELECT n.id, 1, v.id, 1, 1, 1, 0, 1 FROM n CROSS JOIN generate_series(0, 4) j JOIN v ON v.k = 1 + (n.k * 7 + j * 13) % v.t;
  $f$;
  CREATE FUNCTION pg_temp.bloques() RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE b bigint;
  BEGIN
    SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) INTO b FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'i');
    PERFORM pg_temp.intenta('ad', 1, 'SELECT public.productos_para_reponer()::text');
    RETURN (SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'i')) - b;
  END $f$;
  SET LOCAL session_replication_role = 'replica';
  PERFORM pg_temp.volumen(1, 400); ANALYZE productos, compras, compra_items;
  PERFORM pg_temp.bloques(); b1 := pg_temp.bloques();
  PERFORM pg_temp.volumen(401, 1200); ANALYZE productos, compras, compra_items;
  PERFORM pg_temp.bloques(); b2 := pg_temp.bloques();
  PERFORM pg_temp.chk(b1 > 0 AND b2 <= b1 * 4 AND b2 <= 20000, format('P9 con el triple de productos y de compras no lee más del triple: %s bloques y %s', b1, b2));
  RAISE EXCEPTION '%', pg_temp.veredicto('lo que se vende y no hay');
END
$ensayo$;
