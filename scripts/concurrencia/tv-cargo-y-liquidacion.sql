-- Fixtures de scripts/concurrencia/tv-cargo-y-liquidacion.sh (#1730, transferencias a verificar, R10):
-- una transferencia «la debe quien cobró» cuyo cargo se ajusta (al confirmar) con una salvedad, mientras
-- una liquidación del mismo empleado lo tiene tomado.
--
-- Se carga y se CONFIRMA en una base descartable (`docker run … conc-base:<n>` con la migración de las
-- transferencias aplicada y la semilla de los ensayos), en la tabla tvl_fx. NUNCA contra prod.
\set ON_ERROR_STOP 1
\set QUIET on
SET client_min_messages = warning;
DROP TABLE IF EXISTS public.tvl_fx;
CREATE TABLE public.tvl_fx (k text PRIMARY KEY, v text);
DO $s$
DECLARE
  v_adm  uuid := (SELECT p.id FROM perfiles p JOIN usuario_sucursales us ON us.usuario_id = p.id AND us.sucursal_id = 1
                   WHERE p.rol = 'admin' AND p.activo ORDER BY p.id LIMIT 1);
  v_ch   uuid := gen_random_uuid();
  v_emp  bigint;
  v_cli  bigint;
  v_prod bigint;
  v_res  jsonb;
  v_ped  bigint;
  v_t    bigint;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_ch, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tvl-' || v_ch || '@ensayo.invalid',
          jsonb_build_object('rol', 'transportista', 'sucursal_id', 1), jsonb_build_object('nombre', 'TVL chofer'), now(), now());
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, 'TVL chofer', 'transportista', v_adm, v_ch) RETURNING id INTO v_emp;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('TVL', 'TVL', 'Calle TVL', 1) RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('TVL producto', 100, 100000, 1, 1) RETURNING id INTO v_prod;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_res := public.crear_pedido_completo(v_cli, 1000, v_adm,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 100)),
             'TVL', 'efectivo', 'pendiente', public._tablero_hoy(), 'ZZ');
  v_ped := (v_res->>'pedido_id')::bigint;
  -- Entregada mañana: la salvedad mira la caja de la sucursal de hoy.
  UPDATE pedidos SET estado = 'entregado', transportista_id = v_ch, fecha_entrega = now() + interval '1 day' WHERE id = v_ped;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ch, 'role', 'authenticated')::text, true);
  PERFORM public.registrar_pagos_pedido(v_ped, '[{"monto": 1000, "forma_pago": "transferencia"}]'::jsonb, public._tablero_hoy());
  SELECT tp.transferencia_id INTO v_t FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE p.pedido_id = v_ped;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  PERFORM public.marcar_transferencia(v_t, 'no_entro', 'chofer');

  INSERT INTO public.tvl_fx VALUES ('adm', v_adm::text), ('emp', v_emp::text), ('ped', v_ped::text), ('t', v_t::text),
    ('item', (SELECT min(id) FROM pedido_items WHERE pedido_id = v_ped)::text);
END
$s$;
SELECT k || '=' || v FROM public.tvl_fx ORDER BY k;
