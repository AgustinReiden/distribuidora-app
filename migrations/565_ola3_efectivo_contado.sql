-- =========================================================================
-- NNN · OLA 3 · EL EFECTIVO SE CUENTA Y LA DIFERENCIA SALE SOLA (parte «efectivo» de #1730)
-- (ola 3 de #1603, #1690; las transferencias a verificar van en otra migración)
--
-- Se aplica en LF, sobre la 564. Ensayo: scripts/test-ola3-efectivo-contado.sql (sin esta migración
-- falla; con ella, ENSAYO OK).
--
-- Decisiones del dueño (30/11 y 01/12, comentarios de #1730) que aplica:
--   · Quien recibe la plata (encargado o admin) carga en el cierre el EFECTIVO CONTADO, y se guarda
--     en la rendición (rendiciones_control.efectivo_contado). La diferencia (a entregar − contado) se
--     calcula sola: si no es 0, la rendición queda en disconformidad por el número, no por elección.
--     Ejemplo: a entregar $ 100.000, contado $ 95.000 → disconformidad por $ 5.000.
--   · Punto 5: al resolver se reparte EXACTAMENTE la diferencia. Lo imputado a personas (el
--     movimiento `faltante`, como hoy), un gasto que no se cargó y lo que no se imputa a nadie, que
--     es un gasto del rubro «Faltantes de caja» (causal robo_perdida) por el monto exacto y con la
--     nota obligatoria. Más o menos se rechaza con el motivo: con $ 5.000 de diferencia, imputar
--     $ 8.000 se rechaza.
--   · Punto 1: el SOBRANTE (contado > a entregar) se asienta como «sobrante de caja», por el monto
--     exacto y con la nota obligatoria: una línea de la resolución con causal 'sobrante', sin gasto
--     ni movimiento. Ejemplo: a entregar $ 100.000, contado $ 100.500 → sobrante $ 500.
--     Decisión del dueño (01/12, tarde): el sobrante es INFORMATIVO, no un ingreso: no entra al gerencial
--     ni al estado de resultados. Se ve en el resumen del mes de Rendiciones (diferencias_caja_mes, abajo).
--   · Todo se deshace junto con deshacer_resolucion_rendicion (la línea del sobrante se anula; no
--     tiene gasto que anular).
--   · Punto 2: una rendición confirmada no se corrige por abajo: confirmar_rendicion sobre una
--     confirmada se rechaza («Editar cierre» de una confirmada ya no existe): se reabre («Reabrir
--     control») y se vuelve a cerrar con el número contado. Los otros caminos que mueven el efectivo
--     a entregar (cobros, gastos, pagos al personal, faltantes) ya lo rechazaban con la rendición
--     cerrada; el ensayo lo verifica. «Editar cierre» de una disconformidad (del admin, T5) sigue:
--     carga el contado de nuevo y la rendición sigue en disconformidad hasta resolverla.
--   · Corregir lo contado (decisión del dueño 01/12): en «Editar cierre» de una disconformidad (también
--     tras «Deshacer resolución») sólo el admin cambia el contado, con motivo obligatorio y hasta 7 días
--     después del día de la rendición (_tablero_hoy()). Lo que se contó primero queda en
--     efectivo_contado_original, con el motivo, quién y cuándo (y audit_logs guarda cada cambio).
--   · Punto 3: un cierre SIN el efectivo contado (un PWA de antes) se rechaza con «Actualizá la app
--     para cerrar la rendición». La firma no cambia: el número viaja en p_gastos_rendicion
--     (efectivo_contado), así no hay dos sobrecargas (PGRST203).
--   · A entregar negativo (decisión del dueño 01/12): si los gastos y los pagos de la rendición superan
--     lo cobrado en efectivo, el cierre se rechaza diciendo por cuánto; lo que el chofer pagó de su
--     bolsillo se carga como gasto de «Un empleado». La resolución con número también. Una
--     disconformidad de antes, sin número, se resuelve como siempre (en prod el 01/12: 0 abiertas y 0
--     disconformidades con el efectivo a entregar negativo).
--   · Quién reabre una confirmada (decisión del dueño 01/12, desmarcar_rendicion_controlada): un admin,
--     cualquiera (también la suya); un encargado, sólo la que cerró él y hasta 7 días después del día de la
--     rendición; siempre con MOTIVO (p_motivo: la firma pasa a (date, uuid, text) y la vieja se borra; un
--     PWA de antes llega sin motivo y se rechaza). Lo que se contó no se pierde: antes del DELETE queda en
--     rendicion_reaperturas (contado vigente y original, quién la había cerrado, quién la reabre, cuándo y
--     por qué), y al volver a cerrarla con otro número queda como efectivo_contado_original con ese motivo.
--   · El chofer ve en su rendición lo contado, la diferencia y, si el admin lo corrigió, lo que se contó
--     primero y el motivo (decisión del dueño 01/12).
--   · Punto 4: las disconformidades que ya existen sin número (2 en prod el 01/12) se resuelven como
--     hoy: resolver_rendicion con efectivo_contado NULL sigue el camino de siempre (el tope es el
--     efectivo a entregar y las líneas son opcionales).
--
--   · Deshacer una resuelta de antes del número (1 en prod el 01/12) la devuelve a disconformidad sin
--     el contado: se vuelve a resolver con las reglas viejas. No cambia.
--
-- PREMISAS: el md5 de prosrc de cada función que se parchea (los de prod el 01/12, tras la 564), los
-- CHECK de rendicion_faltantes que se cambian y que la columna nueva no exista.
--
-- LOCKS: ACCESS EXCLUSIVE (por el ALTER) sobre rendiciones_control y rendicion_faltantes, con
-- lock_timeout. Ningún orden de locks de las funciones cambia.
--
-- Revertir: cada función a su cuerpo de la 564 (está en el ledger), obtener_resumen_rendiciones sin
-- efectivo_contado, DROP de _plata_texto y de diferencias_caja_mes, los CHECK de rendicion_faltantes como estaban (si no hay
-- líneas 'sobrante') y DROP COLUMN rendiciones_control.efectivo_contado.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.rendiciones_control IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.rendicion_faltantes IN ACCESS EXCLUSIVE MODE;

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)',           '1f928a069a53303fc73fefad248bf409'),
    ('public.resolver_rendicion(date,uuid,text,jsonb)',                 'ed489d125d45b013ab4d35e0a094294e'),
    ('public.deshacer_resolucion_rendicion(date,uuid,text)',            '351d40b778a780204c933abe44325da1'),
    ('public.obtener_resumen_rendiciones(date,date,uuid)',              '45d965c488867a553475e518c9a7b5b3'),
    ('public.auditoria_integridad()',                                   'f92aabb8f497eb310b571d0439030ba2'),
    ('public._rendicion_efectivo_a_entregar(bigint,uuid,date)',         '6aeb1b4da9e512527439e57d06643d5d'),
    ('public.desmarcar_rendicion_controlada(date,uuid)',                '0e873465310ccfec8d8493ce1869be78')
  ) AS t(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF to_regprocedure('public._plata_texto(numeric)') IS NOT NULL
     OR to_regprocedure('public._rendicion_motivo_negativo(bigint,uuid,date)') IS NOT NULL
     OR to_regprocedure('public.desmarcar_rendicion_controlada(date,uuid,text)') IS NOT NULL
     OR to_regclass('public.rendicion_reaperturas') IS NOT NULL
     OR to_regprocedure('public.diferencias_caja_mes(date)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'rendiciones_control'
                 AND column_name IN ('efectivo_contado', 'efectivo_contado_original', 'contado_corregido_motivo',
                                     'contado_corregido_por', 'contado_corregido_at')) THEN
    RAISE EXCEPTION 'mig NNN · el efectivo contado ya existe';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
   WHERE conname = 'rendicion_faltantes_causal_check' AND conrelid = 'public.rendicion_faltantes'::regclass;
  IF v IS DISTINCT FROM 'CHECK ((causal = ANY (ARRAY[''empleado''::text, ''robo_perdida''::text, ''gasto_no_cargado''::text])))' THEN
    RAISE EXCEPTION 'mig NNN · el CHECK de las causales cambió (%): armarlo sobre la lista vigente', v;
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
   WHERE conname = 'rendicion_faltantes_gasto' AND conrelid = 'public.rendicion_faltantes'::regclass;
  IF v IS DISTINCT FROM 'CHECK (((causal <> ''empleado''::text) = ((gasto_id IS NOT NULL) AND (empleado_id IS NULL) AND (movimiento_id IS NULL))))' THEN
    RAISE EXCEPTION 'mig NNN · el CHECK rendicion_faltantes_gasto cambió (%)', v;
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.ec_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · Las columnas y los CHECK
-- -------------------------------------------------------------------------
-- Lo que contó quien recibió la plata, al cerrar. NULL: un cierre de antes (o una fila sin cierre).
ALTER TABLE public.rendiciones_control ADD COLUMN efectivo_contado numeric(14,2);
ALTER TABLE public.rendiciones_control ADD CONSTRAINT rendiciones_control_efectivo_contado_valido
  CHECK (efectivo_contado IS NULL OR (efectivo_contado >= 0 AND efectivo_contado <> 'NaN'::numeric));
-- Corregir lo contado: el primer número se conserva, y el último cambio dice por qué, quién y cuándo.
-- Sin FK a perfiles a propósito: rendiciones_control ya tiene dos y una tercera vuelve ambiguos los embeds.
ALTER TABLE public.rendiciones_control ADD COLUMN efectivo_contado_original numeric(14,2);
ALTER TABLE public.rendiciones_control ADD CONSTRAINT rendiciones_control_contado_original_valido
  CHECK (efectivo_contado_original IS NULL OR (efectivo_contado_original >= 0 AND efectivo_contado_original <> 'NaN'::numeric));
ALTER TABLE public.rendiciones_control ADD COLUMN contado_corregido_motivo text;
ALTER TABLE public.rendiciones_control ADD COLUMN contado_corregido_por uuid;
ALTER TABLE public.rendiciones_control ADD COLUMN contado_corregido_at timestamptz;
ALTER TABLE public.rendiciones_control ADD CONSTRAINT rendiciones_control_contado_corregido
  CHECK ((contado_corregido_at IS NULL) = (contado_corregido_motivo IS NULL)
         AND (contado_corregido_at IS NULL) = (efectivo_contado_original IS NULL)
         AND (contado_corregido_motivo IS NULL OR btrim(contado_corregido_motivo) <> ''));
-- Las reaperturas de una rendición cerrada (decisión del dueño 01/12): «Reabrir control» borra la fila
-- de control; acá queda lo que se había contado, quién la había cerrado, quién la reabrió, cuándo y por
-- qué. Sólo de server: sin escritura REST, sin SELECT y sin policies (la leen confirmar_rendicion y los
-- reportes por RPC). Sin FK a perfiles a propósito (embeds).
CREATE TABLE public.rendicion_reaperturas (
  id                        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id               bigint NOT NULL REFERENCES public.sucursales(id),
  transportista_id          uuid NOT NULL,
  fecha                     date NOT NULL,
  estado_anterior           text NOT NULL,
  efectivo_contado          numeric(14,2),
  efectivo_contado_original numeric(14,2),
  controlada_por            uuid,
  reabierta_por             uuid NOT NULL,
  reabierta_at              timestamptz NOT NULL DEFAULT now(),
  motivo                    text NOT NULL,
  CONSTRAINT rendicion_reaperturas_motivo CHECK (btrim(motivo) <> ''),
  CONSTRAINT rendicion_reaperturas_contado_valido
    CHECK ((efectivo_contado IS NULL OR (efectivo_contado >= 0 AND efectivo_contado <> 'NaN'::numeric))
           AND (efectivo_contado_original IS NULL
                OR (efectivo_contado_original >= 0 AND efectivo_contado_original <> 'NaN'::numeric)))
);
CREATE INDEX rendicion_reaperturas_clave ON public.rendicion_reaperturas (sucursal_id, transportista_id, fecha, id);
ALTER TABLE public.rendicion_reaperturas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rendicion_reaperturas FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.rendicion_reaperturas IS
  'Ola 3 (#1730): cada «Reabrir control» de una rendición cerrada, con lo contado, quién y por qué. Sólo de server.';

COMMENT ON COLUMN public.rendiciones_control.efectivo_contado IS
  'Ola 3 (#1730): el efectivo que contó quien recibió la plata al cerrar. La diferencia es el efectivo a entregar (_rendicion_efectivo_a_entregar) menos esto; NULL en los cierres de antes.';

-- La línea del sobrante de caja: sin gasto, sin empleado y sin movimiento, y con su nota.
ALTER TABLE public.rendicion_faltantes DROP CONSTRAINT rendicion_faltantes_causal_check;
ALTER TABLE public.rendicion_faltantes ADD CONSTRAINT rendicion_faltantes_causal_check
  CHECK (causal = ANY (ARRAY['empleado'::text, 'robo_perdida'::text, 'gasto_no_cargado'::text, 'sobrante'::text]));
ALTER TABLE public.rendicion_faltantes DROP CONSTRAINT rendicion_faltantes_gasto;
ALTER TABLE public.rendicion_faltantes ADD CONSTRAINT rendicion_faltantes_gasto
  CHECK ((causal = ANY (ARRAY['robo_perdida'::text, 'gasto_no_cargado'::text]))
         = ((gasto_id IS NOT NULL) AND (empleado_id IS NULL) AND (movimiento_id IS NULL)));
ALTER TABLE public.rendicion_faltantes ADD CONSTRAINT rendicion_faltantes_sobrante
  CHECK (causal <> 'sobrante'
         OR (gasto_id IS NULL AND empleado_id IS NULL AND movimiento_id IS NULL
             AND btrim(COALESCE(observacion, '')) <> ''));

-- -------------------------------------------------------------------------
-- 2 · La plata en un mensaje: «$ 5.000,00»
-- -------------------------------------------------------------------------
CREATE FUNCTION public._plata_texto(p_monto numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $f$
  SELECT CASE WHEN p_monto < 0 THEN '-' ELSE '' END || '$ '
         || translate(to_char(abs(round(p_monto, 2)), 'FM999,999,999,999,990.00'), ',.', '.,');
$f$;
REVOKE ALL ON FUNCTION public._plata_texto(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._plata_texto(numeric) TO service_role;

-- -------------------------------------------------------------------------
-- 2b · Por qué no se cierra una rendición con el efectivo a entregar negativo, y qué hacer: si hay pagos
--      al personal con esa plata, revertirlos; lo que el chofer pagó de su bolsillo va como gasto de «Un
--      empleado», y si el chofer no tiene ficha de empleado, antes hay que darlo de alta en Personal.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._rendicion_motivo_negativo(p_sucursal_id bigint, p_transportista_id uuid, p_fecha date)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT 'Los gastos y los pagos de esta rendición superan en '
         || public._plata_texto(-public._rendicion_efectivo_a_entregar(p_sucursal_id, p_transportista_id, p_fecha))
         || ' lo cobrado en efectivo: no se puede cerrar así.'
         || CASE WHEN pp.total > 0
                 THEN ' Si es por un pago al personal (' || public._plata_texto(pp.total)
                      || '), revertilo en Personal y pagalo desde la oficina.'
                 ELSE '' END
         || CASE WHEN EXISTS (SELECT 1 FROM empleados e WHERE e.usuario_id = p_transportista_id AND e.activo)
                 THEN ' Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado» (se le devuelve con el sueldo).'
                 ELSE ' Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado»: antes hay que darlo de alta en Personal (no tiene ficha de empleado).' END
    FROM (SELECT COALESCE(-sum(m.monto), 0) AS total
            FROM empleado_movimientos m
           WHERE m.rendicion_sucursal_id = p_sucursal_id AND m.rendicion_transportista_id = p_transportista_id
             AND m.rendicion_fecha = p_fecha AND m.tipo = 'pago') pp;
$f$;
REVOKE ALL ON FUNCTION public._rendicion_motivo_negativo(bigint, uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._rendicion_motivo_negativo(bigint, uuid, date) TO service_role;

-- -------------------------------------------------------------------------
-- 3 · confirmar_rendicion: el contado, el estado por el número y la confirmada no se corrige
-- -------------------------------------------------------------------------
DO $confirmar$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    E'  v_previa       public.altas_por_clave%ROWTYPE;\nBEGIN',
    E'  v_previa       public.altas_por_clave%ROWTYPE;\n'
    '  -- Ola 3 (#1730): el efectivo contado y la diferencia.\n'
    '  v_contado      numeric;\n'
    '  v_a_entregar   numeric;\n'
    '  v_dif          numeric;\n'
    '  v_estado_num   text;\n'
    '  v_contado_antes numeric;\n'
    '  v_motivo_contado text;\n'
    '  v_fila_nueva   boolean;\n'
    '  v_reap         public.rendicion_reaperturas%ROWTYPE;\n'
    'BEGIN', 1);

  -- La confirmada no se corrige por abajo: se reabre. Después de la clave (el reintento recibe el
  -- control que entró) y de la guarda de la resuelta.
  v_def := pg_temp.ec_parche(v_def,
    '  -- 2c · #1547 (REN-2): una rendición nueva tiene algo que rendir',
    E'  -- 2d · Ola 3 (#1730, decisión del dueño 01/12): una rendición confirmada no se corrige por abajo\n'
    '  --      («Editar cierre» de una confirmada): se reabre y se vuelve a cerrar con el efectivo contado.\n'
    '  IF EXISTS (SELECT 1 FROM rendiciones_control rc\n'
    '              WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id\n'
    '                AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''confirmada'') THEN\n'
    '    RAISE EXCEPTION ''Esta rendición ya está confirmada: para corregirla, reabrila («Reabrir control») y volvé a cerrarla con el efectivo contado''\n'
    '      USING ERRCODE = ''42501'';\n'
    '  END IF;\n\n'
    '  -- 2c · #1547 (REN-2): una rendición nueva tiene algo que rendir', 1);

  -- El contado: obligatorio (un PWA de antes no lo manda), un número al centavo y no negativo.
  v_def := pg_temp.ec_parche(v_def,
    E'  v_huella_falt  := p_gastos_rendicion->>''huella_faltantes'';\n',
    E'  v_huella_falt  := p_gastos_rendicion->>''huella_faltantes'';\n\n'
    '  -- 3b · Ola 3 (#1730, decisión del dueño 01/12): el efectivo que contó quien recibe la plata.\n'
    '  --      Sin él (un PWA de antes) no se cierra: la diferencia sale de ese número.\n'
    '  IF jsonb_typeof(COALESCE(p_gastos_rendicion->''efectivo_contado'', ''null'')) = ''null'' THEN\n'
    '    RAISE EXCEPTION ''Actualizá la app para cerrar la rendición: ahora se carga el efectivo contado''\n'
    '      USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  IF jsonb_typeof(p_gastos_rendicion->''efectivo_contado'') <> ''number'' THEN\n'
    '    RAISE EXCEPTION ''El efectivo contado viene con un formato inválido'' USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  v_contado := (p_gastos_rendicion->>''efectivo_contado'')::numeric;\n'
    '  IF v_contado < 0 THEN\n'
    '    RAISE EXCEPTION ''El efectivo contado no puede ser negativo'' USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  IF v_contado > 999999999999.99 THEN\n'
    '    RAISE EXCEPTION ''El efectivo contado es demasiado grande'' USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  IF round(v_contado, 2) <> v_contado THEN\n'
    '    RAISE EXCEPTION ''El efectivo contado va al centavo: %'', v_contado USING ERRCODE = ''22023'';\n'
    '  END IF;\n', 1);

  -- El estado sale del número, con los gastos del cierre ya guardados (el paso 7 los cambia).
  v_def := pg_temp.ec_parche(v_def,
    '  -- 8 · el control, como hasta ahora',
    E'  -- 7b · Ola 3 (#1730): la diferencia es el efectivo a entregar (la cuenta de la tarjeta, con los\n'
    '  --      gastos de este cierre) menos lo contado. Si no es 0, queda en disconformidad; una que ya\n'
    '  --      estaba en disconformidad («Editar cierre» del admin) sigue en disconformidad hasta resolverla.\n'
    '  --      El estado que manda el front tiene que ser el mismo: si no, vio otro número.\n'
    '  v_a_entregar := public._rendicion_efectivo_a_entregar(v_sucursal_id, p_transportista_id, p_fecha);\n'
    '  -- A entregar negativo (decisión del dueño 01/12): los gastos y los pagos superan lo cobrado en\n'
    '  -- efectivo. No se cierra: lo pagado de su bolsillo se carga como gasto de «Un empleado».\n'
    '  IF v_a_entregar < 0 THEN\n'
    '    RAISE EXCEPTION ''%'', public._rendicion_motivo_negativo(v_sucursal_id, p_transportista_id, p_fecha)\n'
    '      USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  v_dif := round(v_a_entregar - v_contado, 2);\n'
    '  v_estado_num := CASE\n'
    '    WHEN EXISTS (SELECT 1 FROM rendiciones_control rc\n'
    '                  WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id\n'
    '                    AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') THEN ''disconformidad''\n'
    '    WHEN v_dif = 0 THEN ''confirmada''\n'
    '    ELSE ''disconformidad'' END;\n'
    '  IF v_estado_num <> p_estado THEN\n'
    '    RAISE EXCEPTION ''Con % contados y % a entregar la rendición queda %: tocá Refrescar y volvé a abrir el cierre'',\n'
    '      public._plata_texto(v_contado), public._plata_texto(v_a_entregar),\n'
    '      CASE v_estado_num WHEN ''confirmada'' THEN ''confirmada'' ELSE ''en disconformidad'' END\n'
    '      USING ERRCODE = ''22023'';\n'
    '  END IF;\n\n'
    '  -- 8 · el control, como hasta ahora', 1);

  -- Corregir lo contado de una disconformidad (decisión del dueño 01/12).
  v_def := pg_temp.ec_parche(v_def,
    '  -- 8 · el control, como hasta ahora',
    E'  -- 7c · Ola 3 (#1730, decisión del dueño 01/12): cambiar lo contado de una disconformidad («Editar cierre»,\n'
    '  --      también tras deshacer la resolución; sólo el admin: la guarda 2 bis) lleva el motivo y va hasta\n'
    '  --      7 días después del día de la rendición. Lo que se contó primero se conserva abajo.\n'
    '  SELECT rc.efectivo_contado INTO v_contado_antes FROM rendiciones_control rc\n'
    '   WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id\n'
    '     AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'';\n'
    '  IF v_contado_antes IS NOT NULL AND v_contado_antes <> v_contado THEN\n'
    '    IF p_fecha < public._tablero_hoy() - 7 THEN\n'
    '      RAISE EXCEPTION ''El efectivo contado de la rendición del % ya no se corrige: se puede hasta 7 días después (hasta el %)'',\n'
    '        to_char(p_fecha, ''DD/MM/YYYY''), to_char(p_fecha + 7, ''DD/MM/YYYY'') USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '    v_motivo_contado := NULLIF(btrim(p_gastos_rendicion->>''motivo_contado''), '''');\n'
    '    IF v_motivo_contado IS NULL THEN\n'
    '      RAISE EXCEPTION ''Cambiaste el efectivo contado (de % a %): escribí el motivo'',\n'
    '        public._plata_texto(v_contado_antes), public._plata_texto(v_contado) USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '  END IF;\n\n'
    '  -- 8 · el control, como hasta ahora', 1);

  v_def := pg_temp.ec_parche(v_def,
    E'  RETURN v_id;\nEND;',
    E'  -- 8b · Ola 3 (#1730): la corrección de lo contado: el primer número, el motivo, quién y cuándo.\n'
    '  IF v_motivo_contado IS NOT NULL THEN\n'
    '    UPDATE rendiciones_control\n'
    '       SET efectivo_contado_original = COALESCE(efectivo_contado_original, v_contado_antes),\n'
    '           contado_corregido_motivo = v_motivo_contado,\n'
    '           contado_corregido_por = auth.uid(),\n'
    '           contado_corregido_at = now()\n'
    '     WHERE id = v_id;\n'
    '  END IF;\n\n'
    '  -- 8c · Ola 3 (#1730, decisión del dueño 01/12): volver a cerrar una que se reabrió conserva lo que se\n'
    '  --      contó antes (rendicion_reaperturas): si cambió, queda como el original, con el motivo de la\n'
    '  --      reapertura, quién y cuándo.\n'
    '  IF v_fila_nueva AND v_motivo_contado IS NULL THEN\n'
    '    SELECT * INTO v_reap FROM rendicion_reaperturas r\n'
    '     WHERE r.sucursal_id = v_sucursal_id AND r.transportista_id = p_transportista_id AND r.fecha = p_fecha\n'
    '     ORDER BY r.id DESC LIMIT 1;\n'
    '    IF FOUND AND COALESCE(v_reap.efectivo_contado_original, v_reap.efectivo_contado) IS NOT NULL\n'
    '       AND (v_reap.efectivo_contado_original IS NOT NULL OR v_reap.efectivo_contado <> v_contado) THEN\n'
    '      UPDATE rendiciones_control\n'
    '         SET efectivo_contado_original = COALESCE(v_reap.efectivo_contado_original, v_reap.efectivo_contado),\n'
    '             contado_corregido_motivo = ''Reabierta: '' || v_reap.motivo,\n'
    '             contado_corregido_por = v_reap.reabierta_por,\n'
    '             contado_corregido_at = v_reap.reabierta_at\n'
    '       WHERE id = v_id;\n'
    '    END IF;\n'
    '  END IF;\n\n'
    '  RETURN v_id;\nEND;', 1);

  v_def := pg_temp.ec_parche(v_def,
    E'  RETURNING id INTO v_id;\n',
    E'  RETURNING id, (xmax = 0) INTO v_id, v_fila_nueva;\n', 1);

  v_def := pg_temp.ec_parche(v_def,
    '    fecha, transportista_id, sucursal_id, estado, observaciones,',
    '    fecha, transportista_id, sucursal_id, estado, observaciones, efectivo_contado,', 1);
  v_def := pg_temp.ec_parche(v_def,
    '    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones,',
    '    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones, v_contado,', 1);
  v_def := pg_temp.ec_parche(v_def,
    '        observaciones = EXCLUDED.observaciones,',
    E'        observaciones = EXCLUDED.observaciones,\n'
    '        efectivo_contado = EXCLUDED.efectivo_contado,', 1);
  EXECUTE v_def;
END
$confirmar$;

-- -------------------------------------------------------------------------
-- 4 · resolver_rendicion: se reparte exactamente la diferencia, y el sobrante
-- -------------------------------------------------------------------------
DO $resolver$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    E'  v_previa       public.altas_por_clave%ROWTYPE;\nBEGIN',
    E'  v_previa       public.altas_por_clave%ROWTYPE;\n'
    '  -- Ola 3 (#1730): el efectivo contado y lo que hay que repartir.\n'
    '  v_contado      numeric;\n'
    '  v_a_entregar   numeric;\n'
    '  v_dif          numeric;\n'
    '  v_suma         numeric;\n'
    'BEGIN', 1);
  v_def := pg_temp.ec_parche(v_def,
    E'l->>''causal'' NOT IN (''empleado'', ''robo_perdida'', ''gasto_no_cargado'')',
    E'l->>''causal'' NOT IN (''empleado'', ''robo_perdida'', ''gasto_no_cargado'', ''sobrante'')', 1);
  v_def := pg_temp.ec_parche(v_def,
    '  SELECT id, estado, observaciones',
    '  SELECT id, estado, observaciones, efectivo_contado', 1);
  v_def := pg_temp.ec_parche(v_def,
    '    INTO v_id, v_estado, v_obs_previas',
    '    INTO v_id, v_estado, v_obs_previas, v_contado', 1);

  v_def := pg_temp.ec_parche(v_def,
    E'  IF jsonb_array_length(v_lineas) > 0 THEN\n',
    E'  -- 8b · Ola 3 (#1730, decisiones del dueño 01/12): con el efectivo contado, lo que se reparte es\n'
    '  --      EXACTAMENTE la diferencia (el efectivo a entregar de hoy menos lo contado). Si falta plata:\n'
    '  --      empleados, gastos que no se cargaron y lo que no se imputa a nadie (un gasto de «Faltantes\n'
    '  --      de caja», con su nota). Si sobra: el sobrante de caja, con su nota. Una disconformidad de\n'
    '  --      antes, sin el número, se resuelve como siempre (el tope del paso 9).\n'
    '  v_suma := COALESCE((SELECT sum(round((l->>''monto'')::numeric, 2)) FROM jsonb_array_elements(v_lineas) l), 0);\n'
    '  IF v_contado IS NULL THEN\n'
    '    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lineas) l WHERE l->>''causal'' = ''sobrante'') THEN\n'
    '      RAISE EXCEPTION ''El sobrante de caja se asienta en una rendición cerrada con el efectivo contado'' USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '  ELSE\n'
    '    v_a_entregar := public._rendicion_efectivo_a_entregar(v_sucursal_id, p_transportista_id, p_fecha);\n'
    '    IF v_a_entregar < 0 THEN\n'
    '      RAISE EXCEPTION ''% Para resolverla, corregí antes el cierre («Editar cierre»).'',\n'
    '        public._rendicion_motivo_negativo(v_sucursal_id, p_transportista_id, p_fecha) USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '    v_dif := round(v_a_entregar - v_contado, 2);\n'
    '    IF v_dif > 0 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_lineas) l WHERE l->>''causal'' = ''sobrante'') THEN\n'
    '      RAISE EXCEPTION ''Faltan %: no hay sobrante que asentar (a entregar %, contado %)'',\n'
    '        public._plata_texto(v_dif), public._plata_texto(v_a_entregar), public._plata_texto(v_contado) USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '    IF v_dif < 0 AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_lineas) l WHERE l->>''causal'' <> ''sobrante'') THEN\n'
    '      RAISE EXCEPTION ''Sobran %: no hay faltante que imputar, se asienta como sobrante de caja (a entregar %, contado %)'',\n'
    '        public._plata_texto(-v_dif), public._plata_texto(v_a_entregar), public._plata_texto(v_contado) USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '    IF v_suma <> abs(v_dif) THEN\n'
    '      RAISE EXCEPTION ''Hay que repartir exactamente % (a entregar %, contado %) y lo cargado suma %. Ejemplo: a entregar $ 100.000 y contado $ 95.000: se reparten $ 5.000; imputar $ 8.000 se rechaza'',\n'
    '        public._plata_texto(abs(v_dif)), public._plata_texto(v_a_entregar), public._plata_texto(v_contado),\n'
    '        public._plata_texto(v_suma) USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lineas) l\n'
    '                WHERE l->>''causal'' IN (''robo_perdida'', ''sobrante'')\n'
    '                  AND btrim(COALESCE(l->>''observacion'', '''')) = '''') THEN\n'
    '      RAISE EXCEPTION ''Lo que no se imputa a nadie (faltante o sobrante de caja) lleva una nota: escribí por qué'' USING ERRCODE = ''22023'';\n'
    '    END IF;\n'
    '  END IF;\n\n'
    '  IF jsonb_array_length(v_lineas) > 0 THEN\n', 1);

  -- Con el número, el tope es el de arriba (exacto); sin él, el de siempre.
  v_def := pg_temp.ec_parche(v_def,
    '    IF round(v_disponible - ',
    '    IF v_contado IS NULL AND round(v_disponible - ', 1);

  -- La línea del sobrante no tiene gasto ni movimiento: sólo la línea.
  v_def := pg_temp.ec_parche(v_def,
    E'    ELSE\n      IF v_l->>''causal'' = ''robo_perdida'' THEN',
    E'    ELSIF v_l->>''causal'' <> ''sobrante'' THEN\n      IF v_l->>''causal'' = ''robo_perdida'' THEN', 1);
  EXECUTE v_def;
END
$resolver$;

-- -------------------------------------------------------------------------
-- 5 · deshacer_resolucion_rendicion: la línea del sobrante no tiene gasto que anular
-- -------------------------------------------------------------------------
DO $deshacer$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.deshacer_resolucion_rendicion(date,uuid,text)'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    E'    ELSE\n      PERFORM public._anular_gasto(v_f.gasto_id,',
    E'    ELSIF v_f.gasto_id IS NOT NULL THEN\n'
    '      -- Ola 3 (#1730): el sobrante de caja es sólo la línea; ya quedó anulada arriba. Una resuelta de\n'
    '      -- antes del número (efectivo_contado NULL) vuelve a disconformidad sin número: se resuelve otra\n'
    '      -- vez con las reglas viejas (tope = efectivo a entregar), a propósito.\n'
    '      PERFORM public._anular_gasto(v_f.gasto_id,', 1);
  EXECUTE v_def;
END
$deshacer$;

-- -------------------------------------------------------------------------
-- 6 · obtener_resumen_rendiciones: el efectivo contado, al final (cambia el RETURNS TABLE: DROP y
--     CREATE; un bundle viejo no lo lee)
-- -------------------------------------------------------------------------
DO $resumen$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.obtener_resumen_rendiciones(date,date,uuid)'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    'huella_pagos_personal text, huella_faltantes text)',
    'huella_pagos_personal text, huella_faltantes text, efectivo_contado numeric, controlada_por_id uuid, '
    'efectivo_contado_original numeric, contado_corregido_motivo text)', 1);
  v_def := pg_temp.ec_parche(v_def,
    E'''faltante'')::text AS huella_faltantes\n',
    E'''faltante'')::text AS huella_faltantes,\n'
    '    -- Ola 3 (#1730): lo que contó quien recibió la plata (NULL en un cierre de antes).\n'
    '    rc.efectivo_contado::numeric AS efectivo_contado,\n'
    '    -- Ola 3 (#1730): quién la cerró, para que el front ofrezca «Reabrir control» sólo a quien puede.\n'
    '    rc.controlada_por AS controlada_por_id,\n'
    '    -- La corrección de lo contado (decisión del dueño 01/12: el chofer también la ve; no hay datos de\n'
    '    -- clientes): lo que se contó primero y el motivo.\n'
    '    rc.efectivo_contado_original::numeric AS efectivo_contado_original,\n'
    '    rc.contado_corregido_motivo::text AS contado_corregido_motivo\n', 1);
  v_def := pg_temp.ec_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.obtener_resumen_rendiciones(date, date, uuid);
  EXECUTE v_def;
END
$resumen$;
REVOKE ALL ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 6b · desmarcar_rendicion_controlada («Reabrir control»): un encargado reabre sólo la que cerró él
--      (decisión del dueño 01/12); un admin, cualquiera. La regla de la propia rendición sigue.
-- -------------------------------------------------------------------------
DO $desmarcar$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.desmarcar_rendicion_controlada(date,uuid)'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    E'  v_sucursal_id BIGINT;\nBEGIN',
    E'  v_sucursal_id BIGINT;\n'
    '  v_rol_cerro    text;\n'
    'BEGIN', 1);
  v_def := pg_temp.ec_parche(v_def,
    '  DELETE FROM rendiciones_control',
    E'  -- Ola 3 (#1730, decisión del dueño 01/12): un encargado reabre sólo la confirmada que cerró él; la\n'
    '  -- que cerró un admin (u otro encargado) la reabre un admin. El rol de quien la cerró es sólo para el\n'
    '  -- mensaje (aunque hoy esté desactivado): el permiso no depende de él.\n'
    '  SELECT pe.rol INTO v_rol_cerro\n'
    '    FROM rendiciones_control rc JOIN perfiles pe ON pe.id = rc.controlada_por\n'
    '   WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id AND rc.sucursal_id = v_sucursal_id;\n'
    '  IF NOT es_admin() AND EXISTS (SELECT 1 FROM rendiciones_control rc\n'
    '                                 WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id\n'
    '                                   AND rc.sucursal_id = v_sucursal_id\n'
    '                                   AND rc.controlada_por IS DISTINCT FROM auth.uid()) THEN\n'
    '    IF v_rol_cerro = ''admin'' THEN\n'
    '      RAISE EXCEPTION ''La cerró un admin: sólo un admin la puede reabrir'' USING ERRCODE = ''42501'';\n'
    '    END IF;\n'
    '    RAISE EXCEPTION ''La cerró otro encargado: la reabre él o un admin'' USING ERRCODE = ''42501'';\n'
    '  END IF;\n\n'
    '  -- Ola 3 (#1730, decisión del dueño 01/12): siempre con motivo; el encargado, hasta 7 días después del\n'
    '  -- día de la rendición (el admin, sin límite). Lo que se contó queda en rendicion_reaperturas.\n'
    '  IF p_motivo IS NULL OR btrim(p_motivo) = '''' THEN\n'
    '    RAISE EXCEPTION ''Escribí por qué se reabre la rendición'' USING ERRCODE = ''22023'';\n'
    '  END IF;\n'
    '  IF NOT es_admin() AND p_fecha < public._tablero_hoy() - 7 THEN\n'
    '    RAISE EXCEPTION ''La rendición del % la reabre un admin: un encargado puede hasta 7 días después (hasta el %)'',\n'
    '      to_char(p_fecha, ''DD/MM/YYYY''), to_char(p_fecha + 7, ''DD/MM/YYYY'') USING ERRCODE = ''42501'';\n'
    '  END IF;\n'
    '  INSERT INTO rendicion_reaperturas (sucursal_id, transportista_id, fecha, estado_anterior, efectivo_contado,\n'
    '                                     efectivo_contado_original, controlada_por, reabierta_por, motivo)\n'
    '  SELECT rc.sucursal_id, rc.transportista_id, rc.fecha, rc.estado, rc.efectivo_contado,\n'
    '         rc.efectivo_contado_original, rc.controlada_por, auth.uid(), btrim(p_motivo)\n'
    '    FROM rendiciones_control rc\n'
    '   WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id AND rc.sucursal_id = v_sucursal_id;\n\n'
    '  DELETE FROM rendiciones_control', 1);
  v_def := pg_temp.ec_parche(v_def,
    'desmarcar_rendicion_controlada(p_fecha date, p_transportista_id uuid)',
    'desmarcar_rendicion_controlada(p_fecha date, p_transportista_id uuid, p_motivo text DEFAULT NULL::text)', 1);
  v_def := pg_temp.ec_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.desmarcar_rendicion_controlada(date, uuid);
  EXECUTE v_def;
END
$desmarcar$;
REVOKE ALL ON FUNCTION public.desmarcar_rendicion_controlada(date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.desmarcar_rendicion_controlada(date, uuid, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7 · auditoria_integridad: FALT-A y FALT-C no le piden gasto a la línea del sobrante (la
--     forma de esa línea la cierra rendicion_faltantes_sobrante)
-- -------------------------------------------------------------------------
DO $auditoria$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.auditoria_integridad()'::regprocedure);
  v_def := pg_temp.ec_parche(v_def,
    E'          AND NOT CASE WHEN f.causal = ''empleado''',
    E'          AND f.causal <> ''sobrante''\n'
    '          AND NOT CASE WHEN f.causal = ''empleado''', 2);
  EXECUTE v_def;
END
$auditoria$;

-- -------------------------------------------------------------------------
-- 8 · El resumen del mes de Rendiciones (decisión del dueño 01/12): «Faltantes sin imputar: $ X /
--     Sobrante de caja: $ Y». Faltantes sin imputar: los gastos de «Faltantes de caja» de las líneas que
--     no se imputaron a nadie (robo_perdida), vivos. Sobrante: las líneas de sobrante vigentes. Por el
--     mes de la rendición (rendicion_fecha), de la sucursal activa, sólo admin y encargado. Sin p_mes,
--     el mes de hoy argentino.
-- -------------------------------------------------------------------------
CREATE FUNCTION public.diferencias_caja_mes(p_mes date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_desde       date;
  v_hasta       date;
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  v_desde := COALESCE(p_mes, public._tablero_hoy());
  v_desde := v_desde - (EXTRACT(DAY FROM v_desde)::int - 1);
  v_hasta := (v_desde + 32) - (EXTRACT(DAY FROM v_desde + 32)::int - 1);
  RETURN jsonb_build_object(
    'mes', v_desde,
    'faltantes_sin_imputar', COALESCE((
      SELECT sum(g.monto_total)
        FROM rendicion_faltantes f
        JOIN gastos g ON g.id = f.gasto_id
       WHERE f.causal = 'robo_perdida' AND f.anulada_at IS NULL AND g.anulado_at IS NULL
         AND f.rendicion_sucursal_id = v_sucursal_id AND g.sucursal_id = v_sucursal_id
         AND f.rendicion_fecha >= v_desde AND f.rendicion_fecha < v_hasta), 0),
    'sobrante_caja', COALESCE((
      SELECT sum(f.monto)
        FROM rendicion_faltantes f
       WHERE f.causal = 'sobrante' AND f.anulada_at IS NULL
         AND f.rendicion_sucursal_id = v_sucursal_id
         AND f.rendicion_fecha >= v_desde AND f.rendicion_fecha < v_hasta), 0));
END
$f$;
REVOKE ALL ON FUNCTION public.diferencias_caja_mes(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.diferencias_caja_mes(date) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  -- Una sola firma de cada una (PGRST203).
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'confirmar_rendicion') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'resolver_rendicion') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'obtener_resumen_rendiciones') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'desmarcar_rendicion_controlada') <> 1 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una firma (PGRST203)';
  END IF;

  -- search_path con pg_temp y DEFINER donde estaba.
  FOR r IN SELECT * FROM (VALUES
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)'),
    ('public.resolver_rendicion(date,uuid,text,jsonb)'),
    ('public.deshacer_resolucion_rendicion(date,uuid,text)'),
    ('public.desmarcar_rendicion_controlada(date,uuid,text)'),
    ('public.obtener_resumen_rendiciones(date,date,uuid)'),
    ('public.auditoria_integridad()'),
    ('public.diferencias_caja_mes(date)')
  ) AS t(f) LOOP
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure)
       OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                       WHERE p.oid = r.f::regprocedure AND c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % perdió el DEFINER o el search_path con pg_temp', r.f;
    END IF;
  END LOOP;

  -- EXECUTE: las RPC para authenticated; el formato de la plata, sólo del server. Nada para anon.
  FOR r IN SELECT * FROM (VALUES
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)', true),
    ('public.resolver_rendicion(date,uuid,text,jsonb)', true),
    ('public.deshacer_resolucion_rendicion(date,uuid,text)', true),
    ('public.obtener_resumen_rendiciones(date,date,uuid)', true),
    ('public.auditoria_integridad()', true),
    ('public.diferencias_caja_mes(date)', true),
    ('public.desmarcar_rendicion_controlada(date,uuid,text)', true),
    ('public._plata_texto(numeric)', false),
    ('public._rendicion_motivo_negativo(bigint,uuid,date)', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  -- Las anclas cambiaron lo que tenían que cambiar.
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'Actualizá la app para cerrar la rendición'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'efectivo_contado = EXCLUDED\.efectivo_contado'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'ya está confirmada: para corregirla, reabrila'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'escribí el motivo'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.desmarcar_rendicion_controlada(date,uuid,text)'::regprocedure)
       !~ 'sólo un admin la puede reabrir'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       ~ 'GREATEST\(v_a_entregar'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure)
       !~ 'Hay que repartir exactamente'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure)
       !~ 'IF v_contado IS NULL AND round\(v_disponible'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_resolucion_rendicion(date,uuid,text)'::regprocedure)
       !~ 'ELSIF v_f\.gasto_id IS NOT NULL'
     OR (SELECT count(*) FROM regexp_matches((SELECT prosrc FROM pg_proc WHERE oid = 'public.auditoria_integridad()'::regprocedure),
                                              'f\.causal <> ''sobrante''', 'g')) <> 2 THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  IF public._plata_texto(5000) <> '$ 5.000,00' OR public._plata_texto(-1234567.5) <> '-$ 1.234.567,50' THEN
    RAISE EXCEPTION 'mig NNN · _plata_texto no da el formato: %', public._plata_texto(5000);
  END IF;

  -- La lista blanca de SEG-A no encuentra nada de esta migración.
  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('obtener_resumen_rendiciones(date,date,uuid)', 'confirmar_rendicion(date,uuid,text,jsonb,text)',
                                'resolver_rendicion(date,uuid,text,jsonb)', 'deshacer_resolucion_rendicion(date,uuid,text)',
                                'diferencias_caja_mes(date)', 'desmarcar_rendicion_controlada(date,uuid,text)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;

-- -------------------------------------------------------------------------
-- VERIFICACIÓN APARTE, con los locks ya soltados: auditoria_integridad() tarda segundos en prod y,
-- con el ACCESS EXCLUSIVE de rendiciones_control tomado, frenaba control_rendicion_cerrado (los
-- guards de cobros y gastos). Si da rojo, la migración ya está aplicada: se avisa y se mira a mano.
-- -------------------------------------------------------------------------
DO $verificacion$
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c
              WHERE c->>'id' IN ('FALT-A', 'FALT-B', 'FALT-C') AND NOT (c->>'ok')::boolean) THEN
    RAISE EXCEPTION 'mig NNN (ya aplicada) · FALT-* en rojo después de la migración: revisar rendicion_faltantes';
  END IF;
END
$verificacion$;
