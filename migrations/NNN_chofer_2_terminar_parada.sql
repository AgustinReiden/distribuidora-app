-- =========================================================================
-- NNN · CHOFER 2 de 5: «Terminar parada» en un solo envío, y los cobros para revisar
--
-- Va después de la chofer 1. Se aplica en LF. Ensayo: scripts/test-chofer-parada.sql.
--
-- Hoy el teléfono manda cada rechazo, el cobro y la entrega por separado: si se corta en el medio, la mitad quedó.
-- Y si el cobro no coincide con lo que ya hay (la oficina lo cargó, el pedido cambió), se rechaza y la plata que el
-- chofer tiene en la mano no queda en ningún lado.
--
-- 1 · terminar_parada recibe la parada entera: entregada (con lo que no se entregó de cada renglón) o no entregada,
--     y el cobro. Entra toda o no entra nada. Sólo se rechaza lo que está mal armado o de quien nunca la llevó.
-- 2 · Lo que no coincide con lo que el teléfono veía queda anotado y lo decide una persona:
--     · el cobro, ENTERO, en cobros_para_revisar. No es un pago: no toca saldos, cajas ni reportes hasta que un
--       administrador lo acepta (resolver_cobro_para_revisar);
--     · la entrega que no se pudo marcar, en la parada (entrega = 'sin_aplicar', resolver_parada_pendiente).
-- 3 · mi_reparto le da al chofer su hoja con lo que tiene que devolver al terminar cada parada (visto: las boletas
--     con sus renglones y los pagos que ya estaban, por número), y vuelta_del_reparto_pendientes le da a la oficina
--     lo que quedó por resolver.
--
-- La app de hoy no usa nada de esto y no cambia.
--
-- ORDEN DE LOCKS (_parada_tomar): empleado del cliente → caja del chofer (compartida, esperando) → boletas por id →
-- productos y promos por id → rutas por id → créditos. Con todo eso tomado se mira si coincide, nunca antes.
--
-- Revertir: DROP de las funciones y de las cinco tablas.
-- Antes se revierten las chofer 5, 4 y 3. Los cobros y las entregas que entraron por acá son pagos y pedidos comunes.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  IF to_regprocedure('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · falta la chofer 1';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- 1 · Las tablas. Sólo de server: se leen por las funciones de abajo.
-- ---------------------------------------------------------------------------
CREATE TABLE public.paradas_terminadas (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id      bigint NOT NULL,
  pedido_id        bigint NOT NULL,
  recorrido_id     bigint NOT NULL,
  -- La fecha de su hoja de ruta, y el día de la parada: el de terminada_at, entre esa fecha y hoy.
  hoja_fecha       date NOT NULL,
  dia              date NOT NULL,
  chofer_id        uuid NOT NULL,
  cliente_id       bigint NOT NULL,
  -- La hora que dijo el teléfono, y cuándo llegó.
  terminada_at     timestamptz NOT NULL,
  recibida_at      timestamptz NOT NULL DEFAULT now(),
  resultado        text NOT NULL,
  motivo           text,
  nota             text,
  no_entregado     jsonb NOT NULL DEFAULT '[]'::jsonb,
  cobro            jsonb NOT NULL,
  visto            jsonb NOT NULL,
  -- Lo que define la parada, para reconocer un envío repetido (sin la hora, la nota ni lo que se veía).
  contenido        jsonb NOT NULL,
  entrega          text NOT NULL DEFAULT 'sin_aplicar',
  entrega_motivo   text,
  entrega_detalle  text,
  entrega_resuelta_por    uuid,
  entrega_resuelta_at     timestamptz,
  entrega_resuelta_motivo text,
  -- El total de la boleta antes y después de lo que rechazó: lo que cambió él mismo no es una sorpresa.
  total_antes      numeric(14,2),
  total_despues    numeric(14,2),
  salvedades       bigint[] NOT NULL DEFAULT '{}',
  -- {renglón viejo: renglón de hoy}: al deshacer lo que se rechazó entero, el renglón vuelve con otro número.
  renglones        jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Cómo estaba el pedido antes de aplicarla, para poder deshacerla: de una no entrega, la fecha programada (y la que
  -- quedó) y el orden; de una entrega, si ya estaba entregado y qué pagos tenía.
  antes            jsonb,
  -- Las boletas del cobro: las elegidas y, si la plata alcanza para más, las otras que veía.
  boletas_miradas  bigint[] NOT NULL DEFAULT '{}',
  cobro_id         bigint,
  -- La fecha con que se cargó: una corrección lo vuelve a cargar en esa caja.
  cobro_fecha      date,
  -- El «está en la hoja» que la oficina sacó de la lista sin cargar un cobro.
  hoja_resuelta_por    uuid,
  hoja_resuelta_at     timestamptz,
  hoja_resuelta_motivo text,
  respuesta        jsonb,
  -- «No era esta parada»: deja de contar, y el pedido vuelve a estar sin marcar.
  anulada_at       timestamptz,
  -- La misma parada volvió a salir en la misma hoja y se terminó otra vez: ésta queda como el intento anterior.
  superada_at      timestamptz,
  CONSTRAINT paradas_terminadas_id_sucursal UNIQUE (id, sucursal_id),
  CONSTRAINT paradas_terminadas_resultado CHECK (resultado IN ('entregado', 'no_entregado')),
  CONSTRAINT paradas_terminadas_cobro CHECK (cobro->>'tipo' IN ('pago', 'queda_debiendo', 'en_hoja', 'nada')),
  CONSTRAINT paradas_terminadas_entrega CHECK (entrega IN ('aplicada', 'ya_estaba', 'sin_aplicar', 'descartada')
    AND (entrega <> 'sin_aplicar' OR entrega_resuelta_at IS NULL) AND (entrega <> 'descartada' OR entrega_resuelta_motivo IS NOT NULL)),
  CONSTRAINT paradas_terminadas_entrega_motivo CHECK (entrega_motivo IN
    ('cancelado', 'borrado', 'vale_blanco', 'otro_chofer', 'otra_hoja', 'ya_entregado', 'renglones', 'caja_cerrada', 'otro')),
  CONSTRAINT paradas_terminadas_totales CHECK (total_antes <> 'NaN'::numeric AND total_despues <> 'NaN'::numeric)
);
COMMENT ON TABLE public.paradas_terminadas IS
  'Cada «Terminar parada» del chofer, tal como llegó, y qué se aplicó. Una vigente por pedido, hoja de ruta y chofer. Sólo de server: la escribe terminar_parada y la leen mi_reparto y vuelta_del_reparto_pendientes. Sin FK al pedido ni a la hoja: es historia, y se pueden borrar.';
CREATE UNIQUE INDEX paradas_terminadas_vigente ON public.paradas_terminadas (pedido_id, recorrido_id, chofer_id) WHERE anulada_at IS NULL AND superada_at IS NULL;
CREATE INDEX paradas_terminadas_chofer ON public.paradas_terminadas (sucursal_id, chofer_id, hoja_fecha);
CREATE INDEX paradas_terminadas_cliente ON public.paradas_terminadas (cliente_id, chofer_id);
CREATE INDEX paradas_terminadas_pendientes ON public.paradas_terminadas (sucursal_id)
  WHERE anulada_at IS NULL AND (entrega = 'sin_aplicar' OR (cobro->>'tipo' = 'en_hoja' AND hoja_resuelta_at IS NULL));
ALTER TABLE public.paradas_terminadas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paradas_terminadas FROM PUBLIC, anon, authenticated;

CREATE TABLE public.cobros_para_revisar (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id      bigint NOT NULL,
  parada_id        bigint NOT NULL,
  cliente_id       bigint NOT NULL,
  cobrado_por      uuid NOT NULL,
  pedido_ids       bigint[] NOT NULL,
  metodos          jsonb NOT NULL,
  referencia       text,
  monto            numeric(14,2) NOT NULL,
  -- El día en que se cobró: el de la parada.
  fecha            date NOT NULL,
  motivos          text[] NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- 'corregido': lo reemplazó una corrección de la parada.
  estado           text NOT NULL DEFAULT 'pendiente',
  resuelto_por     uuid,
  resuelto_at      timestamptz,
  resuelto_motivo  text,
  -- Si se aceptó, el cobro que creó y en qué día entró (queda aunque después una corrección lo reemplace).
  cobro_id         bigint,
  fecha_cobro      date,
  CONSTRAINT cobros_para_revisar_parada_fkey FOREIGN KEY (parada_id, sucursal_id) REFERENCES public.paradas_terminadas (id, sucursal_id),
  CONSTRAINT cobros_para_revisar_monto CHECK (monto > 0 AND monto <> 'NaN'::numeric),
  CONSTRAINT cobros_para_revisar_motivos CHECK (cardinality(motivos) > 0 AND motivos <@
    ARRAY['cancelado', 'otro_chofer', 'cambio_total', 'ya_cobrado', 'caja_cerrada', 'parada_vieja', 'entrega_sin_aplicar']),
  CONSTRAINT cobros_para_revisar_estado CHECK (estado IN ('pendiente', 'aceptado', 'descartado', 'corregido')
    AND (estado = 'pendiente') = (resuelto_at IS NULL)
    AND (estado <> 'aceptado' OR cobro_id IS NOT NULL) AND (estado IN ('aceptado', 'corregido') OR cobro_id IS NULL)
    AND (estado = 'pendiente' OR length(btrim(resuelto_motivo)) > 0))
);
COMMENT ON TABLE public.cobros_para_revisar IS
  'Lo que cobró un chofer y no coincide con lo que ya hay. No es un pago: no cuenta en ninguna caja ni en el saldo hasta que un administrador lo acepta (resolver_cobro_para_revisar). Sólo de server.';
CREATE UNIQUE INDEX cobros_para_revisar_pendiente ON public.cobros_para_revisar (parada_id) WHERE estado = 'pendiente';
CREATE INDEX cobros_para_revisar_lista ON public.cobros_para_revisar (sucursal_id, cobrado_por, fecha) WHERE estado = 'pendiente';
CREATE INDEX cobros_para_revisar_parada ON public.cobros_para_revisar (parada_id);
ALTER TABLE public.cobros_para_revisar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cobros_para_revisar FROM PUBLIC, anon, authenticated;

CREATE TABLE public.reparto_contactos (
  chofer_id        uuid NOT NULL,
  sucursal_id      bigint NOT NULL,
  fecha            date NOT NULL,
  ultimo_contacto  timestamptz NOT NULL DEFAULT now(),
  sin_mandar       integer NOT NULL DEFAULT 0,
  version          text,
  PRIMARY KEY (chofer_id, sucursal_id, fecha),
  CONSTRAINT reparto_contactos_sin_mandar CHECK (sin_mandar BETWEEN 0 AND 1000)
);
COMMENT ON TABLE public.reparto_contactos IS
  'La última vez que el teléfono de cada chofer se comunicó en el día, y cuántas paradas dijo que le quedaban sin mandar. Sólo de server.';
ALTER TABLE public.reparto_contactos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reparto_contactos FROM PUBLIC, anon, authenticated;

-- Las usan la chofer 3 (anular_cobro) y la 4 (las correcciones); van acá porque las listas de abajo las leen.
CREATE TABLE public.cobros_anulados (
  cobro_id     bigint PRIMARY KEY,
  sucursal_id  bigint NOT NULL,
  cliente_id   bigint NOT NULL,
  monto        numeric(14,2) NOT NULL,
  motivo       text NOT NULL,
  anulado_por  uuid NOT NULL,
  anulado_at   timestamptz NOT NULL DEFAULT now(),
  -- Tal como estaban: los pagos, sus transferencias y lo que las salvedades les habían recortado.
  pagos            jsonb NOT NULL,
  transferencias   jsonb,
  recortes         jsonb,
  CONSTRAINT cobros_anulados_monto CHECK (monto <> 'NaN'::numeric),
  CONSTRAINT cobros_anulados_motivo CHECK (length(btrim(motivo)) > 0)
);
COMMENT ON TABLE public.cobros_anulados IS
  'Los cobros del reparto que se anularon enteros (anular_cobro), con sus pagos, quién y por qué. Ningún pago vivo lleva un cobro_id de acá. Sólo de server.';
ALTER TABLE public.cobros_anulados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cobros_anulados FROM PUBLIC, anon, authenticated;

CREATE TABLE public.paradas_correcciones (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id      bigint NOT NULL,
  parada_id        bigint NOT NULL,
  pedida_por       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  motivo           text NOT NULL,
  nota             text,
  -- La parada como fue de verdad (NULL: «no era esta»), y cómo estaba cuando se aceptó.
  propuesta        jsonb,
  antes            jsonb,
  estado           text NOT NULL DEFAULT 'pendiente',
  resuelta_por     uuid,
  resuelta_at      timestamptz,
  resuelto_motivo  text,
  CONSTRAINT paradas_correcciones_parada_fkey FOREIGN KEY (parada_id, sucursal_id) REFERENCES public.paradas_terminadas (id, sucursal_id),
  CONSTRAINT paradas_correcciones_motivo CHECK (motivo IN ('plata', 'mercaderia', 'no_se_entrego', 'si_se_entrego', 'no_era_esta', 'otra')
    AND (propuesta IS NULL) = (motivo = 'no_era_esta')),
  CONSTRAINT paradas_correcciones_estado CHECK (estado IN ('pendiente', 'aceptada', 'rechazada', 'reemplazada')
    AND (estado = 'pendiente') = (resuelta_at IS NULL) AND (estado <> 'rechazada' OR length(btrim(resuelto_motivo)) > 0))
);
COMMENT ON TABLE public.paradas_correcciones IS
  'Los pedidos de corrección del chofer después de «Terminar parada». No cambian nada hasta que la oficina los acepta; una sola pendiente por parada. Sólo de server.';
CREATE UNIQUE INDEX paradas_correcciones_pendiente ON public.paradas_correcciones (parada_id) WHERE estado = 'pendiente';
CREATE INDEX paradas_correcciones_parada ON public.paradas_correcciones (parada_id);
CREATE INDEX paradas_correcciones_lista ON public.paradas_correcciones (sucursal_id) WHERE estado = 'pendiente';
ALTER TABLE public.paradas_correcciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paradas_correcciones FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2 · Leer el envío: el formato, sin mirar la base.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_leer(p_parada jsonb, p_propuesta boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pedido    bigint;
  v_hoja      bigint;
  v_cuando    timestamptz;
  v_resultado text := p_parada->>'resultado';
  v_motivo    text := NULLIF(btrim(p_parada->>'motivo'), '');
  v_nota      text := NULLIF(btrim(p_parada->>'nota'), '');
  v_no        jsonb := COALESCE(NULLIF(p_parada->'no_entregado', 'null'::jsonb), '[]'::jsonb);
  v_cobro     jsonb := p_parada->'cobro';
  v_visto     jsonb := p_parada->'visto';
  v_tipo      text := p_parada->'cobro'->>'tipo';
  v_boletas   bigint[];
  v_malo      text;
BEGIN
  -- Todo lo que está mal armado sale con 22023 y un texto que el teléfono puede mostrar.
  -- p_propuesta: la parada como fue de verdad, de una corrección. No trae la hoja, la hora ni lo que se veía.
  IF p_parada IS NULL OR jsonb_typeof(p_parada) <> 'object' THEN
    RAISE EXCEPTION 'Falta la parada' USING ERRCODE = '22023';
  END IF;
  v_pedido := (p_parada->>'pedido_id')::bigint;
  IF v_pedido IS NULL THEN
    RAISE EXCEPTION 'La parada no dice de qué pedido es' USING ERRCODE = '22023';
  END IF;
  IF v_resultado IS NULL OR v_resultado NOT IN ('entregado', 'no_entregado') THEN
    RAISE EXCEPTION 'La parada no dice si se entregó' USING ERRCODE = '22023';
  END IF;

  IF v_resultado = 'no_entregado' THEN
    -- Los de marcar_no_entregado.
    IF v_motivo IS NULL OR v_motivo NOT IN ('cerrado', 'sin_dinero', 'cliente_rechaza', 'ausente', 'direccion_incorrecta', 'clima', 'otro') THEN
      RAISE EXCEPTION 'Falta por qué no se pudo entregar' USING ERRCODE = '22023';
    END IF;
    IF v_motivo = 'otro' AND length(COALESCE(v_nota, '')) < 3 THEN
      RAISE EXCEPTION 'Si el motivo es «otro» hay que escribir qué pasó' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_motivo := NULL;
  END IF;

  -- Lo que no se entregó de cada renglón.
  IF jsonb_typeof(v_no) <> 'array' THEN
    RAISE EXCEPTION 'Lo que no se entregó tiene que ser una lista' USING ERRCODE = '22023';
  END IF;
  IF v_resultado = 'no_entregado' AND jsonb_array_length(v_no) > 0 THEN
    RAISE EXCEPTION 'Si no se entregó nada, no se marca renglón por renglón' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_no) e
              WHERE jsonb_typeof(e) <> 'object' OR (e->>'pedido_item_id')::bigint IS NULL OR COALESCE((e->>'cantidad')::integer, 0) <= 0
                 OR COALESCE(e->>'motivo', '') NOT IN ('rechazo', 'roto', 'vencido', 'falto')) THEN
    RAISE EXCEPTION 'Cada renglón que no se entregó lleva cuántos (más de 0) y por qué: rechazo, roto, vencido o faltó' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('pedido_item_id', x.item, 'cantidad', x.cant, 'motivo', x.motivo) ORDER BY x.item, x.motivo), '[]'::jsonb)
    INTO v_no
    FROM (SELECT (e->>'pedido_item_id')::bigint AS item, e->>'motivo' AS motivo, sum((e->>'cantidad')::integer) AS cant
            FROM jsonb_array_elements(v_no) e GROUP BY 1, 2) x;

  -- El cobro. Decir cómo quedó es obligatorio: sin eso, una parada sin plata y una que se olvidó de cobrar son iguales.
  IF v_tipo IS NULL OR v_tipo NOT IN ('pago', 'queda_debiendo', 'en_hoja', 'nada') THEN
    RAISE EXCEPTION 'La parada no dice cómo quedó el cobro' USING ERRCODE = '22023';
  END IF;
  IF v_tipo = 'pago' THEN
    IF COALESCE(NULLIF(v_cobro->'boletas', 'null'::jsonb), '[]'::jsonb) <> '[]'::jsonb THEN
      v_boletas := ARRAY(SELECT DISTINCT b::bigint FROM jsonb_array_elements_text(v_cobro->'boletas') b ORDER BY 1);
    ELSE
      v_boletas := ARRAY[v_pedido];
    END IF;
    IF array_position(v_boletas, NULL) IS NOT NULL OR cardinality(v_boletas) > 50 THEN
      RAISE EXCEPTION 'Las boletas del cobro no se entienden' USING ERRCODE = '22023';
    END IF;
    IF v_resultado = 'no_entregado' AND v_pedido = ANY (v_boletas) THEN
      RAISE EXCEPTION 'La boleta que no se entregó no se cobra: elegí qué otra boleta pagó' USING ERRCODE = '22023';
    END IF;
    v_cobro := jsonb_build_object('tipo', 'pago', 'boletas', to_jsonb(v_boletas), 'referencia', NULLIF(btrim(v_cobro->>'referencia'), ''),
      'metodos', (SELECT jsonb_agg(jsonb_build_object('forma_pago', m.forma, 'monto', m.monto) ORDER BY m.forma, m.monto)
                    FROM public._cobro_reparto_metodos(v_cobro->'metodos') m));
  ELSE
    IF COALESCE(NULLIF(v_cobro->'metodos', 'null'::jsonb), '[]'::jsonb) <> '[]'::jsonb THEN
      RAISE EXCEPTION 'La parada trae plata y dice que no se cobró' USING ERRCODE = '22023';
    END IF;
    v_cobro := jsonb_build_object('tipo', v_tipo);
  END IF;

  IF p_propuesta THEN
    RETURN jsonb_build_object('pedido_id', v_pedido, 'resultado', v_resultado, 'motivo', v_motivo, 'nota', v_nota,
                              'no_entregado', v_no, 'cobro', v_cobro);
  END IF;

  v_hoja := (p_parada->>'recorrido_id')::bigint;
  v_cuando := (p_parada->>'terminada_at')::timestamptz;
  IF v_hoja IS NULL OR v_cuando IS NULL OR NOT isfinite(v_cuando) THEN
    RAISE EXCEPTION 'La parada no dice de qué hoja de ruta es o a qué hora se terminó' USING ERRCODE = '22023';
  END IF;
  -- Lo que se veía (lo da mi_reparto): sin eso no hay contra qué comparar, y comparar contra nada no frena nada.
  IF jsonb_typeof(v_visto) IS DISTINCT FROM 'object' OR jsonb_typeof(v_visto->'boletas') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_visto->'pagos') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'La parada no dice qué estaba viendo el teléfono: actualizá la hoja de ruta' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_visto->'boletas') b
              WHERE jsonb_typeof(b) <> 'object' OR (b->>'pedido_id')::bigint IS NULL OR (b->>'total')::numeric IS NULL
                 OR jsonb_typeof(COALESCE(b->'renglones', 'null'::jsonb)) NOT IN ('array', 'null')
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b->'renglones') = 'array' THEN b->'renglones' ELSE '[]'::jsonb END) i
                             WHERE (i->>'id')::bigint IS NULL OR (i->>'cantidad')::integer IS NULL))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_visto->'pagos') g WHERE g::bigint IS NULL) THEN
    RAISE EXCEPTION 'Lo que veía el teléfono no se entiende: actualizá la hoja de ruta' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg('#' || b, ', ') INTO v_malo
    FROM unnest(ARRAY[v_pedido] || COALESCE(v_boletas, '{}')) b
   WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_visto->'boletas') o WHERE (o->>'pedido_id')::bigint = b);
  IF v_malo IS NOT NULL THEN
    RAISE EXCEPTION 'El teléfono no estaba viendo la boleta %: actualizá la hoja de ruta', v_malo USING ERRCODE = '22023';
  END IF;
  v_visto := jsonb_build_object(
    'boletas', (SELECT jsonb_agg(jsonb_build_object('pedido_id', (b->>'pedido_id')::bigint, 'total', (b->>'total')::numeric,
                                                    'renglones', CASE WHEN jsonb_typeof(b->'renglones') = 'array' THEN b->'renglones' ELSE '[]'::jsonb END))
                  FROM jsonb_array_elements(v_visto->'boletas') b),
    'pagos', (SELECT COALESCE(jsonb_agg(g::bigint), '[]'::jsonb) FROM jsonb_array_elements_text(v_visto->'pagos') g));
  PERFORM public._parada_cantidades(v_no, v_pedido, v_visto);

  RETURN jsonb_build_object('pedido_id', v_pedido, 'recorrido_id', v_hoja, 'terminada_at', v_cuando, 'resultado', v_resultado,
                            'motivo', v_motivo, 'nota', v_nota, 'no_entregado', v_no, 'cobro', v_cobro, 'visto', v_visto);
EXCEPTION WHEN data_exception THEN
  IF SQLSTATE = '22023' THEN
    RAISE;
  END IF;
  RAISE EXCEPTION 'La parada trae un dato que no se entiende: %', SQLERRM USING ERRCODE = '22023';
END
$function$;
REVOKE ALL ON FUNCTION public._parada_leer(jsonb, boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_cantidades(p_no_entregado jsonb, p_pedido_id bigint, p_visto jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  -- De cada renglón no se puede devolver más de lo que llevaba cuando salió.
  FOR r IN
    SELECT n.item, n.cant, v.cantidad
      FROM (SELECT (e->>'pedido_item_id')::bigint AS item, sum((e->>'cantidad')::integer) AS cant
              FROM jsonb_array_elements(p_no_entregado) e GROUP BY 1) n
      LEFT JOIN (SELECT (i->>'id')::bigint AS item, (i->>'cantidad')::integer AS cantidad
                   FROM jsonb_array_elements(p_visto->'boletas') b
                  CROSS JOIN LATERAL jsonb_array_elements(b->'renglones') i
                  WHERE (b->>'pedido_id')::bigint = p_pedido_id) v ON v.item = n.item
  LOOP
    IF r.cantidad IS NULL THEN
      RAISE EXCEPTION 'Un renglón que no se entregó no es de esta boleta' USING ERRCODE = '22023';
    ELSIF r.cant > r.cantidad THEN
      RAISE EXCEPTION 'No se entregaron % de un renglón de %: revisá la cantidad', r.cant, r.cantidad USING ERRCODE = '22023';
    END IF;
  END LOOP;
END
$function$;
REVOKE ALL ON FUNCTION public._parada_cantidades(jsonb, bigint, jsonb) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3 · Los locks, y si una caja está abierta.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_tomar(p_sucursal_id bigint, p_cliente_id bigint, p_pedido_id bigint, p_boletas bigint[],
                                     p_chofer uuid, p_dias date[], p_recorrido_id bigint, p_mercaderia boolean,
                                     p_transferencias bigint[] DEFAULT '{}')
RETURNS bigint[]
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clave   bigint;
  v_boletas bigint[] := '{}';
  v_faltan  bigint[];
BEGIN
  -- GTO-E: el empleado antes que la caja (bajar el total de una boleta le puede devolver un adelanto).
  PERFORM 1 FROM empleados e WHERE e.cliente_id = p_cliente_id ORDER BY e.id FOR UPDATE;

  -- La caja del chofer, compartida y esperando: todavía no se tomó ninguna fila que quiera quien la está cerrando.
  FOR v_clave IN SELECT DISTINCT public._rendicion_clave(p_chofer, d, p_sucursal_id) FROM unnest(p_dias) d WHERE d IS NOT NULL ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(v_clave);
  END LOOP;

  -- Las boletas: la de la parada, las del cobro y todas las abiertas del cliente (de más, nunca de menos), por id.
  -- Hasta que no falte ninguna: esperando en una, otra pudo quedar abierta (COB-b1).
  LOOP
    v_faltan := ARRAY(
      SELECT pd.id FROM pedidos pd
       WHERE pd.sucursal_id = p_sucursal_id
         AND pd.id <> ALL (v_boletas)
         AND (pd.id = p_pedido_id OR pd.id = ANY (COALESCE(p_boletas, '{}'))
              OR (pd.cliente_id = p_cliente_id AND pd.estado NOT IN ('cancelado', 'anulado') AND pd.total > COALESCE(pd.monto_pagado, 0)))
       ORDER BY pd.id);
    EXIT WHEN cardinality(v_faltan) = 0;
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (v_faltan) ORDER BY pd.id FOR UPDATE;
    v_boletas := v_boletas || v_faltan;
  END LOOP;

  -- Productos y promos del pedido, como registrar_salvedad, antes que las rutas (X13): sólo si se mueve mercadería.
  IF p_mercaderia THEN
    PERFORM 1 FROM productos
     WHERE sucursal_id = p_sucursal_id
       AND id IN (SELECT pi.producto_id FROM pedido_items pi WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = p_sucursal_id
                  UNION
                  SELECT s.producto_id FROM salvedades_items s WHERE s.pedido_id = p_pedido_id AND s.sucursal_id = p_sucursal_id
                  UNION
                  SELECT c FROM public._contenedores_de_promos(
                    ARRAY(SELECT pi.promocion_id FROM pedido_items pi WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = p_sucursal_id
                                                                      AND pi.promocion_id IS NOT NULL), p_sucursal_id) c)
     ORDER BY id
       FOR UPDATE;
    PERFORM 1 FROM promociones
     WHERE sucursal_id = p_sucursal_id
       AND id IN (SELECT pi.promocion_id FROM pedido_items pi WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = p_sucursal_id
                                                                AND pi.promocion_id IS NOT NULL)
     ORDER BY id
       FOR UPDATE;
  END IF;

  -- Las rutas: la de la parada, las de esas boletas y la que el chofer tenga en curso esos días (la entrega la toca).
  PERFORM 1 FROM recorridos r
   WHERE r.sucursal_id = p_sucursal_id
     AND (r.id = p_recorrido_id
          OR r.id IN (SELECT rp.recorrido_id FROM recorrido_pedidos rp WHERE rp.pedido_id = ANY (v_boletas))
          OR (r.transportista_id = p_chofer AND r.estado = 'en_curso' AND r.fecha = ANY (p_dias)))
   ORDER BY r.id
     FOR NO KEY UPDATE;
  -- Las transferencias de un cobro que se va a deshacer, antes que cualquier pago (el orden de _transferencias_tomar).
  PERFORM 1 FROM transferencias_verificacion t WHERE t.id = ANY (p_transferencias) AND t.sucursal_id = p_sucursal_id ORDER BY t.id FOR UPDATE;
  PERFORM public._credito_bloquea_rutas_y_creditos(v_boletas, p_cliente_id, p_sucursal_id, NULL);
  RETURN v_boletas;
END
$function$;
COMMENT ON FUNCTION public._parada_tomar(bigint, bigint, bigint, bigint[], uuid, date[], bigint, boolean, bigint[]) IS
  'Los locks de una parada, en el orden de todo el sistema: empleado, caja (compartida, esperando), boletas por id, productos y promos, rutas, transferencias, créditos. Todo camino que aplique, corrija o acepte algo de una parada la llama antes de mirar nada. Devuelve las boletas que tomó.';
REVOKE ALL ON FUNCTION public._parada_tomar(bigint, bigint, bigint, bigint[], uuid, date[], bigint, boolean, bigint[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._caja_abierta(p_duenio uuid, p_sucursal_id bigint, p_fecha date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Si un cobro con esa fecha entra en la caja de ese día: ni cerrada, ni en disconformidad, ni anterior a una cerrada
  -- (guard_pago_fecha_cerrada, _rendicion_pagos).
  SELECT NOT EXISTS (
    SELECT 1 FROM public.rendiciones_control rc
     WHERE rc.sucursal_id = p_sucursal_id AND rc.transportista_id = p_duenio
       AND ((rc.fecha >= p_fecha AND rc.estado IN ('confirmada', 'resuelta')) OR (rc.fecha = p_fecha AND rc.estado = 'disconformidad')));
$function$;
REVOKE ALL ON FUNCTION public._caja_abierta(uuid, bigint, date) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4 · La entrega.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_no_entregar(p_parada_id bigint)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r          paradas_terminadas%ROWTYPE;
  v_ped      pedidos%ROWTYPE;
  v_rp       record;
  v_hoy      date := public._tablero_hoy();
  v_refecha  boolean;
  v_nueva    date;
  v_entrega  text := 'aplicada';
  v_motivo   text;
  v_antes    jsonb;
BEGIN
  -- El «no se pudo entregar» de UNA hoja de ruta (marcar_no_entregado marca la parada de toda ruta en curso del
  -- pedido: el de ayer, que llega tarde, le sacaría el pedido a la hoja de hoy).
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
  SELECT * INTO v_ped FROM pedidos WHERE id = r.pedido_id AND sucursal_id = r.sucursal_id;
  SELECT rp.id, rp.estado_entrega, ru.transportista_id INTO v_rp FROM recorrido_pedidos rp JOIN recorridos ru ON ru.id = rp.recorrido_id
   WHERE rp.recorrido_id = r.recorrido_id AND rp.pedido_id = r.pedido_id;

  IF v_ped.estado = 'entregado' THEN
    v_entrega := 'sin_aplicar'; v_motivo := 'ya_entregado';
  ELSIF v_rp.id IS NULL OR v_rp.transportista_id IS DISTINCT FROM r.chofer_id THEN
    -- La hoja entera también se le puede pasar a otro: lo que él no pudo entregar no marca la parada del nuevo.
    v_entrega := 'sin_aplicar'; v_motivo := 'otro_chofer';
  ELSIF v_rp.estado_entrega IN ('entregado', 'reasignado') THEN
    v_entrega := 'sin_aplicar'; v_motivo := 'otra_hoja';
  ELSIF v_rp.estado_entrega = 'no_entregado' THEN
    v_entrega := 'ya_estaba';
  ELSE
    UPDATE recorrido_pedidos
       SET estado_entrega = 'no_entregado', motivo_no_entrega = r.motivo, nota_no_entrega = r.nota, hora_entrega = LEAST(r.terminada_at, now())
     WHERE id = v_rp.id;

    -- El pedido se libera sólo si sigue siendo suyo y no está esperando en otra hoja.
    IF v_ped.transportista_id = r.chofer_id
       AND NOT EXISTS (SELECT 1 FROM recorrido_pedidos o JOIN recorridos ro ON ro.id = o.recorrido_id
                        WHERE o.pedido_id = r.pedido_id AND o.recorrido_id <> r.recorrido_id
                          AND o.estado_entrega = 'pendiente' AND ro.estado = 'en_curso') THEN
      v_antes := jsonb_build_object('fecha_entrega_programada', v_ped.fecha_entrega_programada,
                                    'entrega_refechada_desde', v_ped.entrega_refechada_desde, 'orden_entrega', v_ped.orden_entrega);
      -- #1697: va de nuevo al día siguiente de la parada (hoy, si llegó tarde), salvo que el cliente no lo quiso. Una
      -- programada que ya es posterior no se toca.
      v_nueva := GREATEST(r.dia + 1, v_hoy);
      v_refecha := r.motivo <> 'cliente_rechaza' AND (v_ped.fecha_entrega_programada IS NULL OR v_ped.fecha_entrega_programada <= r.dia)
                   AND public._fecha_entrega_programada_fuera_de_rango(v_nueva, LEAST(v_hoy, v_ped.fecha)) IS NULL;
      UPDATE pedidos
         SET estado                   = 'pendiente',
             transportista_id         = NULL,
             orden_entrega            = NULL,
             fecha_entrega_programada = CASE WHEN v_refecha THEN v_nueva ELSE fecha_entrega_programada END,
             entrega_refechada_desde  = CASE WHEN v_refecha THEN COALESCE(entrega_refechada_desde, fecha_entrega_programada, r.hoja_fecha)
                                             ELSE entrega_refechada_desde END,
             updated_at               = now()
       WHERE id = r.pedido_id;
      v_antes := v_antes || jsonb_build_object('quedo', CASE WHEN v_refecha THEN v_nueva ELSE v_ped.fecha_entrega_programada END);

      IF v_ped.usuario_id IS NOT NULL AND v_ped.usuario_id <> r.chofer_id THEN
        INSERT INTO notificaciones (usuario_id, sucursal_id, tipo, titulo, mensaje, entidad_tipo, entidad_id, payload)
        SELECT v_ped.usuario_id, r.sucursal_id, 'pedido_no_entregado', 'Pedido no entregado',
               format('El pedido #%s de %s no se pudo entregar: %s%s', r.pedido_id, COALESCE(c.nombre_fantasia, 'cliente'),
                      CASE r.motivo WHEN 'cerrado' THEN 'el local estaba cerrado' WHEN 'sin_dinero' THEN 'el cliente no tenía dinero'
                                    WHEN 'cliente_rechaza' THEN 'el cliente rechazó el pedido' WHEN 'ausente' THEN 'no había nadie'
                                    WHEN 'direccion_incorrecta' THEN 'la dirección es incorrecta' WHEN 'clima' THEN 'por el clima'
                                    ELSE COALESCE(r.nota, 'otro motivo') END,
                      CASE WHEN v_refecha THEN format('. La entrega pasa al %s', to_char(v_nueva, 'DD/MM')) ELSE '' END),
               'pedido', r.pedido_id,
               jsonb_build_object('pedido_id', r.pedido_id, 'motivo', r.motivo, 'nota', r.nota, 'refechado_a', CASE WHEN v_refecha THEN v_nueva END)
          FROM clientes c WHERE c.id = r.cliente_id;
      END IF;
    ELSE
      -- Sin tocar el pedido no corre actualizar_recorrido_entrega: los números de la hoja se rehacen acá.
      UPDATE recorridos ru
         SET total_pedidos = c.total_pedidos, pedidos_entregados = c.pedidos_entregados,
             total_cobrado = c.total_cobrado, total_facturado = c.total_facturado
        FROM public._recorrido_contadores(r.recorrido_id) c
       WHERE ru.id = r.recorrido_id;
    END IF;
  END IF;

  UPDATE paradas_terminadas SET entrega = v_entrega, entrega_motivo = v_motivo, entrega_detalle = NULL, antes = v_antes WHERE id = r.id;
END
$function$;
REVOKE ALL ON FUNCTION public._parada_no_entregar(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_entregar(p_parada_id bigint, p_fuerza boolean, p_cuando timestamptz)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r            paradas_terminadas%ROWTYPE;
  v_ped        pedidos%ROWTYPE;
  v_hoy        date := public._tablero_hoy();
  v_rechazos   boolean;
  v_entrega    text := 'aplicada';
  v_motivo     text;
  v_detalle    text;
  v_codigo     text;
  v_dia        date;
  v_cuando     timestamptz;
  v_i          record;
  v_saca       integer;
  v_s          jsonb;
  v_salvedades bigint[] := '{}';
  v_antes      jsonb;
  v_sueltos    bigint[];
BEGIN
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
  SELECT * INTO v_ped FROM pedidos WHERE id = r.pedido_id AND sucursal_id = r.sucursal_id;
  v_rechazos := jsonb_array_length(r.no_entregado) > 0;
  -- Cómo estaba, para poder deshacerla: si ya la había marcado la oficina, y los pagos que tenía (al bajar el total, un
  -- saldo a favor que la pagaba se suelta).
  v_antes := jsonb_build_object('entregado', v_ped.estado = 'entregado', 'pagado', COALESCE(v_ped.monto_pagado, 0),
                                'pagos', (SELECT COALESCE(jsonb_agg(g.id ORDER BY g.id), '[]'::jsonb) FROM pagos g WHERE g.pedido_id = r.pedido_id));
  v_sueltos := ARRAY(SELECT g.id FROM pagos g WHERE g.cliente_id = r.cliente_id AND g.sucursal_id = r.sucursal_id AND g.pedido_id IS NULL);

  IF v_ped.tipo_factura = 'VB' AND (v_rechazos OR v_ped.estado <> 'entregado') THEN
    v_motivo := 'vale_blanco';
  ELSIF v_ped.estado = 'entregado' AND EXISTS (SELECT 1 FROM paradas_terminadas o
                 WHERE o.pedido_id = r.pedido_id AND o.sucursal_id = r.sucursal_id AND o.id <> r.id AND o.anulada_at IS NULL AND o.superada_at IS NULL
                   AND o.resultado = 'entregado' AND o.entrega IN ('aplicada', 'ya_estaba') AND NOT public._parada_volvio(o.id)) THEN
    v_motivo := 'otra_hoja';
  ELSIF v_ped.tipo_factura IS DISTINCT FROM 'VB' AND v_ped.transportista_id IS DISTINCT FROM r.chofer_id
        AND (NOT p_fuerza OR v_ped.estado = 'entregado') THEN
    v_motivo := 'otro_chofer';
  ELSIF v_ped.estado = 'entregado' AND NOT v_rechazos THEN
    v_entrega := 'ya_estaba';
  ELSIF v_rechazos AND
        COALESCE((SELECT jsonb_object_agg(i->>'id', (i->>'cantidad')::integer)
                    FROM jsonb_array_elements(r.visto->'boletas') b CROSS JOIN LATERAL jsonb_array_elements(b->'renglones') i
                   WHERE (b->>'pedido_id')::bigint = r.pedido_id), '{}'::jsonb)
        IS DISTINCT FROM
        COALESCE((SELECT jsonb_object_agg(pi.id::text, pi.cantidad) FROM pedido_items pi WHERE pi.pedido_id = r.pedido_id), '{}'::jsonb) THEN
    -- La oficina editó el pedido, o ya cargó de la hoja lo mismo que rechazó: aplicarlo lo descontaría dos veces.
    v_motivo := 'renglones';
  END IF;

  IF v_motivo IS NULL AND v_entrega = 'aplicada' AND v_ped.estado <> 'entregado' THEN
    -- Con la fecha de la parada, si esa caja no está cerrada y es una que el chofer puede poner (#1597); si no, hoy.
    v_dia := CASE WHEN p_cuando IS NOT NULL THEN (p_cuando AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                  WHEN public.control_rendicion_cerrado(r.chofer_id, r.sucursal_id, r.dia)
                    OR public._fecha_entrega_fuera_de_rango(r.dia, r.sucursal_id, false) IS NOT NULL THEN v_hoy ELSE r.dia END;
    IF public.control_rendicion_cerrado(r.chofer_id, r.sucursal_id, v_dia) THEN
      v_motivo := 'caja_cerrada';
    END IF;
    v_cuando := CASE WHEN p_cuando IS NOT NULL THEN p_cuando
                     WHEN (r.terminada_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = v_dia THEN LEAST(r.terminada_at, now())
                     WHEN v_dia = v_hoy THEN now()
                     ELSE (v_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires' END;
  END IF;

  IF v_motivo IS NULL AND v_entrega = 'aplicada' THEN
    BEGIN
      -- Primero lo que no se entregó (con el pedido todavía en camino), lo vendido antes que los regalos: al bajar la
      -- venta, registrar_salvedad ya devuelve el regalo que se pierde, y de lo que él dijo sólo se saca lo que falte.
      FOR v_i IN
        SELECT (e->>'pedido_item_id')::bigint AS item, (e->>'cantidad')::integer AS cant, e->>'motivo' AS motivo,
               COALESCE(pi.es_bonificacion, false) AS regalo, pi.cantidad AS habia,
               sum((e->>'cantidad')::integer) OVER (PARTITION BY pi.id ORDER BY e->>'motivo')::integer AS hasta_aca
          FROM jsonb_array_elements(r.no_entregado) e
          JOIN pedido_items pi ON pi.id = (e->>'pedido_item_id')::bigint AND pi.pedido_id = r.pedido_id
         ORDER BY COALESCE(pi.es_bonificacion, false), pi.id, e->>'motivo'
      LOOP
        v_saca := v_i.cant;
        IF v_i.regalo THEN
          v_saca := COALESCE((SELECT pi.cantidad FROM pedido_items pi WHERE pi.id = v_i.item), 0) - (v_i.habia - v_i.hasta_aca);
          CONTINUE WHEN v_saca <= 0;
        END IF;
        v_s := public.registrar_salvedad(r.pedido_id, v_i.item, v_saca,
                 CASE v_i.motivo WHEN 'rechazo' THEN 'cliente_rechaza' WHEN 'roto' THEN 'producto_danado'
                                 WHEN 'vencido' THEN 'producto_vencido' ELSE 'faltante_stock' END,
                 COALESCE(r.nota, 'Parada del reparto'), NULL, v_i.motivo = 'rechazo', NULL);
        IF NOT COALESCE((v_s->>'success')::boolean, false) THEN
          -- registrar_salvedad contesta todo error como texto: uno que se arregla reintentando no es un rechazo.
          IF v_s->>'error' ~* 'deadlock|volvé a intentar|serialize|lock' THEN
            RAISE EXCEPTION 'Alguien está cambiando esta boleta en este momento: volvé a intentar en unos segundos.' USING ERRCODE = '40001';
          END IF;
          RAISE EXCEPTION '%', v_s->>'error' USING ERRCODE = 'P0001', DETAIL = COALESCE(v_s->>'codigo', '');
        END IF;
        v_salvedades := v_salvedades || (v_s->>'salvedad_id')::bigint;
      END LOOP;

      IF v_ped.estado <> 'entregado' THEN
        UPDATE pedidos SET estado = 'entregado', transportista_id = r.chofer_id, fecha_entrega = v_cuando, updated_at = now()
         WHERE id = r.pedido_id;
        UPDATE recorrido_pedidos SET hora_entrega = v_cuando
         WHERE recorrido_id = r.recorrido_id AND pedido_id = r.pedido_id AND estado_entrega = 'entregado';
      END IF;
    EXCEPTION
      WHEN serialization_failure OR deadlock_detected OR lock_not_available OR query_canceled THEN
        RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_codigo = PG_EXCEPTION_DETAIL;
        v_motivo := CASE WHEN v_codigo = 'caja_cerrada' THEN 'caja_cerrada' ELSE 'otro' END;
        v_detalle := SQLERRM;
        v_salvedades := '{}';
    END;
  END IF;

  UPDATE paradas_terminadas p
     SET entrega = CASE WHEN v_motivo IS NULL THEN v_entrega ELSE 'sin_aplicar' END,
         entrega_motivo = v_motivo, entrega_detalle = v_detalle, salvedades = v_salvedades,
         -- Hasta dónde llegaba su historial: si más adelante dice que esta entrega se revirtió (_parada_volvio).
         -- Y qué saldo a favor soltó ella al bajar el total (como pedidos_reconciliar_pagos: un pago de la boleta, o un pedazo de
         -- uno, que antes no estaba suelto): sólo ése vuelve si se corrige (_parada_credito_suelto).
         antes = v_antes || jsonb_build_object('historial', (SELECT COALESCE(max(h.id), 0) FROM pedido_historial h WHERE h.pedido_id = r.pedido_id),
                   'soltados', (SELECT COALESCE(jsonb_agg(g.id ORDER BY g.id), '[]'::jsonb) FROM pagos g
                                 WHERE g.cliente_id = r.cliente_id AND g.sucursal_id = r.sucursal_id AND g.pedido_id IS NULL AND g.id <> ALL (v_sueltos)
                                   AND (v_antes->'pagos' @> to_jsonb(g.id) OR v_antes->'pagos' @> to_jsonb(g.pago_padre_id)))),
         total_antes = v_ped.total, total_despues = (SELECT o.total FROM pedidos o WHERE o.id = r.pedido_id)
   WHERE p.id = r.id;
END
$function$;
REVOKE ALL ON FUNCTION public._parada_entregar(bigint, boolean, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_aplicar_entrega(p_parada_id bigint, p_fuerza boolean DEFAULT false, p_cuando timestamptz DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_resultado text;
  v_estado    text;
  v_hay       boolean;
BEGIN
  -- Aplica la entrega (o la no entrega) de la parada, o la deja 'sin_aplicar' con su motivo. Nunca rechaza por el
  -- estado de las cosas. p_fuerza: la oficina la aplica a mano, y puede ser de un pedido que ya se le pasó a otro.
  -- p_cuando: la hora de una entrega que se corrige; la conserva, aunque hoy a esa fecha no se pueda entregar.
  SELECT p.resultado, o.estado, o.id IS NOT NULL INTO v_resultado, v_estado, v_hay
    FROM paradas_terminadas p LEFT JOIN pedidos o ON o.id = p.pedido_id AND o.sucursal_id = p.sucursal_id
   WHERE p.id = p_parada_id;
  IF NOT v_hay OR v_estado IN ('cancelado', 'anulado') THEN
    UPDATE paradas_terminadas
       SET entrega = 'sin_aplicar', entrega_motivo = CASE WHEN v_hay THEN 'cancelado' ELSE 'borrado' END, entrega_detalle = NULL
     WHERE id = p_parada_id;
  ELSIF v_resultado = 'no_entregado' THEN
    PERFORM public._parada_no_entregar(p_parada_id);
  ELSE
    PERFORM public._parada_entregar(p_parada_id, p_fuerza, p_cuando);
  END IF;
  RETURN (SELECT entrega FROM paradas_terminadas WHERE id = p_parada_id);
END
$function$;
REVOKE ALL ON FUNCTION public._parada_aplicar_entrega(bigint, boolean, timestamptz) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5 · El cobro: si coincide con lo que veía, entra; si no, queda entero para revisar.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_cobros_propios(p_parada_id bigint)
RETURNS TABLE(cobro_id bigint)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Los cobros que el chofer hizo a este cliente en ésta y en sus otras paradas (de otro pedido).
  WITH o AS (
    SELECT t.id, t.cobro_id FROM public.paradas_terminadas r
      JOIN public.paradas_terminadas t ON t.cliente_id = r.cliente_id AND t.chofer_id = r.chofer_id AND (t.id = r.id OR t.pedido_id <> r.pedido_id)
     WHERE r.id = p_parada_id
  )
  SELECT o.cobro_id FROM o WHERE o.cobro_id IS NOT NULL
  UNION
  SELECT c.cobro_id FROM o JOIN public.cobros_para_revisar c ON c.parada_id = o.id WHERE c.cobro_id IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION public._parada_cobros_propios(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_pagos_nuevos(p_parada_id bigint)
RETURNS TABLE(pago_id bigint, pedido_id bigint, plata numeric, forma_pago text)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Los pagos que el teléfono no veía y que pueden ser la misma plata que trae la parada:
  --   · en una boleta del cobro, de quien sea;
  --   · del cliente, a la caja del chofer y cargado por otro, esté en la boleta que esté (la oficina lo carga desde la
  --     ficha y va a la boleta más vieja).
  -- Va pago por pago y no por montos: uno que se borró y otro que se cargó se compensan, y el cobro entraba dos veces.
  -- Afuera: el pedazo de un pago que ya veía, y lo que él mismo cobró en otra parada (de otro pedido: la misma boleta
  -- en dos hojas sí cuenta).
  WITH r AS (
    SELECT * FROM public.paradas_terminadas WHERE id = p_parada_id
  ), vistos AS (
    SELECT v::bigint AS id FROM r CROSS JOIN LATERAL jsonb_array_elements_text(r.visto->'pagos') v
  ), propios AS (
    SELECT cobro_id FROM public._parada_cobros_propios(p_parada_id)
  )
  SELECT g.id, g.pedido_id, g.monto + g.redondeo, g.forma_pago::text
    FROM r JOIN public.pagos g ON g.cliente_id = r.cliente_id AND g.sucursal_id = r.sucursal_id
   WHERE (g.pedido_id = ANY (r.boletas_miradas) OR g.pedido_id = r.pedido_id
          OR (g.cobrado_por = r.chofer_id AND g.usuario_id IS DISTINCT FROM r.chofer_id))
     AND NOT EXISTS (SELECT 1 FROM vistos v WHERE v.id IN (g.id, g.pago_padre_id, g.pago_origen_id))
     AND NOT EXISTS (SELECT 1 FROM propios o WHERE o.cobro_id = g.cobro_id)
     AND NOT EXISTS (SELECT 1 FROM public.pagos q JOIN propios o ON o.cobro_id = q.cobro_id WHERE q.id IN (g.pago_padre_id, g.pago_origen_id));
$function$;
REVOKE ALL ON FUNCTION public._parada_pagos_nuevos(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_motivos_cobro(p_parada_id bigint)
RETURNS text[]
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r         paradas_terminadas%ROWTYPE;
  v_boletas bigint[];
  v_miradas bigint[];
  v_plata   numeric;
  v_deben   numeric;
  v_m       text[] := '{}';
BEGIN
  -- Por qué el cobro de la parada no puede entrar derecho (vacío: entra). Se llama con la entrega ya aplicada y todo tomado.
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
  v_boletas := ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(r.cobro->'boletas') b);
  SELECT sum((m->>'monto')::numeric) INTO v_plata FROM jsonb_array_elements(r.cobro->'metodos') m;
  SELECT COALESCE(sum(GREATEST(p.total - COALESCE(p.monto_pagado, 0), 0)), 0) INTO v_deben
    FROM pedidos p WHERE p.id = ANY (v_boletas) AND p.sucursal_id = r.sucursal_id AND p.estado NOT IN ('cancelado', 'anulado');
  -- Si la plata alcanza para más que las elegidas, lo de más paga las otras: también se miran las otras que veía.
  v_miradas := v_boletas || CASE WHEN v_plata > v_deben THEN
    ARRAY(SELECT (b->>'pedido_id')::bigint FROM jsonb_array_elements(r.visto->'boletas') b WHERE (b->>'pedido_id')::bigint <> ALL (v_boletas)
                                                                                              AND NOT (r.resultado = 'no_entregado' AND (b->>'pedido_id')::bigint = r.pedido_id))
    ELSE '{}'::bigint[] END;
  UPDATE paradas_terminadas SET boletas_miradas = v_miradas WHERE id = r.id;

  IF EXISTS (SELECT 1 FROM unnest(v_boletas) b
              WHERE NOT EXISTS (SELECT 1 FROM pedidos p WHERE p.id = b AND p.sucursal_id = r.sucursal_id AND p.cliente_id = r.cliente_id
                                                          AND p.estado NOT IN ('cancelado', 'anulado') AND p.tipo_factura IS DISTINCT FROM 'VB')) THEN
    v_m := v_m || 'cancelado'::text;
  END IF;
  -- Ya no la lleva él; o eligió una que él no puede cobrar (la lleva otro, no salió).
  IF r.entrega_motivo IS NOT DISTINCT FROM 'otro_chofer'
     OR EXISTS (SELECT 1 FROM pedidos p
                 WHERE p.id = ANY (v_boletas) AND p.sucursal_id = r.sucursal_id AND p.estado NOT IN ('cancelado', 'anulado')
                   AND p.tipo_factura IS DISTINCT FROM 'VB' AND p.total > COALESCE(p.monto_pagado, 0)
                   AND NOT public._cobro_reparto_cobrable(p.id, p.estado, r.chofer_id, r.hoja_fecha)) THEN
    v_m := v_m || 'otro_chofer'::text;
  END IF;
  -- El total no es el que veía, salvo que lo haya cambiado él: lo que rechazó acá o en otra parada suya.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(r.visto->'boletas') b
               JOIN pedidos p ON p.id = (b->>'pedido_id')::bigint AND p.sucursal_id = r.sucursal_id
              WHERE p.id = ANY (v_miradas) AND p.estado NOT IN ('cancelado', 'anulado') AND p.tipo_factura IS DISTINCT FROM 'VB'
                AND p.total <> (b->>'total')::numeric
                AND NOT EXISTS (SELECT 1 FROM paradas_terminadas o
                                 WHERE o.pedido_id = p.id AND o.chofer_id = r.chofer_id AND o.anulada_at IS NULL
                                   AND o.total_antes = (b->>'total')::numeric AND o.total_despues = p.total)) THEN
    v_m := v_m || 'cambio_total'::text;
  END IF;
  -- Hay un pago que no veía; o eligió una que ya estaba paga y no la pagó él (cobrar_en_reparto eso lo rechaza).
  IF EXISTS (SELECT 1 FROM public._parada_pagos_nuevos(r.id))
     OR EXISTS (SELECT 1 FROM pedidos p
                 WHERE p.id = ANY (v_boletas) AND p.sucursal_id = r.sucursal_id AND p.estado NOT IN ('cancelado', 'anulado')
                   AND p.tipo_factura IS DISTINCT FROM 'VB' AND p.total > 0 AND p.total <= COALESCE(p.monto_pagado, 0)
                   AND NOT EXISTS (SELECT 1 FROM pagos g JOIN public._parada_cobros_propios(r.id) o ON o.cobro_id = g.cobro_id WHERE g.pedido_id = p.id)) THEN
    v_m := v_m || 'ya_cobrado'::text;
  END IF;
  IF NOT public._caja_abierta(r.chofer_id, r.sucursal_id, r.dia) THEN
    v_m := v_m || 'caja_cerrada'::text;
  END IF;
  IF public._tablero_hoy() - r.dia > 7 THEN
    v_m := v_m || 'parada_vieja'::text;
  END IF;
  -- La entrega no se pudo marcar (lo que rechazó no se descontó): cobró por otro total.
  IF cardinality(v_m) = 0 AND r.entrega = 'sin_aplicar' AND r.pedido_id = ANY (v_boletas) THEN
    v_m := v_m || 'entrega_sin_aplicar'::text;
  END IF;
  RETURN v_m;
END
$function$;
REVOKE ALL ON FUNCTION public._parada_motivos_cobro(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_aplicar_cobro(p_parada_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r         paradas_terminadas%ROWTYPE;
  v_motivos text[];
  v_c       jsonb;
  v_id      bigint;
BEGIN
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
  IF r.cobro->>'tipo' <> 'pago' THEN
    RETURN jsonb_build_object('estado', r.cobro->>'tipo');
  END IF;
  v_motivos := public._parada_motivos_cobro(p_parada_id);
  IF cardinality(v_motivos) = 0 THEN
    -- Una elegida que mientras tanto quedó paga por él mismo no recibe nada (p_saltear): lo suyo va a las otras o a favor.
    v_c := public._cobro_reparto_aplicar(r.cliente_id, r.sucursal_id, ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(r.cobro->'boletas') b),
             r.cobro->'metodos', r.dia, NULL, r.cobro->>'referencia', NULL, r.chofer_id, r.hoja_fecha, true,
             CASE WHEN r.resultado = 'no_entregado' THEN r.pedido_id END);
    UPDATE paradas_terminadas SET cobro_id = (v_c->>'cobro_id')::bigint, cobro_fecha = r.dia WHERE id = r.id;
    RETURN jsonb_build_object('estado', 'cobrado', 'monto', v_c->'cobrado', 'redondeo', v_c->'redondeo', 'a_favor', v_c->'a_favor',
                              'cobro_id', v_c->'cobro_id', 'boletas', v_c->'boletas', 'por_fifo', v_c->'por_fifo');
  END IF;
  INSERT INTO cobros_para_revisar (sucursal_id, parada_id, cliente_id, cobrado_por, pedido_ids, metodos, referencia, monto, fecha, motivos)
  SELECT r.sucursal_id, r.id, r.cliente_id, r.chofer_id, ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(r.cobro->'boletas') b),
         r.cobro->'metodos', r.cobro->>'referencia', (SELECT sum((m->>'monto')::numeric) FROM jsonb_array_elements(r.cobro->'metodos') m), r.dia, v_motivos
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('estado', 'para_revisar', 'revisar_id', v_id, 'motivos', to_jsonb(v_motivos),
                            'monto', (SELECT c.monto FROM cobros_para_revisar c WHERE c.id = v_id));
END
$function$;
REVOKE ALL ON FUNCTION public._parada_aplicar_cobro(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_cobro_estado(p_parada_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Cómo está HOY el cobro de la parada (la respuesta de terminar_parada dice cómo quedó en el momento).
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'estado', CASE WHEN p.cobro->>'tipo' <> 'pago' THEN p.cobro->>'tipo'
                          WHEN c.estado = 'pendiente' THEN 'para_revisar'
                          WHEN c.estado = 'descartado' THEN 'descartado'
                          WHEN EXISTS (SELECT 1 FROM public.pagos g WHERE g.cobro_id = COALESCE(c.cobro_id, p.cobro_id)) THEN 'cobrado'
                          ELSE 'anulado' END,
           'monto', (SELECT sum((m->>'monto')::numeric) FROM jsonb_array_elements(p.cobro->'metodos') m),
           'cobro_id', COALESCE(c.cobro_id, p.cobro_id),
           'revisar_id', c.id,
           'motivos', to_jsonb(c.motivos),
           'resuelto_motivo', c.resuelto_motivo))
    FROM public.paradas_terminadas p
    LEFT JOIN LATERAL (SELECT x.* FROM public.cobros_para_revisar x WHERE x.parada_id = p.id AND x.estado <> 'corregido' ORDER BY x.id DESC LIMIT 1) c ON true
   WHERE p.id = p_parada_id;
$function$;
REVOKE ALL ON FUNCTION public._parada_cobro_estado(bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6 · Terminar parada.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_la_llevo(p_chofer uuid, p_sucursal_id bigint, p_pedido_id bigint, p_recorrido_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Hay prueba de que el chofer llevó el pedido: está en su hoja, o en algún momento fue suyo (aunque la oficina se lo
  -- haya pasado a otro, le haya cambiado el chofer a la hoja o lo haya eliminado).
  SELECT EXISTS (SELECT 1 FROM public.recorridos r JOIN public.recorrido_pedidos rp ON rp.recorrido_id = r.id
                  WHERE r.id = p_recorrido_id AND r.sucursal_id = p_sucursal_id AND r.transportista_id = p_chofer AND rp.pedido_id = p_pedido_id)
      OR EXISTS (SELECT 1 FROM public.pedidos p WHERE p.id = p_pedido_id AND p.sucursal_id = p_sucursal_id AND p.transportista_id = p_chofer)
      OR EXISTS (SELECT 1 FROM public.pedido_historial h
                  WHERE h.pedido_id = p_pedido_id AND h.sucursal_id = p_sucursal_id AND h.campo_modificado = 'transportista_id'
                    AND p_chofer::text IN (h.valor_anterior, h.valor_nuevo))
      OR EXISTS (SELECT 1 FROM public.pedidos_eliminados e
                  WHERE e.pedido_id = p_pedido_id AND e.sucursal_id = p_sucursal_id AND e.transportista_id = p_chofer);
$function$;
REVOKE ALL ON FUNCTION public._parada_la_llevo(uuid, bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_hoja_fecha(p_chofer uuid, p_sucursal_id bigint, p_pedido_id bigint, p_recorrido_id bigint)
RETURNS date
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El día de la hoja, si es suya; o si ya no lo es, si le sacaron ese pedido ese día o después. Si no, hoy: con el número
  -- de la hoja de otro, una parada no lleva la plata a la caja de otro día. NULL: no hay tal hoja en la sucursal.
  -- No se pide que el pedido siga en ella: volver a rutearlo al día siguiente, al mismo chofer, lo borra de la de ayer sin
  -- dejar rastro, y lo que cobró ayer es de la caja de ayer.
  SELECT CASE WHEN r.transportista_id = p_chofer
                OR EXISTS (SELECT 1 FROM public.pedido_historial h
                            WHERE h.pedido_id = p_pedido_id AND h.sucursal_id = p_sucursal_id AND h.campo_modificado = 'transportista_id'
                              AND h.valor_anterior = p_chofer::text AND (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= r.fecha)
              THEN r.fecha ELSE public._tablero_hoy() END
    FROM public.recorridos r WHERE r.id = p_recorrido_id AND r.sucursal_id = p_sucursal_id;
$function$;
REVOKE ALL ON FUNCTION public._parada_hoja_fecha(uuid, bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_volvio(p_parada_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- La parada ya no es la que vale para ese pedido, y no se corrige:
  --   · se aplicó y el pedido volvió a quedar sin entregar: la oficina lo puso otra vez en la hoja, o revirtió la entrega;
  --   · la entrega que hizo se revirtió, aunque hoy figure entregado: lo entregó otra parada (la de la hoja de hoy) o lo
  --     marcó la oficina, y corregir ésta les desharía lo suyo;
  --   · la oficina la sacó de «entregas sin aplicar» y el pedido sigue en la calle con él.
  SELECT EXISTS (
    SELECT 1 FROM public.paradas_terminadas p
      JOIN public.pedidos o ON o.id = p.pedido_id AND o.sucursal_id = p.sucursal_id
      LEFT JOIN public.recorrido_pedidos rp ON rp.recorrido_id = p.recorrido_id AND rp.pedido_id = p.pedido_id AND rp.estado_entrega = 'pendiente'
     WHERE p.id = p_parada_id
       AND CASE WHEN p.entrega = 'descartada' THEN o.estado = 'asignado' AND o.transportista_id = p.chofer_id AND rp.id IS NOT NULL
                WHEN p.entrega NOT IN ('aplicada', 'ya_estaba') THEN false
                WHEN p.resultado = 'no_entregado' THEN o.estado NOT IN ('entregado', 'cancelado', 'anulado') AND rp.id IS NOT NULL
                ELSE o.estado NOT IN ('entregado', 'cancelado', 'anulado')
                     OR EXISTS (SELECT 1 FROM public.pedido_historial h
                                 WHERE h.pedido_id = p.pedido_id AND h.sucursal_id = p.sucursal_id AND h.id > (p.antes->>'historial')::bigint
                                   AND h.campo_modificado = 'estado' AND h.valor_anterior = 'entregado' AND h.valor_nuevo NOT IN ('cancelado', 'anulado')) END);
$function$;
REVOKE ALL ON FUNCTION public._parada_volvio(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.terminar_parada_impl(p_parada jsonb, p_contenido jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_chofer      uuid   := auth.uid();
  v_hoy         date   := public._tablero_hoy();
  v_pedido_id   bigint := (p_parada->>'pedido_id')::bigint;
  v_hoja_id     bigint := (p_parada->>'recorrido_id')::bigint;
  v_cuando      timestamptz := (p_parada->>'terminada_at')::timestamptz;
  v_hoja_fecha  date;
  v_cliente_id  bigint;
  v_dia         date;
  v_previa      paradas_terminadas%ROWTYPE;
  v_mismo       boolean;
  v_volvio      boolean;
  v_id          bigint;
  v_pagado      numeric;
  v_entrega     text;
  v_cobro       jsonb;
  v_respuesta   jsonb;
BEGIN
  v_hoja_fecha := public._parada_hoja_fecha(v_chofer, v_sucursal_id, v_pedido_id, v_hoja_id);
  SELECT p.cliente_id INTO v_cliente_id FROM pedidos p WHERE p.id = v_pedido_id AND p.sucursal_id = v_sucursal_id;
  IF NOT FOUND THEN
    SELECT e.cliente_id INTO v_cliente_id FROM pedidos_eliminados e WHERE e.pedido_id = v_pedido_id AND e.sucursal_id = v_sucursal_id ORDER BY e.id DESC LIMIT 1;
  END IF;
  -- El mismo texto para «no existe», «es de otra sucursal» y «nunca la llevaste».
  IF v_hoja_fecha IS NULL OR v_cliente_id IS NULL OR NOT public._parada_la_llevo(v_chofer, v_sucursal_id, v_pedido_id, v_hoja_id) THEN
    RAISE EXCEPTION 'El pedido #% no está en tu reparto', v_pedido_id USING ERRCODE = '42501';
  END IF;

  -- El día de la parada: el de la puerta, entre la fecha de su hoja y hoy. Un reloj corrido no la saca de ahí.
  v_dia := LEAST(v_hoy, GREATEST(v_hoja_fecha, (v_cuando AT TIME ZONE 'America/Argentina/Buenos_Aires')::date));

  PERFORM public._parada_tomar(v_sucursal_id, v_cliente_id, v_pedido_id,
    ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(COALESCE(p_parada->'cobro'->'boletas', '[]'::jsonb)) b),
    v_chofer, ARRAY[v_dia, v_hoy], v_hoja_id, jsonb_array_length(p_parada->'no_entregado') > 0);

  -- Con todo tomado, lo primero: ¿ya la terminó? Primero el mismo envío (los mismos datos, terminada en el mismo momento),
  -- aunque esa parada después se haya deshecho o haya vuelto a salir: no se aplica otra vez. La hora es la del teléfono
  -- contra la del teléfono: contra la del servidor, un envío que llega tarde o un reloj corrido se confundían.
  SELECT * INTO v_previa FROM paradas_terminadas p
   WHERE p.pedido_id = v_pedido_id AND p.recorrido_id = v_hoja_id AND p.chofer_id = v_chofer
     AND ((p.anulada_at IS NULL AND p.superada_at IS NULL) OR (p.contenido = p_contenido AND p.terminada_at = v_cuando))
   ORDER BY (p.contenido = p_contenido AND p.terminada_at = v_cuando) DESC, p.id DESC LIMIT 1;
  IF FOUND THEN
    v_mismo := v_previa.contenido = p_contenido AND v_previa.terminada_at = v_cuando;
    IF v_previa.anulada_at IS NOT NULL THEN
      RETURN jsonb_build_object('parada_id', v_previa.id, 'resultado', v_previa.resultado, 'ya_corregida', true,
                                'cobro', jsonb_build_object('estado', 'anulado'));
    END IF;
    v_volvio := public._parada_volvio(v_previa.id);
    IF v_volvio AND NOT v_mismo THEN
      -- La hizo de nuevo: la de antes queda como el intento anterior, con lo que haya cobrado.
      UPDATE paradas_terminadas SET superada_at = now() WHERE id = v_previa.id;
      UPDATE paradas_correcciones SET estado = 'reemplazada', resuelta_por = v_chofer, resuelta_at = now(), resuelto_motivo = 'El pedido volvió a salir'
       WHERE parada_id = v_previa.id AND estado = 'pendiente';
    ELSIF v_previa.contenido = p_contenido THEN
      -- La misma. Si la oficina ya le aceptó una corrección, lo que vale es lo corregido: que lo vuelva a leer. Y el
      -- cobro, como está hoy: «cobrado» de uno que la oficina anuló no es verdad.
      v_cobro := public._parada_cobro_estado(v_previa.id);
      RETURN v_previa.respuesta || jsonb_build_object('ya_terminada', true, 'entrega', v_previa.entrega, 'entrega_motivo', v_previa.entrega_motivo)
             || CASE WHEN v_cobro->>'estado' IS DISTINCT FROM v_previa.respuesta->'cobro'->>'estado' THEN jsonb_build_object('cobro', v_cobro) ELSE '{}'::jsonb END
             || CASE WHEN v_volvio OR v_previa.superada_at IS NOT NULL THEN jsonb_build_object('volvio_a_salir', true) ELSE '{}'::jsonb END
             || CASE WHEN EXISTS (SELECT 1 FROM paradas_correcciones k WHERE k.parada_id = v_previa.id AND k.estado = 'aceptada')
                     THEN jsonb_build_object('ya_corregida', true) ELSE '{}'::jsonb END;
    ELSE
      RAISE EXCEPTION 'Esta parada ya se terminó con otros datos: para cambiarla pedí una corrección.'
        USING ERRCODE = 'P0001', HINT = 'parada_terminada';
    END IF;
  END IF;

  SELECT COALESCE(p.monto_pagado, 0) INTO v_pagado FROM pedidos p WHERE p.id = v_pedido_id AND p.sucursal_id = v_sucursal_id AND p.cliente_id = v_cliente_id;
  IF NOT FOUND AND EXISTS (SELECT 1 FROM pedidos p WHERE p.id = v_pedido_id) THEN
    RAISE EXCEPTION 'El pedido #% cambió mientras se mandaba la parada: volvé a intentar en unos segundos.', v_pedido_id USING ERRCODE = '40001';
  END IF;

  INSERT INTO paradas_terminadas (sucursal_id, pedido_id, recorrido_id, hoja_fecha, dia, chofer_id, cliente_id, terminada_at, resultado, motivo, nota,
                                  no_entregado, cobro, visto, contenido, boletas_miradas)
  VALUES (v_sucursal_id, v_pedido_id, v_hoja_id, v_hoja_fecha, v_dia, v_chofer, v_cliente_id, v_cuando, p_parada->>'resultado', p_parada->>'motivo',
          p_parada->>'nota', p_parada->'no_entregado', p_parada->'cobro', p_parada->'visto', p_contenido, ARRAY[v_pedido_id])
  RETURNING id INTO v_id;

  v_entrega := public._parada_aplicar_entrega(v_id);
  v_cobro := public._parada_aplicar_cobro(v_id);

  -- Llegó algo de ese teléfono: es su último contacto, y una menos de las que le quedaban sin mandar.
  INSERT INTO reparto_contactos AS c (chofer_id, sucursal_id, fecha)
  SELECT v_chofer, v_sucursal_id, d FROM (SELECT DISTINCT d FROM unnest(ARRAY[v_dia, v_hoy]) d ORDER BY d) x
  ON CONFLICT (chofer_id, sucursal_id, fecha) DO UPDATE SET ultimo_contacto = now(), sin_mandar = GREATEST(c.sin_mandar - 1, 0);

  SELECT jsonb_build_object('parada_id', p.id, 'pedido_id', p.pedido_id, 'resultado', p.resultado, 'dia', p.dia,
                            'entrega', p.entrega, 'entrega_motivo', p.entrega_motivo, 'total', o.total, 'debe', GREATEST(o.total - COALESCE(o.monto_pagado, 0), 0),
                            -- Lo que había pagado de más al bajar el total por lo que rechazó.
                            'pago_de_mas', CASE WHEN cardinality(p.salvedades) > 0 THEN GREATEST(v_pagado - p.total_despues, 0) ELSE 0 END,
                            'cobro', v_cobro)
    INTO v_respuesta
    FROM paradas_terminadas p LEFT JOIN pedidos o ON o.id = p.pedido_id
   WHERE p.id = v_id;
  UPDATE paradas_terminadas SET respuesta = v_respuesta WHERE id = v_id;
  RETURN v_respuesta;
END
$function$;
REVOKE ALL ON FUNCTION public.terminar_parada_impl(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.terminar_parada(p_parada jsonb, p_client_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_parada    jsonb;
  v_contenido jsonb;
  v_previo    jsonb;
  v_resultado jsonb;
BEGIN
  IF public.current_sucursal_id() IS NULL OR NOT public._actua_como_transportista(auth.uid(), public.current_sucursal_id()) THEN
    RAISE EXCEPTION 'Sólo el chofer que lleva el reparto termina una parada' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'Falta la clave del envío' USING ERRCODE = '22023';
  END IF;
  v_parada := public._parada_leer(p_parada);
  -- La hora, la nota, la referencia y lo que se veía no hacen otra parada: el reintento las puede cambiar.
  v_contenido := (v_parada - ARRAY['terminada_at', 'nota', 'visto']) #- '{cobro,referencia}';

  v_previo := public.pago_solicitud_abrir(p_client_request_id, 'terminar_parada', v_contenido);
  IF v_previo IS NOT NULL THEN
    RETURN v_previo || jsonb_build_object('idempotent_replay', true);
  END IF;
  v_resultado := public.terminar_parada_impl(v_parada, v_contenido);
  PERFORM public.pago_solicitud_cerrar(p_client_request_id, v_resultado);
  RETURN v_resultado;
END
$function$;
COMMENT ON FUNCTION public.terminar_parada(jsonb, uuid) IS
  'La parada entera del chofer en un envío: entregada (con lo que no se entregó) o no entregada, y el cobro. Todo o nada, y repetible con la misma clave. Lo que no coincide con lo que veía queda para revisar.';
REVOKE ALL ON FUNCTION public.terminar_parada(jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.terminar_parada(jsonb, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7 · Lo que ve el chofer.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_visto(p_pedido_id bigint, p_sucursal_id bigint, p_chofer uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que el teléfono devuelve al terminar la parada: la boleta y las que el cliente debe, con sus renglones, y los
  -- pagos de esas boletas o de la caja del chofer.
  WITH p AS (
    SELECT id, cliente_id FROM public.pedidos WHERE id = p_pedido_id AND sucursal_id = p_sucursal_id
  ), b AS (
    SELECT o.id, o.total FROM p JOIN public.pedidos o ON o.cliente_id = p.cliente_id AND o.sucursal_id = p_sucursal_id
     WHERE o.id = p.id OR (o.estado NOT IN ('cancelado', 'anulado') AND o.total > COALESCE(o.monto_pagado, 0))
  )
  SELECT jsonb_build_object(
    'boletas', (SELECT jsonb_agg(jsonb_build_object('pedido_id', b.id, 'total', b.total, 'renglones',
                         (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'cantidad', i.cantidad) ORDER BY i.id) FROM public.pedido_items i WHERE i.pedido_id = b.id)) ORDER BY b.id) FROM b),
    'pagos', (SELECT COALESCE(jsonb_agg(g.id ORDER BY g.id), '[]'::jsonb) FROM p JOIN public.pagos g ON g.cliente_id = p.cliente_id AND g.sucursal_id = p_sucursal_id
               WHERE g.cobrado_por = p_chofer OR g.pedido_id IN (SELECT id FROM b)))
    FROM p;
$function$;
REVOKE ALL ON FUNCTION public._parada_visto(bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.mi_reparto(p_fecha date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc    bigint := public.current_sucursal_id();
  v_chofer uuid   := auth.uid();
  v_fecha  date   := COALESCE(p_fecha, public._tablero_hoy());
BEGIN
  IF v_suc IS NULL OR NOT public._actua_como_transportista(auth.uid(), v_suc) THEN
    RAISE EXCEPTION 'Sólo un chofer ve su reparto' USING ERRCODE = '42501';
  END IF;
  -- Sin totales de plata: el chofer no ve cuánto tiene que haber en su caja.
  RETURN jsonb_build_object('fecha', v_fecha, 'paradas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'pedido_id', x.pedido_id, 'recorrido_id', x.recorrido_id, 'orden', x.orden, 'estado_entrega', x.estado_entrega,
             'cliente_id', o.cliente_id, 'cliente_nombre', c.nombre_fantasia, 'estado', o.estado,
             -- Las boletas del cliente que puede cobrar en esta parada, y cuánto deben.
             'cobrables', COALESCE((SELECT jsonb_agg(jsonb_build_object('pedido_id', b.id, 'fecha', b.fecha, 'debe', b.total - COALESCE(b.monto_pagado, 0)) ORDER BY b.fecha, b.id)
                                      FROM pedidos b
                                     WHERE b.cliente_id = o.cliente_id AND b.sucursal_id = v_suc AND b.estado NOT IN ('cancelado', 'anulado')
                                       AND b.tipo_factura IS DISTINCT FROM 'VB' AND b.total > COALESCE(b.monto_pagado, 0)
                                       AND public._cobro_reparto_cobrable(b.id, b.estado, v_chofer, v_fecha)), '[]'::jsonb),
             'visto', public._parada_visto(x.pedido_id, v_suc, v_chofer),
             'parada_id', p.id, 'resultado', p.resultado, 'entrega', p.entrega,
             'cobro', CASE WHEN p.id IS NOT NULL THEN public._parada_cobro_estado(p.id) END,
             -- Lo que cargó, para que pueda pedir una corrección partiendo de ahí: los renglones, como salieron.
             'cargado', CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('motivo', p.motivo, 'nota', p.nota, 'no_entregado', p.no_entregado, 'cobro', p.cobro,
                          'renglones', (SELECT b->'renglones' FROM jsonb_array_elements(p.visto->'boletas') b WHERE (b->>'pedido_id')::bigint = p.pedido_id)) END,
             'correccion', (SELECT jsonb_build_object('id', k.id, 'estado', k.estado, 'motivo', k.motivo, 'nota', k.nota, 'propuesta', k.propuesta, 'resuelto_motivo', k.resuelto_motivo)
                              FROM paradas_correcciones k WHERE k.parada_id = p.id AND k.estado <> 'reemplazada' ORDER BY k.id DESC LIMIT 1))
             ORDER BY x.recorrido_id, x.orden NULLS LAST, x.pedido_id)
      FROM (SELECT rp.pedido_id::bigint AS pedido_id, r.id AS recorrido_id, rp.orden_entrega AS orden, rp.estado_entrega::text AS estado_entrega
              FROM recorridos r JOIN recorrido_pedidos rp ON rp.recorrido_id = r.id
             WHERE r.transportista_id = v_chofer AND r.sucursal_id = v_suc AND r.fecha = v_fecha AND r.estado <> 'cancelado'
            UNION ALL
            -- Las que terminó y la oficina después le sacó de la hoja.
            SELECT t.pedido_id, t.recorrido_id, NULL, NULL
              FROM paradas_terminadas t
             WHERE t.chofer_id = v_chofer AND t.sucursal_id = v_suc AND t.hoja_fecha = v_fecha AND t.anulada_at IS NULL AND t.superada_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM recorridos r JOIN recorrido_pedidos rp ON rp.recorrido_id = r.id
                                WHERE r.id = t.recorrido_id AND rp.pedido_id = t.pedido_id AND r.transportista_id = v_chofer AND r.estado <> 'cancelado')) x
      LEFT JOIN pedidos o ON o.id = x.pedido_id
      LEFT JOIN clientes c ON c.id = o.cliente_id
      LEFT JOIN paradas_terminadas p ON p.pedido_id = x.pedido_id AND p.recorrido_id = x.recorrido_id AND p.chofer_id = v_chofer AND p.anulada_at IS NULL AND p.superada_at IS NULL
                                      -- La que volvió a salir está por hacer: la de antes no la da por terminada.
                                      AND NOT (x.estado_entrega IS NOT DISTINCT FROM 'pendiente' AND public._parada_volvio(p.id))),
    '[]'::jsonb));
END
$function$;
COMMENT ON FUNCTION public.mi_reparto(date) IS
  'La hoja de ruta del chofer en una fecha. De cada parada, visto es lo que terminar_parada pide de vuelta tal cual.';
REVOKE ALL ON FUNCTION public.mi_reparto(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mi_reparto(date) TO authenticated, service_role;

CREATE FUNCTION public.reparto_contacto(p_sin_mandar integer, p_version text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc bigint := public.current_sucursal_id();
  v_hoy date   := public._tablero_hoy();
BEGIN
  IF v_suc IS NULL OR NOT public._actua_como_transportista(auth.uid(), v_suc) THEN
    RAISE EXCEPTION 'Sólo el teléfono de un chofer avisa cuántas paradas le quedan sin mandar' USING ERRCODE = '42501';
  END IF;
  IF p_sin_mandar IS NULL OR p_sin_mandar NOT BETWEEN 0 AND 1000 THEN
    RAISE EXCEPTION 'La cantidad de paradas sin mandar no se entiende' USING ERRCODE = '22023';
  END IF;
  -- El teléfono dice cuántas le quedan en total: las de los días anteriores no pueden ser más que eso.
  UPDATE reparto_contactos SET sin_mandar = p_sin_mandar
   WHERE chofer_id = auth.uid() AND sucursal_id = v_suc AND fecha < v_hoy AND sin_mandar > p_sin_mandar;
  INSERT INTO reparto_contactos AS c (chofer_id, sucursal_id, fecha, sin_mandar, version)
  VALUES (auth.uid(), v_suc, v_hoy, p_sin_mandar, left(NULLIF(btrim(p_version), ''), 60))
  ON CONFLICT (chofer_id, sucursal_id, fecha) DO UPDATE
     SET ultimo_contacto = now(), sin_mandar = excluded.sin_mandar, version = COALESCE(excluded.version, c.version);
  RETURN jsonb_build_object('success', true);
END
$function$;
REVOKE ALL ON FUNCTION public.reparto_contacto(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reparto_contacto(integer, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8 · Lo que ve la oficina.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._reparto_sin_marcar(p_chofer uuid, p_sucursal_id bigint, p_fecha date)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Las paradas de su hoja de ese día que nadie marcó todavía, también una que terminó y volvió a salir. La que la oficina
  -- ve en «entregas sin aplicar» no; la que sacó de ahí, si el pedido sigue en la calle con él, sí.
  SELECT count(*)::integer
    FROM public.recorridos r
    JOIN public.recorrido_pedidos rp ON rp.recorrido_id = r.id
    JOIN public.pedidos p ON p.id = rp.pedido_id
   WHERE r.transportista_id = p_chofer AND r.sucursal_id = p_sucursal_id AND r.fecha = p_fecha AND r.estado <> 'cancelado'
     AND rp.estado_entrega = 'pendiente' AND p.estado NOT IN ('entregado', 'cancelado', 'anulado')
     AND NOT EXISTS (SELECT 1 FROM public.paradas_terminadas t
                      WHERE t.pedido_id = rp.pedido_id AND t.recorrido_id = r.id AND t.chofer_id = p_chofer AND t.anulada_at IS NULL AND t.superada_at IS NULL
                        AND (t.entrega = 'sin_aplicar' OR (t.entrega = 'descartada' AND NOT public._parada_volvio(t.id))));
$function$;
REVOKE ALL ON FUNCTION public._reparto_sin_marcar(uuid, bigint, date) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_en_hoja(p_parada_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- «Está en la hoja»: el cobro que hay que cargar a mano del papel, hasta que alguien lo carga en la caja de ese chofer
  -- o lo saca de la lista. Una nota de crédito o un saldo a favor que se le imputa a la boleta no es esa plata.
  SELECT EXISTS (SELECT 1 FROM public.paradas_terminadas p
                  WHERE p.id = p_parada_id AND p.anulada_at IS NULL AND p.cobro->>'tipo' = 'en_hoja' AND p.hoja_resuelta_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM public._parada_pagos_nuevos(p.id) n JOIN public.pagos g ON g.id = n.pago_id
                                     WHERE g.cobrado_por = p.chofer_id AND g.pago_padre_id IS NULL AND NOT g.de_saldo_a_favor
                                       AND g.forma_pago NOT IN ('nota_credito', 'adelanto_sueldo')));
$function$;
REVOKE ALL ON FUNCTION public._parada_en_hoja(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_huella(p_parada_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que hay hoy alrededor de la parada: las boletas y los pagos del cliente, y sus cajas. Quien decide manda la que
  -- vio; si cambió, lo que decidió ya no es lo que hay.
  SELECT md5(concat_ws('|', p.id, p.entrega, p.cobro_id, p.anulada_at, p.superada_at,
           (SELECT string_agg(concat_ws(',', o.id, o.total, o.monto_pagado, o.estado, o.transportista_id), ';' ORDER BY o.id)
              FROM public.pedidos o WHERE o.cliente_id = p.cliente_id AND o.sucursal_id = p.sucursal_id
                                      AND (o.id = p.pedido_id OR o.id = ANY (p.boletas_miradas) OR o.total > COALESCE(o.monto_pagado, 0))),
           (SELECT string_agg(concat_ws(',', g.id, g.pedido_id, g.monto, g.redondeo, g.forma_pago), ';' ORDER BY g.id)
              FROM public.pagos g WHERE g.cliente_id = p.cliente_id AND g.sucursal_id = p.sucursal_id
                                    AND (g.pedido_id IS NULL OR g.pedido_id = p.pedido_id OR g.pedido_id = ANY (p.boletas_miradas)
                                         OR g.cobrado_por = p.chofer_id)),
           public._caja_abierta(p.chofer_id, p.sucursal_id, p.dia), public._caja_abierta(p.chofer_id, p.sucursal_id, public._tablero_hoy())))
    FROM public.paradas_terminadas p WHERE p.id = p_parada_id;
$function$;
REVOKE ALL ON FUNCTION public._parada_huella(bigint) FROM PUBLIC, anon, authenticated;

-- La rehace la chofer 4, con las correcciones.
CREATE FUNCTION public._vuelta_correcciones(p_sucursal_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$ SELECT '[]'::jsonb $function$;
REVOKE ALL ON FUNCTION public._vuelta_correcciones(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.vuelta_del_reparto_pendientes(p_fecha date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc   bigint := public.current_sucursal_id();
  v_fecha date   := COALESCE(p_fecha, public._tablero_hoy());
BEGIN
  IF v_suc IS NULL OR NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador o un encargado ve lo que quedó pendiente del reparto' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'fecha', v_fecha,
    -- Lo que falta decidir se lista entero, sea del día que sea; los teléfonos, los de la fecha.
    'cobros_para_revisar', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id, 'parada_id', c.parada_id, 'cobrado_por', c.cobrado_por, 'cobrado_por_nombre', f.nombre,
               'cliente_id', c.cliente_id, 'cliente_nombre', k.nombre_fantasia, 'pedido_ids', to_jsonb(c.pedido_ids),
               'monto', c.monto, 'metodos', c.metodos, 'referencia', c.referencia, 'fecha', c.fecha, 'motivos', to_jsonb(c.motivos),
               -- La plata que ya está cargada y puede ser la misma.
               'ya_cargado', COALESCE((SELECT sum(n.plata) FROM public._parada_pagos_nuevos(c.parada_id) n),
                                      CASE WHEN 'ya_cobrado' = ANY (c.motivos) THEN (SELECT sum(g.monto + g.redondeo) FROM pagos g WHERE g.pedido_id = ANY (c.pedido_ids)) END, 0),
               -- Cuánto sobró (+) o faltó (−) en la caja de aquel día, si ya se contó.
               'diferencia_caja', (SELECT rc.efectivo_contado - public._rendicion_efectivo_a_entregar(v_suc, c.cobrado_por, c.fecha)
                                     FROM rendiciones_control rc
                                    WHERE rc.sucursal_id = v_suc AND rc.transportista_id = c.cobrado_por AND rc.fecha = c.fecha AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad')),
               'huella', public._parada_huella(c.parada_id)) ORDER BY c.fecha, c.id)
        FROM cobros_para_revisar c
        LEFT JOIN perfiles f ON f.id = c.cobrado_por
        LEFT JOIN clientes k ON k.id = c.cliente_id
       WHERE c.sucursal_id = v_suc AND c.estado = 'pendiente'), '[]'::jsonb),
    'entregas_sin_aplicar', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'parada_id', p.id, 'pedido_id', p.pedido_id, 'chofer_id', p.chofer_id, 'chofer_nombre', f.nombre, 'cliente_id', p.cliente_id,
               'cliente_nombre', k.nombre_fantasia, 'fecha', p.dia, 'resultado', p.resultado, 'no_entregado', p.no_entregado,
               'motivo', p.entrega_motivo, 'detalle', p.entrega_detalle, 'cobro', public._parada_cobro_estado(p.id)) ORDER BY p.dia, p.id)
        FROM paradas_terminadas p
        LEFT JOIN perfiles f ON f.id = p.chofer_id
        LEFT JOIN clientes k ON k.id = p.cliente_id
       WHERE p.sucursal_id = v_suc AND p.anulada_at IS NULL AND p.entrega = 'sin_aplicar'), '[]'::jsonb),
    -- Una parada con la entrega sin aplicar está arriba (con su cobro): pasa acá cuando se resuelve.
    'cobros_en_hoja', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'parada_id', p.id, 'pedido_id', p.pedido_id, 'chofer_id', p.chofer_id, 'chofer_nombre', f.nombre, 'cliente_id', p.cliente_id,
               'cliente_nombre', k.nombre_fantasia, 'fecha', p.dia, 'nota', p.nota) ORDER BY p.dia, p.id)
        FROM paradas_terminadas p
        LEFT JOIN perfiles f ON f.id = p.chofer_id
        LEFT JOIN clientes k ON k.id = p.cliente_id
       WHERE p.sucursal_id = v_suc AND p.anulada_at IS NULL AND p.cobro->>'tipo' = 'en_hoja' AND p.hoja_resuelta_at IS NULL
         AND p.entrega <> 'sin_aplicar' AND public._parada_en_hoja(p.id)), '[]'::jsonb),
    'correcciones', public._vuelta_correcciones(v_suc),
    'telefonos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'chofer_id', x.chofer_id, 'chofer_nombre', f.nombre, 'ultimo_contacto', c.ultimo_contacto, 'version', c.version,
               'sin_mandar', COALESCE(c.sin_mandar, 0), 'sin_marcar', public._reparto_sin_marcar(x.chofer_id, v_suc, v_fecha)) ORDER BY f.nombre, x.chofer_id)
        FROM (SELECT r.transportista_id AS chofer_id FROM recorridos r WHERE r.sucursal_id = v_suc AND r.fecha = v_fecha AND r.estado <> 'cancelado'
              UNION
              SELECT rc.chofer_id FROM reparto_contactos rc WHERE rc.sucursal_id = v_suc AND rc.fecha = v_fecha) x
        LEFT JOIN reparto_contactos c ON c.chofer_id = x.chofer_id AND c.sucursal_id = v_suc AND c.fecha = v_fecha
        LEFT JOIN perfiles f ON f.id = x.chofer_id
       WHERE x.chofer_id IS NOT NULL), '[]'::jsonb));
END
$function$;
COMMENT ON FUNCTION public.vuelta_del_reparto_pendientes(date) IS
  'Lo que la oficina tiene que resolver de la vuelta del reparto: cobros para revisar, entregas que no se pudieron marcar, cobros que están en el papel, correcciones pedidas y el estado de cada teléfono.';
REVOKE ALL ON FUNCTION public.vuelta_del_reparto_pendientes(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vuelta_del_reparto_pendientes(date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9 · Lo que decide la oficina.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_entrega_primero(p_parada_id bigint, p_boletas bigint[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Si, antes de cargar un cobro de esas boletas, hay que resolver la entrega de la parada, que quedó sin aplicar:
  --   · el pedido no está en la calle: la plata quedaría suelta y la boleta debiendo;
  --   · rechazó algo que todavía no se descontó: el rechazo le sacaría esa plata al cobro, y el chofer la tiene en la mano.
  --     Descontado antes, lo de más queda a favor del cliente.
  SELECT EXISTS (SELECT 1 FROM public.paradas_terminadas p JOIN public.pedidos o ON o.id = p.pedido_id AND o.sucursal_id = p.sucursal_id
                  WHERE p.id = p_parada_id AND p.entrega = 'sin_aplicar' AND p.resultado = 'entregado' AND p.pedido_id = ANY (p_boletas)
                    AND o.estado <> 'cancelado' AND (o.estado NOT IN ('entregado', 'asignado') OR jsonb_array_length(p.no_entregado) > 0));
$function$;
REVOKE ALL ON FUNCTION public._parada_entrega_primero(bigint, bigint[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.resolver_cobro_para_revisar(p_id bigint, p_decision text, p_motivo text, p_huella text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc    bigint := public.current_sucursal_id();
  v_hoy    date   := public._tablero_hoy();
  v_motivo text   := NULLIF(btrim(p_motivo), '');
  c        cobros_para_revisar%ROWTYPE;
  r        paradas_terminadas%ROWTYPE;
  v_fecha  date;
  v_cobro  jsonb;
BEGIN
  IF v_suc IS NULL OR NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador decide un cobro para revisar' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('aceptar', 'descartar') THEN
    RAISE EXCEPTION 'La decisión es aceptar o descartar' USING ERRCODE = '22023';
  END IF;
  IF v_motivo IS NULL THEN
    RAISE EXCEPTION 'Escribí por qué: es lo que después explica la decisión' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM cobros_para_revisar WHERE id = p_id AND sucursal_id = v_suc;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cobro para revisar no encontrado' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO r FROM paradas_terminadas WHERE id = c.parada_id;

  PERFORM public._parada_tomar(v_suc, c.cliente_id, r.pedido_id, c.pedido_ids, c.cobrado_por, ARRAY[c.fecha, v_hoy], r.recorrido_id, false);
  SELECT * INTO c FROM cobros_para_revisar WHERE id = p_id FOR UPDATE;
  IF c.estado <> 'pendiente' THEN
    IF c.estado = (CASE p_decision WHEN 'aceptar' THEN 'aceptado' ELSE 'descartado' END) THEN
      RETURN jsonb_build_object('id', c.id, 'estado', c.estado, 'fecha', c.fecha_cobro, 'cobro_id', c.cobro_id, 'ya_resuelto', true);
    END IF;
    RAISE EXCEPTION 'Este cobro ya se había %: volvé a mirar la lista',
      CASE c.estado WHEN 'aceptado' THEN 'aceptado' WHEN 'descartado' THEN 'descartado' ELSE 'corregido' END USING ERRCODE = 'P0001', HINT = 'ya_resuelto';
  END IF;
  IF p_huella IS DISTINCT FROM public._parada_huella(c.parada_id) THEN
    RAISE EXCEPTION 'Algo cambió desde que lo miraste (otro cobro, la boleta o la caja): volvé a mirarlo antes de decidir'
      USING ERRCODE = 'P0001', HINT = 'cambio';
  END IF;

  IF p_decision = 'aceptar' THEN
    IF public._parada_entrega_primero(r.id, c.pedido_ids) THEN
      RAISE EXCEPTION 'Primero resolvé la entrega de esa parada (aplicala o sacala de la lista), y después el cobro: si entra antes, la boleta o la caja quedan mal.'
        USING ERRCODE = 'P0001', HINT = 'entrega_pendiente';
    END IF;
    -- En la caja de su día si sigue abierta; si no, en la de hoy. Nunca en la de mañana.
    v_fecha := CASE WHEN public._caja_abierta(c.cobrado_por, v_suc, c.fecha) THEN c.fecha WHEN public._caja_abierta(c.cobrado_por, v_suc, v_hoy) THEN v_hoy END;
    IF v_fecha IS NULL THEN
      RAISE EXCEPTION 'La caja de ese día y la de hoy ya están cerradas: reabrí la que corresponda y aceptalo ahí' USING ERRCODE = 'P0001', HINT = 'caja_cerrada';
    END IF;
    v_cobro := public._cobro_reparto_aplicar(c.cliente_id, v_suc,
                 ARRAY(SELECT o.id::bigint FROM pedidos o WHERE o.id = ANY (c.pedido_ids) AND o.sucursal_id = v_suc AND o.cliente_id = c.cliente_id),
                 c.metodos, v_fecha, NULL, c.referencia, NULL, c.cobrado_por, r.hoja_fecha, true,
                 CASE WHEN r.resultado = 'no_entregado' THEN r.pedido_id END);
  END IF;
  UPDATE cobros_para_revisar
     SET estado = CASE p_decision WHEN 'aceptar' THEN 'aceptado' ELSE 'descartado' END, resuelto_por = auth.uid(), resuelto_at = now(), resuelto_motivo = v_motivo,
         cobro_id = (v_cobro->>'cobro_id')::bigint, fecha_cobro = v_fecha
   WHERE id = c.id;
  RETURN jsonb_build_object('id', c.id, 'estado', CASE p_decision WHEN 'aceptar' THEN 'aceptado' ELSE 'descartado' END, 'fecha', v_fecha,
                            'cobro_id', v_cobro->'cobro_id', 'a_favor', v_cobro->'a_favor', 'redondeo', v_cobro->'redondeo', 'boletas', v_cobro->'boletas');
END
$function$;
COMMENT ON FUNCTION public.resolver_cobro_para_revisar(bigint, text, text, text) IS
  'Un administrador acepta (es otra plata: entra como un cobro del chofer) o descarta (es la misma) un cobro para revisar, con su motivo. p_huella: la que trajo la lista.';
REVOKE ALL ON FUNCTION public.resolver_cobro_para_revisar(bigint, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolver_cobro_para_revisar(bigint, text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.resolver_parada_pendiente(p_parada_id bigint, p_aplicar boolean, p_motivo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc    bigint := public.current_sucursal_id();
  v_motivo text   := NULLIF(btrim(p_motivo), '');
  r        paradas_terminadas%ROWTYPE;
BEGIN
  IF v_suc IS NULL OR NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador o un encargado resuelve una parada pendiente' USING ERRCODE = '42501';
  END IF;
  IF p_aplicar IS NULL THEN
    RAISE EXCEPTION 'Falta decir si se aplica o se saca de la lista' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id AND sucursal_id = v_suc AND anulada_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parada no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT p_aplicar AND v_motivo IS NULL THEN
    RAISE EXCEPTION 'Escribí por qué se saca de la lista' USING ERRCODE = '22023';
  END IF;

  PERFORM public._parada_tomar(v_suc, r.cliente_id, r.pedido_id, r.boletas_miradas, r.chofer_id, ARRAY[r.dia, public._tablero_hoy()], r.recorrido_id, p_aplicar);
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id FOR UPDATE;
  IF r.anulada_at IS NOT NULL OR (r.entrega <> 'sin_aplicar' AND (p_aplicar OR NOT public._parada_en_hoja(r.id))) THEN
    RETURN jsonb_build_object('parada_id', r.id, 'entrega', r.entrega, 'ya_resuelta', true);
  END IF;

  IF p_aplicar THEN
    IF public._parada_aplicar_entrega(r.id, true) = 'sin_aplicar' THEN
      SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
      RAISE EXCEPTION '%', CASE r.entrega_motivo
          WHEN 'caja_cerrada' THEN 'La caja de ese día y la de hoy ya están cerradas: reabrí una y aplicala'
          WHEN 'cancelado'    THEN 'El pedido está cancelado: si se entregó, cargá uno nuevo y sacá ésta de la lista'
          WHEN 'borrado'      THEN 'El pedido se eliminó: si se entregó, cargá uno nuevo y sacá ésta de la lista'
          WHEN 'vale_blanco'  THEN 'Es un vale blanco: arreglalo desde el pedido y sacá ésta de la lista'
          WHEN 'otro_chofer'  THEN 'El pedido ya no es de ese chofer: mirá quién lo entregó y sacá ésta de la lista'
          WHEN 'otra_hoja'    THEN 'El pedido ya se marcó en otra hoja de ruta: sacá ésta de la lista'
          WHEN 'ya_entregado' THEN 'El pedido ya figura entregado: sacá ésta de la lista'
          WHEN 'renglones'    THEN 'Los renglones del pedido cambiaron después de que salió: cargá a mano lo que no se entregó y sacá ésta de la lista'
          ELSE COALESCE(r.entrega_detalle, 'No se pudo aplicar') END
        USING ERRCODE = 'P0001', HINT = r.entrega_motivo;
    END IF;
    UPDATE paradas_terminadas SET entrega_resuelta_por = auth.uid(), entrega_resuelta_at = now(), entrega_resuelta_motivo = v_motivo WHERE id = r.id;
  ELSIF r.entrega = 'sin_aplicar' THEN
    UPDATE paradas_terminadas SET entrega = 'descartada', entrega_resuelta_por = auth.uid(), entrega_resuelta_at = now(), entrega_resuelta_motivo = v_motivo WHERE id = r.id;
  ELSE
    UPDATE paradas_terminadas SET hoja_resuelta_por = auth.uid(), hoja_resuelta_at = now(), hoja_resuelta_motivo = v_motivo WHERE id = r.id;
  END IF;
  RETURN jsonb_build_object('parada_id', r.id, 'entrega', (SELECT entrega FROM paradas_terminadas WHERE id = r.id));
END
$function$;
COMMENT ON FUNCTION public.resolver_parada_pendiente(bigint, boolean, text) IS
  'La oficina aplica la entrega que quedó sin marcar (con lo que el chofer dijo que no se entregó), o la saca de la lista con su motivo. También saca un «está en la hoja» que no era un cobro.';
REVOKE ALL ON FUNCTION public.resolver_parada_pendiente(bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolver_parada_pendiente(bigint, boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10 · SEG-A: preguntar si el que llama actúa como chofer también es mirar el rol.
-- ---------------------------------------------------------------------------
-- es_transportista() deja pasar a un administrador, y estas funciones son sólo del que lleva el reparto. Cuenta cuando
-- pregunta por auth.uid(); con un parámetro, no. Por ancla y no por md5: otras migraciones le suman renglones.
DO $sega$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
  v_de  text := '|\mpuede_leer_pedido|\mperfil_roles\M)''';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · el ancla de auditoria_definer_sin_rol no está exactamente una vez';
  END IF;
  EXECUTE replace(v_def, v_de, '|\mpuede_leer_pedido|\mperfil_roles\M|\m_actua_como_transportista\s*\(\s*auth\.uid\s*\(\s*\))''');
END
$sega$;

-- ---------------------------------------------------------------------------
-- Poscondiciones.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND (p.proname ~ '^_parada_' OR p.proname IN ('terminar_parada_impl', '_caja_abierta', '_reparto_sin_marcar', '_vuelta_correcciones'))
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · una función de server quedó al alcance de la app: %', v;
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('terminar_parada', 'mi_reparto', 'reparto_contacto', 'vuelta_del_reparto_pendientes', 'resolver_cobro_para_revisar', 'resolver_parada_pendiente')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') OR NOT p.prosecdef);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · una función de la app quedó con otros permisos: %', v;
  END IF;
  SELECT string_agg(t, ', ') INTO v
    FROM unnest(ARRAY['paradas_terminadas', 'cobros_para_revisar', 'cobros_anulados', 'paradas_correcciones', 'reparto_contactos']) t
   WHERE has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE') OR has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE')
      OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · una tabla quedó al alcance de la app: %', v;
  END IF;
  SELECT string_agg(s.firma || ' ' || s.motivo, ', ') INTO v FROM public.auditoria_definer_sin_rol() s
   WHERE s.firma ~ '^(terminar_parada|mi_reparto|reparto_contacto|vuelta_del_reparto|resolver_cobro_para_revisar|resolver_parada_pendiente)';
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 2 · SEG-A: %', v;
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
