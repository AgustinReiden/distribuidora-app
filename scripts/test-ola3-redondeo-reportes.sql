-- Ensayo de la migración NNN_ola3_redondeo_reportes (#1747, decisión 2 del dueño del 04/12): los reportes de lo
-- cobrado dicen la plata que entró y el redondeo aparte, y siguen cuadrando con lo cancelado.
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1) y termina SIEMPRE en
-- una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos. Sin la migración
-- falla en A0; con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE. El margen de
-- redondeo de la sucursal 1 se fija en $ 70.
--
-- Gente: AD admin (cobra como la oficina) y P preventista (el vendedor de las boletas), de la 1. Cada cliente tiene
-- una boleta entregada hoy de $ 3.571 vendida por P. C1 la paga con $ 3.550 en efectivo (redondeo −21) y C2 con
-- $ 3.580 (+9). El gerencial y Ventas por preventista se miden por diferencia contra una corrida de antes del cobro
-- (la base puede traer otras boletas de hoy); P sólo tiene estas dos.
--
--   A0 · Los tres reportes tienen lo nuevo.
--   A1 · Los dos cobros quedan con su redondeo (−21 y +9) y las boletas pagas.
--   G1 · Gerencial: cobrado +7.130 (la plata), redondeo −12, pendiente y crédito aplicado sin cambio; cobrado −
--        redondeo cuadra con lo cancelado (7.142).
--   G2 · Gerencial, formas: efectivo +7.130 y la fila «redondeo» +12; «(sin registro de pago)» no aparece por
--        el redondeo.
--   V1 · Ventas por preventista de P: totalPagado 7.130, totalRedondeo −12, pendiente 0 y venta 7.142.
--   B1 · Bot: el pago de C1 dice monto 3.571, redondeo −21 y plata 3.550; total_ultimos 3.550 y total_redondeo −21.
--   B2 · Bot: el de C2, plata 3.580 y total_redondeo +9.
--
-- Mutantes (cada uno saca una pieza dentro de un bloque que se deshace, y el caso que la cubre deja de dar lo que da
-- con ella): MR1 cobrado sin redondeo (G1), MR2 la fila «redondeo» (G2), MR3 la plata del preventista (V1), MR4 la
-- plata del bot (B1).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'R1747 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_p      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_b      bigint[] := '{}';
  v_id     bigint;
  v_n      int;
  v_txt    text;
  v_g0     jsonb;
  v_g1     jsonb;
  v_j      jsonb;
  v_fila   jsonb;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------------ A0 ---
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure)
       !~ '''redondeo'', \(SELECT redondeo FROM cobr\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.reporte_ventas_por_preventista(date,date,bigint)'::regprocedure)
       !~ '''totalRedondeo'''
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_historico_pagos_cliente(bigint,bigint,integer)'::regprocedure)
       !~ '''total_redondeo''' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · A0 · falta la migración de los reportes con redondeo (#1747)';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'r1747-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_p, 'preventista', 'P'), (v_t, 'transportista', 'T')) AS u(id, rol, que);

  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;

  FOR v_n IN 1 .. 2 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_n, v_tag || ' C' || v_n, 'Calle R1747 ' || v_n, 1) RETURNING id INTO v_id;
    v_c := v_c || v_id;
  END LOOP;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN
      EXECUTE 'RESET ROLE';
    ELSE
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
  END $f$;
  -- Corre p_sql como p_uid en la sucursal 1 (NULL: como postgres): 'PASA <resultado>' o '<sqlstate> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    IF p_uid IS NOT NULL THEN
      PERFORM pg_temp.como(p_uid, 1);
    END IF;
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.json(p_txt text) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT CASE WHEN p_txt LIKE 'PASA %' THEN substr(p_txt, 6)::jsonb END;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.gerencial(p_ad uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_ad, 'SELECT public.reporte_gerencial(1, public._tablero_hoy(), public._tablero_hoy(), false, false)::text');
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.forma(p_g jsonb, p_forma text) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum((f->>'monto')::numeric), 0)
      FROM jsonb_array_elements(p_g->'cobranza'->'formas') f WHERE f->>'forma_pago' = p_forma;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cob(p_g jsonb, p_k text) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE((p_g->'cobranza'->>p_k)::numeric, 0);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.preventista(p_ad uuid, p_p uuid) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT x FROM jsonb_array_elements(pg_temp.json(pg_temp.r(p_ad,
             'SELECT public.reporte_ventas_por_preventista(public._tablero_hoy(), public._tablero_hoy(), 1)::text'))) x
     WHERE x->>'id' = p_p::text;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.bot(p_cli bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT public.bot_historico_pagos_cliente(p_cli, 1, 10)::jsonb;
  $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (una ocurrencia exacta): si el texto cambió, el mutante
  -- falla en voz alta en vez de no mutar nada.
  CREATE OR REPLACE FUNCTION pg_temp.mutar(p_f text, p_de text, p_a text) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE
    v_def text := pg_get_functiondef(p_f::regprocedure);
    v_n   int := (length(v_def) - length(replace(v_def, p_de, ''))) / length(p_de);
  BEGIN
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'mutar: «%» aparece % veces en % (esperaba 1)', p_de, v_n, p_f;
    END IF;
    EXECUTE replace(v_def, p_de, p_a);
  END $f$;

  -- ------------------------------------------------------- A1 · los cobros -
  v_g0 := pg_temp.json(pg_temp.gerencial(v_ad));
  IF v_g0 IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · el gerencial de antes: ' || pg_temp.gerencial(v_ad);
  END IF;

  FOR v_n IN 1 .. 2 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id,
                         creado_por, sucursal_id, transportista_id, fecha_entrega)
    VALUES (v_c[v_n], v_hoy, 'entregado', 3571, 0, 'pendiente', 'app', v_p, v_ad, 1, v_t, now())
    RETURNING id INTO v_id;
    v_b := v_b || v_id;
  END LOOP;
  v_txt := pg_temp.r(v_ad, format(
    'SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)::text',
    v_c[1], ARRAY[v_b[1]], '[{"monto": 3550, "forma_pago": "efectivo"}]', gen_random_uuid()));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('A1 · cobro de C1: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format(
    'SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)::text',
    v_c[2], ARRAY[v_b[2]], '[{"monto": 3580, "forma_pago": "efectivo"}]', gen_random_uuid()));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('A1 · cobro de C2: ' || v_txt); END IF;
  IF (SELECT sum(redondeo) FROM pagos WHERE pedido_id = v_b[1]) IS DISTINCT FROM -21
     OR (SELECT sum(redondeo) FROM pagos WHERE pedido_id = v_b[2]) IS DISTINCT FROM 9
     OR EXISTS (SELECT 1 FROM pedidos WHERE id = ANY (v_b) AND total - COALESCE(monto_pagado, 0) <> 0) THEN
    v_fallas := v_fallas || format('A1 · los cobros no quedaron con su redondeo: %s',
                                   (SELECT jsonb_agg(jsonb_build_object('pedido', pedido_id, 'monto', monto, 'redondeo', redondeo))
                                      FROM pagos WHERE pedido_id = ANY (v_b)));
  END IF;

  -- ---------------------------------------------------------- G · gerencial -
  v_g1 := pg_temp.json(pg_temp.gerencial(v_ad));
  IF v_g1 IS NULL THEN
    v_fallas := v_fallas || ('G1 · el gerencial: ' || pg_temp.gerencial(v_ad));
  ELSE
    IF pg_temp.cob(v_g1, 'cobrado') - pg_temp.cob(v_g0, 'cobrado') <> 7130
       OR pg_temp.cob(v_g1, 'redondeo') - pg_temp.cob(v_g0, 'redondeo') <> -12
       OR pg_temp.cob(v_g1, 'pendiente') <> pg_temp.cob(v_g0, 'pendiente')
       OR pg_temp.cob(v_g1, 'credito_aplicado') <> pg_temp.cob(v_g0, 'credito_aplicado') THEN
      v_fallas := v_fallas || format('G1 · la cobranza: antes %s, después %s', v_g0->'cobranza', v_g1->'cobranza');
    END IF;
    IF pg_temp.forma(v_g1, 'efectivo') - pg_temp.forma(v_g0, 'efectivo') <> 7130
       OR pg_temp.forma(v_g1, 'redondeo') - pg_temp.forma(v_g0, 'redondeo') <> 12
       OR pg_temp.forma(v_g1, '(sin registro de pago)') <> pg_temp.forma(v_g0, '(sin registro de pago)') THEN
      v_fallas := v_fallas || format('G2 · las formas: antes %s, después %s',
                                     v_g0->'cobranza'->'formas', v_g1->'cobranza'->'formas');
    END IF;
  END IF;
  -- MR1 · cobrado sin el redondeo: G1 no cuadra.
  BEGIN
    PERFORM pg_temp.mutar('public.reporte_gerencial(bigint,date,date,boolean,boolean)',
                          'GREATEST(LEAST(no_din, cubierto), 0) + redondeo),0) AS cobrado',
                          'GREATEST(LEAST(no_din, cubierto), 0)),0) AS cobrado');
    v_j := pg_temp.json(pg_temp.gerencial(v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = (pg_temp.cob(v_j, 'cobrado') - pg_temp.cob(v_g0, 'cobrado'))::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^-?[0-9.]+$' OR v_txt::numeric = 7130 THEN v_fallas := v_fallas || ('MR1 · G1 no muerde: ' || v_txt); END IF;
  -- MR2 · sin la fila «redondeo»: G2 no la ve.
  BEGIN
    PERFORM pg_temp.mutar('public.reporte_gerencial(bigint,date,date,boolean,boolean)',
                          'FROM cobr c WHERE c.redondeo <> 0', 'FROM cobr c WHERE false');
    v_j := pg_temp.json(pg_temp.gerencial(v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = (pg_temp.forma(v_j, 'redondeo') - pg_temp.forma(v_g0, 'redondeo'))::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^-?[0-9.]+$' OR v_txt::numeric = 12 THEN v_fallas := v_fallas || ('MR2 · G2 no muerde: ' || v_txt); END IF;

  -- -------------------------------------------------- V · por preventista -
  v_fila := pg_temp.preventista(v_ad, v_p);
  IF v_fila IS NULL OR (v_fila->>'totalPagado')::numeric <> 7130 OR (v_fila->>'totalRedondeo')::numeric <> -12
     OR (v_fila->>'totalPendiente')::numeric <> 0 OR (v_fila->>'totalVentas')::numeric <> 7142 THEN
    v_fallas := v_fallas || ('V1 · Ventas por preventista: ' || COALESCE(v_fila::text, 'sin fila de P'));
  END IF;
  -- MR3 · lo pagado sin el redondeo: V1 da lo cancelado.
  BEGIN
    PERFORM pg_temp.mutar('public.reporte_ventas_por_preventista(date,date,bigint)',
                          'ped.monto_pagado) + COALESCE(rd.redondeo, 0) AS plata', 'ped.monto_pagado) AS plata');
    v_j := pg_temp.preventista(v_ad, v_p);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = COALESCE(v_j->>'totalPagado', 'sin fila');
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^-?[0-9.]+$' OR v_txt::numeric = 7130 THEN v_fallas := v_fallas || ('MR3 · V1 no muerde: ' || v_txt); END IF;

  -- ------------------------------------------------------------- B · bot -
  v_j := pg_temp.bot(v_c[1]);
  IF (v_j->'pagos'->0->>'monto')::numeric IS DISTINCT FROM 3571
     OR (v_j->'pagos'->0->>'redondeo')::numeric IS DISTINCT FROM -21
     OR (v_j->'pagos'->0->>'plata')::numeric IS DISTINCT FROM 3550
     OR (v_j->>'total_ultimos')::numeric IS DISTINCT FROM 3550
     OR (v_j->>'total_redondeo')::numeric IS DISTINCT FROM -21 THEN
    v_fallas := v_fallas || ('B1 · el histórico de C1: ' || COALESCE(v_j::text, 'nada'));
  END IF;
  v_j := pg_temp.bot(v_c[2]);
  IF (v_j->'pagos'->0->>'plata')::numeric IS DISTINCT FROM 3580
     OR (v_j->>'total_ultimos')::numeric IS DISTINCT FROM 3580
     OR (v_j->>'total_redondeo')::numeric IS DISTINCT FROM 9 THEN
    v_fallas := v_fallas || ('B2 · el histórico de C2: ' || COALESCE(v_j::text, 'nada'));
  END IF;
  -- MR4 · total_ultimos con lo cancelado: B1 da 3.571.
  BEGIN
    PERFORM pg_temp.mutar('public.bot_historico_pagos_cliente(bigint,bigint,integer)',
                          '''total_ultimos'', (SELECT COALESCE(SUM(plata), 0)', '''total_ultimos'', (SELECT COALESCE(SUM(monto), 0)');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.bot(v_c[1])->>'total_ultimos';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^-?[0-9.]+$' OR v_txt::numeric = 3550 THEN v_fallas := v_fallas || ('MR4 · B1 no muerde: ' || v_txt); END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · A0 A1 G1 G2 V1 B1 B2 MR1-MR4 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
