-- Ensayo de la unidad de compra distinta de la de stock (#1775, paquetes 1 y 2).
-- Migraciones: 590_unidad_de_compra y 591_unidad_de_compra_producto.
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro (salvo
-- valores de secuencia). Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista. Sin las
-- migraciones fallan todos los bloques menos REG (regresión, pasa igual).
--
--   ESP  · los casos de src/utils/unidadCompra.espejo.json (copiados abajo entre las marcas; el
--          test del espejo compara la copia) dan, por _compra_convertir_renglones, la misma
--          cantidad de stock y el mismo costo que convertirRenglonFactura.
--   ALTA · 100 cajas de 12 a $ 1.000 entran como 1.200 u. a 83,333333 con el papel guardado, y
--          el promedio queda en 83,3333 (antes: rechazada, 1.200 × 83,33 = 99.996). Al revés,
--          24 u. a 83,33 con stock en cajas de 12 entran como 2 cajas a 999,96. 13 u. en cajas
--          de 12, y una cantidad de stock que no es la del papel, se rechazan con su motivo.
--   D3   · 1.000 cajas de 9.999 a $ 50: en unidades de stock dan $ 5 más que el papel, y se
--          rechaza por pasar $ 0,50. Los CHECK de compra_items frenan un UPDATE que rompe la
--          cantidad del papel.
--   EDI  · la edición de una compra con renglones convertidos mandada por un PWA viejo (sin la
--          clave unidades_factura) se rechaza y la compra queda igual; la del front nuevo
--          conserva el papel.
--   NC   · una nota de crédito de 2 cajas desde el renglón (compra_item_id + cantidad_factura)
--          devuelve 24 u. y guarda la medida; 2 cajas con 25 u. se rechazan; un PWA viejo
--          (sólo unidades de stock) entra como antes, sin papel.
--   CLON · cambiar el proveedor de una compra con renglones convertidos copia el papel.
--   EQ   · las equivalencias: la razón nueva, la clave vieja (unidades_por_bulto = 1:N),
--          candidatos_escaneo con las dos, guardar/eliminar de admin y encargado, y un
--          encargado desactivado o un preventista no escriben.
--   PROD · productos.compra_unidades_factura/stock/etiqueta: authenticated las lee y el CHECK
--          rechaza 6:6.
--   REG  · una compra 1:1 y su edición por un PWA viejo siguen igual.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-unidad-compra-1775.sql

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
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'uc-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'UC ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;
  CREATE FUNCTION pg_temp.limpiar() RETURNS void LANGUAGE sql AS $f$
    SELECT set_config('app.stock_origen', '', true), set_config('app.stock_ref_tipo', '', true),
           set_config('app.stock_ref_id', '', true), set_config('app.stock_user_id', '', true),
           set_config('app.stock_pedido_item_id', '', true);
  $f$;
  CREATE FUNCTION pg_temp.producto(p_nombre text, p_stock int, p_cpp numeric) RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO public.productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, costo_con_iva, sucursal_id)
    VALUES ('UC ' || p_nombre || ' ' || gen_random_uuid(), 1000, p_stock, p_cpp, p_cpp, p_cpp, p_cpp, 1) RETURNING id;
  $f$;
  -- un renglón en la unidad de la factura, como lo manda el front nuevo: el subtotal es el del
  -- papel, la cantidad la de stock y el costo el que el front muestra al centavo (el server lo pisa)
  CREATE FUNCTION pg_temp.papel(p_prod bigint, p_cf int, p_pf numeric, p_f int, p_s int, p_cant int DEFAULT NULL)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', COALESCE(p_cant, p_cf * p_s / p_f),
             'costo_unitario', round(p_pf * p_f / p_s, 2), 'subtotal', round(p_cf * p_pf, 2),
             'bonificacion', 0, 'porcentaje_iva', 0, 'impuestos_internos', 0,
             'cantidad_factura', p_cf, 'precio_factura', p_pf, 'unidades_factura', p_f, 'unidades_stock', p_s,
             'etiqueta_factura', 'caja');
  $f$;
  CREATE FUNCTION pg_temp.comun(p_prod bigint, p_cant int, p_costo numeric) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'costo_unitario', p_costo,
             'subtotal', round(p_cant * p_costo, 2), 'bonificacion', 0, 'porcentaje_iva', 0, 'impuestos_internos', 0);
  $f$;
  CREATE FUNCTION pg_temp.alta(p_adm uuid, p_lin jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; v_tot numeric := (SELECT sum((e->>'subtotal')::numeric) FROM jsonb_array_elements(p_lin) e);
  BEGIN
    PERFORM pg_temp.como(p_adm, 1);
    v := public.registrar_compra_completa(
      NULL, 'UC', 'UC-' || left(gen_random_uuid()::text, 8), public._tablero_hoy(),
      v_tot, 0, 0, v_tot, 'efectivo', 'uc', p_adm, p_lin, 'ZZ', p_impuestos_internos => 0, p_cargos => '[]'::jsonb,
      p_bonificaciones => 0);
    PERFORM pg_temp.limpiar();
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.compra(p_adm uuid, p_lin jsonb) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v jsonb := pg_temp.alta(p_adm, p_lin);
  BEGIN
    IF NOT COALESCE((v->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'la compra no se registró: %', v;
    END IF;
    RETURN (v->>'compra_id')::bigint;
  END $f$;
  CREATE FUNCTION pg_temp.editar(p_adm uuid, p_c bigint, p_lin jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; v_tot numeric := (SELECT sum((e->>'subtotal')::numeric) FROM jsonb_array_elements(p_lin) e);
  BEGIN
    PERFORM pg_temp.como(p_adm, 1);
    v := public.actualizar_compra_items(
      p_c, p_lin, v_tot, 0, v_tot, p_adm, p_cargos => '[]'::jsonb, p_ii_declarado => '{}'::jsonb,
      p_renglones_vistos => (SELECT COALESCE(array_agg(id), '{}') FROM public.compra_items WHERE compra_id = p_c));
    PERFORM pg_temp.limpiar();
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.nc(p_adm uuid, p_c bigint, p_items jsonb, p_sub numeric) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    PERFORM pg_temp.como(p_adm, 1);
    v := public.registrar_nota_credito(p_c, 'UC-' || left(gen_random_uuid()::text, 8), 'devolución uc',
           p_sub, 0, p_sub, p_adm, p_items, NULL);
    PERFORM pg_temp.limpiar();
    RETURN v;
  END $f$;

  -- ---------------------------------------------------------------- datos ---
  v_adm := pg_temp.u('admin', 1);
  v_enc := pg_temp.u('encargado', 1);

  -- -------------------------------------------------------------------- ESP -
  BEGIN
    DECLARE r record; v jsonb;
    BEGIN
      FOR r IN SELECT * FROM (VALUES
        -- espejo:desde
        (100, 1000, 1, 12, 1200, 83.333333),
        (24, 83.33, 12, 1, 2, 999.96),
        (13, 83.33, 12, 1, NULL, NULL),
        (5, 10.5, 6, 6, 5, 10.5),
        (4, 7.5, 2, 3, 6, 5),
        (3, 7.5, 2, 3, NULL, NULL),
        (9999, 1234.5678, 1, 7, 69993, 176.366829),
        (10, 1000, 1, 3, 30, 333.333333),
        (7, 0.0001, 3, 9999, NULL, NULL),
        (10, 4, 1, 1000, 10000, 0.004),
        (2, 0, 1, 24, 48, 0),
        (30, 99.99, 6, 4, 20, 149.985)
        -- espejo:hasta
      ) AS t(cf, pf, f, s, cant, costo) LOOP
        v := public._compra_convertir_renglones(jsonb_build_array(jsonb_build_object(
               'producto_id', 0, 'cantidad_factura', r.cf, 'precio_factura', r.pf,
               'unidades_factura', r.f, 'unidades_stock', r.s)), 1);
        IF r.cant IS NULL THEN
          IF v->>'error' IS NULL OR (v->>'error' NOT LIKE '%no dan unidades enteras%' AND v->>'error' NOT LIKE '%menos de $ 0,0001%') THEN
            v_fallas := v_fallas || format('ESP · %s:%s, %s de la factura a %s tenían que rechazarse con su motivo: %s', r.f, r.s, r.cf, r.pf, v);
          END IF;
        ELSIF v->>'error' IS NOT NULL
              OR (v->'items'->0->>'cantidad')::numeric IS DISTINCT FROM r.cant::numeric
              OR (v->'items'->0->>'costo_unitario')::numeric IS DISTINCT FROM r.costo::numeric THEN
          v_fallas := v_fallas || format('ESP · %s de %s:%s a %s tenían que dar %s a %s: %s', r.cf, r.f, r.s, r.pf, r.cant, r.costo, v);
        END IF;
      END LOOP;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('ESP · ' || SQLERRM);
  END;

  -- ------------------------------------------------------------- ALTA y D3 -
  BEGIN
    DECLARE
      v_p  bigint := pg_temp.producto('ALTA', 0, 0);
      v_q  bigint := pg_temp.producto('CAJAS', 0, 0);
      v_c  bigint; v_j jsonb; r record;
    BEGIN
      v_c := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.papel(v_p, 100, 1000, 1, 12)));
      SELECT ci.cantidad, ci.costo_unitario, ci.subtotal, ci.cantidad_factura, ci.precio_factura,
             ci.unidades_factura, ci.unidades_stock, ci.etiqueta_factura, pr.stock, round(pr.costo_promedio, 4) AS cpp
        INTO r FROM public.compra_items ci JOIN public.productos pr ON pr.id = ci.producto_id
       WHERE ci.compra_id = v_c;
      IF (r.cantidad, r.costo_unitario, r.subtotal, r.cantidad_factura, r.precio_factura, r.unidades_factura,
          r.unidades_stock, r.etiqueta_factura, r.stock, r.cpp)
         IS DISTINCT FROM (1200, 83.333333::numeric, 100000::numeric, 100, 1000::numeric, 1, 12, 'caja'::text, 1200, 83.3333::numeric) THEN
        v_fallas := v_fallas || format('ALTA · 100 cajas de 12 a 1.000 tenían que quedar 1.200 u. a 83,333333 con el papel y el promedio en 83,3333: %s', r);
      END IF;

      v_c := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.papel(v_q, 24, 83.33, 12, 1)));
      SELECT ci.cantidad, ci.costo_unitario, ci.subtotal, pr.stock INTO r
        FROM public.compra_items ci JOIN public.productos pr ON pr.id = ci.producto_id WHERE ci.compra_id = v_c;
      IF (r.cantidad, r.costo_unitario, r.subtotal, r.stock) IS DISTINCT FROM (2, 999.96::numeric, 1999.92::numeric, 2) THEN
        v_fallas := v_fallas || format('ALTA · 24 u. a 83,33 con stock en cajas de 12 tenían que quedar 2 cajas a 999,96: %s', r);
      END IF;

      v_j := pg_temp.alta(v_adm, jsonb_build_array(pg_temp.papel(v_q, 13, 83.33, 12, 1, 1)));
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%no dan unidades enteras%' THEN
        v_fallas := v_fallas || format('ALTA · 13 u. en cajas de 12 tenían que rechazarse con su motivo: %s', v_j);
      END IF;
      v_j := pg_temp.alta(v_adm, jsonb_build_array(pg_temp.papel(v_p, 100, 1000, 1, 12, 1000)));
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%factura convertida da 1200%' THEN
        v_fallas := v_fallas || format('ALTA · 1.000 u. por 100 cajas de 12 tenían que rechazarse (la factura da 1.200): %s', v_j);
      END IF;

      -- un pack de 1.000 a $ 4 son $ 0,004 por unidad: entra (el rango mira el precio del papel)
      v_c := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.papel(v_q, 10, 4, 1, 1000)));
      IF (SELECT (cantidad, costo_unitario) FROM public.compra_items WHERE compra_id = v_c) IS DISTINCT FROM (10000, 0.004::numeric) THEN
        v_fallas := v_fallas || 'ALTA · 10 packs de 1.000 a $ 4 tenían que entrar como 10.000 u. a 0,004'::text;
      END IF;
      -- precio de la factura 0 sin bonificación del 100 %: CMP-5, aunque el front mande costo
      v_j := pg_temp.alta(v_adm, jsonb_build_array(pg_temp.papel(v_q, 2, 0, 1, 12) || jsonb_build_object('costo_unitario', 1)));
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%el costo es 0%' THEN
        v_fallas := v_fallas || format('ALTA · un renglón a precio 0 sin bonificación del 100 %% tenía que rechazarse: %s', v_j);
      END IF;
      -- un renglón 1:1 con sólo el rótulo entra (el rótulo no se guarda)
      v_c := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.comun(v_q, 3, 10) || jsonb_build_object('etiqueta_factura', 'unidad', 'unidades_factura', NULL)));
      IF (SELECT (cantidad, etiqueta_factura) FROM public.compra_items WHERE compra_id = v_c) IS DISTINCT FROM (3, NULL::text) THEN
        v_fallas := v_fallas || 'ALTA · un renglón 1:1 con sólo el rótulo tenía que entrar sin guardarlo'::text;
      END IF;

      -- D3: 1.000 cajas de 9.999 a $ 50 son 9.999.000 u. a 0,005001: $ 50.005 contra $ 50.000
      v_j := pg_temp.alta(v_adm, jsonb_build_array(pg_temp.papel(v_p, 1000, 50, 1, 9999)));
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%más de $ 0,50%' THEN
        v_fallas := v_fallas || format('D3 · un renglón que en unidades de stock da $ 5 más que el papel tenía que rechazarse: %s', v_j);
      END IF;

      BEGIN
        UPDATE public.compra_items SET cantidad = cantidad + 1 WHERE producto_id = v_q AND cantidad_factura IS NOT NULL;
        v_fallas := v_fallas || 'D3 · el CHECK tenía que frenar una cantidad de stock que no es la del papel'::text;
      EXCEPTION WHEN check_violation THEN NULL;
      END;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('ALTA · ' || SQLERRM);
  END;

  -- -------------------------------------------------------------- EDI y NC -
  BEGIN
    DECLARE
      v_p  bigint := pg_temp.producto('EDI', 0, 0);
      v_c  bigint; v_j jsonb; v_lin jsonb; v_ci bigint; r record; v_viejo jsonb;
    BEGIN
      v_lin := jsonb_build_array(pg_temp.papel(v_p, 100, 1000, 1, 12));
      v_c := pg_temp.compra(v_adm, v_lin);

      -- el PWA viejo: el mismo renglón sin las claves del papel (1.200 u. a 83,33 no cierra, y
      -- aunque cerrara la edición lo recrearía 1:1)
      v_viejo := jsonb_build_array(pg_temp.comun(v_p, 1200, 83.333333) || jsonb_build_object('subtotal', 100000));
      v_j := pg_temp.editar(v_adm, v_c, v_viejo);
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE 'Actualizá la aplicación%' THEN
        v_fallas := v_fallas || format('EDI · la edición de un PWA viejo sobre renglones convertidos tenía que pedir actualizar: %s', v_j);
      END IF;
      v_j := pg_temp.editar(v_adm, v_c, v_lin);
      SELECT ci.cantidad, ci.costo_unitario, ci.cantidad_factura, ci.unidades_stock INTO r
        FROM public.compra_items ci WHERE ci.compra_id = v_c;
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR (r.cantidad, r.costo_unitario, r.cantidad_factura, r.unidades_stock) IS DISTINCT FROM (1200, 83.333333::numeric, 100, 12) THEN
        v_fallas := v_fallas || format('EDI · la edición del front nuevo tenía que conservar el papel: %s / %s', v_j, r);
      END IF;

      v_ci := (SELECT id FROM public.compra_items WHERE compra_id = v_c);
      -- 2 cajas con 25 u.: no
      v_j := pg_temp.nc(v_adm, v_c, jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 25,
               'cantidad_factura', 2, 'compra_item_id', v_ci, 'subtotal', 2083.33)), 2083.33);
      IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%la factura convertida da 24%' THEN
        v_fallas := v_fallas || format('NC · 2 cajas con 25 u. tenían que rechazarse: %s', v_j);
      END IF;
      -- 2 cajas = 24 u.
      v_j := pg_temp.nc(v_adm, v_c, jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 24,
               'cantidad_factura', 2, 'compra_item_id', v_ci, 'subtotal', 2000)), 2000);
      SELECT nci.cantidad, nci.cantidad_factura, nci.unidades_factura, nci.unidades_stock, nci.compra_item_id, pr.stock INTO r
        FROM public.nota_credito_items nci JOIN public.productos pr ON pr.id = nci.producto_id
       WHERE nci.nota_credito_id = (v_j->>'nota_credito_id')::bigint;
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR (r.cantidad, r.cantidad_factura, r.unidades_factura, r.unidades_stock, r.compra_item_id, r.stock)
            IS DISTINCT FROM (24, 2, 1, 12, v_ci, 1176) THEN
        v_fallas := v_fallas || format('NC · 2 cajas desde el renglón tenían que devolver 24 u. y guardar la medida: %s / %s', v_j, r);
      END IF;
      -- desde un renglón no se acredita más de lo que trajo: otra compra con el producto en dos
      -- renglones (2 cajas de 12 y 100 sueltas) y una nota de 10 cajas desde el de las cajas
      DECLARE v_c2 bigint; v_a bigint;
      BEGIN
        v_c2 := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.papel(v_p, 2, 1000, 1, 12), pg_temp.comun(v_p, 100, 83.33)));
        v_a := (SELECT id FROM public.compra_items WHERE compra_id = v_c2 AND cantidad_factura IS NOT NULL);
        v_j := pg_temp.nc(v_adm, v_c2, jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 120,
                 'cantidad_factura', 10, 'compra_item_id', v_a, 'subtotal', 9999.6)), 9999.6);
        IF COALESCE((v_j->>'success')::boolean, true) OR v_j->>'error' NOT LIKE '%más de lo que trajo el renglón%' THEN
          v_fallas := v_fallas || format('NC · 10 cajas desde un renglón de 2 tenían que rechazarse: %s', v_j);
        END IF;
      END;
      -- un PWA viejo: 12 u. de stock, sin papel
      v_j := pg_temp.nc(v_adm, v_c, jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 12, 'subtotal', 1000)), 1000);
      SELECT nci.cantidad, nci.cantidad_factura, nci.compra_item_id INTO r
        FROM public.nota_credito_items nci WHERE nci.nota_credito_id = (v_j->>'nota_credito_id')::bigint;
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR (r.cantidad, r.cantidad_factura, r.compra_item_id) IS DISTINCT FROM (12, NULL::int, NULL::bigint) THEN
        v_fallas := v_fallas || format('NC · la nota de un PWA viejo tenía que entrar en unidades de stock: %s / %s', v_j, r);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('EDI/NC · ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- CLON -
  BEGIN
    DECLARE
      v_p  bigint := pg_temp.producto('CLON', 0, 0);
      v_c  bigint; v_j jsonb; r record;
    BEGIN
      v_c := pg_temp.compra(v_adm, jsonb_build_array(pg_temp.papel(v_p, 10, 1000, 1, 3)));
      PERFORM pg_temp.como(v_adm, 1);
      v_j := public.cambiar_proveedor_compra(v_c, v_adm, NULL, 'UC otro proveedor', 'ensayo uc');
      PERFORM pg_temp.limpiar();
      SELECT ci.cantidad, ci.costo_unitario, ci.cantidad_factura, ci.precio_factura, ci.unidades_factura,
             ci.unidades_stock, ci.etiqueta_factura INTO r
        FROM public.compra_items ci WHERE ci.compra_id = (v_j->>'nueva_compra_id')::bigint;
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR (r.cantidad, r.costo_unitario, r.cantidad_factura, r.precio_factura, r.unidades_factura, r.unidades_stock, r.etiqueta_factura)
            IS DISTINCT FROM (30, 333.333333::numeric, 10, 1000::numeric, 1, 3, 'caja'::text) THEN
        v_fallas := v_fallas || format('CLON · el clon tenía que copiar el papel: %s / %s', v_j, r);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('CLON · ' || SQLERRM);
  END;

  -- --------------------------------------------------------------------- EQ -
  BEGIN
    DECLARE
      v_p    bigint := pg_temp.producto('EQ', 0, 0);
      v_prov bigint;
      v_prev uuid := pg_temp.u('preventista', 1);
      v_j    jsonb; v_id bigint; r record;
    BEGIN
      INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('UC prov ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
      PERFORM pg_temp.como(v_adm, 1);
      v_j := public.registrar_equivalencias_proveedor(v_prov, jsonb_build_array(
               jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca 2L x6', 'unidades_factura', 1, 'unidades_stock', 6),
               jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca 2L bulto viejo', 'unidades_por_bulto', 12),
               jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca suelta', 'unidades_por_bulto', 2.5)));
      SELECT string_agg(format('%s=%s:%s', descripcion_original, unidades_factura, unidades_stock), ', ' ORDER BY id) AS t INTO r
        FROM public.producto_equivalencias_proveedor WHERE proveedor_id = v_prov;
      IF r.t IS DISTINCT FROM 'Coca 2L x6=1:6, Coca 2L bulto viejo=1:12, Coca suelta=:' THEN
        v_fallas := v_fallas || format('EQ · el escaneo tenía que guardar 1:6, 1:12 (la clave vieja) y la decimal sin razón: %s / %s', v_j, r.t);
      END IF;
      -- el rótulo puesto a mano sobrevive al escaneo que confirma la misma razón, y un bundle
      -- viejo que confirma «1:1» (lo único que sabe mostrar de un 12:1) no la borra
      UPDATE public.producto_equivalencias_proveedor SET etiqueta = 'caja'
       WHERE proveedor_id = v_prov AND descripcion_original = 'Coca 2L x6';
      INSERT INTO public.producto_equivalencias_proveedor (sucursal_id, proveedor_id, producto_id, descripcion_normalizada,
             descripcion_original, unidades_factura, unidades_stock, etiqueta, veces_usada, ultimo_uso)
      VALUES (1, v_prov, v_p, public.normalizar_descripcion_proveedor('Coca 2L unidades'), 'Coca 2L unidades', 12, 1, 'unidad', 1, now());
      PERFORM public.registrar_equivalencias_proveedor(v_prov, jsonb_build_array(
                jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca 2L x6', 'unidades_factura', 1, 'unidades_stock', 6),
                jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca 2L unidades', 'unidades_por_bulto', NULL)));
      SELECT string_agg(format('%s=%s:%s:%s', descripcion_original, unidades_factura, unidades_stock, etiqueta), ', ' ORDER BY id) AS t INTO r
        FROM public.producto_equivalencias_proveedor WHERE proveedor_id = v_prov AND descripcion_original IN ('Coca 2L x6', 'Coca 2L unidades');
      IF r.t IS DISTINCT FROM 'Coca 2L x6=1:6:caja, Coca 2L unidades=12:1:unidad' THEN
        v_fallas := v_fallas || format('EQ · el rótulo y la razón 12:1 tenían que sobrevivir al escaneo: %s', r.t);
      END IF;
      DELETE FROM public.producto_equivalencias_proveedor WHERE proveedor_id = v_prov AND descripcion_original = 'Coca 2L unidades';
      v_j := public.candidatos_escaneo(v_prov);
      IF (SELECT string_agg(format('%s/%s/%s', e->>'unidades_factura', e->>'unidades_stock', e->>'unidades_por_bulto'), ',')
            FROM jsonb_array_elements(v_j->'equivalencias') e) IS DISTINCT FROM '1/6/6,1/12/12,//' THEN
        v_fallas := v_fallas || format('EQ · candidatos_escaneo tenía que dar la razón y unidades_por_bulto para el bundle viejo: %s', v_j->'equivalencias');
      END IF;

      PERFORM pg_temp.como(v_enc, 1);
      v_j := public.guardar_equivalencia_proveedor(NULL, v_prov, v_p, 'abc 12', 'Coca unidad', 12, 1, 'unidad');
      v_id := (v_j->>'id')::bigint;
      SELECT codigo_proveedor, unidades_factura, unidades_stock, etiqueta INTO r
        FROM public.producto_equivalencias_proveedor WHERE id = v_id;
      IF NOT COALESCE((v_j->>'success')::boolean, false) OR (r.codigo_proveedor, r.unidades_factura, r.unidades_stock, r.etiqueta)
           IS DISTINCT FROM ('ABC12'::text, 12, 1, 'unidad'::text) THEN
        v_fallas := v_fallas || format('EQ · el encargado tenía que dar de alta 12:1: %s / %s', v_j, r);
      END IF;
      v_j := public.guardar_equivalencia_proveedor(NULL, v_prov, v_p, NULL, 'coca  2l x6', 1, 6, NULL);
      IF COALESCE((v_j->>'success')::boolean, true) THEN
        v_fallas := v_fallas || format('EQ · una descripción que ya tiene equivalencia tenía que rechazarse: %s', v_j);
      END IF;
      v_j := public.guardar_equivalencia_proveedor(v_id, v_prov, v_p, 'ABC12', 'Coca unidad', 4, 4, 'unidad');
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR (SELECT (unidades_factura, unidades_stock, etiqueta) FROM public.producto_equivalencias_proveedor WHERE id = v_id)
            IS DISTINCT FROM (1, 1, NULL::text) THEN
        -- #1786: el 1:1 explícito es 1 y 1 (NULL es «sin dato»)
        v_fallas := v_fallas || format('EQ · 4:4 tenía que guardarse como 1 y 1, sin rótulo: %s', v_j);
      END IF;

      PERFORM pg_temp.como(v_prev, 1);
      v_j := public.eliminar_equivalencia_proveedor(v_id);
      IF COALESCE((v_j->>'success')::boolean, true) THEN
        v_fallas := v_fallas || format('EQ · un preventista no tenía que borrar equivalencias: %s', v_j);
      END IF;
      PERFORM pg_temp.como(v_enc, 1);
      v_j := public.eliminar_equivalencia_proveedor(v_id);
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR EXISTS (SELECT 1 FROM public.producto_equivalencias_proveedor WHERE id = v_id) THEN
        v_fallas := v_fallas || format('EQ · el encargado tenía que borrar la equivalencia: %s', v_j);
      END IF;

      -- un encargado desactivado no escribe por el escaneo (#1474)
      -- Una base local sin la columna del ban de Auth (la escribe el trigger que sincroniza el
      -- acceso): ahí el trigger se apaga, como en test-compras-nc-envios-ola2-1603.sql.
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'banned_until') THEN
        EXECUTE (SELECT format('ALTER TABLE public.perfiles DISABLE TRIGGER %I', t.tgname)
                   FROM pg_trigger t WHERE t.tgrelid = 'public.perfiles'::regclass
                    AND t.tgfoid = 'public.perfiles_sync_acceso_auth'::regproc);
      END IF;
      PERFORM pg_temp.como(v_adm, 1);
      UPDATE public.perfiles SET activo = false WHERE id = v_enc;
      PERFORM pg_temp.como(v_enc, 1);
      BEGIN
        PERFORM public.registrar_equivalencias_proveedor(v_prov, jsonb_build_array(
                  jsonb_build_object('producto_id', v_p, 'descripcion', 'Coca de un desactivado', 'unidades_factura', 1, 'unidades_stock', 6)));
        v_fallas := v_fallas || 'EQ · un encargado desactivado no tenía que registrar equivalencias'::text;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
      PERFORM pg_temp.limpiar();
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('EQ · ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- PROD -
  BEGIN
    DECLARE v_p bigint := pg_temp.producto('PROD', 0, 0);
    BEGIN
      IF NOT has_column_privilege('authenticated', 'public.productos', 'compra_unidades_factura', 'SELECT')
         OR NOT has_column_privilege('authenticated', 'public.productos', 'compra_etiqueta', 'SELECT') THEN
        v_fallas := v_fallas || 'PROD · authenticated tenía que leer la unidad de compra del producto'::text;
      END IF;
      UPDATE public.productos SET compra_unidades_factura = 1, compra_unidades_stock = 12, compra_etiqueta = 'caja' WHERE id = v_p;
      BEGIN
        UPDATE public.productos SET compra_unidades_factura = 6, compra_unidades_stock = 6 WHERE id = v_p;
        v_fallas := v_fallas || 'PROD · 6:6 no es una unidad de compra y el CHECK tenía que frenarla'::text;
      EXCEPTION WHEN check_violation THEN NULL;
      END;
      BEGIN
        UPDATE public.productos SET compra_unidades_factura = NULL, compra_unidades_stock = NULL WHERE id = v_p;
        v_fallas := v_fallas || 'PROD · un rótulo sin razón tenía que frenarlo el CHECK'::text;
      EXCEPTION WHEN check_violation THEN NULL;
      END;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('PROD · ' || SQLERRM);
  END;

  -- -------------------------------------------------------------------- REG -
  BEGIN
    DECLARE
      v_p  bigint := pg_temp.producto('REG', 0, 0);
      v_c  bigint; v_j jsonb; v_lin jsonb; r record;
    BEGIN
      v_lin := jsonb_build_array(pg_temp.comun(v_p, 50, 30.25));
      v_c := pg_temp.compra(v_adm, v_lin);
      v_j := pg_temp.editar(v_adm, v_c, jsonb_build_array(pg_temp.comun(v_p, 60, 30.25)));
      SELECT ci.cantidad, ci.costo_unitario, ci.cantidad_factura, pr.stock INTO r
        FROM public.compra_items ci JOIN public.productos pr ON pr.id = ci.producto_id WHERE ci.compra_id = v_c;
      IF NOT COALESCE((v_j->>'success')::boolean, false)
         OR (r.cantidad, r.costo_unitario, r.cantidad_factura, r.stock) IS DISTINCT FROM (60, 30.25::numeric, NULL::int, 60) THEN
        v_fallas := v_fallas || format('REG · una compra 1:1 editada por un PWA viejo tenía que quedar como siempre: %s / %s', v_j, r);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('REG · ' || SQLERRM);
  END;

  SET CONSTRAINTS ALL IMMEDIATE;
  v_notas := v_notas || ('checks en rojo: ' || COALESCE((SELECT string_agg((c->>'id') || '=' || (c->>'violaciones'), ', ')
       FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c WHERE NOT (c->>'ok')::boolean), 'ninguno'));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c WHERE NOT (c->>'ok')::boolean) THEN
    v_fallas := v_fallas || 'auditoria_integridad() tiene checks en rojo con los datos del ensayo (ver notas)'::text;
  END IF;

  RAISE EXCEPTION USING ERRCODE = 'ZZ001';
 EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
 END;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format(E'ENSAYO FALLÓ (%s fallas, todo revertido):\n- %s\nnotas:\n  %s',
      cardinality(v_fallas), array_to_string(v_fallas, E'\n- '), array_to_string(v_notas, E'\n  '));
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format(E'ENSAYO OK (todo revertido) · ESP ALTA D3 EDI NC CLON EQ PROD REG\nnotas:\n  %s',
    array_to_string(v_notas, E'\n  '));
END
$ensayo$;
