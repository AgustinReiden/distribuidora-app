-- Ensayo de la migración NNN_estado_resultados_iva_y_consumo_interno: el estado de resultados resta el
-- IVA de lo comprado con factura y el consumo interno, y avisa si el mes no tiene gastos ni sueldos.
--
-- Corre sobre la base local de CI SIN dejar rastro: un único DO que termina SIEMPRE en RAISE
-- EXCEPTION, así que todo lo que escribe se deshace. 'ENSAYO OK …' o 'ENSAYO FALLÓ …' con la lista.
-- Antes de la migración FALLA (no existen los renglones). Los datos son inventados.
--
--   N1  el oráculo: si todo se compra con factura A al 21 %, el IVA por unidad es siempre el 21 % de
--       costo_promedio. Una cadena de compras, salidas, devoluciones al proveedor, anulaciones (de
--       una compra y de una nota) y un envío, comparada paso por paso. Se compara AL FINAL contra lo
--       que valía ENTONCES: es la prueba de que una baja posterior no cambia un mes cerrado
--   N2  lo que trae un renglón es su costo con IVA menos su costo, el de la ficha: A con flete, con
--       bonificación y con un cargo de un tercero; B y sin factura
--   N3  las percepciones de una compra (IVA e ingresos brutos) siguen afuera
--   N4  una pila mitad con factura y mitad sin: sale en promedio, y vendida entera restó justo el IVA
--       de la factura; lo vendido, lo devuelto, lo regalado, la casa y la merma
--   N5  una compra de hoy, una devolución y una anulación de hoy no cambian el mes cerrado; cambiar el
--       proveedor de una compra tampoco
--   N6  consumo_interno es el del gerencial, resta, y la Red es la suma de las dos sucursales; el
--       margen y la contribución siguen siendo los del gerencial
--   N7  el gasto con factura A o M resta con su IVA: compartido, en cuotas y al centavo; su percepción
--       no; y gastos_por_mes (los otros reportes) sigue sin el IVA
--   N8  el aviso: sin gastos, y cuántos tienen sueldo y no se les liquidó
--   N9  permisos: las tres funciones son sólo del server y no escriben
--   N10 el costo: con el triple de historia de compras (con envíos, devoluciones y anuladas) la cuenta
--       no lee más del triple de bloques ni tarda como si fuera al cuadrado, y con el triple de
--       boletas, tampoco; los cargos se calculan por compra y no por renglón; y la pantalla recorre la
--       historia una vez, no una por mes
--   N11 la línea lleva el IVA de cuando tomó su costo: un pedido editado, un regalo cambiado y un
--       pedido que cambió de cliente; y su nota de crédito, el mismo
--   N12 un envío editado sale con el promedio de cuando se editó, como su costo
--   N13 una compra anterior a la 236 no guardó el promedio: lo que ya había no lleva IVA
--   N14 el 10,5 % y lo exento; y dar de baja un producto no cambia el mes cerrado

DO $ensayo$
DECLARE
  v_ad uuid;
  v_hoy date := public._tablero_hoy();
  v_mh date := date_trunc('month', public._tablero_hoy()::timestamp)::date;
  v_m  date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date;   -- el último mes cerrado
  v_a  date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '2 months')::date;
  v_t0 timestamptz := date_trunc('hour', now()) - interval '3 days';
  v_ts timestamptz;
  pa bigint; pb bigint; pc bigint; pd bigint;
  v_c bigint; v_it bigint; v_ped bigint; v_mov bigint; v_emp bigint; v_gas bigint;
  r record; x jsonb; y jsonb; v jsonb;
  n numeric; m numeric; k numeric;
  v_mal text;
  b1 bigint; b2 bigint; b3 bigint; v_ll bigint;
  t1 numeric; t2 numeric;
BEGIN
  IF to_regprocedure('public._eerr_iva_compras(date,date,bigint[])') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe _eerr_iva_compras (falta la migración NNN_estado_resultados_iva_y_consumo_interno)';
  END IF;

  -- -------------------------------------------------------------------------
  -- Ayudantes
  -- -------------------------------------------------------------------------
  CREATE FUNCTION pg_temp.como(p_suc bigint, p_sql text)
  RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', current_setting('eerr.ad'), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  END $f$;
  -- Una RPC que tiene que entrar: si no, el dato está mal armado y el ensayo corta ahí.
  CREATE FUNCTION pg_temp.rpc(p_suc bigint, p_que text, p_sql text)
  RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb := pg_temp.como(p_suc, p_sql)::jsonb;
  BEGIN
    IF NOT COALESCE((v->>'success')::boolean, (v->>'ok')::boolean, true) THEN
      RAISE EXCEPTION 'ENSAYO FALLÓ · no entró %: %', p_que, v;
    END IF;
    RETURN v;
  END $f$;

  CREATE TABLE pg_temp.fallas (n serial, que text);
  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text)
  RETURNS void LANGUAGE sql AS $f$
    INSERT INTO pg_temp.fallas (que) SELECT p_que WHERE p_ok IS NOT TRUE;
  $f$;

  CREATE FUNCTION pg_temp.er(p_suc bigint, p_mes date)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(COALESCE(p_suc, 1), format('SELECT public.estado_resultados(%s, %L::date)::text',
                                                   COALESCE(p_suc::text, 'NULL'), p_mes))::jsonb;
  $f$;
  CREATE FUNCTION pg_temp.iva(p_suc bigint, p_mes date)
  RETURNS numeric LANGUAGE sql AS $f$
    SELECT (pg_temp.er(p_suc, p_mes)->'actual'->'iva_compras'->>'total')::numeric;
  $f$;
  CREATE FUNCTION pg_temp.hora(p_dia date, p_hora text)
  RETURNS timestamptz LANGUAGE sql AS $f$ SELECT (p_dia + p_hora::time) AT TIME ZONE 'America/Argentina/Buenos_Aires'; $f$;
  -- Todo corre en una transacción: lo que se acaba de mover toma la hora del caso.
  CREATE FUNCTION pg_temp.fechar(p_ts timestamptz)
  RETURNS void LANGUAGE sql AS $f$
    UPDATE stock_historico SET created_at = p_ts WHERE created_at = now();
    UPDATE pedido_historial SET created_at = p_ts WHERE created_at = now();
    UPDATE pedido_item_sustituciones SET created_at = p_ts WHERE created_at = now();
  $f$;

  CREATE FUNCTION pg_temp.prod(p_suc bigint)
  RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO productos (nombre, sucursal_id, precio, stock, porcentaje_iva, condicion_iva)
    VALUES ('ZZ eerr ' || gen_random_uuid(), p_suc, 1500, 0, 21, 'gravado') RETURNING id;
  $f$;

  -- Una compra de un renglón, por la RPC del front, cargada a esa hora. p_neto: el neto de una A; lo
  -- pagado, en B y sin factura (p_letra NULL).
  CREATE FUNCTION pg_temp.compra(p_suc bigint, p_prod bigint, p_cant int, p_neto numeric, p_letra text, p_ts timestamptz,
                                 p_bonif numeric DEFAULT 0, p_cargos jsonb DEFAULT '[]', p_perc_iva numeric DEFAULT 0, p_perc_iibb numeric DEFAULT 0,
                                 p_alic numeric DEFAULT 21)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v jsonb; v_id bigint;
    v_sub numeric := round(p_cant * p_neto * (1 - p_bonif / 100), 2);
    v_flete numeric := COALESCE((SELECT sum((c->>'monto')::numeric) FROM jsonb_array_elements(p_cargos) c WHERE (c->>'en_factura')::boolean), 0);
    v_iva numeric := CASE WHEN p_letra = 'A' THEN round((v_sub + v_flete) * p_alic / 100, 2) ELSE 0 END;
  BEGIN
    v := pg_temp.rpc(p_suc, 'la compra', format(
      'SELECT public.registrar_compra_completa(%s, ''Proveedor de ensayo'', %L, %L::date, %s, %s, 0, %s, ''efectivo'', NULL, %L::uuid, %L::jsonb, %L, p_letra_comprobante => %L, p_bonificaciones => %s, p_cargos => %L::jsonb, p_percepcion_iva => %s, p_percepcion_iibb => %s)::text',
      (SELECT id FROM proveedores WHERE sucursal_id = p_suc ORDER BY id LIMIT 1), left(gen_random_uuid()::text, 18),
      (p_ts AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, v_sub, v_iva, v_sub + v_flete + v_iva + p_perc_iva + p_perc_iibb,
      current_setting('eerr.ad'),
      jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'costo_unitario', p_neto, 'subtotal', v_sub,
        'bonificacion', p_bonif, 'porcentaje_iva', CASE WHEN p_letra = 'A' THEN p_alic ELSE 0 END, 'impuestos_internos', 0,
        'condicion_iva', CASE WHEN p_alic = 0 THEN 'exento' ELSE 'gravado' END)),
      CASE WHEN p_letra IS NULL THEN 'ZZ' ELSE 'FC' END, p_letra, CASE WHEN p_letra IS NULL THEN 0 ELSE v_flete END, p_cargos, p_perc_iva, p_perc_iibb));
    v_id := (v->>'compra_id')::bigint;
    PERFORM pg_temp.fechar(p_ts);
    UPDATE compras SET created_at = p_ts WHERE id = v_id;
    UPDATE compra_items SET created_at = p_ts WHERE compra_id = v_id;
    RETURN v_id;
  END $f$;
  -- Le devuelve p_cant unidades al proveedor, a esa hora.
  CREATE FUNCTION pg_temp.devolver(p_compra bigint, p_cant int, p_ts timestamptz)
  RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE c record; s numeric;
  BEGIN
    SELECT ci.producto_id, ci.sucursal_id, ci.costo_neto_unitario AS neto INTO c FROM compra_items ci WHERE ci.compra_id = p_compra;
    s := round(p_cant * c.neto, 2);
    PERFORM pg_temp.rpc(c.sucursal_id, 'la devolución', format(
      'SELECT public.registrar_nota_credito(%s, %L, ''ensayo'', %s, %s, %s, %L::uuid, %L::jsonb)::text', p_compra, left(gen_random_uuid()::text, 18),
      s, round(s * 0.21, 2), s + round(s * 0.21, 2), current_setting('eerr.ad'),
      jsonb_build_array(jsonb_build_object('producto_id', c.producto_id, 'cantidad', p_cant, 'subtotal', s))));
    UPDATE notas_credito SET created_at = p_ts WHERE compra_id = p_compra AND created_at = now();
    PERFORM pg_temp.fechar(p_ts);
  END $f$;
  CREATE FUNCTION pg_temp.anular(p_compra bigint, p_ts timestamptz)
  RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.rpc((SELECT sucursal_id FROM compras WHERE id = p_compra), 'la anulación',
                        format('SELECT public.anular_compra_atomica(%s, %L::uuid)::text', p_compra, current_setting('eerr.ad')));
    PERFORM pg_temp.fechar(p_ts);
  END $f$;
  -- Un envío de Tucumán a Taco Pozo: se arma, se puede editar y se acepta, cada cosa a su hora.
  CREATE FUNCTION pg_temp.armar_envio(p_origen bigint, p_cant int, p_ts timestamptz)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_mov bigint;
  BEGIN
    v_mov := (pg_temp.rpc(1, 'el envío', format('SELECT public.crear_movimiento_sucursal(2, ''ensayo'', %L::jsonb)::text',
                jsonb_build_array(jsonb_build_object('producto_id', p_origen, 'cantidad', p_cant))))->>'movimiento_id')::bigint;
    UPDATE movimientos_sucursal SET created_at = p_ts WHERE id = v_mov;
    PERFORM pg_temp.fechar(p_ts);
    RETURN v_mov;
  END $f$;
  CREATE FUNCTION pg_temp.aceptar_envio(p_mov bigint, p_destino bigint, p_ts timestamptz)
  RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.rpc(2, 'aceptar el envío', format('SELECT public.aceptar_movimiento_sucursal(%s, %L::jsonb)::text', p_mov,
      jsonb_build_array(jsonb_build_object('item_id', (SELECT id FROM movimiento_sucursal_items WHERE movimiento_id = p_mov),
                                           'accion', 'match_existente', 'producto_destino_id', p_destino))));
    UPDATE movimientos_sucursal SET resuelto_at = p_ts WHERE id = p_mov;
    PERFORM pg_temp.fechar(p_ts);
  END $f$;
  CREATE FUNCTION pg_temp.enviar(p_origen bigint, p_destino bigint, p_cant int, p_ts timestamptz)
  RETURNS void LANGUAGE sql AS $f$
    SELECT pg_temp.aceptar_envio(pg_temp.armar_envio(p_origen, p_cant, p_ts), p_destino, p_ts + interval '10 minutes');
  $f$;

  CREATE FUNCTION pg_temp.entregar(p_ped bigint)
  RETURNS void LANGUAGE sql AS $f$
    UPDATE pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = pg_temp.hora(fecha, '12:00') WHERE id = p_ped;
  $f$;
  -- Un pedido por la RPC del front, entregado ese día (VB: consumo interno).
  CREATE FUNCTION pg_temp.venta(p_suc bigint, p_items jsonb, p_dia date, p_tipo text DEFAULT 'ZZ', p_entregar boolean DEFAULT true)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint; v_t numeric; v_cli bigint;
  BEGIN
    SELECT id INTO v_cli FROM clientes WHERE sucursal_id = p_suc AND activo ORDER BY id LIMIT 1;
    UPDATE clientes SET tipo_factura_default = p_tipo WHERE id = v_cli;
    SELECT sum((i->>'cantidad')::numeric * (i->>'precio_unitario')::numeric) INTO v_t FROM jsonb_array_elements(p_items) i;
    v_id := (pg_temp.rpc(p_suc, 'el pedido', format(
      'SELECT public.crear_pedido_completo(%s, %s, %L::uuid, %L::jsonb, p_fecha => %L::date, p_tipo_factura => %L, p_total_neto => %s, p_total_iva => 0)::text',
      v_cli, v_t, current_setting('eerr.ad'), p_items, p_dia, p_tipo, v_t))->>'pedido_id')::bigint;
    PERFORM pg_temp.fechar(pg_temp.hora(p_dia, '11:00'));
    UPDATE pedidos SET created_at = pg_temp.hora(p_dia, '11:00') WHERE id = v_id;
    IF p_tipo <> 'VB' AND p_entregar THEN
      PERFORM pg_temp.entregar(v_id);
    END IF;
    RETURN v_id;
  END $f$;
  -- Lo que se le hace a un pedido de Tucumán sin entregar, a esa hora.
  CREATE FUNCTION pg_temp.editar(p_ped bigint, p_items jsonb, p_ts timestamptz)
  RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.rpc(1, 'la edición', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)::text', p_ped, p_items, current_setting('eerr.ad')));
    PERFORM pg_temp.fechar(p_ts);
  END $f$;
  CREATE FUNCTION pg_temp.a_otro_cliente(p_ped bigint, p_items jsonb, p_ts timestamptz)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_cli bigint; v_id bigint; v_t numeric;
  BEGIN
    INSERT INTO clientes (nombre_fantasia, razon_social, direccion, sucursal_id) VALUES ('ZZ eerr otro', 'ZZ eerr otro', 'x', 1) RETURNING id INTO v_cli;
    SELECT sum((i->>'cantidad')::numeric * (i->>'precio_unitario')::numeric) INTO v_t FROM jsonb_array_elements(p_items) i;
    v_id := (pg_temp.rpc(1, 'el cambio de cliente', format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, %s, %s, 0)::text',
              p_ped, v_cli, current_setting('eerr.ad'), p_items, v_t, v_t))->>'nuevo_pedido_id')::bigint;
    UPDATE pedidos SET created_at = p_ts WHERE id = v_id;
    PERFORM pg_temp.fechar(p_ts);
    RETURN v_id;
  END $f$;
  -- Lo que costó y lo que restó de IVA lo vendido de un producto: juntos son lo que se pagó.
  CREATE FUNCTION pg_temp.costo(p_prods bigint[])
  RETURNS numeric LANGUAGE sql AS $f$
    SELECT sum(i.cantidad * i.costo_unitario_al_crear) FROM pedido_items i JOIN pedidos p ON p.id = i.pedido_id
     WHERE i.producto_id = ANY(p_prods) AND p.estado = 'entregado';
  $f$;
  CREATE FUNCTION pg_temp.linea(p_prod bigint, p_cant int, p_precio numeric DEFAULT 1500)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio));
  $f$;
  -- Un cargo de una compra: en la factura (p_tercero NULL), o de un tercero con ese IVA.
  CREATE FUNCTION pg_temp.cargo(p_monto numeric, p_tercero numeric DEFAULT NULL)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('concepto', 'Flete', 'monto', p_monto, 'condicion_iva', 'gravado',
      'en_factura', p_tercero IS NULL, 'prorratea_al_costo', true, 'base_prorrateo', 'unidades', 'pesos', '{"0": 1}'::jsonb)
      || CASE WHEN p_tercero IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('comprobante_tercero', true, 'iva_monto', p_tercero) END);
  $f$;

  SELECT p.id INTO v_ad FROM perfiles p
   WHERE p.rol = 'admin' AND p.activo
     AND (SELECT array_agg(us.sucursal_id) FROM usuario_sucursales us WHERE us.usuario_id = p.id) @> ARRAY[1, 2]::bigint[]
   LIMIT 1;
  IF v_ad IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no hay un admin activo de las sucursales 1 y 2 (la semilla de docker-local)';
  END IF;
  PERFORM set_config('eerr.ad', v_ad::text, true);

  -- -------------------------------------------------------------------------
  -- N1 · El oráculo.
  -- -------------------------------------------------------------------------
  CREATE TEMP TABLE eerr_foto (paso int, producto_id bigint, ts timestamptz, cpp numeric) ON COMMIT DROP;
  CREATE TEMP TABLE eerr_compra (paso int, compra_id bigint) ON COMMIT DROP;
  pa := pg_temp.prod(1); pb := pg_temp.prod(2);
  -- C compra n a $ precio · S salen n · D devuelve n de la compra del paso `de` · R anula esa
  -- devolución · X anula la compra del paso `de` · E envía n de Tucumán a Taco Pozo.
  FOR r IN SELECT * FROM (VALUES
    ( 1, 'C', 1, 10, 100, NULL), ( 2, 'S', 1,  4, NULL, NULL), ( 3, 'C', 1, 12, 400, NULL), ( 4, 'C', 2,  5, 700, NULL),
    ( 5, 'C', 1, 20, 250, NULL), ( 6, 'D', 1,  5, NULL, 3),    ( 7, 'E', 1,  6, NULL, NULL), ( 8, 'C', 1,  8, 900, NULL),
    ( 9, 'X', 1, NULL, NULL, 8), (10, 'D', 1,  3, NULL, 5),    (11, 'R', 1, NULL, NULL, 3),  (12, 'C', 1, 15, 150, NULL),
    (13, 'X', 1, NULL, NULL, 3), (14, 'S', 1, 30, NULL, NULL), (15, 'C', 1,  9, 600, NULL),  (16, 'E', 1,  4, NULL, NULL),
    (17, 'C', 2, 10, 300, NULL), (18, 'C', 1, 10, 500, NULL),  (19, 'X', 1, NULL, NULL, 1),  (20, 'S', 2, 25, NULL, NULL),
    (21, 'C', 2,  6, 200, NULL), (22, 'D', 2,  2, NULL, 17)
  ) AS t(paso, op, prod, q, precio, de) ORDER BY paso LOOP
    v_ts := v_t0 + r.paso * interval '1 hour';
    v_c := CASE WHEN r.prod = 1 THEN pa ELSE pb END;
    CASE r.op
      WHEN 'C' THEN INSERT INTO eerr_compra VALUES (r.paso, pg_temp.compra(r.prod, v_c, r.q, r.precio, 'A', v_ts));
      WHEN 'S' THEN UPDATE productos SET stock = stock - r.q WHERE id = v_c;
      WHEN 'D' THEN PERFORM pg_temp.devolver((SELECT compra_id FROM eerr_compra WHERE paso = r.de), r.q, v_ts);
      WHEN 'X' THEN PERFORM pg_temp.anular((SELECT compra_id FROM eerr_compra WHERE paso = r.de), v_ts);
      WHEN 'E' THEN PERFORM pg_temp.enviar(pa, pb, r.q, v_ts);
      WHEN 'R' THEN
        SELECT id INTO v_it FROM notas_credito WHERE compra_id = (SELECT compra_id FROM eerr_compra WHERE paso = r.de);
        PERFORM pg_temp.rpc(1, 'anular la devolución', format('SELECT public.anular_nota_credito_compra(%s, ''ensayo del oráculo'')::text', v_it));
        UPDATE notas_credito SET anulada_at = v_ts WHERE id = v_it;
    END CASE;
    PERFORM pg_temp.fechar(v_ts);
    INSERT INTO eerr_foto SELECT r.paso, p.id, v_ts + interval '30 minutes', p.costo_promedio FROM productos p WHERE p.id IN (pa, pb);
  END LOOP;
  SELECT string_agg(format('paso %s: 21 %% de %s = %s y da %s', f.paso, f.cpp, round(f.cpp * 0.21, 4), round(u.iva, 4)), ' | ' ORDER BY f.paso, f.producto_id)
    INTO v_mal
    FROM eerr_foto f
    LEFT JOIN LATERAL (SELECT i.iva FROM public._eerr_iva_unitario('-infinity', 'infinity') i
                        WHERE i.producto_id = f.producto_id AND i.desde <= f.ts ORDER BY i.orden DESC LIMIT 1) u ON true
   WHERE abs(COALESCE(u.iva, 0) - COALESCE(f.cpp, 0) * 0.21) > 0.005;
  PERFORM pg_temp.chk(v_mal IS NULL, 'N1 el IVA por unidad no es el 21 % del costo promedio de entonces: ' || COALESCE(v_mal, ''));
  -- Pedir sólo un pedazo de la historia da lo mismo que pedirla entera.
  SELECT string_agg(format('paso %s', f.paso), ', ') INTO v_mal
    FROM eerr_foto f
    LEFT JOIN LATERAL (SELECT i.iva FROM public._eerr_iva_unitario(f.ts, f.ts) i
                        WHERE i.producto_id = f.producto_id AND i.desde <= f.ts ORDER BY i.orden DESC LIMIT 1) u ON true
   WHERE abs(COALESCE(u.iva, 0) - COALESCE(f.cpp, 0) * 0.21) > 0.005;
  PERFORM pg_temp.chk(v_mal IS NULL, 'N1 pidiendo sólo ese momento da otra cosa: ' || COALESCE(v_mal, ''));

  -- -------------------------------------------------------------------------
  -- N2 · Lo que trae un renglón es el IVA de la ficha.
  -- -------------------------------------------------------------------------
  FOR r IN SELECT * FROM (VALUES
    ('A con flete en la factura', 'A', 0, pg_temp.cargo(500)),
    ('A con bonificación y flete de un tercero', 'A', 10, pg_temp.cargo(300, 63)),
    ('B con flete de un tercero', 'B', 0, pg_temp.cargo(300, 63)),
    ('sin factura', NULL, 0, '[]'::jsonb)
  ) AS t(que, letra, bonif, cargos) LOOP
    pc := pg_temp.prod(1);
    PERFORM pg_temp.compra(1, pc, 10, 1000, r.letra, v_t0, r.bonif, r.cargos);
    SELECT i.iva INTO n FROM public._eerr_iva_unitario('-infinity', 'infinity') i WHERE i.producto_id = pc;
    SELECT costo_con_iva - costo_real INTO m FROM productos WHERE id = pc;
    PERFORM pg_temp.chk(abs(n - m) <= 0.0001 AND (r.letra IS NULL) = (n = 0),
      format('N2 %s: la ficha lleva %s de IVA y la cuenta da %s', r.que, m, n));
  END LOOP;

  -- -------------------------------------------------------------------------
  -- N3 · Las percepciones de una compra siguen afuera.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m);
  PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'), p_perc_iva => 300, p_perc_iibb => 200);
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 10), v_m + 3);
  PERFORM pg_temp.chk(pg_temp.iva(1, v_m) - n = 2100,
    format('N3 una compra con $ 2.100 de IVA, $ 300 de percepción de IVA y $ 200 de ingresos brutos resta sólo el IVA; restó %s', pg_temp.iva(1, v_m) - n));

  -- -------------------------------------------------------------------------
  -- N4 · La pila mezclada: $ 105 por unidad, salga como salga.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m); k := pg_temp.iva(1, v_mh);
  PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.compra(1, pc, 10, 1210, NULL, pg_temp.hora(v_a + 1, '10:00'));
  v_ped := pg_temp.venta(1, pg_temp.linea(pc, 9), v_m + 4);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 945, format('N4 vendidos 9 de una pila mitad y mitad: 9 × 105 = 945; restó %s', m));
  SELECT id INTO v_it FROM pedido_items WHERE pedido_id = v_ped;
  PERFORM pg_temp.rpc(1, 'la nota de crédito', format(
    'SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''cliente_rechaza'', NULL, gen_random_uuid())::text',
    v_ped, (SELECT cliente_id FROM pedidos WHERE id = v_ped),
    jsonb_build_array(jsonb_build_object('pedido_item_id', v_it, 'cantidad', 2, 'mercaderia', true))));
  PERFORM pg_temp.rpc(1, 'la nota de crédito', format(
    'SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''producto_danado'', NULL, gen_random_uuid())::text',
    v_ped, (SELECT cliente_id FROM pedidos WHERE id = v_ped),
    jsonb_build_array(jsonb_build_object('pedido_item_id', v_it, 'cantidad', 1, 'mercaderia', true))));
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 2, 0), v_m + 5, 'VB');
  PERFORM pg_temp.rpc(1, 'la merma', format('SELECT public.registrar_merma_manual(%s, 3, ''rotura'')::text', pc));
  -- A las 22:00 del último día: en UTC ya es el mes siguiente.
  UPDATE mermas_stock SET created_at = pg_temp.hora(v_mh - 1, '22:00') WHERE producto_id = pc AND motivo = 'rotura' AND cantidad = 3;
  -- 9 vendidos − 2 que volvieron − 1 que volvió roto (y se mermó hoy), 2 para la casa y 3 rotos.
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 1155, format('N4 6 vendidos netos + 2 para la casa + 3 rotos = 11 × 105 = 1.155; restó %s', m));
  m := pg_temp.iva(1, v_mh) - k;
  PERFORM pg_temp.chk(m = 105, format('N4 el fardo que volvió roto se mermó hoy: 105 en este mes; restó %s', m));
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 8), v_hoy);
  m := (pg_temp.iva(1, v_m) - n) + (pg_temp.iva(1, v_mh) - k);
  PERFORM pg_temp.chk(m = 2100, format('N4 cuando se fueron los 20, se restó justo el IVA de la factura, 2.100; restó %s', m));

  -- El regalo suelto: 1 paquete de un fardo de 12 lleva la doceava parte.
  pc := pg_temp.prod(1); pd := pg_temp.prod(1);
  PERFORM pg_temp.compra(1, pc, 20, 1210, NULL, pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.compra(1, pd, 20, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.como(1, format('SELECT public.crear_promocion(%L::jsonb)::text', jsonb_build_object(
    'clave', gen_random_uuid(), 'nombre', 'ZZ eerr suelto', 'tipo', 'bonificacion', 'regalo_mueve_stock', false,
    'ajuste_automatico', true, 'ajuste_producto_id', pd, 'unidades_por_bloque', 12, 'stock_por_bloque', 1,
    'descripcion_regalo', '1 paquete', 'fecha_inicio', v_m, 'producto_ids', jsonb_build_array(pc),
    'reglas', '[{"clave":"cantidad_compra","valor":3},{"clave":"cantidad_bonificacion","valor":1}]'::jsonb)));
  n := pg_temp.iva(1, v_m);
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 3) || jsonb_build_array(jsonb_build_object('producto_id', pd, 'cantidad', 1,
    'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', (SELECT max(id) FROM promociones WHERE nombre = 'ZZ eerr suelto'))), v_m + 6);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 17.5, format('N4 1 paquete de regalo de un fardo de 12: 210 / 12 = 17,50; restó %s', m));

  -- -------------------------------------------------------------------------
  -- N5 · Lo que pasa hoy no cambia el mes cerrado.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(1); pd := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m); k := pg_temp.iva(1, v_mh);
  v_c := pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.compra(1, pc, 10, 1210, NULL, pg_temp.hora(v_a + 1, '10:00'));
  v_it := pg_temp.compra(1, pd, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.compra(1, pd, 10, 1210, NULL, pg_temp.hora(v_a + 1, '10:00'));
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 5) || pg_temp.linea(pd, 5), v_m + 7);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 1050, format('N5 10 unidades de dos pilas mezcladas: 1.050; restó %s', m));
  PERFORM pg_temp.devolver(v_c, 10, now() - interval '1 second');
  PERFORM pg_temp.anular(v_it, now() - interval '1 second');
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 1050, format('N5 devolver una compra y anular otra HOY cambió el mes cerrado: era 1.050 y quedó %s', m));
  v_ped := pg_temp.venta(1, pg_temp.linea(pc, 5) || pg_temp.linea(pd, 5), v_hoy);
  UPDATE pedidos SET created_at = now() + interval '1 minute' WHERE id = v_ped;
  m := pg_temp.iva(1, v_mh) - k;
  PERFORM pg_temp.chk(m = 0, format('N5 lo que queda se compró sin factura: de acá en más no resta IVA; restó %s', m));
  PERFORM pg_temp.compra(1, pc, 10, 5000, 'A', now());
  PERFORM pg_temp.chk(pg_temp.iva(1, v_m) - n = 1050, 'N5 una compra de hoy cambió el mes cerrado');
  -- Cambiar el proveedor copia los renglones a otra compra: no es una anulación ni una segunda entrada.
  pc := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m);
  PERFORM pg_temp.compra(1, pc, 10, 1210, NULL, pg_temp.hora(v_a + 1, '08:00'));
  v_c := pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 4), v_m + 8);
  INSERT INTO proveedores (nombre, sucursal_id) VALUES ('ZZ eerr otro proveedor', 1) RETURNING id INTO v_it;
  PERFORM pg_temp.rpc(1, 'el cambio de proveedor', format('SELECT public.cambiar_proveedor_compra(%s, %L::uuid, %s)::text', v_c, v_ad, v_it));
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk((SELECT estado FROM compras WHERE id = v_c) = 'cancelada' AND m = 420,
    format('N5 después de cambiarle el proveedor a la compra, 4 × 105 = 420; restó %s', m));

  -- -------------------------------------------------------------------------
  -- N6 · El consumo interno, y los totales.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(2);
  PERFORM pg_temp.compra(2, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  PERFORM pg_temp.venta(2, pg_temp.linea(pc, 3), v_m + 9);
  PERFORM pg_temp.venta(2, pg_temp.linea(pc, 1, 0), v_m + 9, 'VB');
  x := jsonb_build_object('1', pg_temp.er(1, v_m), '2', pg_temp.er(2, v_m), 'NULL', pg_temp.er(NULL, v_m));
  PERFORM pg_temp.chk((x->'2'->'actual'->'iva_compras'->>'total')::numeric = 840
                      AND (x->'2'->'actual'->'consumo_interno'->>'total')::numeric = 1000
                      AND (x->'2'->'actual'->'consumo_interno'->>'pedidos')::int = 1,
    format('N6 Taco Pozo: 4 × 210 de IVA y 1 fardo de 1.000 para la casa; dice %s y %s', x->'2'->'actual'->'iva_compras', x->'2'->'actual'->'consumo_interno'));
  FOR r IN SELECT s, p, x->s->p AS e FROM unnest(ARRAY['1', '2', 'NULL']) s, unnest(ARRAY['actual', 'anterior']) p LOOP
    y := pg_temp.como(1, format('SELECT (public.reporte_gerencial(%s, %L::date, %L::date, false, false)->''kpis'')::text', r.s, r.e->>'desde', r.e->>'hasta'))::jsonb;
    PERFORM pg_temp.chk(
      (r.e->'contribucion'->>'total')::numeric + (r.e->>'envios')::numeric - (r.e->'ingresos_brutos'->>'total')::numeric
        - (r.e->'gastos'->>'total')::numeric - (r.e->'personal'->>'total')::numeric - (r.e->'iva_compras'->>'total')::numeric
        - (r.e->'consumo_interno'->>'total')::numeric = (r.e->>'resultado_sucursal')::numeric
      AND (r.e->>'resultado_sucursal')::numeric - (r.e->'compartidos'->>'parte')::numeric = (r.e->>'ganancia')::numeric,
      format('N6 suc %s %s: el resultado no cierra con sus renglones: %s', r.s, r.p, r.e));
    PERFORM pg_temp.chk((r.e->'consumo_interno'->>'total')::numeric = (y->'consumo_interno'->>'monto')::numeric
                        AND (r.e->'consumo_interno'->>'pedidos')::int = (y->'consumo_interno'->>'pedidos')::int
                        AND (r.e->'margen_bruto'->>'total')::numeric = (y->>'margen_neto')::numeric,
      format('N6 suc %s %s: el consumo interno o el margen no son los del gerencial', r.s, r.p));
  END LOOP;
  IF (SELECT array_agg(id ORDER BY id) FROM sucursales WHERE activa) = ARRAY[1, 2]::bigint[] THEN
    FOR r IN SELECT * FROM (VALUES ('{actual,iva_compras,total}'::text[]), ('{actual,consumo_interno,total}'), ('{actual,resultado_sucursal}'),
                                   ('{actual,ganancia}')) AS t(c) LOOP
      PERFORM pg_temp.chk((x->'NULL'#>>r.c)::numeric = (x->'1'#>>r.c)::numeric + (x->'2'#>>r.c)::numeric,
        format('N6 la Red no es la suma de las dos en %s', r.c));
    END LOOP;
  END IF;

  -- -------------------------------------------------------------------------
  -- N7 · Los gastos con factura A o M, en un año sin nada más.
  -- -------------------------------------------------------------------------
  CREATE FUNCTION pg_temp.gasto(p_comp text, p_total numeric, p_iva numeric, p_mes date, p_compartido boolean DEFAULT false,
                                p_meses int DEFAULT 1, p_perc_iva numeric DEFAULT 0, p_perc_iibb numeric DEFAULT 0)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO gastos (sucursal_id, compartido, fecha, rubro_id, monto_total, comprobante, iva, percepcion_iva, percepcion_iibb,
                        mes_imputado, repartir_meses, origen_pago, observacion, creado_por)
    VALUES (1, p_compartido, p_mes + 9, current_setting('eerr.rubro')::bigint, p_total, p_comp, p_iva, p_perc_iva, p_perc_iibb,
            p_mes, p_meses, 'oficina', 'ensayo', current_setting('eerr.ad')::uuid) RETURNING id INTO v_id;
    IF p_compartido THEN
      UPDATE gasto_repartos SET porcentaje = CASE sucursal_id WHEN 1 THEN 60 ELSE 40 END WHERE gasto_id = v_id AND sucursal_id IN (1, 2);
    END IF;
    RETURN v_id;
  END $f$;
  INSERT INTO gasto_rubros (nombre, grupo) VALUES ('ZZ eerr ' || gen_random_uuid(), 'administracion') RETURNING id INTO v_it;
  PERFORM set_config('eerr.rubro', v_it::text, true);
  PERFORM pg_temp.chk((pg_temp.er(1, '2021-06-01')->'aviso'->>'sin_gastos')::boolean AND (pg_temp.er(NULL, '2021-06-01')->'aviso'->>'sin_gastos')::boolean,
    'N8 un mes sin ningún gasto tiene que decir sin_gastos');
  -- $ 121.000 con $ 21.000 de IVA y $ 5.000 más de percepciones; y uno sin IVA discriminado.
  PERFORM pg_temp.gasto('factura_a', 126000, 21000, '2021-06-01', p_perc_iva => 3000, p_perc_iibb => 2000);
  PERFORM pg_temp.gasto('factura_m', 1210, 210, '2021-06-01');
  PERFORM pg_temp.gasto('factura_b', 1210, 0, '2021-06-01');
  x := pg_temp.er(1, '2021-06-01')->'actual';
  n := (SELECT sum((g->>'monto')::numeric) FROM jsonb_path_query(x, '$.gastos.grupos[*].rubros[*].gastos[*]') g);
  PERFORM pg_temp.chk((x->'gastos'->>'total')::numeric = 123420 AND n = 123420 AND (x->>'resultado_sucursal')::numeric = -123420,
    format('N7 121.000 + 1.210 + 1.210 restan 123.420, sin las percepciones, en el total y al abrirlo; dice %s y %s', x->'gastos'->>'total', n));
  PERFORM pg_temp.chk((SELECT sum(costo) FROM public.gastos_por_mes('2021-06-01', '2021-06-30', ARRAY[1]::bigint[])) = 102210,
    'N7 gastos_por_mes cambió: los otros reportes siguen sin el IVA');
  y := pg_temp.er(1, '2021-07-01');
  PERFORM pg_temp.chk((SELECT sum((g->>'monto_anterior')::numeric) FROM jsonb_array_elements(y->'aviso'->'gastos') g) = 123420,
    format('N7 el aviso del mes siguiente dice otro monto que la columna: %s', y->'aviso'->'gastos'));
  -- $ 1.000,10 con $ 173,57 de IVA, al 60/40 y en 3 cuotas: las seis partes suman lo pagado.
  PERFORM pg_temp.gasto('factura_a', 1000.10, 173.57, '2021-08-01', true, 3);
  SELECT sum((pg_temp.er(s.s, d.d)->'actual'->'compartidos'->>'parte')::numeric) INTO n
    FROM unnest(ARRAY[1, 2]::bigint[]) s(s), unnest(ARRAY['2021-08-01', '2021-09-01', '2021-10-01']::date[]) d(d);
  SELECT sum((pg_temp.er(NULL, d.d)->'actual'->'compartidos'->>'total')::numeric) INTO m
    FROM unnest(ARRAY['2021-08-01', '2021-09-01', '2021-10-01']::date[]) d(d);
  PERFORM pg_temp.chk(n = 1000.10 AND m = 1000.10, format('N7 las seis partes suman 1.000,10; suman %s y la Red %s', n, m));

  -- -------------------------------------------------------------------------
  -- N8 · El aviso.
  -- -------------------------------------------------------------------------
  PERFORM pg_temp.chk(NOT (pg_temp.er(1, '2021-06-01')->'aviso'->>'sin_gastos')::boolean
                      AND (pg_temp.er(2, '2021-06-01')->'aviso'->>'sin_gastos')::boolean
                      AND NOT (pg_temp.er(2, '2021-08-01')->'aviso'->>'sin_gastos')::boolean,
    'N8 sin_gastos mira los propios de la sucursal y los compartidos');
  x := pg_temp.er(1, '2021-06-01')->'aviso'->'empleados'; y := pg_temp.er(NULL, '2021-06-01')->'aviso'->'empleados';
  -- Uno de Tucumán, uno de las dos, uno sólo a comisión, uno que se fue en mayo y uno cuyo sueldo empieza en julio.
  FOR r IN SELECT * FROM (VALUES (1, false, 1000, DATE '2021-01-01', NULL::date), (2, true, 1000, '2021-01-01', NULL), (1, false, 0, '2021-01-01', NULL),
                                 (1, false, 1000, '2021-01-01', '2021-05-20'), (1, false, 1000, '2021-07-01', NULL)) AS t(suc, dos, sueldo, des, baja) LOOP
    INSERT INTO empleados (sucursal_id, de_las_dos, nombre, puesto, creado_por, fecha_baja, activo)
    VALUES (r.suc, r.dos, 'ZZ eerr ' || gen_random_uuid(), 'preventista', v_ad, r.baja, r.baja IS NULL) RETURNING id INTO v_emp;
    INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por) VALUES (v_emp, r.des, r.sueldo, 'mensual', true, v_ad);
    IF r.dos THEN v_gas := v_emp; END IF;
  END LOOP;
  v := pg_temp.er(1, '2021-06-01')->'aviso'->'empleados';
  PERFORM pg_temp.chk((v->>'con_sueldo')::int - (x->>'con_sueldo')::int = 2 AND (v->>'sin_liquidar')::int - (x->>'sin_liquidar')::int = 2,
    format('N8 en Tucumán son 2 con sueldo y 2 sin liquidar; antes %s y ahora %s', x, v));
  v := pg_temp.er(NULL, '2021-06-01')->'aviso'->'empleados';
  PERFORM pg_temp.chk((v->>'con_sueldo')::int - (y->>'con_sueldo')::int = 2, format('N8 en la Red el de las dos cuenta una vez; antes %s y ahora %s', y, v));
  -- Una semana liquidada alcanza; anulada, no.
  INSERT INTO empleado_liquidaciones (empleado_id, desde, hasta, frecuencia, sucursal_al_liquidar, de_las_dos, saldo_anterior, a_pagar, pagado, fecha_pago, creado_por)
  VALUES (v_gas, '2021-06-07', '2021-06-13', 'semanal', 2, true, 0, 250, 0, '2021-06-13', v_ad) RETURNING id INTO v_it;
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto) VALUES (v_it, 'sueldo', 250);
  v := pg_temp.er(1, '2021-06-01')->'aviso'->'empleados';
  PERFORM pg_temp.chk((v->>'con_sueldo')::int - (x->>'con_sueldo')::int = 2 AND (v->>'sin_liquidar')::int - (x->>'sin_liquidar')::int = 1,
    format('N8 liquidada una semana del de las dos, falta 1; antes %s y ahora %s', x, v));
  PERFORM pg_temp.como(1, format('SELECT public.anular_liquidacion(%s, ''ensayo'')::text', v_it));
  v := pg_temp.er(1, '2021-06-01')->'aviso'->'empleados';
  PERFORM pg_temp.chk((SELECT anulada_at FROM empleado_liquidaciones WHERE id = v_it) IS NOT NULL AND (v->>'sin_liquidar')::int - (x->>'sin_liquidar')::int = 2,
    format('N8 anulada esa liquidación vuelven a faltar 2; antes %s y ahora %s', x, v));
  -- La Red dice a qué sucursal le falta: en junio de 2021 Taco Pozo no tiene gastos (el sueldo, el de las dos).
  v := pg_temp.er(NULL, '2021-06-01')->'aviso';
  PERFORM pg_temp.chk(NOT (v->>'sin_gastos')::boolean AND (SELECT count(*) = 1 AND bool_and((e->>'sucursal_id')::int = 2 AND (e->>'sin_gastos')::boolean
                          AND NOT (e->>'sin_sueldos')::boolean AND e->>'sucursal' = (SELECT nombre FROM sucursales WHERE id = 2))
                        FROM jsonb_array_elements(v->'sucursales') e WHERE (e->>'sucursal_id')::int IN (1, 2)),
    format('N8 la Red no dice que a Taco Pozo no se le cargó ningún gasto: %s', v->'sucursales'));
  -- En agosto hay un gasto compartido: no le falta a ninguna. Y con una sola sucursal la lista va vacía.
  PERFORM pg_temp.chk(jsonb_path_query_array(pg_temp.er(NULL, '2021-08-01')->'aviso'->'sucursales', '$[*] ? (@.sucursal_id == 1 || @.sucursal_id == 2)') = '[]'
                      AND pg_temp.er(2, '2021-06-01')->'aviso'->'sucursales' = '[]', 'N8 le falta algo a una sucursal que sólo tiene lo compartido, o mirándola sola');
  -- Y al revés: en diciembre de 2020 sólo Tucumán tiene un empleado con sueldo.
  INSERT INTO empleados (sucursal_id, de_las_dos, nombre, puesto, creado_por, fecha_baja, activo)
  VALUES (1, false, 'ZZ eerr ' || gen_random_uuid(), 'preventista', v_ad, '2020-12-31', false) RETURNING id INTO v_emp;
  INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por) VALUES (v_emp, '2020-12-01', 1000, 'mensual', true, v_ad);
  v := pg_temp.er(NULL, '2020-12-01')->'aviso'->'sucursales';
  PERFORM pg_temp.chk((SELECT count(*) = 2 AND bool_and((e->>'sin_sueldos')::boolean = ((e->>'sucursal_id')::int = 2) AND (e->>'sin_gastos')::boolean)
                         FROM jsonb_array_elements(v) e WHERE (e->>'sucursal_id')::int IN (1, 2)),
    format('N8 la Red no dice que Taco Pozo no tiene empleados con sueldo: %s', v));

  -- -------------------------------------------------------------------------
  -- N11 · El IVA de cuando la línea tomó su costo.
  -- -------------------------------------------------------------------------
  -- El pedido se tomó antes de la compra, y al editarlo se le agregó lo que entró después.
  pc := pg_temp.prod(1); pd := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m);
  PERFORM pg_temp.compra(1, pc, 1, 1000, 'A', pg_temp.hora(v_m + 1, '09:00'));
  v_ped := pg_temp.venta(1, pg_temp.linea(pc, 1), v_m + 2, 'ZZ', false);
  PERFORM pg_temp.compra(1, pd, 10, 1000, 'A', pg_temp.hora(v_m + 3, '09:00'));
  PERFORM pg_temp.editar(v_ped, pg_temp.linea(pc, 1) || pg_temp.linea(pd, 10), pg_temp.hora(v_m + 3, '10:00'));
  PERFORM pg_temp.entregar(v_ped);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 2310, format('N11 al editar se agregaron 10 comprados después del alta: 210 + 2.100 = 2.310; restó %s', m));
  -- Al revés: se tomó con todo comprado con factura y se editó cuando ya había mitad y mitad.
  pc := pg_temp.prod(1);
  n := pg_temp.iva(1, v_m); k := pg_temp.iva(1, v_mh);
  PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_m + 1, '09:00'));
  v_ped := pg_temp.venta(1, pg_temp.linea(pc, 5), v_m + 2, 'ZZ', false);
  PERFORM pg_temp.compra(1, pc, 5, 1210, NULL, pg_temp.hora(v_m + 3, '09:00'));
  PERFORM pg_temp.editar(v_ped, pg_temp.linea(pc, 8), pg_temp.hora(v_m + 3, '10:00'));
  PERFORM pg_temp.entregar(v_ped);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 840 AND pg_temp.costo(ARRAY[pc]) = 8 * 1105,
    format('N11 editado con la pila mitad y mitad, 8 × 105 = 840 (cuestan 1.105 cada uno); restó %s y costaron %s', m, pg_temp.costo(ARRAY[pc])));
  -- Su nota de crédito devuelve lo mismo que restó, y lo que volvió roto se merma a ese valor.
  SELECT id INTO v_it FROM pedido_items WHERE pedido_id = v_ped;
  FOR r IN SELECT * FROM (VALUES ('cliente_rechaza', 2), ('producto_danado', 1)) AS t(motivo, q) LOOP
    PERFORM pg_temp.rpc(1, 'la nota de crédito', format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, %L, NULL, gen_random_uuid())::text',
      v_ped, (SELECT cliente_id FROM pedidos WHERE id = v_ped),
      jsonb_build_array(jsonb_build_object('pedido_item_id', v_it, 'cantidad', r.q, 'mercaderia', true)), r.motivo));
  END LOOP;
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 525 AND pg_temp.iva(1, v_mh) - k = 105,
    format('N11 de los 8 volvieron 3, uno roto: quedan 5 × 105 = 525 y 105 de la merma; restó %s y %s', m, pg_temp.iva(1, v_mh) - k));

  -- Un regalo que se cambió por otro producto, que entró después del pedido.
  pa := pg_temp.prod(1); pc := pg_temp.prod(1); pd := pg_temp.prod(1);
  PERFORM pg_temp.compra(1, pa, 10, 1210, NULL, pg_temp.hora(v_m + 1, '09:00'));
  PERFORM pg_temp.compra(1, pc, 10, 2420, NULL, pg_temp.hora(v_m + 1, '09:00'));
  INSERT INTO promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('ZZ eerr regalo', 'bonificacion', v_m, 1, true, pc) RETURNING id INTO v_gas;
  INSERT INTO promocion_reglas (promocion_id, clave, valor, sucursal_id) VALUES (v_gas, 'cantidad_compra', 10, 1), (v_gas, 'cantidad_bonificacion', 2, 1);
  INSERT INTO promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_gas, pa, 1);
  n := pg_temp.iva(1, v_m);
  x := pg_temp.linea(pa, 10) || jsonb_build_array(jsonb_build_object('producto_id', pc, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_gas));
  v_ped := pg_temp.venta(1, x, v_m + 2, 'ZZ', false);
  PERFORM pg_temp.compra(1, pd, 10, 2000, 'A', pg_temp.hora(v_m + 3, '09:00'));
  PERFORM pg_temp.rpc(1, 'el cambio de regalo', format('SELECT public.sustituir_regalo_pedido(%s, %s, 2, ''ensayo'')::text',
    (SELECT id FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion), pd));
  PERFORM pg_temp.fechar(pg_temp.hora(v_m + 3, '10:00'));
  PERFORM pg_temp.entregar(v_ped);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 840, format('N11 2 regalos cambiados por uno comprado después a $ 2.000 más IVA: 2 × 420 = 840; restó %s', m));

  -- Cambiar el cliente recrea el pedido y le deja a cada línea el costo que tenía.
  FOR r IN SELECT * FROM (VALUES (10, 2100, 10), (5, 1050, 5)) AS t(q, espera, zz) LOOP
    pc := pg_temp.prod(1);
    n := pg_temp.iva(1, v_m);
    PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_m + 1, '09:00'));
    v_ped := pg_temp.venta(1, pg_temp.linea(pc, r.q), v_m + 2, 'ZZ', false);
    PERFORM pg_temp.compra(1, pc, r.zz, 1210, NULL, pg_temp.hora(v_m + 3, '09:00'));
    v_ped := pg_temp.a_otro_cliente(v_ped, pg_temp.linea(pc, r.q), pg_temp.hora(v_m + 3, '10:00'));
    v_ped := pg_temp.a_otro_cliente(v_ped, pg_temp.linea(pc, r.q), pg_temp.hora(v_m + 3, '11:00'));
    PERFORM pg_temp.entregar(v_ped);
    m := pg_temp.iva(1, v_m) - n;
    PERFORM pg_temp.chk(m = r.espera AND pg_temp.costo(ARRAY[pc]) = r.q * 1000,
      format('N11 %s que cambiaron de cliente dos veces llevan el IVA del primer pedido, %s; restó %s y costaron %s', r.q, r.espera, m, pg_temp.costo(ARRAY[pc])));
  END LOOP;
  -- Lo que el pedido de antes no tenía lleva el del cambio; y si después se edita, todo el de la edición.
  FOR r IN SELECT * FROM (VALUES (false, 1260), (true, 735)) AS t(editado, espera) LOOP
    pc := pg_temp.prod(1); pd := pg_temp.prod(1);
    n := pg_temp.iva(1, v_m);
    PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_m + 1, '09:00'));
    v_ped := pg_temp.venta(1, pg_temp.linea(pc, 5), v_m + 2, 'ZZ', false);
    PERFORM pg_temp.compra(1, pc, 5, 1210, NULL, pg_temp.hora(v_m + 3, '09:00'));
    PERFORM pg_temp.compra(1, pd, 10, 1000, 'A', pg_temp.hora(v_m + 3, '09:00'));
    v_ped := pg_temp.a_otro_cliente(v_ped, pg_temp.linea(pc, 5) || pg_temp.linea(pd, 1), pg_temp.hora(v_m + 3, '10:00'));
    IF r.editado THEN
      PERFORM pg_temp.editar(v_ped, pg_temp.linea(pc, 5) || pg_temp.linea(pd, 1), pg_temp.hora(v_m + 3, '11:00'));
    END IF;
    PERFORM pg_temp.entregar(v_ped);
    m := pg_temp.iva(1, v_m) - n;
    PERFORM pg_temp.chk(m = r.espera, format('N11 5 del original y 1 agregado al cambiar el cliente (editado: %s): %s; restó %s', r.editado, r.espera, m));
  END LOOP;

  -- -------------------------------------------------------------------------
  -- N12 · Un envío editado.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(1); pd := pg_temp.prod(2);
  n := pg_temp.iva(NULL, v_m);
  PERFORM pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_m + 1, '09:00'));
  v_mov := pg_temp.armar_envio(pc, 2, pg_temp.hora(v_m + 2, '09:00'));
  PERFORM pg_temp.compra(1, pc, 8, 1210, NULL, pg_temp.hora(v_m + 3, '09:00'));
  PERFORM pg_temp.rpc(1, 'editar el envío', format('SELECT public.editar_movimiento_sucursal(%s, ''ensayo'', %L::jsonb)::text', v_mov,
    jsonb_build_array(jsonb_build_object('producto_id', pc, 'cantidad', 10))));
  UPDATE movimientos_sucursal SET editado_at = pg_temp.hora(v_m + 3, '10:00') WHERE id = v_mov;
  PERFORM pg_temp.fechar(pg_temp.hora(v_m + 3, '10:00'));
  PERFORM pg_temp.aceptar_envio(v_mov, pd, pg_temp.hora(v_m + 4, '09:00'));
  PERFORM pg_temp.venta(2, pg_temp.linea(pd, 10), v_m + 5);
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 8), v_m + 5);
  m := pg_temp.iva(NULL, v_m) - n;
  -- Los 2 del primer envío volvieron al promedio de entonces (1.105 y 105), y con eso salieron los 18.
  PERFORM pg_temp.chk(m = 1890 AND pg_temp.costo(ARRAY[pc, pd]) + m = 12100 + 9680,
    format('N12 los 18 llevan 105 = 1.890, y con su costo suman lo pagado, 21.780; restó %s y costaron %s', m, pg_temp.costo(ARRAY[pc, pd])));

  -- -------------------------------------------------------------------------
  -- N13 · Una compra que no guardó el promedio de antes.
  -- -------------------------------------------------------------------------
  pc := pg_temp.prod(1);
  UPDATE productos SET stock = 10, costo_promedio = 1210, costo_real = 1210 WHERE id = pc;
  PERFORM pg_temp.fechar(pg_temp.hora(v_a, '09:00'));
  n := pg_temp.iva(1, v_m);
  v_c := pg_temp.compra(1, pc, 10, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'));
  UPDATE compra_items SET costo_promedio_anterior = NULL WHERE compra_id = v_c;
  PERFORM pg_temp.venta(1, pg_temp.linea(pc, 20), v_m + 3);
  m := pg_temp.iva(1, v_m) - n;
  PERFORM pg_temp.chk(m = 2100, format('N13 10 que ya estaban y 10 con factura, sin el promedio guardado: 2.100; restó %s', m));

  -- -------------------------------------------------------------------------
  -- N14 · Otras alícuotas, y un producto dado de baja.
  -- -------------------------------------------------------------------------
  FOR r IN SELECT * FROM (VALUES (10.5, 1050), (0, 0)) AS t(alic, espera) LOOP
    pc := pg_temp.prod(1);
    n := pg_temp.iva(1, v_m);
    PERFORM pg_temp.compra(1, pc, 20, 1000, 'A', pg_temp.hora(v_a + 1, '09:00'), p_alic => r.alic);
    PERFORM pg_temp.venta(1, pg_temp.linea(pc, 10), v_m + 3);
    m := pg_temp.iva(1, v_m) - n;
    PERFORM pg_temp.chk(m = r.espera, format('N14 10 comprados al %s %%: %s; restó %s', r.alic, r.espera, m));
    IF r.espera > 0 THEN
      UPDATE productos SET activo = false WHERE id = pc;
      m := pg_temp.iva(1, v_m) - n;
      PERFORM pg_temp.chk(m = r.espera, format('N14 dar de baja el producto cambió el mes cerrado: era %s y quedó %s', r.espera, m));
    END IF;
  END LOOP;

  -- -------------------------------------------------------------------------
  -- N9 · Permisos.
  -- -------------------------------------------------------------------------
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_mal
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_eerr_iva_unitario', '_eerr_iva_compras', '_eerr_gastos_por_mes')
     AND (p.provolatile <> 's' OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'));
  PERFORM pg_temp.chk(v_mal IS NULL, 'N9 una función del server puede escribir o la puede llamar un usuario: ' || COALESCE(v_mal, ''));

  -- -------------------------------------------------------------------------
  -- N10 · El trabajo crece con lo que hay, no con su cuadrado. Cuenta bloques, no segundos.
  -- -------------------------------------------------------------------------
  CREATE TEMP TABLE eerr_vol AS
    WITH p AS (INSERT INTO productos (nombre, sucursal_id, precio, stock, porcentaje_iva, condicion_iva)
               SELECT 'ZZ eerr vol ' || g, 1, 1500, 100, 21, 'gravado' FROM generate_series(1, 200) g RETURNING id),
         d AS (INSERT INTO productos (nombre, sucursal_id, precio, stock, porcentaje_iva, condicion_iva)
               SELECT 'ZZ eerr vol d ' || g, 2, 1500, 100, 21, 'gravado' FROM generate_series(1, 200) g RETURNING id)
    SELECT o.id, o.n, e.id AS destino
      FROM (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM p) o
      JOIN (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM d) e USING (n);
  -- De la compra p_de a la p_a (10 renglones cada una, una cada 2 horas desde enero de 2021): una de
  -- cada 10 con flete, una de cada 20 con una devolución, una de cada 50 anulada, y cada 4 un envío de
  -- 10 renglones a Taco Pozo.
  CREATE FUNCTION pg_temp.compras_vol(p_de int, p_a int)
  RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    CREATE TEMP TABLE c_vol AS SELECT nextval('compras_id_seq') AS id, g, timestamptz '2021-01-02' + g * interval '2 hours' AS ts FROM generate_series(p_de, p_a) g;
    INSERT INTO compras (id, sucursal_id, fecha_compra, created_at, total, subtotal, tipo_factura, letra_comprobante, estado, usuario_id)
    SELECT id, 1, ts::date, ts, 0, 0, 'FC', 'A', 'recibida', current_setting('eerr.ad')::uuid FROM c_vol;
    INSERT INTO compra_items (compra_id, sucursal_id, producto_id, cantidad, costo_unitario, costo_neto_unitario, subtotal, stock_anterior, stock_nuevo,
                              costo_promedio_anterior, porcentaje_iva, condicion_iva, bonificacion, created_at)
    SELECT c.id, 1, p.id, 50, 1000, 1000, 50000, 20, 70, 1000, 21, 'gravado', 0, c.ts
      FROM c_vol c CROSS JOIN generate_series(0, 9) k JOIN eerr_vol p ON p.n = (c.g * 10 + k) % 200;
    INSERT INTO compra_cargos (compra_id, sucursal_id, concepto, monto, condicion_iva, en_factura, prorratea_al_costo, base_prorrateo)
    SELECT id, 1, 'Flete', 500, 'gravado', true, true, 'unidades' FROM c_vol WHERE g % 10 = 0;
    INSERT INTO compra_cargo_repartos (cargo_id, compra_item_id, compra_id, peso)
    SELECT cc.id, ci.id, cc.compra_id, 1 FROM c_vol c JOIN compra_cargos cc ON cc.compra_id = c.id JOIN compra_items ci ON ci.compra_id = c.id;
    WITH n AS (INSERT INTO notas_credito (compra_id, sucursal_id, fecha, created_at, tipo)
               SELECT id, 1, ts::date, ts + interval '1 day', 'devolucion' FROM c_vol WHERE g % 20 = 4 RETURNING id, compra_id)
    INSERT INTO nota_credito_items (nota_credito_id, sucursal_id, producto_id, cantidad, costo_unitario, subtotal)
    SELECT n.id, 1, ci.producto_id, 5, 1000, 5000 FROM n JOIN compra_items ci ON ci.compra_id = n.compra_id;
    UPDATE compras SET estado = 'cancelada' WHERE id IN (SELECT id FROM c_vol WHERE g % 50 = 7);
    INSERT INTO stock_historico (producto_id, stock_anterior, stock_nuevo, origen, created_at, referencia_tipo, referencia_id, sucursal_id)
    SELECT ci.producto_id, 70, 20, 'compra_anulada', c.ts + interval '2 days', 'compra', c.id, 1 FROM c_vol c JOIN compra_items ci ON ci.compra_id = c.id WHERE c.g % 50 = 7;
    CREATE TEMP TABLE m_vol AS SELECT nextval('movimientos_sucursal_id_seq') AS id, g, ts + interval '30 minutes' AS ts FROM c_vol WHERE g % 4 = 0;
    INSERT INTO movimientos_sucursal (id, sucursal_origen_id, sucursal_destino_id, estado, creado_por, created_at, resuelto_at, stock_descontado)
    SELECT id, 1, 2, 'aceptada', current_setting('eerr.ad')::uuid, ts, ts + interval '10 minutes', true FROM m_vol;
    INSERT INTO movimiento_sucursal_items (movimiento_id, producto_origen_id, producto_destino_id, cantidad, origen_nombre, origen_costo_promedio, stock_destino_anterior, stock_destino_nuevo)
    SELECT m.id, p.id, p.destino, 5, 'ensayo', 1000, 30, 35 FROM m_vol m CROSS JOIN generate_series(0, 9) k JOIN eerr_vol p ON p.n = (m.g * 7 + k * 19) % 200;
    DROP TABLE c_vol, m_vol;
  END $f$;
  CREATE FUNCTION pg_temp.boletas_vol(p_n int)
  RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    CREATE TEMP TABLE b_vol AS SELECT nextval('pedidos_id_seq') AS id, DATE '2021-11-01' + g % 30 AS dia FROM generate_series(1, p_n) g;
    INSERT INTO pedidos (id, cliente_id, sucursal_id, fecha, created_at, total, usuario_id, estado, canal, tipo_factura, fecha_entrega)
    SELECT id, (SELECT min(c.id) FROM clientes c WHERE c.sucursal_id = 1), 1, dia, dia + time '14:00', 7500, current_setting('eerr.ad')::uuid,
           'entregado', 'app', 'ZZ', dia + time '18:00' FROM b_vol;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    SELECT b.id, 1, p.id, 1, 1500, 1500, 1000 FROM b_vol b CROSS JOIN generate_series(0, 4) k JOIN eerr_vol p ON p.n = (b.id * 7 + k * 31) % 200;
    DROP TABLE b_vol;
  END $f$;
  -- Lo que tarda, en ms: la mejor de tres.
  CREATE FUNCTION pg_temp.demora()
  RETURNS numeric LANGUAGE plpgsql AS $f$
  DECLARE t timestamptz; v numeric := 'Infinity';
  BEGIN
    FOR i IN 1..3 LOOP
      t := clock_timestamp();
      PERFORM public._eerr_iva_compras('2021-11-01', '2021-11-30', ARRAY[1]::bigint[]);
      v := LEAST(v, round(extract(epoch FROM clock_timestamp() - t) * 1000));
    END LOOP;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.trabajo(OUT bloques bigint, OUT cargos bigint, OUT por_linea bigint) LANGUAGE plpgsql AS $f$
  DECLARE b0 bigint; c0 bigint;
  BEGIN
    SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) INTO b0 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'i');
    SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) INTO c0 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_compra_iva_cargos';
    PERFORM public._eerr_iva_compras('2021-11-01', '2021-11-30', ARRAY[1]::bigint[]);
    SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) - b0 INTO bloques FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'i');
    SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) - c0 INTO cargos FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_compra_iva_cargos';
    SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) INTO por_linea FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_compra_iva_cargos_de_linea', '_costo_con_iva_unitario');
  END $f$;
  -- Sin los triggers: son filas de relleno.
  SET LOCAL session_replication_role = 'replica';
  SET LOCAL track_functions = 'all';
  PERFORM pg_temp.boletas_vol(1000);
  PERFORM pg_temp.compras_vol(1, 600);
  ANALYZE productos, compras, compra_items, compra_cargos, compra_cargo_repartos, notas_credito, nota_credito_items, pedidos, pedido_items, stock_historico,
          movimientos_sucursal, movimiento_sucursal_items;
  SELECT t.por_linea INTO v_ll FROM pg_temp.trabajo() t;   -- la primera arma los planes
  SELECT t.bloques INTO b1 FROM pg_temp.trabajo() t;
  t1 := pg_temp.demora();
  PERFORM pg_temp.compras_vol(601, 1800);
  ANALYZE productos, compras, compra_items, compra_cargos, compra_cargo_repartos, notas_credito, nota_credito_items, stock_historico,
          movimientos_sucursal, movimiento_sucursal_items;
  SELECT t.bloques, t.cargos, t.por_linea - v_ll INTO b2, v_it, v_ll FROM pg_temp.trabajo() t;
  t2 := pg_temp.demora();
  PERFORM pg_temp.boletas_vol(2000);
  ANALYZE pedidos, pedido_items;
  SELECT t.bloques INTO b3 FROM pg_temp.trabajo() t;
  v_mal := format('%s bloques con 6.000 renglones de compra y 5.000 de venta, %s con 18.000 y 5.000, %s con 18.000 y 15.000; cargos calculados: %s; %s ms con 600 compras y %s con 1.800',
                  b1, b2, b3, v_it, t1, t2);
  PERFORM pg_temp.chk(b1 > 0 AND b2 <= b1 * 3.3 AND b3 <= b2 * 3.3, 'N10 el trabajo crece más que los datos: ' || v_mal);
  PERFORM pg_temp.chk(b3 <= 3 * 33000, 'N10 lee más de 3 bloques por renglón: ' || v_mal);
  PERFORM pg_temp.chk(v_it <= 200 AND v_ll = 0,
    format('N10 los cargos son una cuenta por compra (180 con flete): %s, y %s llamadas por renglón', v_it, v_ll));
  -- Lo que está en memoria no toca bloques: comparar todos los envíos contra todas las bajas se ve en
  -- lo que tarda, contra lo que tardó acá mismo con un tercio de la historia (al cuadrado, 9 veces).
  PERFORM pg_temp.chk(t2 <= t1 * 5, 'N10 con el triple de historia tarda como si fuera al cuadrado: ' || v_mal);
  SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) INTO b1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_eerr_iva_unitario';
  PERFORM pg_temp.er(NULL, '2021-11-01');
  SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) - b1 INTO b2 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_eerr_iva_unitario';
  PERFORM pg_temp.chk(b2 = 1, format('N10 la pantalla recorre la historia de compras %s veces y alcanza con una', b2));
  SET LOCAL session_replication_role = 'origin';

  IF EXISTS (SELECT 1 FROM pg_temp.fallas) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · %', (SELECT string_agg(que, E'\n  · ' ORDER BY f.n) FROM pg_temp.fallas f);
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · el estado de resultados resta el IVA de lo comprado con factura y el consumo interno, y avisa sin gastos ni sueldos (%)', v_mal;
END
$ensayo$;
