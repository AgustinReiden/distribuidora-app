-- Ensayo: editar un pedido conserva por qué se cobró así cada renglón (migración
-- NNN_edicion_conserva_origen_precio).
--
-- La regla: el renglón que vuelve de la edición con el mismo producto, el mismo combo y el mismo
-- precio conserva su origen_precio, su precio_lista_al_crear, su descuento_pct y su
-- grupo_precio_escala_id. Uno nuevo, o con otro precio, los toma de hoy, como siempre; salvo el
-- suelto que queda justo en la lista del día de la venta, que conserva esa lista.
--
-- Cada edición va seguida de registrar_origen_precio_items, como hace la pantalla, y las líneas se
-- miran antes y después de esa llamada.
--
-- [F] falla sin la migración y pasa con ella; [R] pasa antes y después.
--   C1  · [F] la lista bajó (100 → 90) y se agrega otro producto: la línea vieja sigue 'lista', lista
--         100 y descuento 0, y el total es la suma. Con el preventista y con el admin.
--   C2  · [F] lo mismo con la lista que subió (100 → 120).
--   C3  · [F] 'mayorista' con su escala (12 → 80) y su lista; [F] sigue así si el admin baja la
--         cantidad y deja el precio; [F] si la escala se borró, sigue 'mayorista' con la escala en NULL.
--   C4  · [F] 'desc_cliente' (10 %) y 'desc_categoria' (20 %).
--   C5  · [R] la línea que cambia de precio: origen, lista y descuento de hoy.
--   C6  · [R] la línea nueva: los de hoy.
--   C7  · [F] un producto en un combo y suelto: cada línea con lo suyo, también al mismo precio.
--   C8  · [F] 'manual' sigue 'manual', aunque la lista de hoy haya llegado a ese precio.
--   C9  · [F] registrar_origen_precio_items no cambia nada de lo conservado (se mira en todos los casos;
--         acá, además, llamándola dos veces y volviendo a editar).
--   C10 · [R] una línea vieja sin origen ni lista la completa el trigger con los de hoy; [F] una
--         'desconocido' con su lista se calcula contra esa lista, no contra la de hoy.
--   C11 · [F] dos líneas con la misma clave: vale la foto de la más vieja.
--   C12 · [R] el costo congelado se recalcula como siempre, y el stock y el total son los mismos.
--   C13 · [R] un regalo no conserva nada: 'bonificacion' con la lista de hoy.
--   C14 · la línea con escala (12 × 80, lista 100) que baja a 9 con la lista de hoy en 120:
--         [F] a 100, la lista de la venta: 'lista', lista 100, descuento 0 y sin escala;
--         [R] a 120, la lista de hoy: 'lista' con la lista 120;
--         [R] a 95, ninguna de las dos: 'manual' con la lista 120.
--   C15 · [F] un producto que estaba sólo en un combo y queda suelto a la lista de la venta: 'lista' 100;
--         [R] otro producto, nuevo, a ese mismo precio: la lista suya de hoy.
--
-- Corre sobre la base de CI con la semilla (scripts/ci/semilla-ensayos.sql). Datos inventados. Cada
-- caso en un subbloque revertido, y todo termina en un RAISE: no deja rastro. Veredicto en el
-- mensaje: 'ENSAYO OK' o 'ENSAYO FALLÓ'.
--
--   psql "$DATABASE_URL" -f scripts/test-edicion-conserva-origen-precio.sql

CREATE OR REPLACE FUNCTION pg_temp.oc_si(p_f text[], p_ok boolean, p_msg text)
RETURNS text[] LANGUAGE sql AS $fn$
  SELECT CASE WHEN COALESCE(p_ok, false) THEN p_f ELSE p_f || p_msg END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_reset()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('app.stock_origen', '', true);
  PERFORM set_config('app.stock_ref_tipo', '', true);
  PERFORM set_config('app.stock_ref_id', '', true);
  PERFORM set_config('app.stock_user_id', '', true);
  PERFORM set_config('app.stock_pedido_item_id', '', true);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_como(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_grupo(p_suc bigint, p_prods bigint[], p_escalas jsonb)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE
  v_g bigint; e jsonb;
BEGIN
  INSERT INTO public.grupos_precio (nombre, sucursal_id, activo)
  VALUES ('ZZ ensayo origen', p_suc, true) RETURNING id INTO v_g;
  INSERT INTO public.grupo_precio_productos (grupo_precio_id, producto_id, sucursal_id)
  SELECT v_g, d, p_suc FROM unnest(p_prods) d;
  FOR e IN SELECT * FROM jsonb_array_elements(p_escalas) LOOP
    INSERT INTO public.grupo_precio_escalas (grupo_precio_id, cantidad_minima, precio_unitario, sucursal_id)
    VALUES (v_g, (e->>'min')::int, (e->>'precio')::numeric, p_suc);
  END LOOP;
  RETURN v_g;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_v(p_prod bigint, p_cant int, p_precio numeric DEFAULT 100)
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_total(p_items jsonb)
RETURNS numeric LANGUAGE sql AS $fn$
  SELECT COALESCE(SUM((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric), 0)
    FROM jsonb_array_elements(p_items) e;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_alta(p_cli bigint, p_user uuid, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.oc_como(p_user);
  v_res := public.crear_pedido_completo(
    p_cliente_id => p_cli, p_total => pg_temp.oc_total(p_items), p_usuario_id => p_user, p_items => p_items,
    p_notas => 'ensayo origen', p_tipo_factura => 'ZZ');
  PERFORM pg_temp.oc_reset();
  RETURN v_res;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_edit(p_ped bigint, p_user uuid, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.oc_como(p_user);
  v_res := public.actualizar_pedido_items(p_ped, p_items, p_user);
  PERFORM pg_temp.oc_reset();
  RETURN v_res;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_ok(p_res jsonb)
RETURNS boolean LANGUAGE sql AS $fn$
  SELECT COALESCE((p_res->>'success')::boolean, false);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_corte(p_corte time)
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  c_re CONSTANT text := 'v_hora_corte CONSTANT TIME := TIME ''[^'']*''';
  v_def text := pg_get_functiondef('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamptz)'::regprocedure);
BEGIN
  IF regexp_count(v_def, c_re) <> 1 THEN
    RAISE EXCEPTION 'ancla del corte (#1178) no encontrada una sola vez en actualizar_pedido_items';
  END IF;
  EXECUTE regexp_replace(v_def, c_re, format('v_hora_corte CONSTANT TIME := TIME %L', p_corte::text));
END
$fn$;

-- Un producto sintético con stock en la bolsa, sin lotes.
CREATE OR REPLACE FUNCTION pg_temp.oc_prod(c jsonb, p_que text, p_precio numeric DEFAULT 100)
RETURNS bigint LANGUAGE sql AS $fn$
  INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id, categoria)
  VALUES ('ZZ ensayo origen ' || p_que, p_precio, 500, 30, (c->>'suc')::bigint, 'ZZ ensayo origen')
  RETURNING id;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_lista(p_prod bigint, p_precio numeric)
RETURNS void LANGUAGE sql AS $fn$
  UPDATE public.productos SET precio = p_precio WHERE id = p_prod;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_registrar(p_ped bigint, p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_temp.oc_como(p_user);
  PERFORM public.registrar_origen_precio_items(p_ped, '[]'::jsonb, p_user);
END
$fn$;

-- Las líneas del pedido: 'producto|S o C|cantidad|precio' → {o, l, d, e}. Dos líneas iguales en
-- eso se distinguen con su orden ('#2').
CREATE OR REPLACE FUNCTION pg_temp.oc_lineas(p_ped bigint)
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT COALESCE(jsonb_object_agg(x.k || CASE WHEN x.n > 1 THEN '#' || x.n ELSE '' END, x.v), '{}'::jsonb)
    FROM (SELECT format('%s|%s|%s|%s', pi.producto_id, CASE WHEN pi.combo_id IS NULL THEN 'S' ELSE 'C' END,
                        pi.cantidad, pi.precio_unitario) AS k,
                 row_number() OVER (PARTITION BY pi.producto_id, pi.combo_id, pi.cantidad, pi.precio_unitario
                                    ORDER BY pi.id) AS n,
                 jsonb_build_object('o', pi.origen_precio, 'l', pi.precio_lista_al_crear, 'd', pi.descuento_pct,
                                    'e', pi.grupo_precio_escala_id) AS v
            FROM public.pedido_items pi WHERE pi.pedido_id = p_ped) x;
$fn$;

-- Compara una línea con lo esperado (los números, como números).
CREATE OR REPLACE FUNCTION pg_temp.oc_es(p_f text[], p_que text, p_lineas jsonb, p_clave text,
                                         p_origen text, p_lista numeric, p_desc numeric, p_escala bigint DEFAULT NULL)
RETURNS text[] LANGUAGE sql AS $fn$
  SELECT pg_temp.oc_si(p_f,
    p_lineas ? p_clave
      AND p_lineas->p_clave = jsonb_build_object('o', p_origen, 'l', p_lista, 'd', p_desc, 'e', p_escala),
    format('%s: se esperaba %s lista %s desc %s escala %s y quedó %s', p_que, COALESCE(p_origen, 'NULL'), p_lista, p_desc,
           COALESCE(p_escala::text, 'NULL'), COALESCE(p_lineas->>p_clave, 'sin la línea en ' || p_lineas::text)));
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_nuevo(p_cli bigint, p_user uuid, p_items jsonb)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb := pg_temp.oc_alta(p_cli, p_user, p_items);
BEGIN
  IF NOT pg_temp.oc_ok(v_res) THEN
    RAISE EXCEPTION 'no se pudo dar de alta el pedido: %', v_res;
  END IF;
  PERFORM pg_temp.oc_registrar((v_res->>'pedido_id')::bigint, p_user);
  RETURN (v_res->>'pedido_id')::bigint;
END
$fn$;

-- La edición de la pantalla: la RPC y después el origen. Devuelve {antes, despues} de registrar.
CREATE OR REPLACE FUNCTION pg_temp.oc_editar(p_ped bigint, p_user uuid, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb := pg_temp.oc_edit(p_ped, p_user, p_items); v_antes jsonb;
BEGIN
  IF NOT pg_temp.oc_ok(v_res) THEN
    RAISE EXCEPTION 'la edición no pasó: %', v_res;
  END IF;
  v_antes := pg_temp.oc_lineas(p_ped);
  PERFORM pg_temp.oc_registrar(p_ped, p_user);
  RETURN jsonb_build_object('antes', v_antes, 'despues', pg_temp.oc_lineas(p_ped));
END
$fn$;

-- Una línea conservada: igual antes y después de registrar el origen (C9).
CREATE OR REPLACE FUNCTION pg_temp.oc_conserva(p_f text[], p_que text, p_ed jsonb, p_clave text,
                                               p_origen text, p_lista numeric, p_desc numeric, p_escala bigint DEFAULT NULL)
RETURNS text[] LANGUAGE sql AS $fn$
  SELECT pg_temp.oc_es(pg_temp.oc_es(p_f, p_que || ' (al editar)', p_ed->'antes', p_clave, p_origen, p_lista, p_desc, p_escala),
                       p_que || ' (tras registrar el origen)', p_ed->'despues', p_clave, p_origen, p_lista, p_desc, p_escala);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_k(p_prod bigint, p_cant int, p_precio numeric, p_que text DEFAULT 'S')
RETURNS text LANGUAGE sql AS $fn$
  SELECT format('%s|%s|%s|%s', p_prod, p_que, p_cant, p_precio::numeric(10,2));
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_total_es(p_f text[], p_que text, p_ped bigint, p_total numeric)
RETURNS text[] LANGUAGE sql AS $fn$
  SELECT pg_temp.oc_si(p_f,
    (SELECT p.total - p.cargo_envio FROM public.pedidos p WHERE p.id = p_ped) = p_total
    AND (SELECT sum(pi.subtotal) FROM public.pedido_items pi WHERE pi.pedido_id = p_ped) = p_total,
    format('%s: el total no es %s sino %s', p_que, p_total, (SELECT p.total FROM public.pedidos p WHERE p.id = p_ped)));
$fn$;

-- Un combo excluyente de A + W a 150, y sus dos líneas a 75.
CREATE OR REPLACE FUNCTION pg_temp.oc_combo(p_user uuid, p_a bigint, p_w bigint)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE
  v_j jsonb;
BEGIN
  PERFORM pg_temp.oc_como(p_user);
  v_j := public.guardar_combo(jsonb_build_object(
           'nombre', 'ZZ ensayo origen combo', 'precio', 150, 'fecha_inicio', public._tablero_hoy() - 1,
           'combina_escalas', false,
           'componentes', jsonb_build_array(jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(p_a)),
                                            jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(p_w)))));
  PERFORM pg_temp.oc_reset();
  IF NOT pg_temp.oc_ok(v_j) THEN
    RAISE EXCEPTION 'el combo no se creó: %', v_j;
  END IF;
  RETURN (v_j->>'id')::bigint;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_en_combo(p_combo bigint, p_a bigint, p_w bigint)
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_array(
    pg_temp.oc_v(p_a, 1, 75) || jsonb_build_object('combo_id', p_combo, 'precio_sin_combo_unitario', 100),
    pg_temp.oc_v(p_w, 1, 75) || jsonb_build_object('combo_id', p_combo, 'precio_sin_combo_unitario', 100));
$fn$;

-- ===========================================================================
-- CASOS
-- ===========================================================================
-- C1 y C2: la lista cambia y se agrega otro producto.
CREATE OR REPLACE FUNCTION pg_temp.oc_cambio_lista(c jsonb, p_nueva numeric)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'ed')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); b bigint := pg_temp.oc_prod(c, 'b', 50); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 2, 100), 'lista', 100, 0);
  PERFORM pg_temp.oc_lista(a, p_nueva);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(b, 1, 50)));
  f := pg_temp.oc_conserva(f, 'la línea vieja', r, pg_temp.oc_k(a, 2, 100), 'lista', 100, 0);
  f := pg_temp.oc_conserva(f, 'la agregada', r, pg_temp.oc_k(b, 1, 50), 'lista', 50, 0);
  RETURN pg_temp.oc_total_es(f, 'con la agregada', v_ped, 250);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c1(c jsonb) RETURNS text[] LANGUAGE sql AS
  $fn$ SELECT pg_temp.oc_cambio_lista(c, 90) $fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c2(c jsonb) RETURNS text[] LANGUAGE sql AS
  $fn$ SELECT pg_temp.oc_cambio_lista(c, 120) $fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c3(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; s bigint := (c->>'suc')::bigint;
  a bigint := pg_temp.oc_prod(c, 'a'); b bigint := pg_temp.oc_prod(c, 'b', 50); v_ped bigint; r jsonb; v_g bigint; v_e bigint;
BEGIN
  v_g := pg_temp.oc_grupo(s, ARRAY[a], '[{"min": 12, "precio": 80}]');
  SELECT id INTO v_e FROM public.grupo_precio_escalas WHERE grupo_precio_id = v_g;
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 12, 80)));
  f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 12, 80), 'mayorista', 100, 20, v_e);
  PERFORM pg_temp.oc_lista(a, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 12, 80), pg_temp.oc_v(b, 1, 50)));
  f := pg_temp.oc_conserva(f, 'la línea con escala', r, pg_temp.oc_k(a, 12, 80), 'mayorista', 100, 20, v_e);
  f := pg_temp.oc_total_es(f, 'la escala', v_ped, 1010);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 6, 80)));
  f := pg_temp.oc_conserva(f, 'con menos cantidad que la escala', r, pg_temp.oc_k(a, 6, 80), 'mayorista', 100, 20, v_e);
  DELETE FROM public.grupo_precio_escalas WHERE id = v_e;
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 5, 80)));
  RETURN pg_temp.oc_conserva(f, 'con la escala borrada', r, pg_temp.oc_k(a, 5, 80), 'mayorista', 100, 20, NULL);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c4(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; v_cli bigint := (c->>'cli')::bigint;
  a bigint := pg_temp.oc_prod(c, 'a'); b bigint := pg_temp.oc_prod(c, 'b', 50); d bigint := pg_temp.oc_prod(c, 'd');
  v_ped bigint; r jsonb;
BEGIN
  UPDATE public.productos SET categoria = 'ZZ ensayo origen otra' WHERE id = d;
  UPDATE public.clientes SET descuento_porcentaje = 10 WHERE id = v_cli;
  INSERT INTO public.cliente_descuentos_categoria (cliente_id, categoria, descuento_porcentaje)
  VALUES (v_cli, 'ZZ ensayo origen otra', 20);
  v_ped := pg_temp.oc_nuevo(v_cli, u, jsonb_build_array(pg_temp.oc_v(a, 2, 90), pg_temp.oc_v(d, 1, 80)));
  f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 2, 90), 'desc_cliente', 100, 10);
  f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(d, 1, 80), 'desc_categoria', 100, 20);
  PERFORM pg_temp.oc_lista(a, 95);
  PERFORM pg_temp.oc_lista(d, 110);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2, 90), pg_temp.oc_v(d, 1, 80), pg_temp.oc_v(b, 1, 45)));
  f := pg_temp.oc_conserva(f, 'la del descuento del cliente', r, pg_temp.oc_k(a, 2, 90), 'desc_cliente', 100, 10);
  f := pg_temp.oc_conserva(f, 'la del descuento del rubro', r, pg_temp.oc_k(d, 1, 80), 'desc_categoria', 100, 20);
  f := pg_temp.oc_es(f, 'la agregada', r->'despues', pg_temp.oc_k(b, 1, 45), 'desc_cliente', 50, 10);
  RETURN pg_temp.oc_total_es(f, 'los descuentos', v_ped, 305);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c5(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; a bigint := pg_temp.oc_prod(c, 'a'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  PERFORM pg_temp.oc_lista(a, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2, 90)));
  f := pg_temp.oc_conserva(f, 'al precio de hoy', r, pg_temp.oc_k(a, 2, 90), 'lista', 90, 0);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2, 81)));
  f := pg_temp.oc_es(f, 'a un precio a mano', r->'antes', pg_temp.oc_k(a, 2, 81), 'desconocido', 90, 10);
  f := pg_temp.oc_es(f, 'a un precio a mano, registrado', r->'despues', pg_temp.oc_k(a, 2, 81), 'manual', 90, 10);
  RETURN pg_temp.oc_total_es(f, 'el precio nuevo', v_ped, 162);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c6(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); b bigint := pg_temp.oc_prod(c, 'b'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  PERFORM pg_temp.oc_lista(b, 70);
  -- B entra al precio que tiene A: la foto de A no es suya.
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(b, 1, 70)));
  f := pg_temp.oc_conserva(f, 'la nueva a lista', r, pg_temp.oc_k(b, 1, 70), 'lista', 70, 0);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(b, 1, 70)));
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(b, 1, 70), pg_temp.oc_v(a, 1, 100)));
  RETURN pg_temp.oc_conserva(f, 'la que se sacó y volvió', r, pg_temp.oc_k(a, 1, 100), 'lista', 100, 0);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c7(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); w bigint := pg_temp.oc_prod(c, 'w'); b bigint := pg_temp.oc_prod(c, 'b', 50);
  v_combo bigint; v_ped bigint; r jsonb; v_base jsonb;
BEGIN
  v_combo := pg_temp.oc_combo(u, a, w);
  v_base := pg_temp.oc_en_combo(v_combo, a, w);
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, v_base || jsonb_build_array(pg_temp.oc_v(a, 2)));
  f := pg_temp.oc_es(f, 'el alta (combo)', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 1, 75, 'C'), 'combo', 100, 25);
  f := pg_temp.oc_es(f, 'el alta (suelta)', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 2, 100), 'lista', 100, 0);
  PERFORM pg_temp.oc_lista(a, 125);
  r := pg_temp.oc_editar(v_ped, u, v_base || jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(b, 1, 50)));
  f := pg_temp.oc_conserva(f, 'la del combo', r, pg_temp.oc_k(a, 1, 75, 'C'), 'combo', 100, 25);
  f := pg_temp.oc_conserva(f, 'la suelta', r, pg_temp.oc_k(a, 2, 100), 'lista', 100, 0);
  f := pg_temp.oc_total_es(f, 'combo y suelta', v_ped, 400);
  -- La suelta pasa al precio de la del combo: es otra línea, con la lista de hoy.
  r := pg_temp.oc_editar(v_ped, u, v_base || jsonb_build_array(pg_temp.oc_v(a, 2, 75)));
  f := pg_temp.oc_conserva(f, 'la del combo, con la suelta al mismo precio', r, pg_temp.oc_k(a, 1, 75, 'C'), 'combo', 100, 25);
  RETURN pg_temp.oc_es(f, 'la suelta al precio de la del combo', r->'despues', pg_temp.oc_k(a, 2, 75), 'manual', 125, 40);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c8(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); b bigint := pg_temp.oc_prod(c, 'b', 50); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2, 80)));
  f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 2, 80), 'manual', 100, 20);
  PERFORM pg_temp.oc_lista(a, 80);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2, 80), pg_temp.oc_v(b, 1, 50)));
  RETURN pg_temp.oc_conserva(f, 'el precio a mano', r, pg_temp.oc_k(a, 2, 80), 'manual', 100, 20);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c9(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; a bigint := pg_temp.oc_prod(c, 'a'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  PERFORM pg_temp.oc_lista(a, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 3)));
  PERFORM pg_temp.oc_registrar(v_ped, u);
  f := pg_temp.oc_es(f, 'registrar dos veces', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 3, 100), 'lista', 100, 0);
  PERFORM pg_temp.oc_lista(a, 130);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 1)));
  RETURN pg_temp.oc_conserva(f, 'la segunda edición, con otra lista', r, pg_temp.oc_k(a, 1, 100), 'lista', 100, 0);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c10(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); d bigint := pg_temp.oc_prod(c, 'd'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(d, 2, 90)));
  -- A, de antes de que se guardara el origen; D, un alta que no llegó a registrarlo.
  UPDATE public.pedido_items SET origen_precio = NULL, precio_lista_al_crear = NULL, descuento_pct = NULL
   WHERE pedido_id = v_ped AND producto_id = a;
  UPDATE public.pedido_items SET origen_precio = 'desconocido' WHERE pedido_id = v_ped AND producto_id = d;
  PERFORM pg_temp.oc_lista(a, 125);
  PERFORM pg_temp.oc_lista(d, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(d, 2, 90)));
  f := pg_temp.oc_es(f, 'sin origen ni lista', r->'antes', pg_temp.oc_k(a, 2, 100), 'desconocido', 125, 20);
  f := pg_temp.oc_es(f, 'desconocido (al editar)', r->'antes', pg_temp.oc_k(d, 2, 90), 'desconocido', 100, 10);
  RETURN pg_temp.oc_es(f, 'desconocido (tras registrar)', r->'despues', pg_temp.oc_k(d, 2, 90), 'manual', 100, 10);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c11(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; a bigint := pg_temp.oc_prod(c, 'a'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2), pg_temp.oc_v(a, 3)));
  UPDATE public.pedido_items SET origen_precio = 'manual', precio_lista_al_crear = 125, descuento_pct = 20
   WHERE pedido_id = v_ped AND cantidad = 3;
  PERFORM pg_temp.oc_lista(a, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 3), pg_temp.oc_v(a, 2)));
  f := pg_temp.oc_conserva(f, 'la más vieja', r, pg_temp.oc_k(a, 2, 100), 'lista', 100, 0);
  RETURN pg_temp.oc_conserva(f, 'la otra, con la foto de la más vieja', r, pg_temp.oc_k(a, 3, 100), 'lista', 100, 0);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c12(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; a bigint := pg_temp.oc_prod(c, 'a'); v_ped bigint;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  UPDATE public.productos SET precio = 90, costo_promedio = 35 WHERE id = a;
  PERFORM pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 5)));
  f := pg_temp.oc_si(f, (SELECT costo_unitario_al_crear = 35 FROM public.pedido_items WHERE pedido_id = v_ped),
                     'el costo congelado no es el de hoy (35)');
  f := pg_temp.oc_si(f, (SELECT stock = 495 FROM public.productos WHERE id = a), 'el stock no es 495');
  RETURN pg_temp.oc_total_es(f, 'la edición', v_ped, 500);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c13(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); g bigint := pg_temp.oc_prod(c, 'g'); v_ped bigint; r jsonb;
BEGIN
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 2)));
  -- Un regalo sin promoción que el pedido ya tenía (el alta no lo acepta; la edición lo conserva).
  INSERT INTO public.pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, es_bonificacion, sucursal_id)
  VALUES (v_ped, g, 1, 0, 0, true, (c->>'suc')::bigint);
  PERFORM pg_temp.oc_lista(g, 90);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 2),
         pg_temp.oc_v(g, 1, 0) || jsonb_build_object('es_bonificacion', true)));
  RETURN pg_temp.oc_conserva(f, 'el regalo', r, pg_temp.oc_k(g, 1, 0), 'bonificacion', 90, 100);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c14(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid; s bigint := (c->>'suc')::bigint;
  a bigint; v_ped bigint; r jsonb; v_g bigint; v_e bigint; v_precio numeric;
BEGIN
  FOREACH v_precio IN ARRAY ARRAY[100, 120, 95]::numeric[] LOOP
    a := pg_temp.oc_prod(c, 'a ' || v_precio);
    v_g := pg_temp.oc_grupo(s, ARRAY[a], '[{"min": 12, "precio": 80}]');
    SELECT id INTO v_e FROM public.grupo_precio_escalas WHERE grupo_precio_id = v_g;
    v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, jsonb_build_array(pg_temp.oc_v(a, 12, 80)));
    f := pg_temp.oc_es(f, 'el alta', pg_temp.oc_lineas(v_ped), pg_temp.oc_k(a, 12, 80), 'mayorista', 100, 20, v_e);
    PERFORM pg_temp.oc_lista(a, 120);
    r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 9, v_precio)));
    IF v_precio = 100 THEN
      f := pg_temp.oc_conserva(f, 'a la lista de la venta', r, pg_temp.oc_k(a, 9, 100), 'lista', 100, 0);
    ELSIF v_precio = 120 THEN
      f := pg_temp.oc_conserva(f, 'a la lista de hoy', r, pg_temp.oc_k(a, 9, 120), 'lista', 120, 0);
    ELSE
      f := pg_temp.oc_es(f, 'a un precio a mano', r->'despues', pg_temp.oc_k(a, 9, 95), 'manual', 120, 20.83);
    END IF;
    f := pg_temp.oc_total_es(f, 'sin la escala', v_ped, 9 * v_precio);
  END LOOP;
  RETURN f;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.oc_caso_c15(c jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; u uuid := (c->>'adm')::uuid;
  a bigint := pg_temp.oc_prod(c, 'a'); w bigint := pg_temp.oc_prod(c, 'w'); b bigint := pg_temp.oc_prod(c, 'b', 125);
  v_combo bigint; v_ped bigint; r jsonb;
BEGIN
  v_combo := pg_temp.oc_combo(u, a, w);
  v_ped := pg_temp.oc_nuevo((c->>'cli')::bigint, u, pg_temp.oc_en_combo(v_combo, a, w));
  PERFORM pg_temp.oc_lista(a, 120);
  r := pg_temp.oc_editar(v_ped, u, jsonb_build_array(pg_temp.oc_v(a, 1, 100), pg_temp.oc_v(b, 1, 100)));
  f := pg_temp.oc_conserva(f, 'la que salió del combo', r, pg_temp.oc_k(a, 1, 100), 'lista', 100, 0);
  RETURN pg_temp.oc_es(f, 'otro producto a ese precio', r->'despues', pg_temp.oc_k(b, 1, 100), 'manual', 125, 20);
END
$fn$;

DO $ensayo$
DECLARE
  v_suc bigint; v_admin uuid; v_prev uuid; v_cli bigint; v_ctx jsonb; v_caso text; v_pasada text; v_out text[];
  v_fallas text[] := '{}';
BEGIN
  SELECT s.id,
         (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
           WHERE us.sucursal_id = s.id AND pf.rol = 'admin' AND pf.activo ORDER BY us.usuario_id LIMIT 1),
         (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
           WHERE us.sucursal_id = s.id AND pf.rol = 'preventista' AND pf.activo ORDER BY us.usuario_id LIMIT 1)
    INTO v_suc, v_admin, v_prev
    FROM sucursales s
   WHERE s.activa
     AND EXISTS (SELECT 1 FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
                  WHERE us.sucursal_id = s.id AND pf.rol = 'preventista' AND pf.activo)
   ORDER BY s.id LIMIT 1;
  -- Un cliente que el preventista puede operar y sin descuentos.
  SELECT id INTO v_cli FROM clientes cl
   WHERE sucursal_id = v_suc AND activo AND tipo_factura_default IS DISTINCT FROM 'VB'
     AND NOT EXISTS (SELECT 1 FROM cliente_preventistas cp WHERE cp.cliente_id = cl.id) AND NOT COALESCE(reservado_admin, false)
     AND COALESCE(descuento_porcentaje, 0) = 0
     AND NOT EXISTS (SELECT 1 FROM cliente_descuentos_categoria d WHERE d.cliente_id = cl.id)
   ORDER BY id LIMIT 1;
  IF v_admin IS NULL OR v_prev IS NULL OR v_cli IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · hace falta una sucursal activa con un admin, un preventista y un cliente sin asignar';
  END IF;
  v_ctx := jsonb_build_object('suc', v_suc, 'adm', v_admin, 'cli', v_cli);

  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', v_suc::text)::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  PERFORM set_config('app.omitir_minimo_venta', '1', true);

  FOREACH v_caso IN ARRAY ARRAY['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11', 'c12', 'c13', 'c14', 'c15'] LOOP
    -- C1 y C2 también con el preventista (el corte de las 15:30, en 24:00): el precio pasa por la política.
    FOREACH v_pasada IN ARRAY CASE WHEN v_caso IN ('c1', 'c2') THEN ARRAY['', '/prev'] ELSE ARRAY[''] END LOOP
      v_out := NULL;
      BEGIN
        PERFORM pg_temp.oc_reset();
        PERFORM pg_temp.oc_como(v_admin);
        PERFORM pg_temp.oc_corte(TIME '24:00');
        EXECUTE format('SELECT pg_temp.oc_caso_%s($1)', v_caso) INTO v_out
          USING v_ctx || jsonb_build_object('ed', CASE v_pasada WHEN '' THEN v_admin ELSE v_prev END);
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE EXCEPTION USING ERRCODE = 'ZZ001';
      EXCEPTION
        WHEN SQLSTATE 'ZZ001' THEN NULL;
        WHEN OTHERS THEN v_fallas := v_fallas || format('%s%s · error: %s', upper(v_caso), v_pasada, SQLERRM);
      END;
      v_fallas := v_fallas || ARRAY(SELECT upper(v_caso) || v_pasada || ' · ' || left(x, 260) FROM unnest(v_out) x);
    END LOOP;
  END LOOP;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION E'ENSAYO FALLÓ (% fallas):\n- %', cardinality(v_fallas), array_to_string(v_fallas, E'\n- ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · C1 a C15';
END
$ensayo$;
