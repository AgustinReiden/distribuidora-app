-- Ensayo de #1816 (F8): en la edición, el precio guardado por debajo del piso de hoy se conserva
-- sólo hasta la cantidad que se guardó a ese precio.
--
-- Decisión del dueño del 19/12 («Hasta la cantidad guardada»): como D20 para un producto sin
-- lista, el precio guardado que hoy queda bajo el piso vale para las unidades que ya estaban a ese
-- precio (o a uno menor). Las unidades de más cumplen el piso de hoy, o lo edita un admin. Con la
-- misma cantidad o menos nada cambia. El admin no tiene tope. Se suma a la regla que ya estaba
-- (venta-B1, E3 de test-precio-servidor-1138-1139.sql): si un grupo del producto se achica, el
-- precio guardado no se conserva.
--
-- Cómo cuenta: por producto y por unidad, no por renglón. Una unidad nueva a un precio p bajo el
-- piso de hoy necesita una unidad guardada a p o menos (el guardado más bajo justifica uno más
-- alto, nunca al revés). Un renglón es un solo precio: si el renglón entero va al precio guardado
-- con más cantidad, se rechaza entero; lo extra a lista en otro renglón del mismo producto pasa.
--
-- Pedido base de cada caso: V a lista 100, sin grupo, dado de alta por el editor (2 × 100) y
-- llevado por el admin a 2 × 50 (exento). El editor no-admin es el preventista con el corte de
-- las 15:30 fijado en 24:00; cada caso Q se repite con el encargado (/enc, corte en 00:00), como
-- E1-E6 de test-precio-servidor-1138-1139.sql (#1178).
--
-- [F] falla sin la migración y pasa con ella; [R] pasa antes y después.
--   Q1 · [R] la misma cantidad al precio guardado (2 × 50): pasa.
--   Q2 · [R] menos cantidad (1 × 50): pasa.
--   Q3 · [F] más cantidad al precio guardado (10 × 50): rechazo con el piso, sin efectos.
--   Q4 · [R] más cantidad con el renglón entero a lista (10 × 100): pasa.
--   Q5 · [R] lo guardado en su renglón y lo extra en otro a lista (2 × 50 + 8 × 100): pasa.
--   Q6 · [F] lo extra en otro renglón bajo el piso, aunque más caro que el guardado
--            (2 × 50 + 1 × 60): rechazo, sin efectos.
--   Q7 · [R] la misma cantidad con el precio subido pero todavía bajo el piso (2 × 60): pasa.
--   Q8 · dos precios guardados (el admin deja 2 × 50 + 3 × 70):
--            [R] los mismos renglones pasan; [F] 5 × 50 se rechaza (3 unidades bajan de 70 a 50).
--   Q9 · grupo con escala 12 → 80 y lista 100 (el admin deja A 6 × 70 + B 6 × 80):
--            [F] A 7 × 70 + B 6 × 80 se rechaza (el grupo no se achica, pero A crece a 70);
--            [R] A 7 × 80 + B 6 × 80 pasa (la escala de hoy).
--   Q10 · [F] el tope es lo que queda guardado: bajar a 1 × 50 pasa, y volver a 2 × 50 en otra
--            edición se rechaza.
--   Q11 · [R] el admin con más cantidad al precio guardado (10 × 50): pasa.
--   Q12 · combos excluyentes y regalos, contra precio_fuera_de_politica directo (V 10 × 50 guardado;
--         un combo excluyente con V, combina_escalas = false):
--            [F] V 10 × 50 suelta + V × 10 en el combo con su precio sin combo en 50: rechazo (20
--                unidades a 50 con 10 guardadas: el cupo no se usa una vez por grupo);
--            [R] lo mismo con la línea del combo a lista (sin combo 100): pasa;
--            [R] V 10 × 50 + un regalo V × 10: pasa (el regalo no cuenta entre las nuevas);
--            [F] con un regalo V × 10 GUARDADO, V 20 × 50 se rechaza (tampoco cuenta entre las
--                guardadas).
-- Los casos E1-E6 de test-precio-servidor-1138-1139.sql siguen en ese ensayo, sin cambios.
--
-- Punto abierto (fuera de esta tarea): un grupo DESACTIVADO cuyo precio de escala se conserva al
-- bajar la cantidad; la regla de arriba no lo mira.
--
-- Corre sobre la base de CI con la semilla (scripts/ci/semilla-ensayos.sql): una sucursal activa
-- con admin, preventista y dos clientes sin asignar. Si la sucursal no tiene encargado, el ensayo
-- crea uno (como test-duplicado-roles-tope-1816.sql): la pasada /enc corre siempre. Cada caso en un subbloque revertido, y todo
-- termina en un RAISE: no deja rastro. Veredicto en el mensaje: 'ENSAYO OK' o 'ENSAYO FALLÓ'.
--
--   psql "$DATABASE_URL" -f scripts/test-precio-cantidad-guardada-1816.sql

CREATE OR REPLACE FUNCTION pg_temp.pq_hoy()
RETURNS date LANGUAGE sql AS $fn$
  SELECT public._tablero_hoy();
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_si(p_f text[], p_ok boolean, p_msg text)
RETURNS text[] LANGUAGE sql AS $fn$
  SELECT CASE WHEN COALESCE(p_ok, false) THEN p_f ELSE p_f || p_msg END;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_reset()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('app.stock_origen', '', true);
  PERFORM set_config('app.stock_ref_tipo', '', true);
  PERFORM set_config('app.stock_ref_id', '', true);
  PERFORM set_config('app.stock_user_id', '', true);
  PERFORM set_config('app.stock_pedido_item_id', '', true);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_como(p_user uuid)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
END
$fn$;

-- Un producto sintético con un lote (90 días, 100, p_restante vivas) y p_bolsa sin lote.
CREATE OR REPLACE FUNCTION pg_temp.pq_prod(p_suc bigint, p_admin uuid, p_cat text, p_precio numeric DEFAULT 100,
                                           p_bolsa int DEFAULT 20, p_restante int DEFAULT 50)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE
  v_prod   bigint;
  v_compra bigint;
BEGIN
  INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id, categoria)
  VALUES ('ZZ ensayo 1816 ' || p_cat, p_precio, p_bolsa + p_restante, 30, p_suc, 'ZZ ensayo 1816 ' || p_cat)
  RETURNING id INTO v_prod;
  IF p_restante > 0 THEN
    INSERT INTO public.compras (sucursal_id, estado, usuario_id)
    VALUES (p_suc, 'recibida', p_admin) RETURNING id INTO v_compra;
    INSERT INTO public.producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad,
                                       cantidad_restante, usuario_id, compra_id)
    VALUES (v_prod, p_suc, pg_temp.pq_hoy() + 90, 100, p_restante, p_admin, v_compra);
  END IF;
  RETURN v_prod;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_grupo(p_suc bigint, p_prods bigint[], p_escalas jsonb)
RETURNS bigint LANGUAGE plpgsql AS $fn$
DECLARE
  v_g bigint; e jsonb;
BEGIN
  INSERT INTO public.grupos_precio (nombre, sucursal_id, activo)
  VALUES ('ZZ ensayo 1816', p_suc, true) RETURNING id INTO v_g;
  INSERT INTO public.grupo_precio_productos (grupo_precio_id, producto_id, sucursal_id)
  SELECT v_g, d, p_suc FROM unnest(p_prods) d;
  FOR e IN SELECT * FROM jsonb_array_elements(p_escalas) LOOP
    INSERT INTO public.grupo_precio_escalas (grupo_precio_id, cantidad_minima, precio_unitario, sucursal_id)
    VALUES (v_g, (e->>'min')::int, (e->>'precio')::numeric, p_suc);
  END LOOP;
  RETURN v_g;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_v(p_prod bigint, p_cant int, p_precio numeric DEFAULT 100)
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_total(p_items jsonb)
RETURNS numeric LANGUAGE sql AS $fn$
  SELECT COALESCE(SUM((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric), 0)
    FROM jsonb_array_elements(p_items) e;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_alta(p_cli bigint, p_user uuid, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.pq_como(p_user);
  v_res := public.crear_pedido_completo(
    p_cliente_id => p_cli, p_total => pg_temp.pq_total(p_items), p_usuario_id => p_user, p_items => p_items,
    p_notas => 'ensayo 1816', p_tipo_factura => 'ZZ');
  PERFORM pg_temp.pq_reset();
  RETURN v_res;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_edit(p_ped bigint, p_user uuid, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.pq_como(p_user);
  v_res := public.actualizar_pedido_items(p_ped, p_items, p_user);
  PERFORM pg_temp.pq_reset();
  RETURN v_res;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_ok(p_res jsonb)
RETURNS boolean LANGUAGE sql AS $fn$
  SELECT COALESCE((p_res->>'success')::boolean, false);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_rechazo(p_res jsonb, p_patron text)
RETURNS boolean LANGUAGE sql AS $fn$
  SELECT NOT pg_temp.pq_ok(p_res) AND COALESCE(p_res->'errores'->>0, '') LIKE p_patron;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_pedido(p_res jsonb, p_que text)
RETURNS bigint LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT pg_temp.pq_ok(p_res) THEN
    RAISE EXCEPTION 'no se pudo preparar %: %', p_que, p_res;
  END IF;
  RETURN (p_res->>'pedido_id')::bigint;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_fotos(p_prods bigint[])
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_object_agg(pr.id::text, jsonb_build_object(
           'stock', pr.stock,
           'lotes', COALESCE((SELECT jsonb_agg(l.cantidad_restante ORDER BY l.fecha_vencimiento, l.id)
                                FROM public.producto_lotes l WHERE l.producto_id = pr.id), '[]'::jsonb)))
    FROM public.productos pr WHERE pr.id = ANY(p_prods);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_estado_ped(p_ped bigint, p_prods bigint[])
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_object(
    'lineas', (SELECT COALESCE(jsonb_agg(jsonb_build_array(pi.producto_id, pi.cantidad, pi.precio_unitario,
                                                          COALESCE(pi.es_bonificacion, false)) ORDER BY pi.id), '[]'::jsonb)
                 FROM public.pedido_items pi WHERE pi.pedido_id = p_ped),
    'total', (SELECT total FROM public.pedidos WHERE id = p_ped),
    'fotos', pg_temp.pq_fotos(p_prods));
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_pat_piso() RETURNS text LANGUAGE sql AS
  $fn$ SELECT 'El precio de % está por debajo del que permite la lista para este pedido (%). Solo un admin puede cargar otro precio.%' $fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_edit_rechazada(p_f text[], p_que text, p_ped bigint, p_user uuid, p_items jsonb,
                                                     p_prods bigint[])
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := p_f; v_e0 jsonb; v_e1 jsonb; v_res jsonb;
BEGIN
  v_e0 := pg_temp.pq_estado_ped(p_ped, p_prods);
  v_res := pg_temp.pq_edit(p_ped, p_user, p_items);
  v_e1 := pg_temp.pq_estado_ped(p_ped, p_prods);
  f := pg_temp.pq_si(f, pg_temp.pq_rechazo(v_res, pg_temp.pq_pat_piso()),
                     format('%s: se esperaba el rechazo por el piso y dio %s', p_que, v_res));
  f := pg_temp.pq_si(f, v_e1 = v_e0, format('%s: la edición rechazada dejó efectos: antes %s, después %s', p_que, v_e0, v_e1));
  RETURN f;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_edit_pasa(p_f text[], p_que text, p_ped bigint, p_user uuid, p_items jsonb)
RETURNS text[] LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  v_res := pg_temp.pq_edit(p_ped, p_user, p_items);
  RETURN pg_temp.pq_si(p_f, pg_temp.pq_ok(v_res), format('%s: se esperaba que pase y dio %s', p_que, v_res));
END
$fn$;

-- El corte de las 15:30 del preventista, fijado reescribiendo la constante de
-- actualizar_pedido_items (el molde de test-precio-servidor-1138-1139.sql, #1178). Se llama sólo
-- dentro del subbloque revertido de un caso.
CREATE OR REPLACE FUNCTION pg_temp.pq_corte(p_corte time)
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

-- El pedido base: V (lista 100) dado de alta por el editor a 2 × 100 y llevado por el admin a
-- p_items_admin (por defecto 2 × 50). Devuelve {ped, v}.
CREATE OR REPLACE FUNCTION pg_temp.pq_base(c jsonb, p_items_admin jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  s bigint := (c->>'suc')::bigint; a uuid := (c->>'adm')::uuid;
  v bigint := pg_temp.pq_prod(s, a, 'v');
  v_ped bigint; v_res jsonb;
BEGIN
  v_ped := pg_temp.pq_pedido(pg_temp.pq_alta((c->>'cli')::bigint, (c->>'ed')::uuid,
                                             jsonb_build_array(pg_temp.pq_v(v, 2))), 'el alta del pedido base');
  v_res := pg_temp.pq_edit(v_ped, a, COALESCE(p_items_admin, jsonb_build_array(pg_temp.pq_v(v, 2, 50))));
  IF NOT pg_temp.pq_ok(v_res) THEN
    RAISE EXCEPTION 'el admin no pudo poner su precio: %', v_res;
  END IF;
  RETURN jsonb_build_object('ped', v_ped, 'v', v);
END
$fn$;

-- ===========================================================================
-- CASOS
-- ===========================================================================
CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q1(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'la misma cantidad al precio guardado', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 2, 50)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q2(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'menos cantidad al precio guardado', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 1, 50)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q3(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_rechazada(f, 'más cantidad al precio guardado (10 × 50)', v_ped, (c->>'ed')::uuid,
                                 jsonb_build_array(pg_temp.pq_v(v, 10, 50)), ARRAY[v]);
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q4(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'más cantidad con el renglón entero a lista', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 10, 100)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q5(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'lo guardado en su renglón y lo extra en otro a lista', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 2, 50), pg_temp.pq_v(v, 8, 100)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q6(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_rechazada(f, 'lo extra en otro renglón bajo el piso (2 × 50 + 1 × 60)', v_ped, (c->>'ed')::uuid,
                                 jsonb_build_array(pg_temp.pq_v(v, 2, 50), pg_temp.pq_v(v, 1, 60)), ARRAY[v]);
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q7(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'la misma cantidad con el precio subido, todavía bajo el piso', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 2, 60)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q8(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; s bigint := (c->>'suc')::bigint; a uuid := (c->>'adm')::uuid;
  v bigint := pg_temp.pq_prod(s, a, 'q8');
  v_ped bigint; v_res jsonb;
BEGIN
  v_ped := pg_temp.pq_pedido(pg_temp.pq_alta((c->>'cli')::bigint, (c->>'ed')::uuid,
                                             jsonb_build_array(pg_temp.pq_v(v, 5))), 'el alta de Q8');
  v_res := pg_temp.pq_edit(v_ped, a, jsonb_build_array(pg_temp.pq_v(v, 2, 50), pg_temp.pq_v(v, 3, 70)));
  IF NOT pg_temp.pq_ok(v_res) THEN
    RAISE EXCEPTION 'el admin no pudo poner sus dos precios: %', v_res;
  END IF;
  f := pg_temp.pq_edit_rechazada(f, 'dos precios guardados (2 × 50 + 3 × 70) y todo a 50 (5 × 50)', v_ped, (c->>'ed')::uuid,
                                 jsonb_build_array(pg_temp.pq_v(v, 5, 50)), ARRAY[v]);
  f := pg_temp.pq_edit_pasa(f, 'dos precios guardados, los mismos renglones', v_ped, (c->>'ed')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 2, 50), pg_temp.pq_v(v, 3, 70)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q9(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; s bigint := (c->>'suc')::bigint; a uuid := (c->>'adm')::uuid;
  pa bigint := pg_temp.pq_prod(s, a, 'q9 a'); pb bigint := pg_temp.pq_prod(s, a, 'q9 b');
  v_ped bigint; v_res jsonb;
BEGIN
  PERFORM pg_temp.pq_grupo(s, ARRAY[pa, pb], '[{"min": 12, "precio": 80}]');
  v_ped := pg_temp.pq_pedido(pg_temp.pq_alta((c->>'cli')::bigint, (c->>'ed')::uuid,
             jsonb_build_array(pg_temp.pq_v(pa, 6, 80), pg_temp.pq_v(pb, 6, 80))), 'el alta de Q9');
  v_res := pg_temp.pq_edit(v_ped, a, jsonb_build_array(pg_temp.pq_v(pa, 6, 70), pg_temp.pq_v(pb, 6, 80)));
  IF NOT pg_temp.pq_ok(v_res) THEN
    RAISE EXCEPTION 'el admin no pudo poner su precio en el grupo: %', v_res;
  END IF;
  f := pg_temp.pq_edit_rechazada(f, 'grupo: A crece al precio del admin (7 × 70 + 6 × 80)', v_ped, (c->>'ed')::uuid,
         jsonb_build_array(pg_temp.pq_v(pa, 7, 70), pg_temp.pq_v(pb, 6, 80)), ARRAY[pa, pb]);
  f := pg_temp.pq_edit_pasa(f, 'grupo: A crece a la escala de hoy (7 × 80 + 6 × 80)', v_ped, (c->>'ed')::uuid,
         jsonb_build_array(pg_temp.pq_v(pa, 7, 80), pg_temp.pq_v(pb, 6, 80)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q10(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'bajar a 1 × 50', v_ped, (c->>'ed')::uuid, jsonb_build_array(pg_temp.pq_v(v, 1, 50)));
  f := pg_temp.pq_edit_rechazada(f, 'volver a 2 × 50 después de bajar a 1', v_ped, (c->>'ed')::uuid,
                                 jsonb_build_array(pg_temp.pq_v(v, 2, 50)), ARRAY[v]);
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q11(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; b jsonb := pg_temp.pq_base(c);
  v bigint := (b->>'v')::bigint; v_ped bigint := (b->>'ped')::bigint;
BEGIN
  f := pg_temp.pq_edit_pasa(f, 'el admin con más cantidad al precio guardado', v_ped, (c->>'adm')::uuid,
                            jsonb_build_array(pg_temp.pq_v(v, 10, 50)));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

-- Q12: la regla misma, sin el resto de la edición (el combo y su prorrateo los validan otras
-- funciones). NULL = pasa; un texto = el rechazo.
CREATE OR REPLACE FUNCTION pg_temp.pq_regla(c jsonb, p_ped bigint, p_items jsonb)
RETURNS text LANGUAGE sql AS $fn$
  SELECT public.precio_fuera_de_politica(p_items, (c->>'cli')::bigint, (c->>'suc')::bigint, p_ped);
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.pq_caso_q12(c jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  f text[] := '{}'; s bigint := (c->>'suc')::bigint; a uuid := (c->>'adm')::uuid;
  b jsonb; v bigint; w bigint; v_ped bigint; v_combo bigint; v_j jsonb; v_r text; v_cols text; v_fila jsonb;
BEGIN
  b := pg_temp.pq_base(c, NULL);
  v := (b->>'v')::bigint; v_ped := (b->>'ped')::bigint;
  -- El admin deja V 10 × 50.
  v_j := pg_temp.pq_edit(v_ped, a, jsonb_build_array(pg_temp.pq_v(v, 10, 50)));
  IF NOT pg_temp.pq_ok(v_j) THEN
    RAISE EXCEPTION 'el admin no pudo dejar V 10 × 50: %', v_j;
  END IF;
  w := pg_temp.pq_prod(s, a, 'q12 w');
  PERFORM pg_temp.pq_como(a);
  v_j := public.guardar_combo(jsonb_build_object(
           'nombre', 'ZZ ensayo 1816 combo', 'precio', 150, 'fecha_inicio', pg_temp.pq_hoy() - 1,
           'combina_escalas', false,
           'componentes', jsonb_build_array(jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(v)),
                                            jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(w)))));
  PERFORM pg_temp.pq_reset();
  IF NOT pg_temp.pq_ok(v_j) THEN
    RAISE EXCEPTION 'el combo excluyente no se creó: %', v_j;
  END IF;
  v_combo := (v_j->>'id')::bigint;

  v_r := pg_temp.pq_regla(c, v_ped, jsonb_build_array(
           pg_temp.pq_v(v, 10, 50),
           pg_temp.pq_v(v, 10, 40) || jsonb_build_object('combo_id', v_combo, 'precio_sin_combo_unitario', 50)));
  f := pg_temp.pq_si(f, v_r LIKE pg_temp.pq_pat_piso(),
                     format('V 10 × 50 suelta + V × 10 en el combo excluyente a 50: se esperaba el rechazo y dio %s',
                            COALESCE(v_r, 'NULL (pasa)')));
  v_r := pg_temp.pq_regla(c, v_ped, jsonb_build_array(
           pg_temp.pq_v(v, 10, 50),
           pg_temp.pq_v(v, 10, 75) || jsonb_build_object('combo_id', v_combo, 'precio_sin_combo_unitario', 100)));
  f := pg_temp.pq_si(f, v_r IS NULL,
                     format('V 10 × 50 suelta + V × 10 en el combo a lista: se esperaba que pase y dio %s', v_r));
  v_r := pg_temp.pq_regla(c, v_ped, jsonb_build_array(
           pg_temp.pq_v(v, 10, 50),
           pg_temp.pq_v(v, 10, 0) || jsonb_build_object('es_bonificacion', true)));
  f := pg_temp.pq_si(f, v_r IS NULL,
                     format('V 10 × 50 + un regalo V × 10: se esperaba que pase y dio %s', v_r));

  -- Un regalo V × 10 guardado en el pedido, sin los triggers de la línea (sólo lo lee la regla;
  -- el caso se revierte entero).
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols
    FROM pg_attribute
   WHERE attrelid = 'public.pedido_items'::regclass AND attnum > 0 AND NOT attisdropped
     AND attname <> 'id' AND attgenerated = '' AND attidentity = '';
  SELECT to_jsonb(pi) || jsonb_build_object('cantidad', 10, 'precio_unitario', 0, 'subtotal', 0,
                                            'es_bonificacion', true, 'origen_precio', 'bonificacion')
    INTO v_fila
    FROM public.pedido_items pi WHERE pi.pedido_id = v_ped AND pi.producto_id = v ORDER BY pi.id LIMIT 1;
  -- Lo diferido de las ediciones de arriba corre ahora: con eventos pendientes no se puede
  -- apagar los triggers (Q12 es el último caso, y el ensayo termina en un RAISE).
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE public.pedido_items DISABLE TRIGGER USER;
  EXECUTE format('INSERT INTO public.pedido_items (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.pedido_items, $1)',
                 v_cols) USING v_fila;
  ALTER TABLE public.pedido_items ENABLE TRIGGER USER;
  v_r := pg_temp.pq_regla(c, v_ped, jsonb_build_array(pg_temp.pq_v(v, 20, 50)));
  f := pg_temp.pq_si(f, v_r LIKE pg_temp.pq_pat_piso(),
                     format('con un regalo V × 10 guardado, V 20 × 50: se esperaba el rechazo y dio %s',
                            COALESCE(v_r, 'NULL (pasa)')));
  RETURN jsonb_build_object('fallas', to_jsonb(f));
END
$fn$;

DO $ensayo1816$
DECLARE
  v_admin   uuid;
  v_prev    uuid;
  v_enc     uuid;
  v_suc     bigint;
  v_cliente bigint;
  v_ctx     jsonb;
  v_caso    text;
  v_pasada  text;
  v_out     jsonb;
  v_fallas  text[] := '{}';
  v_notas   text[] := '{}';
BEGIN
  SELECT s.id,
         (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
           WHERE us.sucursal_id = s.id AND pf.rol = 'admin' AND pf.activo ORDER BY us.usuario_id LIMIT 1),
         (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
           WHERE us.sucursal_id = s.id AND pf.rol = 'preventista' AND pf.activo ORDER BY us.usuario_id LIMIT 1),
         (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
           WHERE us.sucursal_id = s.id AND pf.rol = 'encargado' AND pf.activo ORDER BY us.usuario_id LIMIT 1)
    INTO v_suc, v_admin, v_prev, v_enc
    FROM sucursales s
   WHERE s.activa
   ORDER BY (SELECT count(DISTINCT pf.rol) FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
              WHERE us.sucursal_id = s.id AND pf.activo AND pf.rol IN ('admin', 'preventista', 'encargado')) DESC,
            s.id
   LIMIT 1;
  -- Un cliente que el preventista puede operar y SIN descuentos.
  SELECT id INTO v_cliente FROM clientes cl
   WHERE sucursal_id = v_suc AND activo AND tipo_factura_default IS DISTINCT FROM 'VB'
     AND NOT EXISTS (SELECT 1 FROM cliente_preventistas cp WHERE cp.cliente_id = cl.id) AND NOT COALESCE(reservado_admin, false)
     AND COALESCE(descuento_porcentaje, 0) = 0
     AND NOT EXISTS (SELECT 1 FROM cliente_descuentos_categoria d WHERE d.cliente_id = cl.id)
   ORDER BY id LIMIT 1;
  IF v_admin IS NULL OR v_prev IS NULL OR v_cliente IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · hace falta una sucursal activa con un admin, un preventista y un cliente sin asignar';
  END IF;
  -- Sin encargado en la sucursal, uno del ensayo (se va con el RAISE del final).
  IF v_enc IS NULL THEN
    v_enc := gen_random_uuid();
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v_enc, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'pq-' || v_enc || '@ensayo.invalid', jsonb_build_object('rol', 'encargado', 'sucursal_id', v_suc),
            jsonb_build_object('nombre', 'ZZ ensayo 1816 encargado'), now(), now());
    v_notas := v_notas || 'encargado creado por el ensayo'::text;
    IF NOT EXISTS (SELECT 1 FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
                    WHERE us.usuario_id = v_enc AND us.sucursal_id = v_suc AND pf.rol = 'encargado' AND pf.activo) THEN
      RAISE EXCEPTION 'ENSAYO FALLÓ · el encargado creado por el ensayo no quedó activo en la sucursal %', v_suc;
    END IF;
  END IF;

  v_ctx := jsonb_build_object('suc', v_suc, 'adm', v_admin, 'prev', v_prev, 'enc', v_enc, 'ed', v_prev,
                              'cli', v_cliente);

  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', v_suc::text)::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  PERFORM set_config('app.omitir_minimo_venta', '1', true);

  FOREACH v_caso IN ARRAY ARRAY['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10', 'q11', 'q12'] LOOP
    -- Q11 es del admin y Q12 mira la regla directo: una sola pasada.
    FOREACH v_pasada IN ARRAY CASE WHEN v_caso NOT IN ('q11', 'q12')
                                   THEN ARRAY['', '/enc'] ELSE ARRAY[''] END LOOP
      v_out := NULL;
      BEGIN
        PERFORM pg_temp.pq_reset();
        PERFORM pg_temp.pq_como(v_admin);
        PERFORM pg_temp.pq_corte(CASE v_pasada WHEN '' THEN TIME '24:00' ELSE TIME '00:00' END);
        EXECUTE format('SELECT pg_temp.pq_caso_%s($1)', v_caso) INTO v_out
          USING CASE v_pasada WHEN '' THEN v_ctx ELSE v_ctx || jsonb_build_object('ed', v_enc) END;
        RAISE EXCEPTION USING ERRCODE = 'ZZ001';
      EXCEPTION
        WHEN SQLSTATE 'ZZ001' THEN NULL;
        WHEN OTHERS THEN v_fallas := v_fallas || format('%s%s · error: %s', upper(v_caso), v_pasada, SQLERRM);
      END;
      IF v_out IS NOT NULL THEN
        v_fallas := v_fallas || ARRAY(SELECT upper(v_caso) || v_pasada || ' · ' || left(x, 260)
                                        FROM jsonb_array_elements_text(COALESCE(v_out->'fallas', '[]')) x);
      END IF;
    END LOOP;
  END LOOP;

  v_notas := v_notas || 'Q1-Q10 con el preventista (corte 24:00) y con el encargado (/enc, corte 00:00)'::text;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION E'ENSAYO FALLÓ (% fallas):\n- %\nnotas: %',
      cardinality(v_fallas), array_to_string(v_fallas, E'\n- '), array_to_string(v_notas, ' | ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · Q1 Q2 Q3 Q4 Q5 Q6 Q7 Q8 Q9 Q10 Q11 Q12 · notas: %', array_to_string(v_notas, ' | ');
END
$ensayo1816$;
