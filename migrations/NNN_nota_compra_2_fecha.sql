-- =========================================================================
-- NNN · LA NOTA DE CRÉDITO DE COMPRA LLEVA LA FECHA DEL PAPEL (después de NNN_nota_compra_1_tope_mes_anterior.sql)
--
-- Se aplica en LF. Ensayo: scripts/test-nota-compra-fecha.sql (sin estas dos migraciones falla).
--
-- La nota del proveedor quedaba siempre con la fecha del día en que se cargaba: una de noviembre cargada en
-- diciembre restaba en diciembre las compras del período, el IVA a favor y los descuentos de proveedores.
-- Decisión del dueño (29/12): resta en el mes de la nota. No puede ser futura ni anterior a la compra, y para
-- el encargado rige además el tope del mes anterior (la regla está en la migración 1).
--
-- 1 · registrar_nota_credito(..., p_fecha date DEFAULT NULL)
-- 2 · registrar_nota_credito_lote(..., p_fecha date DEFAULT NULL)
--
-- Sin p_fecha queda la de hoy: la app publicada, que no la manda, sigue igual. El stock, los lotes, el
-- promedio y la reposición no miran la fecha de la nota: se mueven el día que se carga. Las notas ya
-- cargadas no cambian.
--
-- Cambian la firma: va con DROP y CREATE (dos sobrecargas darían PGRST203 a la app publicada). El resto del
-- cuerpo es el vigente, salvo que la del lote lee el rol mirando `activo` y sale de la lista de excepciones de
-- check-rol-sin-activo (a un desactivado ya lo frenaba la sucursal en NULL). Va antes que la app, que manda p_fecha.
--
-- PREMISAS: el md5 de prosrc de las dos. LOCKS: ninguno sobre tablas.
-- ANTES DE APLICAR: guardar pg_get_functiondef de las dos firmas vigentes. La 536 y la 590 las parchean sobre el
-- cuerpo que había, así que en el repo no está su CREATE entero.
-- Revertir: primero la app (manda p_fecha y sin ese parámetro falla); después, DROP de las dos firmas nuevas,
-- CREATE de las guardadas y sus permisos (REVOKE a PUBLIC y anon, GRANT a authenticated y service_role).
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

DO $premisas$
DECLARE
  v text;
BEGIN
  IF to_regprocedure('public._fecha_nota_compra_fuera_de_rango(date, date, bigint, boolean)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · falta NNN_nota_compra_1_tope_mes_anterior.sql';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.registrar_nota_credito(bigint, character varying, text, numeric, numeric, numeric, uuid, jsonb, numeric)');
  IF v IS DISTINCT FROM '0f3ea65e9bbfeca0995a9aedafcba820' THEN
    RAISE EXCEPTION 'mig NNN · registrar_nota_credito cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.registrar_nota_credito_lote(bigint, numeric, text, text)');
  IF v IS DISTINCT FROM '6b2745ad3034222572a819a451621931' THEN
    RAISE EXCEPTION 'mig NNN · registrar_nota_credito_lote cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La nota por factura (devolución o ajuste).
-- ---------------------------------------------------------------------------
DROP FUNCTION public.registrar_nota_credito(bigint, character varying, text, numeric, numeric, numeric, uuid, jsonb, numeric);
CREATE FUNCTION public.registrar_nota_credito(p_compra_id bigint, p_numero_nota character varying DEFAULT NULL::character varying, p_motivo text DEFAULT NULL::text, p_subtotal numeric DEFAULT 0, p_iva numeric DEFAULT 0, p_total numeric DEFAULT 0, p_usuario_id uuid DEFAULT NULL::uuid, p_items jsonb DEFAULT '[]'::jsonb, p_impuestos_internos numeric DEFAULT NULL::numeric, p_fecha date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal BIGINT := current_sucursal_id();
  v_nota_id BIGINT;
  v_exceso TEXT;  -- mig 236
  v_tipo TEXT; v_ii NUMERIC; v_total NUMERIC;  -- mig 280
  v_de_lotes INTEGER; v_toma INTEGER; v_lote RECORD;  -- #1079
  v_items JSONB;          -- #1471: p_items, o [] si no vino
  v_lineas JSONB;         -- #1471: lo que acredita la nota, calculado acá
  v_linea RECORD;         -- #1471
  v_mal TEXT;             -- #1471
  v_subtotal NUMERIC; v_iva NUMERIC;  -- #1471
  v_aviso TEXT; v_avisos JSONB := '[]'::JSONB;  -- mig 483
  v_resta NUMERIC;  -- #1557 (CMP-2)
  v_compra RECORD;                   -- mig NNN (1557-b4)
  v_sub_bruto NUMERIC; v_iva_bruto NUMERIC;  -- mig NNN (1590-b)
  v_lotes JSONB := '[]'::JSONB;      -- mig NNN (1590-a)
BEGIN
  IF v_sucursal IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No se pudo determinar la sucursal activa');
  END IF;

  IF NOT (es_encargado_o_admin()) THEN
    RETURN jsonb_build_object('success', false, 'error', 'No autorizado para registrar notas de credito');
  END IF;

  -- #1056: la nota la firma quien la carga. El parámetro queda por la firma
  -- de la RPC; si viene, tiene que ser el mismo usuario.
  IF p_usuario_id IS NOT NULL AND p_usuario_id IS DISTINCT FROM auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'La nota de credito se registra a nombre de quien la carga');
  END IF;

  -- mig NNN (1593-b5, #1593): el número entra en varchar(50); más largo salía como error crudo.
  IF length(btrim(COALESCE(p_numero_nota, ''))) > 50 THEN
    RETURN jsonb_build_object('success', false, 'error',
      format('El número de la nota de crédito tiene %s caracteres y entran hasta 50.', length(btrim(p_numero_nota))));
  END IF;

  v_items := COALESCE(p_items, '[]'::jsonb);
  IF jsonb_typeof(v_items) <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Los items de la nota de credito tienen que ser una lista');
  END IF;

  -- #1471: cada renglón dice un producto y una cantidad entera mayor a 0. Antes
  -- un "2.5" o un id que no es un número cortaba con un error de cast.
  SELECT string_agg(format('renglón %s', e.n), ', ' ORDER BY e.n)
    INTO v_mal
    FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(val, n)
   WHERE CASE WHEN COALESCE(e.val->>'producto_id', '') !~ '^\s*[0-9]+\s*$'
                OR COALESCE(e.val->>'cantidad', '') !~ '^\s*[0-9]+\s*$' THEN true
              ELSE (e.val->>'cantidad')::NUMERIC <= 0 END;
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Cada producto de la nota de credito necesita una cantidad entera mayor a 0 (' || v_mal || ')');
  END IF;

  -- #1095: la compra se toma FOR SHARE, primer lock de la nota. Serializa
  -- contra anular_compra_atomica (que la toma FOR UPDATE): si la anulación va
  -- primero, acá se reevalúa y se ve cancelada; si la nota va primero, la
  -- anulación espera y cuenta esta nota.
  -- mig NNN (1557-b4): con el tipo de la factura, para el ajuste.
  SELECT tipo_factura, letra_comprobante, fecha_compra INTO v_compra FROM compras
   WHERE id = p_compra_id AND estado <> 'cancelada' AND sucursal_id = v_sucursal
     FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Compra no encontrada o cancelada');
  END IF;

  -- mig NNN: la fecha del papel (sin ella, hoy), con la compra ya tomada.
  v_mal := public._fecha_nota_compra_fuera_de_rango(p_fecha, v_compra.fecha_compra, v_sucursal, es_admin());
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_mal);
  END IF;

  /* #1471 (STK-F-2) · EL ORDEN GLOBAL: compra → productos por id → líneas de
     la compra → lotes. Los productos se tomaban de a uno en el orden del JSON,
     y DESPUÉS de las líneas de la compra: contra una venta [A, B] una nota
     [B, A] daba 40P01, y contra actualizar_compra_items (que bloquea los
     productos y después borra las líneas) también. Los FOR UPDATE de abajo
     vuelven a pedir filas ya tomadas. */
  PERFORM 1 FROM productos
   WHERE sucursal_id = v_sucursal
     AND id IN (SELECT (i->>'producto_id')::BIGINT FROM jsonb_array_elements(v_items) i)
   ORDER BY id
     FOR UPDATE;

  /* mig 236 · EL TOPE DE LO ACREDITABLE.

     Hasta aca el unico tope vivia en `ModalNotaCredito` (`maxCreditable`, sobre
     una query con staleTime de 5 minutos). Dos notas simultaneas sobre la misma
     compra leian las dos el mismo "ya acreditado", acreditaban el doble y
     descontaban el stock dos veces; y nada impedia acreditar un producto que la
     compra ni siquiera tenia.

     El FOR UPDATE sobre las lineas de la compra es lo que SERIALIZA: la segunda
     nota espera a que la primera termine y recien entonces cuenta lo acreditado,
     que ya la incluye. Va antes de leer los totales, no despues.

     El corte es POR PRODUCTO, igual que el del modal: la base no sabe de que
     renglon salio cada unidad, y repartir por linea seria inventar una
     convencion que el reparto de la pantalla ya hace para mostrar. */
  PERFORM 1 FROM compra_items
   WHERE compra_id = p_compra_id AND sucursal_id = v_sucursal
   ORDER BY id
     FOR UPDATE;

  /* mig 590 (#1775, D4) · LA NOTA EN LA MEDIDA DE LA COMPRA. Un renglon que trae
     cantidad_factura dice de que renglon de la compra sale (compra_item_id) y se
     convierte con la razon de ESE renglon, no con la del producto de hoy:
     cantidad (stock) = cantidad_factura x unidades_stock / unidades_factura (1:1 si
     el renglon no se convirtio). Lo que no da entero, o no es la cantidad de stock
     que vino, se rechaza. Un PWA viejo manda solo la cantidad de stock: como antes. */
  SELECT string_agg(format('%s (renglón %s): %s', x.nombre, x.n, x.motivo), '; ' ORDER BY x.n)
    INTO v_mal
    FROM (
      SELECT e.n, COALESCE(pr.nombre, 'producto ' || COALESCE(e.val->>'producto_id', '?')) AS nombre,
             CASE WHEN COALESCE(jsonb_typeof(e.val->'compra_item_id'), 'null') = 'null'
                    THEN 'falta de qué renglón de la compra sale'
                  WHEN ci.id IS NULL
                    THEN 'el renglón de la compra no es de este producto en esta compra'
                  WHEN COALESCE(e.val->>'cantidad_factura', '') !~ '^\s*[0-9]{1,9}\s*$'
                       OR (e.val->>'cantidad_factura')::BIGINT <= 0
                    THEN 'la cantidad de la factura tiene que ser un número entero mayor a 0'
                  WHEN ((e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1))
                       % COALESCE(ci.unidades_factura, 1) <> 0
                    THEN format('%s de la factura no dan unidades enteras de stock (cada %s de la factura son %s de stock)',
                                (e.val->>'cantidad_factura')::BIGINT, ci.unidades_factura, ci.unidades_stock)
                  WHEN (e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1)
                       / COALESCE(ci.unidades_factura, 1) <> (e.val->>'cantidad')::BIGINT
                    THEN format('dice %s unidades de stock y la factura convertida da %s. Recargá la aplicación',
                                e.val->>'cantidad',
                                (e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1)
                                  / COALESCE(ci.unidades_factura, 1))
             END AS motivo
        FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(val, n)
        LEFT JOIN compra_items ci
          ON ci.id = CASE WHEN COALESCE(e.val->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                          THEN (e.val->>'compra_item_id')::BIGINT END
         AND ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
         AND ci.producto_id = (e.val->>'producto_id')::BIGINT
        LEFT JOIN productos pr ON pr.id = (e.val->>'producto_id')::BIGINT AND pr.sucursal_id = v_sucursal
       WHERE COALESCE(jsonb_typeof(e.val->'cantidad_factura'), 'null') <> 'null'
          OR COALESCE(jsonb_typeof(e.val->'compra_item_id'), 'null') <> 'null'
    ) x
   WHERE x.motivo IS NOT NULL;
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'No se puede acreditar en la medida de la factura: ' || v_mal || '.');
  END IF;
  /* y desde un renglon no se acredita mas de lo que vino en el: lo de esta nota mas lo de
     las notas vigentes que ya dicen ese renglon (el tope por producto sigue abajo) */
  SELECT string_agg(format('%s: el renglón trajo %s y con esta nota se acreditarían %s',
                           COALESCE(pr.nombre, 'producto ' || x.producto_id), x.trajo, x.pide + x.ya), '; ')
    INTO v_mal
    FROM (
      SELECT ci.id, ci.producto_id, ci.cantidad AS trajo, sum((e.val->>'cantidad')::BIGINT) AS pide,
             (SELECT COALESCE(sum(nci.cantidad), 0) FROM nota_credito_items nci
                JOIN notas_credito n ON n.id = nci.nota_credito_id
               WHERE nci.compra_item_id = ci.id AND NOT COALESCE(n.anulada, false)) AS ya
        FROM jsonb_array_elements(v_items) AS e(val)
        JOIN compra_items ci
          ON ci.id = CASE WHEN COALESCE(e.val->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                          THEN (e.val->>'compra_item_id')::BIGINT END
         AND ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
       GROUP BY ci.id, ci.producto_id, ci.cantidad
    ) x
    LEFT JOIN productos pr ON pr.id = x.producto_id AND pr.sucursal_id = v_sucursal
   WHERE x.pide + x.ya > x.trajo;
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'No se puede acreditar más de lo que trajo el renglón: ' || v_mal || '.');
  END IF;

  SELECT string_agg(
           COALESCE(pr.nombre, '#' || d.producto_id) || ' (' ||
           CASE WHEN d.comprado IS NULL              THEN 'no esta en esta compra'
                WHEN d.pedido IS NULL OR d.pedido <= 0 THEN 'cantidad invalida'
                ELSE format('se piden %s y quedan %s', d.pedido,
                            d.comprado - COALESCE(d.acreditado, 0)) END || ')',
           '; ' ORDER BY d.producto_id)
    INTO v_exceso
    FROM (
      SELECT pe.producto_id, pe.pedido, co.comprado, ac.acreditado
        FROM (SELECT (i->>'producto_id')::BIGINT AS producto_id,
                     SUM((i->>'cantidad')::INTEGER) AS pedido
                FROM jsonb_array_elements(v_items) i
               GROUP BY 1) pe
        LEFT JOIN (SELECT producto_id, SUM(cantidad)::INT AS comprado
                     FROM compra_items
                    WHERE compra_id = p_compra_id AND sucursal_id = v_sucursal
                    GROUP BY 1) co ON co.producto_id = pe.producto_id
        LEFT JOIN (SELECT nci.producto_id, SUM(nci.cantidad)::INT AS acreditado
                     FROM nota_credito_items nci
                     JOIN notas_credito nc ON nc.id = nci.nota_credito_id
                                          AND nc.sucursal_id = nci.sucursal_id
                    WHERE nc.compra_id = p_compra_id AND nc.sucursal_id = v_sucursal
                      AND NOT nc.anulada  -- mig NNN (1590-a)
                    GROUP BY 1) ac ON ac.producto_id = pe.producto_id
    ) d
    LEFT JOIN productos pr ON pr.id = d.producto_id AND pr.sucursal_id = v_sucursal
   WHERE d.comprado IS NULL
      OR d.pedido IS NULL
      OR d.pedido <= 0
      OR d.pedido > d.comprado - COALESCE(d.acreditado, 0);

  IF v_exceso IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'No se puede acreditar: ' || v_exceso ||
      '. Si la pantalla mostraba otro maximo, recargala: puede haber otra nota de credito sobre esta compra.');
  END IF;

  /* mig 280 (#867) · DEVOLUCION O AJUSTE.

     El tipo lo decide la forma de la nota, no el caller: con items es una
     devolucion (baja stock y acredita lo devuelto, calculado aca); sin items es
     un ajuste sobre la factura —descuento, diferencia de precio, II mal
     liquidado— y no toca stock, costos ni fichas. Los importes del ajuste los
     declara quien lo carga, porque no hay lineas de donde sacarlos. */
  v_tipo := CASE WHEN jsonb_array_length(v_items) > 0 THEN 'devolucion' ELSE 'ajuste' END;

  IF v_tipo = 'ajuste' THEN
    IF COALESCE(p_subtotal, 0) < 0 OR COALESCE(p_iva, 0) < 0 OR COALESCE(p_impuestos_internos, 0) < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Los importes de la nota de credito no pueden ser negativos');
    END IF;
    IF COALESCE(p_total, 0) <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Una nota de credito sin mercaderia tiene que tener un total mayor a cero');
    END IF;
    IF NULLIF(btrim(COALESCE(p_motivo, '')), '') IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Una nota de credito sin mercaderia necesita un motivo');
    END IF;
    /* mig NNN (1557-b4, #1557) · una compra sin credito fiscal (ZZ, B o C) no lleva
       IVA ni II: su nota de ajuste tampoco. El cuadre de abajo los aceptaba. */
    IF (v_compra.tipo_factura = 'ZZ' OR upper(COALESCE(v_compra.letra_comprobante, '')) IN ('B', 'C'))
       AND (COALESCE(p_iva, 0) <> 0 OR COALESCE(p_impuestos_internos, 0) <> 0) THEN
      RETURN jsonb_build_object('success', false, 'error',
        'La compra no tiene crédito fiscal (ZZ, B o C): su nota de crédito no lleva IVA ni impuestos internos. El total es el subtotal.');
    END IF;
    v_subtotal := round(COALESCE(p_subtotal, 0), 2);
    v_iva      := round(COALESCE(p_iva, 0), 2);
    v_ii       := round(COALESCE(p_impuestos_internos, 0), 2);
    v_total    := round(p_total, 2);

    /* #1557 (CMP-2) · EL AJUSTE CUADRA Y NO PASA LO QUE LE QUEDA A LA COMPRA.
       Sobre una compra de 1.210 entraba un ajuste de 50.000, y el gerencial lo
       sumaba a «Descuentos de proveedores»; y entraba 100 + 21 con total 9.999.
       Lo que le queda es el total de la compra menos todas sus notas (las
       notas no se anulan). El FOR UPDATE de las líneas de la compra, de más
       arriba, serializa dos notas sobre la misma compra: la segunda cuenta a
       la primera. Un NaN o un infinito no pasa: el cuadre lo da distinto y
       el tope lo ve mayor que todo. */
    IF v_subtotal + v_iva + v_ii IS DISTINCT FROM v_total THEN
      RETURN jsonb_build_object('success', false, 'error',
        format('El total de la nota (%s) tiene que ser el subtotal (%s) más el IVA (%s) más los impuestos internos (%s)',
               v_total, v_subtotal, v_iva, v_ii));
    END IF;

    SELECT c.total - COALESCE((SELECT sum(nc.total) FROM notas_credito nc
                                WHERE nc.compra_id = c.id AND nc.sucursal_id = c.sucursal_id
                                  AND NOT nc.anulada), 0)  -- mig NNN (1590-a)
      INTO v_resta
      FROM compras c
     WHERE c.id = p_compra_id AND c.sucursal_id = v_sucursal;

    IF NOT (v_total <= v_resta) THEN
      RETURN jsonb_build_object('success', false, 'error',
        format('La nota de crédito (%s) supera lo que le queda a la compra (%s, su total menos las notas que ya tiene). '
               || 'Si la pantalla mostraba otro máximo, recargala: puede haber otra nota de crédito sobre esta compra.',
               v_total, GREATEST(v_resta, 0)));
    END IF;
  ELSE
    /* #1471 (STK-F-3) · LO QUE SE ACREDITA LO CALCULA LA BASE.

       Se tomaban del front el costo y el subtotal de cada renglón, y el front
       usaba `costo_unitario`, el costo ANTES de la bonificación: un regalo al
       100 % se acreditaba a precio lleno. Ahora cada producto se acredita al
       costo neto PROMEDIO de sus renglones en la factura (decisión del dueño,
       05/11): la base no sabe de qué renglón sale cada unidad, y el promedio
       nunca acredita más de lo que se pagó aunque haya varias notas. Es la
       misma cuenta que registrar_nota_credito_lote y que `notaCredito.ts`:
         costo   = Σ cantidad·costo·(1 − bonif/100) / Σ cantidad
         importe = round(devuelto · costo, 2)
         IVA     = round(importe · alícuota ponderada por el neto / 100, 2)
       Lo que mandó el front se compara contra esto y se rechaza si no cierra
       (un bundle viejo del PWA, o una pantalla con la compra desactualizada). */
    /* mig NNN (1590-b, #1590; decision del dueño D16) · NETA DE LOS DESCUENTOS DE
       CABECERA. El costo de cada producto se multiplica por su factor
       (_compra_factor_neto): devolver todo nunca acredita mas que lo pagado (una ZZ
       de 10 x 100 con un descuento de -150 acreditaba 1.000 sobre 850). `subtotal` e
       `iva` son lo que se acredita; `subtotal_bruto` e `iva_bruto`, la cuenta sin el
       factor, que es la que hace un front de antes: se acepta cualquiera de las dos. */
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.producto_id)
      INTO v_lineas
      FROM (
        SELECT pe.producto_id, pe.cantidad, pe.sub_front, pr.stock, pr.nombre,
               co.neto / co.comprado * fx.f AS costo,
               round(pe.cantidad * co.neto / co.comprado * fx.f, 2) AS subtotal,
               -- mig NNN (H5): el IVA con su factor; un descuento no gravado no lo bajó.
               round(round(pe.cantidad * co.neto / co.comprado * fx.fi, 2)
                     * COALESCE(co.base_iva / NULLIF(co.neto, 0), 0) / 100, 2) AS iva,
               round(pe.cantidad * co.neto / co.comprado, 2) AS subtotal_bruto,
               round(round(pe.cantidad * co.neto / co.comprado, 2)
                     * COALESCE(co.base_iva / NULLIF(co.neto, 0), 0) / 100, 2) AS iva_bruto
          FROM (SELECT (i->>'producto_id')::BIGINT AS producto_id,
                       SUM((i->>'cantidad')::INTEGER)::INTEGER AS cantidad,
                       SUM(NULLIF(i->>'subtotal', '')::NUMERIC) AS sub_front
                  FROM jsonb_array_elements(v_items) i
                 GROUP BY 1) pe
          JOIN (SELECT ci.producto_id,
                       SUM(ci.cantidad) AS comprado,
                       SUM(ci.cantidad * ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100)) AS neto,
                       SUM(ci.cantidad * ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100)
                           * CASE WHEN ci.condicion_iva = 'gravado'
                                  THEN COALESCE(ci.porcentaje_iva, 21) ELSE 0 END) AS base_iva
                  FROM compra_items ci
                 WHERE ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
                 GROUP BY 1) co ON co.producto_id = pe.producto_id
          JOIN productos pr ON pr.id = pe.producto_id AND pr.sucursal_id = v_sucursal
         CROSS JOIN LATERAL (SELECT public._compra_factor_neto(p_compra_id, pe.producto_id, v_sucursal) AS f,
                                    public._compra_factor_iva(p_compra_id, pe.producto_id, v_sucursal) AS fi) fx  -- mig NNN (1590-b)
      ) x;

    -- #1471 (STK-F-5): lo devuelto sale del stock. Si no alcanza, se rechaza
    -- (decisión del dueño, 05/11), como en la nota por lote. Se clampeaba a 0
    -- en silencio y el ledger decía otra cosa que la nota.
    SELECT string_agg(format('%s (hay %s y se devuelven %s)', l.nombre, COALESCE(l.stock, 0), l.cantidad),
                      '; ' ORDER BY l.producto_id)
      INTO v_mal
      FROM jsonb_to_recordset(v_lineas) AS l(producto_id BIGINT, cantidad INTEGER, stock INTEGER, nombre TEXT)
     WHERE COALESCE(l.stock, 0) < l.cantidad;
    IF v_mal IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error',
        'No alcanza el stock para devolver: ' || v_mal || '. La nota no se registró.');
    END IF;

    SELECT COALESCE(sum(l.subtotal), 0), COALESCE(sum(l.iva), 0),
           COALESCE(sum(l.subtotal_bruto), 0), COALESCE(sum(l.iva_bruto), 0)
      INTO v_subtotal, v_iva, v_sub_bruto, v_iva_bruto
      FROM jsonb_to_recordset(v_lineas) AS l(subtotal NUMERIC, iva NUMERIC, subtotal_bruto NUMERIC, iva_bruto NUMERIC);

    SELECT string_agg(format('%s (la pantalla dice %s y la factura da %s)', l.nombre,
                             COALESCE(round(l.sub_front, 2)::TEXT, 'nada'), l.subtotal),
                      '; ' ORDER BY l.producto_id)
      INTO v_mal
      FROM jsonb_to_recordset(v_lineas) AS l(producto_id BIGINT, nombre TEXT, sub_front NUMERIC, subtotal NUMERIC,
                                              subtotal_bruto NUMERIC)
     WHERE l.sub_front IS NULL
        OR (abs(l.sub_front - l.subtotal) > 0.05 AND abs(l.sub_front - l.subtotal_bruto) > 0.05);  -- mig NNN (1590-b)
    IF v_mal IS NULL
       AND (abs(COALESCE(p_subtotal, 0) - v_subtotal) > 1 OR abs(COALESCE(p_iva, 0) - v_iva) > 1)
       AND (abs(COALESCE(p_subtotal, 0) - v_sub_bruto) > 1 OR abs(COALESCE(p_iva, 0) - v_iva_bruto) > 1) THEN
      v_mal := format('subtotal %s e IVA %s, y la factura da %s y %s',
                      round(COALESCE(p_subtotal, 0), 2), round(COALESCE(p_iva, 0), 2), v_subtotal, v_iva);
    END IF;
    IF v_mal IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'error',
        'El importe de la nota no coincide con el costo neto de la factura (con su bonificación): ' || v_mal ||
        '. Recargá la aplicación y volvé a cargarla.');
    END IF;

    v_ii    := public.ii_nota_credito_compra(p_compra_id, v_sucursal, v_items);
    v_total := v_subtotal + v_iva + v_ii;

    /* mig NNN (#1565) · LA DEVOLUCION NO PASA LO QUE LE QUEDA A LA COMPRA si la
       compra tiene un ajuste (decision del dueño, 13/11). Un ajuste de 800 y
       despues la devolucion de las 10 u. de una compra de 1.000 acreditaban
       1.800. La cuenta y el redondeo son los del ajuste (#1557): el total de la
       compra menos todas sus notas, y entra la que da justo. Sin ajustes no
       rige: devolver toda la mercaderia entra siempre, aunque acredite mas que
       el total (la bonificacion de cabecera y los descuentos no se descuentan,
       y el IVA va por renglon); ahi el tope es la cantidad, de mas arriba. El
       FOR UPDATE de las lineas de la compra serializa las notas. */
    IF EXISTS (SELECT 1 FROM notas_credito nc
                WHERE nc.compra_id = p_compra_id AND nc.sucursal_id = v_sucursal
                  AND nc.tipo = 'ajuste' AND NOT nc.anulada) THEN  -- mig NNN (1590-a)
      SELECT c.total - COALESCE((SELECT sum(nc.total) FROM notas_credito nc
                                  WHERE nc.compra_id = c.id AND nc.sucursal_id = c.sucursal_id
                                  AND NOT nc.anulada), 0)  -- mig NNN (1590-a)
        INTO v_resta
        FROM compras c
       WHERE c.id = p_compra_id AND c.sucursal_id = v_sucursal;

      IF NOT (v_total <= v_resta) THEN
        RETURN jsonb_build_object('success', false, 'error',
          format('La devolución (%s) supera lo que le queda a la compra (%s, su total menos las notas que ya tiene, '
                 || 'contando los ajustes). Si la pantalla mostraba otro máximo, recargala: puede haber otra nota de crédito sobre esta compra.',
                 v_total, GREATEST(v_resta, 0)));
      END IF;
    END IF;
  END IF;

  -- `fecha` decide el periodo de posicion_fiscal y del gerencial: la del papel (mig NNN) o,
  -- si no vino, el día argentino de hoy. El stock y el promedio se mueven hoy igual.
  INSERT INTO notas_credito (compra_id, numero_nota, fecha, subtotal, iva, total, motivo, usuario_id, sucursal_id,
                             impuestos_internos, tipo)
  VALUES (p_compra_id, NULLIF(btrim(COALESCE(p_numero_nota, '')), ''),  -- mig NNN (1593-b5), como la nota por lote
          COALESCE(p_fecha, public._tablero_hoy()),
          v_subtotal, v_iva, v_total, p_motivo, auth.uid(), v_sucursal,
          v_ii, v_tipo)
  RETURNING id INTO v_nota_id;

  IF v_tipo = 'devolucion' THEN
    -- #1043: la devolución baja stock etiquetada para el ledger; la referencia es
    -- la nota, como en registrar_nota_credito_lote. Antes entraba como 'auto'.
    PERFORM set_config('app.stock_origen',   'nota_credito',   true);
    PERFORM set_config('app.stock_ref_tipo', 'notas_credito',  true);
    PERFORM set_config('app.stock_ref_id',   v_nota_id::text,  true);
    PERFORM set_config('app.stock_user_id',  auth.uid()::text, true);

    -- #1471: los lotes de la compra, después de los productos y por id.
    PERFORM 1 FROM producto_lotes
     WHERE compra_id = p_compra_id
       AND sucursal_id = v_sucursal
       AND producto_id IN (SELECT l.producto_id FROM jsonb_to_recordset(v_lineas) AS l(producto_id BIGINT))
     ORDER BY id
       FOR UPDATE;

    -- #1471: un item por producto, con lo que calculó la base, en orden de id.
    FOR v_linea IN
      SELECT * FROM jsonb_to_recordset(v_lineas)
               AS l(producto_id BIGINT, cantidad INTEGER, stock INTEGER, costo NUMERIC, subtotal NUMERIC)
       ORDER BY l.producto_id
    LOOP
      /* mig 590 (#1775, D4) · el papel del renglon de la nota: si todos los
         renglones del producto vienen en la medida de la factura y de renglones
         convertidos con la misma razon, la suma en esa medida; el renglon de la
         compra, si es uno solo. Si no, en unidades de stock (NULL), como antes. */
      INSERT INTO nota_credito_items (nota_credito_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo, sucursal_id,
                                      compra_item_id, cantidad_factura, unidades_factura, unidades_stock)
      SELECT v_nota_id, v_linea.producto_id, v_linea.cantidad, round(v_linea.costo, 4), v_linea.subtotal,
             v_linea.stock, v_linea.stock - v_linea.cantidad, v_sucursal,
             CASE WHEN p.n_renglones = 1 AND p.n_items = p.n_con_renglon THEN p.compra_item_id END,
             CASE WHEN p.papel THEN p.cf END,
             CASE WHEN p.papel THEN p.f END,
             CASE WHEN p.papel THEN p.s END
        FROM (SELECT count(*) AS n_items,
                     count(x.ci) AS n_con_renglon,
                     count(DISTINCT x.ci) AS n_renglones,
                     min(x.ci) AS compra_item_id,
                     sum(x.cf) AS cf, min(x.f) AS f, min(x.s) AS s,
                     (count(*) = count(x.cf) AND count(*) = count(x.f)
                      AND count(DISTINCT x.f::TEXT || ':' || x.s::TEXT) = 1) AS papel
                FROM (SELECT cl.id AS ci,
                             CASE WHEN COALESCE(jsonb_typeof(i->'cantidad_factura'), 'null') <> 'null'
                                  THEN (i->>'cantidad_factura')::INTEGER END AS cf,
                             cl.unidades_factura AS f, cl.unidades_stock AS s
                        FROM jsonb_array_elements(v_items) i
                        LEFT JOIN compra_items cl
                          ON cl.id = CASE WHEN COALESCE(i->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                                          THEN (i->>'compra_item_id')::BIGINT END
                         AND cl.compra_id = p_compra_id AND cl.sucursal_id = v_sucursal
                       WHERE (i->>'producto_id')::BIGINT = v_linea.producto_id) x) p;
      -- #1079: lo devuelto sale de los lotes de ESTA compra, el que vence antes
      -- primero, y ANTES del stock (como registrar_nota_credito_lote). Si no,
      -- el trigger come la bolsa y después FEFO global, y el lote de la compra
      -- sigue contando unidades que ya se devolvieron. Lo que a estos lotes no
      -- les alcance sale de la bolsa: con el lote ya descontado, el trigger ve la
      -- bolsa crecer en lo mismo y no toca otros lotes.
      v_de_lotes := v_linea.cantidad;
      FOR v_lote IN
        SELECT id, cantidad_restante
          FROM producto_lotes
         WHERE compra_id = p_compra_id
           AND producto_id = v_linea.producto_id
           AND sucursal_id = v_sucursal
           AND cantidad_restante > 0
         ORDER BY fecha_vencimiento, id
           FOR UPDATE
      LOOP
        EXIT WHEN v_de_lotes <= 0;
        v_toma := LEAST(v_de_lotes, v_lote.cantidad_restante);
        UPDATE producto_lotes SET cantidad_restante = cantidad_restante - v_toma WHERE id = v_lote.id;
        v_de_lotes := v_de_lotes - v_toma;
        -- mig NNN (1590-a, #1590): lo anota, para que anular la nota se lo devuelva.
        v_lotes := v_lotes || jsonb_build_object('producto_id', v_linea.producto_id,
                                                 'lote_id', v_lote.id, 'cantidad', v_toma);
      END LOOP;

      UPDATE productos SET stock = stock - v_linea.cantidad WHERE id = v_linea.producto_id AND sucursal_id = v_sucursal;

      -- mig 483 (STK-4, #1516; decisión del dueño, 10/11): la devolución corrige
      -- el promedio como una anulación parcial de la compra. Lo que ya
      -- devolvieron las notas anteriores de esta compra es el punto de partida.
      v_aviso := public._cpp_devolucion_compra(p_compra_id, v_linea.producto_id, v_sucursal,
        (SELECT COALESCE(SUM(nci.cantidad), 0)::INTEGER
           FROM nota_credito_items nci
           JOIN notas_credito nc ON nc.id = nci.nota_credito_id AND nc.sucursal_id = nci.sucursal_id
          WHERE nc.compra_id = p_compra_id AND nc.sucursal_id = v_sucursal
            AND nci.producto_id = v_linea.producto_id AND nc.id <> v_nota_id
            AND NOT nc.anulada),  -- mig NNN (1590-a)
        v_linea.cantidad);
      IF v_aviso IS NOT NULL THEN
        v_avisos := v_avisos || jsonb_build_object(
          'producto_id', v_linea.producto_id, 'motivo', v_aviso,
          'warning', 'costo_promedio_no_corregido: la compra es anterior a que se guardara el promedio previo');
      END IF;

      -- mig NNN (1557-b5, #1557; D10): si con esta nota la compra quedó devuelta entera
      -- para el producto, la reposición vuelve a la compra anterior.
      IF public._compra_producto_devuelto(p_compra_id, v_linea.producto_id, v_sucursal) THEN
        v_aviso := public._reposicion_tras_nota(p_compra_id, v_linea.producto_id, v_sucursal);
        IF v_aviso IS NOT NULL THEN
          v_avisos := v_avisos || jsonb_build_object('producto_id', v_linea.producto_id, 'warning', v_aviso);
        END IF;
      END IF;
    END LOOP;

    -- mig NNN (1590-a, #1590): los lotes que tomó la devolución.
    UPDATE notas_credito SET lotes_tomados = v_lotes WHERE id = v_nota_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'nota_credito_id', v_nota_id,
                            'tipo', v_tipo, 'impuestos_internos', v_ii, 'total', v_total,
                            'subtotal', v_subtotal, 'iva', v_iva,
                            'warnings', CASE WHEN jsonb_array_length(v_avisos) > 0 THEN v_avisos END);
END;
$function$;
REVOKE ALL ON FUNCTION public.registrar_nota_credito(bigint, character varying, text, numeric, numeric, numeric, uuid, jsonb, numeric, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_nota_credito(bigint, character varying, text, numeric, numeric, numeric, uuid, jsonb, numeric, date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2 · La devolución de un lote desde Vencimientos.
-- ---------------------------------------------------------------------------
DROP FUNCTION public.registrar_nota_credito_lote(bigint, numeric, text, text);
CREATE FUNCTION public.registrar_nota_credito_lote(p_lote_id bigint, p_cantidad numeric, p_numero_nota text, p_motivo text, p_fecha date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal   bigint := public.current_sucursal_id();
  v_rol        text;
  v_lote       record;
  v_cant       integer;
  v_stock      integer;
  v_costo      numeric;
  v_tasa_iva   numeric;
  v_subtotal   numeric;
  v_iva        numeric;
  v_comprado   integer;
  v_acreditado integer;
  v_nota_id    bigint;
  v_compra_id  bigint;  -- #1095
  v_ii         numeric;  -- mig 280
  v_producto_id bigint;  -- #1471
  v_aviso      text;     -- mig 483
  v_resta      numeric;  -- mig NNN (#1565)
  v_aviso_rep  text;     -- mig NNN (1557-b5)
  v_costo_iva  numeric;  -- mig NNN (H5): el costo que lleva IVA
  v_fecha_compra date;   -- mig NNN
  v_mal        text;     -- mig NNN
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;

  -- Mismo gate que dar_de_baja_lote: ver y sacar de circulacion son dos
  -- permisos distintos. Deposito mira lo que se le vence; administracion
  -- decide si se tira o se devuelve.
  SELECT rol INTO v_rol FROM public.perfiles WHERE id = auth.uid() AND COALESCE(activo, true);  -- mig NNN: sin rol si está desactivado (#1490)
  IF v_rol IS NULL OR v_rol NOT IN ('admin', 'encargado') THEN
    RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
  END IF;

  -- numeric en la firma porque PostgREST manda los numeros de JSON sin tipo,
  -- pero las unidades son enteras: `nota_credito_items.cantidad` es integer y
  -- `producto_lotes.cantidad_restante` tambien. Redondear en silencio haria que
  -- el lote y la nota digan cosas distintas.
  IF p_cantidad IS NULL OR p_cantidad <= 0 THEN
    RAISE EXCEPTION 'La cantidad a devolver tiene que ser mayor a 0';
  END IF;
  IF p_cantidad <> trunc(p_cantidad) THEN
    RAISE EXCEPTION 'La cantidad a devolver tiene que ser un numero entero de unidades: %', p_cantidad;
  END IF;
  v_cant := p_cantidad::integer;

  -- mig NNN (1593-b5, #1593): el número entra en varchar(50); más largo salía como error crudo.
  IF length(btrim(COALESCE(p_numero_nota, ''))) > 50 THEN
    RAISE EXCEPTION 'El número de la nota de crédito tiene % caracteres y entran hasta 50.', length(btrim(p_numero_nota));
  END IF;

  -- #1095: la compra del lote se toma FOR SHARE ANTES que el lote, el mismo
  -- primer paso que registrar_nota_credito y que anular_compra_atomica (que la
  -- toma FOR UPDATE). Así la nota y la anulación se serializan en la compra y
  -- ninguna anulación pasa con esta nota a medio registrar. El compra_id se lee
  -- sin lock y se vuelve a comparar abajo, con el lote ya tomado. Un lote
  -- manual o inexistente sigue de largo y cae en los errores de siempre.
  SELECT compra_id, producto_id INTO v_compra_id, v_producto_id
    FROM public.producto_lotes
   WHERE id = p_lote_id AND sucursal_id = v_sucursal;
  IF v_compra_id IS NOT NULL THEN
    SELECT fecha_compra INTO v_fecha_compra FROM public.compras
     WHERE id = v_compra_id AND sucursal_id = v_sucursal AND estado <> 'cancelada'
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'La compra % de este lote está cancelada: no se le puede generar una nota de crédito', v_compra_id;
    END IF;
    -- mig NNN: la fecha del papel (sin ella, hoy), la misma regla que registrar_nota_credito.
    v_mal := public._fecha_nota_compra_fuera_de_rango(p_fecha, v_fecha_compra, v_sucursal, public.es_admin());
    IF v_mal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_mal;
    END IF;
  END IF;

  -- #1471 (STK-F-1): el producto antes que el lote, el orden de la venta
  -- (#1255, como dar_de_baja_lote y ajustar_lote), y las líneas de la compra
  -- entre los dos, como registrar_nota_credito y actualizar_compra_items. Se
  -- tomaba el lote primero, y contra una venta con la bolsa en 0 (que baja a
  -- ese lote con el producto ya tomado) daba 40P01. El lote se vuelve a leer
  -- abajo, ya bloqueado, y se compara contra lo leído sin lock.
  IF v_producto_id IS NOT NULL THEN
    PERFORM 1 FROM public.productos
     WHERE id = v_producto_id AND sucursal_id = v_sucursal
       FOR UPDATE;
    IF v_compra_id IS NOT NULL THEN
      -- mig NNN (#1565): TODAS las lineas de la compra, como registrar_nota_credito:
      -- el tope de lo que le queda a la compra cuenta las notas de todos sus
      -- productos, y dos notas por lote de productos distintos no se esperaban.
      PERFORM 1 FROM public.compra_items
       WHERE compra_id = v_compra_id
         AND sucursal_id = v_sucursal
       ORDER BY id
         FOR UPDATE;
    END IF;
  END IF;

  SELECT * INTO v_lote
    FROM public.producto_lotes
   WHERE id = p_lote_id AND sucursal_id = v_sucursal
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'El lote % no existe en esta sucursal', p_lote_id;
  END IF;

  -- Un lote manual es stock que ya estaba cuando se prendio la feature: no
  -- nacio de una factura, asi que no hay proveedor a quien acreditarle ni costo
  -- de compra del cual sacar el importe. Inventar cualquiera de los dos seria
  -- peor que no poder hacerlo.
  IF v_lote.compra_id IS NULL THEN
    RAISE EXCEPTION 'Este lote no tiene compra de origen: no se le puede generar una nota de crédito, sólo dar de baja';
  END IF;

  IF v_cant > v_lote.cantidad_restante THEN
    RAISE EXCEPTION 'El lote tiene % unidades: no se pueden devolver %',
      v_lote.cantidad_restante, v_cant;
  END IF;

  -- #1095: que la compra no esté cancelada ya se chequeó arriba, con la
  -- compra tomada. Falta que el lote siga siendo de esa compra:
  -- cambiar_proveedor_compra reapunta los lotes al clon, y si lo hizo entre la
  -- lectura sin lock y el lock del lote, la nota iría contra la compra
  -- equivocada.
  IF v_lote.compra_id IS DISTINCT FROM v_compra_id
     OR v_lote.producto_id IS DISTINCT FROM v_producto_id THEN
    RAISE EXCEPTION 'El lote cambió de compra mientras se registraba la nota: reintentá';
  END IF;

  -- El FOR UPDATE sobre las lineas de la compra es lo que SERIALIZA contra la
  -- otra puerta: dos notas simultaneas sobre la misma compra -- una por lote y
  -- una por factura entera -- leerian el mismo "ya acreditado" y acreditarian
  -- el doble. Es el mismo candado que la mig 236 le puso a
  -- `registrar_nota_credito`, y por eso las dos puertas se ven entre si.
  PERFORM 1 FROM public.compra_items
   WHERE compra_id = v_lote.compra_id
     AND producto_id = v_lote.producto_id
     AND sucursal_id = v_sucursal
   ORDER BY id
     FOR UPDATE;

  -- El costo sale de la factura de origen, que es la misma lectura que hace
  -- `ModalNotaCredito` para una compra entera: el costo neto de la bonificacion
  -- (#1471), y el IVA por la alicuota que tenia CADA linea (mig 177),
  -- no un 21% fijo. Contra una factura mixta, acreditar 21% sobre una linea
  -- exenta inventa credito fiscal que el proveedor nunca facturo.
  --
  -- La misma factura puede traer el mismo producto en dos renglones con costos
  -- distintos, y `producto_lotes` habla de producto y fecha, no de renglon: no
  -- hay forma de saber de cual salio. El promedio ponderado de esos renglones
  -- es la respuesta honesta, y es la misma plata cuando hay un solo renglon
  -- (el caso normal). Los COALESCE espejan los defaults del front:
  -- `porcentaje_iva ?? 21` para las lineas previas a la mig 113.
  --
  -- #1471 (STK-F-3): el costo es el NETO, con la bonificación de cada renglón.
  -- Se tomaba `costo_unitario` bruto y un regalo al 100 % se acreditaba a precio
  -- lleno. La alícuota se pondera por el neto. Es la misma cuenta que
  -- registrar_nota_credito y que `notaCredito.ts`.
  SELECT SUM(ci.cantidad)::integer,
         SUM(ci.cantidad * ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100))
           / NULLIF(SUM(ci.cantidad), 0),
         COALESCE(
           SUM(ci.cantidad * ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100)
               * CASE WHEN ci.condicion_iva = 'gravado'
                      THEN COALESCE(ci.porcentaje_iva, 21) ELSE 0 END)
             / NULLIF(SUM(ci.cantidad * ci.costo_unitario * (1 - COALESCE(ci.bonificacion, 0) / 100)), 0),
           0)
    INTO v_comprado, v_costo, v_tasa_iva
    FROM public.compra_items ci
   WHERE ci.compra_id = v_lote.compra_id
     AND ci.producto_id = v_lote.producto_id
     AND ci.sucursal_id = v_sucursal;

  IF v_comprado IS NULL THEN
    RAISE EXCEPTION 'La compra % ya no tiene ninguna línea de este producto: no se puede resolver el costo de la nota de crédito',
      v_lote.compra_id;
  END IF;

  -- mig NNN (1590-b, #1590; D16): neto de los descuentos de cabecera, como la nota por factura.
  -- mig NNN (H5): el IVA, sólo con los descuentos gravados (un no gravado no lo bajó).
  v_costo_iva := v_costo * public._compra_factor_iva(v_lote.compra_id, v_lote.producto_id, v_sucursal);
  v_costo := v_costo * public._compra_factor_neto(v_lote.compra_id, v_lote.producto_id, v_sucursal);

  -- El tope de lo acreditable es el mismo que el de la factura entera: no se
  -- puede acreditar mas unidades de las que se compraron. Sin esto, acreditar
  -- la compra completa por un lado y el lote por el otro acreditaria el doble.
  -- (Desde #1079 la nota por factura entera tambien baja los lotes de la
  -- compra, pero solo lo que les queda vivo; lo demas sale de la bolsa. El
  -- tope que cierra la segunda vuelta sigue siendo este.)
  SELECT COALESCE(SUM(nci.cantidad), 0)::integer INTO v_acreditado
    FROM public.nota_credito_items nci
    JOIN public.notas_credito nc
      ON nc.id = nci.nota_credito_id AND nc.sucursal_id = nci.sucursal_id
   WHERE nc.compra_id = v_lote.compra_id
     AND nc.sucursal_id = v_sucursal
     AND nci.producto_id = v_lote.producto_id
     AND NOT nc.anulada;  -- mig NNN (1590-a)

  IF v_cant > v_comprado - v_acreditado THEN
    RAISE EXCEPTION 'La compra trajo % unidades de este producto y ya se acreditaron %: no se pueden acreditar %',
      v_comprado, v_acreditado, v_cant;
  END IF;

  SELECT stock INTO v_stock
    FROM public.productos
   WHERE id = v_lote.producto_id AND sucursal_id = v_sucursal
     FOR UPDATE;

  IF v_stock IS NULL THEN
    RAISE EXCEPTION 'El producto % no existe en esta sucursal', v_lote.producto_id;
  END IF;
  IF v_stock < v_cant THEN
    RAISE EXCEPTION 'El stock del producto es % y la devolución es de %: dejaría stock negativo',
      v_stock, v_cant;
  END IF;

  v_subtotal := round(v_cant * v_costo, 2);
  v_iva      := round(round(v_cant * v_costo_iva, 2) * v_tasa_iva / 100, 2);  -- mig NNN (H5)
  -- mig 280 (#867): el II de lo devuelto, con el mismo reparto que la nota
  -- por factura entera (ii_nota_credito_compra).
  v_ii       := public.ii_nota_credito_compra(v_lote.compra_id, v_sucursal,
                  jsonb_build_array(jsonb_build_object('producto_id', v_lote.producto_id, 'cantidad', v_cant)));

  -- mig NNN (#1565): la devolucion no pasa lo que le queda a la compra si la
  -- compra tiene un ajuste (decision del dueño, 13/11), con la cuenta de
  -- registrar_nota_credito. Sin ajustes no rige: el tope es la cantidad.
  IF EXISTS (SELECT 1 FROM public.notas_credito nc
              WHERE nc.compra_id = v_lote.compra_id AND nc.sucursal_id = v_sucursal
                AND nc.tipo = 'ajuste' AND NOT nc.anulada) THEN  -- mig NNN (1590-a)
    SELECT c.total - COALESCE((SELECT sum(nc.total) FROM public.notas_credito nc
                                WHERE nc.compra_id = c.id AND nc.sucursal_id = c.sucursal_id
                                  AND NOT nc.anulada), 0)  -- mig NNN (1590-a)
      INTO v_resta
      FROM public.compras c
     WHERE c.id = v_lote.compra_id AND c.sucursal_id = v_sucursal;

    IF NOT (v_subtotal + v_iva + v_ii <= v_resta) THEN
      RAISE EXCEPTION 'La devolución (%) supera lo que le queda a la compra (%, su total menos las notas que ya tiene, contando los ajustes). Si la pantalla mostraba otro máximo, recargala: puede haber otra nota de crédito sobre esta compra.',
        v_subtotal + v_iva + v_ii, GREATEST(v_resta, 0);
    END IF;
  END IF;

  -- `fecha` en hora argentina y no CURRENT_DATE: la base corre en UTC y despues
  -- de las 21:00 ART el default fecharia la nota al dia siguiente (mig 182). No
  -- se toca el default de la tabla ni la RPC de compras: fuera de alcance.
  INSERT INTO public.notas_credito (
    compra_id, numero_nota, fecha, subtotal, iva, total, motivo, usuario_id, sucursal_id,
    impuestos_internos, tipo
  ) VALUES (
    v_lote.compra_id,
    NULLIF(btrim(COALESCE(p_numero_nota, '')), ''),
    COALESCE(p_fecha, public._tablero_hoy()),  -- mig NNN: la fecha del papel
    v_subtotal, v_iva, v_subtotal + v_iva + v_ii,
    COALESCE(NULLIF(btrim(COALESCE(p_motivo, '')), ''),
             'Devolución al proveedor del lote vencido el '
               || to_char(v_lote.fecha_vencimiento, 'DD/MM/YYYY')),
    auth.uid(), v_sucursal,
    v_ii, 'devolucion'
  )
  RETURNING id INTO v_nota_id;

  -- mig NNN (1590-a, #1590): el lote que toma, para que anular la nota se lo devuelva.
  UPDATE public.notas_credito
     SET lotes_tomados = jsonb_build_array(jsonb_build_object(
           'producto_id', v_lote.producto_id, 'lote_id', p_lote_id, 'cantidad', v_cant))
   WHERE id = v_nota_id;

  INSERT INTO public.nota_credito_items (
    nota_credito_id, producto_id, cantidad, costo_unitario, subtotal,
    stock_anterior, stock_nuevo, sucursal_id
  ) VALUES (
    v_nota_id, v_lote.producto_id, v_cant, round(v_costo, 4), v_subtotal,
    v_stock, GREATEST(v_stock - v_cant, 0), v_sucursal
  );

  -- 1) el lote. ANTES del stock: ver el encabezado.
  UPDATE public.producto_lotes
     SET cantidad_restante = cantidad_restante - v_cant
   WHERE id = p_lote_id;

  -- 2) el stock, etiquetado para el ledger. La referencia apunta a la NOTA y no
  --    al lote: la nota es el comprobante, y desde ella se llega al lote por la
  --    compra. `registrar_nota_credito` no etiqueta nada y sus bajas entran como
  --    'auto'; esta puerta no repite ese hueco.
  PERFORM set_config('app.stock_origen',   'lote_devuelto_proveedor', true);
  PERFORM set_config('app.stock_ref_tipo', 'notas_credito',           true);
  PERFORM set_config('app.stock_ref_id',   v_nota_id::text,           true);
  PERFORM set_config('app.stock_user_id',  auth.uid()::text,          true);

  UPDATE public.productos
     SET stock = stock - v_cant,
         updated_at = now()
   WHERE id = v_lote.producto_id AND sucursal_id = v_sucursal;

  -- 3) mig 483 (STK-4, #1516; decisión del dueño, 10/11): el promedio, como una
  --    anulación parcial de la compra, igual que la nota por factura entera.
  --    `v_acreditado` es lo que ya devolvieron las notas anteriores.
  v_aviso := public._cpp_devolucion_compra(v_lote.compra_id, v_lote.producto_id, v_sucursal,
                                           v_acreditado, v_cant);

  -- 4) mig NNN (1557-b5, #1557; D10): devuelta entera, la reposición vuelve a la anterior.
  IF public._compra_producto_devuelto(v_lote.compra_id, v_lote.producto_id, v_sucursal) THEN
    v_aviso_rep := public._reposicion_tras_nota(v_lote.compra_id, v_lote.producto_id, v_sucursal);
  END IF;

  RETURN jsonb_build_object(
    'ok',                true,
    'warnings',          CASE WHEN v_aviso IS NOT NULL OR v_aviso_rep IS NOT NULL THEN
                           COALESCE(CASE WHEN v_aviso IS NOT NULL THEN jsonb_build_array(jsonb_build_object(
                             'producto_id', v_lote.producto_id, 'motivo', v_aviso,
                             'warning', 'costo_promedio_no_corregido: la compra es anterior a que se guardara el promedio previo')) END,
                             '[]'::jsonb)
                           || COALESCE(CASE WHEN v_aviso_rep IS NOT NULL THEN jsonb_build_array(jsonb_build_object(
                             'producto_id', v_lote.producto_id, 'warning', v_aviso_rep)) END, '[]'::jsonb) END,
    'lote_id',           p_lote_id,
    'nota_credito_id',   v_nota_id,
    'compra_id',         v_lote.compra_id,
    'cantidad',          v_cant,
    'cantidad_restante', v_lote.cantidad_restante - v_cant,
    'stock',             v_stock - v_cant,
    'costo_unitario',    round(v_costo, 2),
    'subtotal',          v_subtotal,
    'iva',               v_iva,
    'impuestos_internos', v_ii,
    'total',             v_subtotal + v_iva + v_ii
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.registrar_nota_credito_lote(bigint, numeric, text, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_nota_credito_lote(bigint, numeric, text, text, date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Poscondición: una sola versión de cada una.
-- ---------------------------------------------------------------------------
DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('registrar_nota_credito', 'registrar_nota_credito_lote')) <> 2 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una versión de la nota de crédito de compra';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
