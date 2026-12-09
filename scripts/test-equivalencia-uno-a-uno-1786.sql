-- Ensayo del 1:1 explícito en las equivalencias del proveedor (#1786).
-- Migración: NNN_equivalencia_uno_a_uno.
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro (salvo
-- valores de secuencia). Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista. Sin la migración
-- fallan todos los bloques.
--
--   CHK  · el CHECK acepta 1 y 1 (el proveedor factura 1:1), NULL las dos (sin dato) y 1:12, y
--          rechaza 4 y 4.
--   ESC  · registrar_equivalencias_proveedor (escaneo y «Recordar para este proveedor»): 1 y 1,
--          null las dos (un front de la 590 que confirmó 1:1) y 4 y 4 se guardan 1 y 1 sin
--          rótulo; sin las claves, una equivalencia nueva nace sin dato y una con 1 y 1 lo
--          conserva; la clave vieja unidades_por_bulto: 1 es 1:1, 12 es 1:12, null no toca la
--          razón (antes borraba el 1:1); cambiar de producto sin claves deja sin dato.
--   CAND · candidatos_escaneo devuelve 1 y 1, la razón y NULL tal como están, y
--          unidades_por_bulto sólo para 1:N con N > 1.
--   GUA  · guardar_equivalencia_proveedor: el front nuevo guarda 1 y 1 (3 y 3 también), y sin
--          dato con p_sin_razon; un PWA viejo (los 8 parámetros por nombre, como PostgREST) con
--          null las dos conserva el 1 y 1 de la fila si es del mismo producto y si no queda sin
--          dato; p_sin_razon false sin razón y p_sin_razon true con razón se rechazan. Queda una
--          sola firma, sin anon.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-equivalencia-uno-a-uno-1786.sql

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_enc    uuid;
  v_fallas text[] := '{}';
  v_notas  text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'eq-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'EQ ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;
  CREATE FUNCTION pg_temp.producto(p_nombre text) RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO public.productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, costo_con_iva, sucursal_id,
                                  compra_unidades_factura, compra_unidades_stock, compra_etiqueta)
    VALUES ('EQ ' || p_nombre || ' ' || gen_random_uuid(), 1000, 0, 10, 10, 10, 10, 1, 1, 12, 'caja') RETURNING id;
  $f$;
  -- «f:s:etiqueta» de una equivalencia, por descripción
  CREATE FUNCTION pg_temp.razon(p_prov bigint, p_desc text) RETURNS text LANGUAGE sql AS $f$
    SELECT format('%s:%s:%s', unidades_factura, unidades_stock, etiqueta)
      FROM public.producto_equivalencias_proveedor
     WHERE proveedor_id = p_prov AND descripcion_normalizada = public.normalizar_descripcion_proveedor(p_desc);
  $f$;
  CREATE FUNCTION pg_temp.escanear(p_prov bigint, p_lin jsonb) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM public.registrar_equivalencias_proveedor(p_prov, jsonb_build_array(p_lin));
  END $f$;

  -- ---------------------------------------------------------------- datos ---
  v_adm := pg_temp.u('admin', 1);
  v_enc := pg_temp.u('encargado', 1);

  -- -------------------------------------------------------------------- CHK -
  BEGIN
    DECLARE
      v_p    bigint := pg_temp.producto('CHK');
      v_prov bigint;
    BEGIN
      INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('EQ prov ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
      INSERT INTO public.producto_equivalencias_proveedor (sucursal_id, proveedor_id, producto_id, descripcion_normalizada,
             descripcion_original, unidades_factura, unidades_stock, veces_usada, ultimo_uso)
      VALUES (1, v_prov, v_p, 'chk uno', 'chk uno', 1, 1, 0, now()),
             (1, v_prov, v_p, 'chk nada', 'chk nada', NULL, NULL, 0, now()),
             (1, v_prov, v_p, 'chk caja', 'chk caja', 1, 12, 0, now());
      BEGIN
        INSERT INTO public.producto_equivalencias_proveedor (sucursal_id, proveedor_id, producto_id, descripcion_normalizada,
               descripcion_original, unidades_factura, unidades_stock, veces_usada, ultimo_uso)
        VALUES (1, v_prov, v_p, 'chk cuatro', 'chk cuatro', 4, 4, 0, now());
        v_fallas := v_fallas || 'CHK · 4 y 4 no es una razón y el CHECK tenía que frenarla (1:1 es 1 y 1)'::text;
      EXCEPTION WHEN check_violation THEN NULL;
      END;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('CHK · ' || SQLERRM);
  END;

  -- -------------------------------------------------------------------- ESC -
  BEGIN
    DECLARE
      v_p    bigint := pg_temp.producto('ESC');
      v_q    bigint := pg_temp.producto('ESC otro');
      v_prov bigint;
      v_t    text;
    BEGIN
      INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('EQ prov ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
      PERFORM pg_temp.como(v_enc, 1);
      -- el front nuevo: 1 y 1, con un rótulo que no va
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc uno',
                'unidades_factura', 1, 'unidades_stock', 1, 'etiqueta', 'unidad'));
      -- un front de la 590 que confirmó 1:1: null las dos
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc null',
                'unidades_factura', NULL, 'unidades_stock', NULL, 'etiqueta', NULL));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc cuatro',
                'unidades_factura', 4, 'unidades_stock', 4, 'etiqueta', 'pack'));
      -- el escaneo sin razón confirmada: sin dato
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc sin'));
      -- la clave vieja
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc bulto uno', 'unidades_por_bulto', 1));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc bulto doce', 'unidades_por_bulto', 12));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc bulto null', 'unidades_por_bulto', NULL));
      v_t := concat_ws(', ', pg_temp.razon(v_prov, 'Esc uno'), pg_temp.razon(v_prov, 'Esc null'), pg_temp.razon(v_prov, 'Esc cuatro'),
                       pg_temp.razon(v_prov, 'Esc sin'), pg_temp.razon(v_prov, 'Esc bulto uno'), pg_temp.razon(v_prov, 'Esc bulto doce'),
                       pg_temp.razon(v_prov, 'Esc bulto null'));
      IF v_t IS DISTINCT FROM '1:1:, 1:1:, 1:1:, ::, 1:1:, 1:12:, ::' THEN
        v_fallas := v_fallas || format('ESC · el alta tenía que dar 1:1 (tres formas), sin dato, 1:1 y 1:12 de la clave vieja y sin dato: %s', v_t);
      END IF;

      -- sobre lo que ya está: sin claves y con la clave vieja en null, el 1:1 queda
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc uno'));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc null', 'unidades_por_bulto', NULL));
      -- confirmar 1:12 y después 1:1 pisa (con el rótulo de la caja fuera)
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc sin',
                'unidades_factura', 1, 'unidades_stock', 12, 'etiqueta', 'caja'));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc bulto doce',
                'unidades_factura', 1, 'unidades_stock', 1));
      -- otro producto, sin claves: sin dato
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_q, 'descripcion', 'Esc cuatro'));
      v_t := concat_ws(', ', pg_temp.razon(v_prov, 'Esc uno'), pg_temp.razon(v_prov, 'Esc null'), pg_temp.razon(v_prov, 'Esc sin'),
                       pg_temp.razon(v_prov, 'Esc bulto doce'), pg_temp.razon(v_prov, 'Esc cuatro'));
      IF v_t IS DISTINCT FROM '1:1:, 1:1:, 1:12:caja, 1:1:, ::' THEN
        v_fallas := v_fallas || format('ESC · sobre lo guardado tenía que dar 1:1, 1:1, 1:12:caja, 1:1 y sin dato al cambiar de producto: %s', v_t);
      END IF;

      -- Hallazgos 2 y 4 de la revisión: una sola clave en null no dice 1:1 (ni en una fila nueva ni
      -- sobre una 1:12), y un rótulo sin razón no va a una fila 1:1 ni sin dato (sí a una 1:12).
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc una clave', 'unidades_factura', NULL));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc sin', 'unidades_stock', NULL));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc uno', 'etiqueta', 'pack'));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_q, 'descripcion', 'Esc cuatro', 'etiqueta', 'pack'));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc sin', 'etiqueta', 'bulto'));
      v_t := concat_ws(', ', pg_temp.razon(v_prov, 'Esc una clave'), pg_temp.razon(v_prov, 'Esc sin'),
                       pg_temp.razon(v_prov, 'Esc uno'), pg_temp.razon(v_prov, 'Esc cuatro'));
      IF v_t IS DISTINCT FROM '::, 1:12:bulto, 1:1:, ::' THEN
        v_fallas := v_fallas || format('ESC · una clave sola y el rótulo sin razón tenían que dar sin dato, 1:12:bulto, 1:1 y sin dato: %s', v_t);
      END IF;

      -- El camino de dos filas: el código está en una y la descripción en otra; el 1:1 va a las dos.
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'codigo_proveedor', 'EQ-C2', 'descripcion', 'Esc dos A',
                'unidades_factura', 1, 'unidades_stock', 12));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'descripcion', 'Esc dos B',
                'unidades_factura', 1, 'unidades_stock', 6));
      PERFORM pg_temp.escanear(v_prov, jsonb_build_object('producto_id', v_p, 'codigo_proveedor', 'EQ-C2', 'descripcion', 'Esc dos B',
                'unidades_factura', NULL, 'unidades_stock', NULL));
      v_t := concat_ws(', ', pg_temp.razon(v_prov, 'Esc dos A'), pg_temp.razon(v_prov, 'Esc dos B'));
      IF v_t IS DISTINCT FROM '1:1:, 1:1:' THEN
        v_fallas := v_fallas || format('ESC · con el código en una fila y la descripción en otra, el 1:1 tenía que ir a las dos: %s', v_t);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('ESC · ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- CAND -
  BEGIN
    DECLARE
      v_p    bigint := pg_temp.producto('CAND');
      v_prov bigint;
      v_j    jsonb;
    BEGIN
      INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('EQ prov ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
      INSERT INTO public.producto_equivalencias_proveedor (sucursal_id, proveedor_id, producto_id, descripcion_normalizada,
             descripcion_original, unidades_factura, unidades_stock, veces_usada, ultimo_uso)
      VALUES (1, v_prov, v_p, 'cand uno', 'cand uno', 1, 1, 0, now()),
             (1, v_prov, v_p, 'cand nada', 'cand nada', NULL, NULL, 0, now()),
             (1, v_prov, v_p, 'cand caja', 'cand caja', 1, 12, 0, now()),
             (1, v_prov, v_p, 'cand docena', 'cand docena', 12, 1, 0, now());
      PERFORM pg_temp.como(v_enc, 1);
      v_j := public.candidatos_escaneo(v_prov);
      IF (SELECT string_agg(format('%s/%s/%s', e->>'unidades_factura', e->>'unidades_stock', e->>'unidades_por_bulto'), ',')
            FROM jsonb_array_elements(v_j->'equivalencias') e) IS DISTINCT FROM '1/1/,//,1/12/12,12/1/' THEN
        v_fallas := v_fallas || format('CAND · candidatos_escaneo tenía que dar 1/1 (sin unidades_por_bulto), sin dato, 1:12 y 12:1: %s', v_j->'equivalencias');
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('CAND · ' || SQLERRM);
  END;

  -- -------------------------------------------------------------------- GUA -
  BEGIN
    DECLARE
      v_p    bigint := pg_temp.producto('GUA');
      v_q    bigint := pg_temp.producto('GUA otro');
      v_prov bigint;
      v_j    jsonb;
      v_a    bigint; v_b bigint;
      v_t    text;
    BEGIN
      INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('EQ prov ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
      PERFORM pg_temp.como(v_enc, 1);
      -- el front nuevo: 1 y 1, y 3 y 3 con rótulo
      v_j := public.guardar_equivalencia_proveedor(NULL, v_prov, v_p, NULL, 'Gua uno', 1, 1, NULL, false);
      v_a := (v_j->>'id')::bigint;
      v_j := public.guardar_equivalencia_proveedor(NULL, v_prov, v_p, NULL, 'Gua tres', 3, 3, 'pack', false);
      v_b := (v_j->>'id')::bigint;
      v_t := concat_ws(', ', pg_temp.razon(v_prov, 'Gua uno'), pg_temp.razon(v_prov, 'Gua tres'));
      IF v_a IS NULL OR v_b IS NULL OR v_t IS DISTINCT FROM '1:1:, 1:1:' THEN
        v_fallas := v_fallas || format('GUA · el front nuevo tenía que guardar 1 y 1 (y 3 y 3 como 1 y 1, sin rótulo): %s / %s', v_j, v_t);
      END IF;

      -- un PWA viejo: los 8 parámetros por nombre, como los manda PostgREST, con null las dos
      v_j := public.guardar_equivalencia_proveedor(p_id => v_a, p_proveedor_id => v_prov, p_producto_id => v_p,
               p_codigo => NULL, p_descripcion => 'Gua uno corregida', p_unidades_factura => NULL,
               p_unidades_stock => NULL, p_etiqueta => NULL);
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR pg_temp.razon(v_prov, 'Gua uno corregida') IS DISTINCT FROM '1:1:' THEN
        v_fallas := v_fallas || format('GUA · un PWA viejo no tenía que convertir en sin dato el 1:1 de la fila: %s / %s', v_j, pg_temp.razon(v_prov, 'Gua uno corregida'));
      END IF;
      v_j := public.guardar_equivalencia_proveedor(p_id => v_b, p_proveedor_id => v_prov, p_producto_id => v_q,
               p_codigo => NULL, p_descripcion => 'Gua tres', p_unidades_factura => NULL,
               p_unidades_stock => NULL, p_etiqueta => NULL);
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR pg_temp.razon(v_prov, 'Gua tres') IS DISTINCT FROM '::' THEN
        v_fallas := v_fallas || format('GUA · un PWA viejo que cambia el producto tenía que dejar sin dato: %s / %s', v_j, pg_temp.razon(v_prov, 'Gua tres'));
      END IF;
      v_j := public.guardar_equivalencia_proveedor(p_id => NULL, p_proveedor_id => v_prov, p_producto_id => v_p,
               p_codigo => NULL, p_descripcion => 'Gua alta vieja', p_unidades_factura => NULL,
               p_unidades_stock => NULL, p_etiqueta => NULL);
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR pg_temp.razon(v_prov, 'Gua alta vieja') IS DISTINCT FROM '::' THEN
        v_fallas := v_fallas || format('GUA · un alta de un PWA viejo sin razón tenía que quedar sin dato: %s', v_j);
      END IF;

      -- el front nuevo: de 1:1 a sin dato
      v_j := public.guardar_equivalencia_proveedor(v_a, v_prov, v_p, NULL, 'Gua uno corregida', NULL, NULL, NULL, true);
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR pg_temp.razon(v_prov, 'Gua uno corregida') IS DISTINCT FROM '::' THEN
        v_fallas := v_fallas || format('GUA · con p_sin_razon tenía que quedar sin dato: %s / %s', v_j, pg_temp.razon(v_prov, 'Gua uno corregida'));
      END IF;
      -- lo que no cierra
      v_j := public.guardar_equivalencia_proveedor(v_a, v_prov, v_p, NULL, 'Gua uno corregida', NULL, NULL, NULL, false);
      IF COALESCE((v_j->>'success')::boolean, true) THEN
        v_fallas := v_fallas || format('GUA · p_sin_razon false sin razón tenía que rechazarse: %s', v_j);
      END IF;
      v_j := public.guardar_equivalencia_proveedor(v_a, v_prov, v_p, NULL, 'Gua uno corregida', 1, 12, NULL, true);
      IF COALESCE((v_j->>'success')::boolean, true) THEN
        v_fallas := v_fallas || format('GUA · p_sin_razon true con razón tenía que rechazarse: %s', v_j);
      END IF;

      IF (SELECT count(*) FROM pg_proc WHERE proname = 'guardar_equivalencia_proveedor' AND pronamespace = 'public'::regnamespace) <> 1
         OR has_function_privilege('anon', 'public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text,boolean)', 'EXECUTE')
         OR NOT has_function_privilege('authenticated', 'public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text,boolean)', 'EXECUTE') THEN
        v_fallas := v_fallas || 'GUA · tenía que quedar una sola guardar_equivalencia_proveedor, de authenticated y sin anon'::text;
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('GUA · ' || SQLERRM);
  END;

  RAISE EXCEPTION USING ERRCODE = 'ZZ001';
 EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
 END;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format(E'ENSAYO FALLÓ (%s fallas, todo revertido):\n- %s\nnotas:\n  %s',
      cardinality(v_fallas), array_to_string(v_fallas, E'\n- '), array_to_string(v_notas, E'\n  '));
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format(E'ENSAYO OK (todo revertido) · CHK ESC CAND GUA\nnotas:\n  %s',
    array_to_string(v_notas, E'\n  '));
END
$ensayo$;
