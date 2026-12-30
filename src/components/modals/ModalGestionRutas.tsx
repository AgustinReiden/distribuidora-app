import { useState, useMemo, memo, useEffect, useRef } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import {
  Loader2, AlertTriangle, Check, Truck, MapPin, Route, Clock, Navigation,
  Settings, Save, FileText, ChevronDown, ChevronUp, Phone,
  DollarSign, Package, CheckCircle, Circle, Printer, ArrowRight, CalendarDays, Pencil,
  ArrowLeftRight, Search, UserCog
} from 'lucide-react';
import ModalBase from './ModalBase';
// DENTRO del ModalBase: es un Radix Dialog portaleado con z-50 y un hermano
// `fixed inset-0 z-50` queda detrás del overlay. Ver ModalPedido.
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion';
import ModalCambioProducto, { type CambioProductoSaveData } from './ModalCambioProducto';
import { Button } from '../ui/Button';
import { useDepositoCoords, useSetDepositoMutation, useDestinoCoords, useSetDestinoMutation, useRecorridoExistenteQuery, useRutasEnCursoQuery, useRutasEnCursoMultiQuery, useCambiarTransportistaRutaMutation } from '../../hooks/queries';
import type { RegistrarCambioInput, RutaEnCurso } from '../../hooks/queries';
import type { RepartidorParam } from '../../hooks/useOptimizarRuta';
import { horarioParaRutear } from '../../hooks/useOptimizarRuta';
import { abreEnDia, barridasEfectivas, encajeEnHorario, ETIQUETA_BARRIDA, finJornadaSugerida } from '../../utils/barridas';
import type { EncajeHorario } from '../../utils/barridas';
import { fechaLocalISO, fechaHaceDias, formatDate, formatFecha, formatPrecio } from '../../utils/formatters';
import { fechaPropuestaDeRuta } from '../../utils/fechaRuta';
import { fechaQueFiltra, pedidoEnRangoDeFechas } from '../../utils/filtroFechaPedidos';
import { pedidosVisiblesRuta, separarPorFiltroFecha } from '../../utils/pedidosVisiblesRuta';
import type { PedidoDB, PerfilDB, ClienteDB, ProductoDB } from '../../types';
import { CampoNumero } from '../ui/CampoNumero'
import { numeroEditable } from '../../utils/calculations';
import { leerDecimalSinMiles, leerEntero } from '../../utils/normalizarNumero';
import { vencidasPorPedido, type VencidasDePedido } from '../../utils/vencidas';
import EtiquetaRefechado from '../pedidos/EtiquetaRefechado';
import { esperarPintado } from '../../utils/esperarPintado';
import { ubicacionesSospechosas, type UbicacionSospechosa } from '../../utils/ubicacionSospechosa';

/** Una coordenada tipeada (B20, D17): sin miles, con menos; la tecla del punto es la coma. */
const leerCoordenada = (texto: string): number => leerDecimalSinMiles(texto) ?? NaN;


const SIN_RUTAS: RutaEnCurso[] = [];

// Normaliza para búsquedas: saca acentos y pasa a minúsculas.
const normTexto = (s?: string | null): string =>
  (s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** "HH:MM" del input type="time" a minutos. NaN si está vacío o mal formado. */
const minutosDeHora = (hhmm: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

// =============================================================================
// TIPOS
// =============================================================================

/** Orden optimizado para un pedido */
export interface OrdenOptimizado {
  pedido_id: string;
  orden: number;
  cliente?: string;
  direccion?: string;
  /** "HH:MM" de llegada según el plan del optimizador (solo con ancla temporal). */
  hora_estimada?: string;
}

/** Resultado de la optimizacion de ruta */
export interface RutaOptimizadaResult {
  orden_optimizado?: OrdenOptimizado[];
  distancia_total?: number;
  duracion_total?: number;
  distancia_formato?: string;
  duracion_formato?: string;
  total_pedidos?: number;
  /** Se guardó en el orden de la lista, sin pasar por el optimizador: no hay horas ni distancia. */
  sin_optimizar?: boolean;
  /** De quién es, para qué día y con qué pedidos: lo que se ve y se imprime sale de acá (03-2). */
  transportista_id: string;
  fecha: string;
  pedidos: PedidoDB[];
}

/** Una ruta que no se pudo guardar: el motivo y de qué selección era. */
export interface GuardadoFallido {
  mensaje: string;
  transportistaId: string;
  fecha: string;
  pedidoIds: string[];
  /** Con qué horario se calculó. Sin esto se guardaba sin optimizar: no depende de la hora. */
  horaInicio?: string;
  horaFin?: string;
}

/** Datos para aplicar el orden optimizado */
export interface AplicarOrdenData {
  ordenOptimizado: OrdenOptimizado[];
  transportistaId: string;
  distancia: number | null;
  duracion: number | null;
}

/** Resultado del split multi-repartidor: una ruta armada por chofer. */
export interface RecorridoArmadoUI {
  transportista_id: string;
  transportista_nombre: string;
  total_pedidos: number;
  distancia_formato?: string;
  duracion_formato?: string;
  /** Paradas (pedido_id en orden) para reconstruir la lista en la vista resultado. */
  pedido_ids: string[];
}

export interface RutaMultiResultadoUI {
  recorridos: RecorridoArmadoUI[];
  /** pedido_id de los pedidos que quedaron sin chofer: el optimizador no los acomodó y no había cupo. */
  skipped: string[];
}

/** Pedido con orden optimizado extendido */
interface PedidoOrdenado extends PedidoDB {
  orden_optimizado?: number;
  /** "HH:MM" que planificó el optimizador para llegar a esta parada. */
  hora_estimada?: string;
}

/** Props del componente PedidoRutaCard */
interface PedidoRutaCardProps {
  pedido: PedidoOrdenado;
  orden: number;
  isFirst: boolean;
  isLast: boolean;
}

/** Props del componente principal */
export interface ModalGestionRutasProps {
  transportistas: PerfilDB[];
  pedidos: PedidoDB[];
  /** Para el modal de cambio/devolución embebido (agregar parada). */
  clientes?: ClienteDB[];
  productos?: ProductoDB[];
  /** Lo que cada pedido lleva y va a estar vencido el día de la ruta. Se avisa y no frena. */
  vencidosPorPedido?: VencidasDePedido[];
  /** Qué pedidos se están eligiendo y para qué día: con eso se buscan sus vencidas. */
  onPedidosALaVista?: (ids: string[], fecha: string) => void;
  /** La sucursal arma la ruta y la reparte el mismo día: propone la fecha de hoy. Sin dato, mañana. */
  rutaSaleMismoDia?: boolean;
  /**
   * Crea una parada de cambio (pedido especial canal='cambio') y devuelve su
   * pedido_id, que se agrega automáticamente a la selección de la ruta.
   */
  onCrearCambio?: (data: RegistrarCambioInput) => Promise<string | null>;
  /**
   * Arma la ruta del día: optimiza los pedidos seleccionados y la guarda en
   * un solo paso (el container encadena optimizar + aplicar_orden_ruta).
   */
  onArmarRuta: (transportistaId: string, pedidos: PedidoDB[], fecha: string, horaInicio: string, horaFin: string) => void;
  /**
   * La salida si el optimizador falla (03-5): guarda la selección por franja horaria, en el orden
   * de la lista y sin horas estimadas.
   */
  onGuardarSinOptimizar?: (transportistaId: string, pedidos: PedidoDB[], fecha: string) => void;
  /** La última ruta calculada que no se pudo guardar (03-2). Mientras está, no hay `rutaOptimizada`. */
  guardadoFallido?: GuardadoFallido | null;
  /** Guarda otra vez la de `guardadoFallido`, con el orden ya calculado. */
  onReintentarGuardado?: () => void;
  /**
   * Divide los pedidos seleccionados entre varios repartidores (N recorridos).
   * Cada repartidor puede traer máx paradas y zonas preferidas.
   */
  onArmarRutaMulti?: (repartidores: RepartidorParam[], pedidos: PedidoDB[], fecha: string, horaInicio: string, horaFin: string) => void;
  onExportarPDF: (transportista: PerfilDB | undefined, pedidos: PedidoOrdenado[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => void;
  /** Descarga el manifiesto de carga (PDF aparte de la hoja de ruta, #829). */
  onExportarManifiesto?: (transportista: PerfilDB | undefined, pedidos: PedidoOrdenado[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => void;
  /** Hoja de ruta + manifiesto de carga en un solo PDF (la tercera opcion, ademas de las dos separadas). */
  onExportarHojaRutaYManifiesto?: (transportista: PerfilDB | undefined, pedidos: PedidoOrdenado[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => void;
  /** Imprime las comandas (duplicado por pedido) de la ruta recién armada. */
  onImprimirComandas?: (pedidos: PedidoOrdenado[]) => void | Promise<void>;
  onClose: () => void;
  /** true mientras se optimiza/guarda la ruta del día */
  loading: boolean;
  guardando: boolean;
  /** La ruta YA GUARDADA: prende «Ruta guardada» y los botones de imprimir. */
  rutaOptimizada: RutaOptimizadaResult | null;
  /** Resultado del split multi-repartidor (vista de resultado). */
  rutaMulti?: RutaMultiResultadoUI | null;
  /** Zonas activas (para elegir zonas preferidas por chofer en modo dividir). */
  zonas?: Array<{ id: string; nombre: string }>;
  error: string | null;
}

/** Mapa de colores para estado de pago */
type EstadoPagoColors = Record<string, string>;

/** Mapa de etiquetas para forma de pago */
type FormaPagoLabels = Record<string, string>;

/** Totales calculados */
interface Totales {
  pedidos: number;
  total: number;
  pendienteCobro: number;
  items: number;
}

/** Lo que salió mal, en el pie del modal: el motivo y, abajo, cómo seguir. */
function AvisoDelPie({ mensaje, children }: { mensaje: string; children?: ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2 dark:border-red-800/50 dark:bg-red-900/20">
      <p className="flex items-start gap-2 text-sm font-medium text-red-800 dark:text-red-200">
        <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
        <span>{mensaje}</span>
      </p>
      {children}
    </div>
  );
}

// Componente para mostrar cada pedido en la lista de ruta
/**
 * Chip con la hora a la que el plan llega a la parada, contrastada contra el
 * horario del cliente. Es el control que faltaba: hasta ahora la ruta se armaba
 * y recién en la calle se veía que una parada caía con el local cerrado.
 */
const HoraEstimada = memo(function HoraEstimada({ pedido }: { pedido: PedidoOrdenado }) {
  if (!pedido.hora_estimada) return null;
  const horario = horarioParaRutear(pedido.cliente);
  const encaje = encajeEnHorario(pedido.hora_estimada, horario);
  const estilo: Record<EncajeHorario, string> = {
    ok: 'bg-green-50 text-green-700 border-green-200',
    temprano: 'bg-amber-50 text-amber-700 border-amber-200',
    tarde: 'bg-red-50 text-red-700 border-red-200',
    desconocido: 'bg-gray-50 text-gray-600 border-gray-200',
  };
  const detalle: Record<EncajeHorario, string> = {
    ok: '',
    temprano: ` · abre ${horario}`,
    tarde: ` · cierra ${horario}`,
    desconocido: '',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full border ${estilo[encaje]}`}
      title={horario ? `Horario del cliente: ${horario}` : 'El cliente no tiene horario cargado'}
    >
      <Clock className="w-3 h-3" />
      Llega ~{pedido.hora_estimada}{detalle[encaje]}
    </span>
  );
});

const PedidoRutaCard = memo(function PedidoRutaCard({ pedido, orden, isFirst, isLast }: PedidoRutaCardProps) {
  const estadoPagoColors: EstadoPagoColors = {
    pagado: 'bg-green-100 text-green-700 border-green-200',
    parcial: 'bg-yellow-100 text-yellow-700 border-yellow-200',
    pendiente: 'bg-red-100 text-red-700 border-red-200'
  };

  const formaPagoLabels: FormaPagoLabels = {
    efectivo: 'Efectivo',
    transferencia: 'Transferencia',
    cheque: 'Cheque',
    cuenta_corriente: 'Cta. Corriente',
    tarjeta: 'Tarjeta',
    adelanto_sueldo: 'Adelanto de sueldo',
    nota_credito: 'Nota de crédito'
  };

  return (
    <div className="relative">
      {/* Linea de conexion */}
      {!isLast && (
        <div className="absolute left-6 top-16 bottom-0 w-0.5 bg-blue-200" style={{ height: 'calc(100% - 3rem)' }} />
      )}

      <div className="flex gap-4 p-4 bg-white rounded-xl border border-gray-200 shadow-sm hover:shadow-md transition-shadow">
        {/* Numero de orden. Tonos con blanco encima (#922): green-700 5,02:1 y
            red-600 4,83:1 (green-500 y red-500 daban 2,28 y 3,76; un text-lg en
            negrita no llega a "texto grande" y pide 4,5:1), blue-500 (= brand-500) 4,87:1. */}
        <div className="flex flex-col items-center">
          <div className={`w-12 h-12 rounded-full flex items-center justify-center text-white font-bold text-lg ${isFirst ? 'bg-green-700' : isLast ? 'bg-red-600' : 'bg-blue-500'}`}>
            {orden}
          </div>
          {!isLast && <ArrowRight className="w-4 h-4 text-blue-300 mt-2 rotate-90" />}
        </div>

        {/* Info del pedido */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 mb-2">
            <div>
              <h4 className="font-semibold text-gray-900 truncate">
                {pedido.cliente?.nombre_fantasia || 'Cliente'}
              </h4>
              <p className="text-sm text-gray-500">Pedido #{pedido.id}</p>
            </div>
            <span className={`px-2 py-1 text-xs font-medium rounded-full border ${estadoPagoColors[pedido.estado_pago || 'pendiente'] || estadoPagoColors.pendiente}`}>
              {pedido.estado_pago === 'pagado' ? 'Pagado' : pedido.estado_pago === 'parcial' ? 'Parcial' : 'Pendiente'}
            </span>
          </div>

          <div className="space-y-1.5 text-sm">
            <div className="flex items-center gap-2 text-gray-600">
              <MapPin className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <span className="truncate">{pedido.cliente?.direccion || 'Sin direccion'}</span>
            </div>

            {pedido.cliente?.telefono && (
              <div className="flex items-center gap-2 text-gray-600">
                <Phone className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span>{pedido.cliente.telefono}</span>
              </div>
            )}

            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2 text-gray-600">
                <DollarSign className="w-4 h-4 text-gray-400" />
                <span className="font-medium">{formatPrecio(pedido.total)}</span>
              </div>
              <div className="flex items-center gap-2 text-gray-500">
                <Package className="w-4 h-4 text-gray-400" />
                <span>{pedido.items?.length || 0} items</span>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-gray-500">
                {formaPagoLabels[pedido.forma_pago || 'efectivo'] || 'Efectivo'}
              </span>
              <HoraEstimada pedido={pedido} />
            </div>
          </div>

          {pedido.notas && (
            <div className="mt-2 p-2 bg-yellow-50 rounded-lg border border-yellow-100">
              <p className="text-xs text-yellow-700 italic">"{pedido.notas}"</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

// Componente principal del modal
const ModalGestionRutas = memo(function ModalGestionRutas({
  transportistas,
  pedidos,
  clientes = [],
  productos = [],
  vencidosPorPedido,
  onPedidosALaVista,
  rutaSaleMismoDia,
  onCrearCambio,
  onArmarRuta,
  onGuardarSinOptimizar,
  guardadoFallido = null,
  onReintentarGuardado,
  onArmarRutaMulti,
  onExportarPDF,
  onExportarManifiesto,
  onExportarHojaRutaYManifiesto,
  onImprimirComandas,
  onClose,
  loading,
  guardando,
  rutaOptimizada,
  rutaMulti = null,
  zonas = [],
  error
}: ModalGestionRutasProps) {
  const [cambioOpen, setCambioOpen] = useState<boolean>(false);
  // Modo de armado: un solo chofer (con edición in-place) o dividir entre varios.
  const [modoDividir, setModoDividir] = useState<boolean>(false);
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null);
  // Modo dividir: repartidores elegidos + sus parámetros (máx paradas, zonas).
  const [repartidoresSel, setRepartidoresSel] = useState<Set<string>>(new Set());
  const [paramsPorChofer, setParamsPorChofer] = useState<Record<string, { maxParadas: string; zonas: string[] }>>({});
  const [transportistaSeleccionado, setTransportistaSeleccionado] = useState<string>('');
  const [busquedaPedido, setBusquedaPedido] = useState<string>('');
  // Fecha de entrega de la ruta: la propuesta (mañana, o hoy en la sucursal que la reparte el mismo día:
  // ver `fechaPropuestaDeRuta`) hasta que se elige otra, de hoy en adelante. Se propone desde el día en
  // que se abrió: a medianoche no se corre sola. Y no es el valor inicial del estado, porque la
  // configuración de la sucursal puede llegar con la ventana ya abierta.
  const hoyISO = fechaLocalISO();
  const mananaISO = fechaHaceDias(-1);
  const siguienteISO = fechaPropuestaDeRuta(hoyISO);
  const [hoyAlAbrir] = useState<string>(hoyISO);
  const [fechaElegida, setFechaEntrega] = useState<string | null>(null);
  const fechaEntrega = fechaElegida ?? fechaPropuestaDeRuta(hoyAlAbrir, rutaSaleMismoDia);
  // Elegido el chofer (o «Dividir»), la fecha es la de lo que se está armando y ya no se mueve sola: con
  // otra fecha se vuelve a tildar desde cero, y en «Dividir» entraba de nuevo un pedido que se había sacado.
  const fijarFecha = (): void => setFechaEntrega(fechaEntrega);
  const errorDeFecha = fechaEntrega === '' ? 'Elegí la fecha de la ruta.'
    : fechaEntrega < hoyISO ? 'Esa fecha ya pasó: elegí otra.' : null;
  const atajosFecha = [
    { nombre: 'Hoy', fecha: hoyISO },
    { nombre: 'Mañana', fecha: mananaISO },
    // El sábado, mañana es domingo y no se reparte.
    ...(siguienteISO !== mananaISO ? [{ nombre: 'Lunes', fecha: siguienteISO }] : []),
  ];
  // Hora a la que arranca el recorrido (sale del depósito). Ancla las ventanas
  // horarias en la optimización para priorizar los horarios de entrega.
  const [horaInicio, setHoraInicio] = useState<string>('08:00');
  // Hora a la que termina el reparto. Acota qué franjas del cliente son entregas
  // posibles de verdad: la ventana de la noche de un local cortado no lo es, y
  // sin este corte el optimizador la usaba para dar la parada por resuelta.
  // Sigue a la hora de salida hasta que el admin la toca a mano.
  const [horaFin, setHoraFin] = useState<string>(() => finJornadaSugerida('08:00'));
  const horaFinEditada = useRef<boolean>(false);
  useEffect(() => {
    if (!horaFinEditada.current) setHoraFin(finJornadaSugerida(horaInicio));
  }, [horaInicio]);
  // Negado a propósito: si alguna hora quedó vacía el input da NaN, y NaN en una
  // comparación normal daría "válido" y armaría la ruta sin ancla temporal.
  const jornadaInvalida = !(minutosDeHora(horaFin) > minutosDeHora(horaInicio));
  // Filtro de fecha para acotar el pool de disponibles (suelen acumularse
  // pendientes/en preparación de varios días). Se puede filtrar por fecha de
  // pedido o por fecha de entrega programada (ver filtroTipoFecha).
  const [filtroDesde, setFiltroDesde] = useState<string>('');
  const [filtroHasta, setFiltroHasta] = useState<string>('');
  // Columna por la que filtra el pool: 'pedido' (fecha) o 'entrega'
  // (fecha_entrega_programada, con fallback a fecha). Default 'entrega' porque la
  // ruta del día se identifica por su fecha de reparto.
  const [filtroTipoFecha, setFiltroTipoFecha] = useState<'pedido' | 'entrega'>('entrega');
  const [mostrarConfigDeposito, setMostrarConfigDeposito] = useState<boolean>(false);
  const [depositoLat, setDepositoLat] = useState<string>('');
  const [depositoLng, setDepositoLng] = useState<string>('');
  const [destinoLat, setDestinoLat] = useState<string>('');
  const [destinoLng, setDestinoLng] = useState<string>('');
  const [depositoGuardado, setDepositoGuardado] = useState<boolean>(false);
  const [vistaActiva, setVistaActiva] = useState<'optimizar' | 'resultado'>('optimizar');

  // Depósito (origen) y punto de llegada opcional (destino) de la sucursal
  // (DB, mig 082/087) — compartidos con la optimización y el mapa.
  const deposito = useDepositoCoords();
  const setDepositoMut = useSetDepositoMutation();
  const destinoRuta = useDestinoCoords();
  const setDestinoMut = useSetDestinoMutation();

  // Cargar coordenadas del deposito en los inputs
  useEffect(() => {
    setDepositoLat(numeroEditable(deposito.lat));
    setDepositoLng(numeroEditable(deposito.lng));
  }, [deposito.lat, deposito.lng]);

  // Cargar el punto de llegada en los inputs (vacío si no está configurado)
  useEffect(() => {
    setDestinoLat(destinoRuta?.lat != null ? numeroEditable(destinoRuta.lat) : '');
    setDestinoLng(destinoRuta?.lng != null ? numeroEditable(destinoRuta.lng) : '');
  }, [destinoRuta?.lat, destinoRuta?.lng]);

  // Cambiar a vista resultado cuando hay ruta optimizada
  useEffect(() => {
    if ((rutaOptimizada?.orden_optimizado?.length ?? 0) > 0) {
      setVistaActiva('resultado');
    }
  }, [rutaOptimizada]);

  // Modo dividir: pasar a la vista resultado cuando llega el split armado.
  useEffect(() => {
    if ((rutaMulti?.recorridos?.length ?? 0) > 0) {
      setVistaActiva('resultado');
    }
  }, [rutaMulti]);

  const filtroActivo = !!(filtroDesde || filtroHasta);

  // Ruta ya armada (en_curso) de este transportista+fecha: sus paradas se
  // precargan pre-tildadas para EDITARLA (agregar/quitar y reoptimizar). Si no
  // hay, estamos armando una ruta nueva.
  const {
    data: rutaExistente,
    isError: rutaExistenteFallo,
    refetch: reintentarRutaExistente,
  } = useRecorridoExistenteQuery(
    transportistaSeleccionado || null,
    transportistaSeleccionado ? fechaEntrega : null,
  );
  // `undefined` es "no sé si tiene ruta" (cargando o falló); `null` es "no tiene".
  // Armar sin saberlo era armar una ruta nueva encima de la que el chofer ya tiene
  // en la calle: `aplicar_orden_ruta` deja como ruta la lista que le llega, y las
  // paradas que no vienen vuelven a `en_preparacion` sin chofer (#1549). Si ya se
  // cargó una vez y un refetch falla, `data` se conserva y no hay duda.
  const rutaExistenteDesconocida = !modoDividir && !!transportistaSeleccionado && rutaExistente === undefined;
  const paradasExistentes = useMemo((): PedidoDB[] => rutaExistente?.paradas ?? [], [rutaExistente]);
  const editando = paradasExistentes.length > 0;

  // Rutas ya armadas de este transportista en OTRAS fechas. Sin esto, abrir el
  // modal al día siguiente (default: mañana) no muestra la ruta de hoy ni sus
  // paradas —ya están en estado `asignado`, fuera del pool— y parece que armar
  // de nuevo estuviera bloqueado.
  const { data: rutasEnCurso = [] } = useRutasEnCursoQuery(
    modoDividir ? null : transportistaSeleccionado || null,
  );
  // En modo dividir esta query estaba apagada (`modoDividir ? null : ...`), o
  // sea que el modal era ciego a las rutas ya armadas. Y `aplicar_orden_ruta`
  // reemplaza las paradas PENDIENTES del recorrido de ese día: dividir sobre un
  // chofer que ya está repartiendo le vacía las paradas del celular en plena
  // calle. Ahora se le avisa antes.
  const {
    data: rutasMultiData,
    isError: rutasDeLosRepartidoresFallo,
    refetch: reintentarRutasDeLosRepartidores,
  } = useRutasEnCursoMultiQuery(
    modoDividir ? Array.from(repartidoresSel) : [],
  );
  const rutasDeLosRepartidores = rutasMultiData ?? SIN_RUTAS;
  // Igual que con un solo chofer: si no se pudo ver qué rutas tienen armadas, el
  // aviso de arriba desaparece y dividir les vaciaría la ruta sin decir nada (#1549).
  // `undefined` es "no sé" (cargando o falló); un array vacío es "ninguno tiene".
  const rutasDeLosRepartidoresDesconocidas =
    modoDividir && repartidoresSel.size > 0 && rutasMultiData === undefined;
  const rutasOtraFecha = useMemo(
    () => rutasEnCurso.filter(r => r.fecha !== fechaEntrega && r.paradas > 0),
    [rutasEnCurso, fechaEntrega],
  );
  /** Repartidores elegidos que YA tienen ruta armada para esta misma fecha. */
  const repartidoresConRutaEsteDia = useMemo(
    () =>
      rutasDeLosRepartidores
        .filter(r => r.fecha === fechaEntrega && r.paradas > 0)
        .map(r => ({
          paradas: r.paradas,
          nombre:
            transportistas.find(t => String(t.id) === String(r.transportistaId))?.nombre ??
            'Transportista',
        })),
    [rutasDeLosRepartidores, fechaEntrega, transportistas],
  );
  const idsExistentes = useMemo(() => new Set(paradasExistentes.map(p => p.id)), [paradasExistentes]);
  // Paradas que el chofer YA entregó. No se pueden seleccionar: mandarlas en el
  // payload de aplicar_orden_ruta las devolvía a 'asignado' — el 15/08 revivieron
  // 19 entregas porque el encargado reabrió el modal para meter un pedido que
  // entró tarde. Siguen figurando en la ruta: la RPC solo borra paradas de
  // pedidos no entregados.
  const idsEntregados = useMemo(
    () => new Set(paradasExistentes.filter(p => p.estado === 'entregado').map(p => p.id)),
    [paradasExistentes],
  );

  // === Reasignar la ruta ya armada a otro chofer (mig 172) ===
  // El transportista es parte de la identidad de la ruta (aplicar_orden_ruta la
  // busca por transportista+fecha), así que elegir otro en el selector de arriba
  // NO la mueve: arma una segunda y deja la original viva. Este panel es el
  // único camino para corregir una ruta armada a nombre equivocado.
  const [reasignando, setReasignando] = useState<boolean>(false);
  const [choferDestino, setChoferDestino] = useState<string>('');
  const [errorReasignar, setErrorReasignar] = useState<string | null>(null);
  const cambiarChofer = useCambiarTransportistaRutaMutation();

  // Cerrar el panel al cambiar de ruta: si no, queda abierto con el destino
  // elegido para OTRA ruta.
  useEffect(() => {
    setReasignando(false);
    setChoferDestino('');
    setErrorReasignar(null);
  }, [transportistaSeleccionado, fechaEntrega]);

  const handleReasignar = async (): Promise<void> => {
    if (!rutaExistente?.recorridoId || !choferDestino) return;
    setErrorReasignar(null);
    try {
      await cambiarChofer.mutateAsync({
        recorridoId: rutaExistente.recorridoId,
        transportistaId: choferDestino,
      });
      // Seguir parado sobre la MISMA ruta, ahora bajo su nuevo dueño: el
      // selector de arriba es lo que decide qué ruta se está editando.
      setTransportistaSeleccionado(choferDestino);
      setReasignando(false);
      setChoferDestino('');
    } catch (e) {
      setErrorReasignar(e instanceof Error ? e.message : 'No se pudo cambiar el transportista');
    }
  };

  // Disponibles para sumar a la ruta: pendiente/en_preparacion (vienen del
  // container) filtrados por fecha de pedido o de entrega (según filtroTipoFecha).
  const disponiblesFiltrados = useMemo((): PedidoDB[] => {
    return pedidos.filter(p => {
      if (!filtroActivo) return true;
      // Misma regla que usa el resaltado de cada fila, para que no puedan
      // contradecirse (ver utils/filtroFechaPedidos).
      return pedidoEnRangoDeFechas(p, filtroTipoFecha, filtroDesde, filtroHasta);
    });
  }, [pedidos, filtroActivo, filtroDesde, filtroHasta, filtroTipoFecha]);

  // Lista visible. En modo dividir: todo el pool (no hay edición in-place). En
  // modo 1 chofer: paradas de su ruta (si existe) + disponibles, sin duplicar
  // (las paradas existentes ganan y van primero).
  // Las paradas ya entregadas no se listan (ver utils/pedidosVisiblesRuta).
  const pedidosVisibles = useMemo(
    (): PedidoDB[] => pedidosVisiblesRuta({
      modoDividir,
      hayTransportista: !!transportistaSeleccionado,
      paradasExistentes,
      disponibles: disponiblesFiltrados,
    }),
    [modoDividir, transportistaSeleccionado, paradasExistentes, disponiblesFiltrados],
  );

  const vencidas = useMemo(() => vencidasPorPedido(vencidosPorPedido), [vencidosPorPedido]);
  const idsALaVista = pedidosVisibles.map(p => p.id).join(',');
  useEffect(() => {
    onPedidosALaVista?.(idsALaVista ? idsALaVista.split(',') : [], fechaEntrega);
  }, [idsALaVista, fechaEntrega, onPedidosALaVista]);

  // Selección de paradas. En modo dividir se siembra con TODO el pool (el caso
  // común es rutear todo y dividir). En modo 1 chofer se siembra una vez por
  // (transportista, fecha): en edición con las paradas existentes; en ruta
  // nueva, vacía. No se re-siembra en refetch para no pisar la selección.
  const [seleccionados, setSeleccionados] = useState<Set<string>>(new Set());

  // Filtro de búsqueda SOLO para la vista de la lista (no afecta selección ni
  // contadores): encontrar/destildar un pedido rápido en listas largas.
  // El filtro de fechas acota la VISTA, pero una parada de la ruta que sigue
  // tildada se ve aunque sea de otra fecha (ver utils/pedidosVisiblesRuta). La
  // selección sigue saliendo de pedidosVisibles.
  const { visibles: pedidosEnFiltroFecha, ocultas: paradasFueraDeFiltro } = useMemo(
    () => separarPorFiltroFecha(pedidosVisibles, {
      activo: filtroActivo, tipo: filtroTipoFecha, desde: filtroDesde, hasta: filtroHasta,
    }, p => idsExistentes.has(p.id) && seleccionados.has(p.id)),
    [pedidosVisibles, filtroActivo, filtroTipoFecha, filtroDesde, filtroHasta, idsExistentes, seleccionados],
  );

  const pedidosVisiblesFiltrados = useMemo((): PedidoDB[] => {
    const q = normTexto(busquedaPedido);
    if (!q) return pedidosEnFiltroFecha;
    return pedidosEnFiltroFecha.filter(p =>
      String(p.id).includes(q)
      || normTexto(p.cliente?.nombre_fantasia).includes(q)
      || normTexto(p.cliente?.razon_social).includes(q)
      || normTexto(p.cliente?.direccion).includes(q)
    );
  }, [pedidosEnFiltroFecha, busquedaPedido]);
  const rutaKey = modoDividir ? `multi|${fechaEntrega}` : `${transportistaSeleccionado}|${fechaEntrega}`;
  const seededKeyRef = useRef<string>('');
  useEffect(() => {
    if (modoDividir) {
      if (seededKeyRef.current === rutaKey) return;
      if (pedidos.length === 0) return; // esperar a que cargue el pool
      seededKeyRef.current = rutaKey;
      setSeleccionados(new Set(disponiblesFiltrados.map(p => p.id)));
      return;
    }
    if (!transportistaSeleccionado) {
      if (seededKeyRef.current !== '') { setSeleccionados(new Set()); seededKeyRef.current = ''; }
      return;
    }
    if (rutaExistente === undefined) return; // aún cargando la ruta existente
    if (seededKeyRef.current === rutaKey) return;
    seededKeyRef.current = rutaKey;
    setSeleccionados(new Set(paradasExistentes.filter(p => p.estado !== 'entregado').map(p => p.id)));
  }, [modoDividir, transportistaSeleccionado, rutaKey, rutaExistente, paradasExistentes, disponiblesFiltrados, pedidos.length]);

  const pedidosSeleccionados = useMemo(
    () => pedidosVisibles.filter(p => seleccionados.has(p.id)),
    [pedidosVisibles, seleccionados],
  );

  /**
   * Cómo se va a repartir la ruta en barridas, calculado antes de optimizar.
   * Se muestra para que el encargado vea el impacto de los horarios cargados:
   * mucha barrida 2 significa que faltan horarios, no que el ruteo falle.
   * También detecta los clientes que ese día no abren.
   */
  const composicionBarridas = useMemo(() => {
    const conteo = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const cerradosEseDia: PedidoDB[] = [];
    // La misma barrida efectiva que va a usar el optimizador (vecinos adelantados).
    const efectivas = barridasEfectivas(pedidosSeleccionados, p => horarioParaRutear(p.cliente));
    for (const p of pedidosSeleccionados) {
      const barrida = efectivas.get(String(p.id)) ?? 4;
      conteo[barrida] += 1;
      if (!abreEnDia(p.cliente?.dias_atencion, fechaEntrega)) cerradosEseDia.push(p);
    }
    return { conteo, cerradosEseDia };
  }, [pedidosSeleccionados, fechaEntrega]);

  const toggleSeleccion = (id: string): void => {
    if (idsEntregados.has(id)) return;
    setSeleccionados(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  // "Todos" es todos los que se pueden tocar: lo ya entregado queda afuera.
  const seleccionables = useMemo(
    () => pedidosVisibles.filter(p => !idsEntregados.has(p.id)),
    [pedidosVisibles, idsEntregados],
  );
  const todosSeleccionados = seleccionables.length > 0 && seleccionados.size === seleccionables.length;
  const toggleTodos = (): void => {
    setSeleccionados(todosSeleccionados ? new Set() : new Set(seleccionables.map(p => p.id)));
  };

  // Las paradas de la ruta guardada, en su orden: ésas y ninguna más. Los pedidos los trae la
  // propia ruta, porque al guardarse salen del pool y `paradasExistentes` es del chofer elegido
  // ahora, que puede ser otro (03-2). Si están ahí, gana esa copia, que es más nueva.
  const pedidosOrdenados = useMemo((): PedidoOrdenado[] => {
    if (!rutaOptimizada?.orden_optimizado) return [];
    const map = new Map<string, PedidoDB>(rutaOptimizada.pedidos.map(p => [p.id, p]));
    for (const p of paradasExistentes) map.set(p.id, p);
    for (const p of pedidos) map.set(p.id, p);
    const result: PedidoOrdenado[] = [];
    for (const item of rutaOptimizada.orden_optimizado) {
      const pedido = map.get(item.pedido_id);
      if (pedido) {
        result.push({ ...pedido, orden_optimizado: item.orden, hora_estimada: item.hora_estimada });
      }
    }
    return result;
  }, [rutaOptimizada, paradasExistentes, pedidos]);

  // Verificar si hay pedidos seleccionados sin coordenadas
  const pedidosSinCoordenadas = useMemo((): PedidoDB[] => {
    return pedidosSeleccionados.filter(p => !p.cliente?.latitud || !p.cliente?.longitud);
  }, [pedidosSeleccionados]);

  // Paradas cuya coordenada no cierra con su dirección (#1717): el optimizador
  // sólo ve coordenadas, así que un cliente guardado en el punto de la calle
  // separa a dos vecinos y mete otras paradas en el medio. Se avisa antes de
  // optimizar, que es cuando todavía se puede corregir el pin.
  const ubicacionesDudosas = useMemo((): Array<UbicacionSospechosa & { pedidos: [PedidoDB, PedidoDB] }> => {
    const porId = new Map(pedidosSeleccionados.map(p => [p.id, p]));
    return ubicacionesSospechosas(pedidosSeleccionados.map(p => ({
      id: p.id,
      direccion: p.cliente?.direccion,
      latitud: p.cliente?.latitud,
      longitud: p.cliente?.longitud,
    }))).flatMap(s => {
      const a = porId.get(s.ids[0]);
      const b = porId.get(s.ids[1]);
      return a && b ? [{ ...s, pedidos: [a, b] as [PedidoDB, PedidoDB] }] : [];
    });
  }, [pedidosSeleccionados]);

  // Paradas que, según el plan del optimizador, caen fuera del horario del
  // cliente. Se avisa acá porque es el único momento en que todavía se puede
  // sacar una parada o correr la hora de salida.
  const paradasFueraDeHorario = useMemo((): PedidoOrdenado[] => {
    return pedidosOrdenados.filter(
      p => encajeEnHorario(p.hora_estimada, horarioParaRutear(p.cliente)) === 'tarde',
    );
  }, [pedidosOrdenados]);

  // Links a Google Maps con la ruta armada. Maps acepta máximo 9 waypoints
  // por link (+ origen + destino = 10 paradas nuevas por link), así que rutas
  // largas se parten en varios links encadenados: el destino de un link es el
  // origen del siguiente.
  const linksGoogleMaps = useMemo((): Array<{ url: string; desde: number; hasta: number }> => {
    const coords = pedidosOrdenados
      .filter(p => p.cliente?.latitud != null && p.cliente?.longitud != null)
      .map(p => `${p.cliente!.latitud},${p.cliente!.longitud}`);
    if (coords.length === 0) return [];

    const PARADAS_POR_LINK = 10; // 9 waypoints + destino
    const links: Array<{ url: string; desde: number; hasta: number }> = [];
    let origen = `${deposito.lat},${deposito.lng}`;

    for (let i = 0; i < coords.length; i += PARADAS_POR_LINK) {
      const grupo = coords.slice(i, i + PARADAS_POR_LINK);
      const destino = grupo[grupo.length - 1];
      const waypoints = grupo.slice(0, -1).join('|');
      const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origen)}&destination=${encodeURIComponent(destino)}${
        waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''
      }&travelmode=driving`;
      links.push({ url, desde: i + 1, hasta: i + grupo.length });
      origen = destino;
    }
    return links;
  }, [pedidosOrdenados, deposito.lat, deposito.lng]);

  // Calcular totales
  const totales = useMemo((): Totales => {
    const lista = vistaActiva === 'resultado' ? pedidosOrdenados : pedidosSeleccionados;
    return {
      pedidos: lista.length,
      total: lista.reduce((sum, p) => sum + (p.total || 0), 0),
      pendienteCobro: lista.filter(p => p.estado_pago !== 'pagado').reduce((sum, p) => sum + (p.total || 0), 0),
      items: lista.reduce((sum, p) => sum + (p.items?.length || 0), 0)
    };
  }, [vistaActiva, pedidosOrdenados, pedidosSeleccionados]);

  const sePuedeArmar = !!transportistaSeleccionado && !loading && !guardando && !errorDeFecha
    && pedidosSeleccionados.length > 0 && !rutaExistenteDesconocida;

  // «Guardar de nuevo» guarda la ruta que se calculó, así que sólo vale si lo que se ve es esa.
  const fallidoEsLaSeleccion = guardadoFallido != null
    && guardadoFallido.transportistaId === transportistaSeleccionado
    && guardadoFallido.fecha === fechaEntrega
    && (guardadoFallido.horaInicio ?? horaInicio) === horaInicio
    && (guardadoFallido.horaFin ?? horaFin) === horaFin
    && guardadoFallido.pedidoIds.length === pedidosSeleccionados.length
    && pedidosSeleccionados.every(p => guardadoFallido.pedidoIds.includes(String(p.id)));

  const handleGuardarSinOptimizar = (): void => {
    if (!sePuedeArmar) return;
    onGuardarSinOptimizar?.(transportistaSeleccionado, pedidosSeleccionados, fechaEntrega);
  };

  const handleArmar = (): void => {
    if (rutaExistenteDesconocida) return;
    if (transportistaSeleccionado && pedidosSeleccionados.length > 0) {
      // Optimiza + guarda en un paso, solo con los pedidos seleccionados.
      onArmarRuta(transportistaSeleccionado, pedidosSeleccionados, fechaEntrega, horaInicio, horaFin);
    }
  };

  // === Modo dividir: repartidores + parámetros ===
  const toggleRepartidor = (id: string): void => {
    setRepartidoresSel(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const setMaxParadas = (id: string, valor: string): void => {
    setParamsPorChofer(prev => ({ ...prev, [id]: { maxParadas: valor, zonas: prev[id]?.zonas ?? [] } }));
  };
  const toggleZonaChofer = (id: string, zonaId: string): void => {
    setParamsPorChofer(prev => {
      const actual = prev[id] ?? { maxParadas: '', zonas: [] };
      const zonas = actual.zonas.includes(zonaId)
        ? actual.zonas.filter(z => z !== zonaId)
        : [...actual.zonas, zonaId];
      return { ...prev, [id]: { ...actual, zonas } };
    });
  };

  const repartidoresParam = useMemo((): RepartidorParam[] => {
    return Array.from(repartidoresSel).map(id => {
      const pp = paramsPorChofer[id] ?? { maxParadas: '', zonas: [] };
      // Un entero, con los miles que pone el campo (B20, D17).
      const max = leerEntero(pp.maxParadas) ?? NaN;
      return {
        transportista_id: id,
        max_paradas: Number.isFinite(max) && max > 0 ? max : null,
        zonas_preferidas: pp.zonas.length ? pp.zonas.map(z => Number(z)) : null,
      };
    });
  }, [repartidoresSel, paramsPorChofer]);

  // H9 de la segunda lente: un máximo de paradas que no es un entero no viaja como «sin tope».
  const maxParadasIlegible = Array.from(repartidoresSel).some(id => {
    const texto = paramsPorChofer[id]?.maxParadas ?? '';
    return texto.trim() !== '' && leerEntero(texto) === null;
  });

  const ejecutarDividir = (): void => {
    if (rutasDeLosRepartidoresDesconocidas || maxParadasIlegible) return;
    if (onArmarRutaMulti && repartidoresParam.length > 0 && pedidosSeleccionados.length > 0) {
      onArmarRutaMulti(repartidoresParam, pedidosSeleccionados, fechaEntrega, horaInicio, horaFin);
    }
  };

  const handleDividir = (): void => {
    if (rutasDeLosRepartidoresDesconocidas) return;
    // Dividir REEMPLAZA la ruta del día de cada chofer elegido: sus paradas
    // pendientes se sacan del recorrido. Si alguno ya está repartiendo, eso le
    // vacía el celular en la calle. Antes pasaba sin ningún aviso.
    if (repartidoresConRutaEsteDia.length > 0) {
      const detalle = repartidoresConRutaEsteDia
        .map(r => `${r.nombre} (${r.paradas} paradas)`)
        .join(', ');
      setConfirmConfig({
        visible: true,
        tipo: 'warning',
        titulo: 'Ya hay ruta armada para esta fecha',
        mensaje:
          `${detalle} ya tiene ruta del ${fechaEntrega}. Dividir la reemplaza: las paradas ` +
          'pendientes salen del recorrido y, si ya está repartiendo, le desaparecen del celular. ' +
          'Lo ya entregado no se toca.',
        onConfirm: () => {
          setConfirmConfig(null);
          ejecutarDividir();
        },
      });
      return;
    }
    ejecutarDividir();
  };

  // Crea la parada de cambio y la agrega (pre-tildada) a la selección de la
  // ruta. El pool se refresca e incorpora el pedido de cambio recién creado.
  const handleGuardarCambio = async (data: CambioProductoSaveData): Promise<void> => {
    if (!onCrearCambio) return;
    const id = await onCrearCambio(data as RegistrarCambioInput);
    if (id) setSeleccionados(prev => { const n = new Set(prev); n.add(id); return n; });
    setCambioOpen(false);
  };

  const handleGuardarDeposito = (): void => {
    const lat = leerCoordenada(depositoLat);
    const lng = leerCoordenada(depositoLng);
    if (isNaN(lat) || isNaN(lng)) return;

    // Punto de llegada: ambos vacíos → limpiar (null, vuelve a terminar en el
    // depósito); ambos válidos → guardar; a medias → no tocar.
    const dLatRaw = destinoLat.trim();
    const dLngRaw = destinoLng.trim();
    const dLat = leerCoordenada(dLatRaw);
    const dLng = leerCoordenada(dLngRaw);
    const guardarDestino = (): void => {
      if (dLatRaw === '' && dLngRaw === '') {
        setDestinoMut.mutate(null);
      } else if (!isNaN(dLat) && !isNaN(dLng)) {
        setDestinoMut.mutate({ lat: dLat, lng: dLng });
      }
    };

    setDepositoMut.mutate({ lat, lng }, {
      onSuccess: () => {
        guardarDestino();
        setDepositoGuardado(true);
        setTimeout(() => setDepositoGuardado(false), 2000);
      },
    });
  };

  // El chofer y el día de la ruta guardada, no los que estén elegidos ahora.
  const choferDeLaRuta = transportistas.find(t => t.id === rutaOptimizada?.transportista_id);
  const exportarRuta = (exportar: ModalGestionRutasProps['onExportarPDF'] | undefined): void => {
    if (!rutaOptimizada) return;
    exportar?.(choferDeLaRuta, pedidosOrdenados, {
      fecha: rutaOptimizada.fecha,
      distancia_formato: rutaOptimizada.distancia_formato,
      duracion_formato: rutaOptimizada.duracion_formato,
    });
  };

  // El ref frena el segundo toque que llega antes de que el botón se redibuje apagado.
  const armandoComandasRef = useRef<boolean>(false);
  const [armandoComandas, setArmandoComandas] = useState<boolean>(false);
  const handleImprimirComandas = async (): Promise<void> => {
    if (armandoComandasRef.current) return;
    armandoComandasRef.current = true;
    setArmandoComandas(true);
    try {
      await esperarPintado();
      await onImprimirComandas?.(pedidosOrdenados);
    } finally {
      armandoComandasRef.current = false;
      setArmandoComandas(false);
    }
  };

  const handleVolverOptimizar = (): void => {
    setVistaActiva('optimizar');
  };

  const transportistaInfo = transportistas.find(t => t.id === transportistaSeleccionado);

  return (
    <>
    <ModalBase title="Armar ruta del día" onClose={onClose} maxWidth="max-w-4xl">
      <div className="flex flex-col h-[75vh]">
        {/* Tabs de navegacion */}
        <div className="flex border-b bg-gray-50 px-4">
          <button
            onClick={handleVolverOptimizar}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
              vistaActiva === 'optimizar'
                ? 'border-blue-500 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <Route className="w-4 h-4 inline mr-2" />
            Armar ruta
          </button>
          <button
            onClick={() => (rutaOptimizada?.orden_optimizado || rutaMulti) && setVistaActiva('resultado')}
            disabled={!rutaOptimizada?.orden_optimizado && !rutaMulti}
            className={`px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
              vistaActiva === 'resultado'
                ? 'border-green-500 text-green-600'
                : 'border-transparent text-gray-500 hover:text-gray-700 disabled:opacity-50'
            }`}
          >
            <CheckCircle className="w-4 h-4 inline mr-2" />
            {rutaMulti ? 'Rutas guardadas' : 'Ruta guardada'}
            {rutaMulti ? (
              <span className="ml-2 px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full">
                {rutaMulti.recorridos.length}
              </span>
            ) : rutaOptimizada?.orden_optimizado && (
              <span className="ml-2 px-2 py-0.5 bg-green-100 text-green-700 text-xs rounded-full">
                {rutaOptimizada.orden_optimizado.length}
              </span>
            )}
          </button>
        </div>

        {/* Contenido principal */}
        <div className="flex-1 overflow-y-auto p-4">
          {vistaActiva === 'optimizar' ? (
            /* Mientras optimiza o guarda no se toca nada de lo que define la ruta: si no, se guarda
               una y la pantalla muestra otra (03-2). El fieldset apaga todo lo de adentro. */
            <fieldset disabled={loading || guardando} className="space-y-4 min-w-0 disabled:opacity-60">
              {/* Fecha de entrega de la ruta (default: mañana, y el sábado el lunes; de hoy en adelante) */}
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <label className="block text-sm font-medium mb-2 flex items-center gap-1.5 text-blue-900">
                  <CalendarDays className="w-4 h-4" />
                  Fecha de entrega de esta ruta
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="date"
                    value={fechaEntrega}
                    min={hoyISO}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setFechaEntrega(e.target.value)}
                    className="px-3 py-2 border rounded-lg text-sm"
                  />
                  <div className="flex gap-1.5">
                    {atajosFecha.map(({ nombre, fecha }) => (
                      <button
                        key={nombre}
                        type="button"
                        aria-pressed={fechaEntrega === fecha}
                        onClick={() => setFechaEntrega(fecha)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-full border ${fechaEntrega === fecha ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-blue-700 border-blue-200'}`}
                      >
                        {nombre}
                      </button>
                    ))}
                  </div>
                  {errorDeFecha ? (
                    <span role="alert" className="text-xs font-medium text-red-700">{errorDeFecha}</span>
                  ) : (
                    <span className="text-xs text-blue-700">
                      El transportista la verá el {formatDate(fechaEntrega, { weekday: 'long' }).replace(',', '')}.
                    </span>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <label className="text-sm font-medium flex items-center gap-1.5 text-blue-900">
                    <Clock className="w-4 h-4" />
                    Hora de inicio del recorrido
                  </label>
                  <input
                    type="time"
                    value={horaInicio}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setHoraInicio(e.target.value)}
                    className="px-3 py-2 border rounded-lg text-sm"
                  />
                  <label className="text-sm font-medium text-blue-900">y termina</label>
                  <input
                    type="time"
                    value={horaFin}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      horaFinEditada.current = true;
                      setHoraFin(e.target.value);
                    }}
                    className={`px-3 py-2 border rounded-lg text-sm ${jornadaInvalida ? 'border-red-400 bg-red-50' : ''}`}
                  />
                  <span className="text-xs text-blue-700">
                    Sale del depósito y vuelve. Prioriza los horarios de entrega de los clientes:
                    lo que abre después de que termina el reparto no se toma como entregable.
                  </span>
                  {jornadaInvalida && (
                    <span className="w-full text-xs text-red-700">
                      El reparto tiene que terminar después de la hora de salida.
                    </span>
                  )}
                </div>
              </div>

              {/* Configuracion del deposito (colapsable) */}
              <div className="border rounded-lg bg-white">
                <button
                  onClick={() => setMostrarConfigDeposito(!mostrarConfigDeposito)}
                  className="w-full flex items-center justify-between p-3 hover:bg-gray-50 rounded-lg"
                >
                  <div className="flex items-center space-x-2">
                    <Settings className="w-5 h-5 text-gray-500" />
                    <span className="font-medium">Configurar ubicacion del deposito</span>
                  </div>
                  {mostrarConfigDeposito ? <ChevronUp className="w-5 h-5 text-gray-400" /> : <ChevronDown className="w-5 h-5 text-gray-400" />}
                </button>
                {mostrarConfigDeposito && (
                  <div className="p-4 border-t bg-gray-50 space-y-3">
                    <p className="text-sm text-gray-600">
                      Punto de origen (depósito) desde donde arranca la ruta. Opcionalmente, un
                      punto de llegada distinto donde termina (p. ej. donde guardás el camión).
                    </p>
                    <p className="text-xs font-semibold text-gray-700">Punto de origen (depósito)</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium mb-1">Latitud</label>
                        <CampoNumero
                          sinMiles
                          negativo
                          value={depositoLat}
                          onChange={setDepositoLat}
                          className="w-full px-3 py-2 border rounded-lg text-sm"
                          placeholder="-26.8241"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Longitud</label>
                        <CampoNumero
                          sinMiles
                          negativo
                          value={depositoLng}
                          onChange={setDepositoLng}
                          className="w-full px-3 py-2 border rounded-lg text-sm"
                          placeholder="-65.2226"
                        />
                      </div>
                    </div>

                    {/* Punto de llegada opcional (mig 087): si se completa, la
                        ruta TERMINA acá en vez de volver al depósito. Vacío = depósito. */}
                    <p className="text-xs font-semibold text-gray-700 pt-1">Punto de llegada (opcional)</p>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium mb-1">Latitud</label>
                        <CampoNumero
                          sinMiles
                          negativo
                          value={destinoLat}
                          onChange={setDestinoLat}
                          className="w-full px-3 py-2 border rounded-lg text-sm"
                          placeholder="vacío = vuelve al depósito"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Longitud</label>
                        <CampoNumero
                          sinMiles
                          negativo
                          value={destinoLng}
                          onChange={setDestinoLng}
                          className="w-full px-3 py-2 border rounded-lg text-sm"
                          placeholder="vacío = vuelve al depósito"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <p className="text-xs text-gray-500">
                        Tip: Busca tu direccion en Google Maps, click derecho y copia las coordenadas
                      </p>
                      <Button
                        onClick={handleGuardarDeposito}
                        variant="success"
                        size="md"
                      >
                        {depositoGuardado ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
                        <span>{depositoGuardado ? 'Guardado!' : 'Guardar'}</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Filtro por fecha (pedido o entrega): acota el pool de
                  pendientes/en preparación cuando se acumulan de varios días */}
              <div className="bg-white border rounded-lg p-4">
                <label className="block text-sm font-medium mb-2 flex items-center gap-1.5">
                  <CalendarDays className="w-4 h-4 text-gray-500" />
                  Filtrar por {filtroTipoFecha === 'entrega' ? 'fecha de entrega' : 'fecha de pedido'}
                </label>
                {/* Selector de columna: por fecha de pedido o de entrega programada */}
                <div className="inline-flex rounded-lg border border-gray-200 p-0.5 mb-3">
                  {/* #1697: la fecha de entrega primero; la del pedido queda como segunda opción. */}
                  <button
                    type="button"
                    onClick={() => setFiltroTipoFecha('entrega')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${filtroTipoFecha === 'entrega' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                  >
                    Fecha de entrega
                  </button>
                  <button
                    type="button"
                    onClick={() => setFiltroTipoFecha('pedido')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${filtroTipoFecha === 'pedido' ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                  >
                    Fecha de pedido
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Desde</label>
                    <input
                      type="date"
                      value={filtroDesde}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => setFiltroDesde(e.target.value)}
                      className="w-full px-3 py-2 border rounded-lg text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500 mb-1">Hasta</label>
                    <input
                      type="date"
                      value={filtroHasta}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => setFiltroHasta(e.target.value)}
                      className="w-full px-3 py-2 border rounded-lg text-sm"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2 mt-2">
                  {/* Con su nombre: la fecha de la ruta tiene otro botón «Hoy» en la misma ventana. */}
                  <button
                    type="button"
                    aria-label="Hoy, en el filtro de pedidos"
                    onClick={() => {
                      setFiltroDesde(hoyISO);
                      setFiltroHasta(hoyISO);
                    }}
                    className="px-3 py-1.5 text-xs font-medium rounded-full border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                  >
                    Hoy
                  </button>
                  {filtroActivo && (
                    <button
                      type="button"
                      onClick={() => { setFiltroDesde(''); setFiltroHasta(''); }}
                      className="px-3 py-1.5 text-xs font-medium rounded-full border border-gray-200 bg-gray-50 text-gray-600 hover:bg-gray-100"
                    >
                      Quitar filtro
                    </button>
                  )}
                </div>
              </div>

              {/* Modo: un transportista (con edición) o dividir entre varios */}
              {onArmarRutaMulti && (
                <div className="bg-white border rounded-lg p-1.5 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setModoDividir(false)}
                    className={`flex-1 px-3 py-2 text-sm font-medium rounded-lg transition-colors ${!modoDividir ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                  >
                    Un transportista
                  </button>
                  <button
                    type="button"
                    onClick={() => { fijarFecha(); setModoDividir(true); }}
                    className={`flex-1 px-3 py-2 text-sm font-medium rounded-lg transition-colors ${modoDividir ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                  >
                    Dividir entre varios
                  </button>
                </div>
              )}

              {/* Selector de transportista (modo 1 chofer) */}
              {!modoDividir ? (
                <div className="bg-white border rounded-lg p-4">
                  <label className="block text-sm font-medium mb-2">Seleccionar Transportista</label>
                  <select
                    value={transportistaSeleccionado}
                    onChange={(e: ChangeEvent<HTMLSelectElement>) => { fijarFecha(); setTransportistaSeleccionado(e.target.value); }}
                    className="w-full px-3 py-2 border rounded-lg"
                    disabled={loading}
                  >
                    <option value="">Seleccionar transportista...</option>
                    {transportistas.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.nombre}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                /* Repartidores disponibles + parámetros (modo dividir) */
                <div className="bg-white border rounded-lg p-4 space-y-2">
                  <label className="block text-sm font-medium">Repartidores disponibles</label>
                  {transportistas.map(t => {
                    const checked = repartidoresSel.has(t.id);
                    const pp = paramsPorChofer[t.id] ?? { maxParadas: '', zonas: [] };
                    return (
                      <div key={t.id} className={`border rounded-lg p-2.5 ${checked ? 'border-blue-300 bg-blue-50/40' : 'border-gray-200'}`}>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" checked={checked} onChange={() => toggleRepartidor(t.id)} className="rounded" />
                          <span className="font-medium text-gray-800">{t.nombre}</span>
                        </label>
                        {checked && (
                          <div className="mt-2 pl-6 space-y-2">
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-gray-500">Máx paradas</label>
                              <CampoNumero
                                entero
                                value={pp.maxParadas}
                                onChange={(v) => setMaxParadas(t.id, v)}
                                placeholder="sin tope"
                                className="w-28 px-2 py-1 border rounded text-sm"
                              />
                            </div>
                            {zonas.length > 0 && (
                              <div>
                                <p className="text-xs text-gray-500 mb-1">Zonas preferidas</p>
                                <div className="flex flex-wrap gap-1">
                                  {zonas.map(z => {
                                    const on = pp.zonas.includes(z.id);
                                    return (
                                      <button
                                        key={z.id}
                                        type="button"
                                        onClick={() => toggleZonaChofer(t.id, z.id)}
                                        className={`px-2 py-0.5 text-xs rounded-full border ${on ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}
                                      >
                                        {z.nombre}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <p className="text-xs text-gray-500">
                    Sin tope = se reparte lo más parejo posible. Las zonas son una preferencia (no estricta).
                  </p>
                </div>
              )}

              {/* Info / lista de pedidos: visible al elegir transportista (single)
                  o siempre en modo dividir. */}
              {(modoDividir || transportistaSeleccionado) && (
                <>
                  {/* No se sabe si ya hay una ruta armada: no se puede armar a ciegas
                      (reemplazaría la que el chofer ya tiene en la calle, #1549). */}
                  {rutaExistenteDesconocida && (rutaExistenteFallo ? (
                    <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2">
                      <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5 flex-shrink-0" />
                      <div className="text-sm text-red-800">
                        <p>
                          No se pudo cargar la ruta que <strong>{transportistaInfo?.nombre}</strong> ya tiene
                          para el {formatFecha(fechaEntrega)}. Reintentá antes de armarla: si ya tiene paradas
                          en la calle, armar sin verlas las saca de su ruta.
                        </p>
                        <button
                          type="button"
                          onClick={() => { void reintentarRutaExistente(); }}
                          className="mt-2 px-3 py-1.5 text-xs font-medium rounded-lg bg-white border border-red-300 text-red-800 hover:bg-red-100"
                        >
                          Reintentar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div role="status" className="bg-gray-50 border border-gray-200 rounded-lg p-3 flex items-center gap-2 text-sm text-gray-700">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Verificando si {transportistaInfo?.nombre} ya tiene una ruta armada para el {formatFecha(fechaEntrega)}…
                    </div>
                  ))}

                  {/* Lo mismo al dividir: sin ver las rutas de los choferes elegidos, el
                      aviso de «ya tiene ruta» no puede saltar. */}
                  {rutasDeLosRepartidoresDesconocidas && (rutasDeLosRepartidoresFallo ? (
                    <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2">
                      <AlertTriangle className="w-5 h-5 text-red-600 mt-0.5 flex-shrink-0" />
                      <div className="text-sm text-red-800">
                        <p>
                          No se pudo comprobar si los choferes elegidos ya tienen ruta armada. Reintentá antes
                          de dividir: dividir reemplaza las paradas pendientes de cada chofer.
                        </p>
                        <button
                          type="button"
                          onClick={() => { void reintentarRutasDeLosRepartidores(); }}
                          className="mt-2 px-3 py-1.5 text-xs font-medium rounded-lg bg-white border border-red-300 text-red-800 hover:bg-red-100"
                        >
                          Reintentar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div role="status" className="bg-gray-50 border border-gray-200 rounded-lg p-3 flex items-center gap-2 text-sm text-gray-700">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Verificando si los choferes elegidos ya tienen ruta armada…
                    </div>
                  ))}

                  {/* Edición de ruta existente (solo modo 1 chofer) */}
                  {!modoDividir && editando && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                      <div className="flex items-start gap-2">
                        <Pencil className="w-5 h-5 text-amber-600 mt-0.5 flex-shrink-0" />
                        <p className="text-sm text-amber-800">
                          Ya hay una ruta armada para <strong>{transportistaInfo?.nombre}</strong> el {formatFecha(fechaEntrega)}.
                          Se editará esa misma ruta (agregá o quitá paradas y se reoptimiza al armar).
                        </p>
                      </div>

                      {/* Cambiar quién la entrega, sin rearmarla: conserva las
                          paradas, el orden y la optimización. */}
                      {!reasignando ? (
                        <button
                          type="button"
                          onClick={() => { setReasignando(true); setChoferDestino(''); }}
                          className="mt-2 ml-7 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-white border border-amber-300 text-amber-800 hover:bg-amber-100"
                        >
                          <UserCog className="w-3.5 h-3.5" />
                          Cambiar transportista
                        </button>
                      ) : (
                        <div className="mt-3 ml-7 space-y-2">
                          <label className="block text-xs font-medium text-amber-900">
                            Pasar esta ruta a:
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={choferDestino}
                              onChange={(e: ChangeEvent<HTMLSelectElement>) => setChoferDestino(e.target.value)}
                              disabled={cambiarChofer.isPending}
                              className="px-3 py-2 border border-amber-300 rounded-lg text-sm bg-white min-w-52"
                            >
                              <option value="">Elegir transportista...</option>
                              {transportistas
                                .filter(t => t.id !== transportistaSeleccionado)
                                .map(t => (
                                  <option key={t.id} value={t.id}>{t.nombre}</option>
                                ))}
                            </select>
                            <button
                              type="button"
                              onClick={handleReasignar}
                              disabled={!choferDestino || cambiarChofer.isPending}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {cambiarChofer.isPending
                                ? <Loader2 className="w-4 h-4 animate-spin" />
                                : <Check className="w-4 h-4" />}
                              {cambiarChofer.isPending ? 'Cambiando…' : 'Confirmar'}
                            </button>
                            <Button
                              type="button"
                              onClick={() => { setReasignando(false); setErrorReasignar(null); }}
                              disabled={cambiarChofer.isPending}
                              variant="ghost"
                              size="md"
                              className="text-amber-800 dark:text-amber-800 hover:bg-amber-100 dark:hover:bg-amber-100"
                            >
                              Cancelar
                            </Button>
                          </div>
                          <p className="text-xs text-amber-700">
                            Se mantienen las {paradasExistentes.length} paradas y su orden. No se puede
                            si la ruta ya tiene entregas hechas, o si el otro chofer ya tiene ruta armada ese día.
                          </p>
                          {errorReasignar && (
                            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">
                              {errorReasignar}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* La ruta existe, pero en otra fecha. Es el caso de volver al
                      día siguiente a agregarle un pedido: sin este aviso la
                      pantalla se ve vacía y parece que no dejara rearmarla. */}
                  {!modoDividir && !editando && rutasOtraFecha.length > 0 && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 flex items-start gap-2">
                      <CalendarDays className="w-5 h-5 text-blue-600 mt-0.5 flex-shrink-0" />
                      <div className="text-sm text-blue-900">
                        <p>
                          <strong>{transportistaInfo?.nombre}</strong> ya tiene una ruta armada en otra fecha.
                          Estás por crear una <strong>nueva</strong> para el {formatFecha(fechaEntrega)}.
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {rutasOtraFecha.map(r => (
                            <button
                              key={r.recorridoId}
                              type="button"
                              onClick={() => setFechaEntrega(r.fecha)}
                              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white border border-blue-300 text-blue-800 hover:bg-blue-100"
                            >
                              Editar la del {formatFecha(r.fecha)} ({r.paradas} parada{r.paradas === 1 ? '' : 's'})
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {modoDividir ? (
                    <div className="bg-indigo-600 rounded-xl p-4 text-white">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-3">
                          <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
                            <Truck className="w-6 h-6" />
                          </div>
                          <div>
                            <h3 className="font-semibold text-lg">{repartidoresSel.size} repartidor(es)</h3>
                            <p className="text-indigo-100 text-sm">{pedidosSeleccionados.length} paradas a dividir</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-2xl font-bold">{formatPrecio(totales.total)}</p>
                          <p className="text-indigo-100 text-sm">Total a cobrar</p>
                        </div>
                      </div>
                      {repartidoresConRutaEsteDia.length > 0 && (
                        <div className="mt-3 rounded-lg bg-white/15 p-3 text-sm">
                          <p className="font-semibold">Ojo: ya hay ruta armada para el {fechaEntrega}</p>
                          <p className="text-indigo-100">
                            {repartidoresConRutaEsteDia
                              .map(r => `${r.nombre} (${r.paradas} paradas)`)
                              .join(', ')}
                            . Dividir la reemplaza: las paradas pendientes salen del recorrido.
                            Lo ya entregado no se toca.
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="bg-blue-600 rounded-xl p-4 text-white">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-3">
                          <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
                            <Truck className="w-6 h-6" />
                          </div>
                          <div>
                            <h3 className="font-semibold text-lg">{transportistaInfo?.nombre}</h3>
                            <p className="text-blue-100 text-sm">{pedidosSeleccionados.length} paradas seleccionadas</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-2xl font-bold">{formatPrecio(totales.total)}</p>
                          <p className="text-blue-100 text-sm">Total a cobrar</p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Cómo va a quedar repartida la ruta en barridas */}
                  {pedidosSeleccionados.length > 0 && (
                    <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-lg p-4">
                      <p className="font-medium text-stone-800 dark:text-white text-sm mb-2">
                        Orden de reparto
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        {([1, 2, 3, 4, 5] as const).map(b => (
                          <div
                            key={b}
                            className={
                              'rounded-lg px-3 py-2 border ' +
                              (b === 1
                                ? 'bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800/50'
                                : b === 2
                                  ? 'bg-stone-50 dark:bg-gray-700/40 border-stone-200 dark:border-gray-600'
                                  : 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/50')
                            }
                          >
                            <p className="text-lg font-bold tabular-nums text-stone-800 dark:text-white">
                              {composicionBarridas.conteo[b]}
                            </p>
                            <p className="text-[11px] leading-tight text-stone-600 dark:text-gray-300">
                              {b}ª · {ETIQUETA_BARRIDA[b]}
                            </p>
                          </div>
                        ))}
                      </div>
                      <p className="text-xs text-stone-500 dark:text-gray-400 mt-2">
                        Primero los que cierran al mediodía, después los que no tienen horario
                        cargado, y al final los de horario corrido.
                      </p>
                      {composicionBarridas.conteo[4] > pedidosSeleccionados.length / 2 && (
                        <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                          Más de la mitad no tiene horario cargado: el reparto va a ser menos preciso
                          hasta que se completen.
                        </p>
                      )}
                    </div>
                  )}

                  {/* Clientes que ese día no abren */}
                  {composicionBarridas.cerradosEseDia.length > 0 && (
                    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg p-4">
                      <div className="flex items-start space-x-3">
                        <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-medium text-amber-800 dark:text-amber-200">
                            {composicionBarridas.cerradosEseDia.length === 1
                              ? '1 cliente no abre ese día'
                              : `${composicionBarridas.cerradosEseDia.length} clientes no abren ese día`}
                          </p>
                          <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                            Según el horario cargado están cerrados. Destildalos si no querés que
                            entren a la ruta.
                          </p>
                          <ul className="text-sm text-amber-700 dark:text-amber-300 mt-2 space-y-1">
                            {composicionBarridas.cerradosEseDia.map(p => (
                              <li key={p.id} className="flex items-center gap-2">
                                <Circle className="w-2 h-2" />
                                #{p.id} - {p.cliente?.nombre_fantasia}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Advertencia de pedidos sin coordenadas */}
                  {pedidosSinCoordenadas.length > 0 && (
                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                      <div className="flex items-start space-x-3">
                        <AlertTriangle className="w-5 h-5 text-yellow-600 mt-0.5" />
                        <div>
                          <p className="font-medium text-yellow-800">Clientes sin ubicación</p>
                          <p className="text-sm text-yellow-700 mt-1">
                            Estos clientes no tienen ubicación en el mapa. Van igual en la ruta, al final de su
                            franja horaria y sin hora estimada:
                          </p>
                          <ul className="text-sm text-yellow-700 mt-2 space-y-1">
                            {pedidosSinCoordenadas.map(p => (
                              <li key={p.id} className="flex items-center gap-2">
                                <Circle className="w-2 h-2" />
                                #{p.id} - {p.cliente?.nombre_fantasia}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Ubicaciones dudosas (#1717): vecinos que el mapa pone lejos */}
                  {ubicacionesDudosas.length > 0 && (
                    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50 rounded-lg p-4">
                      <div className="flex items-start space-x-3">
                        <AlertTriangle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
                        <div>
                          <p className="font-medium text-amber-800 dark:text-amber-200">
                            {ubicacionesDudosas.length === 1
                              ? 'Una ubicación no coincide con su dirección'
                              : `${ubicacionesDudosas.length} ubicaciones no coinciden con su dirección`}
                          </p>
                          <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                            La ruta se arma con el punto del mapa, no con la dirección escrita: si un
                            cliente quedó marcado en el centro de la calle, sus vecinos salen separados.
                            Corregí el punto en la ficha del cliente antes de optimizar.
                          </p>
                          <ul className="text-sm text-amber-700 dark:text-amber-300 mt-2 space-y-1">
                            {ubicacionesDudosas.map(s => (
                              <li key={`${s.ids[0]}-${s.ids[1]}`} className="flex items-start gap-2">
                                <Circle className="w-2 h-2 mt-1.5 shrink-0" />
                                <span>
                                  {s.pedidos[0].cliente?.nombre_fantasia} ({s.pedidos[0].cliente?.direccion?.split(',')[0]})
                                  {' y '}
                                  {s.pedidos[1].cliente?.nombre_fantasia} ({s.pedidos[1].cliente?.direccion?.split(',')[0]})
                                  {s.tipo === 'misma_coordenada'
                                    ? ': tienen el mismo punto exacto en el mapa siendo direcciones distintas.'
                                    : `: están en la misma cuadra, pero en el mapa quedan a ${(s.metros / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} km.`}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Agregar una parada de cambio/devolución (no es un pedido):
                      crea el pedido especial y lo suma pre-tildado a la ruta. */}
                  {onCrearCambio && (
                    <button
                      type="button"
                      onClick={() => setCambioOpen(true)}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 border-2 border-dashed border-indigo-300 text-indigo-700 rounded-lg hover:bg-indigo-50 text-sm font-medium transition-colors"
                    >
                      <ArrowLeftRight className="w-4 h-4" />
                      Agregar cambio/devolución
                    </button>
                  )}

                  {/* Lista de pedidos: el admin elige cuáles entran en la ruta del
                      día. Incluye las paradas ya en ruta (pre-tildadas) y los
                      pedidos disponibles (pendiente/en preparación) para sumar. */}
                  {pedidosVisibles.length > 0 ? (
                    <div className="bg-white border rounded-lg">
                      <div className="p-3 border-b bg-gray-50 flex items-center justify-between">
                        <div>
                          <h3 className="font-medium text-gray-700">
                            Pedidos del día ({pedidosSeleccionados.length}/{pedidosVisibles.length})
                          </h3>
                          {!modoDividir && idsEntregados.size > 0 && (
                            <p className="text-xs text-gray-500 mt-0.5">
                              {idsEntregados.size === 1
                                ? '1 parada de esta ruta ya se entregó y no se muestra.'
                                : `${idsEntregados.size} paradas de esta ruta ya se entregaron y no se muestran.`}
                            </p>
                          )}
                          {paradasFueraDeFiltro.length > 0 && (
                            <p className="text-xs text-amber-700 mt-0.5">
                              {paradasFueraDeFiltro.length === 1
                                ? '1 parada que destildaste no coincide con el filtro de fechas y no se muestra: si armás la ruta, sale de ella.'
                                : `${paradasFueraDeFiltro.length} paradas que destildaste no coinciden con el filtro de fechas y no se muestran: si armás la ruta, salen de ella.`}
                            </p>
                          )}
                          {/* El filtro está arriba de todo; al mirar la lista ya
                              no se ve por cuál de las dos fechas se filtró. */}
                          {filtroActivo && (
                            <p className="text-xs text-gray-500 mt-0.5">
                              Filtrando por{' '}
                              <span className="font-semibold text-blue-600">
                                {filtroTipoFecha === 'entrega' ? 'fecha de entrega' : 'fecha de pedido'}
                              </span>
                              , resaltada en cada pedido
                            </p>
                          )}
                        </div>
                        <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer select-none">
                          <input type="checkbox" checked={todosSeleccionados} onChange={toggleTodos} className="rounded" />
                          Seleccionar todos
                        </label>
                      </div>
                      <div className="p-2 border-b">
                        <div className="relative">
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" aria-hidden="true" />
                          <input
                            type="text"
                            value={busquedaPedido}
                            onChange={(e: ChangeEvent<HTMLInputElement>) => setBusquedaPedido(e.target.value)}
                            placeholder="Buscar por cliente, dirección o N° de pedido…"
                            className="w-full pl-9 pr-3 py-2 text-sm border rounded-lg"
                          />
                        </div>
                      </div>
                      <div className="max-h-60 overflow-y-auto divide-y">
                        {pedidosVisiblesFiltrados.length === 0 ? (
                          <p className="p-3 text-sm text-gray-500 text-center">Sin pedidos que coincidan con la búsqueda o el filtro de fechas.</p>
                        ) : pedidosVisiblesFiltrados.map((pedido) => {
                          const checked = seleccionados.has(pedido.id);
                          const enRuta = idsExistentes.has(pedido.id);
                          // Con filtro puesto, se marca cuál de las dos fechas
                          // lo trajo. Sin esto la fila muestra las dos iguales y
                          // un pedido de ayer entregable hoy parece un error.
                          const columnaFiltrada = filtroActivo
                            ? fechaQueFiltra(pedido, filtroTipoFecha).columna
                            : null;
                          const resaltar = 'font-semibold text-blue-600';
                          return (
                            <label
                              key={pedido.id}
                              className={`flex items-center p-3 cursor-pointer ${checked ? 'hover:bg-gray-50' : 'bg-gray-50/60 opacity-60 hover:opacity-100'}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSeleccion(pedido.id)}
                                className="rounded mr-3"
                              />
                              <div className="flex-1 min-w-0">
                                <p className="font-medium text-gray-900 truncate flex items-center gap-2">
                                  #{pedido.id} - {pedido.cliente?.nombre_fantasia}
                                  {enRuta && (
                                    <span className="px-1.5 py-0.5 text-[10px] font-medium rounded-full bg-green-100 text-green-700 border border-green-200">
                                      en la ruta
                                    </span>
                                  )}
                                </p>
                                <p className="text-sm text-gray-500 truncate">{pedido.cliente?.direccion}</p>
                                {/* #1697: no se entregó en su día y la entrega pasó sola al día siguiente. */}
                                <EtiquetaRefechado pedido={pedido} className="mt-0.5" />
                                {vencidas.has(String(pedido.id)) && (
                                  <p className="text-xs font-medium text-amber-700">Lleva {vencidas.get(String(pedido.id))}</p>
                                )}
                                <p className="text-xs text-gray-400">
                                  <span
                                    className={columnaFiltrada === 'entrega' ? resaltar : undefined}
                                    title={columnaFiltrada === 'entrega' ? 'Aparece por esta fecha' : undefined}
                                  >
                                    Entrega: {pedido.fecha_entrega_programada || '—'}
                                  </span>
                                  {' · '}
                                  <span
                                    className={columnaFiltrada === 'pedido' ? resaltar : undefined}
                                    title={columnaFiltrada === 'pedido' ? 'Aparece por esta fecha' : undefined}
                                  >
                                    Pedido: {pedido.fecha || '—'}
                                  </span>
                                </p>
                              </div>
                              <div className="text-right ml-2">
                                <p className="font-medium text-gray-900">{formatPrecio(pedido.total)}</p>
                                {pedido.cliente?.latitud && pedido.cliente?.longitud ? (
                                  <MapPin className="w-4 h-4 text-green-500 inline" />
                                ) : (
                                  <MapPin className="w-4 h-4 text-gray-300 inline" />
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-8 text-gray-500 bg-gray-50 rounded-lg">
                      <Package className="w-10 h-10 mx-auto mb-2 opacity-50" />
                      <p>No hay pedidos disponibles para armar la ruta</p>
                      <p className="text-xs mt-1">Se listan pedidos pendientes o en preparación (y las paradas ya en ruta).</p>
                    </div>
                  )}
                </>
              )}
            </fieldset>
          ) : rutaMulti ? (
            /* Vista de resultado: split multi-repartidor */
            <div className="space-y-4">
              <div className="bg-green-700 rounded-xl p-4 text-white">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
                    <Route className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-lg">Ruta dividida y guardada</h3>
                    <p className="text-green-100 text-sm">{rutaMulti.recorridos.length} recorrido(s) · {formatFecha(fechaEntrega)}</p>
                  </div>
                </div>
              </div>

              {rutaMulti.skipped.length > 0 && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 flex items-start gap-2">
                  <AlertTriangle className="w-5 h-5 text-yellow-600 mt-0.5 flex-shrink-0" />
                  <p className="text-sm text-yellow-800">
                    {rutaMulti.skipped.length} pedido(s) quedaron sin chofer: el optimizador no los pudo acomodar y a los choferes
                    no les queda cupo (máximo de paradas). Siguen en la lista de pedidos. Para sumarlos sin rearmar las rutas, usá
                    «Un transportista» con el chofer que corresponda; si volvés a dividir, se reemplazan las paradas pendientes de
                    cada chofer elegido.
                  </p>
                </div>
              )}

              <div className="space-y-2">
                {rutaMulti.recorridos.map(r => (
                  <div key={r.transportista_id} className="bg-white border rounded-lg p-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className="w-9 h-9 bg-blue-100 rounded-full flex items-center justify-center">
                          <Truck className="w-5 h-5 text-blue-600" />
                        </div>
                        <span className="font-semibold text-gray-800">{r.transportista_nombre}</span>
                      </div>
                      <span className="px-2 py-0.5 bg-green-100 text-green-700 text-xs font-medium rounded-full">
                        {r.total_pedidos} paradas
                      </span>
                    </div>
                    {(r.distancia_formato || r.duracion_formato) && (
                      <div className="mt-2 flex gap-4 text-xs text-gray-500">
                        {r.duracion_formato && <span className="flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{r.duracion_formato}</span>}
                        {r.distancia_formato && <span className="flex items-center gap-1"><Navigation className="w-3.5 h-3.5" />{r.distancia_formato}</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <p className="text-xs text-gray-500">
                Cada repartidor ya tiene su recorrido del día. Las hojas de ruta por chofer se descargan desde la pantalla de Recorridos.
              </p>
            </div>
          ) : (
            /* Vista de resultado */
            <div className="space-y-4">
              {/* Header con info de la ruta */}
              <div className="bg-green-700 rounded-xl p-4 text-white">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center space-x-3">
                    <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center">
                      <Route className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="font-semibold text-lg">Ruta del día guardada</h3>
                      <p className="text-green-100 text-sm">
                        {choferDeLaRuta?.nombre}{rutaOptimizada && ` · ${formatFecha(rutaOptimizada.fecha)}`}
                      </p>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-4 mt-4">
                  <div className="bg-white/10 rounded-lg p-3 text-center">
                    <Clock className="w-5 h-5 mx-auto mb-1" />
                    <p className="text-xl font-bold">{rutaOptimizada?.duracion_formato || 'N/A'}</p>
                    <p className="text-xs text-green-100">Duracion</p>
                  </div>
                  <div className="bg-white/10 rounded-lg p-3 text-center">
                    <Navigation className="w-5 h-5 mx-auto mb-1" />
                    <p className="text-xl font-bold">{rutaOptimizada?.distancia_formato || 'N/A'}</p>
                    <p className="text-xs text-green-100">Distancia</p>
                  </div>
                  <div className="bg-white/10 rounded-lg p-3 text-center">
                    <Package className="w-5 h-5 mx-auto mb-1" />
                    <p className="text-xl font-bold">{pedidosOrdenados.length}</p>
                    <p className="text-xs text-green-100">Entregas</p>
                  </div>
                  <div className="bg-white/10 rounded-lg p-3 text-center">
                    <DollarSign className="w-5 h-5 mx-auto mb-1" />
                    <p className="text-xl font-bold">{formatPrecio(totales.total)}</p>
                    <p className="text-xs text-green-100">Total</p>
                  </div>
                </div>
              </div>

              {rutaOptimizada?.sin_optimizar && (
                <p className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-sm text-yellow-800">
                  Esta ruta se guardó sin optimizar: va por franja horaria, en el orden de la lista y sin horas estimadas.
                </p>
              )}

              {/* Resumen de cobros */}
              <div className="bg-white border rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-500">Pendiente de cobro</p>
                    <p className="text-xl font-bold text-red-600">{formatPrecio(totales.pendienteCobro)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm text-gray-500">Ya cobrado</p>
                    <p className="text-xl font-bold text-green-600">{formatPrecio(totales.total - totales.pendienteCobro)}</p>
                  </div>
                </div>
              </div>

              {/* Navegación en Google Maps con las paradas ya cargadas */}
              {linksGoogleMaps.length > 0 && (
                <div className="bg-white border rounded-lg p-4">
                  <h3 className="font-medium text-gray-700 mb-1 flex items-center gap-2">
                    <Navigation className="w-5 h-5 text-blue-600" />
                    Abrir ruta en Google Maps
                  </h3>
                  <p className="text-xs text-gray-500 mb-3">
                    Sale del depósito con las paradas en el orden de la ruta. Google Maps
                    admite hasta 10 paradas por link
                    {linksGoogleMaps.length > 1
                      ? ': al terminar un tramo, abrí el siguiente (continúa desde la última parada).'
                      : '.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {linksGoogleMaps.map((link, i) => (
                      <a
                        key={link.url}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700"
                      >
                        <MapPin className="w-4 h-4" />
                        {linksGoogleMaps.length === 1
                          ? 'Abrir ruta completa'
                          : `Tramo ${i + 1} (paradas ${link.desde}-${link.hasta})`}
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Paradas que el plan no alcanza a hacer dentro del horario */}
              {paradasFueraDeHorario.length > 0 && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                  <h3 className="font-medium text-red-800 mb-1 flex items-center gap-2">
                    <AlertTriangle className="w-5 h-5" />
                    {paradasFueraDeHorario.length === 1
                      ? '1 parada llega con el local cerrado'
                      : `${paradasFueraDeHorario.length} paradas llegan con el local cerrado`}
                  </h3>
                  <p className="text-xs text-red-700 mb-2">
                    El recorrido no alcanza a llegar antes de que cierren. Sacalas de la
                    ruta, adelantá la hora de salida o dividí entre más choferes.
                  </p>
                  <ul className="text-sm text-red-800 space-y-0.5">
                    {paradasFueraDeHorario.map(p => (
                      <li key={p.id}>
                        <span className="font-medium">#{p.orden_optimizado}</span>{' '}
                        {p.cliente?.nombre_fantasia || 'Cliente'} — llega ~{p.hora_estimada},
                        cierra {horarioParaRutear(p.cliente)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Lista de entregas ordenadas */}
              <div>
                <h3 className="font-medium text-gray-700 mb-3 flex items-center gap-2">
                  <FileText className="w-5 h-5" />
                  Orden de Entregas
                </h3>
                <div className="space-y-3">
                  {pedidosOrdenados.map((pedido, index) => (
                    <PedidoRutaCard
                      key={pedido.id}
                      pedido={pedido}
                      orden={index + 1}
                      isFirst={index === 0}
                      isLast={index === pedidosOrdenados.length - 1}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Pie: lo que salió mal va acá, al lado del botón, y no abajo de la lista (03-5) */}
        <div className="border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700 p-4 space-y-3">
          {vistaActiva === 'optimizar' && !modoDividir && guardadoFallido && (
            <AvisoDelPie mensaje={guardadoFallido.mensaje}>
              {fallidoEsLaSeleccion ? (
                <Button
                  onClick={onReintentarGuardado}
                  disabled={guardando || loading}
                  variant="secondary"
                  className="w-full sm:w-auto"
                >
                  <Save className="w-4 h-4" />
                  Guardar de nuevo
                </Button>
              ) : (
                <p className="text-sm text-red-700 dark:text-red-300">
                  Cambiaste la selección o el horario: para guardarla, armá la ruta otra vez.
                </p>
              )}
            </AvisoDelPie>
          )}
          {vistaActiva === 'optimizar' && error && (
            <AvisoDelPie mensaje={error}>
              {!modoDividir && onGuardarSinOptimizar && (
                <>
                  <p className="text-sm text-red-700 dark:text-red-300">
                    También podés guardarla sin optimizar: va por franja horaria, en el orden de la
                    lista y sin horas estimadas.
                  </p>
                  <Button
                    onClick={handleGuardarSinOptimizar}
                    disabled={!sePuedeArmar}
                    variant="secondary"
                    className="w-full sm:w-auto"
                  >
                    <Save className="w-4 h-4" />
                    Guardar en este orden, sin optimizar
                  </Button>
                </>
              )}
            </AvisoDelPie>
          )}
          {/* En el teléfono, uno debajo del otro: en una fila el último quedaba fuera de la pantalla (03-3) */}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between sm:items-center">
            <Button
              onClick={onClose}
              variant="ghost"
              size="lg"
            >
              Cerrar
            </Button>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
              {vistaActiva === 'optimizar' ? (
                modoDividir ? (
                  <Button
                    onClick={handleDividir}
                    disabled={repartidoresSel.size === 0 || !!errorDeFecha || loading || guardando || jornadaInvalida || pedidosSeleccionados.length === 0 || rutasDeLosRepartidoresDesconocidas || maxParadasIlegible}
                    variant="primary"
                    size="lg"
                    loading={loading || guardando}
                  >
                    {!(loading || guardando) && <Route className="w-5 h-5" />}
                    <span>
                      {loading ? 'Optimizando…' : guardando ? 'Guardando…' : `Dividir y armar (${repartidoresSel.size} chofer/es)`}
                    </span>
                  </Button>
                ) : (
                  <Button
                    onClick={handleArmar}
                    disabled={!sePuedeArmar || jornadaInvalida}
                    variant="primary"
                    size="lg"
                    loading={loading || guardando}
                  >
                    {!(loading || guardando) && <Route className="w-5 h-5" />}
                    <span>
                      {loading ? 'Optimizando…' : guardando ? 'Guardando la ruta…' : `Armar ruta del día (${pedidosSeleccionados.length})`}
                    </span>
                  </Button>
                )
              ) : rutaMulti ? null : (
                <>
                  <button
                    onClick={() => exportarRuta(onExportarPDF)}
                    className="flex items-center justify-center space-x-2 px-4 py-2.5 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
                  >
                    <Printer className="w-5 h-5" />
                    <span>Hoja de ruta</span>
                  </button>
                  {onExportarManifiesto && (
                    <button
                      onClick={() => exportarRuta(onExportarManifiesto)}
                      className="flex items-center justify-center space-x-2 px-4 py-2.5 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
                    >
                      <FileText className="w-5 h-5" />
                      <span>Manifiesto de carga</span>
                    </button>
                  )}
                  {onExportarHojaRutaYManifiesto && (
                    <button
                      onClick={() => exportarRuta(onExportarHojaRutaYManifiesto)}
                      className="flex items-center justify-center space-x-2 px-4 py-2.5 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors"
                    >
                      <Printer className="w-5 h-5" />
                      <span>Hoja de ruta + manifiesto</span>
                    </button>
                  )}
                  {onImprimirComandas && (
                    <Button
                      onClick={handleImprimirComandas}
                      disabled={armandoComandas}
                      loading={armandoComandas}
                      variant="primary"
                      size="lg"
                    >
                      {!armandoComandas && <FileText className="w-5 h-5" />}
                      <span>
                        {!armandoComandas ? 'Comandas'
                          : pedidosOrdenados.length === 1 ? 'Armando 1 comanda…' : `Armando ${pedidosOrdenados.length} comandas…`}
                      </span>
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />
    </ModalBase>

    {/* Cambio/devolución como parada: se renderiza por encima del modal de ruta. */}
    {cambioOpen && onCrearCambio && (
      <ModalCambioProducto
        clientes={clientes}
        productos={productos}
        modo="enRuta"
        onSave={handleGuardarCambio}
        onClose={() => setCambioOpen(false)}
      />
    )}
    </>
  );
});

export default ModalGestionRutas;
