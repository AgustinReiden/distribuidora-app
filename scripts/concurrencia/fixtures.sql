-- =========================================================================
-- Fixtures del arnés de concurrencia (#1288, plan #1378 tarjeta 1)
--
-- Se cargan SÓLO en la rama de Supabase (nunca en prod), con
--   node scripts/concurrencia/run.mjs fixtures
-- que manda cada bloque (separados por las líneas "-- GO") a la edge function
-- `harness`. Todo vive en el schema `conc`, que PostgREST no expone, más las filas
-- de prueba (sucursales CONC-A y CONC-B, usuarios @conc.test, productos CONC-*).
-- Nada de datos reales de prod: la rama nace vacía.
--
-- Usuarios (se crean por auth.users, como el alta del panel: el trigger
-- handle_new_user arma perfiles y usuario_sucursales con el rol y la sucursal de
-- raw_app_meta_data, #1243):
--   CONC-A: admin_a, admin_a2, enc_a, tr_a1, tr_a2, prev_a1..prev_aN
--   CONC-B: admin_b, tr_b   (C6 vive en otra sucursal: una rendición confirmada
--                            bloquea todo cobro de su sucursal con fecha <= la suya)
--   CONC-C: admin_c, admin_c2, enc_c, tr_c   (la repetición final: las variantes que confirman
--                            una rendición y no caben en la ventana de días de CONC-B)
-- =========================================================================
CREATE SCHEMA IF NOT EXISTS conc;
-- GO
CREATE TABLE IF NOT EXISTS conc.fx (k text PRIMARY KEY, v text NOT NULL);
-- GO
CREATE OR REPLACE FUNCTION conc.hoy() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
$$;
-- GO
CREATE OR REPLACE FUNCTION conc.f(p_k text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT v FROM conc.fx WHERE k = p_k
$$;
-- GO
CREATE OR REPLACE FUNCTION conc.alta_usuario(p_email text, p_rol text, p_suc bigint) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
BEGIN
  -- Sin email_confirmed_at: el auth.users de la imagen local de Docker es un stub viejo que no lo tiene, y a la base le da lo mismo.
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', p_email, '',
          jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc),
          jsonb_build_object('nombre', p_email), now(), now());
  RETURN v_id;
END
$$;
-- GO
-- Se hace pasar por un usuario, como PostgREST: claims, sucursal activa y rol.
-- SET LOCAL: dura hasta el final de la transacción.
CREATE OR REPLACE FUNCTION conc.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  SET LOCAL ROLE authenticated;
END
$$;
-- GO
CREATE OR REPLACE FUNCTION conc.nuevo_cliente(p_suc bigint, p_nombre text DEFAULT 'CONC-cli') RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (p_nombre, p_nombre, 'x', p_suc) RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
-- GO
-- Producto con `p_bolsa` unidades sin lote y lotes ([{dias, cantidad}]) que
-- vencen en orden. stock = bolsa + suma de lo que queda en los lotes.
CREATE OR REPLACE FUNCTION conc.nuevo_producto(p_suc bigint, p_bolsa int, p_precio numeric DEFAULT 100,
                                               p_lotes jsonb DEFAULT '[]'::jsonb, p_nombre text DEFAULT 'CONC-prod')
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_prod bigint;
  l jsonb;
BEGIN
  INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (p_nombre, p_precio,
          p_bolsa + (SELECT COALESCE(SUM((x->>'cantidad')::int), 0) FROM jsonb_array_elements(p_lotes) x),
          60, p_suc)
  RETURNING id INTO v_prod;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lotes) LOOP
    INSERT INTO public.producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad, cantidad_restante)
    VALUES (v_prod, p_suc, conc.hoy() + (l->>'dias')::int, (l->>'cantidad')::int, (l->>'cantidad')::int);
  END LOOP;
  RETURN v_prod;
END
$$;
-- GO
-- Una venta como la hace la app: crear_pedido_completo con el total que dicen las líneas.
CREATE OR REPLACE FUNCTION conc.venta(p_uid uuid, p_suc bigint, p_cli bigint, p_items jsonb, p_fecha date DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_total numeric;
  v_r jsonb;
BEGIN
  SELECT SUM((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric) INTO v_total
    FROM jsonb_array_elements(p_items) e;
  PERFORM conc.como(p_uid, p_suc);
  v_r := public.crear_pedido_completo(p_cli, v_total, p_uid, p_items, 'conc', 'efectivo', 'pendiente', p_fecha);
  RESET ROLE;
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.venta: %', v_r;
  END IF;
  RETURN (v_r->>'pedido_id')::bigint;
END
$$;
-- GO
-- Un pedido de `p_monto` pesos (p_monto unidades de $1 del producto de relleno).
CREATE OR REPLACE FUNCTION conc.pedido_de(p_uid uuid, p_suc bigint, p_cli bigint, p_monto int, p_fecha date DEFAULT NULL)
RETURNS bigint LANGUAGE sql AS $$
  SELECT conc.venta(p_uid, p_suc, p_cli,
    jsonb_build_array(jsonb_build_object('producto_id', conc.f('relleno_' || p_suc)::bigint,
                                         'cantidad', p_monto, 'precio_unitario', 1)), p_fecha)
$$;
-- GO
-- El cobro de una boleta como lo arma la app.
CREATE OR REPLACE FUNCTION conc.cobro(p_uid uuid, p_suc bigint, p_ped bigint, p_metodos jsonb, p_fecha date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_r jsonb;
  v_fecha date := COALESCE(p_fecha, conc.hoy());
BEGIN
  PERFORM conc.como(p_uid, p_suc);
  v_r := public.registrar_pagos_pedido(p_ped, p_metodos, v_fecha, 'conc', NULL, NULL);
  RESET ROLE;
  RETURN v_r;
END
$$;
-- GO
-- Siembra única: sucursales, usuarios, producto de relleno y el catálogo de la carga.
CREATE OR REPLACE FUNCTION conc.sembrar(p_cajas int DEFAULT 16, p_productos int DEFAULT 200, p_clientes int DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_a bigint;
  v_b bigint;
  v_c bigint;
  i int;
  v_u record;
BEGIN
  SELECT id INTO v_a FROM public.sucursales WHERE nombre = 'CONC-A';
  IF v_a IS NULL THEN INSERT INTO public.sucursales (nombre, activa) VALUES ('CONC-A', true) RETURNING id INTO v_a; END IF;
  SELECT id INTO v_b FROM public.sucursales WHERE nombre = 'CONC-B';
  IF v_b IS NULL THEN INSERT INTO public.sucursales (nombre, activa) VALUES ('CONC-B', true) RETURNING id INTO v_b; END IF;
  SELECT id INTO v_c FROM public.sucursales WHERE nombre = 'CONC-C';
  IF v_c IS NULL THEN INSERT INTO public.sucursales (nombre, activa) VALUES ('CONC-C', true) RETURNING id INTO v_c; END IF;
  INSERT INTO conc.fx VALUES ('suc_a', v_a::text), ('suc_b', v_b::text), ('suc_c', v_c::text) ON CONFLICT (k) DO UPDATE SET v = excluded.v;

  FOR v_u IN
    SELECT * FROM (VALUES
      ('admin_a', 'admin', v_a), ('admin_a2', 'admin', v_a), ('enc_a', 'encargado', v_a),
      ('tr_a1', 'transportista', v_a), ('tr_a2', 'transportista', v_a),
      ('admin_b', 'admin', v_b), ('tr_b', 'transportista', v_b),
      ('admin_c', 'admin', v_c), ('admin_c2', 'admin', v_c), ('enc_c', 'encargado', v_c), ('tr_c', 'transportista', v_c)) t(k, rol, suc)
  LOOP
    IF conc.f(v_u.k) IS NULL THEN
      INSERT INTO conc.fx VALUES (v_u.k, conc.alta_usuario(v_u.k || '@conc.test', v_u.rol, v_u.suc)::text);
    END IF;
  END LOOP;
  FOR i IN 1..p_cajas LOOP
    IF conc.f('prev_a' || i) IS NULL THEN
      INSERT INTO conc.fx VALUES ('prev_a' || i, conc.alta_usuario('prev_a' || i || '@conc.test', 'preventista', v_a)::text);
    END IF;
  END LOOP;

  -- producto de relleno ($1, stock enorme) para armar boletas de un monto exacto
  IF conc.f('relleno_' || v_a) IS NULL THEN
    INSERT INTO conc.fx VALUES ('relleno_' || v_a, conc.nuevo_producto(v_a, 2000000000, 1, '[]', 'CONC-relleno')::text);
  END IF;
  IF conc.f('relleno_' || v_b) IS NULL THEN
    INSERT INTO conc.fx VALUES ('relleno_' || v_b, conc.nuevo_producto(v_b, 2000000000, 1, '[]', 'CONC-relleno')::text);
  END IF;
  IF conc.f('relleno_' || v_c) IS NULL THEN
    INSERT INTO conc.fx VALUES ('relleno_' || v_c, conc.nuevo_producto(v_c, 2000000000, 1, '[]', 'CONC-relleno')::text);
  END IF;

  -- catálogo y clientes de la carga (C8)
  IF (SELECT count(*) FROM public.productos WHERE nombre LIKE 'CONC-P%' AND sucursal_id = v_a) < p_productos THEN
    INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id)
    SELECT 'CONC-P' || lpad(g::text, 4, '0'), 100 + (g % 50), 1000000, 60, v_a
      FROM generate_series(1, p_productos) g
     WHERE NOT EXISTS (SELECT 1 FROM public.productos WHERE nombre = 'CONC-P' || lpad(g::text, 4, '0') AND sucursal_id = v_a);
  END IF;
  IF (SELECT count(*) FROM public.clientes WHERE razon_social LIKE 'CONC-C%' AND sucursal_id = v_a) < p_clientes THEN
    INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    SELECT 'CONC-C' || lpad(g::text, 4, '0'), 'CONC-C' || lpad(g::text, 4, '0'), 'x', v_a
      FROM generate_series(1, p_clientes) g
     WHERE NOT EXISTS (SELECT 1 FROM public.clientes WHERE razon_social = 'CONC-C' || lpad(g::text, 4, '0') AND sucursal_id = v_a);
  END IF;
  RETURN (SELECT jsonb_object_agg(k, v) FROM conc.fx);
END
$$;
-- GO
-- Estado normalizado de un producto: stock y lo que queda en cada lote (por vencimiento).
CREATE OR REPLACE FUNCTION conc.estado_prod(p_prod bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT (SELECT stock FROM public.productos WHERE id = p_prod)::text || ':' ||
         COALESCE((SELECT string_agg(cantidad_restante::text, ',' ORDER BY fecha_vencimiento, id)
                     FROM public.producto_lotes WHERE producto_id = p_prod), '')
$$;
-- GO
-- Lo que tiene que cumplirse siempre, sea cual sea el orden: stock >= 0 y >= lo que
-- queda en lotes, y stock = inicial - lo vendido que sigue vivo (± ajustes).
CREATE OR REPLACE FUNCTION conc.stock_cierra(p_prod bigint, p_inicial int, p_ajuste int DEFAULT 0) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN s.stock < 0 THEN 'stock negativo: ' || s.stock
    WHEN s.stock < COALESCE(l.lotes, 0) THEN 'stock ' || s.stock || ' < lotes ' || l.lotes
    WHEN s.stock <> p_inicial - COALESCE(v.vivo, 0) + p_ajuste
      THEN 'stock ' || s.stock || ' <> ' || p_inicial || ' - vendido vivo ' || COALESCE(v.vivo, 0) || ' + ajuste ' || p_ajuste
    WHEN l.malos > 0 THEN 'lote fuera de rango'
    ELSE NULL END
  FROM (SELECT stock FROM public.productos WHERE id = p_prod) s,
       (SELECT SUM(cantidad_restante) AS lotes,
               COUNT(*) FILTER (WHERE cantidad_restante < 0 OR cantidad_restante > cantidad) AS malos
          FROM public.producto_lotes WHERE producto_id = p_prod) l,
       (SELECT SUM(pi.cantidad) AS vivo
          FROM public.pedido_items pi JOIN public.pedidos pe ON pe.id = pi.pedido_id
         WHERE pi.producto_id = p_prod AND COALESCE(pe.estado, '') NOT IN ('cancelado', 'anulado')) v
$$;
-- GO
-- Multiconjunto de pagos de un cliente (monto / a una boleta o a favor / en la foto
-- de una rendición), sin depender de los ids.
CREATE OR REPLACE FUNCTION conc.estado_pagos(p_cli bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(string_agg(t.x, ',' ORDER BY t.x), '')
    FROM (SELECT round(pg.monto, 2)::text || '/' || CASE WHEN pg.pedido_id IS NULL THEN 'F' ELSE 'P' END || '/' ||
                 CASE WHEN EXISTS (SELECT 1 FROM public.rendicion_pagos_confirmados r WHERE r.pago_id = pg.id) THEN 'f' ELSE '-' END AS x
            FROM public.pagos pg WHERE pg.cliente_id = p_cli) t
$$;
-- GO
-- C1: una boleta de p_total sin pagar.
CREATE OR REPLACE FUNCTION conc.c1_setup(p_total int DEFAULT 80) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
BEGIN
  RETURN jsonb_build_object('admin', v_adm, 'suc', v_suc, 'cli', v_cli, 'total', p_total,
                            'pedido', conc.pedido_de(v_adm, v_suc, v_cli, p_total));
END
$$;
-- GO
-- C2: un cliente con tres boletas (100, 200 y 300) de días distintos.
CREATE OR REPLACE FUNCTION conc.c2_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_p1 bigint; v_p2 bigint; v_p3 bigint;
BEGIN
  v_p1 := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 3);
  v_p2 := conc.pedido_de(v_adm, v_suc, v_cli, 200, conc.hoy() - 2);
  v_p3 := conc.pedido_de(v_adm, v_suc, v_cli, 300, conc.hoy() - 1);
  RETURN jsonb_build_object('admin', v_adm, 'enc', conc.f('enc_a')::uuid, 'tr', conc.f('tr_a1')::uuid, 'suc', v_suc,
                            'cli', v_cli, 'p1', v_p1, 'p2', v_p2, 'p3', v_p3, 'ids', jsonb_build_array(v_p1, v_p2, v_p3));
END
$$;
-- GO
-- C3/C4/C5: n productos con stock p_bolsa y los lotes dados; dos clientes y dos preventistas.
-- p_mismo_cliente = true: las dos ventas son al mismo cliente (cruzan también el saldo).
CREATE OR REPLACE FUNCTION conc.c3_setup(p_n int, p_bolsa int, p_lotes jsonb DEFAULT '[]'::jsonb,
                                         p_mismo_cliente boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_prods jsonb := '[]'::jsonb;
  v_cli1 bigint := conc.nuevo_cliente(v_suc);
  v_cli2 bigint;
  i int;
BEGIN
  v_cli2 := CASE WHEN p_mismo_cliente THEN v_cli1 ELSE conc.nuevo_cliente(v_suc) END;
  FOR i IN 1..p_n LOOP
    v_prods := v_prods || to_jsonb(conc.nuevo_producto(v_suc, p_bolsa, 100, p_lotes));
  END LOOP;
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid,
                            'p1', conc.f('prev_a1')::uuid, 'p2', conc.f('prev_a2')::uuid,
                            'cli1', v_cli1, 'cli2', v_cli2, 'prods', v_prods,
                            'pa', v_prods->0, 'pb', COALESCE(v_prods->1, v_prods->0),
                            'stock0', p_bolsa + (SELECT COALESCE(SUM((x->>'cantidad')::int), 0) FROM jsonb_array_elements(p_lotes) x));
END
$$;
-- GO
-- C4 (cancelar / editar): como c3_setup, más un pedido X de p_cant del producto A (y, si
-- p_dos, del B) tomado por el admin al cliente 1. stock0 es el de ANTES de X.
CREATE OR REPLACE FUNCTION conc.c4_setup(p_bolsa int, p_lotes jsonb, p_cant int, p_dos boolean DEFAULT false,
                                         p_mismo_cliente boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.c3_setup(CASE WHEN p_dos THEN 2 ELSE 1 END, p_bolsa, p_lotes, p_mismo_cliente);
  v_items jsonb;
  v_x bigint;
BEGIN
  v_items := jsonb_build_array(jsonb_build_object('producto_id', (v_c->>'pa')::bigint, 'cantidad', p_cant, 'precio_unitario', 100));
  IF p_dos THEN
    v_items := v_items || jsonb_build_array(jsonb_build_object('producto_id', (v_c->>'pb')::bigint, 'cantidad', p_cant, 'precio_unitario', 100));
  END IF;
  v_x := conc.venta((v_c->>'admin')::uuid, (v_c->>'suc')::bigint, (v_c->>'cli1')::bigint, v_items);
  RETURN v_c || jsonb_build_object('x', v_x, 'items_x', v_items);
END
$$;
-- GO
-- C5: productos con stock y nada vendido, una planilla (uuid nuevo) que cuenta stock_real contra lo que tiene que haber.
CREATE OR REPLACE FUNCTION conc.c5_setup(p_n int, p_stock int, p_real int, p_lotes jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.c3_setup(p_n, p_stock, p_lotes, false);
  v_stock0 int := (v_c->>'stock0')::int;
  v_aj jsonb := '[]'::jsonb;
  v_p jsonb;
BEGIN
  FOR v_p IN SELECT * FROM jsonb_array_elements(v_c->'prods') LOOP
    v_aj := v_aj || jsonb_build_array(jsonb_build_object('producto_id', v_p, 'stock_real', p_real, 'stock_planilla', v_stock0,
      'tiene_que_haber', v_stock0));
  END LOOP;
  RETURN v_c || jsonb_build_object('planilla', gen_random_uuid(), 'ajustes', v_aj, 'diferencia', p_real - v_stock0);
END
$$;
-- GO
-- C6: sucursal B. Boleta de 100 con dos cobros del mismo día (60 + 40), de un día distinto
-- por ronda (creciente, para no chocar con la caja cerrada de la ronda anterior: una rendición
-- confirmada cierra la caja de la sucursal hasta su día y no se reabre). La ventana es de 900
-- días hacia atrás para que entren C6, C6b y C6c, cada una con su tramo (ver escenarios.mjs).
-- Devuelve también p1/p2 (los dos pagos, p1 el más viejo) y un segundo cliente (para C6c).
-- p_tocar: actualiza P1 después de crearlo, para que su versión vigente quede físicamente DESPUÉS de P2 (un
-- UPDATE ... WHERE pedido_id recorre en orden físico, no de id). Es lo que pasa con un pago que ya se editó.
-- p_suf: 'b' (CONC-B, C6 a C6d) o 'c' (CONC-C, las variantes de la repetición final que también confirman rendiciones).
DROP FUNCTION IF EXISTS conc.c6_setup(int, boolean);
-- GO
CREATE OR REPLACE FUNCTION conc.c6_setup(p_ronda int, p_tocar boolean DEFAULT false, p_suf text DEFAULT 'b') RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_' || p_suf)::bigint;
  v_adm uuid := conc.f('admin_' || p_suf)::uuid;
  v_tr uuid := conc.f('tr_' || p_suf)::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_cli2 bigint := conc.nuevo_cliente(v_suc);
  v_fecha date := conc.hoy() - CASE p_suf WHEN 'b' THEN 900 ELSE 1500 END + p_ronda;
  v_ped bigint;
  v_r jsonb;
  v_p1 bigint; v_p2 bigint;
BEGIN
  v_ped := conc.pedido_de(v_adm, v_suc, v_cli, 100, v_fecha);
  v_r := conc.cobro(v_adm, v_suc, v_ped, '[{"monto":60,"forma_pago":"efectivo"},{"monto":40,"forma_pago":"transferencia"}]'::jsonb, v_fecha);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 'c6_setup cobro: %', v_r; END IF;
  SELECT min(id), max(id) INTO v_p1, v_p2 FROM public.pagos WHERE pedido_id = v_ped;
  IF p_tocar THEN UPDATE public.pagos SET notas = trim(COALESCE(notas, '') || ' tocado') WHERE id = v_p1; END IF;
  -- Desde la 504 (#1547 REN-2) confirmar_rendicion rechaza un día sin nada que rendir de ese chofer ("No hay nada que
  -- rendir"): los pagos de arriba son del admin que los cargó (la boleta no tiene chofer), y los de la rendición de tr no
  -- existían. Un cobro de 1 (un crédito de OTRO cliente) de tr ese día le da algo que rendir en cualquier orden, también
  -- cuando la operación (cambiar el cliente, cancelar) llega antes y deja la boleta sin pagos. No toca lo que se mide: los
  -- locks de la foto son los de TODOS los pagos de la sucursal con esa fecha, y el estado se mide sobre `cli`.
  PERFORM conc.t10_credito(v_suc, conc.nuevo_cliente(v_suc, 'CONC-cli-c6'), 1, v_fecha, v_tr);
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'tr', v_tr, 'cli', v_cli, 'cli2', v_cli2, 'pedido', v_ped, 'fecha', v_fecha,
                            'relleno', conc.f('relleno_' || v_suc)::bigint, 'p1', v_p1, 'p2', v_p2);
END
$$;
-- GO
-- C6e (#1359/#1369): un pedazo de pago que se vuelve a partir. Sucursal A, boleta de 100 de tr_a1
-- pagada por un pedazo Y de un crédito R de 140 que cargó admin_a (R queda en 40 a favor). Recortar
-- la boleta a 70 parte a Y: 70 y un pedazo Z de 30 a favor, hijo de Y y no de R. El día de cada
-- ronda es el siguiente al último cerrado de la sucursal, desde hoy - 2000: así se puede repetir
-- sobre la misma base, y la caja de A queda cerrada muy atrás de lo que usan C1–C5, C7 y C8.
CREATE OR REPLACE FUNCTION conc.c6e_setup(p_ronda int) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_tr uuid := conc.f('tr_a1')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_fecha date;
  v_ped bigint;
  v_r bigint;
  v_y bigint;
BEGIN
  SELECT GREATEST(COALESCE(max(fecha), conc.hoy() - 2000), conc.hoy() - 2000) + 1 INTO v_fecha
    FROM public.rendiciones_control
   WHERE sucursal_id = v_suc AND estado IN ('confirmada', 'resuelta');
  IF v_fecha > conc.hoy() - 1500 THEN RAISE EXCEPTION 'c6e_setup: se agotó el tramo de días'; END IF;
  v_ped := conc.pedido_de(v_adm, v_suc, v_cli, 100, v_fecha);
  UPDATE public.pedidos SET transportista_id = v_tr WHERE id = v_ped;
  -- El crédito lo carga tr (antes, el admin): desde #1492 un pago que llega a la boleta desde un crédito sigue siendo de quien
  -- lo cargó, así que con el admin la foto de tr quedaba sin R ni Y (y sin nada que rendir, 504). Con tr, R y Y están en su foto.
  INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, notas)
  VALUES (v_cli, NULL, 140, 'efectivo', v_fecha, v_tr, v_suc, 'conc') RETURNING id INTO v_r;
  PERFORM public.aplicar_credito_cliente(v_cli, v_suc);
  SELECT id INTO v_y FROM public.pagos WHERE pedido_id = v_ped AND pago_origen_id = v_r AND monto = 100;
  IF v_y IS NULL THEN RAISE EXCEPTION 'c6e_setup: el crédito no se partió en 100 para la boleta'; END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'tr', v_tr, 'cli', v_cli, 'pedido', v_ped, 'fecha', v_fecha,
                            'relleno', conc.f('relleno_' || v_suc)::bigint, 'r', v_r, 'y', v_y);
END
$$;
-- GO
-- C7: dos pedidos X e Y de la sucursal A en una ruta [X, Y] de tr_a1, de un día distinto por ronda.
CREATE OR REPLACE FUNCTION conc.c7_setup(p_ronda int, p_fecha_base int DEFAULT 0) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_tr uuid := conc.f('tr_a1')::uuid;
  v_x bigint; v_y bigint;
  v_fecha date := conc.hoy() - 1 - p_fecha_base - p_ronda;
  v_rec bigint;
BEGIN
  v_x := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  v_y := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  PERFORM conc.como(v_enc, v_suc);
  v_rec := public.aplicar_orden_ruta(v_tr, jsonb_build_array(
             jsonb_build_object('pedido_id', v_x, 'orden_entrega', 1),
             jsonb_build_object('pedido_id', v_y, 'orden_entrega', 2)), NULL, NULL, NULL, v_fecha);
  RESET ROLE;
  RETURN jsonb_build_object('suc', v_suc, 'enc', v_enc, 'enc2', conc.f('admin_a2')::uuid, 'tr', v_tr, 'x', v_x, 'y', v_y,
                            'fecha', v_fecha, 'recorrido', v_rec);
END
$$;
-- GO
-- C7g (tarjeta 2, #1375/#1397): dos recorridos de dos pedidos cada uno, para cruzar dos marcar_entregas_masivo SIN pedidos en común.
-- Cada recorrido tiene un pedido de cada masiva, en orden cruzado (a,d) y (b,c).
CREATE OR REPLACE FUNCTION conc.c7g_setup(p_ronda int, p_fecha_base int) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_t1 uuid := conc.f('tr_a1')::uuid;
  v_t2 uuid := conc.f('tr_a2')::uuid;
  v_fecha date := conc.hoy() - 1 - p_fecha_base - p_ronda;
  a bigint; b bigint; c bigint; d bigint; r1 bigint; r2 bigint;
BEGIN
  a := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  b := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  c := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  d := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  PERFORM conc.como(v_enc, v_suc);
  r1 := public.aplicar_orden_ruta(v_t1, jsonb_build_array(jsonb_build_object('pedido_id', a, 'orden_entrega', 1), jsonb_build_object('pedido_id', d, 'orden_entrega', 2)), NULL, NULL, NULL, v_fecha);
  r2 := public.aplicar_orden_ruta(v_t2, jsonb_build_array(jsonb_build_object('pedido_id', b, 'orden_entrega', 1), jsonb_build_object('pedido_id', c, 'orden_entrega', 2)), NULL, NULL, NULL, v_fecha);
  RESET ROLE;
  RETURN jsonb_build_object('suc', v_suc, 'enc', v_enc, 'enc2', conc.f('admin_a2')::uuid, 'tr1', v_t1, 'tr2', v_t2,
                            'a', a, 'b', b, 'c', c, 'd', d, 'r1', r1, 'r2', r2);
END
$$;
-- GO
-- C10 (regalos, #1326): A dispara una promo "compra 10, lleva 2" cuyo regalo es B; C y D son los sustitutos. Los ids
-- quedan A < C < D < B: el original (B) es MAYOR que los sustitutos, el caso que antes se bloqueaba al revés. X = 10 de
-- A + 2 de regalo de B; `item` es la línea del regalo.
CREATE OR REPLACE FUNCTION conc.c10_setup(p_bolsa int DEFAULT 20) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli1 bigint := conc.nuevo_cliente(v_suc);
  v_a bigint; v_b bigint; v_c bigint; v_d bigint;
  v_promo bigint; v_x bigint; v_item bigint;
BEGIN
  v_a := conc.nuevo_producto(v_suc, p_bolsa * 3, 100, '[]', 'CONC-regalo-A');
  v_c := conc.nuevo_producto(v_suc, p_bolsa, 100, '[]', 'CONC-regalo-C');
  v_d := conc.nuevo_producto(v_suc, p_bolsa, 100, '[]', 'CONC-regalo-D');
  v_b := conc.nuevo_producto(v_suc, p_bolsa, 100, '[]', 'CONC-regalo-B');
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id, ajuste_automatico)
  VALUES ('CONC regalo', 'bonificacion', conc.hoy() - 1, v_suc, true, v_b, false) RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc);
  v_x := conc.venta(v_adm, v_suc, v_cli1, jsonb_build_array(
           jsonb_build_object('producto_id', v_a, 'cantidad', 10, 'precio_unitario', 100),
           jsonb_build_object('producto_id', v_b, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo)));
  SELECT id INTO v_item FROM public.pedido_items WHERE pedido_id = v_x AND producto_id = v_b AND COALESCE(es_bonificacion, false);
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'p2', conc.f('prev_a2')::uuid, 'cli1', v_cli1,
                            'pa', v_a, 'pc', v_c, 'pd', v_d, 'pb', v_b, 'promo', v_promo, 'x', v_x, 'item', v_item);
END
$$;
-- GO
-- C9 (#1342): dos pedidos X e Y sin entregar de un chofer, y el día de su rendición. Cada ronda arma su PROPIA sucursal
-- (con sus admin, encargado, chofer y producto de relleno) y usa el día de ayer. Antes las rondas usaban días distintos de
-- la sucursal A, hasta 3000 hacia atrás: una rendición confirmada cierra la caja de su sucursal hasta ese día y no se
-- reabre, así que cada ronda tenía que caer después de la anterior. Desde la 505 (#1597) una entrega no puede ser anterior
-- a 60 días para el admin ni a 7 para el encargado o el chofer, así que ese tramo ya no existe, y la sucursal propia le da a
-- cada ronda la caja abierta que necesita (la variante con cobro paga con la fecha de la rendición). `p_ronda` y `p_base`
-- quedan en la firma (el guion los pasa) y ya no se usan.
-- Desde la 504 (#1547 REN-2) confirmar_rendicion rechaza un día sin nada que rendir de ese chofer, y la confirmación que
-- llega antes que la entrega no ve ninguna: un cobro de 1 (un crédito de otro cliente) de tr ese día le da algo que rendir.
CREATE OR REPLACE FUNCTION conc.c9_setup(p_ronda int, p_base int) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_tag text := replace(gen_random_uuid()::text, '-', '');
  v_suc bigint;
  v_adm uuid; v_adm2 uuid; v_enc uuid; v_tr uuid;
  v_prod bigint;
  v_fecha date := conc.hoy() - 1;
  v_items jsonb;
  v_x bigint; v_y bigint;
BEGIN
  INSERT INTO public.sucursales (nombre, activa) VALUES ('CONC-c9-' || v_tag, true) RETURNING id INTO v_suc;
  v_adm := conc.alta_usuario('c9-adm-' || v_tag || '@conc.test', 'admin', v_suc);
  v_adm2 := conc.alta_usuario('c9-adm2-' || v_tag || '@conc.test', 'admin', v_suc);
  v_enc := conc.alta_usuario('c9-enc-' || v_tag || '@conc.test', 'encargado', v_suc);
  v_tr := conc.alta_usuario('c9-tr-' || v_tag || '@conc.test', 'transportista', v_suc);
  v_prod := conc.nuevo_producto(v_suc, 1000, 1, '[]', 'CONC-relleno');
  v_items := jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 50, 'precio_unitario', 1));
  v_x := conc.venta(v_adm, v_suc, conc.nuevo_cliente(v_suc), v_items, v_fecha);
  v_y := conc.venta(v_adm, v_suc, conc.nuevo_cliente(v_suc), v_items, v_fecha);
  PERFORM conc.t10_credito(v_suc, conc.nuevo_cliente(v_suc, 'CONC-cli-c9'), 1, v_fecha, v_tr);
  RETURN jsonb_build_object('suc', v_suc, 'adm', v_adm, 'adm2', v_adm2, 'enc', v_enc,
                            'tr', v_tr, 'x', v_x, 'y', v_y, 'fecha', v_fecha);
END
$$;
-- GO
-- C12 (#1398): una promo en la que el regalo no mueve stock (modo B), con auto-ajuste: cada 2 de regalo cierra un
-- bloque y baja 1 del CONTENEDOR (promociones.ajuste_producto_id). A es el producto que se compra y S el sabor del
-- regalo. Los ids, según p_modo:
--   'menor'  C < A < S: el contenedor es menor que lo que bloquea la venta antes de llegar al motor de promos.
--   'mayor'  A < S < C: el contenedor es el mayor de todos.
--   'sabor'  C = S: el contenedor es el sabor, que es lo único que hay hoy en prod.
-- X (si p_con_x): 10 de A + 2 de regalo, tomado por el admin al cliente 1 (cierra un bloque: C queda en 19).
-- p_limite: limite_usos de la promo (NULL, sin límite). p_bot: deja además una confirmación del bot de prev_a2 para el
-- cliente 2 con la misma venta (10 de A + 2 de regalo), lista para crear_pedido_completo_bot.
CREATE OR REPLACE FUNCTION conc.c12_setup(p_modo text DEFAULT 'menor', p_limite int DEFAULT NULL,
                                          p_con_x boolean DEFAULT true, p_bot boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_p2 uuid := conc.f('prev_a2')::uuid;
  v_cli1 bigint := conc.nuevo_cliente(v_suc);
  v_cli2 bigint := conc.nuevo_cliente(v_suc);
  v_a bigint; v_s bigint; v_c bigint;
  v_promo bigint; v_x bigint; v_conf uuid;
  v_items jsonb;
BEGIN
  IF p_modo = 'menor' THEN
    v_c := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12-contenedor');
    v_a := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-c12-A');
    v_s := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12-sabor');
  ELSIF p_modo = 'mayor' THEN
    v_a := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-c12-A');
    v_s := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12-sabor');
    v_c := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12-contenedor');
  ELSIF p_modo = 'sabor' THEN
    v_a := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-c12-A');
    v_s := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12-sabor');
    v_c := v_s;
  ELSE
    RAISE EXCEPTION 'c12_setup: modo % desconocido', p_modo;
  END IF;
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                  ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque, limite_usos)
  VALUES ('CONC c12', 'bonificacion', conc.hoy() - 1, v_suc, false, v_s, true, v_c, 2, 1, p_limite)
  RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc);
  v_items := jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 10, 'precio_unitario', 100),
    jsonb_build_object('producto_id', v_s, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo));
  IF p_con_x THEN
    v_x := conc.venta(v_adm, v_suc, v_cli1, v_items);
  END IF;
  IF p_bot THEN
    INSERT INTO public.bot_pedidos_pendientes (id, perfil_id, sucursal_id, cliente_id, items, total, forma_pago, notas,
                                               consumido, expires_at, cargo_mostrado)
    VALUES (gen_random_uuid(), v_p2, v_suc, v_cli2, v_items, 1000, 'efectivo', 'conc', false, now() + interval '10 minutes',
            public.pedido_cargo_envio(1000, v_suc))
    RETURNING id INTO v_conf;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'p1', conc.f('prev_a1')::uuid, 'p2', v_p2,
                            'cli1', v_cli1, 'cli2', v_cli2, 'pa', v_a, 'ps', v_s, 'pc', v_c, 'promo', v_promo,
                            'x', v_x, 'conf', v_conf, 'c0', 20, 'limite', p_limite);
END
$$;
-- GO
-- C12m a C12o (#1442): una promo común (el regalo mueve stock, sin auto-ajuste) a la que se le cambia el tipo mientras una
-- venta se carga. A se compra y S es el regalo (stock 20). No hay X: la venta es el primer regalo de la promo, así que el
-- sello de la línea sale de la promo y la foto se toma en ese INSERT.
CREATE OR REPLACE FUNCTION conc.c12m_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-c12m-A');
  v_s bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-c12m-sabor');
  v_promo bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id, ajuste_automatico)
  VALUES ('CONC c12m', 'bonificacion', conc.hoy() - 1, v_suc, true, v_s, false) RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc);
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'p2', conc.f('prev_a2')::uuid,
                            'cli2', conc.nuevo_cliente(v_suc), 'pa', v_a, 'ps', v_s, 'promo', v_promo);
END
$$;
-- GO
-- C12k (#1398): dos promos comunes (el regalo mueve stock, sin auto-ajuste) y dos ventas de admin sin ningún producto en
-- común: la 1 lleva el regalo de P1 y después el de P2; la 2, al revés. Lo único que comparten son las dos filas de
-- promociones, que aplicar_uso_promo_acumulador bloquea en el orden de las líneas del JSON. P1 < P2.
CREATE OR REPLACE FUNCTION conc.c12k_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_p1 bigint; v_p2 bigint;
  v_a1 bigint; v_b1 bigint; v_a2 bigint; v_b2 bigint;
  v_r1a bigint; v_r1b bigint; v_r2a bigint; v_r2b bigint;
BEGIN
  v_a1 := conc.nuevo_producto(v_suc, 50); v_b1 := conc.nuevo_producto(v_suc, 50);
  v_a2 := conc.nuevo_producto(v_suc, 50); v_b2 := conc.nuevo_producto(v_suc, 50);
  v_r1a := conc.nuevo_producto(v_suc, 20); v_r1b := conc.nuevo_producto(v_suc, 20);
  v_r2a := conc.nuevo_producto(v_suc, 20); v_r2b := conc.nuevo_producto(v_suc, 20);
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id, ajuste_automatico)
  VALUES ('CONC c12k uno', 'bonificacion', conc.hoy() - 1, v_suc, true, v_r1a, false) RETURNING id INTO v_p1;
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id, ajuste_automatico)
  VALUES ('CONC c12k dos', 'bonificacion', conc.hoy() - 1, v_suc, true, v_r2a, false) RETURNING id INTO v_p2;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_p1, 'cantidad_compra', 10, v_suc), (v_p1, 'cantidad_bonificacion', 2, v_suc),
         (v_p2, 'cantidad_compra', 10, v_suc), (v_p2, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id)
  VALUES (v_p1, v_a1, v_suc), (v_p1, v_b1, v_suc), (v_p2, v_a2, v_suc), (v_p2, v_b2, v_suc);
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'admin2', conc.f('admin_a2')::uuid,
                            'cli1', conc.nuevo_cliente(v_suc), 'cli2', conc.nuevo_cliente(v_suc),
                            'promo1', v_p1, 'promo2', v_p2, 'a1', v_a1, 'b1', v_b1, 'a2', v_a2, 'b2', v_b2,
                            'r1a', v_r1a, 'r1b', v_r1b, 'r2a', v_r2a, 'r2b', v_r2b);
END
$$;
-- GO
-- ===== T10 (#1439, #1424, plan #1378 tarjeta 10): cobros, créditos y stock contra el orden global de locks =====
-- Sucursal A (el origen de T10l es B). Las variantes que confirman rendiciones usan el tramo de días de 5000 a 4602
-- hacia atrás de hoy y lo eligen solas: cada setup toma el siguiente día del contador `t10_dia` (o el siguiente al
-- último cerrado de A, si es mayor), haya cerrado o no la ronda anterior. Las rutas usan choferes nuevos en cada
-- ronda y un día fijo del tramo (hoy - 4601), así que no gastan días. Correr `t10` antes que C6e y C9, o sobre una
-- base nueva: esas cierran la caja de A hasta hoy - 1500.

-- Un crédito (pago a cuenta sin boleta), como lo deja el FIFO cuando sobra plata.
CREATE OR REPLACE FUNCTION conc.t10_credito(p_suc bigint, p_cli bigint, p_monto numeric, p_fecha date, p_uid uuid) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, notas, a_cuenta)
  VALUES (p_cli, NULL, p_monto, 'efectivo', p_fecha, p_uid, p_suc, 'conc [saldo a favor]', true)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
-- GO
-- aceptar_movimiento_sucursal se traga los errores (EXCEPTION WHEN OTHERS) y devuelve
-- success:false. Esto lo vuelve a levantar, con 40P01 si fue un deadlock, para que el arnés lo cuente.
CREATE OR REPLACE FUNCTION conc.t10_exigir(r jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE((r->>'success')::boolean, false) THEN
    RAISE EXCEPTION '%', r->>'error'
      USING ERRCODE = CASE WHEN r->>'error' LIKE 'deadlock detected%' THEN '40P01' ELSE 'P0001' END;
  END IF;
  RETURN r;
END
$$;
-- GO
GRANT USAGE ON SCHEMA conc TO authenticated;
-- GO
-- Ola 3 (#1730): el cierre de una rendición lleva el efectivo contado. Los escenarios cierran con lo que
-- queda a entregar (confirmada): el JSON del cierre, armado como el server lo pide.
CREATE OR REPLACE FUNCTION conc.cierre_contado(p_suc bigint, p_tr uuid, p_fecha date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('efectivo_contado', public._rendicion_efectivo_a_entregar(p_suc, p_tr, p_fecha));
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.cierre_contado(bigint, uuid, date) TO authenticated;
-- GO
GRANT EXECUTE ON FUNCTION conc.t10_exigir(jsonb) TO authenticated;
-- GO
-- El siguiente día del tramo de las variantes que confirman rendiciones (ver arriba). p_n: cuántos días consecutivos.
CREATE OR REPLACE FUNCTION conc.t10_dia(p_n int DEFAULT 1) RETURNS date LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_d date;
BEGIN
  SELECT GREATEST(COALESCE((SELECT max(fecha) FROM public.rendiciones_control
                             WHERE sucursal_id = v_suc AND estado IN ('confirmada', 'resuelta')), conc.hoy() - 5000),
                  COALESCE(conc.f('t10_dia')::date, conc.hoy() - 5000),
                  conc.hoy() - 5000) + 1
    INTO v_d;
  IF v_d + p_n - 1 > conc.hoy() - 4602 THEN
    RAISE EXCEPTION 't10_dia: se agotó el tramo de días (5000 a 4602 hacia atrás); reconstruir la base';
  END IF;
  INSERT INTO conc.fx VALUES ('t10_dia', (v_d + p_n - 1)::text) ON CONFLICT (k) DO UPDATE SET v = excluded.v;
  RETURN v_d;
END
$$;
-- GO
-- T10a/T10b: un cliente con un crédito C de 30 (de hoy) y una boleta X de 100 (de ayer) sin cobrar. Con p_con_y,
-- además una boleta Y de 100 de anteayer, la que el crédito paga primero (por fecha).
CREATE OR REPLACE FUNCTION conc.t10_credito_setup(p_con_y boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_x bigint; v_y bigint;
BEGIN
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 1);
  IF p_con_y THEN v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2); END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'cli', v_cli, 'x', v_x, 'y', v_y,
                            'c', conc.t10_credito(v_suc, v_cli, 30, conc.hoy(), v_adm),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- T10c/T10d: una boleta X de 100 cobrada hoy en dos pagos, P1 de 60 en efectivo y P2 de 40 por transferencia.
CREATE OR REPLACE FUNCTION conc.t10_cobrado_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_ped bigint;
  v_r jsonb;
  v_p1 bigint; v_p2 bigint;
BEGIN
  v_ped := conc.pedido_de(v_adm, v_suc, v_cli, 100);
  v_r := conc.cobro(v_adm, v_suc, v_ped, '[{"monto":60,"forma_pago":"efectivo"},{"monto":40,"forma_pago":"transferencia"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't10_cobrado_setup cobro: %', v_r; END IF;
  SELECT min(id), max(id) INTO v_p1, v_p2 FROM public.pagos WHERE pedido_id = v_ped;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'cli', v_cli, 'pedido', v_ped, 'p1', v_p1, 'p2', v_p2);
END
$$;
-- GO
-- T10e/T10g: cuatro boletas de 50 del día hoy - 4601 (a < b < c < d), b y d del mismo cliente, en dos rutas de dos
-- choferes nuevos: r1 = [a, d] y r2 = [b, c] (r1 < r2). Cobrar [b, d] por fecha e id toma r2 y después r1; entregar
-- [a, c] toma r1 y después r2 (la 439).
CREATE OR REPLACE FUNCTION conc.t10_rutas_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_fecha date := conc.hoy() - 4601;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_t1 uuid := conc.alta_usuario('t10-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
  v_t2 uuid := conc.alta_usuario('t10-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
  a bigint; b bigint; c bigint; d bigint; r1 bigint; r2 bigint;
BEGIN
  a := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  b := conc.pedido_de(v_adm, v_suc, v_cli, 50, v_fecha);
  c := conc.pedido_de(v_adm, v_suc, conc.nuevo_cliente(v_suc), 50, v_fecha);
  d := conc.pedido_de(v_adm, v_suc, v_cli, 50, v_fecha);
  PERFORM conc.como(v_enc, v_suc);
  r1 := public.aplicar_orden_ruta(v_t1, jsonb_build_array(jsonb_build_object('pedido_id', a, 'orden_entrega', 1), jsonb_build_object('pedido_id', d, 'orden_entrega', 2)), NULL, NULL, NULL, v_fecha);
  r2 := public.aplicar_orden_ruta(v_t2, jsonb_build_array(jsonb_build_object('pedido_id', b, 'orden_entrega', 1), jsonb_build_object('pedido_id', c, 'orden_entrega', 2)), NULL, NULL, NULL, v_fecha);
  RESET ROLE;
  -- aplicar_orden_ruta reescribió las boletas en el orden de las rutas (d antes que b). En prod la masiva las recorre
  -- por el índice (por id); en esta base chica, por orden físico. Tocar d la deja físicamente detrás de b.
  UPDATE public.pedidos SET notas = 'conc t10' WHERE id = d;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'enc', v_enc, 'enc2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'tr1', v_t1, 'tr2', v_t2, 'a', a, 'b', b, 'c', c, 'd', d, 'r1', r1, 'r2', r2);
END
$$;
-- GO
-- T10f: un cliente con dos boletas de 50: X de ayer (creada primero, id menor) e Y de anteayer (id mayor). El FIFO las
-- toma por fecha (Y, X); una masiva, por id (X, Y).
CREATE OR REPLACE FUNCTION conc.t10_fifo_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_x bigint; v_y bigint;
BEGIN
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 50, conc.hoy() - 1);
  v_y := conc.pedido_de(v_adm, v_suc, v_cli, 50, conc.hoy() - 2);
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'enc', conc.f('enc_a')::uuid, 'cli', v_cli, 'x', v_x, 'y', v_y);
END
$$;
-- GO
-- T10h/T10i/T10j: contra la foto de la rendición del día D (tr_a1), que bloquea por id los pagos de A de ese día.
--   'eliminar': una boleta X de 100 de D cobrada ese día en P1 (60) y P2 (40). P1 se edita tocando una columna con
--               índice (created_at): su versión nueva queda físicamente detrás de P2 y la FK de pagos la recorre
--               después. Eso no está garantizado: si la página de P2 está llena, la versión nueva va a otra, que
--               puede quedar antes (pasó en 1 de 20 rondas el 12/11, #1565). Por eso el armado es un intento
--               (`t10_foto_intento`) que `t10_foto_setup` repite: el intento fallido se deshace entero, día incluido.
--   'anular':   una NC de 50 sobre una boleta de D, con dos créditos sin imputar de ese día (P1 30, P2 20), P1 editado igual.
--   'aplicar':  una boleta X de 100 de D sin cobrar y dos créditos de tr_a1: P1 (30) del día D y P2 (20) del día D - 1,
--               cargado DESPUÉS de cerrar la rendición de D - 1 de tr_a1 (#1328: cae en D). P1 < P2 por id, pero
--               aplicar_credito_cliente los recorría por fecha: P2, P1.
CREATE OR REPLACE FUNCTION conc.t10_foto_intento(p_tipo text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_tr uuid := conc.f('tr_a1')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_d date;
  v_ped bigint;
  v_nc bigint;
  v_r jsonb;
  v_p1 bigint; v_p2 bigint;
BEGIN
  IF p_tipo = 'aplicar' THEN
    v_d := conc.t10_dia(2) + 1;
  ELSE
    v_d := conc.t10_dia(1);
  END IF;
  v_ped := conc.pedido_de(v_adm, v_suc, v_cli, 100, v_d);

  IF p_tipo = 'eliminar' THEN
    v_r := conc.cobro(v_adm, v_suc, v_ped, '[{"monto":60,"forma_pago":"efectivo"},{"monto":40,"forma_pago":"transferencia"}]'::jsonb, v_d);
    IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't10_foto_setup cobro: %', v_r; END IF;
    SELECT min(id), max(id) INTO v_p1, v_p2 FROM public.pagos WHERE pedido_id = v_ped;
  ELSIF p_tipo = 'anular' THEN
    INSERT INTO public.notas_credito_venta (sucursal_id, cliente_id, pedido_id, fecha, motivo, total, neto, iva, usuario_id)
    VALUES (v_suc, v_cli, v_ped, v_d, 'otro', 50, 50, 0, v_adm) RETURNING id INTO v_nc;
    INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, notas, nota_credito_id)
    VALUES (v_cli, NULL, 30, 'nota_credito', v_d, v_adm, v_suc, 'conc NC', v_nc) RETURNING id INTO v_p1;
    INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, notas, nota_credito_id)
    VALUES (v_cli, NULL, 20, 'nota_credito', v_d, v_adm, v_suc, 'conc NC', v_nc) RETURNING id INTO v_p2;
  ELSIF p_tipo = 'aplicar' THEN
    v_p1 := conc.t10_credito(v_suc, v_cli, 30, v_d, v_tr);
    -- Desde la 504 confirmar_rendicion rechaza un día sin entregas, cobros ni gastos del chofer ("No hay nada que
    -- rendir"): el de D - 1 lleva un cobro (un crédito de 1) de OTRO cliente, para no tocar lo que el FIFO aplica.
    PERFORM conc.t10_credito(v_suc, conc.nuevo_cliente(v_suc, 'CONC-cli-t10j'), 1, v_d - 1, v_tr);
    PERFORM conc.como(v_adm, v_suc);
    v_r := public.confirmar_rendicion(v_d - 1, v_tr, 'confirmada', conc.cierre_contado(v_suc, v_tr, v_d - 1), 'conc');
    RESET ROLE;
    PERFORM set_config('app.reimputacion_pagos', 'on', true);
    v_p2 := conc.t10_credito(v_suc, v_cli, 20, v_d - 1, v_tr);
    PERFORM set_config('app.reimputacion_pagos', 'off', true);
    IF NOT EXISTS (SELECT 1 FROM public._rendicion_pagos(v_suc, v_d, v_d, NULL) v WHERE v.pago_id = v_p2) THEN
      RAISE EXCEPTION 't10_foto_setup: el crédito de D - 1 no cae en D (#1328); confirmar_rendicion dio %', v_r;
    END IF;
  ELSE
    RAISE EXCEPTION 't10_foto_setup: tipo %', p_tipo;
  END IF;

  IF p_tipo IN ('eliminar', 'anular') THEN
    UPDATE public.pagos SET created_at = created_at - interval '1 second', notas = trim(COALESCE(notas, '') || ' tocado')
     WHERE id = v_p1;
    IF (SELECT ctid FROM public.pagos WHERE id = v_p1) < (SELECT ctid FROM public.pagos WHERE id = v_p2) THEN
      RAISE EXCEPTION 't10_foto_intento: la versión nueva de P1 quedó antes que P2' USING ERRCODE = 'CONC1';
    END IF;
  END IF;

  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'tr', v_tr, 'cli', v_cli, 'pedido', v_ped, 'nc', v_nc,
                            'fecha', v_d, 'p1', v_p1, 'p2', v_p2);
END
$$;
-- GO
-- El armado de T10h/T10i/T10j, repetido mientras P1 quede antes que P2 (`CONC1`). El bloque con EXCEPTION es un
-- savepoint: lo que hizo el intento fallido (cliente, boleta, pagos y el día de `t10_dia`) se deshace, y el
-- siguiente arranca igual. Las filas deshechas siguen ocupando su lugar en la página, así que el intento nuevo cae
-- en otro lado. Cualquier otro error del intento sale tal cual.
CREATE OR REPLACE FUNCTION conc.t10_foto_setup(p_tipo text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  FOR v_i IN 1..8 LOOP
    BEGIN
      RETURN conc.t10_foto_intento(p_tipo);
    EXCEPTION WHEN SQLSTATE 'CONC1' THEN
      NULL;
    END;
  END LOOP;
  RAISE EXCEPTION 't10_foto_setup: la versión nueva de P1 quedó antes que P2 en 8 intentos seguidos';
END
$$;
-- GO
-- T10l: un envío de B a A de dos productos (oA < oB, 2 de cada uno, sin descontar en el origen), que la resolución
-- empareja al revés con los de A: oA → dY y oB → dX (dX < dY). El bucle de aceptar_movimiento_sucursal va por el
-- producto de origen, así que tomaba dY antes que dX; una venta en A los toma por id.
CREATE OR REPLACE FUNCTION conc.t10_mov_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_a bigint := conc.f('suc_a')::bigint;
  v_b bigint := conc.f('suc_b')::bigint;
  v_dx bigint; v_dy bigint; v_oa bigint; v_ob bigint;
  v_mov bigint; v_i1 bigint; v_i2 bigint;
BEGIN
  v_dx := conc.nuevo_producto(v_a, 10, 100, '[]', 'CONC-t10-dX');
  v_dy := conc.nuevo_producto(v_a, 10, 100, '[]', 'CONC-t10-dY');
  v_oa := conc.nuevo_producto(v_b, 10, 100, '[]', 'CONC-t10-oA');
  v_ob := conc.nuevo_producto(v_b, 10, 100, '[]', 'CONC-t10-oB');
  INSERT INTO public.movimientos_sucursal (sucursal_origen_id, sucursal_destino_id, estado, creado_por, stock_descontado, notas)
  VALUES (v_b, v_a, 'pendiente', conc.f('admin_b')::uuid, false, 'conc') RETURNING id INTO v_mov;
  INSERT INTO public.movimiento_sucursal_items (movimiento_id, producto_origen_id, cantidad, origen_nombre, origen_costo_promedio)
  VALUES (v_mov, v_oa, 2, 'CONC-t10-oA', 60) RETURNING id INTO v_i1;
  INSERT INTO public.movimiento_sucursal_items (movimiento_id, producto_origen_id, cantidad, origen_nombre, origen_costo_promedio)
  VALUES (v_mov, v_ob, 2, 'CONC-t10-oB', 60) RETURNING id INTO v_i2;
  RETURN jsonb_build_object('suc', v_a, 'admin', conc.f('admin_a')::uuid, 'p1', conc.f('prev_a1')::uuid,
                            'cli1', conc.nuevo_cliente(v_a), 'dx', v_dx, 'dy', v_dy, 'oa', v_oa, 'ob', v_ob, 'mov', v_mov,
                            'res', jsonb_build_array(
                              jsonb_build_object('item_id', v_i1, 'accion', 'match_existente', 'producto_destino_id', v_dy),
                              jsonb_build_object('item_id', v_i2, 'accion', 'match_existente', 'producto_destino_id', v_dx)));
END
$$;
-- GO
-- ===== T13 (#1446, plan #1378 tarjeta 13): la edición que cambia el total contra un camino que toma otra boleta =====
-- Sucursal A. Ninguna variante confirma rendiciones: no gastan días (el tramo 5401 a 5800 queda reservado).
-- Un cliente con dos boletas de 100: X de ayer (creada primero, id menor) e Y de anteayer (id mayor), la que un
-- crédito paga primero (por fecha), y un crédito C de p_credito (de hoy). Con p_x_cobrada, X cobrada entera hoy con
-- un cobro de boleta (no a cuenta): bajarle el total lo recorta. Con p_y_menor, Y se crea primero (id menor que X):
-- el FIFO, que toma las boletas por id (454), toma Y y después X. Devuelve también la línea de X (para la salvedad).
CREATE OR REPLACE FUNCTION conc.t13_setup(p_x_cobrada boolean DEFAULT false, p_credito numeric DEFAULT 30,
                                          p_y_menor boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_x bigint; v_y bigint;
  v_r jsonb;
BEGIN
  IF p_y_menor THEN v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2); END IF;
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 1);
  IF NOT p_y_menor THEN v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2); END IF;
  IF p_x_cobrada THEN
    v_r := conc.cobro(v_adm, v_suc, v_x, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
    IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't13_setup cobro: %', v_r; END IF;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'cli', v_cli, 'x', v_x, 'y', v_y,
                            'xi', (SELECT min(id) FROM public.pedido_items WHERE pedido_id = v_x),
                            'c', conc.t10_credito(v_suc, v_cli, p_credito, conc.hoy(), v_adm),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- Una boleta que ya salió: desde D23 (#1595 b5) registrar_salvedad rechaza un pedido pendiente o en preparación
-- (`pedido_sin_salir`). Se la deja entregada con retiro en el depósito (como t14_setup con p_entregado), sin pasar por
-- una ruta: ni gasta días ni arma rendiciones. Se llama como postgres, en el setup, después de los cobros.
CREATE OR REPLACE FUNCTION conc.sacar_a_reparto(p_ped bigint) RETURNS void LANGUAGE sql AS $$
  UPDATE public.pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = now() WHERE id = p_ped
$$;
-- GO
-- t13_setup con X entregada (T13d y T13j, que registran una salvedad sobre X).
CREATE OR REPLACE FUNCTION conc.t13_salvedad_setup(p_x_cobrada boolean DEFAULT false, p_credito numeric DEFAULT 30,
                                                   p_y_menor boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t13_setup(p_x_cobrada, p_credito, p_y_menor);
BEGIN
  PERFORM conc.sacar_a_reparto((v_c->>'x')::bigint);
  RETURN v_c;
END
$$;
-- GO
-- '' si las boletas y el saldo del cliente cierran: ninguna boleta pagada de más, monto_pagado = sus pagos, y
-- clientes.saldo_cuenta = Σ (total − monto_pagado) − Σ créditos. Si no, el detalle.
CREATE OR REPLACE FUNCTION conc.t13_cierra(p_cli bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws(' ',
           CASE WHEN b.malas > 0 THEN 'boletas mal=' || b.malas END,
           CASE WHEN c.saldo_cuenta <> b.deuda - f.favor THEN format('saldo_cuenta=%s esperado=%s', c.saldo_cuenta, b.deuda - f.favor) END)
    FROM public.clientes c,
         -- Un vale blanco tiene monto_pagado = total y ningún pago, por diseño (317/318).
         LATERAL (SELECT count(*) FILTER (WHERE p.monto_pagado > p.total
                                            OR (p.tipo_factura IS DISTINCT FROM 'VB'
                                                AND p.monto_pagado <> COALESCE((SELECT sum(monto) FROM public.pagos WHERE pedido_id = p.id), 0))) AS malas,
                         COALESCE(sum(p.total - COALESCE(p.monto_pagado, 0)) FILTER (WHERE p.estado NOT IN ('cancelado', 'anulado')), 0) AS deuda
                    FROM public.pedidos p WHERE p.cliente_id = p_cli) b,
         LATERAL (SELECT COALESCE(sum(monto), 0) AS favor FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL) f
   WHERE c.id = p_cli
$$;
-- GO
-- T13k/T13l: lo mismo que t13_setup, con el cliente habilitado para vale blanco: pasar X a VB le cambia el total (a
-- costo) por cambiar_tipo_factura_pedido.
DROP FUNCTION IF EXISTS conc.t13_vb_setup();
-- GO
CREATE OR REPLACE FUNCTION conc.t13_vb_setup(p_y_menor boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t13_setup(false, 30, p_y_menor);
BEGIN
  UPDATE public.clientes SET tipo_factura_default = 'VB' WHERE id = (v_c->>'cli')::bigint;
  RETURN v_c;
END
$$;
-- GO
-- T13m: lo de t13_setup, más una boleta W del mismo cliente (de ayer, después de X: el crédito no la alcanza) en una
-- ruta R con Y, de un chofer nuevo y del día hoy - 5401 (no gasta días: no confirma rendiciones). Cobrar W toma W, R
-- y después el cliente; la edición de X llega a R por los recorridos de Y.
CREATE OR REPLACE FUNCTION conc.t13_ruta_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t13_setup(false, 30, false);
  v_suc bigint := (v_c->>'suc')::bigint;
  v_adm uuid := (v_c->>'admin')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_t uuid := conc.alta_usuario('t13-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
  v_w bigint := conc.pedido_de(v_adm, v_suc, (v_c->>'cli')::bigint, 100, conc.hoy() - 1);
  v_r bigint;
BEGIN
  PERFORM conc.como(v_enc, v_suc);
  v_r := public.aplicar_orden_ruta(v_t, jsonb_build_array(jsonb_build_object('pedido_id', (v_c->>'y')::bigint, 'orden_entrega', 1),
                                                          jsonb_build_object('pedido_id', v_w, 'orden_entrega', 2)),
                                   NULL, NULL, NULL, conc.hoy() - 5401);
  RESET ROLE;
  RETURN v_c || jsonb_build_object('w', v_w, 'r', v_r);
END
$$;
-- GO
-- ===== T14 (#1460, plan #1378 tarjeta 14): stock y promos contra el orden global de locks =====
-- Productos (con sus contenedores) por id, y las promos después, por id. Sucursal A. No confirman rendiciones ni gastan
-- días: todo es de hoy.

-- C2 y C5: una promo con auto-ajuste cuyo contenedor C es el menor de todos (C < A < B < S). Se compra A o B (10 dan
-- 2 de regalo S, que no mueve stock) y cada 2 de regalo sale 1 de C. X es una venta de A con su regalo, a cli1. La
-- barra queda en `p_barra`: lo que pide ajustar_stock_promocion_completo, o un cambio de factor que cierre un bloque.
-- p_entregado (H5 de la revisión de C2, ola 2 de #1603): X sale entregado. Desde D2 (#1592 PRM-2, decisión del dueño
-- del 15/11) el factor de una promo no cambia con pedidos sin entregar que la usan, y T14c/T14d se rechazaban en el
-- setup de cada ronda (0 de 100): el cambio de factor nunca llegaba a cruzarse con la venta.
CREATE OR REPLACE FUNCTION conc.t14_setup(p_barra int DEFAULT 0, p_entregado boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli1 bigint := conc.nuevo_cliente(v_suc);
  v_c bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t14-contenedor');
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14-A');
  v_b bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14-B');
  v_s bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t14-sabor');
  v_promo bigint; v_x bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                  ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque)
  VALUES ('CONC t14', 'bonificacion', conc.hoy() - 1, v_suc, false, v_s, true, v_c, 2, 1)
  RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc), (v_promo, v_b, v_suc);
  v_x := conc.venta(v_adm, v_suc, v_cli1, jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 10, 'precio_unitario', 100),
    jsonb_build_object('producto_id', v_s, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo)));
  UPDATE public.promociones SET usos_pendientes = p_barra WHERE id = v_promo;
  IF p_entregado THEN
    UPDATE public.pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = now() WHERE id = v_x;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid,
                            'cli1', v_cli1, 'cli2', conc.nuevo_cliente(v_suc),
                            'pc', v_c, 'pa', v_a, 'pb', v_b, 'ps', v_s, 'promo', v_promo, 'x', v_x);
END
$$;
-- GO
-- C3: lo de c12k_setup (dos promos comunes P1 < P2 sin productos en común entre las dos ventas), más una boleta X de
-- cli1. Con `p_x_con_p2`, X ya lleva a2 con el regalo de P2; si no, sólo a1.
CREATE OR REPLACE FUNCTION conc.t14k_setup(p_x_con_p2 boolean DEFAULT true) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.c12k_setup();
  v_x bigint;
BEGIN
  v_x := conc.venta((v_c->>'admin')::uuid, (v_c->>'suc')::bigint, (v_c->>'cli1')::bigint,
    CASE WHEN p_x_con_p2 THEN jsonb_build_array(
           jsonb_build_object('producto_id', (v_c->>'a2')::bigint, 'cantidad', 10, 'precio_unitario', 100),
           jsonb_build_object('producto_id', (v_c->>'r2a')::bigint, 'cantidad', 2, 'precio_unitario', 0,
                              'es_bonificacion', true, 'promocion_id', (v_c->>'promo2')::bigint))
         ELSE jsonb_build_array(jsonb_build_object('producto_id', (v_c->>'a1')::bigint, 'cantidad', 10, 'precio_unitario', 100)) END);
  RETURN v_c || jsonb_build_object('x', v_x);
END
$$;
-- GO
-- C4: una promo común P (5 dan 1 de regalo) sin contenedor, como 5 de las 6 de prod. X (cli) compra 10 de A con 2 de
-- regalo s1, y después la promo cambia de tipo (#1324: se puede con pedidos abiertos, y X sigue con el modo de su
-- foto). La venta de B con 1 de regalo s2 al mismo cliente no comparte productos con X.
-- p_en_camino (H5 de la revisión de C2): X sale asignado (en camino). Desde D23 (1595-b5, decisión del dueño) una
-- salvedad va sólo sobre un pedido en camino o entregado, y T14j se rechazaba en cada ronda (0 de 100).
CREATE OR REPLACE FUNCTION conc.t14m_setup(p_en_camino boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14m-A');
  v_b bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14m-B');
  v_s1 bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t14m-s1');
  v_s2 bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t14m-s2');
  v_promo bigint; v_x bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id, ajuste_automatico)
  VALUES ('CONC t14m', 'bonificacion', conc.hoy() - 1, v_suc, true, v_s1, false) RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 5, v_suc), (v_promo, 'cantidad_bonificacion', 1, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc), (v_promo, v_b, v_suc);
  v_x := conc.venta(v_adm, v_suc, v_cli, jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 10, 'precio_unitario', 100),
    jsonb_build_object('producto_id', v_s1, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo)));
  UPDATE public.promociones SET regalo_mueve_stock = false WHERE id = v_promo;
  IF p_en_camino THEN
    UPDATE public.pedidos SET estado = 'asignado' WHERE id = v_x;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'pa', v_a, 'pb', v_b, 's1', v_s1, 's2', v_s2, 'promo', v_promo, 'x', v_x,
                            'xi', (SELECT id FROM public.pedido_items WHERE pedido_id = v_x AND producto_id = v_a));
END
$$;
-- GO
-- C8: dos productos A < B a $100.
CREATE OR REPLACE FUNCTION conc.t14p_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
BEGIN
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'admin2', conc.f('admin_a2')::uuid,
                            'cli', conc.nuevo_cliente(v_suc),
                            'pa', conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14p-A'),
                            'pb', conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t14p-B'));
END
$$;
-- GO
-- actualizar_precios_masivo atrapa el error de cada producto (EXCEPTION WHEN OTHERS) y lo devuelve en `errores`: un
-- 40P01 ahí no aborta la transacción, deja ese producto con el precio viejo. Se lo vuelve a tirar con su código.
CREATE OR REPLACE FUNCTION conc.t14_exigir_masivo(r jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE((r->>'success')::boolean, false) THEN
    RAISE EXCEPTION '%', r->>'errores'
      USING ERRCODE = CASE WHEN r->>'errores' LIKE '%deadlock detected%' THEN '40P01' ELSE 'P0001' END;
  END IF;
  RETURN r;
END
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.t14_exigir_masivo(jsonb) TO authenticated;
-- GO
-- C4, los otros caminos que hacen UPDATE de la cantidad de un regalo (anular una salvedad, sustituir y dividir el
-- regalo): lo de t14m_setup, con X de 12 de A (12 y 10 dan los mismos 2 de regalo) y una salvedad de 2 de A ya
-- registrada antes del cambio de tipo, que anular_salvedad puede deshacer sin tocar la promo. s3 es otro sabor para
-- sustituir o repartir el regalo.
CREATE OR REPLACE FUNCTION conc.t14n_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t14m_setup();
  v_suc bigint := (v_c->>'suc')::bigint;
  v_adm uuid := (v_c->>'admin')::uuid;
  v_x bigint := (v_c->>'x')::bigint;
  v_r jsonb;
BEGIN
  -- t14m_setup ya cambió el tipo: se vuelve, se agrega, se registra la salvedad y se cambia de nuevo.
  UPDATE public.promociones SET regalo_mueve_stock = true WHERE id = (v_c->>'promo')::bigint;
  PERFORM conc.como(v_adm, v_suc);
  v_r := public.actualizar_pedido_items(v_x, jsonb_build_array(
    jsonb_build_object('producto_id', (v_c->>'pa')::bigint, 'cantidad', 12, 'precio_unitario', 100),
    jsonb_build_object('producto_id', (v_c->>'s1')::bigint, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true,
                       'promocion_id', (v_c->>'promo')::bigint)), v_adm, NULL, NULL);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't14n_setup: edición %', v_r; END IF;
  -- H5 de la revisión de C2: la salvedad va sobre un pedido en camino (D23).
  UPDATE public.pedidos SET estado = 'asignado' WHERE id = v_x;
  v_r := public.registrar_salvedad(v_x, (SELECT id FROM public.pedido_items WHERE pedido_id = v_x AND producto_id = (v_c->>'pa')::bigint),
                                   2, 'cliente_rechaza', 'conc', NULL, true, NULL);
  RESET ROLE;
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't14n_setup: salvedad %', v_r; END IF;
  UPDATE public.promociones SET regalo_mueve_stock = false WHERE id = (v_c->>'promo')::bigint;
  RETURN v_c || jsonb_build_object(
    'sv', (SELECT max(id) FROM public.salvedades_items WHERE pedido_id = v_x),
    'xr', (SELECT id FROM public.pedido_items WHERE pedido_id = v_x AND es_bonificacion),
    's3', conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t14n-s3'));
END
$$;
-- GO
-- ===== T15 (#1460 C1, C6 y C7, plan #1378 tarjeta 15): cobros, cliente y rutas =====
-- Sucursal A. Ninguna variante confirma rendiciones; las rutas son de un chofer nuevo por ronda y del día hoy - 6201
-- (el tramo 6201 a 6600 queda reservado): no gastan días.
--
-- C1: dos clientes. C2 tiene W (de anteayer, 100 sin cobrar) e Y (de ayer, 100 cobrada entera); C1 tiene X (de ayer,
-- 100 cobrada entera). Pasar X a C2 con 'pedido_nuevo' y un total de 80 deja 20 de excedente, que
-- aplicar_credito_cliente(C2) lleva a W. Editar Y toma W e Y por id (_edicion_bloquea_boletas) y después C2.
CREATE OR REPLACE FUNCTION conc.t15_cambio_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_c2 bigint := conc.nuevo_cliente(v_suc);
  v_w bigint; v_y bigint; v_x bigint;
  v_r jsonb;
BEGIN
  v_w := conc.pedido_de(v_adm, v_suc, v_c2, 100, conc.hoy() - 2);
  v_y := conc.pedido_de(v_adm, v_suc, v_c2, 100, conc.hoy() - 1);
  v_x := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 1);
  v_r := conc.cobro(v_adm, v_suc, v_y, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't15_cambio_setup cobro Y: %', v_r; END IF;
  v_r := conc.cobro(v_adm, v_suc, v_x, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't15_cambio_setup cobro X: %', v_r; END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'c1', v_c1, 'c2', v_c2, 'w', v_w, 'y', v_y, 'x', v_x,
                            'yi', (SELECT min(id) FROM public.pedido_items WHERE pedido_id = v_y),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- t15_cambio_setup con Y entregada (T15b: la salvedad de Y; desde D23 no se registra sobre un pedido que no salió).
CREATE OR REPLACE FUNCTION conc.t15_salvedad_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t15_cambio_setup();
BEGIN
  PERFORM conc.sacar_a_reparto((v_c->>'y')::bigint);
  RETURN v_c;
END
$$;
-- GO
-- C6: un cliente con Y (de anteayer, 100 cobrada en un pago P1) y X (de ayer, 100 sin cobrar), las dos en una ruta R de
-- un chofer nuevo. El DELETE REST de P1 toma Y (la policy), P1, y por los triggers la ruta y el cliente; editar X toma
-- X, la ruta y el cliente.
CREATE OR REPLACE FUNCTION conc.t15_borrar_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_t uuid := conc.alta_usuario('t15-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
  v_y bigint; v_x bigint; v_rec bigint;
  v_r jsonb;
BEGIN
  v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2);
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 1);
  v_r := conc.cobro(v_adm, v_suc, v_y, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't15_borrar_setup cobro: %', v_r; END IF;
  PERFORM conc.como(v_enc, v_suc);
  v_rec := public.aplicar_orden_ruta(v_t, jsonb_build_array(jsonb_build_object('pedido_id', v_y, 'orden_entrega', 1),
                                                            jsonb_build_object('pedido_id', v_x, 'orden_entrega', 2)),
                                     NULL, NULL, NULL, conc.hoy() - 6201);
  RESET ROLE;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'cli', v_cli, 'y', v_y, 'x', v_x, 'r', v_rec,
                            'p1', (SELECT min(id) FROM public.pagos WHERE pedido_id = v_y),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- C7: un cliente con Z (de hace tres días, 100 sin cobrar y sin ruta), Y (de anteayer) y X (de ayer), de 100 sin cobrar
-- y las dos en una ruta R de un chofer nuevo, y un crédito C de 30 (de hoy). El crédito alcanza sólo a Z (la más vieja),
-- así que editar X toma Z, X, la ruta de X y el crédito, y no toma Y. Imputar C a Y toma Y, C y por los triggers la ruta.
CREATE OR REPLACE FUNCTION conc.t15_imputar_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_t uuid := conc.alta_usuario('t15-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
  v_z bigint; v_y bigint; v_x bigint; v_rec bigint;
BEGIN
  v_z := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 3);
  v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2);
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 1);
  PERFORM conc.como(v_enc, v_suc);
  v_rec := public.aplicar_orden_ruta(v_t, jsonb_build_array(jsonb_build_object('pedido_id', v_y, 'orden_entrega', 1),
                                                            jsonb_build_object('pedido_id', v_x, 'orden_entrega', 2)),
                                     NULL, NULL, NULL, conc.hoy() - 6201);
  RESET ROLE;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'cli', v_cli, 'z', v_z, 'y', v_y, 'x', v_x, 'r', v_rec,
                            'c', conc.t10_credito(v_suc, v_cli, 30, conc.hoy(), v_adm),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- ===== T6 (#1473, plan #1477 tarjeta 6): el cambio de cliente, los precios en masa y el regalo de una promo =====
-- Sucursal A. Las rutas son de un chofer nuevo por ronda y del día hoy - 7801 (el tramo de la tarjeta 6 es 7801–8200):
-- no confirman rendiciones ni gastan días.

-- ADV-1: X (de C1) e Y (de C2) llevan 10 de P a $10 y están cobradas enteras. Con `p_credito`, C2 tiene además un
-- crédito K; con `p_ruta`, X e Y van en una ruta R. Editar Y (10 → 8) toma Y, P y después (pedidos_reconciliar_pagos)
-- la ruta de Y y los créditos de C2; pasar X a C2 ('pedido_nuevo') tomaba en la 459 X, la ruta y los pagos (los de X y
-- K) antes que P, que la cancelación de X pide recién después.
CREATE OR REPLACE FUNCTION conc.t6_cambio_setup(p_credito numeric DEFAULT 30, p_ruta boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_enc uuid := conc.f('enc_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_c2 bigint := conc.nuevo_cliente(v_suc);
  v_p bigint := conc.nuevo_producto(v_suc, 100, 10, '[]', 'CONC-t6-P');
  v_items jsonb;
  v_t uuid; v_x bigint; v_y bigint; v_k bigint; v_rec bigint; v_r jsonb;
BEGIN
  v_items := jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 10, 'precio_unitario', 10));
  v_y := conc.venta(v_adm, v_suc, v_c2, v_items, conc.hoy() - 1);
  v_x := conc.venta(v_adm, v_suc, v_c1, v_items, conc.hoy() - 1);
  v_r := conc.cobro(v_adm, v_suc, v_y, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't6_cambio_setup cobro Y: %', v_r; END IF;
  v_r := conc.cobro(v_adm, v_suc, v_x, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 't6_cambio_setup cobro X: %', v_r; END IF;
  IF p_credito > 0 THEN
    v_k := conc.t10_credito(v_suc, v_c2, p_credito, conc.hoy(), v_adm);
  END IF;
  IF p_ruta THEN
    v_t := conc.alta_usuario('t6-' || gen_random_uuid() || '@conc.test', 'transportista', v_suc);
    PERFORM conc.como(v_enc, v_suc);
    v_rec := public.aplicar_orden_ruta(v_t, jsonb_build_array(jsonb_build_object('pedido_id', v_y, 'orden_entrega', 1),
                                                              jsonb_build_object('pedido_id', v_x, 'orden_entrega', 2)),
                                       NULL, NULL, NULL, conc.hoy() - 7801);
    RESET ROLE;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'c1', v_c1, 'c2', v_c2, 'x', v_x, 'y', v_y, 'p', v_p,
                            'k', v_k, 'r', v_rec);
END
$$;
-- GO
-- ADV-5: A < B < S. Una promo común (sin contenedor, como 5 de las 6 de prod) da 2 de S, que mueve stock, cada 10 de A
-- o de B. X es una venta de 10 de A con su regalo, a C1. Pasar X a C2 con 10 de B y el regalo: la cancelación toma A y
-- S, y el pedido nuevo B recién después. Una venta de B con su regalo toma B y después S.
CREATE OR REPLACE FUNCTION conc.t6_items_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-A');
  v_b bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-B');
  v_s bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-S');
  v_promo bigint; v_x bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('CONC t6', 'bonificacion', conc.hoy() - 1, v_suc, true, v_s)
  RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc), (v_promo, v_b, v_suc);
  v_x := conc.venta(v_adm, v_suc, v_c1, jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 10, 'precio_unitario', 100),
    jsonb_build_object('producto_id', v_s, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo)));
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid,
                            'c1', v_c1, 'c2', conc.nuevo_cliente(v_suc), 'cli3', conc.nuevo_cliente(v_suc),
                            'pa', v_a, 'pb', v_b, 'ps', v_s, 'promo', v_promo, 'x', v_x);
END
$$;
-- GO
-- ADV-2: A < S < Q. Una promo común da 2 de S cada 10 de A. Cambiarle el regalo (o el contenedor) a Q: por REST, el
-- UPDATE tiene la fila de la promo cuando la FK pide Q; una venta de A con su regalo y una línea de Q toma A, S y Q, y
-- después la promo.
CREATE OR REPLACE FUNCTION conc.t6_promo_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-A');
  v_s bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-S');
  v_q bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6-Q');
  v_promo bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('CONC t6 regalo', 'bonificacion', conc.hoy() - 1, v_suc, true, v_s)
  RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc);
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'admin2', conc.f('admin_a2')::uuid,
                            'cli', conc.nuevo_cliente(v_suc), 'pa', v_a, 'ps', v_s, 'pq', v_q, 'promo', v_promo);
END
$$;
-- GO
-- ADV-3: el lote de precios con un producto trabado tiene que actualizar el resto y nombrar al trabado. Antes de la
-- tarjeta 6 el lote entero esperaba el lock y caía con el timeout.
CREATE OR REPLACE FUNCTION conc.t6_exigir_trabado(r jsonb, p_prod bigint) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE((r->>'actualizados')::int, 0) <> 1
     OR NOT COALESCE(r->'trabados', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('producto_id', p_prod)) THEN
    RAISE EXCEPTION 'precios masivos: se esperaba 1 actualizado y el % trabado, y vino %', p_prod, r;
  END IF;
  RETURN r;
END
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.t6_exigir_trabado(jsonb, bigint) TO authenticated;
-- GO
-- ===== A4 (#1471, plan #1477 tarjeta 4): notas de crédito de compra contra una venta =====
-- Sucursal A. Ninguna variante confirma rendiciones: no gastan días (el tramo 7401 a 7800 queda reservado).
-- Una compra recibida, sin bonificación y a costo 100 con IVA gravado al 21 %, así que la nota de una unidad acredita
-- 100 + 21 y la base la recalcula igual que el front. Una unidad del producto A y una del B por ronda.
--   p_lotes = true  (A4a): A con la bolsa en 0 y dos lotes de la compra (5 + 5, el primero vence antes): el stock de A
--                   es lo que hay en los lotes, así que la venta, con el producto ya tomado, baja al lote (FEFO) por
--                   trg_lotes_sincronizar. Devuelve el lote (el primero) que se le devuelve al proveedor.
--   p_lotes = false (A4b): A y B con 10 de stock en la bolsa y la compra con 10 de cada uno (sin lotes).
CREATE OR REPLACE FUNCTION conc.a4_setup(p_lotes boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_pa bigint; v_pb bigint; v_compra bigint; v_lote bigint;
  v_n int := CASE WHEN p_lotes THEN 1 ELSE 2 END;
BEGIN
  IF p_lotes THEN
    v_pa := conc.nuevo_producto(v_suc, 0, 100, '[{"dias":30,"cantidad":5},{"dias":60,"cantidad":5}]'::jsonb, 'CONC-a4-A');
  ELSE
    v_pa := conc.nuevo_producto(v_suc, 10, 100, '[]'::jsonb, 'CONC-a4-A');
    v_pb := conc.nuevo_producto(v_suc, 10, 100, '[]'::jsonb, 'CONC-a4-B');
  END IF;
  INSERT INTO public.compras (proveedor_nombre, numero_factura, fecha_compra, subtotal, iva, total, forma_pago, estado,
                              usuario_id, tipo_factura, sucursal_id)
  VALUES ('CONC-prov', 'conc-a4-' || gen_random_uuid(), conc.hoy(), 1000 * v_n, 210 * v_n, 1210 * v_n, 'cuenta_corriente',
          'recibida', v_adm, 'FC', v_suc)
  RETURNING id INTO v_compra;
  INSERT INTO public.compra_items (compra_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo,
                                   bonificacion, sucursal_id, porcentaje_iva, condicion_iva)
  VALUES (v_compra, v_pa, 10, 100, 1000, 0, 10, 0, v_suc, 21, 'gravado');
  IF NOT p_lotes THEN
    INSERT INTO public.compra_items (compra_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo,
                                     bonificacion, sucursal_id, porcentaje_iva, condicion_iva)
    VALUES (v_compra, v_pb, 10, 100, 1000, 0, 10, 0, v_suc, 21, 'gravado');
  ELSE
    UPDATE public.producto_lotes SET compra_id = v_compra WHERE producto_id = v_pa;
    SELECT id INTO v_lote FROM public.producto_lotes WHERE producto_id = v_pa ORDER BY fecha_vencimiento, id LIMIT 1;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'p1', conc.f('prev_a1')::uuid, 'cli1', conc.nuevo_cliente(v_suc),
                            'pa', v_pa, 'pb', COALESCE(v_pb, v_pa), 'compra', v_compra, 'lote', v_lote);
END
$$;
-- GO
-- A2 (tarjeta 2 de #1477, #1469): la boleta nueva absorbe el saldo a favor. Un cliente con un crédito C de 30 (de hoy) y,
-- con p_con_y, una boleta Y de 100 de anteayer sin cobrar, de antes del crédito (el crédito todavía suelto: el estado
-- que dejaba el alta antes de la migración). La venta al cliente toma Y, el producto, C y el cliente; el FIFO y la
-- imputación de C a Y toman Y, C y el cliente. No gasta días: no confirma rendiciones ni arma rutas.
CREATE OR REPLACE FUNCTION conc.a2_setup(p_con_y boolean DEFAULT true) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_y bigint;
BEGIN
  IF p_con_y THEN v_y := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2); END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli, 'y', v_y,
                            'c', conc.t10_credito(v_suc, v_cli, 30, conc.hoy(), v_adm),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- A2 · cambio de cliente: X de C1 (de ayer, 100 cobrada) y un crédito C de 30 de C2, que no tiene boletas.
-- cambiar_cliente_pedido(X → C2, 'pedido_nuevo') toma C antes que X y que el producto (#1460 C1); una venta a C2 toma
-- el producto y después C.
CREATE OR REPLACE FUNCTION conc.a2_cambio_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_c2 bigint := conc.nuevo_cliente(v_suc);
  v_x bigint;
  v_r jsonb;
BEGIN
  v_x := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 1);
  v_r := conc.cobro(v_adm, v_suc, v_x, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 'a2_cambio_setup cobro X: %', v_r; END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'c1', v_c1, 'c2', v_c2,
                            'x', v_x, 'c', conc.t10_credito(v_suc, v_c2, 30, conc.hoy(), v_adm),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- T6k a T6n (#1491, plan #1477 tarjeta 14): guardar una promo entera en una llamada. La promo P con el regalo S, su
-- contenedor C (20 de stock), factor 2/1 y ajuste automático; A en la promo, y B y Q sueltos (C < A < B < S < Q).
CREATE OR REPLACE FUNCTION conc.a14_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_c bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-a14-contenedor');
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-a14-A');
  v_b bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-a14-B');
  v_s bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-a14-S');
  v_q bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-a14-Q');
  v_promo bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                  ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque)
  VALUES ('CONC a14', 'bonificacion', conc.hoy() - 1, v_suc, false, v_s, true, v_c, 2, 1)
  RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_a, v_suc);
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'admin2', conc.f('admin_a2')::uuid,
                            'cli', conc.nuevo_cliente(v_suc), 'pc', v_c, 'pa', v_a, 'pb', v_b, 'ps', v_s, 'pq', v_q,
                            'promo', v_promo);
END
$$;
-- GO
-- A2 · cambio de cliente con el saldo a favor de C1 (tarjeta 12 de #1477, #1489): C1 tiene un crédito K de 100 (de
-- ayer) y X de C1 (de hoy, 100) lo absorbe al nacer; C2 no tiene nada. Con 'pedido_nuevo', K no viaja: vuelve a ser
-- crédito suelto de C1. La plata de C1 no termina en C2 por ningún camino.
CREATE OR REPLACE FUNCTION conc.a2_saldo_c1_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_c2 bigint := conc.nuevo_cliente(v_suc);
  v_k bigint;
  v_x bigint;
BEGIN
  v_k := conc.t10_credito(v_suc, v_c1, 100, conc.hoy() - 1, v_adm);
  v_x := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy());
  IF NOT EXISTS (SELECT 1 FROM public.pagos WHERE id = v_k AND pedido_id = v_x AND de_saldo_a_favor) THEN
    RAISE EXCEPTION 'a2_saldo_c1_setup: X no absorbió el crédito de C1';
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'c1', v_c1, 'c2', v_c2,
                            'x', v_x, 'k', v_k, 'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- T13n (#1499): lo de t13_ruta_setup con un crédito suelto. Desde la 463c, la boleta W que t13_ruta_setup crea después del
-- crédito C lo absorbe al nacer (FIFO: va a Y), así que en T13m no queda plata a favor y la edición de X no llega a la
-- ruta R. Acá, después de W, un crédito C2 de 30 (de hoy) que alcanza sólo a Y (le faltan 70): la edición vuelve a
-- tomar R por los recorridos de Y.
CREATE OR REPLACE FUNCTION conc.t13n_ruta_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_c jsonb := conc.t13_ruta_setup();
BEGIN
  RETURN v_c || jsonb_build_object('c', conc.t10_credito((v_c->>'suc')::bigint, (v_c->>'cli')::bigint, 30, conc.hoy(),
                                                         (v_c->>'admin')::uuid));
END
$$;
-- GO
-- A2l (#1501, comentario del 07/11): la ventana de la fase 1 del alta (463c). Un cliente con Z (de hace tres días, 100,
-- cobrada hoy con un cobro de boleta), B (de ayer, 100 sin cobrar; Z < B por id) y un crédito K de 30 (de hoy, cargado
-- después de B, así que B no lo absorbió). La venta a C toma B en la fase 1 (_alta_bloquea_boletas_credito: Z está
-- pagada) y después el producto P, que es propio de la variante (la edición de Z va con el de relleno). Borrar el pago de
-- Z la devuelve a la cola, adelante (por fecha); editarla al alza toma {Z, B} por id. No gasta días.
CREATE OR REPLACE FUNCTION conc.a2l_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_z bigint; v_b bigint;
  v_r jsonb;
BEGIN
  v_z := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 3);
  v_r := conc.cobro(v_adm, v_suc, v_z, '[{"monto":100,"forma_pago":"efectivo"}]'::jsonb);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 'a2l_setup cobro Z: %', v_r; END IF;
  v_b := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 1);
  IF v_z >= v_b THEN RAISE EXCEPTION 'a2l_setup: Z (%) no es menor que B (%)', v_z, v_b; END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'z', v_z, 'b', v_b, 'pz', (SELECT min(id) FROM public.pagos WHERE pedido_id = v_z),
                            'k', conc.t10_credito(v_suc, v_cli, 30, conc.hoy(), v_adm),
                            'p', conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-a2l-P'),
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- T6o (#1501 punto 1, 472): cambiar_regalo_promocion con p_datos arma la lista de contenedores con una lectura sin lock,
-- los toma por id y después toma la promo; trg_promo_factor_bloquea_contenedores vuelve a leerla. Dos promos: P1 (regalo
-- S de barra, contenedor C1 con 20, factor 2/1, ajuste automático; A en la promo) y P2 (regalo S2, sin contenedor; A2 en
-- la promo). CN es el contenedor nuevo que la otra RPC le pone a P2, Y un producto suelto que sólo pide la venta.
-- Ids: CN < Y < C1 < A < S < S2 < A2.
CREATE OR REPLACE FUNCTION conc.t6o_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_cn bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t6o-CN');
  v_y bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6o-Y');
  v_c1 bigint := conc.nuevo_producto(v_suc, 20, 100, '[]', 'CONC-t6o-C1');
  v_a bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6o-A');
  v_s bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6o-S');
  v_s2 bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6o-S2');
  v_a2 bigint := conc.nuevo_producto(v_suc, 100, 100, '[]', 'CONC-t6o-A2');
  v_p1 bigint; v_p2 bigint;
BEGIN
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                  ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque)
  VALUES ('CONC t6o P1', 'bonificacion', conc.hoy() - 1, v_suc, false, v_s, true, v_c1, 2, 1)
  RETURNING id INTO v_p1;
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                  ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque)
  VALUES ('CONC t6o P2', 'bonificacion', conc.hoy() - 1, v_suc, false, v_s2, false, NULL, 2, 1)
  RETURNING id INTO v_p2;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_p1, 'cantidad_compra', 10, v_suc), (v_p1, 'cantidad_bonificacion', 2, v_suc),
         (v_p2, 'cantidad_compra', 10, v_suc), (v_p2, 'cantidad_bonificacion', 2, v_suc);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_p1, v_a, v_suc), (v_p2, v_a2, v_suc);
  RETURN jsonb_build_object('suc', v_suc, 'admin', conc.f('admin_a')::uuid, 'admin2', conc.f('admin_a2')::uuid,
                            'cli', conc.nuevo_cliente(v_suc), 'pcn', v_cn, 'py', v_y, 'pc1', v_c1, 'pa', v_a, 'ps', v_s,
                            'ps2', v_s2, 'pa2', v_a2, 'p1', v_p1, 'p2', v_p2);
END
$$;

-- GO
-- ===== S1 (#1508 punto 2): el replay de registrar_salvedad contra una anulación en vuelo =====
-- Sucursal A. Cada ronda: un producto de $100 con stock 50, un pedido de 5 unidades y una salvedad de 1 unidad
-- registrada con la clave K (el chofer cuya respuesta se perdió). Lo que sigue es del guion: un admin anula esa
-- salvedad y el reintento con K y los mismos datos llega mientras tanto, o después.
-- conc.s1_resp guarda lo que contestó el reintento (el verify no ve las respuestas de los trabajadores): una fila por
-- ronda, con la clave de la ronda. No gasta días de rendición.
CREATE TABLE IF NOT EXISTS conc.s1_resp (
  salvedad_id bigint NOT NULL,
  exito text,
  codigo text,
  replay text
);
-- GO
GRANT INSERT ON conc.s1_resp TO authenticated;
-- GO
CREATE OR REPLACE FUNCTION conc.s1_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_prod bigint := conc.nuevo_producto(v_suc, 50, 100, '[]', 'CONC-s1-P');
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_ped bigint;
  v_item bigint;
  v_k uuid := gen_random_uuid();
  v_r jsonb;
BEGIN
  v_ped := conc.venta(v_adm, v_suc, v_cli,
    jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 5, 'precio_unitario', 100)));
  SELECT id INTO v_item FROM public.pedido_items WHERE pedido_id = v_ped AND producto_id = v_prod ORDER BY id LIMIT 1;
  PERFORM set_config('app.stock_origen', '', true);
  PERFORM set_config('app.stock_ref_tipo', '', true);
  PERFORM set_config('app.stock_ref_id', '', true);
  PERFORM set_config('app.stock_user_id', '', true);
  PERFORM set_config('app.stock_pedido_item_id', '', true);
  -- Desde D23 (#1595 b5) una salvedad va sólo sobre un pedido en camino o entregado (`pedido_sin_salir`).
  PERFORM conc.sacar_a_reparto(v_ped);
  PERFORM conc.como(v_adm, v_suc);
  v_r := public.registrar_salvedad(v_ped, v_item, 1, 'cliente_rechaza', 'conc s1', NULL, true, v_k);
  RESET ROLE;
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.s1_setup: la salvedad no entró: %', v_r;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'prod', v_prod, 'ped', v_ped, 'item', v_item, 'k', v_k, 'salv', (v_r->>'salvedad_id')::bigint);
END
$$;
-- GO
-- B1 (tarjeta 1 de #1524, #1512 COB-1): la cancelación y la NC aplican el crédito con el orden global. Un cliente con:
--   W: 100 de hace 4 días, sin cobrar (la más vieja: adonde va el crédito por FIFO);
--   X: 60 de hace 3 días, con un cobro de p_cobro_x (la que se cancela);
--   Q: 100 de hace 2 días, entregada (retiro en el depósito) con un cobro de p_cobro_q (la de la NC; su línea en q_item);
--   y, con p_credito > 0, un crédito K suelto de hoy (el estado de antes de la 463c: la venta lo absorbe y se pre-bloquea).
-- Todo del producto de relleno. No gasta días: no confirma rendiciones ni arma rutas.
CREATE OR REPLACE FUNCTION conc.b1_setup(p_cobro_x numeric DEFAULT 60, p_cobro_q numeric DEFAULT 0,
                                         p_credito numeric DEFAULT 0) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_w bigint; v_x bigint; v_q bigint; v_item bigint; v_k bigint; v_r jsonb;
BEGIN
  v_w := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 4);
  v_x := conc.pedido_de(v_adm, v_suc, v_cli, 60, conc.hoy() - 3);
  v_q := conc.pedido_de(v_adm, v_suc, v_cli, 100, conc.hoy() - 2);
  IF p_cobro_x > 0 THEN
    v_r := conc.cobro(v_adm, v_suc, v_x, jsonb_build_array(jsonb_build_object('monto', p_cobro_x, 'forma_pago', 'efectivo')));
    IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'conc.b1_setup: el cobro de X no entró: %', v_r;
    END IF;
  END IF;
  IF p_cobro_q > 0 THEN
    v_r := conc.cobro(v_adm, v_suc, v_q, jsonb_build_array(jsonb_build_object('monto', p_cobro_q, 'forma_pago', 'efectivo')));
    IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'conc.b1_setup: el cobro de Q no entró: %', v_r;
    END IF;
  END IF;
  UPDATE public.pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = now() WHERE id = v_q;
  SELECT id INTO v_item FROM public.pedido_items WHERE pedido_id = v_q ORDER BY id LIMIT 1;
  IF p_credito > 0 THEN
    v_k := conc.t10_credito(v_suc, v_cli, p_credito, conc.hoy(), v_adm);
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'w', v_w, 'x', v_x, 'q', v_q, 'q_item', v_item, 'k', v_k,
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- '' si el cliente no quedó con crédito suelto y deuda a la vez (COB-1); si no, el detalle.
CREATE OR REPLACE FUNCTION conc.b1_sin_suelto_con_deuda(p_cli bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN f.favor > 0.005 AND b.deuda > 0.005
              THEN format('crédito suelto %s y deuda %s a la vez', f.favor, b.deuda) ELSE '' END
    FROM (SELECT COALESCE(sum(total - COALESCE(monto_pagado, 0)), 0) AS deuda FROM public.pedidos
           WHERE cliente_id = p_cli AND estado NOT IN ('cancelado', 'anulado') AND total > COALESCE(monto_pagado, 0)) b,
         (SELECT COALESCE(sum(monto), 0) AS favor FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL) f
$$;
-- GO
-- A2m a A2p (tarjeta 2 de #1524, COB-1 de #1512, mig 480): lo que le vuelve al cliente original en un cambio de cliente
-- se aplica FIFO a sus boletas abiertas. C1 tiene Y (de anteayer, 100, sin cobrar) y X (de ayer, 100). Con
-- p_destino = 'cliente_original', X tiene un cobro de 60, que la cancelación desimputa; con 'pedido_nuevo', X absorbió
-- al nacer un crédito K de 60 de C1 (de ayer; Y nace después y ya no lo ve), que vuelve suelto. En los dos casos
-- cambiar_cliente_pedido(X → C2) termina aplicando esos 60 a Y, y un cobro de 50 de Y compite por lo que le falta.
CREATE OR REPLACE FUNCTION conc.a2m_setup(p_destino text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_c1 bigint := conc.nuevo_cliente(v_suc);
  v_c2 bigint := conc.nuevo_cliente(v_suc);
  v_k bigint;
  v_x bigint;
  v_y bigint;
  v_r jsonb;
BEGIN
  IF p_destino = 'pedido_nuevo' THEN
    v_k := conc.t10_credito(v_suc, v_c1, 60, conc.hoy() - 1, v_adm);
    v_x := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 1);
    IF NOT EXISTS (SELECT 1 FROM public.pagos WHERE id = v_k AND pedido_id = v_x AND de_saldo_a_favor) THEN
      RAISE EXCEPTION 'a2m_setup: X no absorbió el crédito de C1';
    END IF;
    v_y := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 2);
  ELSE
    v_y := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 2);
    v_x := conc.pedido_de(v_adm, v_suc, v_c1, 100, conc.hoy() - 1);
    v_r := conc.cobro(v_adm, v_suc, v_x, '[{"monto":60,"forma_pago":"efectivo"}]'::jsonb);
    IF NOT COALESCE((v_r->>'success')::boolean, false) THEN RAISE EXCEPTION 'a2m_setup cobro X: %', v_r; END IF;
  END IF;
  IF (SELECT monto_pagado FROM public.pedidos WHERE id = v_y) <> 0 THEN
    RAISE EXCEPTION 'a2m_setup: Y nació con cobros';
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'c1', v_c1, 'c2', v_c2,
                            'x', v_x, 'y', v_y, 'k', v_k, 'destino', p_destino,
                            'relleno', conc.f('relleno_' || v_suc)::bigint);
END
$$;
-- GO
-- B4 (tarjeta 4 de #1524, #1516 STK-6): la edición de una compra (actualizar_compra_items) contra una nota de crédito, la
-- anulación y sincronizar_lotes_compra de la misma compra. El producto A tiene un lote manual M (vence a 30 días) de 5,
-- 5 en la bolsa, y la compra C de 10 con su lote L (60 días), del que salieron 2: stock 18 = bolsa 5 + M 5 + L 8. El stock
-- va en el INSERT (sin UPDATE, para no dejar un 'auto' que STK-D cuente) y L se inserta con su hueco. No gasta días: no
-- confirma rendiciones ni arma rutas (el tramo 10401 a 10800 queda reservado).
CREATE OR REPLACE FUNCTION conc.b4_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_pa bigint := conc.nuevo_producto(v_suc, 13, 100, '[{"dias":30,"cantidad":5}]'::jsonb, 'CONC-b4-A');
  v_compra bigint;
  v_m bigint;
  v_l bigint;
BEGIN
  SELECT id INTO v_m FROM public.producto_lotes WHERE producto_id = v_pa;
  INSERT INTO public.compras (proveedor_nombre, numero_factura, fecha_compra, subtotal, iva, total, forma_pago, estado,
                              usuario_id, tipo_factura, sucursal_id)
  VALUES ('CONC-prov', 'conc-b4-' || gen_random_uuid(), conc.hoy(), 1000, 210, 1210, 'cuenta_corriente', 'recibida',
          v_adm, 'FC', v_suc)
  RETURNING id INTO v_compra;
  INSERT INTO public.compra_items (compra_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo,
                                   bonificacion, sucursal_id, porcentaje_iva, condicion_iva)
  VALUES (v_compra, v_pa, 10, 100, 1000, 10, 20, 0, v_suc, 21, 'gravado');
  INSERT INTO public.producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad, cantidad_restante, compra_id, origen)
  VALUES (v_pa, v_suc, conc.hoy() + 60, 10, 8, v_compra, 'compra')
  RETURNING id INTO v_l;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'pa', v_pa, 'compra', v_compra, 'm', v_m, 'l', v_l,
                            'l_vence', (conc.hoy() + 60)::text);
END
$$;
-- GO
-- La compra, sus líneas, sus notas y los dos lotes de A, normalizados para comparar con lo esperado.
CREATE OR REPLACE FUNCTION conc.b4_estado(p_pa bigint, p_compra bigint, p_m bigint, p_l bigint) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT (SELECT estado FROM public.compras WHERE id = p_compra)
      || '|lineas ' || COALESCE((SELECT sum(cantidad) FROM public.compra_items WHERE compra_id = p_compra), 0)
      || '|nc ' || (SELECT count(*) FROM public.notas_credito WHERE compra_id = p_compra)
      || '|stock ' || (SELECT stock FROM public.productos WHERE id = p_pa)
      || '|M ' || COALESCE((SELECT cantidad || '/' || cantidad_restante FROM public.producto_lotes WHERE id = p_m), '-')
      || '|L ' || COALESCE((SELECT cantidad || '/' || cantidad_restante FROM public.producto_lotes WHERE id = p_l), '-')
$$;
-- GO
-- actualizar_compra_items devuelve success:false en vez de levantar. Un rechazo por la nota o por la compra cancelada es
-- el resultado correcto de llegar segunda; un deadlock tragado por su EXCEPTION WHEN OTHERS vuelve a ser un 40P01 que el
-- arnés cuenta; cualquier otro rechazo, un error inesperado.
CREATE OR REPLACE FUNCTION conc.b4_editar(r jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE((r->>'success')::boolean, false)
     OR COALESCE(r->>'error', '') LIKE 'La compra tiene % nota(s) de crédito%'
     OR COALESCE(r->>'error', '') = 'No se puede editar una compra cancelada' THEN
    RETURN r;
  END IF;
  RAISE EXCEPTION '%', r->>'error'
    USING ERRCODE = CASE WHEN r->>'error' LIKE 'deadlock detected%' THEN '40P01' ELSE 'P0001' END;
END
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.b4_editar(jsonb) TO authenticated;
-- GO
-- En qué orden terminaron los dos trabajadores de una ronda de B4: cada uno anota su turno justo después de su RPC. El
-- segundo no vuelve de la RPC hasta que el primero confirma (los dos toman la compra), así que el id (una secuencia, que
-- no se revierte ni espera) es el orden real. El veredicto lo necesita: en B4b, que la edición pase por encima de la nota
-- deja el mismo estado que si hubiera llegado primero.
CREATE TABLE IF NOT EXISTS conc.b4_orden (
  id bigserial PRIMARY KEY,
  compra_id bigint NOT NULL,
  quien text NOT NULL
);
-- GO
GRANT INSERT ON conc.b4_orden TO authenticated;
-- GO
GRANT USAGE ON SEQUENCE conc.b4_orden_id_seq TO authenticated;
-- GO
-- ===== B5 (tarjeta 5 de #1524, STK-1 de #1516): cancelar o denegar un envío contra una venta del mismo producto =====
-- CONC-A le manda a CONC-B un envío de 6 de A. A tiene un lote L1 de 10 con 6 (un hueco de 4, a propósito: con la
-- bolsa en 0 y sin hueco la devolución da bien por casualidad), un L2 de 10 entero y 4 en la bolsa (stock 20). El
-- envío come los 4 de la bolsa y 2 de L1, y el registro dice L1: 2. No gasta días: no confirma rendiciones.
CREATE OR REPLACE FUNCTION conc.b5_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_a bigint := conc.f('suc_a')::bigint;
  v_b bigint := conc.f('suc_b')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_a);
  v_pa bigint;
  v_r jsonb;
BEGIN
  INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('CONC-b5-A', 100, 20, 60, v_a) RETURNING id INTO v_pa;
  INSERT INTO public.producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad, cantidad_restante)
  VALUES (v_pa, v_a, conc.hoy() + 10, 10, 6), (v_pa, v_a, conc.hoy() + 20, 10, 10);
  PERFORM conc.como(v_adm, v_a);
  v_r := public.crear_movimiento_sucursal(v_b, 'conc b5',
           jsonb_build_array(jsonb_build_object('producto_id', v_pa, 'cantidad', 6)));
  RESET ROLE;
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.b5_setup: el envío no salió: %', v_r;
  END IF;
  RETURN jsonb_build_object('suc', v_a, 'suc_b', v_b, 'admin', v_adm, 'admin_b', conc.f('admin_b')::uuid,
                            'p1', conc.f('prev_a1')::uuid, 'cli1', v_cli, 'pa', v_pa,
                            'mov', (v_r->>'movimiento_id')::bigint);
END
$$;
-- GO
-- S6 (tarjeta 6 de #1565, COB-1 de #1559): anular una salvedad repone el cobro de boleta que recortó. Un cliente nuevo
-- con una boleta X de 100 (del producto de relleno, retirada en el depósito) cobrada entera en efectivo por el admin, y
-- una salvedad de 20 que recortó ese cobro a 80. La boleta y el cobro llevan el primer día del tramo de la tarjeta 6
-- (12801 a 13200 hacia atrás de hoy), para no caer en un día que otra variante haya cerrado. No confirma rendiciones ni
-- arma rutas, así que no gasta días: todas las rondas usan el mismo.
CREATE OR REPLACE FUNCTION conc.s6_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_cli bigint := conc.nuevo_cliente(v_suc);
  v_dia date;
  v_ped bigint;
  v_item bigint;
  v_pago bigint;
  v_r jsonb;
BEGIN
  v_dia := conc.hoy() - 12801;

  v_ped := conc.pedido_de(v_adm, v_suc, v_cli, 100, v_dia);
  UPDATE public.pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = now() WHERE id = v_ped;
  v_r := conc.cobro(v_adm, v_suc, v_ped, jsonb_build_array(jsonb_build_object('monto', 100, 'forma_pago', 'efectivo')), v_dia);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.s6_setup: el cobro no entró: %', v_r;
  END IF;
  SELECT id INTO v_pago FROM public.pagos WHERE pedido_id = v_ped;
  SELECT id INTO v_item FROM public.pedido_items WHERE pedido_id = v_ped ORDER BY id LIMIT 1;
  PERFORM conc.como(v_adm, v_suc);
  v_r := public.registrar_salvedad(v_ped, v_item, 20, 'cliente_rechaza', 'conc s6', NULL, true, NULL);
  RESET ROLE;
  PERFORM set_config('app.stock_origen', '', true);
  PERFORM set_config('app.stock_ref_tipo', '', true);
  PERFORM set_config('app.stock_ref_id', '', true);
  PERFORM set_config('app.stock_user_id', '', true);
  PERFORM set_config('app.omitir_minimo_venta', '', true);
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.s6_setup: la salvedad no entró: %', v_r;
  END IF;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'admin2', conc.f('admin_a2')::uuid, 'cli', v_cli,
                            'ped', v_ped, 'pago', v_pago, 'salv', (v_r->>'salvedad_id')::bigint, 'dia', v_dia::text);
END
$$;
-- GO
-- ===== P2 (tarjeta 2 de #1565, CMP-4 de #1557): eliminar un proveedor contra el alta de una compra suya =====
-- Un proveedor PV de CONC-A con un producto A (stock 10, proveedor PV), una equivalencia y una compra C0 vieja de PV
-- cargada como el modal (sin nombre). No gasta días: no confirma rendiciones (el tramo 12001 a 12400 queda reservado).
CREATE OR REPLACE FUNCTION conc.p2_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_pa bigint := conc.nuevo_producto(v_suc, 10, 100, '[]'::jsonb, 'CONC-p2-A');
  v_pv bigint;
  v_nombre text := 'CONC-p2-prov-' || gen_random_uuid();
  v_c0 bigint;
BEGIN
  INSERT INTO public.proveedores (nombre, sucursal_id, activo) VALUES (v_nombre, v_suc, true) RETURNING id INTO v_pv;
  UPDATE public.productos SET proveedor_id = v_pv WHERE id = v_pa;
  INSERT INTO public.producto_equivalencias_proveedor (sucursal_id, proveedor_id, producto_id, codigo_proveedor,
                                                      descripcion_normalizada)
  VALUES (v_suc, v_pv, v_pa, 'CONC-P2', 'conc p2 ' || v_pv);
  INSERT INTO public.compras (proveedor_id, proveedor_nombre, numero_factura, fecha_compra, subtotal, iva, total,
                              forma_pago, estado, usuario_id, tipo_factura, sucursal_id)
  VALUES (v_pv, NULL, 'conc-p2-' || v_pv || '-c0', conc.hoy(), 1000, 0, 1000, 'efectivo', 'recibida', v_adm, 'ZZ', v_suc)
  RETURNING id INTO v_c0;
  INSERT INTO public.compra_items (compra_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo,
                                   bonificacion, sucursal_id, porcentaje_iva, condicion_iva)
  VALUES (v_c0, v_pa, 10, 100, 1000, 0, 10, 0, v_suc, 0, 'gravado');
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'pa', v_pa, 'pv', v_pv, 'nombre', v_nombre, 'c0', v_c0);
END
$$;
-- GO
-- registrar_compra_completa y eliminar_proveedor devuelven success:false en vez de levantar (los dos tienen un
-- EXCEPTION WHEN OTHERS). Que el alta llegue con el proveedor ya eliminado es el resultado correcto de llegar segunda:
-- vuelve como 23503, que la variante espera. Un deadlock tragado vuelve a ser un 40P01 que el arnés cuenta; cualquier
-- otro rechazo, un error inesperado.
CREATE OR REPLACE FUNCTION conc.p2_exigir(r jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE((r->>'success')::boolean, false) THEN
    RETURN r;
  END IF;
  RAISE EXCEPTION '%', r->>'error'
    USING ERRCODE = CASE WHEN r->>'error' LIKE 'deadlock detected%' THEN '40P01'
                         WHEN r->>'error' LIKE '%compras_proveedor_id_fkey%' THEN '23503'
                         ELSE 'P0001' END;
END
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.p2_exigir(jsonb) TO authenticated;
-- GO
-- El estado que mira el veredicto: el proveedor ya no está, el producto quedó sin proveedor y sin equivalencias, toda
-- compra de PV (C0 y la del alta, si entró) quedó sin id y con el nombre, y el stock es 10 más lo que entró por el alta.
CREATE OR REPLACE FUNCTION conc.p2_falla(p_pv bigint, p_nombre text, p_pa bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(concat_ws('; ',
    CASE WHEN EXISTS (SELECT 1 FROM public.proveedores WHERE id = p_pv) THEN 'el proveedor sigue' END,
    CASE WHEN (SELECT proveedor_id FROM public.productos WHERE id = p_pa) IS NOT NULL THEN 'el producto sigue con proveedor' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.producto_equivalencias_proveedor WHERE proveedor_id = p_pv) THEN 'quedan equivalencias' END,
    (SELECT 'compras sin el nombre: ' || string_agg(c.id || '=' || COALESCE(c.proveedor_id::text, '-') || '/'
                                                     || COALESCE(c.proveedor_nombre, 'NULL'), ',' ORDER BY c.id)
       FROM public.compras c
      WHERE c.numero_factura LIKE 'conc-p2-' || p_pv || '-%'
        AND (c.proveedor_id IS NOT NULL OR c.proveedor_nombre IS DISTINCT FROM p_nombre)),
    (SELECT 'stock ' || p.stock || ' y entraron ' || q.n || ' altas'
       FROM public.productos p,
            (SELECT count(*) AS n FROM public.compras WHERE numero_factura = 'conc-p2-' || p_pv || '-alta') q
      WHERE p.id = p_pa AND p.stock <> 10 + 10 * q.n)
  ), '')
$$;
-- GO
-- ===== CMP3 (tarjeta 3 de #1565, FRG-4 de #1557): dos ediciones de la misma compra =====
-- La compra C (ZZ) de A (10 a 100) y B (5 a 200), por registrar_compra_completa. El precio es 1000 para que COSTO-C no
-- cuente la venta bajo costo. Los dos trabajadores la abrieron antes de
-- que ninguno guardara: los dos mandan los renglones que había en el setup (`vistos`), que son la versión de la compra.
-- Sin la migración de la tarjeta 3 la segunda edición pisa a la primera; con ella se rechaza con «Alguien la cambió». No
-- gasta días: no confirma rendiciones ni arma rutas (el tramo 12401 a 12800 queda reservado).
CREATE OR REPLACE FUNCTION conc.cmp3_setup() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_suc bigint := conc.f('suc_a')::bigint;
  v_adm uuid := conc.f('admin_a')::uuid;
  v_pa bigint := conc.nuevo_producto(v_suc, 0, 1000, '[]'::jsonb, 'CONC-cmp3-A');
  v_pb bigint := conc.nuevo_producto(v_suc, 0, 1000, '[]'::jsonb, 'CONC-cmp3-B');
  v_r jsonb;
  v_compra bigint;
BEGIN
  PERFORM conc.como(v_adm, v_suc);
  v_r := public.registrar_compra_completa(NULL, 'CONC-prov', 'conc-cmp3-' || gen_random_uuid(), conc.hoy(), 2000, 0, 0, 2000,
           'efectivo', 'conc cmp3', v_adm, jsonb_build_array(
             jsonb_build_object('producto_id', v_pa, 'cantidad', 10, 'costo_unitario', 100, 'subtotal', 1000,
                                'bonificacion', 0, 'porcentaje_iva', 0),
             jsonb_build_object('producto_id', v_pb, 'cantidad', 5, 'costo_unitario', 200, 'subtotal', 1000,
                                'bonificacion', 0, 'porcentaje_iva', 0)), 'ZZ');
  RESET ROLE;
  IF NOT COALESCE((v_r->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'conc.cmp3_setup: la compra no entró: %', v_r;
  END IF;
  v_compra := (v_r->>'compra_id')::bigint;
  RETURN jsonb_build_object('suc', v_suc, 'admin', v_adm, 'pa', v_pa, 'pb', v_pb, 'compra', v_compra,
                            'vistos', (SELECT array_agg(id ORDER BY id) FROM public.compra_items WHERE compra_id = v_compra)::text);
END
$$;
-- GO
-- actualizar_compra_items devuelve success:false en vez de levantar. El rechazo por la versión es el resultado correcto de
-- llegar segunda; un deadlock tragado por su EXCEPTION WHEN OTHERS vuelve a ser un 40P01 que el arnés cuenta; cualquier
-- otro rechazo, un error inesperado.
CREATE OR REPLACE FUNCTION conc.cmp3_editar(r jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE((r->>'success')::boolean, false) THEN
    RETURN 'ok';
  ELSIF COALESCE(r->>'error', '') LIKE 'Alguien la cambió%' THEN
    RETURN 'rechazada';
  END IF;
  RAISE EXCEPTION '%', r->>'error'
    USING ERRCODE = CASE WHEN r->>'error' LIKE 'deadlock detected%' THEN '40P01' ELSE 'P0001' END;
END
$$;
-- GO
GRANT EXECUTE ON FUNCTION conc.cmp3_editar(jsonb) TO authenticated;
-- GO
-- Qué le pasó a cada edición de una ronda de CMP3.
CREATE TABLE IF NOT EXISTS conc.cmp3_resultado (
  id bigserial PRIMARY KEY,
  compra_id bigint NOT NULL,
  quien text NOT NULL,
  res text NOT NULL
);
-- GO
GRANT INSERT ON conc.cmp3_resultado TO authenticated;
-- GO
GRANT USAGE ON SEQUENCE conc.cmp3_resultado_id_seq TO authenticated;
-- GO
-- Los renglones de la compra, el stock de A y B y la cabecera, normalizados para comparar con lo esperado.
CREATE OR REPLACE FUNCTION conc.cmp3_estado(p_pa bigint, p_pb bigint, p_compra bigint) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT 'A ' || COALESCE((SELECT string_agg(cantidad || '@' || costo_unitario, '+' ORDER BY id) FROM public.compra_items
                            WHERE compra_id = p_compra AND producto_id = p_pa), '-')
      || '|B ' || COALESCE((SELECT string_agg(cantidad || '@' || costo_unitario, '+' ORDER BY id) FROM public.compra_items
                             WHERE compra_id = p_compra AND producto_id = p_pb), '-')
      || '|stock ' || (SELECT stock FROM public.productos WHERE id = p_pa) || '/' || (SELECT stock FROM public.productos WHERE id = p_pb)
      || '|cab ' || (SELECT subtotal FROM public.compras WHERE id = p_compra)
$$;
