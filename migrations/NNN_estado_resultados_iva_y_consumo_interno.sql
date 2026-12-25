-- =========================================================================
-- NNN · UN ESTADO DE RESULTADOS QUE NO ENGAÑE: EL IVA DE LO COMPRADO CON FACTURA, EL CONSUMO
--       INTERNO Y EL MES SIN GASTOS NI SUELDOS
--
-- Ensayo: scripts/test-estado-resultados-iva-y-consumo.sql (falla sin esta migración). Se aplica en
-- LF. Ninguna firma cambia, y ninguna función nueva escribe.
-- ORDEN: primero la app, después esta migración. Una app vieja con este servidor ve renglones que no
-- le suman el resultado y muestra el cartel «Actualizá la app».
--
-- Decisiones del dueño (24/12):
-- 1 · El IVA de las compras con factura se muestra como costo dentro del estado de resultados. Sólo
--     ahí: el costo de los productos, el gerencial y la posición fiscal no cambian.
--     · `iva_compras.total`: el IVA que se pagó por la mercadería que SALIÓ en el mes (vendida menos
--       lo devuelto, regalada, consumida o rota), no el de las facturas del mes. Cada unidad lleva el
--       promedio de lo que había en el depósito cuando se le puso el costo (_eerr_iva_unitario).
--     · Lo que un proveedor descuenta sin mercadería sigue sumando sin su IVA, como hoy.
--     · Un gasto con factura A o M resta con su IVA, en su mismo renglón (_eerr_gastos_por_mes).
--       gastos.costo y gastos_por_mes no cambian.
--     · Las percepciones, de compras y de gastos, siguen afuera.
-- 2 · `consumo_interno`: el del gerencial (kpis.consumo_interno), que hoy no restaba en ningún lado.
-- 3 · Los dos restan DESPUÉS de la contribución: resultado_sucursal y ganancia bajan; el margen y la
--     contribución siguen siendo los del gerencial.
-- 4 · `aviso` suma `sin_gastos` y `empleados: {con_sueldo, sin_liquidar}`: el de #1269 sólo comparaba
--     con el mes anterior y callaba si nunca se cargó nada. En la Red suma `sucursales`: a cuál no se
--     le cargó ningún gasto o ningún sueldo, que el total no deja ver.
--
-- Reemplaza enteras _eerr_periodo y estado_resultados, sobre los cuerpos de la 594 (premisa de md5).
-- El índice nuevo es parcial y chico (lo que movió cada compra anulada y cada edición de un pedido),
-- como idx_stock_historico_control_sesion.
--
-- Revertir: volver _eerr_periodo y estado_resultados a los cuerpos de la 594, dropear
-- _eerr_iva_compras, _eerr_iva_unitario, _eerr_gastos_por_mes e idx_stock_historico_eerr,
-- y volver el comentario de gastos.costo.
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
-- Premisas: los cuerpos que reemplaza y los que consume, y lo nuevo todavía no existe.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._eerr_periodo(bigint,bigint[],date)', '1e584e04b5984f8dc4f8843ad683bab1'),
    ('public.estado_resultados(bigint,date)', 'fe29f8702b1252b4d9af461e189be2f7'),
    -- Lo que consume (no lo cambia): si cambió, revisar que siga dando lo mismo.
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)', '94f032621adf97696f22b978cec5e8bf'),
    ('public.gastos_por_mes(date,date,bigint[])', '7e8b36250546240a55529fe7b7619645'),
    ('public._gasto_cuota(numeric,integer,integer)', 'c016d8b61a42e8d0b9b87ff2c24524e1'),
    ('public._ventas_nc(bigint[],date,date)', 'a4200429ef13b37b4d55960983a0309c'),
    ('public.mermas_valorizadas(date,date,bigint[])', '3b9233ca87867c9e6ac37741e5c75ab0'),
    ('public._compra_iva_cargos(jsonb,jsonb)', 'be1f4e7f010f56e98025c1bf0db62059'),
    ('public._costo_con_iva_unitario(numeric,numeric,numeric,boolean,numeric)', '86137282590ac3f73e372742f53da97c')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace
                AND p.proname IN ('_eerr_iva_unitario', '_eerr_iva_compras', '_eerr_gastos_por_mes')) THEN
    RAISE EXCEPTION 'mig NNN · alguna de las funciones nuevas ya existe: rehacer sobre lo vigente';
  END IF;
END
$premisas$;

-- Cuándo se anuló cada compra y cuándo se editó cada pedido: compras no guarda lo primero, y el
-- historial del pedido no anota una edición que dejó los renglones iguales. Sin índice habría que
-- recorrer todo el historial de stock cada vez que se abre la pantalla.
CREATE INDEX idx_stock_historico_eerr
  ON public.stock_historico (origen, referencia_id, created_at)
  WHERE origen IN ('compra_anulada', 'pedido_editado');

-- =========================================================================
-- 1 · El IVA de compra que carga una unidad de cada producto, y desde cuándo.
--
--   Es el promedio móvil de lo que hay en el depósito, con las reglas de costo_promedio (_cpp_linea,
--   _cpp_arrastrar): cada compra y cada envío aceptado se promedia con lo que quedaba (la foto
--   stock_anterior / stock_destino_anterior), en el orden en que se cargó. Una fila por cada vez que
--   el promedio se mueve; rige hasta la fila siguiente. Vale para lo que salió de p_desde a p_hasta.
--
--   · Lo que trae cada renglón es su costo con IVA menos su costo, con la cuenta de la ficha
--     (_costo_con_iva_unitario y _compra_iva_cargos, así que un flete o un descuento de la factura
--     entran). Sin factura, o con B o C, da 0: lo pagado ya es el costo.
--   · Con el depósito vacío no hay con qué promediar: vale lo que entra, también si es un regalo.
--   · Lo que ya estaba sin ninguna compra cargada lleva 0; si además no tenía costo (promedio 0),
--     toma el de la primera compra pagada, como hace su costo. Un promedio NULL no es eso: es una
--     compra anterior a la 236, que no lo guardaba, y lo que ya estaba lleva 0.
--   · Un envío lleva el promedio que el producto tenía en la sucursal de origen cuando se armó, o
--     cuando se editó: editar_movimiento_sucursal vuelve a tomar el costo de todos sus renglones.
--
--   UN MES CERRADO NO CAMBIA POR LO QUE PASA DESPUÉS. Devolverle mercadería al proveedor o anular una
--   compra corrige el promedio «como si no hubiera entrado», pero desde ese momento: lo que ya salió
--   se fue con el IVA de entonces. Por eso cada producto se recorre una vez por TRAMO entre esas
--   bajas, con las que regían en el tramo; sólo los tramos que tocan el período, o la cuenta crecería
--   con el cuadrado de la historia. Las fotos de stock están escritas con las bajas de HOY (el
--   arrastre las reescribe; a las de una compra anulada, hasta que se anuló): `corre` las lleva a las
--   del tramo. Editar una compra sí corrige todos los meses: la compra no guarda cómo era antes.
--
--   El depósito es de cada sucursal porque cada producto es de una sola.
-- =========================================================================
CREATE FUNCTION public._eerr_iva_unitario(p_desde timestamptz, p_hasta timestamptz)
 RETURNS TABLE(producto_id bigint, desde timestamptz, orden bigint, iva numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  r        record;
  v_iva    numeric[] := '{}';  -- el promedio de cada tramo de cada producto
  v_envio  numeric[] := '{}';  -- lo que lleva cada renglón de un envío
  v_nuevo  numeric;
  v_entra  numeric;
BEGIN
  orden := 0;
  FOR r IN
    WITH anuladas AS (
      SELECT h.referencia_id AS compra_id, min(h.created_at) AS ts
        FROM stock_historico h
       WHERE h.origen = 'compra_anulada'
       GROUP BY h.referencia_id
    ),
    -- Una compra cancelada que no movió stock al cancelarse la reemplazó otra (cambiar_proveedor_compra
    -- copia sus renglones): no cuenta.
    compras_v AS MATERIALIZED (
      SELECT c.id, c.created_at, an.ts AS anulada_ts,
             public._tipo_compra_producto(c.tipo_factura, c.letra_comprobante) = 'FC' AS con_credito
        FROM compras c
        LEFT JOIN anuladas an ON an.compra_id = c.id AND c.estado = 'cancelada'
       WHERE c.estado <> 'cancelada' OR an.ts IS NOT NULL
    ),
    -- El IVA de los cargos de cada renglón, con una sola pasada por las tablas.
    cargos AS (
      SELECT cc.compra_id,
             jsonb_agg(jsonb_build_object(
               'monto', cc.monto, 'condicion_iva', cc.condicion_iva, 'en_factura', cc.en_factura,
               'prorratea_al_costo', cc.prorratea_al_costo, 'comprobante_tercero', cc.comprobante_tercero,
               'iva_monto', cc.iva_monto, 'pesos', COALESCE(rp.pesos, '{}'::jsonb))) AS j
        FROM compra_cargos cc
        LEFT JOIN (SELECT x.cargo_id, jsonb_object_agg(x.compra_item_id::text, x.peso) AS pesos
                     FROM compra_cargo_repartos x GROUP BY x.cargo_id) rp ON rp.cargo_id = cc.id
       WHERE cc.prorratea_al_costo
       GROUP BY cc.compra_id
    ),
    iva_cargos AS (
      SELECT cg.compra_id,
             public._compra_iva_cargos(
               -- Sin crédito fiscal la alícuota es 0, como en el alta: sólo suma el IVA de un tercero.
               jsonb_agg(jsonb_build_object('id', ci.id, 'condicion_iva', ci.condicion_iva,
                 'porcentaje_iva', CASE WHEN c.con_credito THEN COALESCE(ci.porcentaje_iva, pr.porcentaje_iva) ELSE 0 END)),
               cg.j) AS por_item
        FROM cargos cg
        JOIN compras_v c ON c.id = cg.compra_id
        JOIN compra_items ci ON ci.compra_id = cg.compra_id
        LEFT JOIN productos pr ON pr.id = ci.producto_id
       GROUP BY cg.compra_id, cg.j
    ),
    -- La cuenta de _costo_con_iva_unitario, sin el costo. Va escrita: llamarla por renglón, con años
    -- de compras, eran segundos. El ensayo la compara con la ficha del producto.
    renglones AS MATERIALIZED (
      SELECT ci.id, ci.compra_id, ci.producto_id, ci.cantidad, ci.stock_anterior, ci.costo_promedio_anterior,
             COALESCE(ci.created_at, c.created_at) AS ts, c.anulada_ts,
             CASE WHEN ci.costo_promedio_anterior <= 0
                  THEN public._cpp_fija_costo(ci.bonificacion, ci.costo_neto_unitario, ci.costo_unitario) END AS fija,
             CASE WHEN c.con_credito AND ci.condicion_iva = 'gravado'
                  THEN COALESCE(ci.costo_neto_unitario, ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100))
                       * COALESCE(ci.porcentaje_iva, pr.porcentaje_iva, 0) / 100
                  ELSE 0 END
               + COALESCE((ic.por_item->>ci.id::text)::numeric, 0) / ci.cantidad AS iva_u
        FROM compra_items ci
        JOIN compras_v c ON c.id = ci.compra_id
        LEFT JOIN productos pr ON pr.id = ci.producto_id
        LEFT JOIN iva_cargos ic ON ic.compra_id = ci.compra_id
    ),
    -- Un producto en varios renglones de una compra entra de una vez, desde la foto del primero.
    compras_p AS MATERIALIZED (
      SELECT x.compra_id, x.producto_id, min(x.ts) AS ts, min(x.anulada_ts) AS anulada_ts,
             (array_agg(x.stock_anterior ORDER BY x.id))[1] AS stock,
             (array_agg(x.costo_promedio_anterior ORDER BY x.id))[1] AS cpp,
             sum(x.cantidad)::numeric AS q,
             sum(x.cantidad * x.iva_u) AS iva,
             (array_agg(x.iva_u ORDER BY x.id) FILTER (WHERE x.fija))[1] AS iva_primero
        FROM renglones x
       GROUP BY x.compra_id, x.producto_id
    ),
    -- Lo que sacó unidades de una compra, desde cuándo y hasta cuándo. `arrastro`: reescribió las
    -- fotos de lo que entró después (la nota desde la 483, la anulación desde la 407).
    bajas AS MATERIALIZED (
      SELECT p.producto_id, p.compra_id, p.ts AS compra_ts, n.desde, n.hasta, n.q,
             p.cpp IS NOT NULL AND n.desde >= timestamptz '2026-11-10 19:21:45+00' AS arrastro
        FROM (SELECT nc.compra_id, nci.producto_id, sum(nci.cantidad)::numeric AS q,
                     COALESCE(nc.created_at, nc.fecha::timestamptz) AS desde,
                     CASE WHEN nc.anulada THEN COALESCE(nc.anulada_at, nc.created_at, nc.fecha::timestamptz) END AS hasta
                FROM notas_credito nc
                JOIN nota_credito_items nci ON nci.nota_credito_id = nc.id
               GROUP BY nc.id, nci.producto_id) n
        JOIN compras_p p ON p.compra_id = n.compra_id AND p.producto_id = n.producto_id
      UNION ALL
      SELECT p.producto_id, p.compra_id, p.ts, p.anulada_ts, NULL, p.q,
             p.cpp IS NOT NULL AND p.anulada_ts >= timestamptz '2026-10-28 21:54:33+00'
        FROM compras_p p
       WHERE p.anulada_ts IS NOT NULL
    ),
    entradas AS MATERIALIZED (
      SELECT x.*, row_number() OVER () AS k
        FROM (SELECT p.producto_id, p.ts, p.compra_id, NULL::bigint AS envio, p.stock::numeric AS stock,
                     COALESCE(p.cpp <= 0, false) AS sin_costo, p.q, p.iva, p.iva_primero,
                     COALESCE(p.anulada_ts, 'infinity') AS foto_al
                FROM compras_p p
              UNION ALL
              -- Los mismos envíos que mueven el promedio (_cpp_arrastrar).
              SELECT mi.producto_destino_id, m.resuelto_at, 0, mi.id, mi.stock_destino_anterior,
                     false, mi.cantidad, NULL, NULL, 'infinity'
                FROM movimiento_sucursal_items mi
                JOIN movimientos_sucursal m ON m.id = mi.movimiento_id
               WHERE m.estado = 'aceptada' AND mi.producto_destino_id IS NOT NULL
                 AND mi.origen_costo_promedio > 0 AND mi.stock_destino_anterior IS NOT NULL) x
       WHERE x.ts <= p_hasta
    ),
    salen AS MATERIALIZED (
      SELECT mi.id, mi.producto_origen_id AS producto_id, COALESCE(m.editado_at, m.created_at) AS ts
        FROM movimiento_sucursal_items mi
        JOIN movimientos_sucursal m ON m.id = mi.movimiento_id
       WHERE m.estado = 'aceptada' AND COALESCE(m.editado_at, m.created_at) <= p_hasta
    ),
    tramos_v AS MATERIALIZED (
      SELECT x.producto_id, x.desde,
             lead(x.desde, 1, 'infinity') OVER (PARTITION BY x.producto_id ORDER BY x.desde) AS hasta
        FROM (SELECT e.producto_id, '-infinity'::timestamptz AS desde FROM entradas e
              UNION SELECT b.producto_id, b.desde FROM bajas b
              UNION SELECT b.producto_id, b.hasta FROM bajas b WHERE b.hasta IS NOT NULL) x
    ),
    -- Los tramos que tocan el período, y los que hacen falta para saber con qué salió un envío. En dos
    -- partes: un EXISTS debajo de un OR recorría todos los envíos por cada tramo viejo.
    tramos AS MATERIALIZED (
      SELECT t.*, (row_number() OVER (ORDER BY t.producto_id, t.desde))::int AS n
        FROM (SELECT v.* FROM tramos_v v WHERE v.desde <= p_hasta AND v.hasta > p_desde
              UNION ALL
              SELECT v.* FROM tramos_v v
               WHERE v.hasta <= p_desde
                 AND EXISTS (SELECT 1 FROM salen s WHERE s.producto_id = v.producto_id AND s.ts >= v.desde AND s.ts < v.hasta)) t
    ),
    -- Qué entradas toca cada baja: la suya, y las que entraron entre la compra y la baja (después, la
    -- foto ya la tiene; salvo que la baja se haya anulado). Sin este corte eran bajas × entradas ×
    -- tramos, casi todas en 0.
    pares AS MATERIALIZED (
      SELECT e.k, e.producto_id, e.ts, e.foto_al, b.q, b.desde, b.hasta, b.arrastro,
             b.compra_id = e.compra_id AS propia,
             (b.compra_ts, b.compra_id) < (e.ts, e.compra_id) AS de_antes
        FROM bajas b
        JOIN entradas e ON e.producto_id = b.producto_id
       WHERE b.compra_id = e.compra_id
          OR ((b.compra_ts, b.compra_id) < (e.ts, e.compra_id) AND (e.ts < b.desde OR b.hasta IS NOT NULL))
    ),
    -- Lo que las bajas le cambian a cada entrada en cada tramo: lo que ya no queda de ella y cuánto
    -- corre su foto.
    ajustes AS (
      SELECT z.k, z.n,
             sum(z.q) FILTER (WHERE z.propia AND z.en_tramo) AS devuelto,
             sum(CASE WHEN NOT z.de_antes THEN 0
                      WHEN z.arrastro THEN z.q * (z.en_foto::int - z.en_tramo::int)
                      WHEN z.en_tramo AND z.ts < z.desde THEN -z.q
                      ELSE 0 END) AS corre
        FROM (SELECT x.k, t.n, x.ts, x.q, x.desde, x.arrastro, x.propia, x.de_antes,
                     x.desde <= t.desde AND (x.hasta IS NULL OR x.hasta > t.desde) AS en_tramo,
                     x.desde < x.foto_al AND (x.hasta IS NULL OR x.hasta > x.foto_al) AS en_foto
                FROM pares x
                JOIN tramos t ON t.producto_id = x.producto_id AND x.ts < t.hasta) z
       GROUP BY z.k, z.n
    )
    SELECT e.producto_id, e.ts, e.compra_id, e.envio, false AS sale, e.sin_costo, e.iva_primero, t.n, t.desde AS tramo_desde, t.hasta > p_desde AS se_pide,
           GREATEST(e.stock + COALESCE(a.corre, 0), 0) AS stock,
           e.q AS q_entera, e.iva, GREATEST(e.q - COALESCE(a.devuelto, 0), 0) AS q
      FROM entradas e
      JOIN tramos t ON t.producto_id = e.producto_id AND e.ts < t.hasta
      LEFT JOIN ajustes a ON a.k = e.k AND a.n = t.n
    UNION ALL
    -- La salida del envío: guarda el promedio del origen en ese momento.
    SELECT s.producto_id, s.ts, 0, s.id, true, false, NULL, t.n, NULL, false, NULL, NULL, NULL, NULL
      FROM salen s
      JOIN tramos t ON t.producto_id = s.producto_id AND s.ts >= t.desde AND s.ts < t.hasta
     ORDER BY ts, sale, compra_id, envio, n
  LOOP
    IF r.sale THEN
      v_envio[r.envio::int] := v_iva[r.n];
      CONTINUE;
    END IF;
    v_nuevo := v_iva[r.n];
    IF r.q > 0 THEN
      v_entra := CASE WHEN r.envio IS NULL THEN r.iva * r.q / r.q_entera
                      ELSE r.q * COALESCE(v_envio[r.envio::int], 0) END;
      IF v_nuevo IS NULL AND r.sin_costo AND r.stock > 0 THEN
        -- Sigue en NULL si lo único que entró es un regalo: su costo tampoco arranca ahí.
        v_nuevo := (r.stock * r.iva_primero + v_entra) / (r.stock + r.q);
      ELSE
        v_nuevo := (r.stock * COALESCE(v_nuevo, 0) + v_entra) / (r.stock + r.q);
      END IF;
      v_iva[r.n] := v_nuevo;
    END IF;
    CONTINUE WHEN NOT r.se_pide;  -- un tramo viejo: sólo hacía falta para un envío
    producto_id := r.producto_id;
    desde := GREATEST(r.ts, r.tramo_desde);
    orden := orden + 1;
    iva := COALESCE(v_nuevo, 0);
    RETURN NEXT;
  END LOOP;
END
$function$;

-- =========================================================================
-- 2 · El IVA de compra de lo que salió en cada mes del período, de unas sucursales (cada una al centavo,
--     así la Red es la suma).
--
--   Las unidades son las del gerencial: las líneas de los pedidos entregados por su fecha (un regalo
--   suelto, su parte del fardo), menos lo que devolvieron las notas de crédito (_ventas_nc), más el
--   consumo interno y las mermas del gerencial. Lo que vuelve por una nota vale lo mismo que cuando
--   salió, también si se mermó (B22): si no, restaría dos veces distinto.
--
--   CADA LÍNEA LLEVA EL IVA DE CUANDO TOMÓ SU COSTO, que no siempre es el alta del pedido (`momentos`):
--   · editar el pedido le vuelve a poner el costo a todas sus líneas; cambiar o repartir un regalo, a
--     las que quedan;
--   · un cambio de cliente recrea el pedido, y cada línea hereda el costo de la misma línea del
--     original (`cadena`); la que el original no tenía toma el de ese momento.
--   Un camino nuevo que escriba pedido_items.costo_unitario_al_crear se suma ahí.
--
--   El promedio que regía sale de ordenar los movimientos y los cambios de promedio juntos, y no de un
--   join por rango: ese costaba filas × cambios y dependía de las estadísticas (N8 de #1603).
-- =========================================================================
CREATE FUNCTION public._eerr_iva_compras(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE(mes date, total numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH RECURSIVE vendidas AS MATERIALIZED (
    SELECT p.fecha, p.sucursal_id, i.id AS linea, i.pedido_id, i.producto_id, i.combo_id,
           COALESCE(i.es_bonificacion, false) AS regalo, i.promocion_id,
           i.cantidad / (CASE WHEN i.es_bonificacion
             THEN public.factor_bonificacion(i.unidades_por_bloque_al_crear,
                    CASE WHEN i.unidades_por_bloque_al_crear IS NULL AND i.promocion_id IS NOT NULL
                         THEN public._regalo_modo_del_pedido(i.pedido_id, i.promocion_id, i.sucursal_id) END,
                    pr.unidades_por_bloque)
             ELSE 1 END)::numeric AS q
      FROM pedidos p
      JOIN pedido_items i ON i.pedido_id = p.id
      LEFT JOIN promociones pr ON pr.id = i.promocion_id
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'  -- con el vale blanco: es el consumo interno
       AND p.fecha BETWEEN p_desde AND p_hasta AND p.sucursal_id = ANY(p_sucursales)
       AND i.producto_id IS NOT NULL
  ),
  -- Lo que devolvió una nota y lo que se mermó. La merma de una nota vale como su línea.
  otras AS MATERIALIZED (
    SELECT n.fecha, n.sucursal_id, n.pedido_item_id AS linea, n.producto_id, -n.cantidad_mercaderia::numeric AS q,
           NULL::timestamptz AS ts
      FROM public._ventas_nc(p_sucursales, p_desde, p_hasta) n
     WHERE n.cantidad_mercaderia <> 0 AND n.producto_id IS NOT NULL
    UNION ALL
    SELECT m.fecha_local, m.sucursal_id, nota.pedido_item_id, m.producto_id, m.cantidad, m.created_at
      FROM public.mermas_valorizadas(p_desde, p_hasta, p_sucursales) m
      LEFT JOIN nota_credito_venta_items nota ON nota.merma_id = m.id
     WHERE m.clasificacion <> 'promocion'
  ),
  -- Todas las líneas: la merma de una nota puede ser de una boleta de otro mes.
  lineas AS MATERIALIZED (
    SELECT v.linea, v.pedido_id, v.producto_id, v.combo_id, v.regalo, v.promocion_id FROM vendidas v
    UNION
    SELECT i.id, i.pedido_id, i.producto_id, i.combo_id, COALESCE(i.es_bonificacion, false), i.promocion_id
      FROM otras o
      JOIN pedido_items i ON i.id = o.linea
  ),
  -- De qué pedido salió cada uno recreado por un cambio de cliente (y ése, si también lo era).
  recreados AS (
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint AS original
      FROM pedido_historial h
     WHERE h.campo_modificado = 'cliente_id' AND h.pedido_id IN (SELECT l.pedido_id FROM lineas l)
    UNION
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint
      FROM recreados r
      JOIN pedido_historial h ON h.pedido_id = r.original AND h.campo_modificado = 'cliente_id'
  ),
  -- Cada línea en su pedido y, si heredó el costo, en los de antes (la misma línea con la que lo busca
  -- cambiar_cliente_pedido).
  cadena AS (
    SELECT l.linea, l.pedido_id, 0 AS nivel, l.producto_id, l.combo_id, l.regalo, l.promocion_id FROM lineas l
    UNION ALL
    SELECT c.linea, r.original, c.nivel + 1, c.producto_id, c.combo_id, c.regalo, c.promocion_id
      FROM cadena c
      JOIN recreados r ON r.pedido_id = c.pedido_id
     WHERE EXISTS (SELECT 1 FROM pedido_items o
                    WHERE o.pedido_id = r.original AND o.producto_id = c.producto_id
                      AND o.combo_id IS NOT DISTINCT FROM c.combo_id
                      AND COALESCE(o.es_bonificacion, false) = c.regalo
                      AND o.promocion_id IS NOT DISTINCT FROM c.promocion_id)
  ),
  tocados AS MATERIALIZED (SELECT DISTINCT c.pedido_id FROM cadena c),
  ediciones AS (
    SELECT x.pedido_id, max(x.ts) AS ts
      FROM (SELECT h.pedido_id, h.created_at AS ts
              FROM tocados t JOIN pedido_historial h ON h.pedido_id = t.pedido_id AND h.campo_modificado = 'items'
            UNION ALL
            SELECT s.referencia_id, s.created_at
              FROM tocados t JOIN stock_historico s ON s.referencia_id = t.pedido_id AND s.origen = 'pedido_editado') x
     GROUP BY x.pedido_id
  ),
  cambios_regalo AS (
    SELECT s.pedido_id, s.promocion_id, s.producto_sustituto_id AS producto_id, max(s.created_at) AS ts
      FROM pedido_item_sustituciones s
     WHERE s.pedido_id IN (SELECT t.pedido_id FROM tocados t)
     GROUP BY s.pedido_id, s.promocion_id, s.producto_sustituto_id
  ),
  -- El último que le puso el costo: lo que se tocó en el pedido más nuevo de la cadena o, si no se tocó
  -- nada, el alta del más viejo.
  momentos AS (
    SELECT DISTINCT ON (c.linea) c.linea, COALESCE(GREATEST(e.ts, r.ts), p.created_at) AS ts
      FROM cadena c
      JOIN pedidos p ON p.id = c.pedido_id
      LEFT JOIN ediciones e ON e.pedido_id = c.pedido_id
      LEFT JOIN cambios_regalo r ON c.regalo AND r.pedido_id = c.pedido_id
                                AND r.promocion_id = c.promocion_id AND r.producto_id = c.producto_id
     ORDER BY c.linea, (e.ts IS NULL AND r.ts IS NULL),
              CASE WHEN e.ts IS NULL AND r.ts IS NULL THEN -c.nivel ELSE c.nivel END
  ),
  salidas AS MATERIALIZED (
    SELECT date_trunc('month', x.fecha::timestamp)::date AS mes, x.sucursal_id, x.producto_id,
           COALESCE(m.ts, x.ts) AS ts, x.q
      FROM (SELECT v.fecha, v.sucursal_id, v.linea, v.producto_id, v.q, NULL::timestamptz AS ts FROM vendidas v
            UNION ALL SELECT o.fecha, o.sucursal_id, o.linea, o.producto_id, o.q, o.ts FROM otras o) x
      LEFT JOIN momentos m ON m.linea = x.linea
  ),
  juntos AS (
    SELECT u.producto_id, u.desde AS ts, u.orden, u.iva, NULL::date AS mes, NULL::bigint AS sucursal_id, NULL::numeric AS q
      FROM public._eerr_iva_unitario((SELECT min(x.ts) FROM salidas x), (SELECT max(x.ts) FROM salidas x)) u
    UNION ALL
    SELECT s.producto_id, s.ts, NULL, NULL, s.mes, s.sucursal_id, s.q FROM salidas s
  ),
  -- Cada movimiento cae en el grupo del último cambio de promedio de su producto.
  grupos AS (
    SELECT j.*, count(j.orden) OVER (PARTITION BY j.producto_id ORDER BY j.ts, j.orden NULLS LAST
                                     ROWS UNBOUNDED PRECEDING) AS g
      FROM juntos j
  ),
  valuados AS (
    SELECT x.mes, x.sucursal_id, x.q, max(x.iva) OVER (PARTITION BY x.producto_id, x.g) AS iva FROM grupos x
  )
  SELECT t.mes, SUM(t.total)
    FROM (SELECT v.mes, round(SUM(v.q * COALESCE(v.iva, 0)), 2) AS total
            FROM valuados v WHERE v.mes IS NOT NULL GROUP BY v.mes, v.sucursal_id) t
   GROUP BY t.mes;
$function$;

-- =========================================================================
-- 3 · Los gastos como los resta el estado de resultados: con el IVA de la factura A o M.
--
--   Es gastos_por_mes con la cuota de costo + IVA. La cuota se parte de nuevo desde el total: el
--   costo por un lado y el IVA por otro, cada uno al centavo, no sumarían lo pagado. Sólo la A y la M
--   llevan IVA (gastos_desglose_check). Las percepciones no son costo y siguen afuera.
-- =========================================================================
CREATE FUNCTION public._eerr_gastos_por_mes(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE(mes date, gasto_id bigint, sucursal_id bigint, compartido boolean, grupo text, rubro_id bigint, vehiculo_id bigint, cuota integer, cuotas integer, costo numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT gm.mes, gm.gasto_id, gm.sucursal_id, gm.compartido, gm.grupo, gm.rubro_id, gm.vehiculo_id, gm.cuota, gm.cuotas,
         public._gasto_cuota(g.costo + g.iva, gm.cuotas, gm.cuota)
    FROM public.gastos_por_mes(p_desde, p_hasta, p_sucursales) gm
    JOIN public.gastos g ON g.id = gm.gasto_id;
$function$;

COMMENT ON COLUMN public.gastos.costo IS
  'Total - IVA - percepciones (en la factura A/M son credito). El estado de resultados le suma el IVA (_eerr_gastos_por_mes): ahi es costo.';

REVOKE ALL ON FUNCTION public._eerr_iva_unitario(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._eerr_iva_compras(date, date, bigint[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._eerr_gastos_por_mes(date, date, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._eerr_iva_unitario(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public._eerr_iva_compras(date, date, bigint[]) TO service_role;
GRANT EXECUTE ON FUNCTION public._eerr_gastos_por_mes(date, date, bigint[]) TO service_role;

-- =========================================================================
-- 4 · Un mes del estado de resultados (594), con el consumo interno después de la contribución. El IVA
--     de las compras lo suma estado_resultados.
-- =========================================================================
CREATE OR REPLACE FUNCTION public._eerr_periodo(p_sucursal_id bigint, p_sucursales bigint[], p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_desde date := date_trunc('month', p_mes::timestamp)::date;
  v_hasta date := (date_trunc('month', p_mes::timestamp) + interval '1 month')::date - 1;
  v_activas bigint[];
  v_todas boolean := public._tiene_todas_las_sucursales();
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
  v_consumo numeric;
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

  -- Los gastos de la sucursal (no compartidos), por grupo y rubro, con cada gasto. Con el IVA de
  -- la factura A o M adentro (_eerr_gastos_por_mes, punto 23).
  WITH g AS (
    SELECT gm.grupo, gm.rubro_id, r.nombre AS rubro, gm.gasto_id, gm.sucursal_id, gm.cuota, gm.cuotas,
           gm.costo, x.fecha, x.observacion, x.comprobante, x.comprobante_numero, x.mes_imputado,
           v.patente
      FROM public._eerr_gastos_por_mes(v_desde, v_hasta, p_sucursales) gm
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

  -- Lo que se retiró para la casa, el mismo monto del gerencial. Va después de la contribución: el
  -- margen y la contribución siguen siendo los del gerencial. El IVA de las compras lo resta
  -- estado_resultados, que lo calcula una sola vez para los dos meses.
  v_consumo := COALESCE((v_k->'consumo_interno'->>'monto')::numeric, 0);

  v_resultado := v_contrib + v_envios - v_iibb_total - v_gastos_total - v_personal_total - v_consumo;

  -- Lo compartido: los gastos compartidos y los sueldos de «las dos», con el reparto GUARDADO
  -- (el del gasto; el del empleado, vigente en el mes; decisión del dueño del 10/12). Cada
  -- renglón se parte al centavo con _reparto_partes: sus partes suman el renglón. La parte de
  -- este alcance es la suma de las de sus sucursales. El sueldo de un empleado de las dos va
  -- con su nombre sólo para quien ve su ficha (un admin de todas las sucursales).
  WITH items AS (
    SELECT row_number() OVER (ORDER BY tipo, ref_id, cuota) AS k, *
      FROM (
        SELECT 'gasto'::text AS tipo, gm.gasto_id AS ref_id, gm.grupo, gm.rubro_id, r.nombre::text AS concepto,
               x.observacion AS detalle, x.fecha, gm.cuota, gm.cuotas, gm.costo AS monto,
               COALESCE(public._gasto_reparto(gm.gasto_id), public._reparto_iguales(v_activas)) AS reparto
          FROM public._eerr_gastos_por_mes(v_desde, v_hasta, v_activas) gm
          JOIN public.gastos x ON x.id = gm.gasto_id
          JOIN public.gasto_rubros r ON r.id = gm.rubro_id
         WHERE gm.compartido
        UNION ALL
        SELECT 'sueldo', p.empleado_id, 'personal', NULL::bigint, e.nombre::text, e.puesto, NULL::date,
               NULL::int, NULL::int, SUM(p.monto),
               COALESCE(public._empleado_reparto(p.empleado_id, v_desde), public._reparto_iguales(v_activas))
          FROM public.personal_por_mes(v_desde, v_hasta, v_activas) p
          JOIN public.empleados e ON e.id = p.empleado_id
         WHERE p.concepto = 'sueldo' AND p.compartido
         GROUP BY p.empleado_id, e.nombre, e.puesto
      ) u
  ),
  partes AS (
    SELECT i.k, rp.sucursal_id, rp.porcentaje, rp.parte
      FROM items i CROSS JOIN LATERAL public._reparto_partes(i.monto, i.reparto) rp
  ),
  por_item AS (
    SELECT i.*, COALESCE((SELECT SUM(pa.parte) FROM partes pa
                           WHERE pa.k = i.k
                             AND (pa.sucursal_id = ANY(p_sucursales)
                                  -- la parte de una sucursal que se desactivó después de repartir la
                                  -- lleva el consolidado: la Red sigue sumando el total.
                                  OR (p_sucursal_id IS NULL AND pa.sucursal_id <> ALL(v_activas)))), 0) AS parte
      FROM items i
  )
  SELECT jsonb_build_object(
           'total', COALESCE((SELECT SUM(monto) FROM items), 0),
           'parte', COALESCE((SELECT SUM(parte) FROM por_item), 0),
           -- Cada renglón con lo que le toca a cada sucursal: la apertura y la prueba de que suman.
           'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'tipo', pi.tipo,
                              'ref_id', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN NULL ELSE pi.ref_id END,
                              'grupo', pi.grupo, 'rubro_id', pi.rubro_id,
                              'concepto', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas
                                               THEN 'Sueldo de un empleado de las dos sucursales' ELSE pi.concepto END,
                              'detalle', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN NULL ELSE pi.detalle END,
                              'fecha', pi.fecha, 'cuota', pi.cuota, 'cuotas', pi.cuotas, 'monto', pi.monto,
                              'parte', pi.parte,
                              'reparto', (SELECT jsonb_agg(jsonb_build_object(
                                                   'sucursal_id', pa.sucursal_id, 'sucursal', su.nombre::text,
                                                   'porcentaje', pa.porcentaje, 'parte', pa.parte) ORDER BY pa.sucursal_id)
                                            FROM partes pa LEFT JOIN public.sucursales su ON su.id = pa.sucursal_id
                                           WHERE pa.k = pi.k))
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
    'consumo_interno', jsonb_build_object('total', v_consumo,
                                          'pedidos', COALESCE((v_k->'consumo_interno'->>'pedidos')::int, 0)),
    'resultado_sucursal', v_resultado,
    'compartidos', v_comp,
    'ganancia', v_resultado - v_comp_parte);
END
$function$;

-- =========================================================================
-- 5 · La RPC: resta el IVA de las compras, y el aviso suma si el mes no tiene gastos y cuántos sueldos
--     faltan liquidar; en la Red, además, a qué sucursal no se le cargó nada.
-- =========================================================================
CREATE OR REPLACE FUNCTION public.estado_resultados(p_sucursal_id bigint, p_mes date)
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
  v_meses jsonb;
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
      FROM public._eerr_gastos_por_mes(v_ant, v_fin, v_sucursales) gm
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
  ),
  -- Los que tendrían que cobrar un sueldo de este mes: los de la sucursal y los de las dos (en la
  -- Red, cada uno una vez), con un sueldo mayor que cero vigente algún día del mes y sin baja de
  -- antes. Y a cuántos no se les liquidó nada de sueldo de este mes. Sólo números, sin nombres.
  emp AS (
    SELECT e.de_las_dos, e.sucursal_id,
           EXISTS (SELECT 1 FROM public.empleado_liquidaciones l
                     JOIN public.empleado_liquidacion_conceptos c ON c.liquidacion_id = l.id
                    WHERE l.empleado_id = e.id AND l.anulada_at IS NULL AND l.desde <= v_fin AND l.hasta >= v_mes
                      AND c.concepto = 'sueldo' AND c.monto <> 0) AS liquidado
      FROM public.empleados e
     WHERE (e.de_las_dos OR e.sucursal_id = ANY(v_sucursales))
       AND (e.fecha_baja IS NULL OR e.fecha_baja >= v_mes)
       AND (e.fecha_ingreso IS NULL OR e.fecha_ingreso <= v_fin)
       AND EXISTS (SELECT 1 FROM (SELECT x.sueldo, x.vigente_desde,
                                         lead(x.vigente_desde) OVER (ORDER BY x.vigente_desde) AS siguiente
                                    FROM public.empleado_arreglos x WHERE x.empleado_id = e.id) a
                    WHERE a.sueldo > 0 AND a.vigente_desde <= v_fin AND (a.siguiente IS NULL OR a.siguiente > v_mes))
  ),
  -- En la Red alcanza con lo cargado en una sucursal para que el mes parezca completo: cada una con la
  -- misma cuenta que al mirarla sola.
  por_sucursal AS (
    SELECT s.id, s.nombre::text AS nombre,
           NOT EXISTS (SELECT 1 FROM g WHERE g.mes = v_mes AND (g.compartido OR g.suc = s.id)) AS sin_gastos,
           NOT EXISTS (SELECT 1 FROM emp WHERE emp.de_las_dos OR emp.sucursal_id = s.id)
             AND NOT EXISTS (SELECT 1 FROM p WHERE p.mes = v_mes AND (p.compartido OR p.suc = s.id)) AS sin_sueldos
      FROM public.sucursales s
     WHERE p_sucursal_id IS NULL AND s.id = ANY(v_sucursales)
  )
  SELECT jsonb_build_object(
    -- Ni un gasto propio ni uno compartido imputado al mes (aunque el anterior tampoco lo tuviera).
    'sin_gastos', NOT EXISTS (SELECT 1 FROM g WHERE g.mes = v_mes),
    'empleados', (SELECT jsonb_build_object('con_sueldo', count(*),
                                            'sin_liquidar', count(*) FILTER (WHERE NOT emp.liquidado)) FROM emp),
    'sucursales', (SELECT COALESCE(jsonb_agg(jsonb_build_object('sucursal_id', ps.id, 'sucursal', ps.nombre,
                                               'sin_gastos', ps.sin_gastos, 'sin_sueldos', ps.sin_sueldos) ORDER BY ps.id), '[]'::jsonb)
                     FROM por_sucursal ps WHERE ps.sin_gastos OR ps.sin_sueldos),
    'gastos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'rubro_id', f.rubro_id, 'rubro', r.nombre, 'grupo', f.grupo, 'compartido', f.compartido,
                  'sucursal_id', f.suc, 'sucursal', s.nombre::text, 'monto_anterior', f.monto_anterior,
                  'gastos_anteriores', f.gastos_anteriores) ORDER BY f.grupo, r.nombre, f.suc)
                FROM faltan f JOIN public.gasto_rubros r ON r.id = f.rubro_id
                LEFT JOIN public.sucursales s ON s.id = f.suc), '[]'::jsonb),
    'personal', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  -- El de las dos, con nombre sólo para quien ve su ficha (un admin de todas).
                  'empleado_id', CASE WHEN f.compartido AND NOT public._tiene_todas_las_sucursales() THEN NULL ELSE f.empleado_id END,
                  'empleado', CASE WHEN f.compartido AND NOT public._tiene_todas_las_sucursales()
                                   THEN 'Un empleado de las dos sucursales' ELSE e.nombre END,
                  'compartido', f.compartido,
                  'sucursal_id', f.suc, 'sucursal', s.nombre::text, 'monto_anterior', f.monto_anterior)
                  ORDER BY e.nombre, f.empleado_id)
                FROM faltan_p f JOIN public.empleados e ON e.id = f.empleado_id
                LEFT JOIN public.sucursales s ON s.id = f.suc), '[]'::jsonb))
    INTO v_aviso;

  -- El IVA de las compras, una sola vez para los dos meses: recorre la historia de compras entera. El
  -- OFFSET 0 es para que _eerr_periodo corra una vez por mes y no una por cada vez que se nombra abajo.
  SELECT jsonb_object_agg(x.mes, x.eerr || jsonb_build_object(
           'iva_compras', jsonb_build_object('total', x.iva),
           'resultado_sucursal', (x.eerr->>'resultado_sucursal')::numeric - x.iva,
           'ganancia', (x.eerr->>'ganancia')::numeric - x.iva))
    INTO v_meses
    FROM (SELECT d.mes, public._eerr_periodo(p_sucursal_id, v_sucursales, d.mes) AS eerr, COALESCE(i.total, 0) AS iva
            FROM unnest(ARRAY[v_mes, v_ant]) AS d(mes)
            LEFT JOIN public._eerr_iva_compras(v_ant, v_fin, v_sucursales) i ON i.mes = d.mes
          OFFSET 0) x;

  RETURN jsonb_build_object(
    'meta', jsonb_build_object(
      'sucursal_id', p_sucursal_id, 'sucursal_nombre', COALESCE(v_nombre, '?'),
      'sucursales', to_jsonb(v_sucursales), 'mes', v_mes, 'mes_anterior', v_ant,
      'parcial', v_mes = date_trunc('month', v_hoy::timestamp)::date, 'generado_at', now()),
    'actual', v_meses->(v_mes::text),
    'anterior', v_meses->(v_ant::text),
    'aviso', v_aviso);
END
$function$;

-- ---------------------------------------------------------------------------
-- Poscondiciones: permisos, definer y search_path, y una sola sobrecarga de cada función.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  x record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._eerr_iva_unitario(timestamptz,timestamptz)', '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public._eerr_iva_compras(date,date,bigint[])', '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public._eerr_gastos_por_mes(date,date,bigint[])', '{postgres=X/postgres,service_role=X/postgres}', false),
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
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('_eerr_iva_unitario', '_eerr_iva_compras', '_eerr_gastos_por_mes', '_eerr_periodo',
                           'estado_resultados')) <> 5 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una sobrecarga';
  END IF;
END
$post$;

COMMIT;
