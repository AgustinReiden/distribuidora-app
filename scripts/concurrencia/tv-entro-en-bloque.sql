-- Fixtures de scripts/concurrencia/tv-entro-en-bloque.sh: seis transferencias a verificar, cada una de un cliente (las
-- de un mismo cliente en la misma transacción serían una sola). Se carga y se CONFIRMA en una base descartable (la migración aplicada y la semilla de los ensayos), en la tabla
-- tve_fx. NUNCA contra prod.
\set ON_ERROR_STOP 1
\set QUIET on
SET client_min_messages = warning;
DROP TABLE IF EXISTS public.tve_fx;
CREATE TABLE public.tve_fx (k text PRIMARY KEY, v text);
DO $s$
DECLARE
  v_adm  uuid := (SELECT p.id FROM perfiles p JOIN usuario_sucursales us ON us.usuario_id = p.id AND us.sucursal_id = 1
                   WHERE p.rol = 'admin' AND p.activo ORDER BY p.id LIMIT 1);
  v_ch   uuid := gen_random_uuid();
  v_cli  bigint;
  v_prod bigint;
  v_ped  bigint;
  i      int;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_ch, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tve-' || v_ch || '@ensayo.invalid',
          jsonb_build_object('rol', 'transportista', 'sucursal_id', 1), jsonb_build_object('nombre', 'TVE chofer'), now(), now());
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('TVE producto', 100, 100000, 1, 1) RETURNING id INTO v_prod;
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  INSERT INTO public.tve_fx VALUES ('adm', v_adm::text);
  FOR i IN 1..6 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES ('TVE ' || i, 'TVE ' || i, 'Calle TVE ' || i, 1) RETURNING id INTO v_cli;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    v_ped := (public.crear_pedido_completo(v_cli, 1000, v_adm,
                jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 100)),
                'TVE', 'efectivo', 'pendiente', public._tablero_hoy(), 'ZZ')->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'entregado', transportista_id = v_ch, fecha_entrega = now() WHERE id = v_ped;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ch, 'role', 'authenticated')::text, true);
    PERFORM public.registrar_pagos_pedido(v_ped, '[{"monto": 1000, "forma_pago": "transferencia"}]'::jsonb, public._tablero_hoy());
    INSERT INTO public.tve_fx
    SELECT x.k, x.v FROM pagos p JOIN transferencia_pagos tp ON tp.pago_id = p.id,
           LATERAL (VALUES ('p' || i, p.id::text), ('t' || i, tp.transferencia_id::text)) AS x(k, v)
     WHERE p.pedido_id = v_ped;
  END LOOP;
END
$s$;
SELECT k || '=' || v FROM public.tve_fx ORDER BY k;
