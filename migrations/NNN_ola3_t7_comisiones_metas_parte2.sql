-- =========================================================================
-- NNN · COMISIONES Y METAS, PARTE 2 DE 2: LA SIMULACIÓN, EL ORIGEN DEL PRECIO,
--       LAS METAS Y LA RED (ola 3, tarjeta T7 de #1677; #1690, #1551, #1554 y
--       #1522)
--
-- Ensayo: scripts/test-ola3-t7-comisiones-metas.sql, con las dos partes. Va
-- después de la parte 1 (sus premisas lo piden). Se aplica en LF. DDL de tabla:
-- una columna en politicas_comerciales y la policy de metas propias; sus LOCK
-- van al principio, NOWAIT.
--
-- 3 · D11 (reportes-R5, decisión del dueño del 26/11): el % de la simulación de
--     comisiones del gerencial pasa a politicas_comerciales
--     (comision_pct_simulacion, 2 de semilla, de 0 a 100). Es reservado (como
--     los otros % de comisión): lo da politica_comercial_reservada() a admin y
--     encargado, y lo cambia sólo el admin (actualizar_comision_pct_simulacion).
--     reporte_gerencial lo devuelve en kpis.comision_pct_default
--     (_comision_pct_simulacion). En la Red (decisión del dueño del 28/11), la
--     simulación usa el % de la sucursal de cada venta: kpis.comision_simulacion
--     (base y venta) y, por vendedor, comision_simulada_base y _venta. Ejemplo:
--     Tucumán 2 %, Taco Pozo 3 %: $ 100.000 de cada una simulan $ 2.000 y
--     $ 3.000 ($ 5.000). Con una sucursal elegida, su %.
-- 4 · SEG-03 / VTA-09 (decisión del dueño del 27/11): el origen del precio de
--     cada línea lo calcula siempre el server. registrar_origen_precio_items
--     ignora lo que manda el teléfono (p_origenes queda en la firma por los
--     bundles viejos) y etiqueta con _origen_precio_de_lineas: escala del
--     pedido (mayorista), descuento del cliente o de su categoría, lista o
--     manual. La escala de una línea mayorista también la pone el server.
-- 5 · Com-B7 (decisiones del dueño del 27/11 y del 28/11): un pedido que es
--     consumo de un empleado, con cualquier pago con adelanto de sueldo (total o
--     parcial), queda afuera ENTERO de todas las metas: monto, unidades,
--     cobertura y clientes nuevos, sin proporciones (_metas_logrado). Ejemplo:
--     3 u. por $ 3.000 con $ 1.500 de adelanto: 0 u. y $ 0. La comisión sigue
--     sin comisionar sólo la parte pagada con adelanto (_comision_lineas).
-- 6 · Com-B8 (decisión del dueño del 27/11): un pedido entregado de $ 0 (sólo
--     regalo o sólo canje) no cuenta como cliente atendido para la meta de
--     cobertura. Y para la de clientes nuevos (decisión del 28/11), el cliente
--     es nuevo en la fecha de su primer pedido de más de $ 0 o de su primer
--     pago a cuenta: un pedido de $ 0 el 05/11 y un pago a cuenta el 10/12 lo
--     hacen nuevo en diciembre, del vendedor de su primer pedido; sin ningún
--     pedido, del preventista asignado hoy (libre o reservado: de nadie).
--     Pago a cuenta es la plata que el cliente dejó desde su ficha: el pago que
--     NACE con a_cuenta (registrar_pago_cliente_fifo_impl y el combinado; la
--     reposición de una salvedad copia la marca), no el crédito que después se
--     marca a_cuenta al aplicarlo entero (el cobro de una boleta cancelada, el de
--     una NC), que conserva su fecha y mudaba al cliente nuevo de mes. Lo guarda
--     pagos.a_cuenta_al_cargar, que pone un trigger al insertar y que un UPDATE
--     no cambia. Los pagos de antes salen de su alta en audit_logs
--     (_pago_nacio_a_cuenta): con la clave a_cuenta, lo que diga; un alta de antes
--     de que existiera la columna (sin la clave) nació a cuenta si es la forma del
--     excedente de la ficha de registrar_pago_cliente_fifo_impl: suelta, sin nota
--     de crédito y con la nota «[saldo a favor]» (decisión del dueño del 28/11: se
--     decide por cómo nació, no por la marca que le quedó). En prod, el 28/11, los
--     8.825 pagos tienen su alta; nacen a cuenta 103: 97 con la clave y 6 del
--     excedente (3 hoy con la marca y 3 sin ella; de 4 clientes, a ninguno le
--     cambian el mes ni el vendedor como cliente nuevo). Los otros 2 con la marca
--     y sin la clave son créditos de NC y quedan afuera. No se toca ninguna
--     función de cobros.
-- 7 · REP-7: calcular_comisiones sin sucursales usa _sucursales_red() (las
--     activas asignadas), no todas las asignadas.
-- 8 · Com-B6 (1562-b5): avance_metas_preventista y la policy de metas propias
--     piden que quien llama esté activo y actúe como preventista
--     (es_preventista(), que da false a un desactivado) o sea admin.
--
-- Lo que NO hace: no toca las funciones de rendiciones ni de cobros (T5), ni
-- liquidar_empleado, previsualizar_liquidacion o _liquidacion_lineas (T6).
-- La venta con adelanto de un preventista: hoy no la puede cargar directo (el
-- alta y el cobro de boleta sólo aceptan formas dinerarias; el FIFO de la ficha
-- es de admin y encargado), y lo que queda (el saldo a favor que nació de un
-- adelanto lo absorbe una boleta nueva) va aparte: toca cobros.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.politicas_comerciales IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE public.metas_preventista IN ACCESS EXCLUSIVE MODE NOWAIT;
-- La columna a_cuenta_al_cargar y su trigger.
LOCK TABLE public.pagos IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- Premisas: la parte 1 aplicada y los cuerpos vivos de producción en la 559.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  -- La parte 1, tal como la deja (su _comision_lineas: la usa calcular_comisiones).
  IF to_regclass('public.perfil_rol_cambios') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pedidos'::regclass
                     AND attname = 'vendido_at' AND NOT attisdropped)
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public._comision_lineas(bigint[])'::regprocedure)
        IS DISTINCT FROM '4563ea3111bbc6ee675bf77fdad882a9' THEN
    RAISE EXCEPTION 'mig NNN parte 2 · falta la parte 1 (o cambió): aplicarla antes';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_origen_precio_items(bigint,jsonb,uuid)', '9af0909f1c443bd99b6ecb18a31399d8'),
    ('public.calcular_comisiones(date,date,bigint[])', '0fa0f2d20cb2c11e7148dab78759b8b0'),
    ('public.avance_metas_preventista(uuid,date)', '5d64af98e70b244b8735a95e55a02702'),
    ('public._metas_logrado(bigint[])', '927a1b715a4a28eb08a8b9669c38c9db'),
    ('public.politica_comercial_reservada()', '2fdac527fd48c3e1c33fb1419bb6a9c9'),
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)', 'fca2960bba46ae5a515a08fafa3da9fa'),
    -- La que se llama sin tocarse.
    ('public._sucursales_red()', '4a78724955d5f6d24b995cf53581b5f3')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass
                AND attname = 'a_cuenta_al_cargar' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'mig NNN · ya está aplicada (existe pagos.a_cuenta_al_cargar)';
  END IF;
  -- El relleno sale del alta de cada pago en la auditoría: si a un pago a cuenta le falta, no se inventa.
  IF EXISTS (SELECT 1 FROM public.pagos g
              WHERE g.a_cuenta
                AND NOT EXISTS (SELECT 1 FROM public.audit_logs a
                                 WHERE a.tabla = 'pagos' AND a.accion = 'INSERT' AND a.registro_id = g.id::text)) THEN
    RAISE EXCEPTION 'mig NNN · hay pagos a cuenta sin su alta en audit_logs: no se puede saber si nacieron a cuenta';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.politicas_comerciales'::regclass
                AND attname = 'comision_pct_simulacion' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'mig NNN · ya está aplicada (existe politicas_comerciales.comision_pct_simulacion)';
  END IF;
  -- La policy de metas propias es la de siempre.
  SELECT pg_get_expr(polqual, polrelid) INTO v FROM pg_policy
   WHERE polrelid = 'public.metas_preventista'::regclass AND polname = 'metas_preventista_propio_select';
  IF v IS DISTINCT FROM '(preventista_id = auth.uid())' THEN
    RAISE EXCEPTION 'mig NNN · metas_preventista_propio_select cambió (%): rehacer sobre lo vigente', v;
  END IF;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE OR REPLACE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig NNN · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- =========================================================================
-- 3 · D11: el % de la simulación del gerencial, en la política comercial
-- =========================================================================
-- Constante: no reescribe la tabla. El techo deja afuera el NaN.
ALTER TABLE public.politicas_comerciales
  ADD COLUMN comision_pct_simulacion numeric(5,2) NOT NULL DEFAULT 2,
  ADD CONSTRAINT politicas_comision_pct_simulacion_rango
    CHECK (comision_pct_simulacion >= 0 AND comision_pct_simulacion <= 100);
COMMENT ON COLUMN public.politicas_comerciales.comision_pct_simulacion IS
  'D11 (reportes-R5): el % plano con que el gerencial simula la comisión. Reservado: lo da politica_comercial_reservada().';
-- Reservada: authenticated lee la tabla columna por columna y esta no se le concede.

DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE EXECUTE ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

CREATE FUNCTION public.actualizar_comision_pct_simulacion(p_pct numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  -- D11: como los otros % de comisión, lo cambia sólo el admin.
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar el porcentaje de la simulación de comisiones'
      USING ERRCODE = '42501';
  END IF;
  -- El techo también deja afuera el NaN.
  IF p_pct IS NULL OR NOT (p_pct >= 0 AND p_pct <= 100) THEN
    RAISE EXCEPTION 'El porcentaje de la simulación va de 0 a 100' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, comision_pct_simulacion, actualizado_por, actualizado_en)
  VALUES (v_sucursal, round(p_pct, 2), auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET comision_pct_simulacion = EXCLUDED.comision_pct_simulacion,
        actualizado_por         = EXCLUDED.actualizado_por,
        actualizado_en          = EXCLUDED.actualizado_en;
  RETURN round(p_pct, 2);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.actualizar_comision_pct_simulacion(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_comision_pct_simulacion(numeric) TO authenticated, service_role;

-- El % de la simulación de un conjunto de sucursales: el que tienen todas; si
-- difieren (la Red), el de la sucursal activa; sin fila, 2.
CREATE FUNCTION public._comision_pct_simulacion(p_sucursales bigint[])
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  WITH v AS (
    SELECT s.id, COALESCE(pc.comision_pct_simulacion, 2) AS pct
      FROM unnest(p_sucursales) AS s(id)
      LEFT JOIN public.politicas_comerciales pc ON pc.sucursal_id = s.id
  )
  SELECT CASE
           WHEN (SELECT count(DISTINCT v.pct) FROM v) = 1 THEN (SELECT min(v.pct) FROM v)
           ELSE COALESCE((SELECT v.pct FROM v WHERE v.id = public.current_sucursal_id()), 2)
         END;
$function$;
REVOKE EXECUTE ON FUNCTION public._comision_pct_simulacion(bigint[]) FROM PUBLIC, anon, authenticated;

DO $gerencial$
DECLARE
  v_def text := pg_get_functiondef('public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
    $a$'comision_pct_default', 2,$a$,
    $n$'comision_pct_default', public._comision_pct_simulacion(v_sucursales),$n$,
    1, 'reporte_gerencial: el % de la simulación');
  -- Decisión del dueño del 28/11: en la Red, cada venta simula con el % de su
  -- sucursal. La sucursal de cada venta en ped, en las notas (nca), en los
  -- renglones (it, también los de las notas) y en la base de comisión (nc).
  v_def := pg_temp.parche(v_def,
    $a$    SELECT id, cliente_id, usuario_id, total, monto_pagado, fecha, forma_pago, estado_pago,
$a$,
    $n$    SELECT id, cliente_id, usuario_id, total, monto_pagado, fecha, forma_pago, estado_pago, sucursal_id,
$n$, 1, 'reporte_gerencial: la sucursal en ped');
  v_def := pg_temp.parche(v_def,
    $a$  nca AS (SELECT nota_credito_id, fecha, cliente_id, tipo_factura,$a$,
    $n$  nca AS (SELECT nota_credito_id, fecha, cliente_id, tipo_factura, sucursal_id,$n$,
    1, 'reporte_gerencial: la sucursal en nca');
  v_def := pg_temp.parche(v_def,
    $a$            FROM ncl GROUP BY nota_credito_id, fecha, cliente_id, tipo_factura),$a$,
    $n$            FROM ncl GROUP BY nota_credito_id, fecha, cliente_id, tipo_factura, sucursal_id),$n$,
    1, 'reporte_gerencial: la sucursal en el GROUP BY de nca');
  v_def := pg_temp.parche(v_def,
    $a$           ELSE 0 END AS costo_bonif
    FROM ped p
$a$,
    $n$           ELSE 0 END AS costo_bonif,
           p.sucursal_id AS suc_venta
    FROM ped p
$n$, 1, 'reporte_gerencial: la sucursal en it');
  v_def := pg_temp.parche(v_def,
    $a$           NULL, false, 1, 0, 0
      FROM ncl n
$a$,
    $n$           NULL, false, 1, 0, 0, n.sucursal_id
      FROM ncl n
$n$, 1, 'reporte_gerencial: la sucursal en las notas de it');
  v_def := pg_temp.parche(v_def,
    $a$    SELECT pe.usuario_id,
           -- B16 v3 (#1545)$a$,
    $n$    SELECT pe.usuario_id, pe.sucursal_id,
           -- B16 v3 (#1545)$n$,
    1, 'reporte_gerencial: la sucursal en nc');
  v_def := pg_temp.parche(v_def,
    $a$  k_nc AS (SELECT COALESCE(SUM(total),0) AS base_comision FROM nc),$a$,
    $n$  -- El % de la simulación de cada sucursal del reporte.
  pct_sim AS (SELECT s.id, COALESCE(pc.comision_pct_simulacion, 2) AS pct
      FROM unnest(v_sucursales) AS s(id)
      LEFT JOIN politicas_comerciales pc ON pc.sucursal_id = s.id),
  k_nc AS (SELECT COALESCE(SUM(nc.total),0) AS base_comision,
      COALESCE(SUM(nc.total * ps.pct / 100),0) AS comision_simulada_base
      FROM nc LEFT JOIN pct_sim ps ON ps.id = nc.sucursal_id),
  k_sim AS (SELECT
      (SELECT COALESCE(SUM(p.venta_prod * ps.pct / 100),0) FROM ped p JOIN pct_sim ps ON ps.id = p.sucursal_id)
      - (SELECT COALESCE(SUM(a.total * ps.pct / 100),0) FROM nca a JOIN pct_sim ps ON ps.id = a.sucursal_id)
      AS comision_simulada_venta),$n$,
    1, 'reporte_gerencial: la simulación por sucursal');
  v_def := pg_temp.parche(v_def,
    $a$  v_ent AS (SELECT usuario_id, COUNT(DISTINCT pedido_id) AS pedidos, SUM(subtotal) AS venta,$a$,
    $n$  v_ent AS (SELECT usuario_id, COUNT(DISTINCT pedido_id) AS pedidos, SUM(subtotal) AS venta,
      SUM(subtotal * (SELECT ps.pct FROM pct_sim ps WHERE ps.id = it.suc_venta) / 100) AS sim_venta,$n$,
    1, 'reporte_gerencial: la simulación de la venta por vendedor');
  v_def := pg_temp.parche(v_def,
    $a$  v_nc AS (SELECT usuario_id, SUM(total) AS base_nc FROM nc GROUP BY usuario_id),$a$,
    $n$  v_nc AS (SELECT nc.usuario_id, SUM(nc.total) AS base_nc, SUM(nc.total * ps.pct / 100) AS sim_nc
      FROM nc LEFT JOIN pct_sim ps ON ps.id = nc.sucursal_id GROUP BY nc.usuario_id),$n$,
    1, 'reporte_gerencial: la simulación de la base por vendedor');
  v_def := pg_temp.parche(v_def,
    $a$      CASE WHEN pf.id IS NULL THEN 0 ELSE COALESCE(n.base_nc, 0) END AS base_nc
$a$,
    $n$      CASE WHEN pf.id IS NULL THEN 0 ELSE COALESCE(n.base_nc, 0) END AS base_nc,
      ROUND(COALESCE(e.sim_venta, 0), 2) AS comision_simulada_venta,
      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base
$n$, 1, 'reporte_gerencial: la simulación en vendedores');
  v_def := pg_temp.parche(v_def,
    $a$'comision_pct_default', public._comision_pct_simulacion(v_sucursales),$a$,
    $n$'comision_pct_default', public._comision_pct_simulacion(v_sucursales),
        'comision_simulacion', jsonb_build_object(
          'por_sucursal', (SELECT count(DISTINCT pct) > 1 FROM pct_sim),
          'base', round(kc.comision_simulada_base, 2),
          'venta', (SELECT round(k_sim.comision_simulada_venta, 2) FROM k_sim)),$n$,
    1, 'reporte_gerencial: la simulación en kpis');
  EXECUTE v_def;
END
$gerencial$;

-- =========================================================================
-- 4 · SEG-03 / VTA-09: el origen del precio lo calcula el server
-- =========================================================================
-- Para cada línea de un pedido, el origen que explica su precio con lo que el
-- server sabe: la lista al crearla (precio_lista_al_crear), las escalas activas
-- del pedido (las mismas reglas que precio_piso_linea: el total del grupo y
-- los productos distintos que llegan a su mínimo) y el descuento del cliente
-- (el de su categoría, o el general). NULL: la línea no se toca (combo o regalo).
CREATE FUNCTION public._origen_precio_de_lineas(p_pedido_id bigint)
RETURNS TABLE(item_id bigint, origen text, escala_id bigint)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  WITH ped AS (
    SELECT p.id, p.sucursal_id, p.cliente_id FROM pedidos p WHERE p.id = p_pedido_id
  ),
  lin AS (
    SELECT pi.id, pi.producto_id, pi.cantidad, pi.precio_unitario, pi.precio_lista_al_crear AS lista,
           pi.combo_id, COALESCE(pi.es_bonificacion, false) AS regalo, prod.categoria
      FROM pedido_items pi
      JOIN ped ON ped.id = pi.pedido_id
      LEFT JOIN productos prod ON prod.id = pi.producto_id
  ),
  -- #1191: las unidades de un combo excluyente no cuentan para ninguna escala.
  excl AS (
    SELECT c.id
      FROM combos c JOIN ped ON c.sucursal_id = ped.sucursal_id
     WHERE c.id IN (SELECT lin.combo_id FROM lin WHERE lin.combo_id IS NOT NULL)
       AND NOT COALESCE((SELECT f.combina_escalas FROM pedido_combos f
                          WHERE f.pedido_id = ped.id AND f.combo_id = c.id AND f.sucursal_id = ped.sucursal_id),
                        c.combina_escalas)
  ),
  ventas AS (
    SELECT lin.producto_id, SUM(lin.cantidad) AS cantidad
      FROM lin
     WHERE NOT lin.regalo AND lin.producto_id IS NOT NULL
       AND (lin.combo_id IS NULL OR lin.combo_id NOT IN (SELECT excl.id FROM excl))
     GROUP BY lin.producto_id
  ),
  esc AS (
    SELECT lin.id AS item_id, es.id AS escala_id,
           CASE WHEN COALESCE(mo.precio_unitario_override, 0) > 0 THEN mo.precio_unitario_override
                ELSE es.precio_unitario END AS precio
      FROM lin
      CROSS JOIN ped
      JOIN grupo_precio_productos gp ON gp.producto_id = lin.producto_id AND gp.sucursal_id = ped.sucursal_id
      JOIN grupos_precio g ON g.id = gp.grupo_precio_id AND g.sucursal_id = ped.sucursal_id AND COALESCE(g.activo, true)
      JOIN grupo_precio_escalas es ON es.grupo_precio_id = g.id AND COALESCE(es.activo, true)
      LEFT JOIN LATERAL (
        SELECT m.precio_unitario_override FROM grupo_precio_escala_minimos m
         WHERE m.escala_id = es.id AND m.producto_id = lin.producto_id
         ORDER BY m.id LIMIT 1) mo ON true
     WHERE lin.combo_id IS NULL AND NOT lin.regalo
       -- regla 1: el total del grupo llega al mínimo de la escala.
       AND (SELECT COALESCE(SUM(v.cantidad), 0) FROM ventas v
             WHERE v.producto_id IN (SELECT g2.producto_id FROM grupo_precio_productos g2
                                      WHERE g2.grupo_precio_id = g.id AND g2.sucursal_id = ped.sucursal_id))
           >= COALESCE(es.cantidad_minima, 0)
       -- regla 3: los productos distintos que llegan a su mínimo por producto.
       AND (SELECT count(*) FROM ventas v
             WHERE v.producto_id IN (SELECT g2.producto_id FROM grupo_precio_productos g2
                                      WHERE g2.grupo_precio_id = g.id AND g2.sucursal_id = ped.sucursal_id)
               AND v.cantidad > 0
               AND v.cantidad >= COALESCE((SELECT m.cantidad_minima_por_item FROM grupo_precio_escala_minimos m
                                            WHERE m.escala_id = es.id AND m.producto_id = v.producto_id
                                            ORDER BY m.id LIMIT 1), 0))
           >= GREATEST(1, COALESCE(es.min_productos_distintos, 1))
  ),
  mejor AS (
    SELECT DISTINCT ON (esc.item_id) esc.item_id, esc.escala_id, esc.precio
      FROM esc WHERE esc.precio > 0
     ORDER BY esc.item_id, esc.precio, esc.escala_id
  ),
  dto AS (
    SELECT lin.id AS item_id, cat.pct AS pct_cat, COALESCE(cl.descuento_porcentaje, 0) AS pct_gral
      FROM lin
      CROSS JOIN ped
      LEFT JOIN clientes cl ON cl.id = ped.cliente_id AND cl.sucursal_id = ped.sucursal_id
      LEFT JOIN LATERAL (
        SELECT COALESCE(d.descuento_porcentaje, 0) AS pct FROM cliente_descuentos_categoria d
         WHERE d.cliente_id = ped.cliente_id
           AND NULLIF(lin.categoria, '') IS NOT NULL
           AND upper(trim(COALESCE(d.categoria, ''))) = upper(trim(lin.categoria))
         ORDER BY d.id LIMIT 1) cat ON true
  ),
  calc AS (
    SELECT lin.*, mj.escala_id AS mj_escala, mj.precio AS mj_precio,
           COALESCE(dto.pct_cat, dto.pct_gral) AS pct, dto.pct_cat IS NOT NULL AS de_categoria
      FROM lin
      LEFT JOIN mejor mj ON mj.item_id = lin.id
      LEFT JOIN dto ON dto.item_id = lin.id
  ),
  et AS (
    SELECT c.id,
           CASE
             WHEN c.combo_id IS NOT NULL OR c.regalo THEN NULL
             WHEN c.lista IS NULL OR c.lista <= 0 THEN 'desconocido'
             WHEN c.mj_precio < c.lista
                  AND (c.precio_unitario = c.mj_precio
                       OR (c.pct > 0 AND c.precio_unitario = round(c.mj_precio * (1 - c.pct / 100), 2)))
               THEN 'mayorista'
             WHEN c.pct > 0 AND c.precio_unitario = round(c.lista * (1 - c.pct / 100), 2)
               THEN CASE WHEN c.de_categoria THEN 'desc_categoria' ELSE 'desc_cliente' END
             WHEN c.precio_unitario = c.lista THEN 'lista'
             ELSE 'manual'
           END AS origen,
           c.mj_escala
      FROM calc c
  )
  SELECT et.id, et.origen, CASE WHEN et.origen = 'mayorista' THEN et.mj_escala END
    FROM et;
$function$;
REVOKE EXECUTE ON FUNCTION public._origen_precio_de_lineas(bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.registrar_origen_precio_items(p_pedido_id bigint, p_origenes jsonb, p_perfil_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid          uuid := auth.uid();
  v_caller       uuid;
  v_dueno        uuid;
  v_sucursal     bigint;
  v_actualizados integer := 0;
BEGIN
  SELECT usuario_id, sucursal_id INTO v_dueno, v_sucursal
  FROM pedidos WHERE id = p_pedido_id;

  IF v_dueno IS NULL AND v_sucursal IS NULL THEN
    RAISE EXCEPTION 'Pedido % inexistente', p_pedido_id USING ERRCODE = 'no_data_found';
  END IF;

  -- #1329: con sesion manda la sesion. p_perfil_id es del server (el bot), y el
  -- pedido tiene que ser de la sucursal activa.
  IF v_uid IS NOT NULL AND (p_perfil_id <> auth.uid()
                            OR v_sucursal IS DISTINCT FROM current_sucursal_id()) THEN
    RAISE EXCEPTION 'Sin permiso para registrar el origen del precio de este pedido'
      USING ERRCODE = '42501';
  END IF;

  v_caller := COALESCE(v_uid, p_perfil_id);

  IF NOT (es_encargado_o_admin() OR (v_caller IS NOT NULL AND v_caller = v_dueno)) THEN
    RAISE EXCEPTION 'Sin permiso para registrar el origen del precio de este pedido'
      USING ERRCODE = '42501';
  END IF;

  -- SEG-03 / VTA-09 (decisión del dueño del 27/11): el origen de cada línea lo
  -- calcula el server (_origen_precio_de_lineas); lo que manda el teléfono
  -- (p_origenes) se ignora, y queda en la firma por los bundles viejos. Sólo
  -- las líneas que el alta dejó sin determinar (las de lista, regalo y combo ya
  -- las etiquetó completar_origen_precio_item). La escala de una línea
  -- mayorista también la pone el server.
  UPDATE pedido_items pi
     SET origen_precio          = o.origen,
         grupo_precio_escala_id = CASE WHEN o.origen = 'mayorista' THEN o.escala_id
                                       ELSE pi.grupo_precio_escala_id END
    FROM public._origen_precio_de_lineas(p_pedido_id) o
   WHERE pi.id = o.item_id
     AND pi.pedido_id = p_pedido_id
     AND (pi.origen_precio IS NULL OR pi.origen_precio = 'desconocido')
     AND o.origen IS NOT NULL
     AND o.origen IS DISTINCT FROM pi.origen_precio;
  GET DIAGNOSTICS v_actualizados = ROW_COUNT;

  RETURN jsonb_build_object('success', true, 'actualizados', v_actualizados);
END;
$function$;

-- =========================================================================
-- 5, 6 · Com-B7 y Com-B8: las metas
-- =========================================================================
-- El pago a cuenta de la ficha: el que nace con a_cuenta (decisión del dueño del
-- 28/11). Un crédito que se marca a_cuenta después, al aplicarlo entero (el cobro
-- de una boleta cancelada, el de una NC), no lo es.
ALTER TABLE public.pagos ADD COLUMN a_cuenta_al_cargar boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.pagos.a_cuenta_al_cargar IS
  'Clientes nuevos (#1690, decisión del dueño del 28/11): el pago nació con a_cuenta (la plata que el cliente dejó desde su ficha). Lo pone trg_pagos_zzzz_a_cuenta_al_cargar; un UPDATE no lo cambia.';

-- Los pagos de antes: su alta en la auditoría dice si nacieron a cuenta.
CREATE FUNCTION public._pago_nacio_a_cuenta(p_alta jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $function$
  -- Con la clave a_cuenta (las altas desde que existe la columna), lo que diga.
  -- Sin la clave, el alta es de antes y la plata de la ficha nació como el
  -- excedente de registrar_pago_cliente_fifo_impl: suelta, sin nota de crédito y
  -- con la nota «[saldo a favor]» (decisión del dueño del 28/11). El crédito de
  -- una NC, nunca.
  SELECT CASE
           WHEN p_alta ? 'a_cuenta' THEN COALESCE((p_alta->>'a_cuenta')::boolean, false)
           ELSE p_alta->>'pedido_id' IS NULL
                AND p_alta->>'nota_credito_id' IS NULL
                AND p_alta->>'notas' IS NOT DISTINCT FROM '[saldo a favor]'
         END;
$function$;
REVOKE EXECUTE ON FUNCTION public._pago_nacio_a_cuenta(jsonb) FROM PUBLIC, anon, authenticated;

-- Sin triggers: es una marca que nadie lee todavía, no un cambio del pago.
SET LOCAL session_replication_role = replica;
UPDATE public.pagos g
   SET a_cuenta_al_cargar = true
  FROM public.audit_logs a
 WHERE a.tabla = 'pagos' AND a.accion = 'INSERT' AND a.registro_id = g.id::text
   AND public._pago_nacio_a_cuenta(a.new_data);
SET LOCAL session_replication_role = origin;

CREATE FUNCTION public.pagos_a_cuenta_al_cargar()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Es un dato del alta: no se cambia después.
    NEW.a_cuenta_al_cargar := OLD.a_cuenta_al_cargar;
  ELSE
    NEW.a_cuenta_al_cargar := COALESCE(NEW.a_cuenta, false);
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.pagos_a_cuenta_al_cargar() FROM PUBLIC, anon, authenticated;

-- El último de los BEFORE (van por nombre): toma a_cuenta como queda al insertar.
CREATE TRIGGER trg_pagos_zzzz_a_cuenta_al_cargar
  BEFORE INSERT OR UPDATE OF a_cuenta_al_cargar ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.pagos_a_cuenta_al_cargar();

CREATE OR REPLACE FUNCTION public._metas_logrado(p_meta_ids bigint[])
 RETURNS TABLE(meta_id bigint, logrado numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH m AS MATERIALIZED (
    SELECT * FROM metas_preventista WHERE id = ANY(p_meta_ids)
  ),
  rango AS (
    SELECT m.preventista_id, m.sucursal_id, min(m.periodo) AS desde, max(m.periodo_fin) AS hasta
      FROM m
     GROUP BY m.preventista_id, m.sucursal_id
  ),
  -- Com-B7 (decisión del dueño del 28/11): el consumo de un empleado no cuenta
  -- para ninguna meta. Un pedido con cualquier pago con adelanto de sueldo queda
  -- afuera entero: sus renglones, sus notas, la cobertura y los clientes nuevos.
  con_adelanto AS MATERIALIZED (
    SELECT DISTINCT g.pedido_id FROM pagos g
     WHERE g.forma_pago = 'adelanto_sueldo' AND g.pedido_id IS NOT NULL
  ),
  ped AS MATERIALIZED (
    SELECT p.id, p.cliente_id, p.usuario_id, p.sucursal_id, p.fecha, p.total
      FROM rango r
      JOIN pedidos p ON p.usuario_id = r.preventista_id AND p.sucursal_id = r.sucursal_id
                    AND p.fecha BETWEEN r.desde AND r.hasta
     WHERE p.estado = 'entregado'
       AND p.canal <> 'cambio'
       -- 3XB: el vale blanco no cuenta para ninguna meta.
       AND p.tipo_factura IS DISTINCT FROM 'VB'
       AND p.id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
  ),
  -- Los renglones de cada boleta por su índice, boleta por boleta (LATERAL con
  -- OFFSET 0): sin estadísticas, el planner estimaba `ped` en una fila y
  -- recorría todos los renglones contra todas las boletas (N2 de la revisión de
  -- la v4: crear una nota tardaba de 8 a 27 s con 8.000 boletas).
  it AS MATERIALIZED (
    SELECT ped.id AS pedido_id, ped.usuario_id, ped.sucursal_id, ped.fecha, pi.cantidad, pi.subtotal,
           pi.producto_id, prod.categoria_id, prod.marca_id
      FROM ped
      CROSS JOIN LATERAL (
        SELECT x.cantidad, x.subtotal, x.producto_id
          FROM pedido_items x
         WHERE x.pedido_id = ped.id AND x.es_bonificacion IS NOT TRUE
        OFFSET 0
      ) pi
      -- #1262: LEFT. La línea de un producto borrado suma a las metas globales.
      LEFT JOIN productos prod ON prod.id = pi.producto_id
  ),
  -- La boleta de la nota se busca por id, nota por nota, y se le piden las
  -- condiciones de ped con el período de la meta: el LIMIT hace que el planner
  -- no la cruce antes con las metas ni la busque por otro índice. Sin
  -- estadísticas, cruzar las boletas del vendedor con las metas antes de las
  -- notas multiplicaba las filas (31 s con 500 notas).
  ncm AS MATERIALIZED (
    SELECT nm.meta_id, n.pedido_id, CASE WHEN mot.descuenta_unidades THEN -i.cantidad ELSE 0 END AS cantidad,
           -i.subtotal AS subtotal, i.producto_id, prod.categoria_id, prod.marca_id
      FROM nota_credito_venta_metas nm
      JOIN m ON m.id = nm.meta_id
      JOIN notas_credito_venta n ON n.id = nm.nota_credito_id
      CROSS JOIN LATERAL (
        SELECT p.usuario_id, p.sucursal_id, p.fecha, p.estado, p.canal, p.tipo_factura
          FROM pedidos p WHERE p.id = n.pedido_id LIMIT 1
      ) bol
      JOIN nota_credito_venta_items i ON i.nota_credito_id = n.id
      JOIN public.nc_venta_motivos() mot ON mot.motivo = n.motivo
      LEFT JOIN productos prod ON prod.id = i.producto_id
     WHERE bol.usuario_id = m.preventista_id AND bol.sucursal_id = m.sucursal_id
       AND bol.fecha BETWEEN m.periodo AND m.periodo_fin
       AND bol.estado = 'entregado' AND bol.canal <> 'cambio'
       AND bol.tipo_factura IS DISTINCT FROM 'VB'
       AND n.pedido_id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
  ),
  filas AS (
    SELECT m.id AS meta_id, it.cantidad, it.subtotal
      FROM m
      JOIN it ON it.usuario_id = m.preventista_id AND it.sucursal_id = m.sucursal_id
             AND it.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta IN ('facturacion', 'unidades')
       AND (m.marca_id     IS NULL OR it.marca_id     = m.marca_id)
       AND (m.categoria_id IS NULL OR it.categoria_id = m.categoria_id)
       AND (m.producto_ids IS NULL OR it.producto_id  = ANY(m.producto_ids))
    UNION ALL
    SELECT m.id, ncm.cantidad, ncm.subtotal
      FROM m
      JOIN ncm ON ncm.meta_id = m.id
     WHERE m.tipo_meta IN ('facturacion', 'unidades')
       AND (m.marca_id     IS NULL OR ncm.marca_id     = m.marca_id)
       AND (m.categoria_id IS NULL OR ncm.categoria_id = m.categoria_id)
       AND (m.producto_ids IS NULL OR ncm.producto_id  = ANY(m.producto_ids))
  ),
  suma AS (
    SELECT filas.meta_id, SUM(filas.cantidad) AS cantidad, SUM(filas.subtotal) AS monto
      FROM filas GROUP BY filas.meta_id
  ),
  cob AS (
    SELECT m.id AS meta_id, COUNT(DISTINCT ped.cliente_id) AS n
      FROM m
      JOIN ped ON ped.usuario_id = m.preventista_id AND ped.sucursal_id = m.sucursal_id
              AND ped.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta = 'cobertura'
       -- Com-B8 (decisión del dueño del 27/11): cuenta el cliente con una venta
       -- de verdad. Un pedido de $ 0 (sólo regalo o sólo canje) no lo hace
       -- atendido (el envío solo no existe: sin productos el pedido no lleva
       -- envío, VENTA-A). El del adelanto ya quedó afuera en ped (Com-B7).
       AND ped.total > 0
     GROUP BY m.id
  ),
  -- Decisión del dueño del 28/11: el cliente es nuevo en la fecha del primer hecho
  -- que cuenta, un pedido entregado de más de $ 0 (no un vale, un canje ni un
  -- pedido con adelanto, Com-B7) o un pago a cuenta (plata: nunca un adelanto).
  -- Un pedido de $ 0 sin pago no lo hace nuevo; si después llega un pedido de
  -- más de $ 0 o un pago a cuenta, es nuevo en esa fecha. El nuevo por un pago a
  -- cuenta es del vendedor del primer pedido entregado del cliente o, si no
  -- tiene ninguno, del preventista asignado hoy.
  ped_cli AS (
    SELECT p.id, p.cliente_id, p.sucursal_id, p.usuario_id, p.fecha, p.total
      FROM pedidos p
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'
       AND p.tipo_factura IS DISTINCT FROM 'VB'  -- 3XB: un vale no hace cliente nuevo
       -- Com-B7: el consumo de un empleado no hace cliente nuevo.
       AND p.id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
       AND p.sucursal_id IN (SELECT m.sucursal_id FROM m WHERE m.tipo_meta = 'clientes_nuevos')
  ),
  primer_ped AS (
    SELECT DISTINCT ON (pc.cliente_id, pc.sucursal_id) pc.cliente_id, pc.sucursal_id, pc.usuario_id
      FROM ped_cli pc
     ORDER BY pc.cliente_id, pc.sucursal_id, pc.fecha, pc.id
  ),
  hechos AS (
    SELECT pc.cliente_id, pc.sucursal_id, pc.usuario_id, pc.fecha, 0 AS orden, pc.id
      FROM ped_cli pc
     WHERE pc.total > 0
    UNION ALL
    -- El pago a cuenta de la ficha (la raíz, no los pedazos que imputa el FIFO).
    -- Con un pedido entregado, del vendedor de ese pedido; sin ninguno, del
    -- preventista asignado al cliente (decisión del dueño del 28/11). Es la
    -- asignación de HOY (cliente_preventistas): la tabla no guarda desde cuándo
    -- deja de valer una asignación (el historial está sólo en audit_logs), así
    -- que si después le cambian el preventista, el nuevo cliente pasa al de hoy.
    -- Libre o reservado para el admin (sin fila en cliente_preventistas): de nadie.
    SELECT g.cliente_id, g.sucursal_id, COALESCE(pp.usuario_id, asig.preventista_id), g.fecha, 1, g.id
      FROM pagos g
      LEFT JOIN primer_ped pp ON pp.cliente_id = g.cliente_id AND pp.sucursal_id = g.sucursal_id
      LEFT JOIN LATERAL (
        SELECT cp.preventista_id FROM cliente_preventistas cp
         WHERE cp.cliente_id = g.cliente_id
         ORDER BY cp.creado_en, cp.preventista_id
         LIMIT 1) asig ON pp.cliente_id IS NULL
     WHERE g.a_cuenta_al_cargar AND g.pago_origen_id IS NULL AND g.nota_credito_id IS NULL
       AND g.forma_pago IS DISTINCT FROM 'adelanto_sueldo'
       AND g.sucursal_id IN (SELECT m.sucursal_id FROM m WHERE m.tipo_meta = 'clientes_nuevos')
       AND COALESCE(pp.usuario_id, asig.preventista_id) IS NOT NULL
  ),
  primer AS (
    SELECT DISTINCT ON (h.cliente_id, h.sucursal_id) h.cliente_id, h.sucursal_id, h.usuario_id, h.fecha
      FROM hechos h
     ORDER BY h.cliente_id, h.sucursal_id, h.fecha, h.orden, h.id
  ),
  nuevos AS (
    SELECT m.id AS meta_id, COUNT(*) AS n
      FROM m
      JOIN primer pp ON pp.sucursal_id = m.sucursal_id AND pp.usuario_id = m.preventista_id
                    AND pp.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta = 'clientes_nuevos'
     GROUP BY m.id
  )
  SELECT m.id,
         (CASE m.tipo_meta
            WHEN 'facturacion'     THEN COALESCE(s.monto, 0)
            WHEN 'unidades'        THEN COALESCE(s.cantidad, 0)
            WHEN 'cobertura'       THEN COALESCE(c.n, 0)
            WHEN 'clientes_nuevos' THEN COALESCE(nu.n, 0)
          END)::numeric
    FROM m
    LEFT JOIN suma s    ON s.meta_id = m.id
    LEFT JOIN cob c     ON c.meta_id = m.id
    LEFT JOIN nuevos nu ON nu.meta_id = m.id;
$function$;

-- =========================================================================
-- 7 · REP-7: calcular_comisiones sin sucursales, la Red
-- =========================================================================
DO $calcular$
DECLARE
  v_def text := pg_get_functiondef('public.calcular_comisiones(date,date,bigint[])'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$    v_sucursales := p_sucursal_ids;
  END IF;
$a$,
$n$    v_sucursales := p_sucursal_ids;
  ELSE
    -- REP-7 (#1522): sin sucursales, la Red: las activas asignadas
    -- (_sucursales_red), como los reportes. Las asignadas siguen siendo el
    -- límite de lo que se puede pedir.
    v_sucursales := COALESCE(public._sucursales_red(), '{}'::bigint[]);
  END IF;
$n$, 1, 'calcular_comisiones: la Red');
  EXECUTE v_def;
END
$calcular$;

-- =========================================================================
-- 8 · Com-B6 (1562-b5): las metas propias piden un rol activo
-- =========================================================================
DO $avance$
DECLARE
  v_def text := pg_get_functiondef('public.avance_metas_preventista(uuid,date)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND NOT es_admin() THEN
$a$,
$n$  -- Com-B6 (1562-b5): quien llama actúa como preventista o es admin, y está
  -- activo (un desactivado no tiene ningún rol, #1474: los dos helpers dan false).
  IF auth.uid() IS NOT NULL AND NOT (public.es_preventista() OR public.es_admin()) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND NOT es_admin() THEN
$n$, 1, 'avance_metas_preventista: el rol de quien llama');
  EXECUTE v_def;
END
$avance$;

DROP POLICY metas_preventista_propio_select ON public.metas_preventista;
-- Com-B6 (1562-b5): sus metas las ve quien actúa como preventista y está activo.
CREATE POLICY metas_preventista_propio_select ON public.metas_preventista
  FOR SELECT TO authenticated
  USING (preventista_id = (SELECT auth.uid()) AND (SELECT public.es_preventista()));

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_origen_precio_items(bigint,jsonb,uuid)', 'b3f3f55a1ba883f8db7efd7179ab76fd'),
    ('public.calcular_comisiones(date,date,bigint[])', 'f38d4a50d825aed08e982c20069af5b2'),
    ('public.avance_metas_preventista(uuid,date)', '052db709ffdeb14d3b8c3b36d5277ec7'),
    ('public._metas_logrado(bigint[])', '239c35dc5835c770c6143313139f974b'),
    ('public.politica_comercial_reservada()', '01091e1286a85ff0cb8e7b2500023a24'),
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)', 'aac324ec4cfe8a6274c3f1c3f95c82e9'),
    ('public.actualizar_comision_pct_simulacion(numeric)', '23512b0ed973914e4914e7d53c8573b6'),
    ('public._comision_pct_simulacion(bigint[])', '25e49e4876fbf757d6ace1edf7f2c1a8'),
    ('public._origen_precio_de_lineas(bigint)', 'ed1fbb78df7281a21d4785ce458968ab'),
    ('public.pagos_a_cuenta_al_cargar()', 'ffb0f567fe751754d178680568e11140'),
    ('public._pago_nacio_a_cuenta(jsonb)', 'e25e3d0c31db8c9c2cf4f5f15eb572b2')
  ) AS t(f, h) LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % no quedó como se esperaba (md5 %)', r.f, v;
    END IF;
  END LOOP;
  -- search_path terminado en pg_temp; grants: las RPC de authenticated (sin
  -- anon) y las de server sin ninguno de los tres.
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_origen_precio_items(bigint,jsonb,uuid)', true),
    ('public.calcular_comisiones(date,date,bigint[])', true),
    ('public.avance_metas_preventista(uuid,date)', true),
    ('public.politica_comercial_reservada()', true),
    ('public.actualizar_comision_pct_simulacion(numeric)', true),
    ('public._comision_pct_simulacion(bigint[])', false),
    ('public._origen_precio_de_lineas(bigint)', false),
    ('public.pagos_a_cuenta_al_cargar()', false),
    ('public._pago_nacio_a_cuenta(jsonb)', false)
  ) AS t(f, rpc) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                    WHERE p.oid = r.f::regprocedure AND c LIKE 'search_path=%pg_temp') THEN
      RAISE EXCEPTION 'mig NNN · % sin search_path terminado en pg_temp', r.f;
    END IF;
    IF has_function_privilege('anon', r.f, 'EXECUTE')
       OR has_function_privilege('authenticated', r.f, 'EXECUTE') IS DISTINCT FROM r.rpc THEN
      RAISE EXCEPTION 'mig NNN · % con grants inesperados', r.f;
    END IF;
  END LOOP;
  IF has_column_privilege('authenticated', 'public.politicas_comerciales', 'comision_pct_simulacion', 'SELECT')
     OR has_column_privilege('anon', 'public.politicas_comerciales', 'comision_pct_simulacion', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · comision_pct_simulacion quedó legible por REST (es reservada)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.pagos'::regclass
                  AND tgname = 'trg_pagos_zzzz_a_cuenta_al_cargar' AND NOT tgisinternal)
     OR has_column_privilege('authenticated', 'public.pagos', 'a_cuenta_al_cargar', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.pagos', 'a_cuenta_al_cargar', 'INSERT') THEN
    RAISE EXCEPTION 'mig NNN · pagos.a_cuenta_al_cargar sin su trigger o escribible por REST';
  END IF;
  IF EXISTS (SELECT 1 FROM public.politicas_comerciales WHERE comision_pct_simulacion IS DISTINCT FROM 2) THEN
    RAISE EXCEPTION 'mig NNN · la semilla del %% de la simulación no es 2';
  END IF;
END
$pos$;

COMMIT;
