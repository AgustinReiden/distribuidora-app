-- Ensayo de «Entregado ayer» en el resumen de Telegram (auditoría 2026-12, punto 09-3).
--
-- El resumen del día cuenta TODO lo entregado ese día, aunque se haya pedido antes: el renglón
-- `entregado_dia` de bot_metricas_admin_dia va por el día argentino de `pedidos.fecha_entrega`, no por
-- `pedidos.fecha` (decisión del dueño). La venta de los reportes sigue por la fecha del pedido.
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Corre sobre la base de CI sin datos y usa el día argentino (`_tablero_hoy()`).
-- Todo se mide por diferencia: qué le agrega cada pedido al resumen de cada día.
--
--   E1 · pedido hace 2 días y entregado ayer: suma en el resumen de ayer y en ninguno más.
--   E2 · pedido y entregado ayer: suma en el de ayer (regresión).
--   E3 · pedido ayer y entregado hoy: no suma en el de ayer; suma en el de hoy.
--   E4 · el envío no suma: total 1.100 con 100 de envío son 1.000.
--   E5 · el día es el argentino: entregado ayer 23:30 es de ayer; hoy 00:30 es de hoy.
--   E6 · un canje y un vale blanco entregados ayer no suman (regresión).
--   E7 · uno que todavía va en camino, uno cancelado y uno de otra sucursal no suman (regresión).
--   E8 · sin sucursal (todas), suma el de cada una.
--   R1 · los pedidos tomados (`ventas_dia`) siguen por la fecha del pedido (regresión).
--   R2 · la venta del reporte gerencial es la de ese mismo día: va por la entrega (#1891; antes, por la fecha
--        del pedido).
--   F1 · el JSON conserva sus claves y las de `entregado_dia`: la función de Telegram ya desplegada lo
--        lee igual, y la migración y la función se publican en cualquier orden (regresión).
--   F2 · la función la ejecuta sólo el server (regresión).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_ayer   date := public._tablero_hoy() - 1;
  v_ante   date := public._tablero_hoy() - 2;
  v_tag    text := 'P10E ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_ch     uuid := gen_random_uuid();
  v_ch2    uuid := gen_random_uuid();
  v_cli    bigint;
  v_cli2   bigint;
  v_prod   bigint;
  v_id     bigint;
  v_txt    text;
  v_claves text;
  v_g1     numeric;
  v_g2     numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p10e-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 1, 'AD'), (v_ch, 'transportista', 1, 'CH'), (v_ch2, 'transportista', 2, 'CH2')) AS u(id, rol, suc, que);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle P10 1', 1) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle P10 2', 2) RETURNING id INTO v_cli2;
  INSERT INTO productos (nombre, precio, sucursal_id) VALUES (v_tag, 100, 1) RETURNING id INTO v_prod;

  -- ---------------------------------------------------------------- helpers -
  -- El momento argentino de un día y una hora.
  CREATE OR REPLACE FUNCTION pg_temp.arg(p_dia date, p_hora time) RETURNS timestamptz LANGUAGE sql AS $f$
    SELECT (p_dia + p_hora) AT TIME ZONE 'America/Argentina/Tucuman';
  $f$;
  -- Un pedido común. p_estado 'entregado' lleva su momento de entrega.
  CREATE OR REPLACE FUNCTION pg_temp.ped(p_cli bigint, p_suc bigint, p_uid uuid, p_ch uuid, p_fecha date, p_estado text,
                                         p_entrega timestamptz, p_total numeric, p_envio numeric DEFAULT 0,
                                         p_tipo text DEFAULT 'ZZ') RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO pedidos (cliente_id, fecha, estado, total, cargo_envio, cargo_envio_estado, monto_pagado, estado_pago, canal,
                         usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega, tipo_factura, motivo_cancelacion)
    VALUES (p_cli, p_fecha, p_estado, p_total, p_envio, CASE WHEN p_envio > 0 THEN 'cobrado' ELSE 'no_aplica' END,
            CASE WHEN p_tipo = 'VB' THEN p_total ELSE 0 END, CASE WHEN p_tipo = 'VB' THEN 'pagado' ELSE 'pendiente' END, 'app',
            p_uid, p_uid, p_suc, p_ch, p_entrega, p_tipo, CASE WHEN p_estado = 'cancelado' THEN 'no lo quiso' END)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  -- Lo que dice el resumen de anteayer, de ayer y de hoy en una clave.
  CREATE TEMP TABLE p10e_foto (clave text, suc bigint, d int, n numeric, total numeric) ON COMMIT DROP;
  CREATE OR REPLACE FUNCTION pg_temp.foto() RETURNS void LANGUAGE sql AS $f$
    DELETE FROM p10e_foto WHERE true;
    INSERT INTO p10e_foto
    SELECT k.clave, s.suc, x.d, (m.j->k.clave->>'pedidos')::numeric, (m.j->k.clave->>'total')::numeric
      FROM generate_series(0, 2) AS x(d)
      CROSS JOIN (VALUES (1::bigint), (NULL::bigint)) AS s(suc)
      CROSS JOIN LATERAL (SELECT public.bot_metricas_admin_dia(public._tablero_hoy() - x.d, s.suc)::jsonb AS j) m
      CROSS JOIN (VALUES ('entregado_dia'), ('ventas_dia')) AS k(clave);
  $f$;
  -- Lo que se agregó desde la foto: 'anteayer 0/0 · ayer 1/900 · hoy 0/0' (pedidos/plata).
  CREATE OR REPLACE FUNCTION pg_temp.agrego(p_clave text, p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s %s/%s', CASE f.d WHEN 0 THEN 'hoy' WHEN 1 THEN 'ayer' ELSE 'anteayer' END,
                             (m.j->p_clave->>'pedidos')::numeric - f.n,
                             trim_scale((m.j->p_clave->>'total')::numeric - f.total)), ' · ' ORDER BY f.d DESC)
      FROM p10e_foto f
      CROSS JOIN LATERAL (SELECT public.bot_metricas_admin_dia(public._tablero_hoy() - f.d, p_suc)::jsonb AS j) m
     WHERE f.clave = p_clave AND f.suc IS NOT DISTINCT FROM p_suc;
  $f$;

  -- -------------------------------------------------------------------- E1 --
  PERFORM pg_temp.foto();
  v_g1 := (public.reporte_gerencial(1, v_ante, v_ante, false, false)->'kpis'->>'venta')::numeric;
  v_g2 := (public.reporte_gerencial(1, v_ayer, v_ayer, false, false)->'kpis'->>'venta')::numeric;
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ante, 'entregado', pg_temp.arg(v_ayer, '11:00'), 900);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 1/900 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E1 · pedido anteayer y entregado ayer: el resumen de cada día sumó «%s»; se esperaba sólo ayer 1/900', v_txt);
  END IF;
  -- R1: tomado anteayer.
  v_txt := pg_temp.agrego('ventas_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 1/900 · ayer 0/0 · hoy 0/0' THEN
    v_fallas := v_fallas || format('R1 · (regresión) los tomados van por la fecha del pedido y sumaron «%s»', v_txt);
  END IF;
  -- R2: la venta es de ayer, cuando se entregó (#1891).
  v_g1 := (public.reporte_gerencial(1, v_ante, v_ante, false, false)->'kpis'->>'venta')::numeric - v_g1;
  v_g2 := (public.reporte_gerencial(1, v_ayer, v_ayer, false, false)->'kpis'->>'venta')::numeric - v_g2;
  IF v_g1 IS DISTINCT FROM 0 OR v_g2 IS DISTINCT FROM 900 THEN
    v_fallas := v_fallas || format('R2 · la venta del gerencial sumó %s anteayer y %s ayer; se esperaba 0 y 900', v_g1, v_g2);
  END IF;

  -- -------------------------------------------------------------------- E2 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ayer, 'entregado', pg_temp.arg(v_ayer, '16:00'), 500);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 1/500 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E2 · (regresión) pedido y entregado ayer sumó «%s»', v_txt);
  END IF;

  -- -------------------------------------------------------------------- E3 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ayer, 'entregado', pg_temp.arg(v_hoy, '00:05'), 700);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 0/0 · hoy 1/700' THEN
    v_fallas := v_fallas || format('E3 · pedido ayer y entregado hoy: sumó «%s»; se esperaba sólo hoy 1/700', v_txt);
  END IF;

  -- -------------------------------------------------------------------- E4 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ante, 'entregado', pg_temp.arg(v_ayer, '10:00'), 1100, 100);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 1/1000 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E4 · 1.100 con 100 de envío, entregado ayer: sumó «%s»; se esperaba ayer 1/1000', v_txt);
  END IF;

  -- -------------------------------------------------------------------- E5 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ante, 'entregado', pg_temp.arg(v_ayer, '23:30'), 10);
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ante, 'entregado', pg_temp.arg(v_hoy, '00:30'), 20);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 1/10 · hoy 1/20' THEN
    v_fallas := v_fallas || format('E5 · entregado ayer 23:30 (10) y hoy 00:30 (20): sumó «%s»; se esperaba ayer 1/10 y hoy 1/20', v_txt);
  END IF;

  -- -------------------------------------------------------------------- E6 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ante, 'entregado', pg_temp.arg(v_ayer, '12:00'), 300, 0, 'VB');
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ayer, 'entregado', pg_temp.arg(v_ayer, '12:00'), 300, 0, 'VB');
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_ayer, 'pendiente', 0, 0, 'pendiente', 'cambio', v_ad, v_ad, 1, v_ch) RETURNING id INTO v_id;
  INSERT INTO recorrido_cambios (pedido_id, cliente_id, producto_devuelto_id, cantidad_devuelta, producto_entregado_id,
                                 cantidad_entregada, sucursal_id, aplicado_at)
  VALUES (v_id, v_cli, v_prod, 1, v_prod, 1, 1, now());
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = pg_temp.arg(v_ayer, '12:00') WHERE id = v_id;
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 0/0 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E6 · (regresión) dos vales blancos y un canje entregados ayer sumaron «%s»', v_txt);
  END IF;

  -- -------------------------------------------------------------------- E7 --
  PERFORM pg_temp.foto();
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ayer, 'asignado', NULL, 40);
  PERFORM pg_temp.ped(v_cli, 1, v_ad, v_ch, v_ayer, 'cancelado', NULL, 0);
  PERFORM pg_temp.ped(v_cli2, 2, v_ad, v_ch2, v_ante, 'entregado', pg_temp.arg(v_ayer, '12:00'), 60);
  v_txt := pg_temp.agrego('entregado_dia', 1);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 0/0 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E7 · (regresión) en camino, cancelado y de otra sucursal sumaron «%s» en la sucursal 1', v_txt);
  END IF;
  -- -------------------------------------------------------------------- E8 --
  v_txt := pg_temp.agrego('entregado_dia', NULL);
  IF v_txt IS DISTINCT FROM 'anteayer 0/0 · ayer 1/60 · hoy 0/0' THEN
    v_fallas := v_fallas || format('E8 · todas las sucursales, con uno de la 2 pedido anteayer y entregado ayer: sumó «%s»; se esperaba ayer 1/60', v_txt);
  END IF;

  -- -------------------------------------------------------------------- F1 --
  SELECT string_agg(k, ',' ORDER BY k COLLATE "C") INTO v_claves
    FROM jsonb_object_keys(public.bot_metricas_admin_dia(v_ayer, 1)::jsonb) k;
  IF v_claves IS DISTINCT FROM 'cuentas_por_cobrar,cxc_vencido,delta_pct,entregado_dia,fecha,pendientes_entrega,pendientes_pago,promedio_7d,recorridos_hoy,rendiciones_pendientes,rutas_abiertas,stock_critico,sucursal_id,top_clientes,top_productos,transferencias_sin_verificar,ventas_dia' THEN
    v_fallas := v_fallas || format('F1 · (regresión) cambiaron las claves del JSON: %s', v_claves);
  END IF;
  SELECT string_agg(k || ':' || jsonb_typeof(j->k), ',' ORDER BY k COLLATE "C") INTO v_claves
    FROM (SELECT public.bot_metricas_admin_dia(v_ayer, 1)::jsonb->'entregado_dia' AS j) x, jsonb_object_keys(x.j) k;
  IF v_claves IS DISTINCT FROM 'pedidos:number,total:number' THEN
    v_fallas := v_fallas || format('F1 · (regresión) cambió entregado_dia: %s', v_claves);
  END IF;

  -- -------------------------------------------------------------------- F2 --
  IF has_function_privilege('anon', 'public.bot_metricas_admin_dia(date, bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_metricas_admin_dia(date, bigint)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.bot_metricas_admin_dia(date, bigint)', 'EXECUTE') THEN
    v_fallas := v_fallas || 'F2 · (regresión) bot_metricas_admin_dia la ejecuta sólo service_role';
  END IF;

  IF array_length(v_fallas, 1) IS NULL THEN
    RAISE EXCEPTION 'ENSAYO OK · «Entregado ayer» va por el día en que se entregó';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', array_length(v_fallas, 1), array_to_string(v_fallas, E'\n - ');
 END;
END $ensayo$;
