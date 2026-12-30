-- Ensayo de la migración 614_conteo_en_plata: conteos que cruzan de mes, un mes cerrado que no cambia, el
-- costo congelado, los conteos de antes de la migración, las dos sucursales y el día argentino.
--
-- Corre sobre la base local SIN dejar rastro: un único DO que termina SIEMPRE en RAISE EXCEPTION.
--   'ENSAYO OK …'    -> todas las aserciones pasaron.
--   'ENSAYO FALLÓ …' -> lista de lo que no se cumplió. Antes de la migración, falla.

DO $ensayo$
DECLARE
  v_ad uuid;
  v_m date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date;
  v_a date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '2 months')::date;
  p bigint; q bigint; r jsonb; e jsonb; k jsonb; n numeric; m numeric; s1 bigint; c0 numeric;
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
  -- C8: falta en el mes anterior y aparece en éste.
  q := pg_temp.prod(1, 'c8'); PERFORM pg_temp.compra(1, q, 100, 1000, 'FC', 'A', v_a + 1);
  n := pg_temp.res(1, v_a); m := pg_temp.res(1, v_m);
  PERFORM pg_temp.contar(1, q, 90, pg_temp.alas(v_m - 1, '18:00'));
  PERFORM pg_temp.chk(n - pg_temp.res(1, v_a) = 12100, format('C8 el último día del mes faltan 10 ($ 1.000 + $ 210 de IVA): ese mes baja $ 12.100; bajó $ %s', n - pg_temp.res(1, v_a)));
  PERFORM pg_temp.chk(n - round((pg_temp.er(1, v_m)->'anterior'->>'resultado_sucursal')::numeric, 2) = 12100, 'C8 la columna «mes anterior» lo resta igual');
  PERFORM pg_temp.contar(1, q, 100, pg_temp.alas(v_m, '10:00'));
  PERFORM pg_temp.chk(n - pg_temp.res(1, v_a) = 12100, format('C8 al otro día, ya en el mes nuevo, aparecen los 10: el mes cerrado queda como estaba, $ 12.100 abajo; está $ %s', n - pg_temp.res(1, v_a)));
  PERFORM pg_temp.chk(pg_temp.res(1, v_m) - m = 12100, format('C8 y vuelven en el mes nuevo: sube $ 12.100; subió $ %s', pg_temp.res(1, v_m) - m));

  -- C9: el mes cerrado no cambia porque después cambie el costo.
  q := pg_temp.prod(1, 'c9'); PERFORM pg_temp.compra(1, q, 100, 1000, 'ZZ', NULL, v_a + 1);
  n := pg_temp.res(1, v_a); PERFORM pg_temp.contar(1, q, 90, pg_temp.alas(v_a + 10, '18:00'));
  PERFORM pg_temp.compra(1, q, 90, 2000, 'ZZ', NULL, v_m + 1);
  PERFORM pg_temp.chk(n - pg_temp.res(1, v_a) = 10000, format('C9 después se compra a $ 2.000: lo que faltó sigue siendo $ 10.000, no $ 15.000; es $ %s', n - pg_temp.res(1, v_a)));

  -- C11: los conteos de antes del cambio (así quedaron guardados) no restan de ningún mes.
  q := pg_temp.prod(1, 'c11'); PERFORM pg_temp.compra(1, q, 100, 1000, 'ZZ', NULL, v_a + 1);
  n := pg_temp.res(1, v_m);
  INSERT INTO control_stock_sesiones (usuario_id, sucursal_id, fecha, total_items, total_altas, total_bajas) VALUES (v_ad, 1, pg_temp.alas(v_m + 3, '18:00'), 1, 0, 10) RETURNING id INTO s1;
  PERFORM set_config('app.stock_origen', 'control_stock', true), set_config('app.stock_ref_tipo', 'control_stock_sesion', true), set_config('app.stock_ref_id', s1::text, true);
  UPDATE productos SET stock = 90 WHERE id = q; PERFORM pg_temp.fechar(pg_temp.alas(v_m + 3, '18:00'));
  PERFORM set_config('app.stock_origen', '', true), set_config('app.stock_ref_tipo', '', true), set_config('app.stock_ref_id', '', true);
  PERFORM pg_temp.chk(n = pg_temp.res(1, v_m), 'C11 (cuidar) un conteo hecho antes del cambio no resta de su mes');
  r := pg_temp.intenta('ad', 1, format('SELECT public.control_stock_valores(ARRAY[%s]::bigint[])::text', s1));
  PERFORM pg_temp.chk(NOT r ? 'error' AND (jsonb_array_length(r) = 0 OR r->0->>'faltante' IS NULL), 'C11 y en el historial figura sin valorizar, no como $ 0');

  -- C13: la Red suma las dos, una vez cada una.
  q := pg_temp.prod(2, 'c13'); PERFORM pg_temp.compra(2, q, 50, 700, 'ZZ', NULL, v_a + 1);
  n := pg_temp.res(NULL, v_m); m := pg_temp.res(1, v_m);
  PERFORM pg_temp.contar(2, q, 40, pg_temp.alas(v_m + 12, '23:30'));
  PERFORM pg_temp.chk(n - pg_temp.res(NULL, v_m) = 7000 AND m = pg_temp.res(1, v_m),
    format('C13 en Taco Pozo faltan 10 de $ 700: la Red baja $ 7.000 y Tucumán nada; bajaron $ %s y $ %s', n - pg_temp.res(NULL, v_m), m - pg_temp.res(1, v_m)));
  -- De noche: el último día del mes a las 23:30 es de ese mes, no del que sigue.
  q := pg_temp.prod(2, 'c14'); PERFORM pg_temp.compra(2, q, 50, 700, 'ZZ', NULL, v_a + 1);
  n := pg_temp.res(2, v_a); PERFORM pg_temp.contar(2, q, 40, pg_temp.alas(v_m - 1, '23:30'));
  PERFORM pg_temp.chk(n - pg_temp.res(2, v_a) = 7000, format('C14 contado el último día a las 23:30: es de ese mes, $ 7.000; bajó $ %s', n - pg_temp.res(2, v_a)));
  -- C18: sobran 10 un mes y se corrige al otro: el cerrado sigue diciendo que sobraron, y ninguno resta.
  q := pg_temp.prod(1, 'c18'); PERFORM pg_temp.compra(1, q, 100, 1000, 'ZZ', NULL, v_a + 1);
  PERFORM pg_temp.contar(1, q, 110, pg_temp.alas(v_a + 20, '18:00'));
  n := pg_temp.res(1, v_a); m := pg_temp.res(1, v_m); e := pg_temp.er(1, v_a)->'actual'; k := pg_temp.er(1, v_m)->'actual'->'faltantes_conteo';
  PERFORM pg_temp.contar(1, q, 100, pg_temp.alas(v_m + 2, '18:00'));
  PERFORM pg_temp.chk(e = pg_temp.er(1, v_a)->'actual' AND n = pg_temp.res(1, v_a) AND m = pg_temp.res(1, v_m)
      AND (pg_temp.er(1, v_m)->'actual'->'faltantes_conteo'->>'sobrante')::numeric - (k->>'sobrante')::numeric = -10000,
    'C18 lo que sobró y se corrige en otro mes no cambia el cerrado ni resta: baja el sobrante del mes en que se corrige');

  -- C19: el producto sin costo se sigue avisando en el historial aunque después se borre el producto.
  q := pg_temp.prod(1, 'c19'); UPDATE productos SET stock = 20 WHERE id = q; PERFORM pg_temp.fechar(pg_temp.alas(v_a + 1, '09:00'));
  s1 := (pg_temp.contar(1, q, 15, pg_temp.alas(v_m + 13, '18:00'))->>'sesion_id')::bigint;
  UPDATE control_stock_valorizacion SET producto_id = NULL WHERE sesion_id = s1;
  PERFORM pg_temp.chk((public._control_stock_plata(ARRAY[s1])).sin_costo = 1, 'C19 borrado el producto, el conteo sigue diciendo «1 producto sin costo»');
  RAISE EXCEPTION '%', pg_temp.veredicto('conteos, meses y sucursales');
END
$ensayo$;
