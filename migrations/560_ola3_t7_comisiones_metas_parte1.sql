-- =========================================================================
-- NNN · COMISIONES Y METAS, PARTE 1 DE 2: EL ROL AL VENDER Y LAS REGLAS
--       (ola 3, tarjeta T7 de #1677; #1690, #1551, #1554 y #1522)
--
-- Ensayo: scripts/test-ola3-t7-comisiones-metas.sql, con las dos partes (falla
-- sin ellas, ENSAYO OK con ellas; cada freno con su mutante). Va antes que la
-- parte 2, que la pide en sus premisas. Cada parte deja la base consistente.
-- Se aplica en LF. DDL de tabla: una tabla nueva (perfil_rol_cambios), una
-- columna de pedidos (vendido_at), un trigger en perfiles, pedidos y
-- comision_reglas, y un índice en comision_reglas. Sus LOCK van al principio,
-- NOWAIT (perfiles en SHARE ROW EXCLUSIVE: el CREATE TRIGGER no frena las
-- lecturas).
--
-- 1 · COM-2 (D3, decisión del dueño del 26/11): lo no liquidado se calcula con
--     el rol que tenía el vendedor AL VENDER, no con el de hoy. Ejemplo: Juan,
--     preventista al 3 %, vendió y entregó $ 300.000 la primera quincena; el 15
--     pasa a encargado (no comisiona); al liquidar cobra sus $ 9.000. Lo que
--     carga después del cambio va con el rol nuevo.
--     Cómo se sabe el rol de cada venta: un historial de cambios de rol
--     (perfil_rol_cambios, sólo de server), que anota un trigger en cada cambio
--     de perfiles.rol, y que nace con los cambios que ya están en audit_logs. El
--     rol de una venta es el que el vendedor tenía cuando se cargó el pedido
--     (pedidos.created_at): el rol_anterior del primer cambio posterior, o el
--     de hoy si no cambió después (_rol_al_momento). _comision_lineas decide
--     el % por defecto con _actua_como_preventista_al (la misma regla que
--     _actua_como_preventista, a ese momento), y sólo la llama para los
--     vendedores que tienen algún cambio de rol: el resto, como antes, con
--     _actua_como_preventista una vez por vendedor y sucursal.
--     El cambio de cliente (cambiar_cliente_pedido) recrea el pedido, y su
--     created_at es el del cambio: el pedido nuevo guarda en pedidos.vendido_at
--     el momento de la venta del original (lo pone un trigger, con el
--     app.cambio_cliente_desde que fija cambiar_cliente_pedido; en un cambio de
--     un cambio, el del primero). No se copia created_at: es la hora de carga y
--     lo leen otros (los reportes por hora de carga, el orden de las listas).
--     Nadie más la escribe: no tiene grant de escritura y el trigger la fija. 'preventista_taco' (un rol que
--     existió en mayo y ya no está en el CHECK) cuenta como preventista: lo
--     tuvo un preventista que hoy lo es, y así sus pedidos pendientes no
--     cambian. Lo liquidado no se mueve: la foto de empleado_liquidacion_lineas
--     guarda su %, y un ajuste usa ese %.
--     Los roles extra de perfil_roles no tienen historial: hoy sólo pueden ser
--     'transportista' (su CHECK), que no comisiona como preventista; se miran
--     como están.
-- 1b · Los admin no comisionan por una regla general ni por el % «del resto»
--     (decisión del dueño del 28/11): sólo si su arreglo de Personal vigente el
--     día de la venta (empleado_arreglos.comisiona, la casilla «comisiona» de su
--     ficha) lo activa; sin ficha, no. Una regla con su nombre le aplica igual.
--     Es el rol al vender (el de COM-2). Medido en prod el 28/11: 7 admins
--     activos, 3 con ficha, ninguno con la casilla, y ninguna regla con nombre de
--     un admin: nadie cobraba por esto, y nadie queda apagado por la migración.
--     Ejemplo: regla «Todos: 2 %», un admin vende $ 100.000: $ 0 sin la casilla,
--     $ 2.000 con ella. La usa _comision_lineas, así /comisiones
--     (calcular_comisiones) y la liquidación dan lo mismo.
-- 2 · COM-1 (D2, decisión del dueño del 26/11) con Com-B2 y Fr-B8: nadie se fija
--     su propio porcentaje de comisión, tampoco un admin. guardar_comision_regla
--     y desactivar_comision_regla rechazan una regla del propio admin (cargarla,
--     editarla o darla de baja): la carga otro admin, o el server por SQL si hay
--     uno solo. comision_reglas pasa a tener auditoría (audit_comision_reglas), la
--     edición en el lugar anota quién la editó (usuario_id), y el alta no
--     duplica: la misma regla que ya rige desde ese día devuelve la que está
--     (un doble toque), y una con otro % se rechaza con su motivo. Lo cierra un
--     índice único parcial (las reglas activas, por su clave y su día de inicio),
--     que también frena a dos altas a la vez.
--     La pantalla de liquidar muestra los % con que se calculó y quién los cargó:
--     _liquidacion_json suma comisiones.porcentajes.
--
-- Lo que NO hace: no toca las funciones de rendiciones ni de cobros (T5), ni
-- liquidar_empleado, previsualizar_liquidacion o _liquidacion_lineas (T6).
-- La simulación del gerencial, el origen del precio, las metas, REP-7 y
-- Com-B6 van en la parte 2.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.comision_reglas IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE public.perfiles IN SHARE ROW EXCLUSIVE MODE NOWAIT;
-- La columna vendido_at y su trigger.
LOCK TABLE public.pedidos IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- Premisas: los cuerpos vivos de producción en la 559.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._comision_lineas(bigint[])', '8d25423b8f9e83f8a37dc4ea1597ca1a'),
    ('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)', 'bc9025a19710c37e7055fcab728225fd'),
    ('public.desactivar_comision_regla(bigint)', '7279ab162456cbf74d95b5d66996cca3'),
    ('public._liquidacion_json(public.empleados,date,date,numeric)', '91f898e4be9e37699c73dc61b26b2fb7'),
    -- Las que se llaman sin tocarse: su regla es la que se copia o se usa.
    ('public._actua_como_preventista(uuid,bigint)', 'ef86cf93bcd7a2e03a05e35895b2bdf1'),
    ('public._liquidacion_lineas(public.empleados,date)', '3725914b726b3d4bcdb728c0d1cde912'),
    -- Fija app.cambio_cliente_desde antes de recrear el pedido: el trigger de vendido_at lo lee.
    ('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)', '7d313f0793a7809db1d07598c5ce1d47')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regclass('public.perfil_rol_cambios') IS NOT NULL
     OR to_regprocedure('public._rol_al_momento(uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · ya está aplicada (existe perfil_rol_cambios)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pedidos'::regclass
                AND attname = 'vendido_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'mig NNN · ya está aplicada (existe pedidos.vendido_at)';
  END IF;
  -- El índice único de las reglas activas: hoy no hay dos iguales (en prod no hay reglas).
  IF EXISTS (SELECT 1 FROM public.comision_reglas
              WHERE activo
              GROUP BY COALESCE(sucursal_id, 0), preventista_id, origen_precio, producto_id, categoria_id, vigente_desde
             HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'mig NNN · hay reglas de comisión activas repetidas: resolverlas antes del índice';
  END IF;
  -- Los roles extra siguen siendo sólo de chofer: por eso no llevan historial.
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
   WHERE conrelid = 'public.perfil_roles'::regclass AND conname = 'perfil_roles_rol_check';
  IF v IS DISTINCT FROM 'CHECK ((rol = ''transportista''::text))' THEN
    RAISE EXCEPTION 'mig NNN · perfil_roles admite otros roles extra (%): el historial de rol tiene que cubrirlos', v;
  END IF;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig NNN · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- =========================================================================
-- 1 · COM-2: el rol al vender
-- =========================================================================
-- Sólo de server: sin policy y sin grants (la escribe un trigger definer, la
-- leen las funciones de comisión).
CREATE TABLE public.perfil_rol_cambios (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id   uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  cambiado_at  timestamptz NOT NULL,
  rol_anterior text NOT NULL,
  rol_nuevo    text NOT NULL,
  cambiado_por uuid,
  -- 'trigger': lo anotó el cambio; 'audit_logs': reconstruido al crear la tabla.
  origen       text NOT NULL DEFAULT 'trigger',
  CONSTRAINT perfil_rol_cambios_origen_check CHECK (origen IN ('trigger', 'audit_logs')),
  CONSTRAINT perfil_rol_cambios_cambia CHECK (rol_anterior <> rol_nuevo)
);
CREATE INDEX perfil_rol_cambios_usuario_momento ON public.perfil_rol_cambios (usuario_id, cambiado_at);
ALTER TABLE public.perfil_rol_cambios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.perfil_rol_cambios FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.perfil_rol_cambios IS
  'COM-2 (#1551, D3): cada cambio de perfiles.rol. El rol de una venta es el que el vendedor tenía al cargarla (_rol_al_momento). Sólo de server.';

-- Los cambios que ya pasaron, de la auditoría de perfiles (desde marzo de 2026).
-- Un UPDATE auditado guarda sólo las columnas que cambiaron.
INSERT INTO public.perfil_rol_cambios (usuario_id, cambiado_at, rol_anterior, rol_nuevo, cambiado_por, origen)
SELECT pf.id, a.created_at, a.old_data->>'rol', a.new_data->>'rol', a.usuario_id, 'audit_logs'
  FROM public.audit_logs a
  JOIN public.perfiles pf ON pf.id::text = a.registro_id
 WHERE a.tabla = 'perfiles' AND a.accion = 'UPDATE'
   AND a.old_data ? 'rol' AND a.new_data ? 'rol'
   AND a.old_data->>'rol' IS DISTINCT FROM a.new_data->>'rol'
   AND a.old_data->>'rol' IS NOT NULL AND a.new_data->>'rol' IS NOT NULL
 ORDER BY a.created_at, a.id;

CREATE FUNCTION public.perfiles_anota_cambio_de_rol()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- COM-2 (#1551): el historial con que se sabe el rol de cada venta.
  INSERT INTO public.perfil_rol_cambios (usuario_id, cambiado_at, rol_anterior, rol_nuevo, cambiado_por)
  VALUES (NEW.id, now(), OLD.rol, NEW.rol, auth.uid());
  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.perfiles_anota_cambio_de_rol() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_perfiles_anota_cambio_de_rol
  AFTER UPDATE OF rol ON public.perfiles
  FOR EACH ROW WHEN (OLD.rol IS DISTINCT FROM NEW.rol)
  EXECUTE FUNCTION public.perfiles_anota_cambio_de_rol();

-- El rol que tenía un usuario en un momento: el anterior del primer cambio
-- posterior, o el de hoy si no cambió después.
CREATE FUNCTION public._rol_al_momento(p_usuario uuid, p_momento timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(
    (SELECT c.rol_anterior FROM public.perfil_rol_cambios c
      WHERE c.usuario_id = p_usuario AND c.cambiado_at > p_momento
      ORDER BY c.cambiado_at, c.id
      LIMIT 1),
    (SELECT p.rol FROM public.perfiles p WHERE p.id = p_usuario));
$function$;
REVOKE EXECUTE ON FUNCTION public._rol_al_momento(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- _actua_como_preventista a un momento: rol base preventista, o el extra de esa
-- sucursal sin ser admin ni encargado. 'preventista_taco' (mayo de 2026) es
-- preventista. Sin momento (un pedido sin created_at), el rol de hoy.
CREATE FUNCTION public._actua_como_preventista_al(p_usuario uuid, p_sucursal bigint, p_momento timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
           WHEN r.rol IS NULL THEN false
           WHEN r.rol IN ('preventista', 'preventista_taco') THEN true
           WHEN r.rol IN ('admin', 'encargado') THEN false
           ELSE EXISTS (SELECT 1 FROM public.perfil_roles pr
                         WHERE pr.usuario_id = p_usuario
                           AND pr.sucursal_id = p_sucursal
                           AND pr.rol = 'preventista')
         END
    FROM (SELECT public._rol_al_momento(p_usuario, p_momento) AS rol) r;
$function$;
REVOKE EXECUTE ON FUNCTION public._actua_como_preventista_al(uuid, bigint, timestamptz) FROM PUBLIC, anon, authenticated;

-- El momento de la venta de un pedido que viene de un cambio de cliente. NULL
-- en todo lo demás (el momento es created_at): sin reescribir la tabla.
ALTER TABLE public.pedidos ADD COLUMN vendido_at timestamptz;
COMMENT ON COLUMN public.pedidos.vendido_at IS
  'COM-2 (#1551, D3): el momento de la venta del pedido original si este nació de un cambio de cliente (el rol del vendedor se mira ahí). NULL: es created_at. Lo pone pedidos_vendido_at; nadie la escribe.';

CREATE FUNCTION public.pedidos_vendido_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_desde text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- No se cambia después: es un dato del alta.
    NEW.vendido_at := OLD.vendido_at;
    RETURN NEW;
  END IF;
  -- cambiar_cliente_pedido fija app.cambio_cliente_desde (el pedido original)
  -- mientras recrea el pedido: el nuevo se vendió cuando el original.
  v_desde := NULLIF(current_setting('app.cambio_cliente_desde', true), '');
  IF v_desde ~ '^[0-9]+$' THEN
    NEW.vendido_at := (SELECT COALESCE(o.vendido_at, o.created_at) FROM public.pedidos o
                        WHERE o.id = v_desde::bigint AND o.sucursal_id = NEW.sucursal_id);
  ELSE
    NEW.vendido_at := NULL;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.pedidos_vendido_at() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_pedidos_vendido_at
  BEFORE INSERT OR UPDATE OF vendido_at ON public.pedidos
  FOR EACH ROW EXECUTE FUNCTION public.pedidos_vendido_at();

-- _comision_lineas: el % por defecto con el rol al vender (antes: el de hoy).
-- Sólo para quien tiene cambios de rol: para el resto el rol de hoy es el de
-- siempre, y se mira una vez por vendedor y sucursal, como antes.
DO $comision_lineas$
DECLARE
  v_def text := pg_get_functiondef('public._comision_lineas(bigint[])'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  ncp_it AS MATERIALIZED (
$a$,
$n$  -- COM-2 (#1551): los vendedores con algún cambio de rol (una tabla chica).
  cambiaron AS MATERIALIZED (
    SELECT DISTINCT c.usuario_id FROM public.perfil_rol_cambios c
  ),
  ncp_it AS MATERIALIZED (
$n$, 1, '_comision_lineas: los que cambiaron de rol');
  v_def := pg_temp.parche(v_def,
$a$    SELECT p.id, p.usuario_id, p.fecha, p.sucursal_id,
$a$,
$n$    SELECT p.id, p.usuario_id, p.fecha, p.sucursal_id,
           -- COM-2 (#1551, D3 del dueño del 26/11): quien cambió de rol comisiona
           -- con el que tenía al vender (al cargar el pedido, o el original de un
           -- cambio de cliente: vendido_at). NULL: no cambió, y vale el de vend.
           CASE WHEN p.usuario_id IN (SELECT cambiaron.usuario_id FROM cambiaron)
                THEN public._actua_como_preventista_al(p.usuario_id, p.sucursal_id,
                                                       COALESCE(p.vendido_at, p.created_at))
           END AS es_preventista_al,
           -- y el rol mismo, para saber si vendió como admin (decisión del 28/11).
           CASE WHEN p.usuario_id IN (SELECT cambiaron.usuario_id FROM cambiaron)
                THEN public._rol_al_momento(p.usuario_id, COALESCE(p.vendido_at, p.created_at))
           END AS rol_al,
$n$, 1, '_comision_lineas: el rol al vender en ped');
  v_def := pg_temp.parche(v_def,
$a$           _actua_como_preventista(u.usuario_id, u.sucursal_id) AS es_preventista
    FROM (SELECT DISTINCT ped.usuario_id, ped.sucursal_id FROM ped) u
$a$,
$n$           _actua_como_preventista(u.usuario_id, u.sucursal_id) AS es_preventista,
           (SELECT pf.rol FROM public.perfiles pf WHERE pf.id = u.usuario_id) AS rol_hoy
    FROM (SELECT DISTINCT ped.usuario_id, ped.sucursal_id FROM ped) u
$n$, 1, '_comision_lineas: el rol de hoy en vend');
  v_def := pg_temp.parche(v_def,
$a$           CASE WHEN vend.es_preventista THEN pm.pct_preventista ELSE pm.pct_otros END AS pct_default
$a$,
$n$           CASE WHEN COALESCE(ped.es_preventista_al, vend.es_preventista) THEN pm.pct_preventista ELSE pm.pct_otros END AS pct_default,
           COALESCE(adm.sin_general, false) AS sin_general
$n$, 1, '_comision_lineas: pct_default');
  v_def := pg_temp.parche(v_def,
$a$  lin AS (
$a$,
$n$  -- Decisión del dueño del 28/11: un admin (al vender) sin la casilla
  -- «comisiona» en su arreglo de Personal vigente el día de la venta no
  -- comisiona por una regla general ni por el % del resto. Sin ficha, no. Una
  -- vez por admin y día, sólo para los admin.
  adm AS (
    SELECT d.usuario_id, d.fecha,
           NOT COALESCE((SELECT a.comisiona
                           FROM public.empleados e
                           JOIN public.empleado_arreglos a ON a.empleado_id = e.id
                          WHERE e.usuario_id = d.usuario_id AND a.vigente_desde <= d.fecha
                          ORDER BY a.vigente_desde DESC
                          LIMIT 1), false) AS sin_general
      FROM (SELECT DISTINCT ped.usuario_id, ped.fecha
              FROM ped
              JOIN vend ON vend.usuario_id = ped.usuario_id AND vend.sucursal_id = ped.sucursal_id
             WHERE COALESCE(ped.rol_al, vend.rol_hoy) = 'admin') d
  ),
  lin AS (
$n$, 1, '_comision_lineas: los admin');
  v_def := pg_temp.parche(v_def,
$a$    JOIN pct_mes pm ON pm.sucursal_id = ped.sucursal_id
$a$,
$n$    -- Sólo el pedido que se vendió como admin (el mismo día pudo vender también
    -- con otro rol).
    LEFT JOIN adm ON adm.usuario_id = ped.usuario_id AND adm.fecha = ped.fecha
                 AND COALESCE(ped.rol_al, vend.rol_hoy) = 'admin'
    JOIN pct_mes pm ON pm.sucursal_id = ped.sucursal_id
$n$, 1, '_comision_lineas: el join a los admin');
  v_def := pg_temp.parche(v_def,
$a$           l.categoria_id, l.pct_default
      FROM lin l
$a$,
$n$           l.categoria_id, l.pct_default, l.sin_general
      FROM lin l
$n$, 1, '_comision_lineas: sin_general en lin_nc');
  v_def := pg_temp.parche(v_def,
$a$           NULL::uuid, NULL::numeric
      FROM nc
$a$,
$n$           NULL::uuid, NULL::numeric, NULL::boolean
      FROM nc
$n$, 1, '_comision_lineas: sin_general en las notas');
  v_def := pg_temp.parche(v_def,
$a$           w.producto_id, w.combo_id, w.origen_precio, w.categoria_id, w.pct_default
      FROM w
$a$,
$n$           w.producto_id, w.combo_id, w.origen_precio, w.categoria_id, w.pct_default, w.sin_general
      FROM w
$n$, 1, '_comision_lineas: sin_general en it');
  v_def := pg_temp.parche(v_def,
$a$         COALESCE(rg.porcentaje, it.pct_default) AS pct,
$a$,
$n$         COALESCE(rg.porcentaje, CASE WHEN it.sin_general THEN 0 ELSE it.pct_default END) AS pct,
$n$, 1, '_comision_lineas: el admin sin casilla, 0');
  v_def := pg_temp.parche(v_def,
$a$      WHERE (r.baja_desde IS NULL OR it.fecha < r.baja_desde)
$a$,
$n$      WHERE (r.baja_desde IS NULL OR it.fecha < r.baja_desde)
        -- Decisión del 28/11: al admin sin la casilla sólo le aplica una regla con su nombre.
        AND (r.preventista_id IS NOT NULL OR NOT it.sin_general)
$n$, 1, '_comision_lineas: el admin sin casilla, sólo su regla');
  EXECUTE v_def;
END
$comision_lineas$;

-- =========================================================================
-- 2 · COM-1, Com-B2 y Fr-B8: las reglas de comisión
-- =========================================================================
-- Com-B2: la auditoría de comision_reglas. Es la de audit_log_changes (las mismas
-- columnas de audit_logs, sólo lo que cambió), salvo una cosa: una regla para
-- todas las sucursales (sucursal_id NULL) que escribe el server, sin sucursal
-- activa, se anota con sucursal NULL. audit_log_changes la rechazaba («cannot
-- determine sucursal_id»), y el server es quien carga la regla del único admin.
CREATE FUNCTION public.audit_comision_reglas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_old   jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_new   jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_campos text[];
  v_uid   uuid := auth.uid();
  v_email text;
  v_rol   text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(n.key ORDER BY n.ord), jsonb_object_agg(n.key, v_old->n.key), jsonb_object_agg(n.key, n.value)
      INTO v_campos, v_old, v_new
      FROM jsonb_each(v_new) WITH ORDINALITY AS n(key, value, ord)
     WHERE v_old->n.key IS DISTINCT FROM n.value;
    IF v_campos IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;
  IF v_uid IS NOT NULL THEN
    SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_uid;
    SELECT p.rol INTO v_rol FROM public.perfiles p WHERE p.id = v_uid;
  END IF;
  -- clock_timestamp y no now(): el alta y el cambio del % en la misma
  -- transacción quedan en orden (el id es un uuid y no desempata), y la
  -- pantalla de liquidar toma el último.
  INSERT INTO public.audit_logs (tabla, registro_id, accion, old_data, new_data, campos_modificados,
                                 usuario_id, usuario_email, usuario_rol, created_at, sucursal_id)
  VALUES (TG_TABLE_NAME, COALESCE(NEW.id, OLD.id)::text, TG_OP, v_old, v_new, v_campos,
          v_uid, v_email, v_rol, clock_timestamp(),
          COALESCE(CASE WHEN TG_OP = 'DELETE' THEN OLD.sucursal_id ELSE NEW.sucursal_id END,
                   CASE WHEN TG_OP = 'UPDATE' THEN OLD.sucursal_id END,
                   public.current_sucursal_id()));
  RETURN COALESCE(NEW, OLD);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.audit_comision_reglas() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER audit_comision_reglas
  AFTER INSERT OR UPDATE OR DELETE ON public.comision_reglas
  FOR EACH ROW EXECUTE FUNCTION public.audit_comision_reglas();

-- Fr-B8: una sola regla activa por clave y día de inicio (el doble toque, y dos
-- altas a la vez).
CREATE UNIQUE INDEX comision_reglas_una_activa_por_clave ON public.comision_reglas (
  COALESCE(sucursal_id, 0),
  COALESCE(preventista_id, '00000000-0000-0000-0000-000000000000'::uuid),
  COALESCE(origen_precio::text, ''),
  COALESCE(producto_id, 0),
  COALESCE(categoria_id, '00000000-0000-0000-0000-000000000000'::uuid),
  vigente_desde
) WHERE activo;

CREATE OR REPLACE FUNCTION public.guardar_comision_regla(p_id bigint, p_sucursal_id bigint, p_preventista_id uuid, p_origen_precio text, p_porcentaje numeric, p_vigente_desde date DEFAULT NULL::date, p_vigente_hasta date DEFAULT NULL::date, p_producto_id bigint DEFAULT NULL::bigint, p_categoria_id uuid DEFAULT NULL::uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id    bigint;
  v_hoy   date := _tablero_hoy();
  v_corte date := date_trunc('month', _tablero_hoy())::date;
  v_desde date;
  v_r     comision_reglas%ROWTYPE;
  v_igual comision_reglas%ROWTYPE;
BEGIN
  IF NOT es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede definir reglas de comision' USING ERRCODE = '42501';
  END IF;

  -- COM-1 (#1551, D2 del dueño del 26/11): nadie se fija su propio porcentaje,
  -- tampoco un admin. La regla de un admin la carga otro admin (o el server).
  IF p_preventista_id IS NOT NULL AND p_preventista_id = auth.uid() THEN
    RAISE EXCEPTION 'Nadie se fija su propio porcentaje de comisión: tu regla la tiene que cargar otro admin'
      USING ERRCODE = '42501';
  END IF;

  -- #1048: los admins no ven toda la red. Una regla con sucursal es de esa
  -- sucursal; una global rige en todas y sólo la toca quien las tiene todas.
  IF NOT comision_regla_alcanzable(p_sucursal_id) THEN
    RAISE EXCEPTION '%', CASE WHEN p_sucursal_id IS NULL
        THEN 'Una regla para todas las sucursales sólo la puede definir un admin asignado a todas'
        ELSE format('No tenés asignada la sucursal %s', p_sucursal_id) END
      USING ERRCODE = '42501';
  END IF;

  -- #1291: el vendedor de la regla es uno de los usuarios del admin.
  IF p_preventista_id IS NOT NULL AND NOT admin_comparte_sucursal_con(p_preventista_id) THEN
    RAISE EXCEPTION 'Ese vendedor no trabaja en ninguna de tus sucursales' USING ERRCODE = '42501';
  END IF;

  IF p_porcentaje IS NULL OR p_porcentaje < 0 OR p_porcentaje > 100 THEN
    RAISE EXCEPTION 'El porcentaje debe estar entre 0 y 100';
  END IF;

  -- #1320: los meses anteriores al mes en curso están cerrados. Ninguna regla
  -- nueva ni ninguna edición cambia lo que regía en ellos.
  IF p_id IS NULL THEN
    v_desde := COALESCE(p_vigente_desde, v_hoy);
    IF v_desde < v_corte THEN
      RAISE EXCEPTION 'Una regla no puede regir antes del %: los meses anteriores ya cerraron',
        to_char(v_corte, 'DD/MM/YYYY');
    END IF;
    IF p_vigente_hasta IS NOT NULL AND p_vigente_hasta < v_desde THEN
      RAISE EXCEPTION 'La regla no puede terminar antes de empezar';
    END IF;

    -- Fr-B8: sin duplicar. El índice único de las reglas activas frena el doble
    -- toque y dos altas a la vez: la misma regla que ya rige desde ese día
    -- devuelve la que está; con otro % o hasta otro día, se rechaza.
    BEGIN
      INSERT INTO comision_reglas (
        sucursal_id, preventista_id, origen_precio, producto_id, categoria_id,
        porcentaje, vigente_desde, vigente_hasta, usuario_id
      ) VALUES (
        p_sucursal_id, p_preventista_id, NULLIF(p_origen_precio, ''), p_producto_id, p_categoria_id,
        p_porcentaje, v_desde, p_vigente_hasta, auth.uid()
      )
      RETURNING id INTO v_id;
      RETURN v_id;
    EXCEPTION WHEN unique_violation THEN
      SELECT * INTO v_igual FROM comision_reglas r
       WHERE r.activo
         AND r.sucursal_id IS NOT DISTINCT FROM p_sucursal_id
         AND r.preventista_id IS NOT DISTINCT FROM p_preventista_id
         AND r.origen_precio::text IS NOT DISTINCT FROM NULLIF(p_origen_precio, '')
         AND r.producto_id IS NOT DISTINCT FROM p_producto_id
         AND r.categoria_id IS NOT DISTINCT FROM p_categoria_id
         AND r.vigente_desde = v_desde;
      IF FOUND AND v_igual.porcentaje = p_porcentaje AND v_igual.vigente_hasta IS NOT DISTINCT FROM p_vigente_hasta THEN
        RETURN v_igual.id;
      END IF;
      RAISE EXCEPTION 'Ya hay una regla igual que rige desde el % con % %%: editala o dala de baja antes de cargar otra',
        to_char(v_desde, 'DD/MM/YYYY'), replace(COALESCE(v_igual.porcentaje, 0)::text, '.', ',')
        USING ERRCODE = '23505';
    END;
  END IF;

  SELECT * INTO v_r FROM comision_reglas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La regla % no existe', p_id USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT comision_regla_alcanzable(v_r.sucursal_id) THEN
    RAISE EXCEPTION 'La regla % es de una sucursal que no tenés asignada', p_id
      USING ERRCODE = '42501';
  END IF;
  -- COM-1: tampoco se edita la propia.
  IF v_r.preventista_id IS NOT NULL AND v_r.preventista_id = auth.uid() THEN
    RAISE EXCEPTION 'Nadie se fija su propio porcentaje de comisión: tu regla la tiene que cambiar otro admin'
      USING ERRCODE = '42501';
  END IF;
  IF v_r.baja_desde IS NOT NULL THEN
    RAISE EXCEPTION 'La regla % está dada de baja: cargá una nueva', p_id;
  END IF;

  v_desde := COALESCE(p_vigente_desde, v_r.vigente_desde);

  -- Todavía no rigió en un mes cerrado: se edita entera.
  IF v_r.vigente_desde >= v_corte THEN
    IF v_desde < v_corte THEN
      RAISE EXCEPTION 'Una regla no puede regir antes del %: los meses anteriores ya cerraron',
        to_char(v_corte, 'DD/MM/YYYY');
    END IF;
    IF p_vigente_hasta IS NOT NULL AND p_vigente_hasta < v_desde THEN
      RAISE EXCEPTION 'La regla no puede terminar antes de empezar';
    END IF;
    BEGIN
      UPDATE comision_reglas SET
        sucursal_id    = p_sucursal_id,
        preventista_id = p_preventista_id,
        origen_precio  = NULLIF(p_origen_precio, ''),
        producto_id    = p_producto_id,
        categoria_id   = p_categoria_id,
        porcentaje     = p_porcentaje,
        vigente_desde  = v_desde,
        vigente_hasta  = p_vigente_hasta,
        -- Com-B2: quién la cargó es quien la dejó como está.
        usuario_id     = auth.uid()
      WHERE id = p_id
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'Ya hay otra regla igual que rige desde el %: editá esa o dala de baja',
        to_char(v_desde, 'DD/MM/YYYY') USING ERRCODE = '23505';
    END;
    RETURN v_id;
  END IF;

  -- Ya rigió en un mes cerrado.
  IF v_r.vigente_hasta IS NOT NULL AND v_r.vigente_hasta < v_corte THEN
    RAISE EXCEPTION 'La regla % terminó el %: sus meses ya cerraron y no se puede cambiar',
      p_id, to_char(v_r.vigente_hasta, 'DD/MM/YYYY');
  END IF;

  IF (v_r.sucursal_id, v_r.preventista_id, v_r.origen_precio::text, v_r.producto_id,
      v_r.categoria_id, v_r.porcentaje, v_r.vigente_desde)
     IS NOT DISTINCT FROM
     (p_sucursal_id, p_preventista_id, NULLIF(p_origen_precio, ''), p_producto_id,
      p_categoria_id, p_porcentaje, v_desde) THEN
    -- Sólo cambia hasta cuándo rige: se puede, mientras no termine en un mes cerrado.
    IF p_vigente_hasta IS NOT NULL AND p_vigente_hasta < v_corte - 1 THEN
      RAISE EXCEPTION 'La regla % no puede terminar antes del %: los meses anteriores ya cerraron',
        p_id, to_char(v_corte - 1, 'DD/MM/YYYY');
    END IF;
    UPDATE comision_reglas SET vigente_hasta = p_vigente_hasta, usuario_id = auth.uid() WHERE id = p_id;
    RETURN p_id;
  END IF;

  -- Cambia lo que rige: la regla vieja queda como estaba hasta el fin del mes
  -- anterior (dada de baja desde el 1° del mes en curso) y desde el mes en
  -- curso rige una nueva con lo pedido. Se devuelve la nueva.
  UPDATE comision_reglas
     SET vigente_hasta = v_corte - 1,
         activo        = false,
         baja_desde    = v_corte
   WHERE id = p_id;

  v_desde := GREATEST(v_desde, v_corte);
  IF p_vigente_hasta IS NOT NULL AND p_vigente_hasta < v_desde THEN
    RAISE EXCEPTION 'La regla no puede terminar antes de empezar';
  END IF;

  -- Fr-B8: sin duplicar. El índice único de las reglas activas frena el doble
  -- toque y dos altas a la vez: la misma regla que ya rige desde ese día
  -- devuelve la que está; con otro % o hasta otro día, se rechaza.
  BEGIN
    INSERT INTO comision_reglas (
      sucursal_id, preventista_id, origen_precio, producto_id, categoria_id,
      porcentaje, vigente_desde, vigente_hasta, usuario_id
    ) VALUES (
      p_sucursal_id, p_preventista_id, NULLIF(p_origen_precio, ''), p_producto_id, p_categoria_id,
      p_porcentaje, v_desde, p_vigente_hasta, auth.uid()
    )
    RETURNING id INTO v_id;
    RETURN v_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_igual FROM comision_reglas r
     WHERE r.activo
       AND r.sucursal_id IS NOT DISTINCT FROM p_sucursal_id
       AND r.preventista_id IS NOT DISTINCT FROM p_preventista_id
       AND r.origen_precio::text IS NOT DISTINCT FROM NULLIF(p_origen_precio, '')
       AND r.producto_id IS NOT DISTINCT FROM p_producto_id
       AND r.categoria_id IS NOT DISTINCT FROM p_categoria_id
       AND r.vigente_desde = v_desde;
    IF FOUND AND v_igual.porcentaje = p_porcentaje AND v_igual.vigente_hasta IS NOT DISTINCT FROM p_vigente_hasta THEN
      RETURN v_igual.id;
    END IF;
    RAISE EXCEPTION 'Ya hay una regla igual que rige desde el % con % %%: editala o dala de baja antes de cargar otra',
      to_char(v_desde, 'DD/MM/YYYY'), replace(COALESCE(v_igual.porcentaje, 0)::text, '.', ',')
      USING ERRCODE = '23505';
  END;
END;
$function$;

DO $desactivar$
DECLARE
  v_def text := pg_get_functiondef('public.desactivar_comision_regla(bigint)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  IF v_r.baja_desde IS NOT NULL THEN
    RETURN;
  END IF;
$a$,
$n$  -- COM-1 (#1551, D2): darse de baja la regla propia también es fijarse el %.
  IF v_r.preventista_id IS NOT NULL AND v_r.preventista_id = auth.uid() THEN
    RAISE EXCEPTION 'Nadie se fija su propio porcentaje de comisión: tu regla la tiene que dar de baja otro admin'
      USING ERRCODE = '42501';
  END IF;
  IF v_r.baja_desde IS NOT NULL THEN
    RETURN;
  END IF;
$n$, 1, 'desactivar_comision_regla: la propia');
  EXECUTE v_def;
END
$desactivar$;

-- La pantalla de liquidar: con qué % se calculó cada parte y quién lo cargó.
DO $liquidacion_json$
DECLARE
  v_def text := pg_get_functiondef('public._liquidacion_json(public.empleados,date,date,numeric)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$           'base', COALESCE(round(sum(l.base) FILTER (WHERE l.tipo = 'inicial'), 2), 0),
$a$,
$n$           'base', COALESCE(round(sum(l.base) FILTER (WHERE l.tipo = 'inicial'), 2), 0),
           -- COM-1 (#1551, D2): cada % con que se calculó lo pendiente, y quién lo
           -- dejó como está y cuándo, de un mismo momento. Una regla: el último alta
           -- o cambio de su % en la auditoría (sin ninguna fila en la auditoría, de
           -- antes de la migración, su usuario_id y su created_at: entonces la
           -- edición no tocaba usuario_id; con filas pero sin la del %, la fecha
           -- del alta y nadie). El % por defecto: la vigencia del mes del pedido
           -- (usuario_id y actualizado_en, los escribe juntos el upsert). El rol
           -- al vender, una vez por pedido (COM-2), y por vendedor si no cambió.
           'porcentajes', COALESCE((
             WITH x AS (
               SELECT i.pct, i.regla_id, i.pedido_id, p.usuario_id, p.sucursal_id, p.fecha,
                      COALESCE(p.vendido_at, p.created_at) AS vendido,
                      sum(i.base) AS base, sum(i.comision) AS comision
                 FROM l i
                 JOIN pedidos p ON p.id = i.pedido_id
                WHERE i.tipo = 'inicial'
                GROUP BY i.pct, i.regla_id, i.pedido_id, p.usuario_id, p.sucursal_id, p.fecha, p.vendido_at, p.created_at
             ),
             v AS (
               SELECT u.usuario_id, u.sucursal_id, public._actua_como_preventista(u.usuario_id, u.sucursal_id) AS hoy,
                      EXISTS (SELECT 1 FROM perfil_rol_cambios c WHERE c.usuario_id = u.usuario_id) AS cambio
                 FROM (SELECT DISTINCT x.usuario_id, x.sucursal_id FROM x WHERE x.regla_id IS NULL) u
             ),
             -- La vigencia de cada sucursal y mes, una vez (no por pedido).
             vm AS (
               SELECT m.sucursal_id, m.mes, vg.vigente_desde
                 FROM (SELECT DISTINCT x.sucursal_id, date_trunc('month', x.fecha)::date AS mes
                         FROM x WHERE x.regla_id IS NULL) m
                 LEFT JOIN LATERAL (
                   SELECT y.vigente_desde FROM comision_pct_vigencias y
                    WHERE y.sucursal_id = m.sucursal_id AND y.vigente_desde <= m.mes
                    ORDER BY y.vigente_desde DESC LIMIT 1) vg ON true
             ),
             g AS (
               SELECT x.pct, x.regla_id,
                      CASE WHEN x.regla_id IS NOT NULL THEN NULL
                           WHEN v.cambio THEN public._actua_como_preventista_al(x.usuario_id, x.sucursal_id, x.vendido)
                           ELSE v.hoy END AS es_preventista,
                      vm.sucursal_id AS vig_sucursal, vm.vigente_desde AS vig_desde,
                      count(DISTINCT x.pedido_id) AS pedidos, sum(x.base) AS base, sum(x.comision) AS comision
                 FROM x
                 LEFT JOIN v ON v.usuario_id = x.usuario_id AND v.sucursal_id = x.sucursal_id AND x.regla_id IS NULL
                 LEFT JOIN vm ON vm.sucursal_id = x.sucursal_id AND vm.mes = date_trunc('month', x.fecha)::date
                             AND x.regla_id IS NULL
                GROUP BY 1, 2, 3, 4, 5
             )
             SELECT jsonb_agg(jsonb_build_object(
                      'pct', g.pct, 'regla_id', g.regla_id,
                      'origen', CASE WHEN g.regla_id IS NULL THEN 'por_defecto' ELSE 'regla' END,
                      'rol', CASE WHEN g.regla_id IS NOT NULL THEN NULL
                                  WHEN g.es_preventista THEN 'preventista' ELSE 'resto' END,
                      'cargado_por', pf.nombre,
                      'cargado_el', (q.cuando AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                      'pedidos', g.pedidos, 'base', round(g.base, 2), 'comision', round(g.comision, 2))
                    ORDER BY g.base DESC, g.pct)
               FROM g
               LEFT JOIN comision_reglas r ON r.id = g.regla_id
               LEFT JOIN comision_pct_vigencias cv ON cv.sucursal_id = g.vig_sucursal AND cv.vigente_desde = g.vig_desde
               LEFT JOIN LATERAL (
                 SELECT a.usuario_id, a.created_at FROM audit_logs a
                  WHERE a.tabla = 'comision_reglas' AND a.registro_id = r.id::text
                    AND (a.accion = 'INSERT' OR (a.accion = 'UPDATE' AND 'porcentaje' = ANY(a.campos_modificados)))
                  ORDER BY a.created_at DESC, a.id DESC LIMIT 1) au ON g.regla_id IS NOT NULL
               -- Sin ninguna fila en la auditoría (anterior a la migración y nunca
               -- tocada), su usuario_id y su created_at son los del alta. Con filas
               -- pero ninguna del %, quién no se sabe: la fecha del alta, sin nombre.
               LEFT JOIN LATERAL (
                 SELECT true AS hay FROM audit_logs a2
                  WHERE a2.tabla = 'comision_reglas' AND a2.registro_id = r.id::text
                  LIMIT 1) aa ON g.regla_id IS NOT NULL AND au.created_at IS NULL
               CROSS JOIN LATERAL (
                 SELECT CASE WHEN g.regla_id IS NULL THEN cv.usuario_id
                             WHEN au.created_at IS NOT NULL THEN au.usuario_id
                             WHEN aa.hay THEN NULL
                             ELSE r.usuario_id END AS quien,
                        CASE WHEN g.regla_id IS NULL THEN cv.actualizado_en
                             WHEN au.created_at IS NOT NULL THEN au.created_at
                             ELSE r.created_at END AS cuando) q
               LEFT JOIN perfiles pf ON pf.id = q.quien), '[]'::jsonb),
$n$, 1, '_liquidacion_json: los porcentajes');
  EXECUTE v_def;
END
$liquidacion_json$;

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._comision_lineas(bigint[])', '4563ea3111bbc6ee675bf77fdad882a9'),
    ('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)', 'f7feabef61bac55296da4ba8624407b6'),
    ('public.desactivar_comision_regla(bigint)', '098efc23c0d9277f15d75e7cd731ad3c'),
    ('public._liquidacion_json(public.empleados,date,date,numeric)', 'f172838f655762a269cae6e34a1c8056'),
    ('public._rol_al_momento(uuid,timestamptz)', '6d88a66fbc6248ee0044f1435ec6d50b'),
    ('public._actua_como_preventista_al(uuid,bigint,timestamptz)', 'b732b8a4a9e7d7410816592f6f3598de'),
    ('public.perfiles_anota_cambio_de_rol()', 'c79627f67259228cfbac0856fe6906b5'),
    ('public.audit_comision_reglas()', 'a3ce2ae7bdaa85d10047af2fc8eaa34b'),
    ('public.pedidos_vendido_at()', '65b1ef637c9062c7ea640f1443075859')
  ) AS t(f, h) LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % no quedó como se esperaba (md5 %)', r.f, v;
    END IF;
  END LOOP;
  -- search_path terminado en pg_temp; grants: las RPC de authenticated (sin
  -- anon) y las de server sin ninguno de los tres.
  FOR r IN SELECT * FROM (VALUES
    ('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)', true),
    ('public.desactivar_comision_regla(bigint)', true),
    ('public._rol_al_momento(uuid,timestamptz)', false),
    ('public._actua_como_preventista_al(uuid,bigint,timestamptz)', false),
    ('public.perfiles_anota_cambio_de_rol()', false),
    ('public.audit_comision_reglas()', false),
    ('public.pedidos_vendido_at()', false)
  ) AS t(f, rpc) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                    WHERE p.oid = r.f::regprocedure AND c LIKE 'search_path=%pg_temp') THEN
      RAISE EXCEPTION 'mig NNN · % sin search_path terminado en pg_temp', r.f;
    END IF;
    IF has_function_privilege('anon', r.f, 'EXECUTE')
       OR has_function_privilege('authenticated', r.f, 'EXECUTE') IS DISTINCT FROM r.rpc THEN
      RAISE EXCEPTION 'mig NNN · % con grants inesperados', r.f;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.perfil_rol_cambios', 'SELECT')
     OR has_table_privilege('anon', 'public.perfil_rol_cambios', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · perfil_rol_cambios quedó legible por REST';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.comision_reglas'::regclass
                  AND tgname = 'audit_comision_reglas' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'mig NNN · comision_reglas sin auditoría';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.pedidos'::regclass
                  AND tgname = 'trg_pedidos_vendido_at' AND NOT tgisinternal)
     OR has_column_privilege('authenticated', 'public.pedidos', 'vendido_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.pedidos', 'vendido_at', 'INSERT') THEN
    RAISE EXCEPTION 'mig NNN · pedidos.vendido_at sin su trigger o escribible por REST';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.perfiles'::regclass
                  AND tgname = 'trg_perfiles_anota_cambio_de_rol' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'mig NNN · perfiles sin el historial de rol';
  END IF;
END
$pos$;

COMMIT;
