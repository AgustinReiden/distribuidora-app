-- Fixtures de scripts/concurrencia/caja-devolucion-y-entro.sh: ocho boletas de $ 5.000 pagadas por transferencia al chofer, cada una
-- de un cliente (las 3, 4 y 5 ya en «Entró»), y un saldo a favor en efectivo del que una compra se llevó una parte. Se carga y se
-- CONFIRMA en una base descartable (la migración aplicada y la semilla de los ensayos), en la tabla cde_fx. NUNCA contra prod.
\set ON_ERROR_STOP 1
\set QUIET on
SET client_min_messages = warning;
DROP TABLE IF EXISTS public.cde_fx;
CREATE TABLE public.cde_fx (k text PRIMARY KEY, v text);
DO $s$
DECLARE
  v_adm  uuid := (SELECT p.id FROM perfiles p JOIN usuario_sucursales us ON us.usuario_id = p.id AND us.sucursal_id = 1
                   WHERE p.rol = 'admin' AND p.activo ORDER BY p.id LIMIT 1);
  v_ch   uuid := gen_random_uuid();
  v_cli  bigint;
  v_prod bigint;
  v_ped  bigint;
  v_raiz bigint;
  i      int;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_ch, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cde-' || v_ch || '@ensayo.invalid',
          jsonb_build_object('rol', 'transportista', 'sucursal_id', 1), jsonb_build_object('nombre', 'CDE chofer'), now(), now());
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('CDE producto', 1000, 100000, 1, 1) RETURNING id INTO v_prod;
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  INSERT INTO public.cde_fx VALUES ('adm', v_adm::text), ('prod', v_prod::text);
  FOR i IN 1..9 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES ('CDE ' || i, 'CDE ' || i, 'Calle CDE ' || i, 1) RETURNING id INTO v_cli;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    IF i = 9 THEN
      PERFORM public.registrar_pago_cliente_fifo(p_cliente_id => v_cli, p_monto => 8000, p_forma_pago => 'efectivo', p_fecha => public._tablero_hoy());
      SELECT id INTO v_raiz FROM pagos WHERE cliente_id = v_cli;
    END IF;
    v_ped := (public.crear_pedido_completo(v_cli, 5000, v_adm,
                jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 5, 'precio_unitario', 1000)),
                'CDE', 'efectivo', 'pendiente', public._tablero_hoy(), 'ZZ')->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'asignado', transportista_id = v_ch WHERE id = v_ped;
    IF i = 9 THEN
      PERFORM public.actualizar_forma_pago_pago(v_raiz, 'transferencia');
      INSERT INTO public.cde_fx SELECT 'pz', id::text FROM pagos WHERE pago_origen_id = v_raiz;
      INSERT INTO public.cde_fx SELECT 't9', transferencia_id::text FROM transferencia_pagos WHERE pago_id = v_raiz;
      CONTINUE;
    END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ch, 'role', 'authenticated')::text, true);
    PERFORM public.registrar_pagos_pedido(v_ped, '[{"monto": 5000, "forma_pago": "transferencia"}]'::jsonb, public._tablero_hoy());
    INSERT INTO public.cde_fx
    SELECT x.k, x.v FROM pagos p JOIN transferencia_pagos tp ON tp.pago_id = p.id,
           LATERAL (VALUES ('b' || i, v_ped::text), ('t' || i, tp.transferencia_id::text),
                           ('l' || i, (SELECT id::text FROM pedido_items WHERE pedido_id = v_ped))) AS x(k, v)
     WHERE p.pedido_id = v_ped;
    IF i IN (3, 4, 5) THEN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
      PERFORM public.marcar_transferencia((SELECT v::bigint FROM public.cde_fx WHERE k = 't' || i), 'entro', NULL, NULL);
    END IF;
  END LOOP;
END
$s$;
SELECT k || '=' || v FROM public.cde_fx ORDER BY k;
