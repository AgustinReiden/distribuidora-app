-- Ensayo de la venta por fecha de entrega (#1891). Son las pruebas de aceptación que aprobó el dueño el
-- 31/12/2026, más las X, que sumó la implementación (rotación de combos, alerta de productos sin costo y venta a
-- empleados en las metas).
--
-- Todo corre en una transacción que se deshace, con sucursales, personas, clientes y montos inventados. Termina
-- en «ENSAYO OK» o en «ENSAYO FALLÓ» con cada prueba que falló, lo que esperaba y lo que dio. Sin la migración
-- falla.
BEGIN;
CREATE TEMP TABLE r (n serial, id text, tipo text, que text, obtuvo text, espera text) ON COMMIT DROP;
CREATE TEMP TABLE k (clave text PRIMARY KEY, v text) ON COMMIT DROP;
-- tipo 'cambia' = falla sin la migración; 'queda' = andaba antes y no se puede romper.
CREATE FUNCTION pg_temp.v(p_id text, p_tipo text, p_que text, p_obtuvo text, p_espera text) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO r(id, tipo, que, obtuvo, espera) VALUES (p_id, p_tipo, p_que, COALESCE(p_obtuvo, 'nada'), p_espera) $f$;
CREATE FUNCTION pg_temp.g(p text) RETURNS text LANGUAGE sql AS $f$ SELECT v FROM k WHERE clave = p $f$;
CREATE FUNCTION pg_temp.b(p text) RETURNS bigint LANGUAGE sql AS $f$ SELECT v::bigint FROM k WHERE clave = p $f$;
-- Corre algo como una persona parada en una sucursal; el error vuelve como texto.
CREATE FUNCTION pg_temp.como(p_quien text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.g(p_quien), 'role', 'authenticated')::text, true),
          set_config('request.headers', json_build_object('x-sucursal-id', pg_temp.g('suc'))::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLSTATE || ': ' || split_part(SQLERRM, E'\n', 1);
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  RETURN v;
END $f$;
-- Lo mismo como el servidor (el bot).
CREATE FUNCTION pg_temp.srv(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  EXECUTE p_sql INTO v; RETURN v;
EXCEPTION WHEN OTHERS THEN RETURN 'ERROR ' || SQLSTATE || ': ' || split_part(SQLERRM, E'\n', 1);
END $f$;
CREATE FUNCTION pg_temp.persona(p_nombre text, p_rol text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE u uuid := gen_random_uuid(); s bigint := pg_temp.b('suc');
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'en-' || u || '@ensayo.invalid',
          jsonb_build_object('rol', p_rol, 'sucursal_id', s), jsonb_build_object('nombre', p_nombre), now(), now());
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (u, s, true) ON CONFLICT DO NOTHING;
  INSERT INTO k VALUES (p_nombre, u::text);
  RETURN u;
END $f$;
CREATE FUNCTION pg_temp.ar(p timestamp) RETURNS timestamptz LANGUAGE sql AS $f$ SELECT p AT TIME ZONE 'America/Argentina/Buenos_Aires' $f$;
-- Una boleta de p_monto: unidades a $ 100 con costo $ 60. Sin p_entrega queda pendiente.
CREATE FUNCTION pg_temp.bol(p_clave text, p_ven text, p_cli text, p_dia date, p_entrega timestamp, p_monto int,
                            p_tf text DEFAULT 'ZZ', p_prod text DEFAULT 'prod') RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE i bigint; s bigint := pg_temp.b('suc');
BEGIN
  INSERT INTO pedidos (cliente_id, sucursal_id, usuario_id, total, estado, fecha, fecha_entrega, canal, retiro_deposito,
                       tipo_factura, estado_pago, monto_pagado, forma_pago, total_neto, total_iva)
  VALUES (pg_temp.b(p_cli), s, pg_temp.g(p_ven)::uuid, p_monto, CASE WHEN p_entrega IS NULL THEN 'pendiente' ELSE 'entregado' END,
          p_dia, pg_temp.ar(p_entrega), 'app', true, p_tf,
          CASE WHEN p_tf = 'VB' THEN 'pagado' ELSE 'pendiente' END, CASE WHEN p_tf = 'VB' THEN p_monto ELSE 0 END, 'efectivo',
          CASE WHEN p_tf = 'FC' THEN p_monto * 0.8 ELSE p_monto END, CASE WHEN p_tf = 'FC' THEN p_monto * 0.2 ELSE 0 END)
  RETURNING id INTO i;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, costo_unitario_al_crear,
                            neto_unitario, iva_unitario, porcentaje_iva, ingreso_real_unitario)
  VALUES (i, pg_temp.b(p_prod), p_monto / 100, 100, p_monto, s, 60, CASE WHEN p_tf = 'FC' THEN 80 ELSE 100 END,
          CASE WHEN p_tf = 'FC' THEN 20 ELSE 0 END, 21, CASE WHEN p_tf = 'FC' THEN 80 ELSE 100 END);
  INSERT INTO k VALUES (p_clave, i::text);
  RETURN i;
END $f$;
-- Una consulta por mes, con $1 y $2 = desde y hasta: 'jul 1000 · ago 2000 · …' (sin decimales).
CREATE FUNCTION pg_temp.meses(p_quien text, p_sql text, p_desde date DEFAULT '2026-07-01', p_n int DEFAULT 4) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE o text := ''; d date; h date; x text; q text;
BEGIN
  FOR i IN 0..p_n - 1 LOOP
    d := (p_desde + make_interval(months => i))::date; h := (d + interval '1 month - 1 day')::date;
    q := replace(replace(p_sql, '$1', quote_literal(d) || '::date'), '$2', quote_literal(h) || '::date');
    x := CASE WHEN p_quien = 'servidor' THEN pg_temp.srv(q) ELSE pg_temp.como(p_quien, q) END;
    IF x ~ '^-?[0-9.]+$' THEN x := round(x::numeric)::text; END IF;
    o := o || CASE WHEN o = '' THEN '' ELSE ' · ' END
         || (ARRAY['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'])[extract(month FROM d)::int] || ' ' || COALESCE(x, '0');
  END LOOP;
  RETURN o;
END $f$;
-- Una sucursal nueva con su gente, sus clientes y su producto: cada parte empieza de cero.
CREATE FUNCTION pg_temp.escenario() RETURNS void LANGUAGE plpgsql AS $d$
DECLARE s bigint; i bigint;
BEGIN
  TRUNCATE k;
  INSERT INTO sucursales (nombre) VALUES ('Ensayo entrega ' || gen_random_uuid()) RETURNING id INTO s;
  INSERT INTO k VALUES ('suc', s);
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (s) ON CONFLICT DO NOTHING;
  UPDATE politicas_comerciales SET comision_pct_preventista = 10, comision_pct_otros = 10 WHERE sucursal_id = s;
  PERFORM pg_temp.persona('Ana', 'admin'), pg_temp.persona('Vera', 'preventista'), pg_temp.persona('Hugo', 'preventista'), pg_temp.persona('Eva', 'encargado');
  INSERT INTO zonas (nombre, sucursal_id) VALUES ('Centro', s) RETURNING id INTO i;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES ('Kiosco Sol', 'Kiosco Sol', 'Calle 1', s, i) RETURNING id INTO i;
  INSERT INTO k VALUES ('sol', i);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('Kiosco Luna', 'Kiosco Luna', 'Calle 2', s) RETURNING id INTO i;
  INSERT INTO k VALUES ('luna', i);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, costo_real, sucursal_id, categoria) VALUES ('Fardo', 100, 100000, 60, 60, s, 'GASEOSAS') RETURNING id INTO i;
  INSERT INTO k VALUES ('prod', i);
END $d$;

-- ═══ Parte 1 · Los reportes, mes por mes ═══
SELECT pg_temp.escenario();
-- Cada boleta vale el doble que la anterior: mirando un total se sabe qué boletas entraron.
SELECT pg_temp.bol('julio',  'Vera', 'sol', '2026-07-30', '2026-08-02 12:00', 1000);         -- cargada antes del 1/8
SELECT pg_temp.bol('agosto', 'Vera', 'sol', '2026-08-10', '2026-08-12 12:00', 2000);         -- mismo mes
SELECT pg_temp.bol('cruza',  'Vera', 'sol', '2026-08-30', '2026-09-02 12:00', 4000, 'FC');   -- cruza de mes; lleva la nota
SELECT pg_temp.bol('noche',  'Vera', 'sol', '2026-09-29', '2026-09-30 22:30', 8000);         -- a esa hora en Londres ya es octubre
SELECT pg_temp.bol('octubre','Vera', 'sol', '2026-09-28', '2026-10-01 09:00', 16000);        -- cruza de mes
SELECT pg_temp.bol('falta',  'Vera', 'luna','2026-09-15', NULL, 32000);                      -- sin entregar
SELECT pg_temp.bol('vale',   'Ana',  'luna','2026-08-31', '2026-09-01 12:00', 500, 'VB');    -- consumo interno
-- La boleta de octubre: 1.000 de sus 16.000 son de un producto que se borró, y lleva 10 u. de regalo.
-- 5.000 van en un combo.
UPDATE pedido_items SET cantidad = 100, subtotal = 10000 WHERE pedido_id = pg_temp.b('octubre');
WITH c AS (INSERT INTO combos (sucursal_id, nombre, fecha_inicio, precio) VALUES (pg_temp.b('suc'), 'Combo', '2026-06-01', 100) RETURNING id)
INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, costo_unitario_al_crear, combo_id, precio_sin_combo_unitario, origen_precio)
  SELECT pg_temp.b('octubre'), pg_temp.b('prod'), 50, 100, 5000, pg_temp.b('suc'), 60, id, 110, 'combo' FROM c;
SET LOCAL session_replication_role = replica;  -- un renglón cuyo producto ya no está no se puede cargar por el camino normal
INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, costo_unitario_al_crear)
  VALUES (pg_temp.b('octubre'), NULL, 10, 100, 1000, pg_temp.b('suc'), 60);
SET LOCAL session_replication_role = origin;
WITH p AS (INSERT INTO promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
           VALUES ('Promo', 'bonificacion', '2026-06-01', pg_temp.b('suc'), true, pg_temp.b('prod')) RETURNING id)
INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, costo_unitario_al_crear, es_bonificacion, promocion_id, origen_precio)
  SELECT pg_temp.b('octubre'), pg_temp.b('prod'), 10, 0, 0, pg_temp.b('suc'), 60, true, id, 'bonificacion' FROM p;
-- La nota: 10 de las 40 unidades de «cruza» vuelven al stock.
INSERT INTO k SELECT 'nota', pg_temp.como('Ana', format($q$SELECT (public.crear_nota_credito_venta(%s, %s, %L::jsonb, 'cliente_rechaza', 'ensayo', %L::uuid))->>'nota_credito_id'$q$,
  pg_temp.b('cruza'), pg_temp.b('sol'), jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT min(id) FROM pedido_items WHERE pedido_id = pg_temp.b('cruza')), 'cantidad', 10, 'mercaderia', true)), gen_random_uuid()));
-- A · Venta, costo, regalos y márgenes, mes por mes. La suma de julio a octubre no cambia: cambia el mes.
SELECT pg_temp.v('A1','cambia','Reporte gerencial: la venta va al mes de la entrega, y la nota de crédito con su boleta',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,venta}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A2','cambia','Reporte gerencial: el costo se mueve con la venta (con la mercadería que devolvió la nota)',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,cmv}''', pg_temp.b('suc'))), 'jul 600 · ago 1200 · sep 6600 · oct 9600');
SELECT pg_temp.v('A3','cambia','Reporte gerencial: el margen se mueve con la venta',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,margen_neto}''', pg_temp.b('suc'))), 'jul 400 · ago 800 · sep 4400 · oct 5800');
SELECT pg_temp.v('A3b','cambia','Reporte gerencial: el margen sin IVA también',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,margen_real_neto}''', pg_temp.b('suc'))), 'jul 400 · ago 800 · sep 3800 · oct 5800');
SELECT pg_temp.v('A4','cambia','Reporte gerencial: el costo de los regalos se mueve con su boleta',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,bonif}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 0 · oct 600');
SELECT pg_temp.v('A5','cambia','Reporte gerencial: las unidades también',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,unidades}''', pg_temp.b('suc'))), 'jul 10 · ago 20 · sep 110 · oct 160');
SELECT pg_temp.v('A6','cambia','Reporte gerencial: la nota de crédito resta en el mes en que se entregó su boleta',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,notas_credito_venta}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 1000 · oct 0');
SELECT pg_temp.v('A7','cambia','Reporte gerencial: el consumo interno (vale blanco) va por el día que salió',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,consumo_interno,monto}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 500 · oct 0');
SELECT pg_temp.v('A8','cambia','Reporte gerencial: la base de la comisión se mueve con la venta',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,base_comision}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A9','cambia','El cuadro mes por mes del gerencial da lo mismo que pedir cada mes',
  (SELECT string_agg(e->>'mes' || ' ' || round((e->>'venta')::numeric), ' · ' ORDER BY e->>'mes') FROM jsonb_array_elements(
    pg_temp.como('Ana', format('SELECT public.reporte_gerencial(%s,''2026-07-01'',''2026-10-31'')->''mensual''', pg_temp.b('suc')))::jsonb) e),
  '2026-07 1000 · 2026-08 2000 · 2026-09 11000 · 2026-10 16000');
SELECT pg_temp.v('A10','cambia','Ventas por cliente', pg_temp.meses('Ana', format('SELECT public.reporte_ventas_por_cliente($1,$2,NULL,%s)#>>''{totales,total}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A11','cambia','Ventas por zona', pg_temp.meses('Ana', format('SELECT public.reporte_ventas_por_cliente($1,$2,NULL,%s)#>>''{zonas,0,total}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A12','cambia','Ventas por preventista', pg_temp.meses('Ana', format('SELECT sum((e->>''totalVentas'')::numeric)::text FROM jsonb_array_elements(public.reporte_ventas_por_preventista($1,$2,%s)) e', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A13','cambia','Rentabilidad por producto (este reporte no resta notas, como hoy)', pg_temp.meses('Ana', format('SELECT public.reporte_rentabilidad($1,$2,%s)#>>''{totales,ventasBrutas}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 12000 · oct 16000');
SELECT pg_temp.v('A14','cambia','Bonificaciones: el regalo va al mes en que salió', pg_temp.meses('Ana', format('SELECT public.reporte_bonificaciones($1,$2,%s)#>>''{totales,costo}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 0 · oct 600');
SELECT pg_temp.v('A15','cambia','Combos', pg_temp.meses('Ana', format('SELECT public.reporte_combos(%s,$1,$2)#>>''{kpis,venta}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 0 · oct 5000');
SELECT pg_temp.v('A16','cambia','Tablero por rubro', pg_temp.meses('servidor', format('SELECT public.tablero_categorias(%s,$1,$2)->>''total''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A17','cambia','Tablero de facturación mensual', (SELECT string_agg((e->>'mes') || ':' || round((e->>'total')::numeric), ' ' ORDER BY (e->>'mes')::int) FROM jsonb_array_elements(
    pg_temp.srv(format('SELECT public.tablero_facturacion_mensual(%s,2026)->''meses''', pg_temp.b('suc')))::jsonb) e WHERE (e->>'mes')::int BETWEEN 7 AND 10), '7:1000 8:2000 9:11000 10:16000');
SELECT pg_temp.v('A18','cambia','Tablero de cobertura por zona', pg_temp.meses('servidor', format('SELECT public.tablero_cobertura(%s,$1)#>>''{totales,facturacion}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('A19','cambia','El renglón de un producto que ya se borró sigue contando, en el mes en que salió',
  pg_temp.meses('Ana', format('SELECT sum((e->>''venta'')::numeric)::text FROM jsonb_array_elements(public.reporte_gerencial(%s,$1,$2)->''categorias'') e WHERE e->>''categoria'' = ''(producto borrado)''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 0 · oct 1000');
SELECT pg_temp.v('A20','queda','La venta total de julio a octubre no cambia: nada se pierde ni se cuenta dos veces',
  round(pg_temp.como('Ana', format('SELECT public.reporte_gerencial(%s,''2026-07-01'',''2026-10-31'')#>>''{kpis,venta}''', pg_temp.b('suc')))::numeric)::text, '30000');
SELECT pg_temp.v('A21','queda','Los reportes cierran entre sí en cada mes (gerencial = clientes = preventistas = rubros)',
  pg_temp.meses('Ana', format($q$SELECT CASE WHEN g = c AND g = p AND g = r THEN 'cierra' ELSE concat_ws('/', g, c, p, r) END FROM (SELECT
    (j#>>'{kpis,venta}')::numeric AS g, (public.reporte_ventas_por_cliente($1,$2,NULL,%1$s)#>>'{totales,total}')::numeric AS c,
    COALESCE((SELECT sum((e->>'totalVentas')::numeric) FROM jsonb_array_elements(public.reporte_ventas_por_preventista($1,$2,%1$s)) e), 0) AS p,
    COALESCE((SELECT sum((e->>'venta')::numeric) FROM jsonb_array_elements(j->'categorias') e), 0) AS r
    FROM (SELECT public.reporte_gerencial(%1$s,$1,$2) AS j) z) x$q$, pg_temp.b('suc'))), 'jul cierra · ago cierra · sep cierra · oct cierra');
SELECT pg_temp.v('A22','cambia','El día es el argentino: lo entregado el 30/9 a las 22:30 es venta del 30/9, y lo del 1/10 a la mañana, del 1/10',
  (SELECT string_agg(right(e->>0, 5) || ' ' || round((e->>1)::numeric), ' · ' ORDER BY e->>0) FROM jsonb_array_elements(
    pg_temp.como('Ana', format('SELECT public.reporte_gerencial(%s,''2026-09-10'',''2026-10-31'')->''%s''', pg_temp.b('suc'), 'serie_diaria'))::jsonb) e), '09-30 8000 · 10-01 16000');

-- B · Estado de resultados
SELECT pg_temp.v('B1','cambia','Estado de resultados: la venta', pg_temp.meses('Ana', format('SELECT public.estado_resultados(%s,$1)#>>''{actual,ingresos,venta}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('B2','cambia','Estado de resultados: el margen bruto', pg_temp.meses('Ana', format('SELECT public.estado_resultados(%s,$1)#>>''{actual,margen_bruto,total}''', pg_temp.b('suc'))), 'jul 400 · ago 800 · sep 4400 · oct 5800');
SELECT pg_temp.v('B3','cambia','Estado de resultados: el consumo interno', pg_temp.meses('Ana', format('SELECT public.estado_resultados(%s,$1)#>>''{actual,consumo_interno,total}''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 500 · oct 0');
SELECT pg_temp.v('B4','cambia','Estado de resultados: la comisión que resta es la de lo vendido en ese mes (2 %)', pg_temp.meses('Ana', format('SELECT public.estado_resultados(%s,$1)#>>''{actual,contribucion,comisiones}''', pg_temp.b('suc'))), 'jul 20 · ago 40 · sep 220 · oct 320');
SELECT pg_temp.v('B5','queda','Estado de resultados: la contribución cierra con sus renglones, mes por mes', pg_temp.meses('Ana', format($q$SELECT CASE WHEN (e#>>'{contribucion,total}')::numeric = (e#>>'{margen_bruto,total}')::numeric - (e#>>'{contribucion,mermas}')::numeric - (e#>>'{contribucion,comisiones}')::numeric THEN 'cierra' ELSE 'no' END FROM (SELECT public.estado_resultados(%s,$1)->'actual' AS e) x$q$, pg_temp.b('suc'))), 'jul cierra · ago cierra · sep cierra · oct cierra');
-- El IVA de lo comprado con factura: un producto comprado a 100 + 21 de IVA; 40 unidades cargadas el 30/11 y entregadas el 2/12.
DO $d$
DECLARE i bigint; t timestamptz := '2026-11-01 12:00-03'; x text;
BEGIN
  INSERT INTO productos (nombre, precio, stock, sucursal_id, porcentaje_iva, condicion_iva) VALUES ('Bidón', 100, 0, pg_temp.b('suc'), 21, 'gravado') RETURNING id INTO i;
  INSERT INTO k VALUES ('bidon', i);
  INSERT INTO proveedores (nombre, sucursal_id) VALUES ('Proveedor', pg_temp.b('suc')) RETURNING id INTO i;
  x := pg_temp.como('Ana', format('SELECT public.registrar_compra_completa(%s,''Proveedor'',''A-1'',''2026-11-01''::date,10000,2100,0,12100,''efectivo'',NULL,%L::uuid,%L::jsonb,''FC'',p_letra_comprobante=>''A'')::text', i, pg_temp.g('Ana'),
    jsonb_build_array(jsonb_build_object('producto_id', pg_temp.b('bidon'), 'cantidad', 100, 'costo_unitario', 100, 'subtotal', 10000, 'bonificacion', 0, 'porcentaje_iva', 21, 'impuestos_internos', 0, 'condicion_iva', 'gravado'))));
  IF x LIKE 'ERROR%' THEN RAISE EXCEPTION 'la compra: %', x; END IF;
  UPDATE compras SET created_at = t WHERE sucursal_id = pg_temp.b('suc');
  UPDATE compra_items SET created_at = t WHERE sucursal_id = pg_temp.b('suc');
  UPDATE stock_historico SET created_at = t WHERE producto_id = pg_temp.b('bidon');
END $d$;
SELECT pg_temp.bol('conIva', 'Hugo', 'luna', '2026-11-30', '2026-12-02 12:00', 4000, 'ZZ', 'bidon');
SELECT pg_temp.v('B6','cambia','Estado de resultados: el IVA de lo comprado va con la mercadería que salió ($ 21 × 40 unidades)',
  pg_temp.meses('Ana', format('SELECT public.estado_resultados(%s,$1)#>>''{actual,iva_compras,total}''', pg_temp.b('suc')), '2026-11-01', 2), 'nov 0 · dic 840');

-- C · Lo que no cambia
SELECT pg_temp.v('C1','queda','Un pedido cargado el 30/7 y entregado el 2/8 sigue en julio: hasta el 1/8 nada se mueve',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,pedidos}''', pg_temp.b('suc')), '2026-07-01', 1), 'jul 1');
SELECT pg_temp.v('C2','queda','Posición fiscal: lo facturado sigue por la fecha del pedido, y su nota también',
  pg_temp.meses('Ana', format('SELECT concat_ws(''/'', round((v->>''fc_venta'')::numeric), round((v->>''iva_debito'')::numeric), round((v->>''nc_fc_monto'')::numeric), round((v->>''zz_venta'')::numeric), round((v->>''vb_monto'')::numeric)) FROM (SELECT public.posicion_fiscal(%s,$1,$2)->''ventas'' AS v) x', pg_temp.b('suc'))),
  'jul 0/0/0/1000/0 · ago 3000/600/1000/2000/500 · sep 0/0/0/24000/0 · oct 0/0/0/0/0');
SELECT pg_temp.v('C3','queda','La fecha guardada en la nota de crédito no se toca', (SELECT fecha::text FROM notas_credito_venta WHERE id = pg_temp.b('nota')), '2026-08-30');
SELECT pg_temp.v('C4','cambia','Con «Incluir no entregados», lo que falta entregar sigue por la fecha del pedido (15/9) y lo entregado por la entrega',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2,true)#>>''{kpis,venta}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 43000 · oct 16000');
SELECT pg_temp.v('C5','queda','El bot: «en curso» sigue por la fecha del pedido', pg_temp.meses('servidor', format('SELECT public.bot_ventas_periodo($1,$2,%s)->>''en_curso_monto''', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 32000 · oct 0');
INSERT INTO empleados (nombre, puesto, sucursal_id, usuario_id, creado_por) VALUES ('Vera', 'preventista', pg_temp.b('suc'), pg_temp.g('Vera')::uuid, pg_temp.g('Ana')::uuid);
INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por)
  SELECT id, '2026-07-01', 0, 'mensual', true, pg_temp.g('Ana')::uuid FROM empleados WHERE sucursal_id = pg_temp.b('suc');
SELECT pg_temp.v('C6','queda','Lo que se le liquida a Vera no cambia: ya va por entrega (acumulado a fin de cada mes)',
  (SELECT string_agg(to_char(h, 'DD/MM') || ' ' || COALESCE((SELECT round(sum(l.base)) FROM empleados e, public._liquidacion_lineas(e, h) l WHERE e.sucursal_id = pg_temp.b('suc')), 0), ' · ' ORDER BY h)
     FROM unnest(ARRAY['2026-07-31','2026-08-31','2026-09-30','2026-10-31']::date[]) h), '31/07 0 · 31/08 3000 · 30/09 14000 · 31/10 30000');

-- D · Comisiones y el bot 
SELECT pg_temp.v('D1','cambia','Comisiones: la base de cada mes es lo entregado en ese mes, igual que el estado de resultados',
  pg_temp.meses('Ana', format('SELECT public.calcular_comisiones($1,$2,ARRAY[%s]::bigint[])#>>''{totales,base}''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('D2','cambia','Bot, «cuánto vendimos»', pg_temp.meses('servidor', format('SELECT public.bot_ventas_periodo($1,$2,%s)->>''total_ventas''', pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('D3','cambia','Bot, «cuánto vendí» de un preventista', pg_temp.meses('servidor', format('SELECT public.bot_mis_ventas(%L,$1,$2,%s)->>''total_ventas''', pg_temp.g('Vera'), pg_temp.b('suc'))), 'jul 1000 · ago 2000 · sep 11000 · oct 16000');
SELECT pg_temp.v('D4','cambia','Bot, quién vendió más de un producto (unidades, sin restar notas, como hoy)', pg_temp.meses('servidor', format('SELECT public.bot_ranking_preventistas_por_producto(ARRAY[%s]::bigint[],$1,$2,%s)->>''unidades_total''', pg_temp.b('prod'), pg_temp.b('suc'))), 'jul 10 · ago 20 · sep 120 · oct 150');
SELECT pg_temp.v('D5','queda','Ritmo de compra: la última compra de Kiosco Sol sigue siendo el día que pidió (29/9), no el que recibió',
  pg_temp.srv(format('SELECT ultima_compra::text FROM public.clientes_ritmo_compra(%s,''admin'',%L::uuid) WHERE cliente_id = %s', pg_temp.b('suc'), pg_temp.g('Ana'), pg_temp.b('sol'))), '2026-09-29');
SELECT pg_temp.v('D6','queda','Rechazos: sigue por la fecha del pedido (un cancelado no tiene fecha de entrega)',
  pg_temp.meses('Ana', format('SELECT public.reporte_rechazos($1,$2,%s)#>>''{totales,pedidos_salieron}''', pg_temp.b('suc'))), 'jul 1 · ago 2 · sep 2 · oct 0');
-- E · Lo que leen las pantallas de la base
SELECT pg_temp.v('E1','cambia','El preventista ve sus notas de crédito en el mes de la entrega de la boleta',
  pg_temp.meses('Vera', 'SELECT sum(total)::text FROM public.notas_credito_venta_del_vendedor($1,$2,NULL)'), 'jul 0 · ago 0 · sep 1000 · oct 0');
SELECT pg_temp.v('E2','cambia','Los textos que manda la base dicen «entrega» (clientes, bonificaciones, ficha de producto del bot)',
  concat_ws(' · ',
    CASE WHEN pg_temp.como('Ana', format('SELECT public.reporte_ventas_por_cliente(''2026-09-01'',''2026-09-30'',NULL,%s)#>>''{meta,criterio}''', pg_temp.b('suc'))) ~* 'fecha de (la )?entrega' THEN 'sí' ELSE 'no' END,
    CASE WHEN pg_temp.como('Ana', format('SELECT public.reporte_bonificaciones(''2026-09-01'',''2026-09-30'',%s)#>>''{meta,criterio}''', pg_temp.b('suc'))) ~* 'fecha de (la )?entrega' THEN 'sí' ELSE 'no' END,
    CASE WHEN pg_temp.srv(format('SELECT public.bot_ficha_producto(%s,%s,%L::uuid)->>''criterio''', pg_temp.b('prod'), pg_temp.b('suc'), pg_temp.g('Ana'))) ~* 'fecha de (la )?entrega' THEN 'sí' ELSE 'no' END), 'sí · sí · sí');
-- X · Lo que no tenía prueba propia
INSERT INTO combo_componentes (combo_id, producto_id, cantidad, sucursal_id, componente)
  SELECT id, pg_temp.b('prod'), 1, sucursal_id, 1 FROM combos WHERE sucursal_id = pg_temp.b('suc');
UPDATE combos SET fecha_inicio = '2026-09-01', fecha_fin = '2026-09-30' WHERE sucursal_id = pg_temp.b('suc');
SELECT pg_temp.v('X1','queda','Rotación de combos: «antes» y «durante» van por el día del pedido, que es el que rige la vigencia (lo pedido el 30/8 y entregado el 2/9 es de antes)',
  pg_temp.como('Ana', format('SELECT concat_ws('' · '', c#>>''{productos,0,unidades_antes}'', c#>>''{productos,0,unidades_durante}'') FROM jsonb_array_elements(public.reporte_combos_rotacion(%s,''2026-09-01'',''2026-09-30'')->''combos'') c', pg_temp.b('suc'))), '60 · 230');
UPDATE pedido_items SET costo_unitario_al_crear = NULL WHERE pedido_id = pg_temp.b('octubre') AND producto_id IS NULL;
SELECT pg_temp.v('X2','cambia','Alerta de productos sin costo: la línea sin costo sale en el mes en que se entregó, con su venta',
  pg_temp.meses('Ana', format('SELECT sum((e->>''valor'')::numeric)::text FROM jsonb_array_elements(public.reporte_alerta_detalle(%s,''productos_sin_costo'',$1,$2)) e', pg_temp.b('suc'))), 'jul 0 · ago 0 · sep 0 · oct 1000');

-- ═══ Parte 2 · Entregar con atraso, cambiar la entrega, revertirla ═══
SELECT pg_temp.escenario();
-- V · Qué pasa al entregar con atraso, cambiar la entrega o revertirla. Todo por la app, con fechas cercanas a hoy (H).
CREATE FUNCTION pg_temp.h(p int) RETURNS date LANGUAGE sql AS $f$ SELECT public._tablero_hoy() - p $f$;
-- La venta de cada uno de los últimos p días: 'H-3 1000 · H 2000' (sólo los que vendieron).
CREATE FUNCTION pg_temp.dias(p int DEFAULT 6) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE o text; x text; i int;
BEGIN
  FOR i IN REVERSE p..0 LOOP
    x := pg_temp.como('Ana', format('SELECT public.reporte_gerencial(%s,%L,%L)#>>''{kpis,venta}''', pg_temp.b('suc'), pg_temp.h(i), pg_temp.h(i)));
    IF x LIKE 'ERROR%' THEN RETURN x; END IF;
    IF x::numeric <> 0 THEN o := concat_ws(' · ', o, 'H' || CASE WHEN i = 0 THEN '' ELSE '-' || i END || ' ' || round(x::numeric)); END IF;
  END LOOP;
  RETURN COALESCE(o, 'ninguna');
END $f$;
SELECT pg_temp.persona('Raúl', 'transportista');
SELECT pg_temp.bol('p', 'Vera', 'sol', pg_temp.h(5), NULL, 1000);
UPDATE pedidos SET retiro_deposito = false WHERE id = pg_temp.b('p');
SELECT pg_temp.v('V1','queda','Sin entregar no es venta', pg_temp.dias(), 'ninguna');
SELECT pg_temp.v('V2a','queda','Eva (encargada) lo marca entregado hoy, pero con fecha de hace 2 días', pg_temp.como('Eva', format('SELECT public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid, %L::date)::text', pg_temp.b('p'), pg_temp.g('Raúl'), pg_temp.h(2))), '1');
SELECT pg_temp.v('V2','cambia','Entrega atrasada: es venta del día que se pone como entrega, no del día en que se marca', pg_temp.dias(), 'H-2 1000');
SELECT pg_temp.v('V3a','queda','Ana le cambia la entrega a hace 1 día', left(pg_temp.como('Ana', format('SELECT public.actualizar_fechas_y_notas_pedido(p_pedido_id => %s, p_notas => NULL, p_fecha_entrega => %L::timestamptz)->>''success''', pg_temp.b('p'), pg_temp.ar(pg_temp.h(1) + time '12:00'))), 90), 'true');
SELECT pg_temp.v('V3','cambia','Cambiar la entrega mueve la venta a ese día', pg_temp.dias(), 'H-1 1000');
SELECT pg_temp.v('V4a','queda','Ana le cambia la fecha del pedido sin tocar la entrega', left(pg_temp.como('Ana', format('SELECT public.actualizar_fechas_y_notas_pedido(p_pedido_id => %s, p_notas => NULL, p_fecha => %L::date)->>''success''', pg_temp.b('p'), pg_temp.h(4))), 90), 'true');
SELECT pg_temp.v('V4','cambia','Cambiar la fecha del pedido ya no mueve la venta de un entregado', pg_temp.dias(), 'H-1 1000');
SELECT pg_temp.v('V5a','queda','Se revierte la entrega', pg_temp.como('Ana', format('WITH u AS (UPDATE pedidos SET estado = ''pendiente'', fecha_entrega = NULL WHERE id = %s RETURNING estado) SELECT estado FROM u', pg_temp.b('p'))), 'pendiente');
SELECT pg_temp.v('V5','queda','Revertir la entrega la saca de la venta', pg_temp.dias(), 'ninguna');
SELECT pg_temp.v('V6a','queda','Se entrega de nuevo, hoy', pg_temp.como('Eva', format('SELECT public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid)::text', pg_temp.b('p'), pg_temp.g('Raúl'))), '1');
SELECT pg_temp.v('V6','cambia','Entregado de nuevo, vuelve a ser venta el día de la nueva entrega, una sola vez', pg_temp.dias(), 'H 1000');
-- «La venta de hoy» del bot: Vera cargó hoy un pedido de 2.000 que todavía no salió.
SELECT pg_temp.bol('nuevo', 'Vera', 'luna', pg_temp.h(0), NULL, 2000);
SELECT pg_temp.v('V7','cambia','Bot, «cuánto vendimos hoy»: lo entregado hoy; lo cargado y sin entregar va aparte, en curso',
  pg_temp.srv(format('SELECT concat(''vendido '', round((v->>''total_ventas'')::numeric), '' · en curso '', round((v->>''en_curso_monto'')::numeric)) FROM (SELECT public.bot_ventas_periodo(%L,%L,%s) AS v) x', pg_temp.h(0), pg_temp.h(0), pg_temp.b('suc'))), 'vendido 1000 · en curso 2000');
SELECT pg_temp.v('V8','queda','Resumen de Telegram: «tomados» sigue siendo lo que se cargó ese día',
  pg_temp.srv(format('SELECT round((public.bot_metricas_admin_dia(%L,%s)#>>''{ventas_dia,total}'')::numeric)::text', pg_temp.h(0), pg_temp.b('suc'))), '2000');
-- Las unidades vendidas de los últimos 30 días: un pedido de hace 32 días entregado hace 28.
SELECT pg_temp.bol('viejo', 'Vera', 'sol', pg_temp.h(32), (pg_temp.h(28) + time '12:00')::timestamp, 4000);
SELECT pg_temp.v('V9','cambia','Productos para reponer: lo vendido en 30 días cuenta lo entregado en esos 30 días',
  pg_temp.como('Ana', format('SELECT e->>''vendido'' FROM jsonb_array_elements(public.productos_para_reponer()->''productos'') e WHERE (e->>''producto_id'')::bigint = %s', pg_temp.b('prod'))), '50');
SELECT pg_temp.v('V10','cambia','Bot, stock y ventas: lo mismo',
  pg_temp.srv(format('SELECT public.bot_stock_y_ventas(%s,''admin'',%L::uuid)#>>''{productos,0,vendidas_30d}''', pg_temp.b('suc'), pg_temp.g('Ana'))), '50');
-- W · Que no se ponga lento: 20.000 pedidos viejos. Se cuentan los bloques leídos, no los segundos.
SET LOCAL session_replication_role = replica;
INSERT INTO pedidos (cliente_id, sucursal_id, usuario_id, total, estado, fecha, fecha_entrega, canal, retiro_deposito, tipo_factura)
  SELECT pg_temp.b('sol'), pg_temp.b('suc'), pg_temp.g('Vera')::uuid, 100, 'entregado', d, pg_temp.ar(d + time '12:00') + interval '1 day', 'app', true, 'ZZ'
    FROM (SELECT DATE '2024-01-01' + (i / 32) AS d FROM generate_series(0, 19999) i) x;
SET LOCAL session_replication_role = origin;
ANALYZE pedidos;
DO $d$
DECLARE a bigint; b bigint; t bigint;
BEGIN
  t := pg_relation_size('public.pedidos') / 8192;
  a := pg_stat_get_xact_blocks_fetched('public.pedidos'::regclass);
  PERFORM pg_temp.como('Ana', format('SELECT public.reporte_ventas_por_preventista(%L,%L,%s)::text', pg_temp.h(6), pg_temp.h(0), pg_temp.b('suc')));
  b := pg_stat_get_xact_blocks_fetched('public.pedidos'::regclass) - a;
  PERFORM pg_temp.v('W1','queda', 'Pedir una semana no recorre los 20.000 pedidos viejos (bloques leídos contra los de la tabla)',
    CASE WHEN b < t / 4 THEN 'lee poco' ELSE format('leyó %s de %s', b, t) END, 'lee poco');
END $d$;

-- ═══ Parte 3 · Metas y Rendimiento (va última: cambia el «hoy» de la transacción) ═══
SELECT pg_temp.escenario();
-- M · Metas y Rendimiento desde enero de 2027. «Hoy» es el 15/2/2027 sólo adentro de esta transacción.
CREATE OR REPLACE FUNCTION public._tablero_hoy() RETURNS date LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $f$ SELECT DATE '2027-02-15' $f$;
DO $d$
DECLARE i int; d date;
BEGIN
  FOR i IN 0..3 LOOP
    d := (DATE '2026-11-01' + make_interval(months => i))::date;
    INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
      SELECT pg_temp.b('suc'), pg_temp.g('Hugo')::uuid, d, (d + interval '1 month - 1 day')::date, t, 100000
        FROM unnest(ARRAY['facturacion','cobertura','clientes_nuevos']) t;
  END LOOP;
END $d$;
CREATE FUNCTION pg_temp.meta(p_tipo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.meses('servidor', format('SELECT e->>''logrado'' FROM jsonb_array_elements(public.avance_metas_preventista(%L::uuid,$1)->''metas'') e WHERE e->>''tipo_meta'' = %L', pg_temp.g('Hugo'), p_tipo), '2026-11-01') $f$;
CREATE FUNCTION pg_temp.rend(p_campo text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.meses('servidor', format('SELECT e->>%L FROM jsonb_array_elements(public.rendimiento_preventistas(%s,$1)->''preventistas'') e WHERE e->>''nombre'' = ''Hugo''', p_campo, pg_temp.b('suc')), '2026-11-01') $f$;
SELECT pg_temp.bol('nov', 'Hugo', 'sol',  '2026-11-30', '2026-12-02 12:00', 1000);
SELECT pg_temp.bol('dic', 'Hugo', 'sol',  '2026-12-30', '2027-01-02 12:00', 2000);
SELECT pg_temp.bol('ene', 'Hugo', 'sol',  '2027-01-05', '2027-01-07 12:00', 4000);
SELECT pg_temp.bol('feb', 'Hugo', 'luna', '2027-01-30', '2027-02-02 12:00', 8000);
SELECT pg_temp.v('M1','cambia','Metas de venta: el pedido del 30/12 entregado el 2/1 cuenta una sola vez, en diciembre; el del 30/1 entregado el 2/2, en febrero',
  pg_temp.meta('facturacion'), 'nov 1000 · dic 2000 · ene 4000 · feb 8000');
SELECT pg_temp.v('M2','cambia','Rendimiento: lo mismo', pg_temp.rend('venta'), 'nov 1000 · dic 2000 · ene 4000 · feb 8000');
SELECT pg_temp.v('M3','cambia','Rendimiento: las unidades también', pg_temp.rend('unidades'), 'nov 10 · dic 20 · ene 40 · feb 80');
SELECT pg_temp.v('M4','cambia','Rendimiento: el margen también', pg_temp.rend('margen_comercial'), 'nov 400 · dic 800 · ene 1600 · feb 3200');
SELECT pg_temp.v('M5','cambia','Meta de clientes atendidos: Kiosco Luna cuenta en febrero, cuando recibió', pg_temp.meta('cobertura'), 'nov 1 · dic 1 · ene 1 · feb 1');
SELECT pg_temp.v('M6','cambia','Meta de clientes nuevos: Kiosco Luna es nuevo en febrero', pg_temp.meta('clientes_nuevos'), 'nov 1 · dic 0 · ene 0 · feb 1');
SELECT pg_temp.v('M7','queda','Las metas de noviembre y diciembre de 2026 no se mueven', split_part(pg_temp.meta('facturacion'), ' · ene', 1), 'nov 1000 · dic 2000');
SELECT pg_temp.v('M8','cambia','Los reportes de venta sí cuentan el pedido del 30/12 en enero (por eso enero no da igual que Rendimiento; de febrero en adelante, sí)',
  pg_temp.meses('Ana', format('SELECT public.reporte_gerencial(%s,$1,$2)#>>''{kpis,venta}''', pg_temp.b('suc')), '2026-11-01'), 'nov 0 · dic 1000 · ene 6000 · feb 8000');
-- Dos notas emitidas el 15/2 porque el cliente rechazó: 1.000 de la boleta entregada en febrero y 1.000 de la de enero.
DO $d$
DECLARE c text; x text;
BEGIN
  FOREACH c IN ARRAY ARRAY['feb','ene'] LOOP
    x := pg_temp.como('Ana', format($q$SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, 'cliente_rechaza', 'ensayo', %L::uuid)::text$q$, pg_temp.b(c),
      (SELECT cliente_id FROM pedidos WHERE id = pg_temp.b(c)), jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT min(id) FROM pedido_items WHERE pedido_id = pg_temp.b(c)), 'cantidad', 10, 'mercaderia', true)), gen_random_uuid()));
    IF x LIKE 'ERROR%' THEN RAISE EXCEPTION 'la nota de %: %', c, x; END IF;
  END LOOP;
END $d$;
SELECT pg_temp.v('M9','cambia','Una nota de febrero le descuenta a la meta si su boleta se entregó en febrero; la de una boleta de enero no toca enero, que ya cerró',
  pg_temp.meta('facturacion'), 'nov 1000 · dic 2000 · ene 4000 · feb 7000');
SELECT pg_temp.v('M10','cambia','Rendimiento: lo mismo con las notas', pg_temp.rend('venta'), 'nov 1000 · dic 2000 · ene 4000 · feb 7000');
-- X · La venta a empleados: quién es empleado se mira el día del pedido (la regla de #1727 no cambia).
DO $d$
DECLARE c bigint; e bigint;
BEGIN
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('Empleado Ríos', 'Empleado Ríos', 'Calle 3', pg_temp.b('suc')) RETURNING id INTO c;
  INSERT INTO k VALUES ('rios', c);
  INSERT INTO empleados (nombre, puesto, sucursal_id, cliente_id, creado_por) VALUES ('Ríos', 'deposito', pg_temp.b('suc'), c, pg_temp.g('Ana')::uuid) RETURNING id INTO e;
  UPDATE empleado_cliente_vinculos SET desde = '2027-02-01' WHERE empleado_id = e;
END $d$;
SELECT pg_temp.bol('antesdevincular', 'Hugo', 'rios', '2027-01-31', '2027-02-03 12:00', 16000);
SELECT pg_temp.bol('yavinculado',     'Hugo', 'rios', '2027-02-01', '2027-02-04 12:00', 32000);
SELECT pg_temp.v('X3','cambia','Metas: lo que un empleado pidió antes de vincularse cuenta, en el mes en que se le entregó; lo que pidió después, no',
  pg_temp.meta('facturacion'), 'nov 1000 · dic 2000 · ene 4000 · feb 23000');

DO $d$
DECLARE v_mal text; v_n int;
BEGIN
  SELECT count(*), string_agg(id || ' · ' || que || ' | esperaba: ' || espera || ' | dio: ' || obtuvo, E'\n' ORDER BY n) FILTER (WHERE obtuvo IS DISTINCT FROM espera)
    INTO v_n, v_mal FROM r;
  IF v_mal IS NOT NULL THEN RAISE EXCEPTION E'ENSAYO FALLÓ\n%', v_mal; END IF;
  RAISE NOTICE 'ENSAYO OK: % pruebas de la venta por fecha de entrega', v_n;
END $d$;
ROLLBACK;
