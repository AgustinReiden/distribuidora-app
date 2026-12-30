-- =========================================================================
-- NNN · AVISOS: LA RUTA QUE QUEDÓ ABIERTA, LAS TRANSFERENCIAS SIN VERIFICAR, LOS PEDIDOS TRABADOS EN UN
-- TELÉFONO Y EL TAMAÑO DE LA BASE (auditoría 2026-12, tercera tanda: 13-2, 13-M1, 02-M1, 02-2 y 13-3)
--
-- Ensayo: scripts/test-avisos-rutas-transferencias-telefonos.sql (sin esta migración falla).
--
-- Decisiones del dueño (29/12/2026):
--   · La ruta de un día anterior con boletas sin marcar les suena a los admins de la sucursal y al
--     encargado, si hay. Avisa el día 1, el 3, el 7 y después una vez por semana, y se apaga sola.
--   · Las transferencias sin verificar salen en el resumen de la mañana, por sucursal: cuántas, cuánta plata
--     y la más vieja, con la cuenta de Rendiciones.
--   · El teléfono informa los pedidos que tiene sin mandar o rechazados. Suena al encargado y, donde no hay,
--     a los admins. En la campanita, el cliente, el importe y el motivo; en la lista de Pedidos, además los
--     productos con sus cantidades. La lista la lee sólo la oficina de esa sucursal, y se borra cuando el
--     pedido entró o a los 7 días sin noticias del teléfono.
--
-- 1 · _rutas_abiertas(sucursales): la cuenta, con el mismo corte que cerrar_recorridos_vencidos y que
--     src/utils/rutaAbierta.ts. avisar_rutas_abiertas(): la corre pg_cron a las 6:30 (9:30 UTC) y, de
--     respaldo, scripts/cerrar-recorridos.mjs. Una sola fila por ruta y persona, que se renueva. Los
--     triggers ponen al día o apagan el aviso cuando se marca una boleta, cambia una parada o se cierra la
--     ruta; no corren si la boleta no entra ni sale de 'asignado'.
-- 2 · _transferencias_sin_verificar(sucursales): el corte de transferencias_a_verificar(false).
-- 3 · bot_metricas_admin_dia suma `rutas_abiertas` y `transferencias_sin_verificar`, y el resumen del admin,
--     dos secciones con sus nombres, prendidas por defecto y para los que ya tienen su configuración.
-- 4 · telefonos_sin_enviar (sólo de server), informar_cola_telefono(), pedidos_en_telefonos() y
--     revisar_telefonos_callados(), que corre pg_cron a la misma hora y, de respaldo, el mismo script.
-- 5 · tamano_de_la_base(): lo que cuenta el plan de Supabase, todas las bases del proyecto.
--
-- Se aplica en LF, después de la migración de Caja (usa _transferencia_devuelto_pendiente). Orden: esta migración,
-- la función telegram-digest y la app. La app y la función de hoy
-- siguen igual con esta base (ignoran las claves y las secciones nuevas).
--
-- PREMISAS: el md5 de prosrc de las tres funciones que reemplaza (la lista de auditoria_definer_sin_rol, por ancla).
-- LOCKS: pedidos, recorrido_pedidos, recorridos y notificaciones en SHARE ROW EXCLUSIVE desde el principio
-- (cinco triggers y cuatro índices parciales sobre avisos que todavía no existen), perfiles y sucursales por
-- las FK de la tabla nueva, y un CHECK sobre una tabla de pocas filas. Es breve, pero frena las entregas
-- mientras corre: sin gente trabajando.
--
-- Revertir: cron.unschedule de los dos jobs; DROP de los cinco triggers, de las funciones nuevas, de la
-- tabla y de los cuatro índices; las funciones parchadas con el ancla al revés; y sacar las dos secciones de
-- bot_digest_config antes de volver el CHECK y el default. Borrar además los avisos 'telefono_sin_enviar':
-- apuntan a ids que la tabla volvería a usar si se aplica de nuevo. Los de rutas se borran solos a los 90 días.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Todo junto y en el orden de una entrega (la boleta antes que el aviso): tomarlas de a una y al revés
-- daba deadlock contra una «no entrega» en curso.
LOCK TABLE public.pedidos, public.recorrido_pedidos, public.recorridos, public.notificaciones IN SHARE ROW EXCLUSIVE MODE;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- Admin o encargado activo de la sucursal, hoy. Los avisos de acá llevan clientes e importes y se reescriben
-- después de creados: al que dejó la oficina no se le escribe nada nuevo.
CREATE FUNCTION public._es_de_la_oficina(p_usuario_id uuid, p_sucursal_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM usuario_sucursales us JOIN perfiles p ON p.id = us.usuario_id
                  WHERE us.usuario_id = p_usuario_id AND us.sucursal_id = p_sucursal_id
                    AND p.rol IN ('admin', 'encargado') AND p.activo IS NOT FALSE);
$function$;

-- ---------------------------------------------------------------------------
-- 1 · La ruta que quedó abierta
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._rutas_abiertas(p_sucursales bigint[] DEFAULT NULL, p_recorrido_id bigint DEFAULT NULL)
 RETURNS TABLE(recorrido_id bigint, sucursal_id bigint, sucursal text, chofer text, fecha date, dias integer, sin_marcar integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT r.id, r.sucursal_id, s.nombre::text,
         COALESCE(NULLIF(btrim(t.nombre), ''), '(sin nombre)'),
         r.fecha, public._tablero_hoy() - r.fecha, b.sin_marcar
    FROM recorridos r
    JOIN sucursales s ON s.id = r.sucursal_id
    LEFT JOIN perfiles t ON t.id = r.transportista_id
   CROSS JOIN LATERAL (
     SELECT count(*)::int AS sin_marcar
       FROM recorrido_pedidos rp
       JOIN pedidos p ON p.id = rp.pedido_id
      WHERE rp.recorrido_id = r.id
        AND p.estado = 'asignado'
        AND rp.estado_entrega <> 'reasignado'
   ) b
   WHERE r.estado = 'en_curso'
     AND r.fecha < public._tablero_hoy()
     AND (p_sucursales IS NULL OR r.sucursal_id = ANY (p_sucursales))
     AND (p_recorrido_id IS NULL OR r.id = p_recorrido_id)
     AND b.sin_marcar > 0;
$function$;
COMMENT ON FUNCTION public._rutas_abiertas(bigint[],bigint) IS
  'Rutas de un día anterior, en curso y con boletas sin marcar: el corte de cerrar_recorridos_vencidos y de rutaAbierta.ts. Sin sucursales, todas; con una ruta, sólo ésa.';

CREATE FUNCTION public._ruta_abierta_texto(p_chofer text, p_fecha date, p_dias integer, p_sin_marcar integer)
 RETURNS TABLE(titulo text, mensaje text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT format('La ruta de %s del %s %s abierta', p_chofer, to_char(p_fecha, 'DD/MM'),
                CASE WHEN p_dias < 3 THEN 'quedó' ELSE 'sigue' END),
         CASE WHEN p_dias < 3
              THEN CASE WHEN p_sin_marcar = 1 THEN 'Quedó 1 boleta' ELSE format('Quedaron %s boletas', p_sin_marcar) END
              ELSE format('Hace %s días que ', p_dias)
                   || CASE WHEN p_sin_marcar = 1 THEN 'quedó 1 boleta' ELSE format('quedaron %s boletas', p_sin_marcar) END
         END
         || ' sin marcar. Entrá a la ruta y marcá qué pasó' || CASE WHEN p_sin_marcar = 1 THEN '.' ELSE ' con cada una.' END;
$function$;

-- Una fila por ruta y persona: la repetición la renueva en vez de sumar otra.
CREATE UNIQUE INDEX notificaciones_ruta_abierta_uq
  ON public.notificaciones (usuario_id, entidad_id) WHERE tipo = 'ruta_abierta';
CREATE INDEX notificaciones_ruta_abierta_sin_leer_idx
  ON public.notificaciones (entidad_id) WHERE tipo = 'ruta_abierta' AND NOT leida;

-- Pone al día el aviso sin leer de una ruta, o lo apaga si ya no le queda nada. No suena.
-- SKIP LOCKED: dos personas marcando a la vez las últimas boletas de una ruta no se esperan (con los locks
-- de la entrega encima, esperarse puede ser un deadlock). Si se cruzan, el aviso queda un paso atrás hasta
-- la próxima boleta o la corrida de la mañana.
CREATE FUNCTION public._ruta_abierta_refrescar(p_recorrido_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids bigint[];
  v     record;
BEGIN
  SELECT array_agg(x.id) INTO v_ids
    FROM (SELECT n.id FROM notificaciones n
           WHERE n.tipo = 'ruta_abierta' AND NOT n.leida AND n.entidad_id = p_recorrido_id
           ORDER BY n.id
             FOR UPDATE SKIP LOCKED) x;
  IF v_ids IS NULL THEN
    RETURN;
  END IF;

  SELECT t.titulo, t.mensaje INTO v
    FROM _rutas_abiertas(NULL, p_recorrido_id) a
   CROSS JOIN LATERAL _ruta_abierta_texto(a.chofer, a.fecha, a.dias, a.sin_marcar) t;
  IF FOUND THEN
    UPDATE notificaciones n SET titulo = v.titulo, mensaje = v.mensaje
     WHERE n.id = ANY (v_ids) AND (n.titulo, n.mensaje) IS DISTINCT FROM (v.titulo, v.mensaje)
       AND _es_de_la_oficina(n.usuario_id, n.sucursal_id);
    UPDATE notificaciones n SET leida = true, leida_at = now()
     WHERE n.id = ANY (v_ids) AND NOT _es_de_la_oficina(n.usuario_id, n.sucursal_id);
  ELSE
    -- Con el escalón en 0, si la ruta se reabre vuelve a sonar a la mañana siguiente.
    UPDATE notificaciones n SET leida = true, leida_at = now(), payload = '{"escalon": 0}' WHERE n.id = ANY (v_ids);
  END IF;
END
$function$;

CREATE FUNCTION public.ruta_abierta_al_dia()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ruta bigint;
BEGIN
  IF TG_TABLE_NAME = 'pedidos' THEN
    FOR v_ruta IN
      SELECT DISTINCT rp.recorrido_id
        FROM recorrido_pedidos rp
        JOIN notificaciones n ON n.tipo = 'ruta_abierta' AND NOT n.leida AND n.entidad_id = rp.recorrido_id
       WHERE rp.pedido_id = NEW.id
       ORDER BY 1
    LOOP
      PERFORM _ruta_abierta_refrescar(v_ruta);
    END LOOP;
  ELSIF TG_TABLE_NAME = 'recorrido_pedidos' THEN
    PERFORM _ruta_abierta_refrescar(OLD.recorrido_id);
  ELSE
    PERFORM _ruta_abierta_refrescar(OLD.id);
  END IF;
  RETURN NULL;
END
$function$;

CREATE TRIGGER trg_pedidos_ruta_abierta_al_dia
  AFTER UPDATE ON public.pedidos FOR EACH ROW
  WHEN (OLD.estado IS DISTINCT FROM NEW.estado AND (OLD.estado = 'asignado' OR NEW.estado = 'asignado'))
  EXECUTE FUNCTION public.ruta_abierta_al_dia();
CREATE TRIGGER trg_recorrido_pedidos_ruta_abierta_al_dia
  AFTER UPDATE ON public.recorrido_pedidos FOR EACH ROW
  WHEN (OLD.estado_entrega IS DISTINCT FROM NEW.estado_entrega OR OLD.recorrido_id IS DISTINCT FROM NEW.recorrido_id)
  EXECUTE FUNCTION public.ruta_abierta_al_dia();
CREATE TRIGGER trg_recorrido_pedidos_ruta_abierta_al_dia_baja
  AFTER DELETE ON public.recorrido_pedidos FOR EACH ROW
  EXECUTE FUNCTION public.ruta_abierta_al_dia();
CREATE TRIGGER trg_recorridos_ruta_abierta_al_dia
  AFTER UPDATE ON public.recorridos FOR EACH ROW
  WHEN (OLD.estado IS DISTINCT FROM NEW.estado OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id)
  EXECUTE FUNCTION public.ruta_abierta_al_dia();
CREATE TRIGGER trg_recorridos_ruta_abierta_al_dia_baja
  AFTER DELETE ON public.recorridos FOR EACH ROW
  EXECUTE FUNCTION public.ruta_abierta_al_dia();

-- `escalon` es a qué repetición corresponde el aviso: 1 (días 1 y 2), 3 (del 3 al 6) y después cada
-- múltiplo de 7. Suena cuando el de hoy pasa al último que sonó, así un día que el reloj no corrió se
-- recupera al siguiente y correrla dos veces no repite nada.
CREATE FUNCTION public.avisar_rutas_abiertas()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sonaron integer;
  v_ruta    bigint;
BEGIN
  -- pg_cron y el respaldo de GitHub, de a uno.
  PERFORM pg_advisory_xact_lock(hashtextextended('avisar_rutas_abiertas', 0));

  INSERT INTO notificaciones (usuario_id, sucursal_id, tipo, titulo, mensaje, entidad_tipo, entidad_id, payload)
  SELECT us.usuario_id, a.sucursal_id, 'ruta_abierta', t.titulo, t.mensaje, 'recorrido', a.recorrido_id,
         jsonb_build_object('escalon', CASE WHEN a.dias < 3 THEN 1 WHEN a.dias < 7 THEN 3 ELSE a.dias / 7 * 7 END)
    FROM _rutas_abiertas() a
   CROSS JOIN LATERAL _ruta_abierta_texto(a.chofer, a.fecha, a.dias, a.sin_marcar) t
    JOIN usuario_sucursales us ON us.sucursal_id = a.sucursal_id
    JOIN perfiles p ON p.id = us.usuario_id AND p.rol IN ('admin', 'encargado') AND p.activo IS NOT FALSE
   ORDER BY a.recorrido_id, us.usuario_id
  ON CONFLICT (usuario_id, entidad_id) WHERE tipo = 'ruta_abierta'
  DO UPDATE SET titulo = EXCLUDED.titulo, mensaje = EXCLUDED.mensaje, payload = EXCLUDED.payload,
                sucursal_id = EXCLUDED.sucursal_id, leida = false, leida_at = NULL, created_at = now()
    WHERE COALESCE((notificaciones.payload ->> 'escalon')::int, 0) < (EXCLUDED.payload ->> 'escalon')::int;
  GET DIAGNOSTICS v_sonaron = ROW_COUNT;

  -- Los que siguen sin leer dicen los días de hoy; el de una ruta que se cerró por otro lado se apaga.
  FOR v_ruta IN
    SELECT DISTINCT n.entidad_id FROM notificaciones n WHERE n.tipo = 'ruta_abierta' AND NOT n.leida ORDER BY 1
  LOOP
    PERFORM _ruta_abierta_refrescar(v_ruta);
  END LOOP;

  -- Los ya leídos de una ruta que se cerró: lo mismo, si se reabre vuelve a sonar.
  UPDATE notificaciones n SET payload = '{"escalon": 0}'
   WHERE n.tipo = 'ruta_abierta' AND n.leida AND n.payload ->> 'escalon' <> '0'
     AND n.entidad_id NOT IN (SELECT a.recorrido_id FROM _rutas_abiertas() a);

  RETURN v_sonaron;
END
$function$;
COMMENT ON FUNCTION public.avisar_rutas_abiertas() IS
  'Avisa las rutas que quedaron abiertas el día 1, el 3, el 7 y cada semana. La corre pg_cron (avisar-rutas-abiertas) y, de respaldo, scripts/cerrar-recorridos.mjs. Devuelve cuántos avisos sonaron.';

-- ---------------------------------------------------------------------------
-- 2 · Las transferencias sin verificar
-- ---------------------------------------------------------------------------
-- Va después de la migración de Caja, que cambió qué está pendiente cuando hubo una devolución.
DO $premisa$
DECLARE
  v_md5 text := (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.transferencias_a_verificar(boolean)'));
BEGIN
  IF v_md5 IS DISTINCT FROM '592b501413067216d0262da2a70a6d53' THEN
    RAISE EXCEPTION 'mig avisos · transferencias_a_verificar no es la que deja la migración de Caja (md5 %): aplicarla antes, o rehacer _transferencias_sin_verificar con la regla vigente', v_md5;
  END IF;
END
$premisa$;

CREATE FUNCTION public._transferencias_sin_verificar(p_sucursales bigint[])
 RETURNS TABLE(sucursal_id bigint, sucursal text, cantidad integer, monto numeric, mas_vieja date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que lista transferencias_a_verificar(false): la que espera con algo vivo o devuelto, y la «No entró» sin
  -- decidir quién la debe, salvo que se hubiera devuelto todo. El monto es lo que tiene que mostrar el banco.
  -- Si cambia una, cambia la otra (T5, T6 y X14 a X17 del ensayo las comparan).
  SELECT s.id, s.nombre::text, count(*)::int, COALESCE(sum(x.vivo + x.devuelto), 0), min(x.fecha)
    FROM sucursales s
    JOIN LATERAL (
      SELECT t.fecha, t.estado,
             COALESCE((SELECT sum(v.monto) FROM _transferencia_pagos_vivos(t.id) v), 0) AS vivo,
             COALESCE((SELECT sum(d.monto) FROM _transferencia_devuelto_pendiente(t.id) d), 0) AS devuelto
        FROM transferencias_verificacion t
       WHERE t.sucursal_id = s.id
         AND (t.estado = 'a_verificar' OR (t.estado = 'no_entro' AND t.decision IS NULL))
    ) x ON x.vivo > 0 OR (x.estado = 'a_verificar' AND x.devuelto > 0) OR (x.estado = 'no_entro' AND x.devuelto = 0)
   WHERE s.id = ANY (p_sucursales)
   GROUP BY s.id, s.nombre;
$function$;

-- ---------------------------------------------------------------------------
-- 3 · El resumen de Telegram
-- ---------------------------------------------------------------------------
DO $parches$
DECLARE
  r     record;
  v_md5 text;
  v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.bot_metricas_admin_dia(date,bigint)', 'a7069a764a4f044b4df5bc741b511b5a',
     $a$    'recorridos_hoy',         (SELECT row_to_json(x) FROM recorridos_hoy x)
$a$,
     $n$    'recorridos_hoy',         (SELECT row_to_json(x) FROM recorridos_hoy x),
    -- 13-2: sólo los días en que suena la campanita (1, 3, 7 y cada semana), con la misma cuenta.
    'rutas_abiertas',         COALESCE((
      SELECT json_agg(json_build_object('sucursal', a.sucursal, 'chofer', a.chofer, 'fecha', a.fecha,
                                        'dias', a.dias, 'sin_marcar', a.sin_marcar)
                      ORDER BY a.sucursal_id, a.fecha, a.chofer)
        FROM public._rutas_abiertas(CASE WHEN p_sucursal_id IS NULL THEN public._sucursales_red()
                                         ELSE ARRAY[p_sucursal_id] END) a
       WHERE a.dias IN (1, 3) OR a.dias % 7 = 0), '[]'::json),
    -- 13-M1: la cuenta de Rendiciones.
    'transferencias_sin_verificar', COALESCE((
      SELECT json_agg(json_build_object('sucursal', t.sucursal, 'cantidad', t.cantidad, 'monto', t.monto,
                                        'mas_vieja', t.mas_vieja, 'dias', public._tablero_hoy() - t.mas_vieja)
                      ORDER BY t.sucursal_id)
        FROM public._transferencias_sin_verificar(CASE WHEN p_sucursal_id IS NULL THEN public._sucursales_red()
                                                       ELSE ARRAY[p_sucursal_id] END) t), '[]'::json)
$n$),
    ('public.digest_secciones_del_rol(text)', '7cb5aad1f947a676722a49598967e943',
     $a$'vencimientos','riesgo_preventistas']$a$,
     $n$'vencimientos','riesgo_preventistas','rutas_abiertas','transferencias']$n$),
    ('public.digest_secciones_default(text)', '4b099c77368b69be1e8b3215ae358bc3',
     $a$'riesgo_preventistas']$a$,
     $n$'riesgo_preventistas','rutas_abiertas','transferencias']$n$)
  ) AS t(f, h, antes, ahora) LOOP
    SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v_md5 IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig avisos · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v_md5;
    END IF;
    v_def := pg_get_functiondef(r.f::regprocedure);
    IF length(v_def) - length(replace(v_def, r.antes, '')) <> length(r.antes) THEN
      RAISE EXCEPTION 'mig avisos · el ancla de % no está exactamente una vez', r.f;
    END IF;
    IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
      RAISE EXCEPTION 'mig avisos · no encuentro el search_path de %', r.f;
    END IF;
    EXECUTE replace(v_def, r.antes, r.ahora);
  END LOOP;
END
$parches$;

ALTER TABLE public.bot_digest_config DROP CONSTRAINT bot_digest_config_secciones_ck;
ALTER TABLE public.bot_digest_config ADD CONSTRAINT bot_digest_config_secciones_ck CHECK (secciones <@ ARRAY[
  'ventas', 'top_clientes', 'top_productos', 'stock_critico', 'deuda', 'pendientes_entrega', 'pendientes_pago',
  'recorridos', 'rendiciones', 'vencimientos', 'riesgo_preventistas', 'mis_ventas', 'mis_atrasados',
  'rutas_abiertas', 'transferencias']::text[]);
ALTER TABLE public.bot_digest_config ALTER COLUMN secciones SET DEFAULT ARRAY[
  'ventas', 'top_clientes', 'stock_critico', 'deuda', 'vencimientos', 'rutas_abiertas', 'transferencias']::text[];

-- A los admins que ya tienen su configuración les llegan sin prender nada; las apagan desde el panel.
UPDATE public.bot_digest_config c
   SET secciones = c.secciones || ARRAY(SELECT x FROM unnest(ARRAY['rutas_abiertas', 'transferencias']) x
                                         WHERE x <> ALL (c.secciones))
  FROM public.perfiles p
 WHERE p.id = c.perfil_id AND p.rol = 'admin'
   AND NOT c.secciones @> ARRAY['rutas_abiertas', 'transferencias'];

-- ---------------------------------------------------------------------------
-- 4 · Los pedidos trabados en un teléfono
-- ---------------------------------------------------------------------------
-- Una fila por persona, teléfono y sucursal con algo sin cargar. Lleva datos de clientes: no la lee nadie
-- por REST ni la service_role; sale sólo por pedidos_en_telefonos() y por el aviso.
CREATE TABLE public.telefonos_sin_enviar (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id       uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  dispositivo      uuid NOT NULL,
  sucursal_id      bigint NOT NULL REFERENCES public.sucursales(id) ON DELETE CASCADE,
  pedidos          jsonb NOT NULL,
  sin_mandar       integer NOT NULL,
  rechazados       integer NOT NULL,
  -- Por qué pedidos ya sonó: uno rechazado que se reintenta y se vuelve a rechazar no suena otra vez.
  avisados         text[] NOT NULL DEFAULT '{}',
  -- Cuándo se vio cada pedido por primera vez: es su hora si la del teléfono no sirve.
  vistos           jsonb NOT NULL DEFAULT '{}',
  informado_at     timestamptz NOT NULL DEFAULT now(),
  ultimo_aviso_at  timestamptz,
  UNIQUE (usuario_id, dispositivo, sucursal_id)
);
COMMENT ON TABLE public.telefonos_sin_enviar IS
  'Lo que cada teléfono informó que tiene sin cargar. Sólo de server: la escriben informar_cola_telefono() y revisar_telefonos_callados().';
CREATE INDEX telefonos_sin_enviar_sucursal_idx ON public.telefonos_sin_enviar (sucursal_id);
ALTER TABLE public.telefonos_sin_enviar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.telefonos_sin_enviar FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.telefonos_sin_enviar_id_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE UNIQUE INDEX notificaciones_telefono_sin_enviar_uq
  ON public.notificaciones (usuario_id, entidad_id) WHERE tipo = 'telefono_sin_enviar';
CREATE INDEX notificaciones_telefono_sin_enviar_sin_leer_idx
  ON public.notificaciones (entidad_id) WHERE tipo = 'telefono_sin_enviar' AND NOT leida;

-- Un pedido como lo manda el teléfono → como se guarda. Un dato roto se saca y el pedido queda: perderlo
-- entero es justo lo que este aviso evita. Sólo pasan las claves de acá.
CREATE FUNCTION public._pedido_de_telefono(p jsonb, p_visto timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_numero    constant text := '^\d{1,12}(\.\d{1,30})?$';
  v_creado    timestamptz;
  v_rechazado boolean := COALESCE(p -> 'rechazado' = 'true'::jsonb, false);
BEGIN
  BEGIN
    v_creado := (p ->> 'creado')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    v_creado := NULL;
  END;
  -- El reloj del teléfono puede estar adelantado.
  IF v_creado IS NULL OR NOT isfinite(v_creado) OR v_creado > now() THEN
    v_creado := p_visto;
  END IF;
  RETURN jsonb_build_object(
    'cliente',   COALESCE(NULLIF(left(btrim(p ->> 'cliente'), 80), ''), 'Cliente sin nombre'),
    'total',     CASE WHEN p ->> 'total' ~ c_numero THEN trim_scale(round((p ->> 'total')::numeric, 2)) END,
    'creado',    v_creado,
    'rechazado', v_rechazado,
    'motivo',    CASE WHEN v_rechazado THEN
                   CASE WHEN length(btrim(p ->> 'motivo')) > 300 THEN left(btrim(p ->> 'motivo'), 299) || '…'
                        ELSE NULLIF(btrim(p ->> 'motivo'), '') END END,
    'productos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nombre',   COALESCE(NULLIF(left(btrim(x.v ->> 'nombre'), 120), ''), 'Producto sin nombre'),
               'cantidad', CASE WHEN x.v ->> 'cantidad' ~ c_numero THEN trim_scale(round((x.v ->> 'cantidad')::numeric, 3)) END,
               'regalo',   COALESCE(x.v -> 'regalo' = 'true'::jsonb, false)) ORDER BY x.n)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p -> 'productos') = 'array' THEN p -> 'productos' ELSE '[]' END)
             WITH ORDINALITY AS x(v, n)
       WHERE x.n <= 100 AND jsonb_typeof(x.v) = 'object'), '[]'::jsonb));
END
$function$;

-- «Kiosco Luna $ 12.000, Kiosco Sol $ 8.000 y 2 más»: hasta p_tope, el más viejo primero.
CREATE FUNCTION public._pedidos_de_telefono_nombrados(p_pedidos jsonb, p_tope integer)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH x AS (
    SELECT row_number() OVER (ORDER BY (e.v ->> 'creado')::timestamptz, e.n) AS n, count(*) OVER () AS de,
           concat_ws(' ', e.v ->> 'cliente', regexp_replace(_plata_texto((e.v ->> 'total')::numeric), ',00$', '')) AS nombre
      FROM jsonb_array_elements(p_pedidos) WITH ORDINALITY AS e(v, n)
  ), partes AS (
    SELECT n, nombre FROM x WHERE n <= p_tope
    UNION ALL
    SELECT p_tope + 1, format('%s más', max(de) - p_tope) FROM x HAVING max(de) > p_tope
  )
  SELECT concat_ws(' y ', string_agg(nombre, ', ' ORDER BY n) FILTER (WHERE n < u), max(nombre) FILTER (WHERE n = u))
    FROM (SELECT n, nombre, max(n) OVER () AS u FROM partes) z;
$function$;

CREATE FUNCTION public._telefono_texto(p_nombre text, p_pedidos jsonb)
 RETURNS TABLE(titulo text, mensaje text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n     integer := jsonb_array_length(p_pedidos);
  v_rech  integer := (SELECT count(*) FROM jsonb_array_elements(p_pedidos) e WHERE (e ->> 'rechazado')::boolean);
  v_desde text := (SELECT to_char(min((e ->> 'creado')::timestamptz) AT TIME ZONE 'America/Argentina/Tucuman', 'DD/MM" a las "HH24:MI')
                     FROM jsonb_array_elements(p_pedidos) e);
  v_uno   jsonb := p_pedidos -> 0;
BEGIN
  titulo := format('%s tiene %s sin cargar en su teléfono', p_nombre,
                   CASE WHEN v_n = 1 THEN '1 pedido' ELSE v_n || ' pedidos' END);
  IF v_n = 1 THEN
    mensaje := concat_ws(', ', v_uno ->> 'cliente',
                         regexp_replace(_plata_texto((v_uno ->> 'total')::numeric), ',00$', ''), 'del ' || v_desde) || '. '
      || CASE WHEN v_rech = 0 THEN 'Está esperando para mandarse.'
              WHEN v_uno ->> 'motivo' IS NULL THEN 'Fue rechazado y no se manda solo.'
              ELSE 'Fue rechazado y no se manda solo: ' || (v_uno ->> 'motivo')
                   || CASE WHEN v_uno ->> 'motivo' ~ '[.!?…]$' THEN '' ELSE '.' END END;
  ELSE
    mensaje := concat_ws(', y ',
        CASE v_rech WHEN 0 THEN NULL WHEN 1 THEN '1 rechazado, que no se manda solo'
                    ELSE v_rech || ' rechazados, que no se mandan solos' END,
        CASE WHEN v_n > v_rech THEN (v_n - v_rech) || ' esperando' END)
      || ': ' || _pedidos_de_telefono_nombrados(p_pedidos, 3) || '. El más viejo es del ' || v_desde || '.';
  END IF;
  RETURN NEXT;
END
$function$;

-- A quién le suena lo de un teléfono: a los encargados de la sucursal y, si no hay, a los admins. Nunca al
-- dueño del teléfono, que ya lo ve en su pantalla.
CREATE FUNCTION public._telefono_avisar(p_fila_id bigint, p_titulo text, p_mensaje text, p_suena boolean)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH oficina AS (
    SELECT us.usuario_id, p.rol, t.sucursal_id
      FROM telefonos_sin_enviar t
      JOIN usuario_sucursales us ON us.sucursal_id = t.sucursal_id
      JOIN perfiles p ON p.id = us.usuario_id AND p.rol IN ('admin', 'encargado') AND p.activo IS NOT FALSE
     WHERE t.id = p_fila_id AND us.usuario_id <> t.usuario_id
  )
  INSERT INTO notificaciones (usuario_id, sucursal_id, tipo, titulo, mensaje, entidad_tipo, entidad_id)
  SELECT o.usuario_id, o.sucursal_id, 'telefono_sin_enviar', p_titulo, p_mensaje, 'telefono', p_fila_id
    FROM oficina o
   WHERE p_suena
     AND (o.rol = 'encargado' OR NOT EXISTS (SELECT 1 FROM oficina e WHERE e.rol = 'encargado'))
   ORDER BY o.usuario_id
  ON CONFLICT (usuario_id, entidad_id) WHERE tipo = 'telefono_sin_enviar'
  DO UPDATE SET leida = false, leida_at = NULL, created_at = now();
  -- El que sigue sin leer dice lo de ahora, haya sonado o no; el de quien dejó la oficina se apaga como estaba.
  UPDATE notificaciones n SET leida = true, leida_at = now()
   WHERE n.tipo = 'telefono_sin_enviar' AND n.entidad_id = p_fila_id AND NOT n.leida
     AND NOT _es_de_la_oficina(n.usuario_id, n.sucursal_id);
  UPDATE notificaciones n SET titulo = p_titulo, mensaje = p_mensaje
   WHERE n.tipo = 'telefono_sin_enviar' AND n.entidad_id = p_fila_id AND NOT n.leida;
$function$;

CREATE FUNCTION public._telefono_apagar(p_fila_id bigint)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  UPDATE notificaciones SET leida = true, leida_at = now()
   WHERE tipo = 'telefono_sin_enviar' AND entidad_id = p_fila_id AND NOT leida;
$function$;

-- TODO lo que quien llama tiene sin cargar en ese teléfono: [{sucursal_id, pedidos: [{cliente, total, creado,
-- rechazado, motivo, productos: [{nombre, cantidad, regalo}]}]}]. [] = nada. Lo que no viene, ya no está.
-- Una sucursal que no es suya se saltea sin tirar el resto, salvo que ya hubiera informado ahí: son pedidos
-- que quedaron en el teléfono de alguien que ya no puede mandarlos, y esa oficina los tiene que seguir viendo.
CREATE FUNCTION public.informar_cola_telefono(p_dispositivo uuid, p_colas jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_nombre   text;
  v_mias     bigint[];
  v_cola     jsonb;
  v_suc      bigint;
  v_suc_ok   bigint[] := '{}';
  v_ajena    boolean := false;
  v_tenia    boolean;
  v_pedidos  jsonb;
  v_claves   text[];   -- las de todos los pedidos de la cola
  v_suenan   text[];   -- las que ameritan un aviso
  v_vistos   jsonb;
  v_avisados text[];
  v_fila     telefonos_sin_enviar%ROWTYPE;
  v_titulo   text;
  v_mensaje  text;
  v_id       bigint;
BEGIN
  SELECT COALESCE(NULLIF(btrim(p.nombre), ''), '(sin nombre)') INTO v_nombre
    FROM perfiles p WHERE p.id = v_uid AND COALESCE(p.activo, true);
  IF v_nombre IS NULL THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  IF p_dispositivo IS NULL OR jsonb_typeof(p_colas) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Falta el teléfono o lo que tiene sin cargar' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('telefono:' || v_uid, 0));
  v_tenia := EXISTS (SELECT 1 FROM telefonos_sin_enviar t WHERE t.usuario_id = v_uid AND t.dispositivo = p_dispositivo);
  v_mias := ARRAY(SELECT us.sucursal_id FROM usuario_sucursales us WHERE us.usuario_id = v_uid
                  UNION
                  SELECT t.sucursal_id FROM telefonos_sin_enviar t WHERE t.usuario_id = v_uid AND t.dispositivo = p_dispositivo);

  FOR v_cola IN SELECT e FROM jsonb_array_elements(p_colas) e LOOP
    v_suc := CASE WHEN v_cola ->> 'sucursal_id' ~ '^\d{1,15}$' THEN (v_cola ->> 'sucursal_id')::bigint END;
    IF v_suc IS NULL OR NOT (v_suc = ANY (v_mias)) THEN
      v_ajena := true;
      CONTINUE;
    END IF;
    SELECT t.vistos, t.avisados INTO v_vistos, v_avisados FROM telefonos_sin_enviar t
     WHERE t.usuario_id = v_uid AND t.dispositivo = p_dispositivo AND t.sucursal_id = v_suc;

    -- La clave es el cliente y la hora tal como los mandó el teléfono; el rechazo la cambia: que uno que
    -- esperaba quede rechazado es una novedad, y que uno rechazado espere otra vez, no: se está reintentando.
    -- Hasta 200 pedidos: es la cola de una persona.
    SELECT jsonb_agg(x.p ORDER BY (x.p ->> 'creado')::timestamptz, x.n),
           array_agg(x.clave || CASE WHEN x.r THEN ':r' ELSE '' END)
             FILTER (WHERE x.r OR ((x.p ->> 'creado')::timestamptz <= now() - interval '2 hours'
                                    AND NOT COALESCE(x.clave || ':r' = ANY (v_avisados), false))),
           array_agg(x.clave) || array_agg(x.clave || ':r'),
           jsonb_object_agg(x.clave, x.visto)
      INTO v_pedidos, v_suenan, v_claves, v_vistos
      FROM (SELECT z.n, z.p, (z.p ->> 'rechazado')::boolean AS r, z.clave, z.visto
              FROM (SELECT e.n, _pedido_de_telefono(e.v, c.visto) AS p, c.clave, c.visto
                      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_cola -> 'pedidos') = 'array'
                                                     THEN v_cola -> 'pedidos' ELSE '[]' END) WITH ORDINALITY AS e(v, n)
                     CROSS JOIN LATERAL (SELECT md5(concat_ws('|', e.v ->> 'cliente', e.v ->> 'creado')) AS clave) h
                     CROSS JOIN LATERAL (SELECT h.clave, COALESCE((v_vistos ->> h.clave)::timestamptz, now()) AS visto) c
                     WHERE e.n <= 200 AND jsonb_typeof(e.v) = 'object') z) x;
    CONTINUE WHEN v_pedidos IS NULL;
    v_suc_ok := v_suc_ok || v_suc;

    INSERT INTO telefonos_sin_enviar AS t (usuario_id, dispositivo, sucursal_id, pedidos, vistos, sin_mandar, rechazados)
    SELECT v_uid, p_dispositivo, v_suc, v_pedidos, v_vistos, count(*) FILTER (WHERE NOT (e ->> 'rechazado')::boolean),
           count(*) FILTER (WHERE (e ->> 'rechazado')::boolean)
      FROM jsonb_array_elements(v_pedidos) e
    ON CONFLICT (usuario_id, dispositivo, sucursal_id)
    DO UPDATE SET pedidos = EXCLUDED.pedidos, vistos = EXCLUDED.vistos, sin_mandar = EXCLUDED.sin_mandar, rechazados = EXCLUDED.rechazados,
                  informado_at = now(), ultimo_aviso_at = NULL
    RETURNING t.* INTO v_fila;

    -- Se apaga cuando nada de lo avisado sigue en la cola. Uno rechazado que se está reintentando sigue: si se
    -- apagara ahí y volviera a rechazarse, no sonaría y nadie lo habría leído.
    IF v_suenan IS NULL AND NOT v_fila.avisados && v_claves THEN
      PERFORM _telefono_apagar(v_fila.id);
    ELSE
      SELECT t.titulo, t.mensaje INTO v_titulo, v_mensaje FROM _telefono_texto(v_nombre, v_pedidos) t;
      -- También suena si el que lo tenía ya no es de la oficina y no le quedó a nadie.
      PERFORM _telefono_avisar(v_fila.id, v_titulo, v_mensaje,
        NOT COALESCE(v_suenan, '{}') <@ v_fila.avisados
        OR (v_suenan IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM notificaciones n
                             WHERE n.tipo = 'telefono_sin_enviar' AND n.entidad_id = v_fila.id
                               AND _es_de_la_oficina(n.usuario_id, n.sucursal_id))));
    END IF;
    -- De lo ya avisado se olvida sólo lo que dejó la cola.
    UPDATE telefonos_sin_enviar t
       SET avisados = ARRAY(SELECT DISTINCT c FROM unnest(t.avisados || COALESCE(v_suenan, '{}')) c WHERE c = ANY (v_claves))
     WHERE t.id = v_fila.id;
  END LOOP;

  -- Lo que este teléfono ya no tiene, y los teléfonos de más de una misma persona (quedan los 5 últimos).
  FOR v_id IN
    SELECT t.id FROM telefonos_sin_enviar t
     WHERE t.usuario_id = v_uid
       AND ((t.dispositivo = p_dispositivo AND NOT (t.sucursal_id = ANY (v_suc_ok)))
            OR t.dispositivo NOT IN (SELECT d.dispositivo FROM telefonos_sin_enviar d WHERE d.usuario_id = v_uid
                                      GROUP BY d.dispositivo ORDER BY max(d.informado_at) DESC, (d.dispositivo = p_dispositivo) DESC LIMIT 5))
     ORDER BY t.id
  LOOP
    PERFORM _telefono_apagar(v_id);
    DELETE FROM telefonos_sin_enviar WHERE id = v_id;
  END LOOP;

  -- Todo lo que trajo es de otros. Si antes había informado algo, lo de arriba ya lo sacó y eso tiene que quedar.
  IF v_ajena AND v_suc_ok = '{}' AND NOT v_tenia THEN
    RAISE EXCEPTION 'Esa sucursal no es tuya' USING ERRCODE = '42501';
  END IF;
END
$function$;
COMMENT ON FUNCTION public.informar_cola_telefono(uuid, jsonb) IS
  'El teléfono dice qué pedidos tiene sin cargar (los de quien llama, en sus sucursales). Avisa a la oficina si hay algo nuevo y apaga lo que ya no está.';

CREATE FUNCTION public.pedidos_en_telefonos()
 RETURNS TABLE(id bigint, nombre text, sin_mandar integer, rechazados integer, pedidos jsonb, informado_at timestamptz)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT t.id, COALESCE(NULLIF(btrim(p.nombre), ''), '(sin nombre)')::text, t.sin_mandar, t.rechazados, t.pedidos, t.informado_at
      FROM telefonos_sin_enviar t
      JOIN perfiles p ON p.id = t.usuario_id
     WHERE t.sucursal_id = public.current_sucursal_id()
       -- A los 7 días lo borra revisar_telefonos_callados(); si el reloj no corrió, igual no se muestra.
       AND (t.informado_at AT TIME ZONE 'America/Argentina/Tucuman')::date > public._tablero_hoy() - 7
     ORDER BY t.rechazados > 0 DESC, t.informado_at, t.id;
END
$function$;
COMMENT ON FUNCTION public.pedidos_en_telefonos() IS
  'Los teléfonos de la sucursal activa con pedidos sin cargar, para admin y encargado.';

-- El teléfono que no vuelve: a los 3 días un último aviso, con todos los pedidos; a los 7 sale de la lista y
-- el aviso queda leído. Por día argentino.
CREATE FUNCTION public.revisar_telefonos_callados()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
  r   record;
BEGIN
  FOR r IN
    SELECT t.id, t.pedidos, t.ultimo_aviso_at, x.dia, COALESCE(NULLIF(btrim(p.nombre), ''), '(sin nombre)') AS nombre
      FROM telefonos_sin_enviar t
      JOIN perfiles p ON p.id = t.usuario_id
     CROSS JOIN LATERAL (SELECT (t.informado_at AT TIME ZONE 'America/Argentina/Tucuman')::date AS dia) x
     WHERE x.dia <= public._tablero_hoy() - 3
     ORDER BY t.id
       FOR UPDATE OF t SKIP LOCKED
  LOOP
    IF r.dia <= public._tablero_hoy() - 7 THEN
      PERFORM _telefono_apagar(r.id);
      DELETE FROM telefonos_sin_enviar WHERE id = r.id;
      v_n := v_n + 1;
    ELSIF r.ultimo_aviso_at IS NULL THEN
      PERFORM _telefono_avisar(r.id,
        format('El teléfono de %s no se conecta desde el %s', r.nombre, to_char(r.dia, 'DD/MM')),
        format('Tenía %s sin cargar: %s. Hablá con %s: si el teléfono no vuelve, hay que %s de nuevo.',
               CASE WHEN jsonb_array_length(r.pedidos) = 1 THEN '1 pedido' ELSE jsonb_array_length(r.pedidos) || ' pedidos' END,
               _pedidos_de_telefono_nombrados(r.pedidos, 200), r.nombre,
               CASE WHEN jsonb_array_length(r.pedidos) = 1 THEN 'cargarlo' ELSE 'cargarlos' END),
        true);
      UPDATE telefonos_sin_enviar SET ultimo_aviso_at = now() WHERE id = r.id;
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END
$function$;
COMMENT ON FUNCTION public.revisar_telefonos_callados() IS
  'Último aviso a los 3 días sin noticias de un teléfono con pedidos sin cargar, y baja a los 7. La corre pg_cron (revisar-telefonos-callados) y, de respaldo, scripts/cerrar-recorridos.mjs.';

-- La cola la informa cualquiera que tenga una en su teléfono, así que no pide rol: escribe sólo lo suyo y en
-- sus sucursales. SEG-A exime a ese cuerpo por su md5.
DO $sega$
DECLARE
  c_antes constant text := E'    -- Helpers de RLS y de la sucursal activa del caller.\n';
  v_def   text := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
BEGIN
  IF length(v_def) - length(replace(v_def, c_antes, '')) <> length(c_antes) THEN
    RAISE EXCEPTION 'mig avisos · el ancla de auditoria_definer_sin_rol no está exactamente una vez';
  END IF;
  EXECUTE replace(v_def, c_antes, format(E'    (''informar_cola_telefono(uuid,jsonb)'', %L),  -- valida cada sucursal contra usuario_sucursales\n',
    (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.informar_cola_telefono(uuid,jsonb)'::regprocedure)) || c_antes);
END
$sega$;

-- ---------------------------------------------------------------------------
-- 5 · El tamaño de la base
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.tamano_de_la_base()
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT sum(pg_database_size(d.oid))::bigint FROM pg_database d;
$function$;
COMMENT ON FUNCTION public.tamano_de_la_base() IS
  'Bytes de todas las bases del proyecto, que es lo que cuenta el plan de Supabase. La lee scripts/check-tamano-base.mjs.';

-- ---------------------------------------------------------------------------
-- 6 · Permisos y reloj
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._es_de_la_oficina(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._rutas_abiertas(bigint[], bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ruta_abierta_texto(text, date, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ruta_abierta_refrescar(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ruta_abierta_al_dia() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.avisar_rutas_abiertas() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._transferencias_sin_verificar(bigint[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pedido_de_telefono(jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pedidos_de_telefono_nombrados(jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._telefono_texto(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._telefono_avisar(bigint, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._telefono_apagar(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revisar_telefonos_callados() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tamano_de_la_base() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_rutas_abiertas(), public.revisar_telefonos_callados(), public.tamano_de_la_base()
  TO service_role;
REVOKE ALL ON FUNCTION public.informar_cola_telefono(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.pedidos_en_telefonos() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.informar_cola_telefono(uuid, jsonb), public.pedidos_en_telefonos() TO authenticated;

-- 9:30 UTC = 6:30 de Argentina, antes del resumen de las 7. En la base local los programa también
-- scripts/concurrencia/docker-local.mjs: cron.job no viene en la foto del esquema.
SELECT cron.schedule('avisar-rutas-abiertas', '30 9 * * *', 'SELECT public.avisar_rutas_abiertas()');
SELECT cron.schedule('revisar-telefonos-callados', '30 9 * * *', 'SELECT public.revisar_telefonos_callados()');

DO $verificacion$
BEGIN
  IF has_function_privilege('anon', 'public.bot_metricas_admin_dia(date,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_metricas_admin_dia(date,bigint)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.telefonos_sin_enviar', 'SELECT')
     OR has_table_privilege('service_role', 'public.telefonos_sin_enviar', 'SELECT')
     OR has_function_privilege('anon', 'public.informar_cola_telefono(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.avisar_rutas_abiertas()', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol()) THEN
    RAISE EXCEPTION 'mig avisos · los permisos no quedaron como se espera';
  END IF;
END
$verificacion$;

COMMIT;
