-- Ensayo de la migración 615_reponer_y_vencidos: las unidades vencidas para quien vende (vencidos_para_vender),
-- para depósito (hojas_de_ruta_deposito) y para quien arma la ruta (vencidos_de_pedidos).
--
-- Corre sobre la base local SIN dejar rastro: un único DO que termina SIEMPRE en RAISE EXCEPTION.
--   'ENSAYO OK …'    -> todas las aserciones pasaron.
--   'ENSAYO FALLÓ …' -> lista de lo que no se cumplió. Antes de la migración, falla.

DO $ensayo$
DECLARE
  v_ad uuid; h date := public._tablero_hoy();
  v_m date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date;
  p bigint; q bigint; r jsonb; x jsonb; ped bigint; cli bigint; lv bigint; lb bigint;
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
  -- 72 vencidas hace 12 días y 60 buenas.
  p := pg_temp.prod(1, 'v1'); UPDATE productos SET stock = 132 WHERE id = p;
  PERFORM pg_temp.rpc(1, 'lote', format('SELECT public.crear_lote_manual(%s, %L::date, 72)::text', p, h - 12));
  PERFORM pg_temp.rpc(1, 'lote', format('SELECT public.crear_lote_manual(%s, %L::date, 60)::text', p, h + 90));
  -- Vence hoy: todavía no está vencida.
  q := pg_temp.prod(1, 'v2'); UPDATE productos SET stock = 10 WHERE id = q;
  PERFORM pg_temp.rpc(1, 'lote', format('SELECT public.crear_lote_manual(%s, %L::date, 10)::text', q, h));
  r := pg_temp.intenta('prev', 1, 'SELECT public.vencidos_para_vender()::text'); x := pg_temp.de(r, p);
  PERFORM pg_temp.chk((x->>'vencidas')::int = 72 AND (x->>'desde')::date = h - 12, format('V1 el preventista ve 72 vencidas y desde cuándo; hoy %s', COALESCE(x::text, r->>'error')));
  PERFORM pg_temp.chk(NOT r ? 'error' AND pg_temp.de(r, q) IS NULL, 'V2 lo que vence hoy no está vencido');
  PERFORM set_config('timezone', 'Pacific/Kiritimati', true);
  r := pg_temp.intenta('prev', 1, 'SELECT public.vencidos_para_vender()::text');
  PERFORM pg_temp.chk(NOT r ? 'error' AND pg_temp.de(r, q) IS NULL, 'V2 tampoco de noche, con el día del servidor ya en mañana');
  PERFORM set_config('timezone', 'UTC', true);
  PERFORM pg_temp.chk(pg_temp.de(pg_temp.intenta('prev', 1, 'SELECT to_jsonb(ARRAY(SELECT id FROM producto_lotes))::text'), p) IS NULL
      AND jsonb_array_length(pg_temp.intenta('prev', 1, 'SELECT to_jsonb(ARRAY(SELECT id FROM producto_lotes))::text')) = 0, 'V3 (cuidar) el preventista sigue sin leer los lotes enteros');
  r := pg_temp.intenta('prev2', 2, 'SELECT public.vencidos_para_vender()::text');
  PERFORM pg_temp.chk(NOT r ? 'error' AND pg_temp.de(r, p) IS NULL, 'V3 el de Taco Pozo no ve lo vencido de Tucumán');
  PERFORM pg_temp.chk(pg_temp.de(pg_temp.intenta('enc', 1, 'SELECT public.vencidos_para_vender()::text'), p) IS NOT NULL, 'V3 el encargado también lo ve');

  -- Se vende igual, y sale primero el que vence antes, como hoy.
  x := pg_temp.intenta('prev', 1, format('SELECT public.crear_pedido_completo(%s, 15000, %L::uuid, %L::jsonb)::text', cli, current_setting('acep.prev'), pg_temp.linea(p, 10, 1500)));
  ped := (x->>'pedido_id')::bigint;
  SELECT cantidad_restante INTO lv FROM producto_lotes WHERE producto_id = p AND fecha_vencimiento = h - 12;
  SELECT cantidad_restante INTO lb FROM producto_lotes WHERE producto_id = p AND fecha_vencimiento = h + 90;
  PERFORM pg_temp.chk(ped IS NOT NULL AND lv = 62 AND lb = 60, format('V4 (cuidar) un pedido de 10 entra igual y sale primero lo vencido: quedan 62 y 60; %s', COALESCE(x->>'error', lv || ' y ' || lb)));
  x := pg_temp.de(pg_temp.intenta('prev', 1, 'SELECT public.vencidos_para_vender()::text'), p);
  PERFORM pg_temp.chk((x->>'vencidas')::int = 62, format('V4 el próximo que vende ve 62; hoy %s', COALESCE(x->>'vencidas', 'nada')));

  -- El reparto: de ese pedido, 10 salen de lo vencido.
  r := pg_temp.intenta('dep', 1, 'SELECT public.hojas_de_ruta_deposito()::text');
  SELECT i INTO x FROM jsonb_array_elements(r->'sin_ruta') s, jsonb_array_elements(s->'items') i WHERE (s->>'id')::bigint = ped;
  PERFORM pg_temp.chk((x->>'vencidas')::int = 10, format('V5 depósito ve en la hoja que esas 10 salen de lo vencido; hoy %s', COALESCE(x->>'vencidas', 'nada')));
  r := pg_temp.intenta('enc', 1, format('SELECT public.vencidos_de_pedidos(ARRAY[%s]::bigint[])::text', ped));
  PERFORM pg_temp.chk((r->0->>'vencidas')::int = 10 AND (r->0->>'pedido_id')::bigint = ped, 'V5 y quien arma la ruta también, por pedido');

  -- Lo que vence hoy, en un camión de pasado mañana, va a llegar vencido.
  x := pg_temp.intenta('prev', 1, format('SELECT public.crear_pedido_completo(%s, 6000, %L::uuid, %L::jsonb)::text', cli, current_setting('acep.prev'), pg_temp.linea(q, 4, 1500)));
  ped := (x->>'pedido_id')::bigint;
  PERFORM pg_temp.rpc(1, 'ruta', format('SELECT to_jsonb(public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, %L::date))::text',
    current_setting('acep.chofer'), jsonb_build_array(jsonb_build_object('pedido_id', ped, 'orden_entrega', 1)), h + 2));
  r := pg_temp.intenta('dep', 1, format('SELECT public.hojas_de_ruta_deposito(%L::date)::text', h + 2));
  SELECT i INTO x FROM jsonb_array_elements(r->'rutas') t, jsonb_array_elements(t->'paradas') s, jsonb_array_elements(s->'items') i WHERE (s->>'id')::bigint = ped;
  PERFORM pg_temp.chk((x->>'vencidas')::int = 4, format('V6 vence hoy y sale pasado mañana: la hoja avisa 4 vencidas ese día; hoy %s', COALESCE(x->>'vencidas', 'nada')));
  PERFORM pg_temp.chk((x->>'cantidad')::int = 4, 'V6 (cuidar) la hoja sigue trayendo la cantidad del pedido');
  RAISE EXCEPTION '%', pg_temp.veredicto('mercadería vencida');
END
$ensayo$;
