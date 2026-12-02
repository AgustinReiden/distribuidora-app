/**
 * RutaActivaTransportista — pantalla map-first (estilo Uber) del transportista.
 *
 * El mapa ES la pantalla: paradas numeradas, posición propia en vivo (GPS
 * local), parada activa destacada con flyTo. Abajo, un bottom sheet (vaul)
 * con la tarjeta de la parada activa y sus acciones; expandido muestra la
 * lista completa. Geofence: a <100m de la parada activa entra en modo
 * "Llegaste" y al entregar avanza sola a la siguiente.
 *
 * Reemplaza a VistaRutaTransportista (lista vertical) como vista del rol
 * transportista en /pedidos. La lógica de entrega/cobro/salvedad es la misma
 * (useEntregaParada). Diseño: docs/archive/2026-06-12-ruta-activa-design.md
 */
import React, { useState, useMemo, useEffect, useCallback, Suspense } from 'react';
import { AlertTriangle, Crosshair, WifiOff, Truck, Volume2, VolumeX, LocateFixed, ArrowLeft } from 'lucide-react';
import { formatPrecio } from '../../utils/formatters';
import { haversineMeters } from '../../utils/geo';
import { useAuthData } from '../../contexts/AuthDataContext';
import { useWatchPosition } from '../../hooks/useWatchPosition';
import { useDepositoCoords, useRecorridoActivoQuery } from '../../hooks/queries';
import { useNavegacionVoz } from '../../hooks/useNavegacionVoz';
import { useWakeLock } from '../../hooks/useWakeLock';
import { useGuiaNavegacion } from '../../hooks/useGuiaNavegacion';
import { useBottomInset } from '../../hooks/useBottomInset';
import type { Coord } from '../../hooks/useNavTramo';
import { decodePolylines } from '../../utils/polyline';
import { useEntregaParada, type PedidoConCliente, type DatosPago, type DatosPagoDividido, type DatosSalvedad } from './useEntregaParada';
import SheetParada, { type LinkRutaMaps } from './SheetParada';
import BannerManiobra from './BannerManiobra';
import ModalSalvedadItem from '../modals/ModalSalvedadItem';
import ModalRegistrarPago from '../modals/ModalRegistrarPago';
import ModalCobroReparto from '../modals/ModalCobroReparto';
import ModalNoEntrega from '../modals/ModalNoEntrega';
import { supabase } from '../../hooks/supabase/base';
import { useQueryClient } from '@tanstack/react-query';
import type { MotivoNoEntrega } from '../../constants/motivosNoEntrega';
import type { PedidoDB, RegistrarSalvedadResult } from '../../types';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { errorDeSupabase } from '../../utils/errorDeSupabase';
import { faltantePedido } from '../../utils/imputacionCredito';
import { avisoParadasSinMarcar } from '../../utils/paradasSinMarcar';
import { Button } from '../ui/Button';

// Mapa con Google Maps JS (reemplaza el Leaflet; mejor reactividad y estética).
const MapaRuta = lazyWithReload(() => import('./MapaRutaGoogle'));

/** Radio del geofence de llegada, en metros */
const RADIO_LLEGADA_M = 100;
/** Accuracy máxima para confiar en el GPS (peor = IP-geoloc de desktop) */
const ACCURACY_MAX_M = 1000;
/** Más lejos que esto de la parada activa = el chofer no está en zona */
const DISTANCIA_ABSURDA_M = 50_000;
/**
 * Cuánto sube la pila de avisos (`--bottom-inset`) mientras se ve el mapa. Es
 * lo que la saca de encima de «Entregar»: sin esto «Sin conexion» y los banners
 * tapaban la barra de la parada (SheetParada, sin alto declarado, ≈69–93 px), y
 * subirla sólo el alto de la barra los dejaba a la altura del FAB «centrar»
 * (#765). 10rem = el FAB, que arranca a 7rem del borde, más sus 3rem de alto
 * (`h-12`); el safe-area se suma igual que en el FAB. Si el FAB se mueve, este
 * número se mueve con él (lo cuida src/styles/layoutVars.contract.test.ts).
 *
 * Costo aceptado: la pila topea en la ventana menos el header y entra como
 * padding, así que en la ruta le quedan ~10rem menos de alto útil. En el
 * celular vertical sobra; en un apaisado muy bajo scrollea. Toparlo con dvh
 * la volvería a meter sobre el FAB.
 */
const INSET_AVISOS_MAPA = 'calc(10rem + env(safe-area-inset-bottom))';

/** "hace 5 min" / "hace 2 h" / "ayer". Para rotular datos que no son de ahora. */
function describirAntiguedad(epochMs: number): string {
  const min = Math.floor((Date.now() - epochMs) / 60000);
  if (min < 1) return 'recién actualizada';
  if (min < 60) return `actualizada hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `actualizada hace ${h} h`;
  return 'actualizada ayer';
}

export interface RutaActivaTransportistaProps {
  onMarcarEntregado: (pedido: PedidoDB) => void;
  userId: string;
  onRegistrarSalvedad?: (data: DatosSalvedad) => Promise<RegistrarSalvedadResult>;
  onRegistrarPago?: (data: DatosPago) => Promise<unknown>;
  onRegistrarPagoDividido?: (data: DatosPagoDividido) => Promise<unknown>;
  onEntregarSinCobrar?: (pedido: PedidoDB) => void | Promise<void>;
  /**
   * Multi-rol (mig 155): vuelve a la lista de pedidos. Solo se pasa a quien
   * tiene las dos pantallas; para el transportista puro el mapa es la única,
   * así que ahí no hay a dónde volver.
   */
  onVolver?: () => void;
}

export default function RutaActivaTransportista({
  onMarcarEntregado,
  userId,
  onRegistrarSalvedad,
  onRegistrarPago,
  onRegistrarPagoDividido,
  onEntregarSinCobrar,
  onVolver,
}: RutaActivaTransportistaProps): React.ReactElement {
  const { isOnline, isAdmin } = useAuthData();
  const deposito = useDepositoCoords();
  // Guía giro-a-giro in-app: convive con el mapa y el sheet (no es overlay).
  const [guiando, setGuiando] = useState(false);
  const [vozOn, setVozOn] = useState(true);
  // Cámara de guía: se pausa cuando el chofer mueve el mapa a mano (estilo Maps);
  // el botón "centrar" la reactiva (+ bump del nonce para re-centrar).
  const [camaraSeguir, setCamaraSeguir] = useState(true);
  const [recenterNonce, setRecenterNonce] = useState(0);
  const voz = useNavegacionVoz();
  const wakeLock = useWakeLock();
  // Guiando: GPS más frecuente para seguir suave; si no, ahorro de batería.
  const { posicion } = useWatchPosition(true, guiando ? 1000 : 4000);
  // Ruta del día: el transportista lee del recorrido en_curso (las paradas que
  // armó el admin), NO de "todos sus pedidos asignados". Trae también la ruta
  // real (polylines) para dibujarla.
  // `isError`/`refetch` no son opcionales de estilo: sin ellos, un fallo de red
  // deja `data` en undefined y la pantalla lo lee como "el admin no armó la
  // ruta". Ver el early return de abajo.
  const {
    data: recorridoActivo,
    isLoading: cargandoRuta,
    isError: rutaFallo,
    refetch: reintentarRuta,
    desdeCache,
    datosDe,
  } = useRecorridoActivoQuery(userId);
  const rutaReal = useMemo(
    () => decodePolylines(recorridoActivo?.polylines),
    [recorridoActivo?.polylines],
  );
  const [seguirPosicion, setSeguirPosicion] = useState(false);
  // Parada seleccionada manualmente (tap en mapa o en la lista). null = automática.
  const [paradaSeleccionadaId, setParadaSeleccionadaId] = useState<string | null>(null);

  const queryClient = useQueryClient();

  /**
   * Registra que no se pudo entregar. El RPC (mig 144) libera el pedido para
   * re-rutearlo (transportista_id NULL, estado vuelve a 'pendiente') y le
   * avisa al preventista con el motivo.
   *
   * Para el chofer que la marcó, la parada desaparece del recorrido al
   * refrescar: su RLS sobre `pedidos` exige `transportista_id = auth.uid()`,
   * y ese campo ya quedó en NULL. Pero un admin/encargado —incluido uno con
   * el rol extra de transportista mirando su propia ruta mixta— SÍ la sigue
   * viendo, porque su RLS no filtra por transportista_id: para ellos la
   * parada queda en la lista con `estado_entrega='no_entregado'` (ver
   * `pedidosOrdenados`/`noEntregadas` más abajo, que la cuentan aparte de las
   * entregadas en vez de tratarla como completada por descarte).
   */
  const onMarcarNoEntregado = useCallback(
    async (pedidoId: string, motivo: MotivoNoEntrega, nota: string): Promise<void> => {
      const { error } = await supabase.rpc('marcar_no_entregado', {
        p_pedido_id: Number(pedidoId),
        p_motivo: motivo,
        p_nota: nota || null,
      });
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la parada quedó como no entregada. Revisá antes de reintentar.');
      // El pedido volvió a 'pendiente' y sin chofer: además de la ruta, cambia la lista de Pedidos
      // (un admin o encargado con el rol de chofer la sigue viendo, y quedaba con el estado de antes).
      void queryClient.invalidateQueries({ queryKey: ['pedidos'] });
      await queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] });
    },
    [queryClient],
  );

  // Un cobro sin confirmar puede haber entrado: se vuelve a leer el recorrido
  // para que el saldo del modal no sea el de antes del intento (#1410).
  const onCobroSinConfirmar = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] });
  }, [queryClient]);

  const entrega = useEntregaParada({
    onMarcarEntregado,
    onRegistrarPago,
    onRegistrarPagoDividido,
    onEntregarSinCobrar,
    onRegistrarSalvedad,
    onMarcarNoEntregado,
    paradas: recorridoActivo?.paradas,
    onCobroSinConfirmar,
  });

  // Paradas de la ruta del día (ya vienen ordenadas y enriquecidas del recorrido)
  const pedidosOrdenados = useMemo<PedidoConCliente[]>(
    () => recorridoActivo?.paradas ?? [],
    [recorridoActivo?.paradas],
  );

  const pendientes = useMemo(
    () => pedidosOrdenados.filter(p => p.estado === 'asignado'),
    [pedidosOrdenados],
  );
  // No contar por diferencia (`total - pendientes`): eso mete en "completadas"
  // a una parada que `marcar_no_entregado` liberó (vuelve a 'pendiente', no
  // 'asignado') junto con las realmente entregadas. Para un chofer puro la fila
  // desaparece del embed por RLS (transportista_id queda NULL) y ahí da lo
  // mismo, pero un admin/encargado que mira la misma ruta SÍ la sigue viendo
  // (su RLS no filtra por transportista_id), así que ahí "completadas" mentía.
  const noEntregadas = useMemo(
    () => pedidosOrdenados.filter(p => p.estado_entrega === 'no_entregado').length,
    [pedidosOrdenados],
  );
  const entregadas = useMemo(
    () => pedidosOrdenados.filter(p => p.estado === 'entregado').length,
    [pedidosOrdenados],
  );
  const completadas = entregadas + noEntregadas;
  const avisoSinMarcar = avisoParadasSinMarcar(pendientes.length);
  // Lo que falta cobrar (total menos lo ya pagado), no el total: un parcial de 1.000 con 400
  // cobrados aporta 600. Es el mismo `faltantePedido` que usa el resto de la app (Fr-B1).
  const porCobrar = pendientes
    .filter(p => p.estado_pago !== 'pagado')
    .reduce((sum, p) => sum + faltantePedido(p), 0);

  // Parada activa: la seleccionada manualmente, o la primera pendiente
  const paradaActiva = useMemo<PedidoConCliente | null>(() => {
    if (paradaSeleccionadaId) {
      const sel = pedidosOrdenados.find(p => p.id === paradaSeleccionadaId);
      if (sel && sel.estado === 'asignado') return sel;
    }
    return pendientes[0] || null;
  }, [paradaSeleccionadaId, pedidosOrdenados, pendientes]);

  // Si la parada seleccionada se entregó (o desapareció), volver a la automática
  useEffect(() => {
    if (!paradaSeleccionadaId) return;
    const sel = pedidosOrdenados.find(p => p.id === paradaSeleccionadaId);
    if (!sel || sel.estado !== 'asignado') setParadaSeleccionadaId(null);
  }, [paradaSeleccionadaId, pedidosOrdenados]);

  // GPS confiable: descarta la geolocalización por IP del navegador en
  // desktop (accuracy enorme) que producía el falso "808 km".
  const gpsConfiable = posicion != null && posicion.accuracy != null && posicion.accuracy <= ACCURACY_MAX_M;

  // Geofence: distancia a la parada activa. null si el GPS no es confiable o si
  // la distancia es absurda (chofer fuera de zona) → no mostrar dato falso.
  const distanciaMetros = useMemo((): number | null => {
    if (!gpsConfiable || !posicion || !paradaActiva?.cliente?.latitud || !paradaActiva?.cliente?.longitud) return null;
    const d = haversineMeters(
      { lat: posicion.lat, lng: posicion.lng },
      { lat: Number(paradaActiva.cliente.latitud), lng: Number(paradaActiva.cliente.longitud) },
    );
    return d > DISTANCIA_ABSURDA_M ? null : d;
  }, [gpsConfiable, posicion, paradaActiva]);
  const llegaste = gpsConfiable && distanciaMetros != null && distanciaMetros <= RADIO_LLEGADA_M;

  // Paradas para el mapa
  const paradasMapa = useMemo(
    () => pedidosOrdenados
      .filter(p => p.cliente?.latitud != null && p.cliente?.longitud != null)
      .map((p, i) => ({
        lat: Number(p.cliente!.latitud),
        lng: Number(p.cliente!.longitud),
        orden: p.orden_entrega || i + 1,
        titulo: p.cliente?.nombre_fantasia || 'Cliente',
        subtitulo: p.cliente?.direccion || undefined,
        entregado: p.estado === 'entregado',
        noEntregado: p.estado_entrega === 'no_entregado',
      })),
    [pedidosOrdenados],
  );

  // Links a Google Maps por tramos (pendientes, desde la ubicación actual)
  const linksRutaMaps = useMemo((): LinkRutaMaps[] => {
    const coords = pendientes
      .filter(p => p.cliente?.latitud != null && p.cliente?.longitud != null)
      .map(p => `${p.cliente!.latitud},${p.cliente!.longitud}`);
    if (coords.length === 0) return [];
    const PARADAS_POR_LINK = 10; // 9 waypoints + destino
    const links: LinkRutaMaps[] = [];
    let origen: string | null = null;
    for (let i = 0; i < coords.length; i += PARADAS_POR_LINK) {
      const grupo = coords.slice(i, i + PARADAS_POR_LINK);
      const destino = grupo[grupo.length - 1];
      const waypoints = grupo.slice(0, -1).join('|');
      links.push({
        url: `https://www.google.com/maps/dir/?api=1${origen ? `&origin=${encodeURIComponent(origen)}` : ''}&destination=${encodeURIComponent(destino)}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''}&travelmode=driving`,
        desde: i + 1,
        hasta: i + grupo.length,
      });
      origen = destino;
    }
    return links;
  }, [pendientes]);

  const handleParadaTapMapa = (orden: number): void => {
    const p = pedidosOrdenados.find(x => x.orden_entrega === orden);
    if (p && p.estado === 'asignado') {
      setParadaSeleccionadaId(p.id);
      setSeguirPosicion(false);
    }
  };

  // --- Guía giro-a-giro in-app ---
  const destinoGuia = useMemo<Coord | null>(() => {
    if (paradaActiva?.cliente?.latitud != null && paradaActiva?.cliente?.longitud != null) {
      return { lat: Number(paradaActiva.cliente.latitud), lng: Number(paradaActiva.cliente.longitud) };
    }
    return null;
  }, [paradaActiva]);

  const guia = useGuiaNavegacion({
    destino: destinoGuia,
    posicion,
    gpsConfiable,
    llegaste,
    guiando,
    vozOn,
    voz,
  });

  // Desbloquear voz/haptics/wake-lock DENTRO del gesto (requisito del navegador).
  const iniciarGuia = useCallback((): void => {
    voz.prime();
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(1); } catch { /* sin haptics */ }
    }
    wakeLock.solicitar();
    setSeguirPosicion(true);
    setCamaraSeguir(true);
    setGuiando(true);
  }, [voz, wakeLock]);

  const pararGuia = useCallback((): void => {
    wakeLock.liberar();
    voz.callar();
    setGuiando(false);
  }, [wakeLock, voz]);

  // El chofer movió el mapa a mano → pausar el seguimiento de la cámara.
  const handleArrastreMapa = useCallback((): void => setCamaraSeguir(false), []);
  // Botón "centrar": volver a seguir y re-centrar en la posición/rumbo actuales.
  const recentrarMapa = useCallback((): void => {
    setCamaraSeguir(true);
    setRecenterNonce(n => n + 1);
  }, []);

  const toggleGuia = useCallback((): void => {
    if (guiando) pararGuia(); else iniciarGuia();
  }, [guiando, iniciarGuia, pararGuia]);

  // Si se completó la ruta (o no hay parada activa), parar la guía.
  useEffect(() => {
    if (guiando && !paradaActiva) pararGuia();
  }, [guiando, paradaActiva, pararGuia]);

  // Sólo la rama del mapa tiene barra de parada y FAB; las de error, cargando y
  // sin ruta de abajo no, y ahí la pila se queda en su lugar. Va antes del
  // return temprano por el orden de los hooks.
  useBottomInset(pedidosOrdenados.length > 0 ? INSET_AVISOS_MAPA : null);

  if (pedidosOrdenados.length === 0) {
    // Tres estados distintos, no dos. El que faltaba era el error: la query
    // falla (timeout, JWT vencido, un PGRST201 por embed ambiguo — ya pasó en
    // prod), `data` queda undefined, y el chofer leía "el administrador todavía
    // no armó tu ruta del día" con el camión cargado. Llamaba a la oficina o
    // directamente no salía, y nadie podía saber que el problema era de red.
    if (rutaFallo) {
      return (
        <div className="text-center py-12 px-4">
          <WifiOff className="w-16 h-16 mx-auto text-orange-300 dark:text-orange-700 mb-4" />
          <h3 className="text-xl font-semibold text-gray-700 dark:text-gray-300 mb-2">
            No pudimos cargar tu ruta
          </h3>
          <p className="text-gray-500 dark:text-gray-500 mb-6">
            Puede ser la conexión. Tu ruta no se perdió: probá de nuevo.
          </p>
          <Button
            type="button"
            onClick={() => void reintentarRuta()}
            variant="primary"
            size="touch"
            className="px-8 font-semibold active:bg-blue-700"
          >
            Reintentar
          </Button>
        </div>
      );
    }
    // Distinguir "todavía no hay ruta armada" de "ruta cargando".
    const sinRuta = !cargandoRuta && recorridoActivo == null;
    return (
      <div className="text-center py-12">
        <Truck className="w-16 h-16 mx-auto text-gray-300 dark:text-gray-600 mb-4" />
        <h3 className="text-xl font-semibold text-gray-600 dark:text-gray-400 mb-2">
          {cargandoRuta ? 'Cargando tu ruta…' : sinRuta ? 'Todavía no tenés ruta para hoy' : 'Ruta sin paradas'}
        </h3>
        <p className="text-gray-500 dark:text-gray-500">
          {cargandoRuta
            ? 'Un momento'
            : sinRuta
              ? 'El administrador todavía no armó tu ruta del día. Cuando la arme, va a aparecer acá.'
              : 'Tu ruta de hoy no tiene paradas cargadas.'}
        </p>
      </div>
    );
  }

  return (
    // Full-bleed: compensa el padding del <main> (px-4 y el 1.5rem de abajo:
    // en la ruta no hay barra inferior y --bottom-nav-h vale 0) para que el mapa
    // ocupe todo el ancho y llegue hasta abajo de la pantalla. El alto descuenta
    // el padding-top del <main>: `--header-h` más 1rem (App.tsx).
    <div className="relative -mx-4 -mb-6 h-[calc(100dvh-var(--header-h)-1rem)] overflow-hidden">
      {/* El mapa ES la pantalla; la guía se monta encima (banner), no lo desmonta. */}
      <Suspense fallback={<div className="flex h-full items-center justify-center text-gray-400">Cargando mapa…</div>}>
        <MapaRuta
          paradas={paradasMapa}
          deposito={deposito}
          altura="full"
          // Al guiar se oculta la ruta del día completa para no confundir con el
          // tramo de navegación (rutaTramo); al parar vuelve la ruta completa.
          rutaReal={!guiando && rutaReal.length > 1 ? rutaReal : null}
          // Solo mostramos el punto azul con GPS confiable (no plantarlo en
          // medio del país con la geolocalización por IP del desktop).
          posicion={gpsConfiable && posicion ? { lat: posicion.lat, lng: posicion.lng, accuracy: posicion.accuracy, heading: posicion.heading, speed: posicion.speed } : null}
          paradaActivaOrden={paradaActiva?.orden_entrega ?? null}
          onParadaTap={handleParadaTapMapa}
          // Al guiar, el mapa sigue la posición y se acerca.
          seguirPosicion={(seguirPosicion || guiando) && gpsConfiable}
          zoomSeguir={guiando ? 17 : undefined}
          // Modo guía: con Vector Map ID activa la cámara heading-up (tilt+rumbo).
          modoGuia={guiando}
          // Tramo activo resaltado sobre la ruta del día (modo guía).
          rutaTramo={guiando && guia.rutaTramo.length > 1 ? guia.rutaTramo : null}
          // Pausa/recentrado de la cámara estilo Maps.
          camaraActiva={camaraSeguir}
          recenterNonce={recenterNonce}
          onArrastreUsuario={handleArrastreMapa}
        />
      </Suspense>

      {/* Parada bloqueada (p. ej. pedido sin datos de cliente: no se puede
          cobrar). Va por encima de todo y no se va solo: el chofer tiene que
          leerlo y decidir, porque el camino alternativo es entregar sin cobrar. */}
      {entrega.errorCobranza && (
        <div
          role="alert"
          className="absolute inset-x-3 top-3 z-50 flex items-start gap-3 rounded-2xl bg-red-600 px-4 py-3 text-white shadow-xl"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm font-medium">{entrega.errorCobranza}</p>
          <button
            type="button"
            onClick={entrega.limpiarErrorCobranza}
            className="flex-shrink-0 rounded-lg px-2 py-1 text-sm font-semibold underline underline-offset-2"
          >
            Entendido
          </button>
        </div>
      )}

      {/* Overlay superior: al guiar muestra el banner de maniobra + toggle de
          voz; si no, el progreso del día + seguir-posición. El sheet (z-40)
          queda visible debajo en ambos casos (no hay overlay full-screen). */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-30 flex items-start justify-between gap-2">
        {guiando ? (
          <div className="pointer-events-auto min-w-0 flex-1">
            <BannerManiobra
              maniobra={llegaste ? 'LLEGADA' : (guia.pasoActual?.maniobra ?? null)}
              instruccion={llegaste ? 'Llegaste a destino' : (guia.pasoActual?.instruccion ?? null)}
              distanciaMetros={llegaste ? null : guia.distManiobra}
              maniobraSiguiente={llegaste ? null : (guia.pasoSiguiente?.maniobra ?? null)}
              instruccionSiguiente={llegaste ? null : (guia.pasoSiguiente?.instruccion ?? null)}
              cargando={guia.cargando}
              error={guia.error}
            />
          </div>
        ) : (
          <div className="pointer-events-auto flex min-w-0 flex-col items-start gap-2">
            {/* Solo multi-rol: el que ademas vende vuelve a su lista de pedidos. */}
            {onVolver && (
              <button
                onClick={onVolver}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-sm font-medium text-gray-700 shadow-lg backdrop-blur transition-colors hover:bg-white dark:bg-gray-800/95 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Lista
              </button>
            )}
            <div className="rounded-2xl bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur dark:bg-gray-800/95">
              <p className="text-sm font-bold text-gray-900 dark:text-white">
                {completadas}/{pedidosOrdenados.length} entregas
                {noEntregadas > 0 && (
                  <span className="font-normal text-red-600 dark:text-red-400">
                    {' · '}{noEntregadas} no entregada{noEntregadas === 1 ? '' : 's'}
                  </span>
                )}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {formatPrecio(porCobrar)} por cobrar
              </p>
              {/* Rut-B7 (#1554): la ruta no se cierra con paradas sin marcar; se avisa antes. */}
              {avisoSinMarcar && (
                <p role="status" className="mt-1 max-w-[15rem] text-xs text-amber-700 dark:text-amber-400">
                  {avisoSinMarcar}
                </p>
              )}
            </div>
          </div>
        )}
        {guiando ? (
          <button
            onClick={() => setVozOn(v => !v)}
            className={`pointer-events-auto flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full shadow-lg backdrop-blur transition-colors ${
              vozOn ? 'bg-blue-600 text-white' : 'bg-white/95 text-gray-600 dark:bg-gray-800/95 dark:text-gray-300'
            }`}
            aria-label={vozOn ? 'Silenciar voz' : 'Activar voz'}
          >
            {vozOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
          </button>
        ) : (
          <button
            onClick={() => setSeguirPosicion(s => !s)}
            className={`pointer-events-auto flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full shadow-lg backdrop-blur transition-colors ${
              seguirPosicion ? 'bg-blue-600 text-white' : 'bg-white/95 text-gray-600 dark:bg-gray-800/95 dark:text-gray-300'
            }`}
            aria-label={seguirPosicion ? 'Dejar de seguir mi posición' : 'Seguir mi posición'}
          >
            <Crosshair className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Banner offline. Dos mensajes distintos a propósito: "no hay red" y "lo
          que estás viendo salió del teléfono, no del servidor" no son lo mismo,
          y el segundo es el que evita que el chofer confíe en una ruta vieja.
          `orange-700` y no `-500` (#921): el texto blanco sobre `orange-500` daba
          2,8:1 y se lee en la calle; sobre `orange-700` da 5,18:1. */}
      {(!isOnline || desdeCache) && (
        <div role="alert" className="absolute inset-x-3 top-20 z-20 flex items-start gap-2 rounded-xl bg-orange-700 px-3 py-2 text-white shadow-lg">
          <WifiOff className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {desdeCache ? 'Ruta guardada en el teléfono' : 'Sin conexión'}
              {datosDe ? ` — ${describirAntiguedad(datosDe)}` : ''}
            </p>
            <p className="text-xs text-orange-100">
              {desdeCache
                ? 'Puede haber cambiado. Las entregas y cobros no se guardan hasta que vuelva la señal.'
                : 'Las entregas y cobros no se están guardando.'}
            </p>
          </div>
        </div>
      )}

      {/* Botón "centrar" estilo Maps: aparece al guiar cuando el chofer movió el
          mapa a mano; lo vuelve a centrar y reactiva el seguimiento. Sus 7rem
          (estimados por encima de la barra de la parada) más su h-12 son los
          10rem de INSET_AVISOS_MAPA: si cambia uno, cambia el otro. */}
      {guiando && !camaraSeguir && (
        <button
          onClick={recentrarMapa}
          className="fixed right-4 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-30 flex h-12 w-12 items-center justify-center rounded-full bg-white text-blue-600 shadow-lg ring-1 ring-black/10 active:bg-gray-100 dark:bg-gray-800 dark:text-blue-400"
          aria-label="Centrar el mapa en mi posición"
        >
          <LocateFixed className="h-6 w-6" />
        </button>
      )}

      {/* Bottom sheet con la parada activa */}
      <SheetParada
        paradas={pedidosOrdenados}
        paradaActiva={paradaActiva}
        distanciaMetros={distanciaMetros}
        llegaste={llegaste}
        onSeleccionarParada={(id) => { setParadaSeleccionadaId(id); setSeguirPosicion(false); }}
        onEntregar={(p) => { if (guiando) pararGuia(); entrega.marcarEntregado(p); }}
        onNoEntregar={(p) => { if (guiando) pararGuia(); entrega.abrirNoEntrega(p); }}
        onSalvedad={onRegistrarSalvedad ? entrega.abrirSalvedad : undefined}
        linksRutaMaps={linksRutaMaps}
        onToggleGuia={toggleGuia}
        guiando={guiando}
      />

      {/* Modales del flujo de entrega (mismos que la vista anterior) */}
      <ModalNoEntrega
        abierto={entrega.pedidoNoEntregado !== null}
        clienteNombre={
          entrega.pedidoNoEntregado?.cliente?.nombre_fantasia
          ?? `Pedido #${entrega.pedidoNoEntregado?.id ?? ''}`
        }
        guardando={entrega.guardandoNoEntrega}
        error={entrega.errorNoEntrega}
        onCancelar={entrega.cerrarNoEntrega}
        onConfirmar={entrega.confirmarNoEntrega}
      />

      {entrega.salvedadModal && (
        <ModalSalvedadItem
          pedidoId={entrega.salvedadModal.pedidoId}
          item={entrega.salvedadModal.item}
          onSave={entrega.guardarSalvedad}
          onClose={entrega.cerrarSalvedad}
        />
      )}
      {/* #1699: el chofer cobra con el saldo del cliente a la vista, las boletas anteriores, de más y
          con el redondeo (cobrar_en_reparto, siempre con la fecha de hoy). Un admin que reparte
          sigue con ModalRegistrarPago, que le deja elegir la fecha del cobro (cobros-B3). */}
      {entrega.pedidoParaCobrar && entrega.pedidoParaCobrar.cliente && !isAdmin && (
        <ModalCobroReparto
          clienteId={String(entrega.pedidoParaCobrar.cliente.id)}
          clienteNombre={
            entrega.pedidoParaCobrar.cliente.nombre_fantasia
            || entrega.pedidoParaCobrar.cliente.razon_social
            || `Pedido #${entrega.pedidoParaCobrar.id}`
          }
          pedidoId={String(entrega.pedidoParaCobrar.id)}
          faltaPedido={entrega.saldoParaCobrar}
          onClose={entrega.cerrarModalPago}
          onCobrado={(r) => { void entrega.confirmarCobroReparto(r.canceladoPorBoleta[String(entrega.pedidoParaCobrar?.id)] ?? 0); }}
          onEntregarSinCobrar={onEntregarSinCobrar ? entrega.entregarSinCobrar : undefined}
        />
      )}
      {entrega.pedidoParaCobrar && entrega.pedidoParaCobrar.cliente && isAdmin && (
        <ModalRegistrarPago
          cliente={entrega.pedidoParaCobrar.cliente}
          saldoPendiente={entrega.saldoParaCobrar}
          pedidos={[entrega.pedidoParaCobrar as unknown as import('../../types').Pedido]}
          pedidoIdFijo={String(entrega.pedidoParaCobrar.id)}
          onClose={entrega.cerrarModalPago}
          onConfirmar={entrega.confirmarPago}
          onConfirmarDividido={onRegistrarPagoDividido ? entrega.confirmarPagoDividido : undefined}
          onEntregarSinCobrar={onEntregarSinCobrar ? entrega.entregarSinCobrar : undefined}
          // cobros-B3: sólo un admin elige otra fecha que hoy en el cobro.
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}
