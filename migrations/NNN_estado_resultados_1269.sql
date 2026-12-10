-- =========================================================================
-- NNN · EL ESTADO DE RESULTADOS MENSUAL (#1269, opción A del dueño del 28/10)
--
-- Ensayo: scripts/test-estado-resultados-1269.sql (falla sin esta migración: estado_resultados
-- no existe). Se aplica en LF. No cambia ninguna firma que el front ya llame salvo el resultado
-- de politica_comercial_reservada(), que suma una columna al final (un bundle viejo la ignora).
--
-- Una sucursal (o la Red) y un mes, contra el mes anterior. Cada renglón con su % de los
-- ingresos (la venta de productos neta de notas de crédito, la misma base del gerencial) y su
-- apertura:
--
--   Ingresos        venta bruta − notas de crédito de venta = venta              (gerencial)
--   Margen bruto    − venta sin costo (fuera del margen, #1562) − CMV − bonificaciones
--                   + descuentos de proveedores = margen_neto                     (gerencial)
--   Contribución    − mermas − comisión (calcular_comisiones, «según reglas»)     (gerencial)
--   + envíos cobrados (el cargo de envío no es venta: el gerencial lo deja fuera de la
--     contribución, y acá entra después de ella para que la contribución sea la misma)
--   − ingresos brutos estimado (alícuota × venta) mientras no se cargó el pago real del mes
--   − gastos de la sucursal por grupo y rubro (gastos_por_mes, mes imputado y cuotas)
--   − personal: SÓLO el sueldo devengado (personal_por_mes, concepto 'sueldo'). La comisión ya
--     se restó arriba: sumarla acá la contaría dos veces.
--   = Resultado de la sucursal
--   − su parte de lo compartido (gastos compartidos y sueldos de «las dos»), repartido entre
--     las sucursales activas según la venta del mes, al centavo y por restos mayores: las
--     partes de un renglón suman el renglón, y la Red (todas las activas) suma el total.
--   = Ganancia
--
-- La contribución NO se recalcula: sale de reporte_gerencial(…, false, false) y de
-- calcular_comisiones, las dos llamadas que hace hoy la pantalla del gerencial con sus
-- toggles por defecto (sólo entregados; la comisión «según reglas»). Por eso es sólo de admin,
-- como el gerencial y /comisiones: las dos RPCs lo exigen.
--
-- Lo nuevo:
-- 1 · politicas_comerciales.alicuota_iibb_pct (reservada: sin GRANT de columna, la da
--     politica_comercial_reservada a admin y encargado; la cambia sólo el admin por
--     actualizar_alicuota_iibb). De 0 a 100, sin NaN. 0 = no se estima.
-- 2 · El rubro «Ingresos brutos» lleva clave 'ingresos_brutos' (por su clave y no por el
--     nombre, que un admin puede cambiar, como «Faltantes de caja»): un gasto de ese rubro
--     imputado al mes (de la sucursal, o compartido) es el pago real, y la estimación de esa
--     sucursal en ese mes deja de restar. guardar_rubro_gasto frenaba la baja de todo rubro
--     con clave con el texto de los faltantes: ahora frena sólo la de los faltantes.
-- 3 · _eerr_venta_sucursales, _eerr_periodo y estado_resultados.
--
-- Reemplaza entera politica_comercial_reservada (cambia su RETURNS) y parcha por ancla, con
-- premisa y poscondición de md5, guardar_rubro_gasto.
--
-- Revertir: dropear estado_resultados, _eerr_periodo, _eerr_venta_sucursales y
-- actualizar_alicuota_iibb; volver politica_comercial_reservada a su RETURNS de antes; el
-- ancla de guardar_rubro_gasto al revés; la clave del rubro a NULL y el CHECK de la clave a
-- sólo 'faltantes_caja'; dropear la columna.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- Premisas: los cuerpos vivos (ledger en la 593), y lo nuevo todavía no existe.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.politica_comercial_reservada()', 'bfddf1c12b43dc5f7b8d517eb23140c8'),
    ('public.guardar_rubro_gasto(jsonb)', 'ac9c9a6795433c5d0faea88bf278aa08'),
    -- Lo que consume (no lo cambia): si cambió, revisar que siga dando lo mismo.
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)', '94f032621adf97696f22b978cec5e8bf'),
    ('public.calcular_comisiones(date,date,bigint[])', 'f38d4a50d825aed08e982c20069af5b2'),
    ('public.gastos_por_mes(date,date,bigint[])', '7e8b36250546240a55529fe7b7619645'),
    ('public.personal_por_mes(date,date,bigint[])', '9c1d28f24c818fef1de8d9da462c563c')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'
                AND p.proname IN ('estado_resultados', '_eerr_periodo', '_eerr_venta_sucursales', 'actualizar_alicuota_iibb')) THEN
    RAISE EXCEPTION 'mig NNN · alguna de las funciones nuevas ya existe: rehacer sobre lo vigente';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'politicas_comerciales'
                AND column_name = 'alicuota_iibb_pct') THEN
    RAISE EXCEPTION 'mig NNN · politicas_comerciales.alicuota_iibb_pct ya existe';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint
       WHERE conrelid = 'public.gasto_rubros'::regclass AND conname = 'gasto_rubros_clave_check')
     IS DISTINCT FROM 'CHECK ((clave = ''faltantes_caja''::text))' THEN
    RAISE EXCEPTION 'mig NNN · gasto_rubros_clave_check no es el que se leyó: rehacer sobre lo vigente';
  END IF;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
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

-- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
CREATE FUNCTION pg_temp.ejecutar(p_def text, p_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN p_def) = 0 THEN
    RAISE EXCEPTION 'mig NNN · %: no encuentro su search_path', p_que;
  END IF;
  EXECUTE p_def;
END
$f$;

-- =========================================================================
-- 1 · La alícuota de ingresos brutos: reservada, de 0 a 100, sin NaN.
-- =========================================================================
ALTER TABLE public.politicas_comerciales
  ADD COLUMN alicuota_iibb_pct numeric NOT NULL DEFAULT 0;
-- 'NaN' pasa todo piso: el techo lo deja afuera y además se lo nombra (#1468).
ALTER TABLE public.politicas_comerciales
  ADD CONSTRAINT politicas_alicuota_iibb_rango
  CHECK (alicuota_iibb_pct >= 0 AND alicuota_iibb_pct <= 100 AND alicuota_iibb_pct <> 'NaN'::numeric);
COMMENT ON COLUMN public.politicas_comerciales.alicuota_iibb_pct IS
  '#1269: % de ingresos brutos sobre la venta del mes, para estimarlo en el estado de resultados hasta que se carga el pago real (un gasto del rubro de clave ingresos_brutos). Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_alicuota_iibb.';

-- Sin GRANT de columna: authenticated lee politicas_comerciales columna por columna (C6) y
-- una columna nueva nace invisible, que es lo que tiene que ser.

DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion,
         -- Ola 3 (#1730): los días después de los que avisa una transferencia sin verificar.
         pc.dias_aviso_transferencia,
         -- #1727: si la venta a empleados cuenta para las metas.
         pc.venta_empleados_cuenta_metas,
         -- #1269: la alícuota de ingresos brutos del estado de resultados.
         pc.alicuota_iibb_pct
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

CREATE FUNCTION public.actualizar_alicuota_iibb(p_alicuota numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
  v_alicuota numeric;
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar la alícuota de ingresos brutos' USING ERRCODE = '42501';
  END IF;
  -- 'NaN' pasa toda guarda de piso: se lo nombra.
  IF p_alicuota IS NULL OR p_alicuota = 'NaN'::numeric OR p_alicuota < 0 OR p_alicuota > 100 THEN
    RAISE EXCEPTION 'La alícuota de ingresos brutos va de 0 %% a 100 %%' USING ERRCODE = '22023';
  END IF;
  v_alicuota := round(p_alicuota, 2);
  INSERT INTO public.politicas_comerciales (sucursal_id, alicuota_iibb_pct, actualizado_por, actualizado_en)
  VALUES (v_sucursal, v_alicuota, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET alicuota_iibb_pct = EXCLUDED.alicuota_iibb_pct,
        actualizado_por   = EXCLUDED.actualizado_por,
        actualizado_en    = EXCLUDED.actualizado_en;
  RETURN v_alicuota;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_alicuota_iibb(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_alicuota_iibb(numeric) TO authenticated, service_role;

-- =========================================================================
-- 2 · El rubro de ingresos brutos, por su clave.
-- =========================================================================
ALTER TABLE public.gasto_rubros DROP CONSTRAINT gasto_rubros_clave_check;
ALTER TABLE public.gasto_rubros
  ADD CONSTRAINT gasto_rubros_clave_check CHECK (clave IN ('faltantes_caja', 'ingresos_brutos'));

-- El de la 411 («Ingresos brutos», grupo impuestos). En una base sin datos (la de CI) no está:
-- la semilla de ensayos lo crea con su clave.
UPDATE public.gasto_rubros
   SET clave = 'ingresos_brutos', updated_at = now()
 WHERE clave IS NULL AND grupo = 'impuestos' AND lower(btrim(nombre)) = 'ingresos brutos'
   AND NOT EXISTS (SELECT 1 FROM public.gasto_rubros WHERE clave = 'ingresos_brutos');

DO $rubro$
DECLARE
  v_def text := pg_get_functiondef('public.guardar_rubro_gasto(jsonb)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  IF v_id IS NOT NULL AND v_viejo.clave IS NOT NULL AND NOT v_activo THEN
$a$,
$a$  -- #1269: la de ingresos brutos (el estado de resultados reconoce su pago real por la clave) se
  -- puede dar de baja: sin el rubro, la estimación sigue restando, que es lo prudente.
  IF v_id IS NOT NULL AND v_viejo.clave = 'faltantes_caja' AND NOT v_activo THEN
$a$,
    1, 'guardar_rubro_gasto (la baja de un rubro con clave)');
  PERFORM pg_temp.ejecutar(v_def, 'guardar_rubro_gasto');
END
$rubro$;

-- =========================================================================
-- 3 · La venta del mes de cada sucursal activa, para repartir lo compartido y estimar
--     ingresos brutos en la Red. Es la «venta» del gerencial (kpis.venta): la definición de
--     venta por vendedor (entregado, sin canje, sin vale blanco, por pedidos.fecha, sin el
--     envío) menos las notas de crédito de venta por la fecha de la nota (_ventas_nc, REP-D).
--     El ensayo prueba que da lo mismo que reporte_gerencial para cada sucursal.
-- =========================================================================
CREATE FUNCTION public._eerr_venta_sucursales(p_desde date, p_hasta date)
 RETURNS TABLE(sucursal_id bigint, venta numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH act AS (SELECT array_agg(s.id ORDER BY s.id) AS ids FROM public.sucursales s WHERE s.activa),
  ped AS (
    SELECT p.sucursal_id, SUM(GREATEST(p.total - p.cargo_envio, 0)) AS venta
      FROM public.pedidos p, act
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'
       AND p.tipo_factura IS DISTINCT FROM 'VB'
       AND p.fecha BETWEEN p_desde AND p_hasta
       AND p.sucursal_id = ANY(act.ids)
     GROUP BY p.sucursal_id
  ),
  nc AS (
    SELECT n.sucursal_id, SUM(n.monto) AS monto
      FROM act, public._ventas_nc(act.ids, p_desde, p_hasta) n
     GROUP BY n.sucursal_id
  )
  SELECT s.id, COALESCE(ped.venta, 0) - COALESCE(nc.monto, 0)
    FROM public.sucursales s
    LEFT JOIN ped ON ped.sucursal_id = s.id
    LEFT JOIN nc ON nc.sucursal_id = s.id
   WHERE s.activa
   ORDER BY s.id;
$function$;
REVOKE ALL ON FUNCTION public._eerr_venta_sucursales(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._eerr_venta_sucursales(date, date) TO service_role;

-- =========================================================================
-- 4 · Un mes del estado de resultados. Server: la llama estado_resultados, que ya validó el
--     rol y la sucursal (reporte_gerencial y calcular_comisiones vuelven a exigir admin).
-- =========================================================================
CREATE FUNCTION public._eerr_periodo(p_sucursal_id bigint, p_sucursales bigint[], p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_desde date := date_trunc('month', p_mes::timestamp)::date;
  v_hasta date := (date_trunc('month', p_mes::timestamp) + interval '1 month')::date - 1;
  v_activas bigint[];
  v_g jsonb;
  v_k jsonb;
  v_com jsonb;
  v_venta numeric;
  v_venta_bruta numeric;
  v_sin_costo numeric;
  v_cmv numeric;
  v_bonif numeric;
  v_desc numeric;
  v_margen numeric;
  v_mermas numeric;
  v_comision numeric;
  v_contrib numeric;
  v_envios numeric;
  v_iibb jsonb;
  v_iibb_total numeric;
  v_gastos jsonb;
  v_gastos_total numeric;
  v_personal jsonb;
  v_personal_total numeric;
  v_resultado numeric;
  v_comp jsonb;
  v_comp_parte numeric;
BEGIN
  SELECT array_agg(s.id ORDER BY s.id) INTO v_activas FROM public.sucursales s WHERE s.activa;

  -- Lo que muestra el gerencial con sus toggles por defecto: sólo entregados, sin comparar, y
  -- la comisión «según reglas» con el mismo alcance (NULL = la Red, _sucursales_red()).
  v_g := public.reporte_gerencial(p_sucursal_id, v_desde, v_hasta, false, false);
  v_k := v_g->'kpis';
  v_com := public.calcular_comisiones(v_desde, v_hasta,
             CASE WHEN p_sucursal_id IS NULL THEN NULL ELSE ARRAY[p_sucursal_id] END);

  v_venta       := COALESCE((v_k->>'venta')::numeric, 0);
  v_venta_bruta := COALESCE((v_k->>'venta_bruta')::numeric, v_venta);
  v_sin_costo   := COALESCE((v_k->>'ingreso_sin_costo')::numeric, 0);
  v_cmv         := COALESCE((v_k->>'cmv')::numeric, 0);
  v_bonif       := COALESCE((v_k->>'bonif')::numeric, 0);
  v_desc        := COALESCE((v_k->>'descuentos_proveedores')::numeric, 0);
  v_margen      := COALESCE((v_k->>'margen_neto')::numeric, 0);
  v_mermas      := COALESCE((v_k->>'mermas')::numeric, 0);
  v_comision    := COALESCE((v_com->'totales'->>'comision')::numeric, 0);
  -- contribucionEstimada (src/utils/contribucionGerencial.ts) con venta_bruta presente: las
  -- notas de crédito ya están dentro del margen y no se restan aparte.
  v_contrib     := v_margen - v_mermas - v_comision;
  v_envios      := COALESCE((v_g->'envios'->>'recaudado')::numeric, 0);

  -- Ingresos brutos estimado: alícuota × venta de cada sucursal, salvo que el mes ya tenga el
  -- pago real (un gasto del rubro de clave ingresos_brutos imputado a ese mes, de esa sucursal
  -- o compartido), que resta en su grupo como cualquier gasto. Una sola sucursal usa la venta
  -- del gerencial; la Red, la de cada sucursal (_eerr_venta_sucursales, la misma cuenta).
  WITH vs AS (
    SELECT s.id, CASE WHEN p_sucursal_id IS NOT NULL THEN v_venta ELSE COALESCE(e.venta, 0) END AS venta
      FROM unnest(p_sucursales) AS s(id)
      LEFT JOIN public._eerr_venta_sucursales(v_desde, v_hasta) e ON e.sucursal_id = s.id
  ),
  pagos AS (
    SELECT s.id, COALESCE(SUM(gm.costo), 0) AS pagado, COUNT(gm.gasto_id) AS n
      FROM unnest(p_sucursales) AS s(id)
      LEFT JOIN public.gastos_por_mes(v_desde, v_hasta, p_sucursales) gm
        ON (gm.sucursal_id = s.id OR gm.compartido)
       AND gm.rubro_id IN (SELECT r.id FROM public.gasto_rubros r WHERE r.clave = 'ingresos_brutos')
     GROUP BY s.id
  ),
  est AS (
    SELECT vs.id, su.nombre::text AS nombre, COALESCE(pc.alicuota_iibb_pct, 0) AS alicuota, vs.venta AS base,
           pagos.n > 0 AS pago_real,
           CASE WHEN pagos.n > 0 THEN 0
                ELSE round(GREATEST(vs.venta, 0) * COALESCE(pc.alicuota_iibb_pct, 0) / 100, 2) END AS monto
      FROM vs
      JOIN pagos ON pagos.id = vs.id
      JOIN public.sucursales su ON su.id = vs.id
      LEFT JOIN public.politicas_comerciales pc ON pc.sucursal_id = vs.id
  )
  SELECT COALESCE(SUM(monto), 0),
         COALESCE(jsonb_agg(jsonb_build_object('sucursal_id', id, 'sucursal', nombre, 'alicuota', alicuota,
                                               'base', base, 'pago_real_cargado', pago_real, 'monto', monto)
                            ORDER BY id), '[]'::jsonb)
    INTO v_iibb_total, v_iibb
    FROM est;

  -- Los gastos de la sucursal (no compartidos), por grupo y rubro, con cada gasto.
  WITH g AS (
    SELECT gm.grupo, gm.rubro_id, r.nombre AS rubro, gm.gasto_id, gm.sucursal_id, gm.cuota, gm.cuotas,
           gm.costo, x.fecha, x.observacion, x.comprobante, x.comprobante_numero, x.mes_imputado,
           v.patente
      FROM public.gastos_por_mes(v_desde, v_hasta, p_sucursales) gm
      JOIN public.gastos x ON x.id = gm.gasto_id
      JOIN public.gasto_rubros r ON r.id = gm.rubro_id
      LEFT JOIN public.vehiculos v ON v.id = gm.vehiculo_id
     WHERE NOT gm.compartido AND gm.sucursal_id = ANY(p_sucursales)
  ),
  rub AS (
    SELECT grupo, rubro_id, rubro, SUM(costo) AS total,
           jsonb_agg(jsonb_build_object('gasto_id', gasto_id, 'sucursal_id', sucursal_id, 'fecha', fecha,
                                        'mes_imputado', mes_imputado, 'observacion', observacion,
                                        'comprobante', comprobante, 'comprobante_numero', comprobante_numero,
                                        'vehiculo', patente, 'cuota', cuota, 'cuotas', cuotas, 'monto', costo)
                     ORDER BY fecha, gasto_id) AS gastos
      FROM g GROUP BY grupo, rubro_id, rubro
  ),
  gru AS (
    SELECT grupo, SUM(total) AS total,
           jsonb_agg(jsonb_build_object('rubro_id', rubro_id, 'rubro', rubro, 'total', total, 'gastos', gastos)
                     ORDER BY total DESC, rubro_id) AS rubros
      FROM rub GROUP BY grupo
  )
  SELECT COALESCE(SUM(total), 0),
         COALESCE(jsonb_agg(jsonb_build_object('grupo', grupo, 'total', total, 'rubros', rubros)
                            ORDER BY total DESC, grupo), '[]'::jsonb)
    INTO v_gastos_total, v_gastos
    FROM gru;

  -- El personal de la sucursal: sólo el sueldo devengado (lo liquidado, repartido por días).
  -- La comisión liquidada y su ajuste NO entran: la comisión ya está restada arriba.
  WITH pp AS (
    SELECT p.empleado_id, p.sucursal_id, SUM(p.monto) AS monto
      FROM public.personal_por_mes(v_desde, v_hasta, p_sucursales) p
     WHERE p.concepto = 'sueldo' AND NOT p.compartido AND p.sucursal_id = ANY(p_sucursales)
     GROUP BY p.empleado_id, p.sucursal_id
  )
  SELECT COALESCE(SUM(pp.monto), 0),
         COALESCE(jsonb_agg(jsonb_build_object('empleado_id', pp.empleado_id, 'empleado', e.nombre,
                                               'puesto', e.puesto, 'sucursal_id', pp.sucursal_id, 'monto', pp.monto)
                            ORDER BY pp.monto DESC, pp.empleado_id), '[]'::jsonb)
    INTO v_personal_total, v_personal
    FROM pp JOIN public.empleados e ON e.id = pp.empleado_id;

  v_resultado := v_contrib + v_envios - v_iibb_total - v_gastos_total - v_personal_total;

  -- Lo compartido: los gastos compartidos y los sueldos de «las dos», repartidos entre TODAS
  -- las sucursales activas según su venta del mes (sin negativos; si nadie vendió, en partes
  -- iguales). Cada renglón se reparte al centavo por restos mayores (el desempate, la
  -- sucursal de id menor): sus partes suman exactamente el renglón, y las de todas las
  -- activas, el total. La parte de este alcance es la suma de las de sus sucursales.
  WITH items AS (
    SELECT row_number() OVER (ORDER BY tipo, ref_id, rubro_id) AS k, *
      FROM (
        SELECT 'gasto'::text AS tipo, gm.gasto_id AS ref_id, gm.grupo, gm.rubro_id, r.nombre::text AS concepto,
               x.observacion AS detalle, x.fecha, gm.cuota, gm.cuotas, gm.costo AS monto
          FROM public.gastos_por_mes(v_desde, v_hasta, v_activas) gm
          JOIN public.gastos x ON x.id = gm.gasto_id
          JOIN public.gasto_rubros r ON r.id = gm.rubro_id
         WHERE gm.compartido
        UNION ALL
        SELECT 'sueldo', p.empleado_id, 'personal', NULL::bigint, e.nombre::text, e.puesto, NULL::date,
               NULL::int, NULL::int, SUM(p.monto)
          FROM public.personal_por_mes(v_desde, v_hasta, v_activas) p
          JOIN public.empleados e ON e.id = p.empleado_id
         WHERE p.concepto = 'sueldo' AND p.compartido
         GROUP BY p.empleado_id, e.nombre, e.puesto
      ) u
  ),
  vt AS (
    SELECT s.id, GREATEST(COALESCE(e.venta, 0), 0) AS venta
      FROM unnest(v_activas) AS s(id)
      LEFT JOIN public._eerr_venta_sucursales(v_desde, v_hasta) e ON e.sucursal_id = s.id
  ),
  pesos AS (
    SELECT vt.id, vt.venta,
           CASE WHEN SUM(vt.venta) OVER () > 0 THEN vt.venta ELSE 1 END AS w
      FROM vt
  ),
  prop AS (SELECT pesos.*, round(w / NULLIF(SUM(w) OVER (), 0), 6) AS proporcion FROM pesos),
  crudo AS (
    SELECT i.k, p.id, round(i.monto * 100) AS cents,
           round(i.monto * 100) * p.w / SUM(p.w) OVER (PARTITION BY i.k) AS exacto
      FROM items i CROSS JOIN pesos p
  ),
  base AS (
    SELECT k, id, cents, exacto, trunc(exacto) AS b,
           cents - SUM(trunc(exacto)) OVER (PARTITION BY k) AS resto
      FROM crudo
  ),
  partes AS (
    SELECT k, id,
           round((b + CASE WHEN row_number() OVER (PARTITION BY k ORDER BY abs(exacto - b) DESC, id) <= abs(resto)
                           THEN sign(resto) ELSE 0 END) / 100.0, 2) AS parte
      FROM base
  ),
  por_item AS (
    SELECT i.*, COALESCE(SUM(pa.parte) FILTER (WHERE pa.id = ANY(p_sucursales)), 0) AS parte
      FROM items i LEFT JOIN partes pa ON pa.k = i.k
     GROUP BY i.k, i.tipo, i.ref_id, i.grupo, i.rubro_id, i.concepto, i.detalle, i.fecha, i.cuota, i.cuotas, i.monto
  )
  SELECT jsonb_build_object(
           'total', COALESCE((SELECT SUM(monto) FROM items), 0),
           'parte', COALESCE((SELECT SUM(parte) FROM por_item), 0),
           'pesos', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              -- La venta de una sucursal fuera del alcance sólo la ve quien está en todas
                              -- (el gerencial de esa sucursal no se lo muestra a un admin de otra): el
                              -- resto ve su proporción y su parte, no lo que vendió la otra.
                              'sucursal_id', p.id, 'sucursal', su.nombre::text,
                              'venta', CASE WHEN p.id = ANY(p_sucursales) OR public._tiene_todas_las_sucursales()
                                            THEN p.venta END,
                              'proporcion', p.proporcion,
                              'en_el_alcance', p.id = ANY(p_sucursales)) ORDER BY p.id), '[]'::jsonb)
                       FROM prop p JOIN public.sucursales su ON su.id = p.id),
           -- Cada renglón con la parte de cada sucursal activa: la apertura y la prueba de que suman.
           'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'tipo', pi.tipo, 'ref_id', pi.ref_id, 'grupo', pi.grupo, 'rubro_id', pi.rubro_id,
                              'concepto', pi.concepto, 'detalle', pi.detalle, 'fecha', pi.fecha,
                              'cuota', pi.cuota, 'cuotas', pi.cuotas, 'monto', pi.monto, 'parte', pi.parte,
                              'partes', (SELECT jsonb_object_agg(pa.id::text, pa.parte) FROM partes pa WHERE pa.k = pi.k))
                            ORDER BY pi.grupo, pi.monto DESC, pi.k), '[]'::jsonb)
                       FROM por_item pi))
    INTO v_comp;
  v_comp_parte := (v_comp->>'parte')::numeric;

  RETURN jsonb_build_object(
    'mes', v_desde, 'desde', v_desde, 'hasta', v_hasta,
    'ingresos', jsonb_build_object(
      'venta_bruta', v_venta_bruta,
      'notas_credito', v_venta_bruta - v_venta,
      'notas_credito_n', COALESCE((v_k->>'notas_credito_venta_n')::int, 0),
      'venta', v_venta,
      'pedidos', COALESCE((v_k->>'pedidos')::int, 0)),
    'margen_bruto', jsonb_build_object(
      'sin_costo', v_sin_costo, 'cmv', v_cmv, 'bonificaciones', v_bonif,
      'descuentos_proveedores', v_desc, 'total', v_margen,
      'categorias', COALESCE(v_g->'categorias', '[]'::jsonb),
      'bonif_promos', COALESCE(v_g->'bonif_promos', '[]'::jsonb)),
    'contribucion', jsonb_build_object(
      'mermas', v_mermas, 'comisiones', v_comision, 'total', v_contrib,
      'mermas_motivo', COALESCE(v_g->'mermas_motivo', '[]'::jsonb),
      'comisiones_por_vendedor', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', p->'id', 'nombre', p->'nombre', 'base', p->'base',
                                            'comision', p->'comision') ORDER BY (p->>'comision')::numeric DESC)
          FROM jsonb_array_elements(COALESCE(v_com->'preventistas', '[]'::jsonb)) p), '[]'::jsonb)),
    'envios', v_envios,
    'ingresos_brutos', jsonb_build_object('total', v_iibb_total, 'sucursales', v_iibb),
    'gastos', jsonb_build_object('total', v_gastos_total, 'grupos', v_gastos),
    'personal', jsonb_build_object('total', v_personal_total, 'empleados', v_personal),
    'resultado_sucursal', v_resultado,
    'compartidos', v_comp,
    'ganancia', v_resultado - v_comp_parte);
END
$function$;
REVOKE ALL ON FUNCTION public._eerr_periodo(bigint, bigint[], date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._eerr_periodo(bigint, bigint[], date) TO service_role;

-- =========================================================================
-- 5 · La RPC: el mes y el anterior, y el aviso «Antes de confiar en el número».
-- =========================================================================
CREATE FUNCTION public.estado_resultados(p_sucursal_id bigint, p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hoy date := public._tablero_hoy();
  v_mes date;
  v_ant date;
  v_fin date;
  v_sucursales bigint[];
  v_asignadas bigint[];
  v_nombre text;
  v_aviso jsonb;
BEGIN
  -- Como reporte_gerencial y calcular_comisiones, que da la contribución: sólo admin.
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede ver el estado de resultados' USING ERRCODE = '42501';
  END IF;
  IF p_mes IS NULL THEN
    RAISE EXCEPTION 'Falta el mes' USING ERRCODE = '22023';
  END IF;
  v_mes := date_trunc('month', p_mes::timestamp)::date;
  v_ant := (v_mes - interval '1 month')::date;
  v_fin := (v_mes + interval '1 month')::date - 1;
  IF v_mes > date_trunc('month', v_hoy::timestamp)::date THEN
    RAISE EXCEPTION 'El mes % todavía no empezó', to_char(v_mes, 'MM/YYYY') USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(us.sucursal_id) INTO v_asignadas
    FROM public.usuario_sucursales us WHERE us.usuario_id = auth.uid();
  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();
    v_nombre := 'Red (consolidado)';
  ELSE
    IF v_asignadas IS NULL OR NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
    SELECT s.nombre INTO v_nombre FROM public.sucursales s WHERE s.id = p_sucursal_id;
  END IF;
  IF v_sucursales IS NULL OR array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles para el usuario' USING ERRCODE = '42501';
  END IF;

  -- Antes de confiar en el número: los gastos fijos se cargan a mano. Lo que tuvo un gasto el
  -- mes anterior y este mes todavía no (por sucursal o compartido, y rubro), y los empleados
  -- con sueldo devengado el mes anterior y este mes todavía no.
  WITH g AS (
    SELECT gm.mes, CASE WHEN gm.compartido THEN NULL ELSE gm.sucursal_id END AS suc, gm.compartido,
           gm.rubro_id, gm.grupo, gm.gasto_id, gm.costo
      FROM public.gastos_por_mes(v_ant, v_fin, v_sucursales) gm
     WHERE gm.compartido OR gm.sucursal_id = ANY(v_sucursales)
  ),
  faltan AS (
    SELECT a.suc, a.compartido, a.rubro_id, a.grupo, SUM(a.costo) AS monto_anterior,
           jsonb_agg(a.gasto_id ORDER BY a.gasto_id) AS gastos_anteriores
      FROM g a
     WHERE a.mes = v_ant
       AND NOT EXISTS (SELECT 1 FROM g b WHERE b.mes = v_mes AND b.rubro_id = a.rubro_id
                          AND b.compartido = a.compartido AND b.suc IS NOT DISTINCT FROM a.suc)
     GROUP BY a.suc, a.compartido, a.rubro_id, a.grupo
  ),
  p AS (
    SELECT pm.mes, pm.empleado_id, CASE WHEN pm.compartido THEN NULL ELSE pm.sucursal_id END AS suc,
           pm.compartido, pm.monto
      FROM public.personal_por_mes(v_ant, v_fin, v_sucursales) pm
     WHERE pm.concepto = 'sueldo' AND (pm.compartido OR pm.sucursal_id = ANY(v_sucursales))
  ),
  faltan_p AS (
    SELECT a.empleado_id, a.suc, a.compartido, SUM(a.monto) AS monto_anterior
      FROM p a
     WHERE a.mes = v_ant
       AND NOT EXISTS (SELECT 1 FROM p b WHERE b.mes = v_mes AND b.empleado_id = a.empleado_id)
     GROUP BY a.empleado_id, a.suc, a.compartido
  )
  SELECT jsonb_build_object(
    'gastos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'rubro_id', f.rubro_id, 'rubro', r.nombre, 'grupo', f.grupo, 'compartido', f.compartido,
                  'sucursal_id', f.suc, 'sucursal', s.nombre::text, 'monto_anterior', f.monto_anterior,
                  'gastos_anteriores', f.gastos_anteriores) ORDER BY f.grupo, r.nombre, f.suc)
                FROM faltan f JOIN public.gasto_rubros r ON r.id = f.rubro_id
                LEFT JOIN public.sucursales s ON s.id = f.suc), '[]'::jsonb),
    'personal', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'empleado_id', f.empleado_id, 'empleado', e.nombre, 'compartido', f.compartido,
                  'sucursal_id', f.suc, 'sucursal', s.nombre::text, 'monto_anterior', f.monto_anterior)
                  ORDER BY e.nombre, f.empleado_id)
                FROM faltan_p f JOIN public.empleados e ON e.id = f.empleado_id
                LEFT JOIN public.sucursales s ON s.id = f.suc), '[]'::jsonb))
    INTO v_aviso;

  RETURN jsonb_build_object(
    'meta', jsonb_build_object(
      'sucursal_id', p_sucursal_id, 'sucursal_nombre', COALESCE(v_nombre, '?'),
      'sucursales', to_jsonb(v_sucursales), 'mes', v_mes, 'mes_anterior', v_ant,
      'parcial', v_mes = date_trunc('month', v_hoy::timestamp)::date, 'generado_at', now()),
    'actual', public._eerr_periodo(p_sucursal_id, v_sucursales, v_mes),
    'anterior', public._eerr_periodo(p_sucursal_id, v_sucursales, v_ant),
    'aviso', v_aviso);
END
$function$;
REVOKE ALL ON FUNCTION public.estado_resultados(bigint, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estado_resultados(bigint, date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Poscondiciones: el parche es el del repo, y los permisos, el definer y el search_path de lo
-- nuevo son los de arriba. Una sola sobrecarga de cada función.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  x record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.guardar_rubro_gasto(jsonb)', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public.politica_comercial_reservada()', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public.actualizar_alicuota_iibb(numeric)', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public._eerr_venta_sucursales(date,date)', '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public._eerr_periodo(bigint,bigint[],date)', '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public.estado_resultados(bigint,date)', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true)
  ) AS t(f, acl, def) LOOP
    SELECT proacl::text AS a, prosecdef AS def, proconfig::text AS cfg INTO x
      FROM pg_proc WHERE oid = r.f::regprocedure;
    IF x.a IS DISTINCT FROM r.acl OR x.def IS DISTINCT FROM r.def
       OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}' THEN
      RAISE EXCEPTION 'mig NNN · % no quedó como en el repo (acl %, definer %, config %)', r.f, x.a, x.def, x.cfg;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('estado_resultados', '_eerr_periodo', '_eerr_venta_sucursales',
                           'actualizar_alicuota_iibb', 'politica_comercial_reservada', 'guardar_rubro_gasto')) <> 6 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una sobrecarga';
  END IF;
  IF position('v_viejo.clave = ''faltantes_caja'' AND NOT v_activo'
              IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.guardar_rubro_gasto(jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'mig NNN · guardar_rubro_gasto no quedó parchada';
  END IF;
  IF has_column_privilege('authenticated', 'public.politicas_comerciales', 'alicuota_iibb_pct', 'SELECT')
     OR has_column_privilege('anon', 'public.politicas_comerciales', 'alicuota_iibb_pct', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · alicuota_iibb_pct quedó legible por REST: es reservada';
  END IF;
  IF has_function_privilege('anon', 'public.estado_resultados(bigint,date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.actualizar_alicuota_iibb(numeric)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._eerr_periodo(bigint,bigint[],date)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._eerr_venta_sucursales(date,date)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN · una función quedó alcanzable de más';
  END IF;
  IF EXISTS (SELECT 1 FROM public.gasto_rubros
              WHERE clave IS NULL AND grupo = 'impuestos' AND lower(btrim(nombre)) = 'ingresos brutos') THEN
    RAISE EXCEPTION 'mig NNN · el rubro «Ingresos brutos» quedó sin su clave';
  END IF;
END
$post$;

COMMIT;
