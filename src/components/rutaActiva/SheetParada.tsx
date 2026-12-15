/**
 * SheetParada — barra inferior + menú a pantalla completa de la Ruta Activa.
 *
 * En vez de un sheet que se arrastra (vaul, incómodo en iOS), es una BARRA FIJA
 * abajo (resumen de la parada activa + acción primaria contextual) que, al
 * tocarla, despliega un PANEL a pantalla completa con el detalle, los productos,
 * todas las paradas y los links. Volver a tocar (o la flecha) lo oculta. Sin
 * arrastre → más mapa para manejar y cero jank de gestos.
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Navigation, Square, Check, MapPin, Phone, AlertTriangle, Gift, ChevronRight, ChevronUp, ChevronDown, Map as MapIcon, ArrowLeftRight, XCircle,
  Search, X, ArrowLeft,
} from 'lucide-react';
import { filtrarOpciones } from '../../utils/filtrarOpciones';
import { formatPrecio, getFormaPagoLabel } from '../../utils/formatters';
import { faltantePedido } from '../../utils/imputacionCredito';
import { esTipoVB, ETIQUETA_CONSUMO_INTERNO } from '../../utils/valeBlanco';
import { formatDistancia } from '../../utils/geo';
import { googleMapsNavUrl, googleMapsSearchUrl } from '../../utils/navegacion';
import type { PedidoItemDB, ProductoDB } from '../../types';
import type { PedidoConCliente } from './useEntregaParada';
import { Button } from '../ui/Button';
import { nombreDeLaLinea } from '../../utils/nombreLineaRegalo';
import { EnCapa } from '../ui/vidrio';

export interface LinkRutaMaps {
  url: string;
  desde: number;
  hasta: number;
}

export interface SheetParadaProps {
  paradas: PedidoConCliente[];
  paradaActiva: PedidoConCliente | null;
  /** Distancia GPS a la parada activa, en metros (null sin señal). */
  distanciaMetros: number | null;
  /** true cuando el GPS está a menos del radio de llegada. */
  llegaste: boolean;
  onSeleccionarParada: (pedidoId: string) => void;
  onEntregar: (pedido: PedidoConCliente) => void;
  /** Abre el flujo de "no se pudo entregar" (motivo tipificado, mig 144). */
  onNoEntregar?: (pedido: PedidoConCliente) => void;
  onSalvedad?: (pedidoId: string, item: PedidoItemDB & { producto?: ProductoDB }) => void;
  linksRutaMaps: LinkRutaMaps[];
  /** Prende/apaga la guía in-app para la parada activa (toggle). */
  onToggleGuia?: (pedido: PedidoConCliente) => void;
  /** ¿La guía está activa ahora? Define el texto del toggle (Navegar/Parar). */
  guiando?: boolean;
}

function navUrl(p: PedidoConCliente): string {
  return p.cliente?.latitud != null && p.cliente?.longitud != null
    ? googleMapsNavUrl(Number(p.cliente.latitud), Number(p.cliente.longitud))
    : googleMapsSearchUrl(p.cliente?.direccion || '');
}

/** ¿La parada es un cambio/devolución (pedido especial canal='cambio')? */
function esCambio(p: PedidoConCliente | null | undefined): boolean {
  return p?.canal === 'cambio';
}

/** Fila compacta de una parada (lista "Todas las paradas"). */
function FilaParada({ parada, numero, activa, onSelect }: {
  parada: PedidoConCliente;
  numero: number;
  activa: boolean;
  onSelect: () => void;
}) {
  const entregado = parada.estado === 'entregado';
  // Mismo rojo + "!" que el marcador del mapa (MapaRutaGoogle): una parada que
  // ya se intentó y no se pudo entregar no es "pendiente", y acá se dibujaba
  // igual que una (círculo azul con número).
  const noEntregado = parada.estado_entrega === 'no_entregado';
  return (
    <button
      onClick={onSelect}
      className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${
        activa
          ? 'border-blue-400 bg-blue-50 dark:border-blue-600 dark:bg-blue-900/30'
          : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800'
      }`}
    >
      {/* Tonos con blanco encima (#922): green-700 5,02:1 (green-500 daba 2,28),
          red-600 4,83:1, blue-500 (= brand-500) 4,87:1. */}
      <span data-testid="numero-parada" className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${entregado ? 'bg-green-700' : noEntregado ? 'bg-red-600' : 'bg-blue-500'}`}>
        {entregado ? <Check className="h-4 w-4" /> : noEntregado ? '!' : numero}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-gray-900 dark:text-white">
          {parada.cliente?.nombre_fantasia || 'Cliente'}
        </span>
        <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
          {parada.cliente?.direccion || 'Sin dirección'}
        </span>
      </span>
      {esCambio(parada) ? (
        <span className="flex flex-shrink-0 items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
          <ArrowLeftRight className="h-3 w-3" /> Cambio
        </span>
      ) : (
        <span className="flex-shrink-0 text-sm font-semibold text-gray-700 dark:text-gray-300">
          {formatPrecio(parada.total)}
        </span>
      )}
      <ChevronRight className="h-4 w-4 flex-shrink-0 text-gray-400" />
    </button>
  );
}

/**
 * Qué campos del cliente mira el buscador. Son los que trae la ruta (y su caché
 * offline): sin código ni CUIT, que no viajan en el select del recorrido.
 */
function textosBusqueda(p: PedidoConCliente): Array<string | null | undefined> {
  const c = p.cliente;
  return [c?.nombre_fantasia, c?.razon_social, c?.direccion, c?.aclaracion_direccion, c?.telefono];
}

/**
 * Detalle de una parada que ya no está pendiente (entregada o no entregada),
 * abierto desde la lista. Sólo lectura: sin entregar, no entregar ni salvedad,
 * y sin tocar la parada activa — la que está guiando el mapa sigue siendo la misma.
 */
function DetalleSoloLectura({ parada, numero, onVolver }: {
  parada: PedidoConCliente;
  numero: number;
  onVolver: () => void;
}) {
  const nombre = parada.cliente?.nombre_fantasia || 'Cliente';
  const entregado = parada.estado === 'entregado';
  const noEntregado = parada.estado_entrega === 'no_entregado';
  return (
    <section aria-label={`Detalle de ${nombre}`} className="space-y-3">
      <button
        onClick={onVolver}
        className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-blue-700 dark:text-blue-300"
      >
        <ArrowLeft className="h-4 w-4" /> Volver a las paradas
      </button>
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">Parada {numero}</span>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
          entregado
            ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
            : noEntregado
              ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
              : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'
        }`}>
          {entregado ? 'Entregada' : noEntregado ? 'No entregada' : 'Ya no está pendiente'}
        </span>
      </div>
      <p className="text-lg font-bold text-gray-900 dark:text-white">{nombre}</p>
      {parada.cliente?.razon_social && parada.cliente.razon_social !== nombre && (
        <p className="-mt-2 text-sm text-gray-500 dark:text-gray-400">{parada.cliente.razon_social}</p>
      )}
      <div className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
        <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
        <div className="min-w-0">
          <p>{parada.cliente?.direccion || 'Sin dirección'}</p>
          {parada.cliente?.aclaracion_direccion && (
            <p className="italic text-gray-500 dark:text-gray-400">{parada.cliente.aclaracion_direccion}</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {esCambio(parada) ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
            <ArrowLeftRight className="h-3.5 w-3.5" /> CAMBIO/DEVOLUCIÓN
          </span>
        ) : (
          <span className="font-semibold text-gray-900 dark:text-white">{formatPrecio(parada.total)}</span>
        )}
        {parada.cliente?.telefono && (
          <a href={`tel:${parada.cliente.telefono}`} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
            <Phone className="h-3.5 w-3.5" />
            {parada.cliente.telefono}
          </a>
        )}
      </div>
      {parada.notas && (
        <p className="rounded-lg border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800 dark:border-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-300">
          <strong>Nota:</strong> {parada.notas}
        </p>
      )}
      {(parada.items?.length || 0) > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
            Productos
          </p>
          <div className="space-y-1.5">
            {parada.items.map(item => (
              <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 p-2 text-sm dark:bg-gray-800">
                <span className="flex flex-1 items-center gap-1.5 text-gray-700 dark:text-gray-300">
                  {item.es_bonificacion && <Gift className="h-3.5 w-3.5 flex-shrink-0 text-green-700 dark:text-green-400" />}
                  {item.cantidad}x {nombreDeLaLinea(item)}
                </span>
                {!item.es_bonificacion && (
                  <span className="text-gray-500 dark:text-gray-400">{formatPrecio(item.subtotal || item.precio_unitario * item.cantidad)}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function SheetParada({
  paradas,
  paradaActiva,
  distanciaMetros,
  llegaste,
  onSeleccionarParada,
  onEntregar,
  onNoEntregar,
  onSalvedad,
  linksRutaMaps,
  onToggleGuia,
  guiando = false,
}: SheetParadaProps) {
  const [abierto, setAbierto] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  // Parada no pendiente abierta en sólo lectura (por id: se lee de `paradas`,
  // así refleja lo último que haya traído la ruta).
  const [consultadaId, setConsultadaId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const buscadorRef = useRef<HTMLInputElement>(null);
  const pendientes = paradas.filter(p => p.estado === 'asignado');

  // En memoria sobre `paradas`, nunca contra el servidor: la ruta puede venir
  // del caché del teléfono sin señal. Se respeta el orden de ruta (no el
  // ranking de filtrarOpciones): el chofer lee la lista como su recorrido.
  const filtradas = useMemo(() => {
    if (!busqueda.trim()) return paradas;
    const coinciden = new Set(filtrarOpciones(paradas, busqueda, textosBusqueda));
    return paradas.filter(p => coinciden.has(p));
  }, [paradas, busqueda]);
  // El número de cada fila es su orden de ruta real; el fallback va por la
  // posición en la ruta completa, nunca por el índice dentro del filtro.
  const numeroDe = (p: PedidoConCliente): number => p.orden_entrega || paradas.indexOf(p) + 1;
  // Mientras hay algo escrito, el detalle de la parada activa y los links se
  // esconden: el buscador queda arriba y los resultados justo debajo, en la
  // mitad de la pantalla que el teclado no tapa.
  const buscando = busqueda.trim() !== '';
  const consultada = consultadaId ? paradas.find(p => p.id === consultadaId) ?? null : null;

  // Al cerrar el panel se olvida la búsqueda y el detalle consultado: la
  // próxima vez abre con la parada activa y la lista entera.
  useEffect(() => {
    if (!abierto) { setBusqueda(''); setConsultadaId(null); }
  }, [abierto]);

  const tocarParada = (p: PedidoConCliente): void => {
    if (p.estado === 'asignado') {
      onSeleccionarParada(p.id);
      setAbierto(false);
      return;
    }
    setConsultadaId(p.id);
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  // En el celular el teclado ocupa la mitad de abajo: al enfocar, el buscador
  // sube al tope del panel y los resultados quedan entre él y el teclado.
  const enfocarBuscador = (): void => {
    const input = buscadorRef.current;
    const scroll = scrollRef.current;
    if (!input || !scroll?.scrollTo) return;
    const delta = input.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8;
    scroll.scrollTo({ top: scroll.scrollTop + delta });
  };
  const tieneCoords = paradaActiva?.cliente?.latitud != null && paradaActiva?.cliente?.longitud != null;

  // Al arrancar la guía, cerrar el panel → más mapa para manejar.
  useEffect(() => {
    if (guiando) setAbierto(false);
  }, [guiando]);

  // Acciones que abren un modal (entregar/cobro/salvedad) cierran el panel
  // primero, así el modal queda sobre el mapa sin pelear z-index con el panel.
  const entregar = (p: PedidoConCliente): void => { setAbierto(false); onEntregar(p); };
  const noEntregar = (p: PedidoConCliente): void => { setAbierto(false); onNoEntregar?.(p); };
  const salvedad = (item: PedidoItemDB & { producto?: ProductoDB }): void => {
    if (!paradaActiva || !onSalvedad) return;
    setAbierto(false);
    onSalvedad(paradaActiva.id, item);
  };

  return (
    <>
      {/* PANEL pantalla completa (se desliza desde abajo al tocar la barra) */}
      <EnCapa.Provider value>
        <div
          className={`fixed inset-0 z-50 flex flex-col bg-white transition-transform duration-300 ease-out dark:bg-gray-900 ${abierto ? 'translate-y-0' : 'pointer-events-none translate-y-full'}`}
          aria-hidden={!abierto}
        >
          <button
            onClick={() => setAbierto(false)}
            className="flex w-full flex-shrink-0 items-center justify-between gap-2 border-b border-gray-200 px-4 pb-3 pt-[max(env(safe-area-inset-top),12px)] text-left dark:border-gray-700"
          >
            <div className="min-w-0">
              <p className="truncate text-lg font-bold text-gray-900 dark:text-white">
                {paradaActiva?.cliente?.nombre_fantasia || 'Paradas de la ruta'}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">{pendientes.length} entregas pendientes</p>
            </div>
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300">
              <ChevronDown className="h-5 w-5" />
            </span>
          </button>

          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(env(safe-area-inset-bottom),16px)]">
            {consultada ? (
              <DetalleSoloLectura
                parada={consultada}
                numero={numeroDe(consultada)}
                onVolver={() => setConsultadaId(null)}
              />
            ) : (<>
            {paradaActiva && !buscando && (
              <div className="space-y-4">
                <div className="space-y-3">
                  <div className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
                    <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
                    <div className="min-w-0">
                      <p>{paradaActiva.cliente?.direccion || 'Sin dirección'}</p>
                      {paradaActiva.cliente?.aclaracion_direccion && (
                        <p className="italic text-gray-500 dark:text-gray-400">
                          {paradaActiva.cliente.aclaracion_direccion}
                        </p>
                      )}
                    </div>
                  </div>

                  {esCambio(paradaActiva) ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                          <ArrowLeftRight className="h-3.5 w-3.5" /> CAMBIO/DEVOLUCIÓN
                        </span>
                        {paradaActiva.cliente?.telefono && (
                          <a href={`tel:${paradaActiva.cliente.telefono}`} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                            <Phone className="h-3.5 w-3.5" />
                            {paradaActiva.cliente.telefono}
                          </a>
                        )}
                      </div>
                      <div className="space-y-1 rounded-lg border border-indigo-200 bg-indigo-50 p-2.5 text-sm dark:border-indigo-800 dark:bg-indigo-900/20">
                        <p className="text-gray-700 dark:text-gray-200">
                          <strong>Retirar del cliente:</strong>{' '}
                          {(paradaActiva.cambio?.cantidad_devuelta ?? '?')}x {paradaActiva.cambio?.producto_devuelto_nombre || 'producto'}
                        </p>
                        <p className="text-gray-700 dark:text-gray-200">
                          <strong>Entregar al cliente:</strong>{' '}
                          {(paradaActiva.cambio?.cantidad_entregada ?? '?')}x {paradaActiva.cambio?.producto_entregado_nombre || 'producto'}
                        </p>
                        {paradaActiva.cambio?.observaciones && (
                          <p className="italic text-gray-500 dark:text-gray-400">{paradaActiva.cambio.observaciones}</p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      {/* Vale blanco (consumo interno): no se cobra ni tiene forma de pago. */}
                      {esTipoVB(paradaActiva.tipo_factura) ? (
                        <span className="rounded-full px-2 py-0.5 text-xs font-semibold bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                          {ETIQUETA_CONSUMO_INTERNO}
                        </span>
                      ) : (<>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        paradaActiva.estado_pago === 'pagado'
                          ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'
                          : paradaActiva.estado_pago === 'parcial'
                            ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300'
                            : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                      }`}>
                        {paradaActiva.estado_pago === 'pagado' ? 'PAGADO' : paradaActiva.estado_pago === 'parcial' ? 'PARCIAL' : 'A COBRAR'}
                      </span>
                      <span className="text-gray-500 dark:text-gray-400">
                        {getFormaPagoLabel(paradaActiva.forma_pago || '')}
                      </span>
                      </>)}
                      {/* Lo que falta cobrar, no el total (Fr-B1): un parcial de 1.000 con 400
                          cobrados dice «Falta $ 600 de $ 1.000». Pagada, queda el total de la boleta. */}
                      {paradaActiva.estado_pago === 'pagado' ? (
                        <span className="font-semibold text-gray-900 dark:text-white">{formatPrecio(paradaActiva.total)}</span>
                      ) : paradaActiva.estado_pago === 'parcial' ? (
                        <span className="font-semibold text-gray-900 dark:text-white">
                          Falta {formatPrecio(faltantePedido(paradaActiva))}
                          <span className="ml-1 font-normal text-gray-500 dark:text-gray-400">de {formatPrecio(paradaActiva.total)}</span>
                        </span>
                      ) : (
                        <span className="font-semibold text-gray-900 dark:text-white">{formatPrecio(faltantePedido(paradaActiva))}</span>
                      )}
                      {paradaActiva.cliente?.telefono && (
                        <a href={`tel:${paradaActiva.cliente.telefono}`} className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                          <Phone className="h-3.5 w-3.5" />
                          {paradaActiva.cliente.telefono}
                        </a>
                      )}
                    </div>
                  )}

                  {paradaActiva.notas && (
                    <p className="rounded-lg border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800 dark:border-yellow-800 dark:bg-yellow-900/20 dark:text-yellow-300">
                      <strong>Nota:</strong> {paradaActiva.notas}
                    </p>
                  )}

                  {/* Acciones completas dentro del panel */}
                  {onToggleGuia && (guiando || !llegaste) && tieneCoords && (
                    <Button
                      onClick={() => onToggleGuia(paradaActiva)}
                      variant={guiando ? 'danger' : 'primary'}
                      size="touch"
                      className={`w-full text-sm font-semibold ${guiando ? 'active:bg-red-800' : 'active:bg-blue-800'}`}
                    >
                      {guiando ? <><Square className="h-5 w-5" /> Parar guía</> : <><Navigation className="h-5 w-5" /> Navegar</>}
                    </Button>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={navUrl(paradaActiva)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[52px] items-center justify-center gap-1.5 rounded-xl bg-blue-50 text-sm font-semibold text-blue-700 transition-colors active:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-300"
                    >
                      <MapIcon className="h-4 w-4" />
                      Maps
                    </a>
                    <Button
                      onClick={() => entregar(paradaActiva)}
                      variant={llegaste ? 'success' : 'ghost'}
                      size="touch"
                      className={`gap-1.5 text-sm font-semibold ${
                        llegaste
                          ? 'active:bg-green-800'
                          : 'bg-green-50 text-green-700 hover:bg-green-50 active:bg-green-100 dark:bg-green-900/30 dark:text-green-300 dark:hover:bg-green-900/30'
                      }`}
                    >
                      <Check className="h-5 w-5" />
                      {esCambio(paradaActiva) ? 'Completar cambio' : 'Entregar'}
                    </Button>
                  </div>

                  {/* No se pudo entregar. Antes esto no existía: el chofer solo
                      podía entregar, y después alguien cancelaba el pedido a mano
                      con un texto libre. Ahora queda el motivo y el pedido vuelve
                      al pool para repartirlo otro día. */}
                  {onNoEntregar && !esCambio(paradaActiva) && (
                    <Button
                      onClick={() => noEntregar(paradaActiva)}
                      variant="ghost"
                      size="touch"
                      className="mt-2 w-full gap-1.5 border border-rose-200 text-sm font-semibold text-rose-700 hover:bg-rose-50 active:bg-rose-50 dark:border-rose-800/50 dark:text-rose-300 dark:hover:bg-rose-900/20 dark:active:bg-rose-900/25"
                    >
                      <XCircle className="h-4 w-4" />
                      No se pudo entregar
                    </Button>
                  )}
                </div>

                {(paradaActiva.items?.length || 0) > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                      Productos de esta entrega
                    </p>
                    <div className="space-y-1.5">
                      {paradaActiva.items.map(item => (
                        <div
                          key={item.id}
                          className={`flex items-center justify-between gap-2 rounded-lg p-2 text-sm ${
                            item.es_bonificacion
                              ? 'border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/30'
                              : 'bg-gray-50 dark:bg-gray-800'
                          }`}
                        >
                          <span className="flex flex-1 items-center gap-1.5 text-gray-700 dark:text-gray-300">
                            {item.es_bonificacion && <Gift className="h-3.5 w-3.5 flex-shrink-0 text-green-600" />}
                            {item.cantidad}x {nombreDeLaLinea(item)}
                          </span>
                          {!item.es_bonificacion && (
                            <span className="text-gray-500">{formatPrecio(item.subtotal || item.precio_unitario * item.cantidad)}</span>
                          )}
                          {paradaActiva.estado === 'asignado' && onSalvedad && (
                            <button
                              onClick={() => salvedad(item)}
                              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
                              aria-label="Reportar problema con este item"
                            >
                              <AlertTriangle className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className={buscando ? '' : 'mt-5'}>
              <p className="mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                Todas las paradas
              </p>
              <div className="sticky -top-3 z-10 -mx-4 bg-white px-4 pb-2 pt-1 dark:bg-gray-900">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500 dark:text-gray-400" aria-hidden="true" />
                  {/* text-base (16 px): con menos, iOS hace zoom al enfocar. */}
                  <input
                    ref={buscadorRef}
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    aria-label="Buscar cliente en la ruta"
                    placeholder="Buscar cliente, dirección o teléfono"
                    value={busqueda}
                    onChange={(e) => setBusqueda(e.target.value)}
                    onFocus={enfocarBuscador}
                    // Enter baja el teclado: los resultados ya están filtrados.
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                    className="h-11 w-full rounded-xl border border-gray-300 bg-white pl-9 pr-11 text-base text-gray-900 placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/40 dark:border-gray-600 dark:bg-gray-800 dark:text-white dark:placeholder:text-gray-300 [&::-webkit-search-cancel-button]:appearance-none"
                  />
                  {busqueda && (
                    <button
                      type="button"
                      onClick={() => { setBusqueda(''); buscadorRef.current?.focus(); }}
                      aria-label="Borrar búsqueda"
                      className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-xl text-gray-500 active:bg-gray-100 dark:text-gray-400 dark:active:bg-gray-700"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  )}
                </div>
              </div>
              <ul aria-label="Todas las paradas" className="space-y-1.5">
                {filtradas.map(p => (
                  <li key={p.id}>
                    <FilaParada
                      parada={p}
                      numero={numeroDe(p)}
                      activa={paradaActiva?.id === p.id}
                      onSelect={() => tocarParada(p)}
                    />
                  </li>
                ))}
              </ul>
              {filtradas.length === 0 && (
                <p className="rounded-xl border border-dashed border-gray-300 p-4 text-center text-sm text-gray-600 dark:border-gray-600 dark:text-gray-300">
                  Ningún cliente coincide con “{busqueda.trim()}”
                </p>
              )}
            </div>

            {linksRutaMaps.length > 0 && !buscando && (
              <div className="mt-5">
                <p className="mb-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                  Ruta completa en Google Maps
                </p>
                <div className="flex flex-wrap gap-2">
                  {linksRutaMaps.map((link, i) => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200"
                    >
                      <MapIcon className="h-4 w-4" />
                      {linksRutaMaps.length === 1 ? 'Abrir ruta completa' : `Tramo ${i + 1} (${link.desde}-${link.hasta})`}
                    </a>
                  ))}
                </div>
              </div>
            )}
            </>)}
          </div>
        </div>
      </EnCapa.Provider>

      {/* BARRA fija inferior (siempre visible; tocar el resumen abre el panel) */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white shadow-[0_-8px_30px_rgba(0,0,0,0.18)] dark:border-gray-700 dark:bg-gray-800">
        <div className="flex items-center gap-2.5 px-4 pt-2.5 pb-[max(env(safe-area-inset-bottom),10px)]">
          {paradaActiva ? (
            <>
              <button
                onClick={() => setAbierto(o => !o)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                aria-label="Abrir el detalle de la parada"
              >
                <span className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ${llegaste ? 'bg-green-600' : 'bg-blue-600'}`}>
                  {paradaActiva.orden_entrega || '•'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-gray-900 dark:text-white">
                    {paradaActiva.cliente?.nombre_fantasia || 'Cliente'}
                  </span>
                  <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                    {llegaste
                      ? '📍 Llegaste — confirmá la entrega'
                      : distanciaMetros != null
                        ? `A ${formatDistancia(distanciaMetros)} · ${pendientes.length} pendientes`
                        : `${pendientes.length} entregas pendientes`}
                  </span>
                </span>
                <ChevronUp className={`h-5 w-5 flex-shrink-0 text-gray-400 transition-transform ${abierto ? 'rotate-180' : ''}`} />
              </button>

              {/* Acción primaria contextual (compacta → barra fina, más mapa) */}
              {llegaste ? (
                <Button
                  onClick={() => entregar(paradaActiva)}
                  variant="success"
                  size="touch"
                  className="flex-shrink-0 gap-1.5 px-4 text-sm font-semibold active:bg-green-800"
                >
                  <Check className="h-5 w-5" /> {esCambio(paradaActiva) ? 'Completar' : 'Entregar'}
                </Button>
              ) : guiando && onToggleGuia ? (
                <Button
                  onClick={() => onToggleGuia(paradaActiva)}
                  variant="danger"
                  size="touch"
                  className="flex-shrink-0 gap-1.5 px-4 text-sm font-semibold active:bg-red-800"
                >
                  <Square className="h-5 w-5" /> Parar
                </Button>
              ) : onToggleGuia && tieneCoords ? (
                <Button
                  onClick={() => onToggleGuia(paradaActiva)}
                  variant="primary"
                  size="touch"
                  className="flex-shrink-0 gap-1.5 px-4 text-sm font-semibold active:bg-blue-800"
                >
                  <Navigation className="h-5 w-5" /> Navegar
                </Button>
              ) : null}
            </>
          ) : (
            <div className="flex min-h-[44px] w-full items-center justify-between">
              <p className="font-semibold text-gray-900 dark:text-white">🎉 Ruta completada</p>
              <p className="text-sm text-gray-500 dark:text-gray-400">Sin entregas pendientes</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
