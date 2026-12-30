import { useState, useMemo, memo, useRef, useEffect, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { X, Loader2, Search, MapPin, Tag, Calendar, Trash2, Pencil, Gift, Truck, ChevronLeft, ChevronRight, ShoppingCart, ChevronUp, LocateFixed, AlertCircle, UserCheck, Percent, Plus, Layers } from 'lucide-react';
import { avisoVencidas, textoStock, vencidasPorProducto, type VencidasDeProducto } from '../../utils/vencidas';
import { formatPrecio, fechaLocalISO, formatFecha } from '../../utils/formatters';
import { fechaPedidoFueraDeRango, mensajeFechaAnteriorAlPiso, pisoFechaPedido } from '../../utils/fechaPedido';
import { techoFechaEntregaProgramada } from '../../utils/fechaEntregaProgramada';
import { fechaReferenciaPromo } from '../../utils/fechaReferenciaPromo';
import { parsePrecio } from '../../utils/calculations';
import { motivoPrecioTipeado, numeroConMiles } from '../../utils/normalizarNumero';
import { CampoNumero } from '../ui/CampoNumero';
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo';
import { AddressAutocomplete } from '../AddressAutocomplete';
import { usePromocionPedido, type RegaloOverride } from '../../hooks/usePromocionPedido';
import { resolverDescuentoPctCliente } from '../../utils/descuentoCliente';
import { validarRepartoRegalo, type ParteReparto } from '../../utils/repartoRegalo';
import { avisosDeCupo } from '../../utils/cupoPromo';
import { usePromoAcumuladoresMapQuery, usePromoCuposQuery } from '../../hooks/queries/usePromocionesQuery';
import { AvisoCupoPromo } from '../ui/AvisoCupoPromo';
import type { BonificacionResult } from '../../utils/promociones';
import { useGeolocationCapture } from '../../hooks/useGeolocationCapture';
import { usePreventistasAsignablesQuery } from '../../hooks/queries/useUsuariosQuery';
import ModalBase from './ModalBase';
import BuscadorClientePedido from './BuscadorClientePedido';
import { buscarProductos } from '../../utils/buscarEntidades';
import BottomSheet from '../ui/BottomSheet';
import { CompactErrorBoundary } from '../ErrorBoundary';
import { useMediaQuery, CONSULTA_CELULAR } from '../../hooks/state/useMediaQuery';
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion';
import { Button } from '../ui/Button';
import { obtenerMOQ, validarPasoPedido } from '../../utils/precioMayorista';
import { cantidadInicialDeA, motivoVentaDeA, pasosDeProductos, restarDeA, sumarDeA } from '../../utils/ventaDeA';
import { motivoDatosDePrecio, sePuedeReintentarDatos } from '../../utils/datosDePrecio';
import {
  motivoRechazoMinimoConExcepcion, cargoEnvioConExcepcion, faltanteParaEnvioGratis, reglaMinimoDe,
  excepcionesDelPedido, faltaMotivoExcepcion, avisoMarcasDelCliente,
} from '../../utils/montoMinimo';
import { avisoDeudaCliente } from '../../utils/deudaCliente';
import { avisoSaldoAFavorCliente, saldoMostradoAlta } from '../../utils/saldoAFavor';
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery';
import { esProductoMostrable, filtrarProductosOperativos } from '../../utils/productosOperativos';
import { tienePrecioDeVenta } from '../../utils/precioVenta';
import SugerenciasCombo from '../pedidos/SugerenciasCombo';
import type { SugerenciaCombo } from '../../utils/comboSugerencia';
import { filtrarRegalosCompatibles, TEXTO_REGALO_MISMA_CATEGORIA } from '../../utils/regaloCompatible';
import { regaloSinBulto, textoRegaloSinBulto } from '../../utils/regaloOtroEmpaque';
import GeolocationGate from '../GeolocationGate';
import NumberInput from '../ui/NumberInput';
import { Combobox } from '../ui/Combobox';
import FranjasHorariasEditor from '../ui/FranjasHorariasEditor';
import DiasAtencionSelector from '../ui/DiasAtencionSelector';
import BloqueHorarioRequerido, { type PatchHorarioCliente } from '../ui/BloqueHorarioRequerido';
import { serializarFranjas, validarFranjas, clienteSinHorario } from '../../utils/horariosCliente';
import type { FranjaHoraria } from '../../utils/horariosCliente';
import { mensajeDuplicado, cambiaIdentidadDuplicado, type MensajeDuplicado, type VeredictoDuplicadoRPC } from '../../utils/duplicadoCliente';
import type { ProductoDB, ClienteDB, TipoComprobanteVenta } from '../../types';
import { stockBajo } from '../../utils/stockMinimo';
import {
  clienteHabilitadoVB,
  esTipoVB,
  opcionesTipoFactura,
  LEYENDA_VB_ALTA,
  MENSAJE_CLIENTE_NO_HABILITADO_VB,
} from '../../utils/valeBlanco';
import { AbrirSeccionContext, RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles';
import { useSalirSinGuardar } from '../../hooks/useSalirSinGuardar';
import { useAtrasCierraModal } from '../../hooks/useAtrasCierraModal';
import { useHayTeclado } from '../../hooks/useTecladoVirtual';
import { useCambiosDesdeApertura } from '../../hooks/useCambiosDesdeApertura';
import { zonaSugeridaParaAlta } from '../../utils/zonasPreventista';

// Alto del alta en el sheet. Un navegador sin `dvh` (Chrome < 108, Safari <
// 15.4) descarta el valor inline entero y el sheet crecería más que la pantalla,
// con la X y Confirmar fuera de alcance: ahí va en `vh`.
const ALTO_SHEET =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('height', '1dvh')
    ? '92dvh'
    : '92vh';

/** Item en el pedido */
export interface PedidoItem {
  productoId: string;
  cantidad: number;
  precioUnitario: number;
  precioOverride?: boolean;
}

/** Estado del nuevo pedido */
export interface NuevoPedidoState {
  clienteId: string;
  items: PedidoItem[];
  notas: string;
  formaPago?: string;
  estadoPago?: string;
  montoPagado?: number;
  fecha?: string;
  /** 'VB' = vale blanco (consumo interno): lo precia el servidor al guardar. */
  tipoFactura?: TipoComprobanteVenta;
  fechaEntregaProgramada?: string;
  // Preventista al que se asigna el pedido. Solo admin lo modifica.
  // Si queda undefined, el RPC asigna al actor (auth.uid()).
  preventistaId?: string;
  /**
   * #1656 (D4a): sólo admin. Exceptúa ESTA venta de la compra mínima y/o del cargo de envío,
   * con un motivo obligatorio. Lo que el cliente ya trae (sus marcas) no se tilda acá.
   */
  excepcionMinimo?: boolean;
  excepcionEnvio?: boolean;
  excepcionMotivo?: string;
}

/** Datos del cliente a crear */
export interface NuevoClienteData {
  nombre: string;
  nombreFantasia: string;
  direccion: string;
  telefono: string;
  razonSocial?: string; // Se usa "nombre" como razonSocial en creación rápida
  latitud?: number | null;
  longitud?: number | null;
  // Horarios de atención serializados ("HH:MM-HH:MM y …"); vacío si no se cargan.
  horariosAtencion?: string;
  /** Días que abre, bitmask Lunes→Domingo (mig 140). */
  dias_atencion?: string | null;
  /** La zona del alta de un preventista con zonas (mig 359). */
  zona_id?: string;
}

/** Advertencia de stock */
export interface StockWarning {
  tipo: 'error' | 'warning';
  mensaje: string;
}

/** Categoria option type - can be string or object */
export type CategoriaOption = string | { id: string; nombre: string; descripcion?: string };

 
/** Props del componente ModalPedido */
export interface ModalPedidoProps {
  /** Lista de productos disponibles */
  productos: ProductoDB[];
  /** Lo vencido que hay de cada producto: se avisa y no frena. Sin el dato, no se dice nada. */
  vencidos?: VencidasDeProducto[];
  /** Lista de clientes */
  clientes: ClienteDB[];
  /** Categorías disponibles */
  categorias: string[] | CategoriaOption[];
  /** Estado del nuevo pedido */
  nuevoPedido: NuevoPedidoState;
  /** Callback al cerrar */
  onClose: () => void;
  /** Callback al cambiar cliente */
  onClienteChange: (clienteId: string) => void;
  /** Callback al agregar item */
  onAgregarItem: (productoId: string, cantidad?: number, precio?: number) => void;
  /** Callback al actualizar cantidad */
  onActualizarCantidad: (productoId: string, cantidad: number) => void;
  /** Callback al crear cliente */
  onCrearCliente: (cliente: Record<string, unknown>) => Promise<{ id: string | number }>;
  /**
   * Las zonas activas del preventista que da de alta. La base sólo acepta su alta en una de ellas
   * (mig 359), así que el «+ Nuevo» la pide. Sin zonas (o admin y encargado) no se muestra.
   */
  zonasDelAlta?: Array<{ id: string; nombre: string }>;
  /**
   * Guard de duplicados (mig 250) para el alta rápida. Se llama ANTES de
   * `onCrearCliente`, igual que `onVerificarDuplicado` en `ModalCliente`, para
   * poder mostrar la confirmación acá adentro en vez de depender del texto del
   * error que tira `createCliente` como última línea de defensa. Opcional:
   * sin esto, un aviso de duplicado no confirmable deja al alta rápida sin
   * forma de reintentar (ver #692).
   */
  onVerificarDuplicado?: (data: {
    direccion: string | null;
    latitud: number | null;
    longitud: number | null;
  }) => Promise<VeredictoDuplicadoRPC>;
  /** Callback al guardar pedido */
  onGuardar: () => void | Promise<void>;
  /**
   * D56 (1563-b7): el alta falló por la red y no se sabe si entró. Si viene, el
   * modal ofrece guardar el pedido en la cola del teléfono con la misma clave.
   */
  onGuardarEnCola?: () => void | Promise<void>;
  /** Indica si está guardando */
  guardando: boolean;
  /** Si es admin */
  isAdmin?: boolean;
  /** Si es preventista */
  isPreventista?: boolean;
  /** Si es encargado */
  isEncargado?: boolean;
  /** Callback al cambiar notas */
  onNotasChange?: (notas: string) => void;
  /** Callback al cambiar forma de pago */
  onFormaPagoChange?: (formaPago: string) => void;
  /** Callback al cambiar estado de pago */
  onEstadoPagoChange?: (estadoPago: string) => void;
  /** Callback al cambiar monto pagado */
  onMontoPagadoChange?: (monto: number) => void;
  /** Callback al cambiar fecha del pedido */
  onFechaChange?: (fecha: string) => void;
  /** Callback al cambiar tipo de factura */
  onTipoFacturaChange?: (tipo: TipoComprobanteVenta) => void;
  /** Callback al cambiar fecha de entrega programada */
  onFechaEntregaProgramadaChange?: (fecha: string) => void;
  /** Callback al actualizar precio (solo admin) */
  onActualizarPrecio?: (productoId: string, precio: number) => void;
  /** Si está offline */
  isOffline?: boolean;
  /**
   * Si el rol puede ver el aviso de deuda previa del cliente. Lo decide el
   * container con `puedeVerDeudaCliente` (src/lib/permisos.ts) para no evaluar
   * el criterio de permisos acá adentro.
   */
  puedeVerDeuda?: boolean;
  /**
   * Timestamp del fetch de clientes (`dataUpdatedAt`). Solo se usa sin conexión,
   * para fechar el saldo en el aviso de deuda.
   */
  saldoActualizadoAt?: number | null;
  /** Callback al cambiar el preventista asignado (solo admin) */
  onPreventistaChange?: (preventistaId: string) => void;
  /** #1656: el admin tilda o destilda la excepción de la venta, o escribe su motivo. */
  onExcepcionChange?: (cambio: { minimo?: boolean; envio?: boolean; motivo?: string }) => void;
  /** ID del usuario actual (default del selector de preventista) */
  currentUserId?: string;
  /** Override del regalo por promoId (admin lo elige al crear): una parte o un reparto en sabores. */
  regalosOverride?: Record<string, RegaloOverride>;
  /**
   * Callback cuando el admin cambia el regalo de una promo al crear. Manda las
   * partes completas de la promo (una = cambiar el producto; dos o más =
   * repartirlo en sabores), también mientras el reparto todavía no cierra.
   */
  onCambiarRegaloCreacion?: (promoId: string, partes: ParteReparto[]) => void;
  /** Promos quitadas a mano del pedido (para mostrar la fila "quitada" + restaurar). */
  promosEliminadas?: Array<{ promoId: string; promoNombre: string }>;
  /** Callback al quitar una promo del pedido (abre la confirmación en el container). */
  onEliminarPromoCreacion?: (promoId: string, promoNombre: string) => void;
  /** Callback al restaurar una promo previamente quitada. */
  onRestaurarPromoCreacion?: (promoId: string) => void;
  /**
   * Persiste el horario del cliente seleccionado sin salir del modal (mig 157).
   * Si no se provee, el pedido de horario no bloquea (útil para tests y para
   * cualquier consumidor que no pueda escribir clientes).
   */
  onGuardarHorarioCliente?: (clienteId: string, patch: PatchHorarioCliente) => Promise<void>;
}
 

/** La misma frase en el carrito (junto al selector) y en la barra de abajo. */
const AVISO_FALTA_VENDEDOR = 'Elegí a quién se le acredita la venta (a vos o al preventista que la hizo).';

/** Las bonificaciones de una promo, juntas (un reparto en sabores son varias). */
interface GrupoBonificacion {
  key: string;
  promoId?: string;
  promoNombre: string;
  lineas: BonificacionResult[];
  total: number;
  productoDefaultId: string;
}

const ModalPedido = memo(function ModalPedido({
  productos,
  vencidos,
  clientes,
  categorias,
  nuevoPedido,
  onClose,
  onClienteChange,
  onAgregarItem,
  onActualizarCantidad,
  onCrearCliente,
  zonasDelAlta,
  onVerificarDuplicado,
  onGuardar,
  onGuardarEnCola,
  guardando,
  isAdmin,
  isPreventista,
  isEncargado,
  onNotasChange,
  onFormaPagoChange,
  onEstadoPagoChange,
  onMontoPagadoChange,
  onFechaChange,
  onTipoFacturaChange,
  onFechaEntregaProgramadaChange,
  onActualizarPrecio,
  onPreventistaChange,
  onExcepcionChange,
  currentUserId,
  isOffline,
  puedeVerDeuda,
  saldoActualizadoAt,
  regalosOverride,
  onCambiarRegaloCreacion,
  promosEliminadas,
  onEliminarPromoCreacion,
  onRestaurarPromoCreacion,
  onGuardarHorarioCliente
}: ModalPedidoProps) {
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles();
  // Solo admin puede reasignar preventista al pedido. La query se habilita
  // condicionalmente para no traer perfiles para preventistas/encargados.
  const { data: preventistasAsignables = [] } = usePreventistasAsignablesQuery();
  // Atribución explícita: el admin DEBE elegir quién vende (sin default silencioso
  // a su propio nombre, que cargaba ventas de preventistas al admin). El usuario_id
  // del pedido = el vendedor elegido; creado_por (quién carga) se setea server-side.
  const preventistaSeleccionado = nuevoPedido.preventistaId ?? '';
  const debeElegirPreventista =
    isAdmin && preventistasAsignables.length > 0 && !preventistaSeleccionado;

  const [busquedaProducto, setBusquedaProducto] = useState<string>('');
  const categoriasScrollRef = useRef<HTMLDivElement>(null);
  const buscadorProductoRef = useRef<HTMLInputElement>(null);
  const carritoScrollRef = useRef<HTMLDivElement>(null);
  // El último producto tocado en la lista: su cantidad se anuncia al lector de pantalla.
  const [ultimoAgregado, setUltimoAgregado] = useState<string | null>(null);
  // Dónde va el motivo en rojo de la cantidad de cada renglón: debajo de la fila, no entre el campo
  // y el «+» (H7 de la revisión de B23).
  const motivosCantidadRef = useRef(new Map<string, HTMLDivElement>());
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [editingPriceValue, setEditingPriceValue] = useState<string>('');
  // Input de la edición de precio (a lo sumo uno a la vez): el listener de
  // Escape de abajo lo reconoce por acá.
  const precioInputRef = useRef<HTMLInputElement>(null);
  // La edición de precio ya se resolvió por teclado (Enter guardó, Escape
  // canceló). Chrome dispara `blur` al sacar del DOM el input con foco, y el
  // onBlur guarda: sin esta marca, Escape cancelaba y el blur guardaba igual lo
  // tipeado (y Enter guardaba dos veces). Se reinicia al empezar cada edición.
  const precioResueltoRef = useRef<boolean>(false);
  const [categoriaSeleccionada, setCategoriaSeleccionada] = useState<string>('');
  const [mostrarNuevoCliente, setMostrarNuevoCliente] = useState<boolean>(false);
  const [nuevoCliente, setNuevoCliente] = useState<NuevoClienteData>({ nombre: '', nombreFantasia: '', direccion: '', telefono: '', latitud: null, longitud: null });
  // Horarios de atención del alta rápida (mismo editor de franjas que "Editar cliente").
  const [franjasAtencion, setFranjasAtencion] = useState<FranjaHoraria[]>([{ apertura: '', cierre: '' }]);
  // Días que abre (bitmask L→D). El ruteo lo usa para no visitar un local cerrado.
  const [diasAtencion, setDiasAtencion] = useState<string | null>(null);
  // La zona del alta rápida que se eligió a mano; vacía, vale la propuesta (`zonaDelAlta`).
  const [zonaElegida, setZonaElegida] = useState<string>('');
  const [guardandoCliente, setGuardandoCliente] = useState<boolean>(false);
  const [errorCliente, setErrorCliente] = useState<string>('');
  // Aviso de duplicado (mig 250) del alta rápida pendiente de confirmar. Guarda
  // la identidad (dirección/coords) verificada para poder invalidarse sola si
  // el usuario la sigue editando: confirmar sobre datos que ya cambiaron
  // confirmaría el lugar equivocado.
  const [duplicadoPendiente, setDuplicadoPendiente] = useState<{
    mensaje: MensajeDuplicado;
    identidad: { direccion: string | null; latitud: number | null; longitud: number | null };
  } | null>(null);
  const [carritoAbierto, setCarritoAbierto] = useState<boolean>(false);
  const abrirCarrito = useCallback(() => setCarritoAbierto(true), []);
  // Con el teclado abierto se está buscando: los renglones de 01-3 le sacaban un producto a la vista.
  const hayTeclado = useHayTeclado();
  // El «atrás» del teléfono cierra primero el carrito. Se anota al abrirlo, o sea arriba del alta.
  useAtrasCierraModal(() => setCarritoAbierto(false), carritoAbierto);

  /**
   * Abre el carrito en el primero de esos lugares que exista. Se mueve sólo el scroll del carrito:
   * `scrollIntoView` con el cajón todavía subiendo correría también lo de afuera.
   */
  const irEnElCarrito = (...selectores: string[]) => {
    flushSync(() => setCarritoAbierto(true));
    const caja = carritoScrollRef.current;
    const destino = selectores.map(s => caja?.querySelector<HTMLElement>(s)).find(Boolean);
    if (!caja || !destino) return;
    // 40 px de aire: que se vea el rótulo de arriba del campo.
    caja.scrollTop += destino.getBoundingClientRect().top - caja.getBoundingClientRect().top - 40;
    destino.focus({ preventScroll: true });
  };

  // Escape en la edición de precio cancela SÓLO la edición, no el alta (#853).
  // El cancelar lo hace el onKeyDown del input; esto evita que además cierre el
  // diálogo. `stopPropagation` ahí no alcanza: Radix escucha Escape en
  // `document` en fase de CAPTURA, así que corre antes que cualquier handler del
  // input (React cuelga los suyos de la raíz). Un listener de captura en
  // `window` va antes que el de `document` y marca el evento como
  // `defaultPrevented`, que es lo que Radix mira para no cerrar. Sirve igual
  // para ModalBase y para BottomSheet (que no expone `onEscapeKeyDown`). Sólo
  // actúa con el foco en el input de precio: con la edición cerrada, Escape
  // vuelve a cerrar el alta como siempre.
  useEffect(() => {
    if (editingPriceId === null) return;
    precioResueltoRef.current = false;
    const noCerrarElAlta = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && e.target === precioInputRef.current) e.preventDefault();
    };
    window.addEventListener('keydown', noCerrarElAlta, true);
    return () => window.removeEventListener('keydown', noCerrarElAlta, true);
  }, [editingPriceId]);

  // Escape con la lista de un combobox abierta (el selector de regalo) cierra la
  // LISTA, no el alta. Mismo mecanismo que arriba: listener de captura que marca
  // el evento como `defaultPrevented` antes de que Radix lo mire.
  useEffect(() => {
    const noCerrarElAlta = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement | null;
      if (t?.getAttribute?.('role') === 'combobox' && t.getAttribute('aria-expanded') === 'true') e.preventDefault();
    };
    window.addEventListener('keydown', noCerrarElAlta, true);
    return () => window.removeEventListener('keydown', noCerrarElAlta, true);
  }, []);

  // Celular (debajo de 640 px, el corte `sm:`): bottom sheet. Escritorio:
  // ModalBase, como siempre. Se decide UNA vez, al abrir, y queda fijo hasta
  // cerrar: si la ventana cruza el corte con el alta abierta (girar el
  // teléfono, achicar la ventana) se queda el envoltorio con el que abrió.
  // Cambiarlo remontaría el cuerpo entero, y aunque el pedido vive en el
  // container y los campos de acá en este componente, adentro hay estado que no
  // es de nadie más: el permiso de GPS de `GeolocationGate` (volvería a pedirlo,
  // y un "Continuar sin GPS" se perdería), el horario a medio cargar de
  // `BloqueHorarioRequerido`, el scroll y el foco. Los dos envoltorios andan en
  // cualquier ancho; lo que se elige al abrir es el que mejor queda.
  const esCelular = useMediaQuery(CONSULTA_CELULAR);
  const [enSheet] = useState<boolean>(esCelular);

  // GPS capture para cliente rapido. `gpsAccuracy` sirve como flag: si esta
  // seteado, las coords vinieron del GPS (mostramos badge + precision); si es
  // null pero hay lat/lng, vinieron del autocomplete.
  const capturarGps = useGeolocationCapture();
  const [gpsCapturando, setGpsCapturando] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);

  // El producto agotado SÍ se lista (deshabilitado y con el motivo), igual que
  // el producto sin precio. Antes se filtraba por `p.stock > 0` y desaparecía
  // del buscador: el vendedor no podía distinguir "no existe" de "lo escribí
  // mal" de "está agotado", con el cliente esperando.
  //
  // Los desactivados nunca se listan; el agotado se lista sólo si la política
  // `mostrarSinStock` está prendida (src/utils/productosOperativos.ts).
  const { politicas } = usePoliticasComercialesQuery();
  const mostrarSinStock = politicas.mostrarSinStock;
  const vencidas = useMemo(() => vencidasPorProducto(vencidos), [vencidos]);

  const productosFiltrados = useMemo(() => {
    const listables = productos.filter(p => {
      if (!esProductoMostrable(p, { mostrarSinStock })) return false;
      return !categoriaSeleccionada || p.categoria === categoriaSeleccionada;
    });
    return buscarProductos(listables, busquedaProducto);
  }, [productos, busquedaProducto, categoriaSeleccionada, mostrarSinStock]);

  // Opciones para el selector de regalo (admin): los productos operativos, ordenados.
  const productosRegaloOpciones = useMemo(
    () => filtrarProductosOperativos(productos).sort((a, b) => (a.nombre || '').localeCompare(b.nombre || '')),
    [productos]
  );

  const getKeyProductoRegalo = (p: ProductoDB) => String(p.id);
  const getLabelProductoRegalo = (p: ProductoDB) => p.nombre;
  const renderOpcionProductoRegalo = (p: ProductoDB) => (
    <>
      {p.nombre}
      {p.activo === false ? ' · desactivado' : ((p.stock ?? 0) > 0 ? '' : ' · sin stock')}
    </>
  );

  const clienteSeleccionado = useMemo(() => {
    if (!nuevoPedido.clienteId) return null;
    // clienteId is a string, compare directly with string id
    return clientes.find(c => String(c.id) === String(nuevoPedido.clienteId)) || null;
  }, [clientes, nuevoPedido.clienteId]);

  // Vale blanco (consumo interno). Mientras se carga NO hay montos: el front no
  // ve costos (#974 / mig 310) y el servidor precia cada línea a costo al
  // guardar. Tampoco hay forma ni estado de pago, promos, regalos, mínimos de
  // pedido ni mínimos de venta por producto. Sólo un cliente habilitado (lo
  // habilita un admin) puede recibirlo; el servidor lo revalida.
  const esVB = esTipoVB(nuevoPedido.tipoFactura);
  const clienteHabilitado = clienteHabilitadoVB(clienteSeleccionado);
  const vbNoHabilitado = esVB && !!clienteSeleccionado && !clienteHabilitado;

  // #1319 y #1514 (decisiones del dueño): para quien no es admin, la fecha del
  // pedido va de hoy hasta los días hacia atrás de la política (7 por defecto); lo
  // futuro va en la fecha de entrega. El `min` y el `max` del input no lo frenan si
  // se tipea, y crear_pedido_completo lo rechaza igual (_fecha_pedido_fuera_de_rango).
  const pisoFecha = isAdmin ? undefined : pisoFechaPedido(politicas.diasAtrasFechaPedido);
  const fechaFueraDeRango = isAdmin ? null : fechaPedidoFueraDeRango(nuevoPedido.fecha, politicas.diasAtrasFechaPedido);

  // Horario obligatorio (mig 157): si el cliente elegido no tiene un horario
  // utilizable, se pide acá mismo y no se puede confirmar el pedido hasta
  // resolverlo. Antes había que salir del pedido, editar el cliente y volver —
  // con el cliente esperando, nadie lo hacía y el ruteo quedaba sin ventanas.
  const faltaHorarioCliente =
    !!onGuardarHorarioCliente && clienteSinHorario(clienteSeleccionado);

  // Deuda previa del cliente elegido. AVISA, NO BLOQUEA: es una decisión
  // explícita: quien vende decide si igual le carga el pedido. Por eso no toca
  // `disabled` del botón Confirmar, a diferencia del mínimo de compra.
  // Acá el saldo no incluye este pedido —todavía no existe—, así que se usa
  // crudo; en la tarjeta hay que descontarlo (ver src/utils/deudaCliente.ts).
  const avisoDeuda = puedeVerDeuda
    ? avisoDeudaCliente(clienteSeleccionado?.saldo_cuenta, {
        saldoAl: isOffline && saldoActualizadoAt ? formatFecha(new Date(saldoActualizadoAt)) : null,
      })
    : null;
  // #1503: el saldo a favor también se avisa. La boleta nueva lo absorbe al
  // crearse (#1469), y quien cobra tiene que saberlo antes de cobrar: sin el
  // aviso cobraba el total y el sistema registraba sólo lo que faltaba. Un VB
  // está saldado por naturaleza y no absorbe nada.
  const avisoSaldoFavor = puedeVerDeuda && !esVB
    ? avisoSaldoAFavorCliente(clienteSeleccionado?.saldo_cuenta, {
        saldoAl: isOffline && saldoActualizadoAt ? formatFecha(new Date(saldoActualizadoAt)) : null,
      })
    : null;

  // La zona del alta rápida: la elegida a mano; si no, la única que tiene o la más cercana a la
  // ubicación del cliente. Sin ninguna de las dos queda vacía y hay que elegirla.
  const zonasAlta = zonasDelAlta ?? [];
  const idsZonasAlta = zonasAlta.map(z => String(z.id));
  const zonaDelAlta = idsZonasAlta.includes(zonaElegida)
    ? zonaElegida
    : zonaSugeridaParaAlta(
      idsZonasAlta,
      nuevoCliente.latitud != null && nuevoCliente.longitud != null
        ? { lat: nuevoCliente.latitud, lng: nuevoCliente.longitud }
        : null,
      clientes as Parameters<typeof zonaSugeridaParaAlta>[2],
    ) ?? '';
  const faltaZona = zonasAlta.length > 0 && !zonaDelAlta;

  const handleCapturarGps = async (): Promise<void> => {
    setGpsCapturando(true);
    setGpsError(null);
    const result = await capturarGps();
    setGpsCapturando(false);
    if (result.status === 'ok') {
      setNuevoCliente(prev => ({ ...prev, latitud: result.lat, longitud: result.lng }));
      setGpsAccuracy(result.accuracy);
    } else {
      const msg =
        result.status === 'denied'      ? 'Permiso de ubicación denegado. Habilitalo en el navegador.' :
        result.status === 'timeout'     ? 'Se tardó demasiado. Probá moverte a un área con mejor señal.' :
        result.status === 'unavailable' ? 'GPS no disponible en este dispositivo.' :
                                          'No se pudo obtener la ubicación.';
      setGpsError(msg);
    }
  };

  // El aviso de duplicado se invalida solo si el usuario sigue tocando dónde
  // está el cliente: confirmar tiene que confirmar la MISMA dirección/punto
  // que se verificó, no una que cambió mientras el aviso estaba en pantalla.
  useEffect(() => {
    if (!duplicadoPendiente) return;
    const actual = {
      direccion: nuevoCliente.direccion ?? null,
      latitud: nuevoCliente.latitud ?? null,
      longitud: nuevoCliente.longitud ?? null,
    };
    if (cambiaIdentidadDuplicado(duplicadoPendiente.identidad, actual)) {
      setDuplicadoPendiente(null);
      setErrorCliente('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nuevoCliente.direccion, nuevoCliente.latitud, nuevoCliente.longitud]);

  const crearClienteRapido = async (duplicadoConfirmado: boolean): Promise<void> => {
    setGuardandoCliente(true);
    try {
      // Usar "nombre" como razonSocial (requerido por la DB)
      const clienteData = {
        ...nuevoCliente,
        razonSocial: nuevoCliente.nombre?.trim(), // El "Nombre completo" es la razón social
        telefono: nuevoCliente.telefono.trim(),
        zona_id: zonaDelAlta || undefined,
        horariosAtencion: serializarFranjas(franjasAtencion),
        dias_atencion: diasAtencion,
        duplicadoConfirmado,
      };
      const cliente = await onCrearCliente(clienteData);
      onClienteChange(cliente.id.toString());
      setMostrarNuevoCliente(false);
      setNuevoCliente({ nombre: '', nombreFantasia: '', direccion: '', telefono: '', latitud: null, longitud: null });
      setFranjasAtencion([{ apertura: '', cierre: '' }]);
      setDiasAtencion(null);
      setZonaElegida('');
      setGpsAccuracy(null);
      setGpsError(null);
      setErrorCliente('');
      setDuplicadoPendiente(null);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Error al crear cliente';
      setErrorCliente(errorMsg);
      setDuplicadoPendiente(null);
    }
    setGuardandoCliente(false);
  };

  /**
   * Por qué el alta rápida no se puede crear tal como está, o `null`. Se mira al crear y también al
   * confirmar un posible duplicado: con ese aviso a la vista el formulario se sigue editando.
   */
  const motivoParaNoCrear = (): string | null => {
    const camposFaltantes: string[] = [];
    if (!nuevoCliente.nombreFantasia?.trim()) camposFaltantes.push('Nombre fantasía');
    if (!nuevoCliente.nombre?.trim()) camposFaltantes.push('Nombre completo');
    if (!nuevoCliente.direccion?.trim()) camposFaltantes.push('Dirección');
    if (faltaZona) camposFaltantes.push('Zona');
    if (camposFaltantes.length > 0) return `Completá: ${camposFaltantes.join(', ')}`;
    // Opcional; si se carga, el mismo mínimo que el formulario de Clientes, o editarlo después trabaría.
    const telefono = nuevoCliente.telefono.trim();
    if (telefono && telefono.replace(/\D/g, '').length < 8) return 'El teléfono debe tener al menos 8 dígitos';
    // Las franjas son opcionales, pero si hay alguna cargada debe ser válida.
    if (!validarFranjas(franjasAtencion).valido) {
      return 'Revisá los horarios de atención: la apertura debe ser anterior al cierre y las franjas no pueden superponerse.';
    }
    return null;
  };

  const handleCrearClienteRapido = async (): Promise<void> => {
    // Validación con feedback al usuario
    const motivo = motivoParaNoCrear();
    if (motivo) {
      setErrorCliente(motivo);
      setDuplicadoPendiente(null);
      return;
    }
    setErrorCliente('');
    setDuplicadoPendiente(null);

    // Guard de duplicados (mig 250). Se verifica ACÁ, antes de crear, para
    // poder ofrecer un botón de confirmación si sólo avisa: `createCliente`
    // vuelve a correr el mismo chequeo como última línea de defensa, así que
    // saltearlo acá no crearía nada igual si algo cambió entre medio.
    if (onVerificarDuplicado) {
      const identidad = {
        direccion: nuevoCliente.direccion ?? null,
        latitud: nuevoCliente.latitud ?? null,
        longitud: nuevoCliente.longitud ?? null,
      };
      let veredicto: VeredictoDuplicadoRPC;
      setGuardandoCliente(true);
      try {
        veredicto = await onVerificarDuplicado(identidad);
      } catch (err) {
        setGuardandoCliente(false);
        setErrorCliente(
          err instanceof Error
            ? err.message
            : 'No se pudo verificar si ya existe un cliente igual. No se guardó nada; probá de nuevo.'
        );
        return;
      }
      setGuardandoCliente(false);

      if (veredicto.bloquea) {
        setErrorCliente(mensajeDuplicado(veredicto).mensaje);
        return;
      }
      if (veredicto.avisa) {
        setErrorCliente(mensajeDuplicado(veredicto).mensaje);
        setDuplicadoPendiente({ mensaje: mensajeDuplicado(veredicto), identidad });
        return;
      }
    }

    await crearClienteRapido(false);
  };

  const handleConfirmarDuplicadoYCrear = async (): Promise<void> => {
    if (!duplicadoPendiente) return;
    const motivo = motivoParaNoCrear();
    if (motivo) {
      setErrorCliente(motivo);
      setDuplicadoPendiente(null);
      return;
    }
    await crearClienteRapido(true);
  };

  const getStockWarning = (productoId: string, cantidadEnPedido: number): StockWarning | null => {
    const producto = productos.find(p => p.id === productoId);
    if (!producto) return null;
    // Bonificaciones NO descuentan stock — solo items comprados
    const stockDisponible = producto.stock - cantidadEnPedido;
    if (stockDisponible < 0) return { tipo: 'error', mensaje: `Sin stock! Disponible: ${producto.stock}` };
    if (stockBajo(stockDisponible, producto.stock_minimo)) return { tipo: 'warning', mensaje: `Stock bajo: quedarán ${stockDisponible}` };
    return null;
  };

  // Faltantes de stock del carrito. Es la misma cuenta que `getStockWarning` ya
  // mostraba en rojo, pero ahora además BLOQUEA el confirmar: antes el cartel
  // era decorativo, el vendedor apretaba igual y el rechazo llegaba del servidor
  // con el cliente delante y el carrito entero cargado. El mínimo de venta ya se
  // comportaba así; el stock no, y eso enseñaba que "el rojo no importa".
  const violacionesStock = useMemo(() => {
    return nuevoPedido.items
      .map(item => {
        const producto = productos.find(p => p.id === item.productoId);
        if (!producto) return null;
        const disponible = Number(producto.stock) || 0;
        if (item.cantidad <= disponible) return null;
        return { productoId: item.productoId, nombre: producto.nombre, solicitado: item.cantidad, disponible };
      })
      .filter((v): v is { productoId: string; nombre: string; solicitado: number; disponible: number } => v !== null);
  }, [nuevoPedido.items, productos]);

  const calcularTotal = (): number => nuevoPedido.items.reduce((t, i) => t + (i.precioUnitario * i.cantidad), 0);

  // Confirmación de quitar promo: vive DENTRO del modal (no en el container),
  // porque ModalBase es un Radix Dialog modal y una confirmación renderizada
  // afuera queda detrás del overlay y es inalcanzable → la quita fallaba en
  // silencio. Mismo patrón que ModalEditarPedido.
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null);

  // Cerrar el alta: la X, Escape y el «atrás» del teléfono (decisión 4 del dueño, #1603) pasan por el mismo
  // camino. Pregunta «Salir sin guardar», DENTRO del modal como la de quitar una promo, si el pedido cambió
  // respecto de como se abrió el formulario, o si está la oferta de la cola en pantalla (D56: el pedido no se
  // guardó en ningún lado). Un alta recién abierta, sin tocar, cierra de una.
  const pedidoTocado = useCambiosDesdeApertura(nuevoPedido);
  // El comercio nuevo a medio cargar (el alta rápida vive en el estado local del modal, no en `nuevoPedido`):
  // con algo tipeado cuenta como pedido tocado (N1 de la revisión de C7).
  const clienteNuevoTocado = mostrarNuevoCliente && (
    Object.values(nuevoCliente).some(v => v !== '' && v != null)
    || franjasAtencion.some(f => f.apertura !== '' || f.cierre !== '')
    || diasAtencion !== null
    || zonaElegida !== ''
  );
  const salida = useSalirSinGuardar({
    // Con el guardado en vuelo no se cierra ni se pregunta «no se guardó»: va a entrar (N3).
    bloqueado: guardando,
    hayCambios: pedidoTocado || clienteNuevoTocado || Boolean(onGuardarEnCola),
    onClose,
    textos: {
      mensaje: 'El pedido no se guardó. ¿Salir igual?',
      textoCancelar: 'Seguir con el pedido',
    },
  });
  const cerrarAlta = salida.pedirCierre;

  // Promos quitadas a mano → se excluyen de la resolución (display y submit).
  const promosEliminadasSet = useMemo(
    () => new Set((promosEliminadas ?? []).map(p => p.promoId)),
    [promosEliminadas],
  );

  // Precios mayoristas, promociones y cantidades mínimas
  // Las tres capas de precio (promo → mayorista → descuento del cliente) las
  // resuelve `orquestarPrecios` adentro del hook, con la misma función que usa
  // el bot de Telegram: así el total que ve el preventista acá y el que ve por
  // Telegram para el mismo pedido son el mismo número.
  // #1152: las promos de la fecha del pedido topada a hoy (la misma que usa el
  // container, que es el que guarda). Para hoy da undefined: el cache de hoy.
  const fechaRefPromo = fechaReferenciaPromo(nuevoPedido.fecha);
  // #1194: la sugerencia de combos. Se ofrece sólo lo que se puede agregar:
  // producto mostrable según `mostrar_sin_stock` y con stock para el total que
  // queda en el carrito (el mínimo de venta lo agrega el hook). Descartar una
  // sugerencia vale para este pedido.
  const [combosDescartados, setCombosDescartados] = useState<ReadonlySet<string>>(() => new Set());
  const opcionesSugerencia = useMemo(() => {
    const porId = new Map(productos.map(p => [String(p.id), p]));
    return {
      precioDe: (pid: string) => Number(porId.get(pid)?.precio ?? 0),
      puedeAgregar: (pid: string, _agregar: number, total: number) => {
        const p = porId.get(pid);
        // #1774: no sugerir lo que dejaría el carrito trabado por la venta de a N (salvo VB y admin).
        const paso = esVB || isAdmin ? null : p?.venta_de_a;
        return !!p && esProductoMostrable(p, { mostrarSinStock }) && Number(p.stock) >= total
          && !(paso && paso > 1 && total % paso !== 0);
      },
      descartados: combosDescartados,
    };
  }, [productos, mostrarSinStock, combosDescartados, esVB, isAdmin]);
  const { preciosResueltos, faltantes, faltantesBonificacion, promoResolucion, bonificacionesBase, promoMap, totalOriginal, moqMap, minimosProducto, violacionesMOQ: violacionesMOQCrudas, hayDescuentoTotal, combosAplicados, lineasConCombos, totalConCombos, sugerenciasCombos, datosPrecio, reintentarDatosPrecio } = usePromocionPedido(
    nuevoPedido.items,
    fechaRefPromo,
    regalosOverride,
    promosEliminadasSet,
    { cliente: clienteSeleccionado, productos },
    // #1191: los mismos combos que arma el container al guardar. Un vale
    // blanco no lleva combos.
    { habilitados: !esVB, sugerencias: esVB ? undefined : opcionesSugerencia, promosFallanConDato: false },
  );
  const agregarSugerencia = (s: SugerenciaCombo) => {
    for (const a of s.agregar) {
      const enCarrito = nuevoPedido.items.find(i => String(i.productoId) === a.productoId && !i.precioOverride);
      if (enCarrito) onActualizarCantidad(enCarrito.productoId, enCarrito.cantidad + a.cantidad);
      else onAgregarItem(a.productoId, a.cantidad);
    }
  };
  // #1191: por producto, la parte que va en cada combo y el precio de la que
  // queda suelta (con un combo excluyente puede no ser el de la escala).
  const hayCombos = !esVB && combosAplicados.length > 0;
  const combosPorProducto = useMemo(() => {
    const map = new Map<string, { combos: typeof lineasConCombos; sueltaPrecio?: number; subtotal: number }>();
    if (!hayCombos) return map;
    for (const l of lineasConCombos) {
      if (l.esBonificacion) continue;
      const pid = String(l.productoId);
      const actual = map.get(pid) ?? { combos: [], subtotal: 0 };
      if (l.comboId) actual.combos.push(l);
      else actual.sueltaPrecio = l.precioUnitario;
      actual.subtotal += l.precioUnitario * l.cantidad;
      map.set(pid, actual);
    }
    return map;
  }, [hayCombos, lineasConCombos]);
  // FRV-1 (#1559): no se confirma con lo que arma el precio sin cargar o caído (promos,
  // escalas, mínimos, combos). La cuenta no falla: sale a precio de lista, y el server lo
  // acepta porque el techo es la lista de hoy. Con fecha atrasada las promos de ese día son
  // otro queryKey y se esperan igual (el container usa el mismo key, así que guarda lo que
  // se ve). Un error de refetch con las promos de hace unos minutos en memoria NO bloquea
  // (decisión del dueño): sólo la falta de dato. Sin señal se puede encolar: ahí no se
  // bloquea; el pedido viaja con el precio que calculó el teléfono y el server sólo valida
  // piso y techo.
  // Un vale blanco se precia a costo en el server y no usa nada de esto.
  const opcionesMotivoDatos = { bloqueaSinSenal: false };
  const motivoDatosPrecio = !esVB && nuevoPedido.items.length > 0 ? motivoDatosDePrecio(datosPrecio, opcionesMotivoDatos) : null;
  const sePuedeReintentarDatosPrecio = !esVB && sePuedeReintentarDatos(datosPrecio, opcionesMotivoDatos);

  // Un VB no tiene mínimo de venta por producto (N6): no hay violación que mostrar.
  const violacionesMOQ = esVB ? [] : violacionesMOQCrudas;
  // Venta de a N (#1774): el + y el − van de a N para todos; la regla (múltiplo del paso) no rige
  // para el vale blanco ni para el admin (D2), igual que en el server.
  const pasos = useMemo(() => pasosDeProductos(productos), [productos]);
  const pasoExento = esVB || !!isAdmin;
  const violacionesPaso = useMemo(
    () => (pasoExento ? [] : validarPasoPedido(nuevoPedido.items, pasos)),
    [pasoExento, nuevoPedido.items, pasos],
  );

  // Bonificaciones agrupadas por promo: un regalo repartido en sabores llega
  // como N líneas de la misma promo y se muestra en un solo bloque. `total` es
  // la bonificación que da la promo (la que tiene que sumar el reparto) y
  // `productoDefaultId`, el regalo que la promo da sin override.
  const gruposBonif = useMemo(() => {
    const grupos: GrupoBonificacion[] = [];
    // Un VB no lleva promociones ni regalos: ni se muestran ni se mandan.
    if (esVB) return grupos;
    const porPromo = new Map<string, GrupoBonificacion>();
    for (const b of promoResolucion.bonificaciones) {
      const promoId = b.promoId ? String(b.promoId) : undefined;
      let grupo = promoId ? porPromo.get(promoId) : undefined;
      if (!grupo) {
        const base = promoId ? bonificacionesBase?.find(x => String(x.promoId) === promoId) : undefined;
        grupo = {
          key: promoId ? `bonif-promo-${promoId}` : `bonif-prod-${b.productoId}`,
          promoId,
          promoNombre: b.promoNombre,
          lineas: [],
          // -1 = sin base: se completa abajo con la suma de las líneas.
          total: base ? base.cantidadBonificacion : -1,
          productoDefaultId: String(base?.productoId ?? b.productoId),
        };
        grupos.push(grupo);
        if (promoId) porPromo.set(promoId, grupo);
      }
      grupo.lineas.push(b);
    }
    // Sin base (el hook no la dio): el total es la suma de las líneas, que con
    // un reparto aplicado da la bonificación por construcción.
    for (const g of grupos) {
      if (g.total < 0) g.total = g.lineas.reduce((acc, l) => acc + l.cantidadBonificacion, 0);
    }
    return grupos;
  }, [promoResolucion.bonificaciones, bonificacionesBase, esVB]);

  // #1283: el preventista ve el cupo acá, no recién en el rechazo del server.
  const { data: cuposPromo } = usePromoCuposQuery();
  // promos-B1 (F4): la barra de cada sabor y de qué contenedor descuenta, como el server.
  const { data: acumuladoresPorPromo } = usePromoAcumuladoresMapQuery();
  const avisosCupo = useMemo(
    () => avisosDeCupo(cuposPromo, gruposBonif.map(g => ({
      promocionId: g.promoId,
      promoNombre: g.promoNombre,
      cantidad: g.total,
    }))),
    [cuposPromo, gruposBonif],
  );

  // Las filas del regalo de una promo: el override que eligió el admin (con
  // los borradores incluidos) o, si no eligió nada, lo que da la promo.
  const partesDeGrupo = (grupo: GrupoBonificacion): ParteReparto[] => {
    const override = grupo.promoId ? regalosOverride?.[grupo.promoId] : undefined;
    if (override && override.partes.length > 0) {
      return override.partes.map(p => ({ productoId: String(p.productoId ?? ''), cantidad: Number(p.cantidad) || 0 }));
    }
    return grupo.lineas.map(l => ({ productoId: String(l.productoId), cantidad: l.cantidadBonificacion }));
  };

  // Productos que se pueden elegir como regalo de una promo (#950, solución
  // provisoria): los operativos de la MISMA categoría (y subcategoría, si el
  // regalo original la tiene) que el `producto_regalo_id` de la promo. El
  // contenedor de la promo descuenta con el factor del empaque del regalo
  // original (fardo x6 de Manaos 3L): un sustituto de otra presentación (500cc
  // x12, papas) descontaría mal el stock. Sin la promo en el mapa, el original
  // es el regalo que da hoy (`productoDefaultId`).
  const opcionesRegaloDePromo = (grupo: GrupoBonificacion): ProductoDB[] => {
    let originalId = grupo.productoDefaultId;
    if (promoMap && grupo.promoId) {
      for (const promos of promoMap.values()) {
        const promo = promos.find(pr => String(pr.id) === grupo.promoId);
        if (promo?.productoRegaloId) { originalId = String(promo.productoRegaloId); break; }
      }
    }
    const original = productos.find(p => String(p.id) === String(originalId));
    if (!original) return productosRegaloOpciones.filter(p => String(p.id) === String(grupo.productoDefaultId));
    return filtrarRegalosCompatibles(original, productosRegaloOpciones);
  };

  // Repartos del regalo que no cierran (suma distinta de la bonificación, fila
  // sin producto, cantidad no entera, sabor repetido): bloquean el confirmar.
  // `orquestarPrecios` no aplica un reparto así y mandaría el regalo default.
  const repartosRegaloInvalidos = gruposBonif.flatMap(grupo => {
    if (!isAdmin || !onCambiarRegaloCreacion || !grupo.promoId) return [];
    const partes = partesDeGrupo(grupo);
    if (partes.length < 2) return [];
    const v = validarRepartoRegalo(partes, grupo.total, grupo.productoDefaultId);
    return v.ok ? [] : [{ promoNombre: grupo.promoNombre, errores: v.errores }];
  });

  // promos-B1 (tanda 6 bis de #1603): un sabor elegido como regalo cuya barra no es la del
  // contenedor de la promo necesita su bulto (el server lo rechaza, también al admin, y un
  // pedido encolado fallaría al sincronizar). Bloquea el confirmar, con el texto del server.
  const promoDeGrupo = (grupo: GrupoBonificacion) => {
    if (!promoMap || !grupo.promoId) return undefined;
    for (const promos of promoMap.values()) {
      const promo = promos.find(pr => String(pr.id) === grupo.promoId);
      if (promo) return promo;
    }
    return undefined;
  };
  const regalosSinBultoDeGrupo = (grupo: GrupoBonificacion): string[] => {
    const promo = promoDeGrupo(grupo);
    if (!promo) return [];
    return partesDeGrupo(grupo).flatMap(parte => {
      const prod = productos.find(p => String(p.id) === String(parte.productoId));
      return prod && regaloSinBulto({
        promo, producto: prod,
        acumuladores: acumuladoresPorPromo ? (acumuladoresPorPromo.get(String(promo.id)) ?? []) : undefined,
        productoPorId: id => productos.find(p => String(p.id) === id),
      }) ? [textoRegaloSinBulto(prod.nombre)] : [];
    });
  };
  const regalosSinBulto = gruposBonif.flatMap(regalosSinBultoDeGrupo);

  const totalItemsCarrito = nuevoPedido.items.reduce((t, i) => t + i.cantidad, 0);
  // #1191: con combos, el total es el de las líneas partidas (el que se guarda).
  const totalParaMostrar = hayDescuentoTotal || hayCombos ? totalConCombos : calcularTotal();
  const hayItems = nuevoPedido.items.length > 0;

  // Compra mínima de la sucursal (migs 204/205). La base la rechaza igual, pero
  // el rechazo del servidor llega con el cliente adelante y el carrito entero
  // cargado — y si el pedido se cargó sin señal, llega horas después. Se bloquea
  // acá por lo mismo que se bloquea el MOQ, y sobre el total que realmente se
  // persiste (el que ya tiene descuentos y promos aplicados).
  // Un VB no tiene compra mínima (N6).
  const reglaMinimo = reglaMinimoDe(politicas);
  // #1656 (D4a): las marcas del cliente y, sólo para el admin, la excepción de esta venta.
  // Lo que se muestra es lo que decide el server (`crear_pedido_completo`).
  const excepciones = excepcionesDelPedido({
    cliente: clienteSeleccionado,
    excepcionVenta: {
      minimo: nuevoPedido.excepcionMinimo,
      envio: nuevoPedido.excepcionEnvio,
      motivo: nuevoPedido.excepcionMotivo,
    },
    esAdmin: !!isAdmin,
    esVB,
  });
  const motivoExcepcionFalta = faltaMotivoExcepcion(excepciones, nuevoPedido.excepcionMotivo);
  const avisoMarcasCliente = !esVB ? avisoMarcasDelCliente(clienteSeleccionado) : null;
  const motivoMinimo = hayItems && !esVB
    ? motivoRechazoMinimoConExcepcion(totalParaMostrar, reglaMinimo, excepciones)
    : null;
  // Cargo de envío (mig 389, #1220): no bloquea. El servidor lo decide y lo suma
  // al guardar sobre la suma de las líneas (lo que se manda sigue siendo `total`
  // sin el cargo); acá se muestra para que nadie lo descubra después.
  const cargoEnvio = hayItems && !esVB && !motivoMinimo
    ? cargoEnvioConExcepcion(totalParaMostrar, reglaMinimo, excepciones)
    : 0;
  const faltaParaEnvioGratis = cargoEnvio > 0 ? faltanteParaEnvioGratis(totalParaMostrar, reglaMinimo) : null;
  const avisoCargoEnvio = cargoEnvio > 0
    ? `Este pedido paga ${formatPrecio(cargoEnvio)} de envío.`
      + (faltaParaEnvioGratis ? ` Con ${formatPrecio(faltaParaEnvioGratis)} más no se cobra.` : '')
    : null;
  const totalConEnvio = totalParaMostrar + cargoEnvio;
  // #1503: lo que la boleta absorbe del saldo a favor y lo que queda por cobrar.
  // Es la estimación con el saldo de hoy: lo aplicado de verdad lo decide el
  // servidor, y lo dice el aviso del alta. #1509: el container registra el
  // cobro con este mismo número (`saldoMostradoAlta`), y sin conexión es 0:
  // ahí el alta queda pendiente de cobro y el saldo del caché puede ser viejo.
  const saldoAbsorbido = saldoMostradoAlta({
    saldoCuenta: clienteSeleccionado?.saldo_cuenta,
    totalConEnvio,
    puedeVerDeuda,
    esVB,
    isOffline,
  });
  const aCobrarAlta = Math.max(0, totalConEnvio - saldoAbsorbido);

  // VB sólo para un cliente habilitado. El select tolera un valor que no está
  // en la lista (ver `opcionesTipoFactura`): muestra lo que el estado dice.
  const valorTipoFactura = nuevoPedido.tipoFactura || 'ZZ';
  const tipoFacturaToggle = (
    <label className="flex items-center gap-1.5">
      <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Factura</span>
      <select
        value={valorTipoFactura}
        onChange={(e) => onTipoFacturaChange?.(e.target.value as TipoComprobanteVenta)}
        className="px-2 py-1 text-sm font-medium border rounded bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white"
        aria-label="Tipo de factura"
      >
        {opcionesTipoFactura(valorTipoFactura, clienteHabilitado).map(o => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );

  // El cuerpo es UNO solo para los dos envoltorios (ver `enSheet`). Lo único
  // que cambia es cómo se reparte el alto: en escritorio el catálogo se topea
  // en 65vh dentro del max-h-[90vh] del diálogo, como siempre; en el sheet el
  // cuerpo es una columna que llena el alto fijo del sheet, el catálogo se
  // estira y la barra de Confirmar queda clavada abajo (footer sticky de
  // verdad, también con el teclado abierto: ver BottomSheet).
  const cuerpo = (
      <GeolocationGate enabled={!!isPreventista} onCancel={onClose}>
      {/* `overflow-clip` además de `hidden`: el cajón del carrito espera abajo, y con `hidden`
          traer un campo a la vista puede correr este envoltorio y sacar «Confirmar». */}
      <div className={enSheet ? 'relative overflow-hidden overflow-clip flex flex-1 min-h-0 flex-col' : 'relative overflow-hidden overflow-clip'}>
        <div className={enSheet ? 'flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4' : 'max-h-[65vh] overflow-y-auto overscroll-contain p-4 space-y-4'}>
          {/* Seccion Cliente */}
          <div>
            <div className="flex justify-between items-center mb-1">
              <label className="block text-sm font-medium dark:text-gray-200">Cliente *</label>
              {(isAdmin || isPreventista || isEncargado) && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => { setMostrarNuevoCliente(!mostrarNuevoCliente); setErrorCliente(''); setDuplicadoPendiente(null); setGpsError(null); setGpsAccuracy(null); }}
                  className="text-blue-600 dark:text-blue-400"
                >
                  {mostrarNuevoCliente ? 'Cancelar' : '+ Nuevo'}
                </Button>
              )}
            </div>

            {mostrarNuevoCliente ? (
              <div className="border rounded-lg p-3 space-y-3 bg-blue-50 dark:bg-gray-700 dark:border-gray-600">
                <input type="text" value={nuevoCliente.nombreFantasia} onChange={e => setNuevoCliente(prev => ({ ...prev, nombreFantasia: e.target.value }))} className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-800 dark:border-gray-600 dark:text-white" placeholder="Nombre fantasia *" />
                <input type="text" value={nuevoCliente.nombre} onChange={e => setNuevoCliente(prev => ({ ...prev, nombre: e.target.value }))} className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-800 dark:border-gray-600 dark:text-white" placeholder="Nombre completo *" />
                <input type="tel" inputMode="tel" aria-label="Teléfono" value={nuevoCliente.telefono} onChange={e => setNuevoCliente(prev => ({ ...prev, telefono: e.target.value }))} className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-800 dark:border-gray-600 dark:text-white" placeholder="Teléfono (opcional)" />
                <AddressAutocomplete
                  value={nuevoCliente.direccion}
                  onChange={(val: string) => setNuevoCliente(prev => ({ ...prev, direccion: val }))}
                  onSelect={(result) => {
                    setNuevoCliente(prev => ({ ...prev, direccion: result.direccion, latitud: result.latitud, longitud: result.longitud }));
                    // Direccion elegida del autocomplete: las coords ya no son del GPS.
                    setGpsAccuracy(null);
                    setGpsError(null);
                  }}
                  placeholder="Buscar dirección... *"
                />
                {/* Boton "Usar mi ubicacion actual": complementa el autocomplete cuando
                    la direccion no se encuentra o devuelve coords de otra localidad.
                    Para preventistas, es el flujo mas comun (estan parados en el local). */}
                <div>
                  <Button
                    type="button"
                    onClick={handleCapturarGps}
                    disabled={gpsCapturando}
                    loading={gpsCapturando}
                    variant="ghost"
                    size="md"
                    className="w-full sm:w-auto border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                    aria-label="Usar mi ubicación actual para fijar las coordenadas del cliente"
                  >
                    {!gpsCapturando && <LocateFixed className="w-4 h-4" />}
                    {gpsCapturando ? 'Obteniendo ubicación…' : 'Usar mi ubicación actual'}
                  </Button>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Útil si estás parado en el local del cliente.
                  </p>
                </div>

                {gpsError && (
                  <div className="flex items-start gap-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-3 py-2 rounded-lg">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>{gpsError}</span>
                  </div>
                )}

                {nuevoCliente.latitud != null && nuevoCliente.longitud != null && (
                  <div className="flex flex-wrap items-center gap-2 text-xs px-3 py-2 rounded-lg bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300">
                    <MapPin className="w-4 h-4" />
                    {gpsAccuracy != null ? (
                      <>
                        <span className="tabular-nums">
                          {nuevoCliente.latitud.toFixed(6)}, {nuevoCliente.longitud.toFixed(6)}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[10px] font-semibold "
                          title="Coordenadas capturadas con GPS del dispositivo"
                        >
                          GPS
                        </span>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-medium ${
                            gpsAccuracy > 50
                              ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300'
                              : 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                          }`}
                        >
                          ±{Math.round(gpsAccuracy)} m
                        </span>
                        {gpsAccuracy > 50 && (
                          <span className="text-amber-700 dark:text-amber-400 text-[11px]">
                            Precisión baja — afiná posición si podés.
                          </span>
                        )}
                      </>
                    ) : (
                      <span>Ubicación guardada</span>
                    )}
                  </div>
                )}
                {/* Va después de la dirección y el GPS: la zona que se propone sale de ahí. */}
                {zonasAlta.length > 0 && (
                  <div>
                    <label htmlFor="alta-rapida-zona" className="block text-sm font-medium mb-1 dark:text-gray-200">Zona *</label>
                    <select
                      id="alta-rapida-zona"
                      aria-label="Zona del cliente nuevo"
                      aria-invalid={faltaZona && errorCliente ? 'true' : undefined}
                      value={zonaDelAlta}
                      onChange={e => setZonaElegida(e.target.value)}
                      className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-800 dark:text-white ${faltaZona && errorCliente ? 'border-red-500 dark:border-red-500' : 'dark:border-gray-600'}`}
                    >
                      {!zonaDelAlta && <option value="">Elegí una de tus zonas…</option>}
                      {zonasAlta.map(z => <option key={z.id} value={String(z.id)}>{z.nombre}</option>)}
                    </select>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      {zonasAlta.length === 1 ? 'Tu zona.' : 'Sólo tus zonas. Se propone la más cercana a la ubicación.'}
                    </p>
                  </div>
                )}
                <FranjasHorariasEditor franjas={franjasAtencion} onChange={setFranjasAtencion} />
                <DiasAtencionSelector valor={diasAtencion} onChange={setDiasAtencion} />
                {errorCliente && (
                  <p className="text-sm text-red-600 bg-red-50 dark:bg-red-900/20 dark:text-red-400 px-3 py-2 rounded-lg">{errorCliente}</p>
                )}
                {duplicadoPendiente && (
                  <button
                    type="button"
                    onClick={() => { void handleConfirmarDuplicadoYCrear(); }}
                    disabled={guardandoCliente}
                    className="w-full py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:bg-amber-400"
                  >
                    {guardandoCliente ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : 'Sí, es otro comercio: crear igual'}
                  </button>
                )}
                <Button onClick={handleCrearClienteRapido} disabled={guardandoCliente} variant="primary" size="md" className="w-full">
                  {guardandoCliente ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : 'Crear y seleccionar'}
                </Button>
              </div>
            ) : clienteSeleccionado ? (
              <div className="p-3 bg-blue-50 border border-blue-200 dark:bg-blue-900/30 dark:border-blue-700 rounded-lg flex justify-between items-center">
                <div><p className="font-medium dark:text-white">{clienteSeleccionado.nombre_fantasia}</p><p className="text-sm text-gray-600 dark:text-gray-300">{clienteSeleccionado.direccion}</p></div>
                <Button
                  variant="ghost"
                  size="iconSm"
                  onClick={() => onClienteChange('')}
                  aria-label="Quitar cliente"
                  className="text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30"
                >
                  <X className="w-5 h-5" />
                </Button>
              </div>
            ) : null}
            {/* Siempre montado: abrir «+ Nuevo» y cancelar no borra lo que se había escrito. */}
            <BuscadorClientePedido
              clientes={clientes}
              onElegir={onClienteChange}
              oculto={mostrarNuevoCliente || !!clienteSeleccionado}
            />

            {/* Deuda previa del cliente elegido. Se muestra acá, en el momento
                en que se lo elige, que es cuando todavía se puede hablar del
                tema con el cliente adelante. Sólo avisa. */}
            {avisoDeuda && (
              <div
                role="status"
                className="mt-3 p-3 rounded-lg border bg-rose-50 border-rose-300 text-sm text-rose-900 dark:bg-rose-900/30 dark:border-rose-700 dark:text-rose-200 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                <span>{avisoDeuda.detalle}</span>
              </div>
            )}
            {avisoSaldoFavor && (
              <div
                role="status"
                className="mt-3 p-3 rounded-lg border bg-emerald-50 border-emerald-300 text-sm text-emerald-900 dark:bg-emerald-900/30 dark:border-emerald-700 dark:text-emerald-200 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                <span>{avisoSaldoFavor}</span>
              </div>
            )}

            {/* Horario faltante del cliente ya seleccionado. Va DENTRO del
                ModalBase (no como modal hermano): un Radix Dialog deja
                cualquier overlay hermano detrás y sería inalcanzable.
                `key` por cliente: al cambiar de cliente el editor se reinicia
                solo, sin efecto de sincronización. */}
            {faltaHorarioCliente && clienteSeleccionado && (
              <div className="mt-3">
                <BloqueHorarioRequerido
                  key={clienteSeleccionado.id}
                  nombreCliente={clienteSeleccionado.nombre_fantasia || clienteSeleccionado.razon_social || 'este cliente'}
                  horarioActual={clienteSeleccionado.horarios_atencion}
                  diasActuales={clienteSeleccionado.dias_atencion}
                  onGuardar={patch => onGuardarHorarioCliente!(String(clienteSeleccionado.id), patch)}
                />
              </div>
            )}
          </div>

          {/* Fechas - pedido y entrega programada */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
                <Calendar className="w-4 h-4" />
                Fecha del pedido
              </label>
              <input
                type="date"
                value={nuevoPedido.fecha || fechaLocalISO()}
                onChange={e => onFechaChange && onFechaChange(e.target.value)}
                min={pisoFecha}
                max={fechaLocalISO()}
                className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
              />
              {fechaFueraDeRango?.tipo === 'futura' ? (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  La fecha del pedido no puede ser posterior a hoy. Si se entrega más adelante, elegí la fecha de entrega.
                </p>
              ) : fechaFueraDeRango?.tipo === 'anterior' ? (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {mensajeFechaAnteriorAlPiso(fechaFueraDeRango.piso, fechaFueraDeRango.dias)}
                </p>
              ) : nuevoPedido.fecha && nuevoPedido.fecha !== fechaLocalISO() && (
                <p className="mt-1 text-xs text-amber-600">Fecha distinta a hoy</p>
              )}
            </div>
            {esVB ? (
              <div>
                <p className="text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
                  <Truck className="w-4 h-4" />
                  Entrega
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  Un vale blanco nace entregado en la fecha del pedido: no va en hoja de ruta.
                </p>
              </div>
            ) : (
            <div>
              <label className="text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
                <Truck className="w-4 h-4" />
                Fecha de entrega
              </label>
              <input
                type="date"
                value={nuevoPedido.fechaEntregaProgramada || (() => {
                  const base = nuevoPedido.fecha || fechaLocalISO();
                  const d = new Date(base + 'T12:00:00');
                  d.setDate(d.getDate() + 1);
                  return fechaLocalISO(d);
                })()}
                onChange={e => onFechaEntregaProgramadaChange && onFechaEntregaProgramadaChange(e.target.value)}
                min={nuevoPedido.fecha || fechaLocalISO()}
                // 1559-b6 (D21): hasta 60 días adelante, como el server.
                max={techoFechaEntregaProgramada()}
                className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
              />
            </div>
            )}
          </div>

          {/* Vale blanco: la leyenda va arriba del catálogo, a la vista mientras se carga. */}
          {esVB && (
            <div role="status" className="p-3 bg-violet-50 border border-violet-300 rounded-lg text-sm text-violet-900 dark:bg-violet-900/30 dark:border-violet-700 dark:text-violet-200">
              {LEYENDA_VB_ALTA}. Consumo interno: sin forma de pago, sin promociones ni mínimos.
            </div>
          )}
          {vbNoHabilitado && (
            <div role="alert" className="p-3 bg-rose-50 border border-rose-300 rounded-lg text-sm text-rose-900 dark:bg-rose-900/30 dark:border-rose-700 dark:text-rose-200">
              <strong>No se puede confirmar:</strong> {MENSAJE_CLIENTE_NO_HABILITADO_VB}
            </div>
          )}

          {/* Seccion Productos con filtro por categoria */}
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">Agregar Productos</label>

            <div className="relative w-full">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5 pointer-events-none" />
              {/* data-alinear-arriba: con el teclado abierto el sheet lo sube para que se vean resultados. */}
              <input ref={buscadorProductoRef} data-alinear-arriba type="text" value={busquedaProducto} onChange={e => setBusquedaProducto(e.target.value)} autoComplete="off" className={`block w-full pl-10 ${busquedaProducto ? 'pr-11' : 'pr-3'} py-3 min-h-11 text-base border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none`} placeholder="Buscar producto por nombre o código..." />
              {busquedaProducto && (
                <button
                  type="button"
                  // Sin esto el toque saca el foco del campo y el teclado se cierra y vuelve a abrir.
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => { setBusquedaProducto(''); buscadorProductoRef.current?.focus(); }}
                  aria-label="Limpiar la búsqueda de productos"
                  className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-300 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Filtros de categoria: carrusel horizontal con flechas */}
            {categorias.length > 0 && (
              <div className="relative mt-2">
                <button
                  type="button"
                  onClick={() => categoriasScrollRef.current?.scrollBy({ left: -160, behavior: 'smooth' })}
                  className="absolute left-0 top-1/2 -translate-y-1/2 z-10 bg-white/95 dark:bg-gray-800 rounded-full p-1 shadow-md border dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
                  aria-label="Anterior categoría"
                >
                  <ChevronLeft className="w-4 h-4 text-gray-600 dark:text-gray-300" />
                </button>
                <div
                  ref={categoriasScrollRef}
                  className="flex gap-1.5 overflow-x-auto scroll-smooth px-8 py-1 scrollbar-hide"
                >
                  <button
                    onClick={() => setCategoriaSeleccionada('')}
                    className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                      categoriaSeleccionada === ''
                        ? 'bg-blue-600 text-white'
                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300'
                    }`}
                  >
                    Todos
                  </button>
                  {categorias.map((cat) => {
                    const catValue = typeof cat === 'string' ? cat : cat.nombre;
                    const catKey = typeof cat === 'string' ? cat : cat.id;
                    return (
                      <button
                        key={catKey}
                        onClick={() => setCategoriaSeleccionada(catValue)}
                        className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                          categoriaSeleccionada === catValue
                            ? 'bg-blue-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300'
                        }`}
                      >
                        {catValue}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => categoriasScrollRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
                  className="absolute right-0 top-1/2 -translate-y-1/2 z-10 bg-white/95 dark:bg-gray-800 rounded-full p-1 shadow-md border dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
                  aria-label="Siguiente categoría"
                >
                  <ChevronRight className="w-4 h-4 text-gray-600 dark:text-gray-300" />
                </button>
              </div>
            )}
          </div>

          {/* El nombre del botón enfocado no se vuelve a leer al cambiar: la cantidad va aparte.
              Siempre montado: una región viva que nace con el texto puesto no se anuncia. */}
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            {(() => {
              const cantidad = nuevoPedido.items.reduce((t, i) => (i.productoId === ultimoAgregado ? t + i.cantidad : t), 0);
              const nombre = cantidad > 0 ? productos.find(p => p.id === ultimoAgregado)?.nombre : undefined;
              return nombre ? `${nombre}: ${cantidad} en el pedido` : '';
            })()}
          </p>

          {/* Lista de productos disponibles - altura adaptativa */}
          <div className="border dark:border-gray-600 rounded-lg max-h-[40vh] sm:max-h-64 overflow-y-auto">
            {productosFiltrados.length === 0 ? (
              <p className="p-4 text-center text-gray-500 dark:text-gray-400">No se encontraron productos</p>
            ) : (
              productosFiltrados.map(p => {
                // Del catálogo completo, NO de `moqMap`: ese sólo cubre lo que
                // ya está en el carrito, así que un producto todavía no
                // agregado daba undefined — entraba con cantidad 1 violando su
                // propio mínimo y sin mostrar el badge "Min: N".
                const moq = esVB ? null : obtenerMOQ(String(p.id), minimosProducto)
                const paso = pasos.get(String(p.id));
                const enElPedido = nuevoPedido.items.reduce((t, i) => (i.productoId === p.id ? t + i.cantidad : t), 0);
                const yaAgregado = nuevoPedido.items.some(i => i.productoId === p.id);
                // Sin precio de venta cargado no se puede vender (el backend lo
                // rechaza, mig 139). Se muestra igual —deshabilitado y con el
                // motivo— para que el preventista sepa que el producto existe y
                // pueda pedir que le carguen el precio.
                // En un vale blanco el precio de lista no importa (va a costo).
                const sinPrecio = !esVB && !tienePrecioDeVenta(p);
                // Agotado: mismo tratamiento que "sin precio". Se ve, se sabe
                // por qué, y no se puede agregar.
                const sinStock = !sinPrecio && !(Number(p.stock) > 0);
                const noDisponible = sinPrecio || sinStock;
                return (
                  // Botón nativo (#853): Tab llega, Enter y Espacio agregan, y el
                  // nombre accesible sale del contenido (incluye el del producto).
                  // Adentro no hay otros controles, así que puede contenerlo todo;
                  // por eso los bloques de abajo son `span block` y no `div`/`p`
                  // (un botón sólo admite contenido en línea). Agotado o sin
                  // precio: sigue en el orden de Tab con `aria-disabled` —no
                  // `disabled`— para que el lector de pantalla pueda decir por
                  // qué no se puede agregar, y sin `onClick`: Enter no hace nada.
                  <button
                    type="button"
                    key={p.id}
                    className={`w-full text-left flex justify-between items-center px-3 py-2.5 border-b dark:border-gray-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${
                      noDisponible
                        ? 'opacity-60 cursor-not-allowed bg-stone-50 dark:bg-gray-900/40'
                        : yaAgregado
                          ? 'bg-blue-50 dark:bg-blue-900/20 cursor-pointer'
                          : 'hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer'
                    }`}
                    onClick={noDisponible ? undefined : () => { setUltimoAgregado(p.id); onAgregarItem(p.id, cantidadInicialDeA(moq, paso)); }}
                    aria-disabled={noDisponible}
                    title={
                      sinPrecio
                        ? 'Pendiente de carga de precio de venta: no se puede vender'
                        : sinStock
                          ? 'Sin stock disponible: no se puede vender'
                          : undefined
                    }
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-sm dark:text-white truncate">{p.nombre}</span>
                      <span className="block text-xs text-gray-500 dark:text-gray-400">
                        <span className={vencidas.has(String(p.id)) ? 'font-medium text-amber-700 dark:text-amber-300' : undefined}>{textoStock(p.stock, vencidas.get(String(p.id)))}</span>
                        {p.categoria && <span className="ml-1.5 px-1.5 py-0.5 bg-gray-100 dark:bg-gray-600 dark:text-gray-200 rounded text-xs">{p.categoria}</span>}
                        {moq && moq > 1 && <span className="ml-1.5 px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded text-xs font-medium">Min: {moq}</span>}
                        {paso && <span className="ml-1.5 px-1.5 py-0.5 bg-sky-100 text-sky-700 rounded text-xs font-medium">De a {paso}</span>}
                      </span>
                    </span>
                    <span className="text-right ml-3 shrink-0">
                      {sinPrecio ? (
                        <>
                          <span className="block font-semibold text-xs text-rose-600 dark:text-rose-400">Sin precio</span>
                          <span className="text-xs text-stone-600 dark:text-gray-400">No disponible</span>
                        </>
                      ) : sinStock ? (
                        <>
                          <span className="block font-semibold text-xs text-rose-600 dark:text-rose-400">Sin stock</span>
                          <span className="text-xs text-stone-600 dark:text-gray-400">No disponible</span>
                        </>
                      ) : (
                        <>
                          {!esVB && <span className="block font-semibold text-sm text-blue-600 dark:text-blue-400">{formatPrecio(p.precio)}</span>}
                          <span className={`text-xs text-blue-500 dark:text-blue-300 ${yaAgregado ? 'font-semibold' : ''}`}>{yaAgregado ? `${enElPedido} en el pedido` : '+ Agregar'}</span>
                        </>
                      )}
                    </span>
                  </button>
                )
              })
            )}
          </div>

          </div>

          {/* Drawer overlay: cubre el área del modal con slide-up */}
          {/* N4: el aviso de los campos en rojo abre el carrito para llevar al primero. */}
          <AbrirSeccionContext.Provider value={abrirCarrito}>
          <div
            id="carrito-drawer"
            className={`absolute inset-0 z-20 bg-white dark:bg-gray-800 flex flex-col transition-transform duration-300 ease-out ${
              carritoAbierto ? 'translate-y-0' : 'translate-y-full pointer-events-none'
            }`}
            aria-hidden={!carritoAbierto}
          >
            <div ref={carritoScrollRef} className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4 min-h-0">
              {/* Deuda previa del cliente (avisa, NO bloquea). Va primero: es lo
                  único de este bloque que no impide confirmar, y repetirlo acá
                  es para que no se pierda si el carrito se armó largo. */}
              {avisoDeuda && (
                <div role="status" className="p-3 bg-rose-50 border border-rose-300 rounded-lg text-sm text-rose-900 dark:bg-rose-900/30 dark:border-rose-700 dark:text-rose-200">
                  {avisoDeuda.detalle}
                </div>
              )}
              {avisoSaldoFavor && (
                <div role="status" className="p-3 bg-emerald-50 border border-emerald-300 rounded-lg text-sm text-emerald-900 dark:bg-emerald-900/30 dark:border-emerald-700 dark:text-emerald-200">
                  {avisoSaldoFavor}
                </div>
              )}

              {/* Reparto del regalo que no cierra (bloquea confirmar) */}
              {repartosRegaloInvalidos.length > 0 && (
                <div role="alert" className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-200">
                  <strong>No se puede confirmar:</strong> el reparto del regalo no cierra.
                  <ul className="list-disc ml-5 mt-1">
                    {repartosRegaloInvalidos.map(r => (
                      <li key={r.promoNombre}>{r.promoNombre}: {r.errores.join('. ')}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* promos-B1: un sabor de regalo sin su bulto (bloquea confirmar) */}
              {regalosSinBulto.length > 0 && (
                <div role="alert" tabIndex={-1} data-destino="aviso-regalo" className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-200">
                  <strong>No se puede confirmar:</strong>
                  <ul className="list-disc ml-5 mt-1">
                    {regalosSinBulto.map(t => <li key={t}>{t}</li>)}
                  </ul>
                </div>
              )}

              {/* Compra mínima del pedido (bloquea confirmar) */}
              {motivoMinimo && (
                <div role="alert" className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-200">
                  <strong>No se puede confirmar:</strong> {motivoMinimo}
                </div>
              )}

              {/* Cargo de envío por quedar bajo el mínimo (avisa, no bloquea) */}
              {avisoCargoEnvio && (
                <div role="status" className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-900 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-200">
                  {avisoCargoEnvio}
                </div>
              )}

              {/* #1656 (D4a): marcas del cliente (para cualquier rol) y excepción de la venta (sólo admin). */}
              {avisoMarcasCliente && (
                <div role="status" data-testid="aviso-marcas-cliente" className="p-2 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-200">
                  {avisoMarcasCliente}
                </div>
              )}
              {isAdmin && !esVB && hayItems && onExcepcionChange && (
                <fieldset className="p-3 border rounded-lg dark:border-gray-600 space-y-2" data-testid="excepcion-venta">
                  <legend className="px-1 text-xs font-medium text-gray-600 dark:text-gray-300">Excepción de esta venta</legend>
                  <label className="flex items-center gap-2 text-sm dark:text-gray-200">
                    <input
                      type="checkbox"
                      className="rounded"
                      checked={excepciones.sinMinimo}
                      disabled={excepciones.origenMinimo === 'cliente'}
                      onChange={e => onExcepcionChange({ minimo: e.target.checked })}
                    />
                    Sin compra mínima{excepciones.origenMinimo === 'cliente' ? ' (ya es del cliente)' : ''}
                  </label>
                  <label className="flex items-center gap-2 text-sm dark:text-gray-200">
                    <input
                      type="checkbox"
                      className="rounded"
                      checked={excepciones.sinEnvio}
                      disabled={excepciones.origenEnvio === 'cliente'}
                      onChange={e => onExcepcionChange({ envio: e.target.checked })}
                    />
                    Sin cargo de envío{excepciones.origenEnvio === 'cliente' ? ' (ya es del cliente)' : ''}
                  </label>
                  {(excepciones.porVentaMinimo || excepciones.porVentaEnvio) && (
                    <div>
                      <label htmlFor="excepcion-motivo" className="block text-xs font-medium mb-1 dark:text-gray-200">
                        Motivo de la excepción *
                      </label>
                      <input
                        id="excepcion-motivo"
                        type="text"
                        value={nuevoPedido.excepcionMotivo ?? ''}
                        onChange={e => onExcepcionChange({ motivo: e.target.value })}
                        maxLength={300}
                        aria-invalid={motivoExcepcionFalta}
                        className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:text-white text-sm ${motivoExcepcionFalta ? 'border-red-500 ring-1 ring-red-500' : 'dark:border-gray-600'}`}
                      />
                      {motivoExcepcionFalta && (
                        <p role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">
                          Escribí el motivo: sin él no se puede exceptuar la venta.
                        </p>
                      )}
                    </div>
                  )}
                </fieldset>
              )}

              {/* Violaciones MOQ (bloquean confirmar) */}
              {violacionesMOQ.length > 0 && (
                <div role="alert" className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-200">
                  <strong>No se puede confirmar:</strong> los siguientes productos no cumplen el mínimo de compra:
                  <ul className="list-disc ml-5 mt-1">
                    {violacionesMOQ.map(v => {
                      const producto = productos.find(p => p.id === v.productoId);
                      const nombre = producto?.nombre || v.productoId;
                      return (
                        <li key={v.productoId}>
                          {nombre}: mínimo {v.cantidadMinima}, cargaste {v.cantidadActual}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {/* Venta de a N (bloquea confirmar, #1774) */}
              {violacionesPaso.length > 0 && (
                <div role="alert" className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-900 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-200">
                  <strong>No se puede confirmar:</strong> estos productos se venden de a varios:
                  <ul className="list-disc ml-5 mt-1">
                    {violacionesPaso.map(v => {
                      const nombre = productos.find(p => String(p.id) === v.productoId)?.nombre || v.productoId;
                      return (
                        <li key={v.productoId}>
                          {nombre}: se vende de a {v.paso}, cargaste {v.cantidadActual}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {/* Faltantes de stock (bloquean confirmar) */}
              {violacionesStock.length > 0 && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-300 rounded-lg text-sm text-rose-900 dark:bg-rose-900/30 dark:border-rose-600 dark:text-rose-200">
                  <strong>No se puede confirmar:</strong> no hay stock suficiente para:
                  <ul className="list-disc ml-5 mt-1">
                    {violacionesStock.map(v => (
                      <li key={v.productoId}>
                        {v.nombre}: disponible {v.disponible}, cargaste {v.solicitado}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Items del pedido */}
              {nuevoPedido.items.length > 0 ? (
                <div>
                  <h3 className="font-medium mb-2 dark:text-white text-sm">Productos en el pedido ({nuevoPedido.items.length})</h3>
                  <div className="border dark:border-gray-600 rounded-lg divide-y dark:divide-gray-600">
                    {nuevoPedido.items.map(item => {
                        const prod = productos.find(p => p.id === item.productoId);
                        const warning = getStockWarning(item.productoId, item.cantidad);
                        const precioInfo = preciosResueltos.get(String(item.productoId));
                        const esOverride = item.precioOverride || false;
                        const esMayorista = !esVB && !esOverride && (precioInfo?.esMayorista || false);
                        const precioBase = esOverride ? item.precioUnitario : (esMayorista ? precioInfo!.precioResuelto : item.precioUnitario);
                        // Descuento del cliente sobre el precio efectivo (no sobre override).
                        const pctCliente = esOverride || esVB ? 0 : resolverDescuentoPctCliente(clienteSeleccionado, prod?.categoria);
                        const precioMostrar = pctCliente > 0 && precioBase > 0
                          ? Math.round(precioBase * (1 - pctCliente / 100) * 100) / 100
                          : precioBase;
                        const combosDelItem = combosPorProducto.get(String(item.productoId));
                        const subtotal = combosDelItem ? combosDelItem.subtotal : precioMostrar * item.cantidad;
                        const itemMoq = esVB ? undefined : moqMap.get(String(item.productoId));
                        const minCantidad = itemMoq && itemMoq > 1 ? itemMoq : 1;
                        const pasoItem = pasos.get(String(item.productoId));
                        // El − no baja del primer múltiplo del paso que alcanza el mínimo.
                        const pisoMenos = cantidadInicialDeA(minCantidad, pasoItem);
                        const isEditingPrice = editingPriceId === item.productoId;
                        const vencidaDelItem = vencidas.get(String(item.productoId));
                        return (
                          <div key={item.productoId} className="px-3 py-2.5">
                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2">
                              <div className="min-w-0 sm:flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <p className="font-medium text-sm dark:text-white sm:truncate break-words">{prod?.nombre}</p>
                                  {esOverride && (
                                    <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 bg-orange-100 text-orange-700 rounded-full font-medium shrink-0">
                                      <Pencil className="w-3 h-3" />
                                      Manual
                                    </span>
                                  )}
                                  {esMayorista && (
                                    <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 bg-green-100 text-green-700 rounded-full font-medium shrink-0">
                                      <Tag className="w-3 h-3" />
                                      {precioInfo?.etiqueta || 'Mayorista'}
                                    </span>
                                  )}
                                  {pctCliente > 0 && (
                                    <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 bg-emerald-100 text-emerald-700 rounded-full font-medium shrink-0">
                                      <Percent className="w-3 h-3" />
                                      -{pctCliente}%
                                    </span>
                                  )}
                                </div>
                                {esVB ? (
                                  <p className="text-xs text-violet-700 dark:text-violet-300">A costo (se calcula al guardar)</p>
                                ) : isEditingPrice && isAdmin && onActualizarPrecio ? (
                                  <>
                                  <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                    <span className="text-xs text-orange-600">$</span>
                                    {/* N2 y N3 de la segunda pasada (#1644): el `CampoNumero` de la tarjeta, como en
                                        la edición. Lo lee `parsePrecio`; los miles los pone el campo, la tecla del
                                        punto es la coma, «1.500» sale con el aviso amarillo, y en rojo se anota en
                                        el registro del alta: Confirmar no guarda el pedido con el precio de antes. */}
                                    <CampoNumero
                                      ref={precioInputRef}
                                      aria-label="Editar precio unitario"
                                      value={editingPriceValue}
                                      motivo={motivoPrecioTipeado(editingPriceValue)}
                                      onChange={setEditingPriceValue}
                                      onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                          // Lo que no se entiende queda a la vista para corregirlo.
                                          if (motivoPrecioTipeado(editingPriceValue)) return;
                                          precioResueltoRef.current = true;
                                          const newPrice = parsePrecio(editingPriceValue);
                                          if (newPrice > 0) onActualizarPrecio(item.productoId, newPrice);
                                          setEditingPriceId(null);
                                        } else if (e.key === 'Escape') {
                                          precioResueltoRef.current = true;
                                          setEditingPriceId(null);
                                        }
                                      }}
                                      onBlur={() => {
                                        if (precioResueltoRef.current) return;
                                        // Igual que con Enter (H6): tocar afuera no descarta en silencio
                                        // lo que no se entiende; queda abierto, en rojo y con el motivo.
                                        if (motivoPrecioTipeado(editingPriceValue)) return;
                                        const newPrice = parsePrecio(editingPriceValue);
                                        if (newPrice > 0) onActualizarPrecio(item.productoId, newPrice);
                                        setEditingPriceId(null);
                                      }}
                                      className="w-24 px-2 py-0.5 text-xs border border-orange-300 rounded bg-orange-50 dark:bg-orange-900/20 dark:border-orange-600 dark:text-white focus:ring-1 focus:ring-orange-500 focus:outline-none"
                                      autoFocus
                                    />
                                    <span className="text-xs text-orange-600">c/u</span>
                                    {/* Punto 8 de la segunda pasada: en un teléfono no hay Escape. La X deja el
                                        precio como estaba y cierra la edición, aunque lo tipeado esté en rojo. */}
                                    <button
                                      type="button"
                                      aria-label="Cancelar precio"
                                      // T8 de la tercera pasada: la marca va en el pointerdown, antes de un
                                      // blur que el navegador dispare igual; el onBlur la respeta.
                                      onPointerDown={e => { e.preventDefault(); precioResueltoRef.current = true; }}
                                      onClick={() => {
                                        precioResueltoRef.current = true;
                                        setEditingPriceId(null);
                                      }}
                                      className="p-1 text-stone-500 hover:text-stone-700 dark:text-gray-400 dark:hover:text-gray-200 rounded shrink-0"
                                    >
                                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                  </>
                                ) : esOverride ? (
                                  <p
                                    className={`text-xs text-orange-600 font-medium ${isAdmin && onActualizarPrecio ? 'cursor-pointer hover:underline' : ''}`}
                                    onClick={() => {
                                      if (isAdmin && onActualizarPrecio) {
                                        setEditingPriceId(item.productoId);
                                        setEditingPriceValue(numeroConMiles(item.precioUnitario));
                                      }
                                    }}
                                  >
                                    {formatPrecio(item.precioUnitario)} c/u {isAdmin && onActualizarPrecio && <Pencil className="w-3 h-3 inline ml-0.5" />}
                                  </p>
                                ) : esMayorista ? (
                                  <p className={`text-xs ${isAdmin && onActualizarPrecio ? 'cursor-pointer hover:underline' : ''}`}
                                    onClick={() => {
                                      if (isAdmin && onActualizarPrecio) {
                                        setEditingPriceId(item.productoId);
                                        setEditingPriceValue(numeroConMiles(precioInfo!.precioResuelto));
                                      }
                                    }}
                                  >
                                    <span className="text-gray-400 line-through">{formatPrecio(item.precioUnitario)}</span>
                                    <span className="ml-1 text-green-600 font-medium">{formatPrecio(precioInfo!.precioResuelto)} c/u</span>
                                    {isAdmin && onActualizarPrecio && <Pencil className="w-3 h-3 inline ml-1 text-gray-400" />}
                                  </p>
                                ) : (
                                  <p
                                    className={`text-xs text-gray-500 dark:text-gray-400 ${isAdmin && onActualizarPrecio ? 'cursor-pointer hover:underline' : ''}`}
                                    onClick={() => {
                                      if (isAdmin && onActualizarPrecio) {
                                        setEditingPriceId(item.productoId);
                                        setEditingPriceValue(numeroConMiles(item.precioUnitario));
                                      }
                                    }}
                                  >
                                    {formatPrecio(item.precioUnitario)} c/u {isAdmin && onActualizarPrecio && <Pencil className="w-3 h-3 inline ml-0.5 text-gray-400" />}
                                  </p>
                                )}
                                {pctCliente > 0 && (
                                  <p className="text-xs text-emerald-600 font-medium mt-0.5">
                                    Descuento cliente -{pctCliente}%: {formatPrecio(precioMostrar)} c/u
                                  </p>
                                )}
                                {/* #1191: la parte que va en un combo, a su precio prorrateado. */}
                                {combosDelItem?.combos.map(l => (
                                  <p key={l.comboId} className="text-xs text-indigo-700 dark:text-indigo-300 font-medium mt-0.5">
                                    <Layers className="w-3 h-3 inline mr-0.5" />
                                    {l.cantidad} en {l.comboNombre}: {formatPrecio(l.precioUnitario)} c/u
                                  </p>
                                ))}
                                {combosDelItem?.sueltaPrecio != null
                                  && Math.abs(combosDelItem.sueltaPrecio - precioMostrar) > 0.004 && (
                                  <p className="text-xs text-gray-500 mt-0.5">
                                    Sueltas: {formatPrecio(combosDelItem.sueltaPrecio)} c/u
                                  </p>
                                )}
                                {pasoItem && (
                                  <p className="text-xs text-sky-700 mt-0.5">De a {pasoItem} uds</p>
                                )}
                                {itemMoq && itemMoq > 1 && (
                                  <p className="text-xs text-amber-600 mt-0.5">Min: {itemMoq} uds</p>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                                <button onClick={(e) => { e.stopPropagation(); onActualizarCantidad(item.productoId, 0); }} className="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded" title="Eliminar producto"><Trash2 className="w-4 h-4" /></button>
                                <button onClick={(e) => { e.stopPropagation(); onActualizarCantidad(item.productoId, restarDeA(item.cantidad, pasoItem, minCantidad)); }} className={`w-7 h-7 rounded-full text-sm ${item.cantidad <= pisoMenos ? 'bg-gray-100 text-gray-400 dark:bg-gray-700' : 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-600 dark:hover:bg-gray-500'}`} disabled={item.cantidad <= pisoMenos}>-</button>
                                <NumberInput
                                  integer
                                  min={minCantidad}
                                  motivoMin={minCantidad > 1 ? `El mínimo de venta es ${minCantidad}` : undefined}
                                  multiplo={pasoExento ? undefined : pasoItem}
                                  motivoMultiplo={pasoItem ? motivoVentaDeA(pasoItem) : undefined}
                                  motivoVacio="Poné una cantidad"
                                  contenedorMotivo={() => motivosCantidadRef.current.get(String(item.productoId)) ?? null}
                                  value={item.cantidad}
                                  onChange={(n) => onActualizarCantidad(item.productoId, n)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label="Cantidad"
                                  className="w-12 text-center font-medium text-sm border dark:border-gray-600 rounded px-1 py-0.5 dark:bg-gray-700 dark:text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                                />
                                <button onClick={(e) => { e.stopPropagation(); onActualizarCantidad(item.productoId, sumarDeA(item.cantidad, pasoItem)); }} className="w-7 h-7 rounded-full text-sm bg-gray-200 hover:bg-gray-300 dark:bg-gray-600 dark:hover:bg-gray-500">+</button>
                                {!esVB && <p className="w-20 text-right font-semibold text-sm dark:text-white">{formatPrecio(subtotal)}</p>}
                              </div>
                            </div>
                            <div
                              data-testid="motivo-cantidad"
                              ref={el => {
                                if (el) motivosCantidadRef.current.set(String(item.productoId), el);
                                else motivosCantidadRef.current.delete(String(item.productoId));
                              }}
                            />
                            {vencidaDelItem && <p className="text-xs mt-1 text-amber-700 dark:text-amber-300">{avisoVencidas(vencidaDelItem)}</p>}
                            {warning && <p className={`text-xs mt-1 ${warning.tipo === 'error' ? 'text-red-600' : 'text-yellow-600'}`}>{warning.mensaje}</p>}
                          </div>
                        );
                      })}
                      {/* Items de bonificación (gratis). Una promo repartida en
                          sabores son varias líneas: se muestran juntas, en un
                          bloque por promo. */}
                      {gruposBonif.map(grupo => {
                        const prodPrincipal = productos.find(p => String(p.id) === String(grupo.lineas[0].productoId));
                        // En modo Fracción descripcionRegalo describe el regalo
                        // como lo cargó el admin (ej: "1 botella Manaos Naranja
                        // 600cc"). Si no hay, fallback al nombre del producto.
                        const labelRegalo = grupo.lineas.length > 1
                          ? 'Regalo repartido'
                          : (grupo.lineas[0].descripcionRegalo?.trim() || prodPrincipal?.nombre);
                        const puedeElegir = isAdmin && !!onCambiarRegaloCreacion && !!grupo.promoId;
                        const partes = puedeElegir ? partesDeGrupo(grupo) : [];
                        const esReparto = partes.length > 1;
                        const validacion = esReparto
                          ? validarRepartoRegalo(partes, grupo.total, grupo.productoDefaultId)
                          : null;
                        const opciones = puedeElegir ? opcionesRegaloDePromo(grupo) : [];
                        const cambiarPartes = (nuevas: ParteReparto[]) =>
                          onCambiarRegaloCreacion?.(String(grupo.promoId), nuevas);
                        return (
                          <div key={grupo.key} className="px-3 py-2.5 bg-green-50 dark:bg-green-900/10">
                            <div className="flex justify-between items-center gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <p className="font-medium text-sm text-green-700 dark:text-green-400 truncate">{labelRegalo}</p>
                                  <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 bg-green-200 text-green-800 rounded-full font-medium shrink-0">
                                    <Gift className="w-3 h-3" />
                                    Bonificacion
                                  </span>
                                </div>
                                <p className="text-xs text-green-600 dark:text-green-400">{grupo.promoNombre}</p>
                                {/* Quien no elige el regalo ve el reparto como lista. */}
                                {!puedeElegir && grupo.lineas.length > 1 && (
                                  <ul className="text-xs text-green-700 dark:text-green-400">
                                    {grupo.lineas.map(l => (
                                      <li key={String(l.productoId)}>
                                        {l.cantidadBonificacion} de {productos.find(p => String(p.id) === String(l.productoId))?.nombre ?? l.productoId}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="w-6 text-center font-medium text-sm text-green-700 dark:text-green-400">{grupo.total}</span>
                                <p className="w-20 text-right font-semibold text-sm text-green-600">GRATIS</p>
                                {(isAdmin || isPreventista || isEncargado) && onEliminarPromoCreacion && grupo.promoId && (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmConfig({
                                      visible: true,
                                      tipo: 'warning',
                                      titulo: 'Quitar promoción',
                                      mensaje: `¿Quitar la promoción "${grupo.promoNombre}" de este pedido? El cliente no recibirá la bonificación.`,
                                      onConfirm: () => {
                                        setConfirmConfig(null);
                                        onEliminarPromoCreacion(String(grupo.promoId), grupo.promoNombre);
                                      },
                                    })}
                                    className="p-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 rounded"
                                    title="Quitar esta promoción del pedido"
                                    aria-label="Quitar promoción"
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </div>
                            {/* Admin: elegir el producto del regalo al crear, o
                                repartirlo en varios sabores de la misma promo. */}
                            {puedeElegir && (
                              <div className="mt-1 space-y-1">
                                {partes.map((parte, idx) => {
                                  const prodParte = productos.find(p => String(p.id) === String(parte.productoId));
                                  // El regalo ya elegido sigue visible aunque se haya desactivado.
                                  const opcionesFila = prodParte && !opciones.some(o => String(o.id) === String(prodParte.id))
                                    ? [prodParte, ...opciones]
                                    : opciones;
                                  return (
                                    <div key={idx} className="flex items-center gap-2">
                                      <Combobox<ProductoDB>
                                        aria-label={esReparto ? `Producto del regalo ${idx + 1}` : 'Cambiar el producto del regalo'}
                                        className="w-full max-w-xs min-w-0"
                                        inputClassName="text-xs px-2 py-1 sm:text-xs border-green-300 dark:border-green-700 rounded bg-white"
                                        opciones={opcionesFila}
                                        getKey={getKeyProductoRegalo}
                                        getLabel={getLabelProductoRegalo}
                                        renderOpcion={renderOpcionProductoRegalo}
                                        valor={parte.productoId ? String(parte.productoId) : null}
                                        onSeleccionar={p => cambiarPartes(partes.map((f, i) => (i === idx ? { ...f, productoId: String(p.id) } : f)))}
                                        placeholder="Buscar producto..."
                                        textoSinResultados="Ningun producto coincide"
                                        limite={1000}
                                      />
                                      {esReparto && (
                                        <>
                                          <NumberInput
                                            integer
                                            aria-label={`Cantidad del regalo ${idx + 1}`}
                                            min={0}
                                            emptyValue={0}
                                            commitOnChange
                                            value={Number(parte.cantidad) || 0}
                                            onChange={(n) => cambiarPartes(partes.map((f, i) => (i === idx ? { ...f, cantidad: n } : f)))}
                                            className="w-14 text-center text-xs border border-green-300 dark:border-green-700 rounded px-1 py-1 bg-white dark:bg-gray-700 dark:text-white"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => cambiarPartes(partes.filter((_, i) => i !== idx))}
                                            className="p-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 rounded shrink-0"
                                            aria-label={`Quitar sabor ${idx + 1}`}
                                            title="Quitar este sabor del reparto"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  );
                                })}
                                <p className="text-xs text-green-700 dark:text-green-400">
                                  {TEXTO_REGALO_MISMA_CATEGORIA}
                                </p>
                                {regalosSinBultoDeGrupo(grupo).map(t => (
                                  <p key={t} role="alert" tabIndex={-1} data-destino="regalo" className="text-xs text-red-700 dark:text-red-400">{t}</p>
                                ))}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  {opciones.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        // Con una sola fila la cantidad sigue a la promo: al
                                        // abrir el reparto, la primera arranca con todo.
                                        const base = partes.length === 1 ? [{ ...partes[0], cantidad: grupo.total }] : partes;
                                        const asignado = base.reduce((acc, f) => acc + (Number(f.cantidad) || 0), 0);
                                        cambiarPartes([...base, { productoId: '', cantidad: Math.max(grupo.total - asignado, 0) }]);
                                      }}
                                      className="inline-flex items-center gap-1 text-xs font-medium text-green-700 dark:text-green-300 hover:underline"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                      Repartir en otro sabor
                                    </button>
                                  )}
                                  {esReparto && validacion && (
                                    <p
                                      className={`text-xs font-medium ${validacion.faltante === 0
                                        ? 'text-green-700 dark:text-green-300'
                                        : 'text-amber-700 dark:text-amber-300'}`}
                                      aria-live="polite"
                                    >
                                      Asignado {validacion.asignado} de {grupo.total}
                                      {validacion.faltante > 0 ? ` · faltan ${validacion.faltante}` : ''}
                                      {validacion.faltante < 0 ? ` · sobran ${-validacion.faltante}` : ''}
                                    </p>
                                  )}
                                </div>
                                {validacion && !validacion.ok && (
                                  <p className="text-xs text-amber-700 dark:text-amber-300">
                                    {validacion.errores.join('. ')}.
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {/* Promos quitadas a mano — se pueden restaurar */}
                      {!esVB && (promosEliminadas ?? []).map(p => (
                        <div key={`promo-quitada-${p.promoId}`} className="px-3 py-2 bg-gray-50 dark:bg-gray-800/40 flex items-center justify-between gap-2">
                          <p className="text-xs text-gray-500 dark:text-gray-400 min-w-0 truncate">
                            Promoción quitada: <span className="font-medium">{p.promoNombre}</span>
                          </p>
                          {onRestaurarPromoCreacion && (
                            <button
                              type="button"
                              onClick={() => onRestaurarPromoCreacion(p.promoId)}
                              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                            >
                              Restaurar
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* #1283: el cupo de las promos con límite del regalo. */}
                    {avisosCupo.length > 0 && (
                      <div className="mt-2 rounded-lg overflow-hidden">
                        <AvisoCupoPromo avisos={avisosCupo} />
                      </div>
                    )}

                    {/* #1191: los combos que se armaron con el carrito. */}
                    {hayCombos && (
                      <div className="mt-2 space-y-1">
                        {combosAplicados.map(c => (
                          <p key={c.comboId} className="text-xs text-indigo-700 bg-indigo-50 dark:bg-indigo-900/20 dark:text-indigo-300 px-3 py-1.5 rounded-lg">
                            <Layers className="w-3 h-3 inline mr-1" />
                            <strong>{c.nombre}</strong> × {c.cantidadCombos} · ahorro {formatPrecio(c.ahorro)}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* #1194: los combos a los que les falta poco. */}
                    {!esVB && (
                      <SugerenciasCombo
                        sugerencias={sugerenciasCombos}
                        nombreDe={pid => productos.find(p => String(p.id) === pid)?.nombre ?? `Producto #${pid}`}
                        onAgregar={agregarSugerencia}
                        onDescartar={id => setCombosDescartados(prev => new Set([...prev, id]))}
                      />
                    )}

                    {/* Nudges para alcanzar siguiente tier */}
                    {!esVB && faltantes.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {faltantes.map((f, i) => (
                          <p key={i} className="text-xs text-blue-600 bg-blue-50 dark:bg-blue-900/20 dark:text-blue-300 px-3 py-1.5 rounded-lg">
                            Agrega {f.faltante} mas de <strong>{f.grupoNombre}</strong> para precio {f.etiqueta || 'mayorista'} ({formatPrecio(f.precioTier)} c/u)
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Nudges para alcanzar bonificación */}
                    {!esVB && faltantesBonificacion.length > 0 && (
                      <div className="mt-2 space-y-1">
                        {faltantesBonificacion.map((f, i) => {
                          const prod = productos.find(p => p.id === f.productoId);
                          return (
                            <p key={`bonif-nudge-${i}`} className="text-xs text-green-600 bg-green-50 dark:bg-green-900/20 dark:text-green-400 px-3 py-1.5 rounded-lg">
                              Agrega {f.faltante} mas de <strong>{prod?.nombre || f.promoNombre}</strong> y te llevas {f.bonificacion} gratis!
                            </p>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-center text-sm text-gray-500 dark:text-gray-400 py-6">
                    El carrito está vacío. Agregá productos arriba.
                  </p>
                )}

                {/* Forma de Pago + Estado */}
                <div className="border-t dark:border-gray-600 pt-3 space-y-3">
                  {esVB ? (
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      Sin forma de pago: el comprobante es el vale (consumo interno, no es deuda).
                    </p>
                  ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-sm font-medium mb-1 dark:text-gray-200">Forma de Pago</label>
                      <select
                        value={nuevoPedido.formaPago || 'efectivo'}
                        onChange={e => onFormaPagoChange && onFormaPagoChange(e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
                      >
                        <option value="efectivo">Efectivo</option>
                        <option value="transferencia">Transferencia</option>
                        <option value="cheque">Cheque</option>
                        <option value="tarjeta">Tarjeta</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-1 dark:text-gray-200">Estado de Pago</label>
                      {/* Sin red el cobro NO se puede declarar: el pedido se
                          encola y el replay no registra pagos, así que un
                          "pagado" offline entraría impago igual y el chofer se lo
                          cobraría de nuevo al cliente. Se fuerza 'pendiente' y se
                          dice por qué, en vez de aceptar algo que no se cumple. */}
                      <select
                        value={isOffline ? 'pendiente' : (nuevoPedido.estadoPago || 'pendiente')}
                        onChange={e => onEstadoPagoChange && onEstadoPagoChange(e.target.value)}
                        disabled={isOffline}
                        className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed dark:disabled:bg-gray-800"
                      >
                        <option value="pendiente">Pendiente</option>
                        <option value="pagado">Pagado</option>
                        <option value="parcial">Parcial</option>
                      </select>
                      {isOffline && (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                          Sin conexión el cobro no se guarda con el pedido: cargalo a mano desde la ficha cuando vuelva la señal.
                        </p>
                      )}
                    </div>
                  </div>
                  )}

                  {/* #1503: el cobro del alta es lo que queda después del saldo a
                      favor. Se dice acá, antes de cobrar, no después. */}
                  {!esVB && !isOffline && saldoAbsorbido > 0
                    && (nuevoPedido.estadoPago === 'pagado' || nuevoPedido.estadoPago === 'parcial') && (
                    <p data-testid="cobro-alta-saldo-favor" className="text-sm text-emerald-800 dark:text-emerald-300">
                      El saldo a favor cubre {formatPrecio(saldoAbsorbido)}: a cobrar {formatPrecio(aCobrarAlta)}.
                    </p>
                  )}

                  {/* Preventista asignado (solo admin). Permite que admin
                      cargue un pedido en nombre de un preventista que lo
                      tomo en persona pero no lo subio a la app — asi cuenta
                      en sus etiquetas, estadisticas y comisiones. */}
                  {isAdmin && preventistasAsignables.length > 0 && (
                    <div>
                      <label htmlFor="alta-preventista" className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
                        <UserCheck className="w-4 h-4 text-blue-600" />
                        Preventista asignado *
                      </label>
                      <select
                        id="alta-preventista"
                        value={preventistaSeleccionado}
                        onChange={e => onPreventistaChange?.(e.target.value)}
                        className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:text-white text-sm ${debeElegirPreventista ? 'border-amber-500 ring-1 ring-amber-500' : 'dark:border-gray-600'}`}
                      >
                        <option value="">— Elegí quién vende —</option>
                        {preventistasAsignables.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.nombre}{p.id === currentUserId ? ' (vos)' : ''}
                          </option>
                        ))}
                      </select>
                      {debeElegirPreventista && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                          {AVISO_FALTA_VENDEDOR}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Monto pagado si es pago parcial */}
                  {!esVB && nuevoPedido.estadoPago === 'parcial' && (
                    <div className="p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-700 rounded-lg">
                      <label className="block text-sm font-medium mb-1 text-yellow-800 dark:text-yellow-300">Monto del pago parcial *</label>
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-semibold text-yellow-700 dark:text-yellow-400">$</span>
                        {/* #1560: con `type="number"`, «1.500,50» quedaba vacío y el cobro en 0. */}
                        <NumberInput
                          min={0}
                          emptyValue={0}
                          value={nuevoPedido.montoPagado ?? 0}
                          onChange={n => onMontoPagadoChange && onMontoPagadoChange(n)}
                          commitOnChange
                          className="flex-1 px-3 py-2 border border-yellow-300 rounded-lg focus:ring-2 focus:ring-yellow-500 bg-white dark:bg-gray-800 dark:border-yellow-600 dark:text-white"
                          placeholder="Ingrese el monto pagado"
                        />
                      </div>
                      {(nuevoPedido.montoPagado ?? 0) > 0 && (
                        <p className="text-sm text-yellow-700 dark:text-yellow-300 mt-2">
                          Resta por pagar: {formatPrecio(Math.max(0, aCobrarAlta - (nuevoPedido.montoPagado ?? 0)))}
                        </p>
                      )}
                      {saldoAbsorbido > 0 && (nuevoPedido.montoPagado ?? 0) > aCobrarAlta + 0.005 && (
                        <p className="text-sm font-medium text-amber-700 dark:text-amber-400 mt-1">
                          Se registran sólo {formatPrecio(aCobrarAlta)}: el resto ya lo cubre el saldo a favor.
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="block text-sm font-medium mb-1 dark:text-gray-200">Observaciones</label>
                    <textarea
                      value={nuevoPedido.notas || ''}
                      onChange={e => onNotasChange && onNotasChange(e.target.value)}
                      className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
                      placeholder="Observaciones para la preparacion..."
                      rows={2}
                    />
                  </div>
                </div>

              {/* Total detallado */}
              <div className="border-t dark:border-gray-600 pt-3 flex justify-between items-center">
                <span className="text-base font-medium dark:text-white">Total</span>
                <div className="text-right">
                  {esVB ? (
                    <span className="text-sm font-medium text-violet-700 dark:text-violet-300">{LEYENDA_VB_ALTA}</span>
                  ) : hayDescuentoTotal || hayCombos ? (
                    <>
                      <span className="text-xs text-gray-400 line-through mr-2">{formatPrecio(totalOriginal)}</span>
                      <span className="text-xl font-bold text-green-600">{formatPrecio(totalConCombos)}</span>
                      <p className="text-xs text-green-600 font-medium">Ahorro: {formatPrecio(totalOriginal - totalConCombos)}</p>
                    </>
                  ) : (
                    <span className="text-xl font-bold text-blue-600 dark:text-blue-400">{formatPrecio(calcularTotal())}</span>
                  )}
                </div>
              </div>
            </div>
          </div>
          </AbrirSeccionContext.Provider>
        </div>

        {/* Aviso del horario faltante en la barra inferior: el bloque para
            cargarlo está arriba y puede quedar fuera de la vista con el
            carrito lleno. */}
        {faltaHorarioCliente && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            Falta cargar el horario del cliente — subí para completarlo.
          </div>
        )}

        {/* D56 (1563-b7): con señal que no pasa datos el alta falló y no se sabe si
            entró. No se encola sola: se ofrece, con la misma clave del intento. */}
        {onGuardarEnCola && !isOffline && (
          <div role="alert" className="flex-shrink-0 px-4 py-2 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
            <span>
              <strong>No se pudo confirmar si el pedido entró:</strong> la señal no alcanza. Podés guardarlo en el
              teléfono y se manda solo cuando haya señal; si el intento de recién sí había entrado, no se duplica.
              El cobro no se guarda con el pedido.
            </span>
            <Button
              type="button"
              variant="primary"
              size="sm"
              // T1 de la tercera pasada: con un campo en rojo, encolar guardaría el valor de antes.
              onClick={() => { if (!ilegibles.hay) void onGuardarEnCola() }}
              disabled={guardando || ilegibles.hay}
              className="flex-shrink-0"
            >
              Guardar en el teléfono
            </Button>
          </div>
        )}

        {/* Sin conexión: se dice antes de cargar, no al confirmar. El pedido NO
            se pierde — se guarda en el teléfono y sincroniza solo. */}
        {isOffline && (
          <div role="status" className="flex-shrink-0 px-4 py-1.5 bg-orange-100 dark:bg-orange-900/40 border-t border-orange-300 dark:border-orange-700 text-xs text-orange-900 dark:text-orange-200">
            Sin conexión — el pedido se guarda en el teléfono y se sincroniza solo cuando vuelva la señal.
          </div>
        )}

        {/* Aviso compacto de faltantes de stock (siempre visible cuando aplican) */}
        {violacionesStock.length > 0 && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-rose-100 dark:bg-rose-900/40 border-t border-rose-300 dark:border-rose-700 text-xs text-rose-900 dark:text-rose-200">
            {violacionesStock.length} producto{violacionesStock.length > 1 ? 's sin' : ' sin'} stock suficiente — revisá el carrito.
          </div>
        )}

        {/* Aviso compacto del reparto del regalo (siempre visible cuando aplica) */}
        {repartosRegaloInvalidos.length > 0 && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            El reparto del regalo no suma la bonificación — revisá el carrito.
          </div>
        )}

        {/* 01-3: estos dos motivos apagan Confirmar y sólo se decían con el carrito abierto. */}
        {!hayTeclado && debeElegirPreventista && hayItems && (
          <div role="alert" className="flex-shrink-0 border-t border-amber-300 dark:border-amber-700 bg-amber-100 dark:bg-amber-900/40">
            <button
              type="button"
              onClick={() => irEnElCarrito('#alta-preventista')}
              className="flex w-full min-h-11 items-center justify-between gap-3 px-4 py-1.5 text-left text-xs text-amber-900 dark:text-amber-200"
            >
              <span>{AVISO_FALTA_VENDEDOR}</span>
              <ChevronUp className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        )}
        {!hayTeclado && regalosSinBulto.length > 0 && (
          <div role="alert" className="flex-shrink-0 border-t border-amber-300 dark:border-amber-700 bg-amber-100 dark:bg-amber-900/40">
            <button
              type="button"
              onClick={() => irEnElCarrito('[data-destino="regalo"]', '[data-destino="aviso-regalo"]')}
              className="flex w-full min-h-11 items-center justify-between gap-3 px-4 py-1.5 text-left text-xs text-amber-900 dark:text-amber-200"
            >
              <span>{[...new Set(regalosSinBulto)].join(' ')}</span>
              <ChevronUp className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* FRV-1 (#1559): falta una consulta de la que sale el precio. */}
        {motivoDatosPrecio && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
            <span><strong>No se puede confirmar:</strong> {motivoDatosPrecio}</span>
            {sePuedeReintentarDatosPrecio && (
              <button type="button" onClick={reintentarDatosPrecio} className="underline hover:no-underline flex-shrink-0">
                Reintentar
              </button>
            )}
          </div>
        )}

        {/* Aviso compacto de compra mínima (siempre visible cuando aplica) */}
        {motivoMinimo && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            {motivoMinimo}
          </div>
        )}

        {motivoExcepcionFalta && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            Escribí el motivo de la excepción de la venta.
          </div>
        )}

        {avisoCargoEnvio && (
          <div role="status" className="flex-shrink-0 px-4 py-1.5 bg-blue-50 dark:bg-blue-900/30 border-t border-blue-200 dark:border-blue-700 text-xs text-blue-900 dark:text-blue-200">
            {avisoCargoEnvio}
          </div>
        )}

        {violacionesPaso.length > 0 && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            {violacionesPaso.length} producto{violacionesPaso.length > 1 ? 's no van' : ' no va'} de a lo que se vende — revisá el carrito.
          </div>
        )}

        {/* Aviso compacto de violaciones (siempre visible cuando aplican) */}
        {violacionesMOQ.length > 0 && (
          <div role="alert" className="flex-shrink-0 px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 border-t border-amber-300 dark:border-amber-700 text-xs text-amber-900 dark:text-amber-200">
            {violacionesMOQ.length} producto{violacionesMOQ.length > 1 ? 's no cumplen' : ' no cumple'} el mínimo — revisá el carrito.
          </div>
        )}

        {/* N4: un campo en rojo (aunque esté en el carrito cerrado) frena Confirmar; esto dice por
            qué y lleva al campo. */}
        <AvisoCamposEnRojo className="flex-shrink-0 px-4 py-1.5 border-t border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/30" />

        {/* Barra inferior: toggle del carrito + Confirmar (siempre visibles).
            En el sheet llega al borde de la pantalla: Confirmar necesita aire a
            la derecha y abajo (y el área segura de los celulares con muesca),
            o en un celular chico queda pegado al borde. En el diálogo el borde
            es el del diálogo, y queda como estaba. */}
        <div className={enSheet
          ? 'flex items-stretch gap-2 border-t dark:border-gray-600 flex-shrink-0 bg-white dark:bg-gray-800 pt-2 pb-3 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))]'
          : 'flex items-stretch border-t dark:border-gray-600 flex-shrink-0 bg-white dark:bg-gray-800'}>
          <button
            type="button"
            onClick={() => setCarritoAbierto(v => !v)}
            disabled={!hayItems}
            aria-expanded={carritoAbierto}
            aria-controls="carrito-drawer"
            className="flex-1 min-w-0 px-3 sm:px-4 py-3 flex items-center justify-between gap-2 active:bg-gray-50 dark:active:bg-gray-700 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <span className="flex items-center gap-2 min-w-0">
              <ShoppingCart className="w-5 h-5 text-gray-600 dark:text-gray-300 shrink-0" />
              <span className="font-medium text-sm dark:text-white truncate">
                {/* En el celular la palabra queda sólo para el lector de
                    pantalla y se ve el número: si no, un total de seis cifras
                    no entra al lado de Confirmar. */}
                {hayItems
                  ? <>
                      <span className="max-sm:sr-only">{`${totalItemsCarrito} ${totalItemsCarrito === 1 ? 'unidad' : 'unidades'}`}</span>
                      <span aria-hidden="true" className="sm:hidden">{totalItemsCarrito}</span>
                    </>
                  : 'Sin productos'}
              </span>
              {hayItems && !esVB && (
                <span className={`font-bold text-sm truncate ${hayDescuentoTotal || hayCombos ? 'text-green-600' : 'text-blue-600 dark:text-blue-400'}`}>
                  {formatPrecio(totalConEnvio)}
                </span>
              )}
            </span>
            {hayItems && (
              <ChevronUp className={`w-5 h-5 text-gray-600 dark:text-gray-300 shrink-0 max-[359px]:hidden transition-transform duration-200 ${carritoAbierto ? 'rotate-180' : ''}`} />
            )}
          </button>
          <Button
            type="button"
            onClick={() => { if (!ilegibles.hay) void onGuardar() }}
            // `!nuevoPedido.clienteId` (#732): sin cliente el botón quedaba
            // habilitado y sólo lo frenaba un aviso del container. Se mira el
            // id y no `clienteSeleccionado`: un cliente recién creado por el
            // alta rápida tiene id antes de que la lista de clientes refetchee.
            disabled={guardando || ilegibles.hay || !nuevoPedido.clienteId || violacionesMOQ.length > 0 || violacionesPaso.length > 0 || violacionesStock.length > 0 || !hayItems || debeElegirPreventista || faltaHorarioCliente || motivoMinimo !== null || repartosRegaloInvalidos.length > 0 || regalosSinBulto.length > 0 || vbNoHabilitado || motivoDatosPrecio !== null || fechaFueraDeRango !== null || motivoExcepcionFalta}
            loading={guardando}
            variant="success"
            size="lg"
            // shrink-0: en un celular de 320 px el toggle del carrito (con el
            // total) lo empujaba fuera de la pantalla; el que se achica y corta
            // su texto es el toggle (min-w-0), nunca Confirmar.
            className="gap-1.5 shrink-0"
          >
            Confirmar
          </Button>
        </div>
      </GeolocationGate>
  );

  // La confirmación de quitar promo va DENTRO del envoltorio en los dos casos:
  // como hermano quedaría detrás del overlay (ver `confirmConfig`).
  const confirmacion = <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />;

  if (enSheet) {
    return (
      <BottomSheet
        open
        onClose={cerrarAlta}
        title="Nuevo Pedido"
        headerExtra={tipoFacturaToggle}
        // Igual que ModalBase: un toque al costado no tira el pedido a medio
        // armar. Escape y la X siguen cerrando.
        cerrarAlTocarAfuera={false}
        bodyBare
        // Diálogo de verdad (aria-modal, foco devuelto al cerrar) y apoyado
        // sobre el teclado del celular: la barra con Confirmar tiene que
        // quedar a la vista. Son opt-in en BottomSheet: ModalFiltrosPedidos no
        // los pide y queda como estaba.
        comoDialogo
        ajustarTeclado
        // dvh: el alto que queda con la barra del navegador a la vista. El
        // teclado no lo cambia; de eso se ocupa `ajustarTeclado`.
        maxHeight={ALTO_SHEET}
      >
        {/* El mismo boundary que ModalBase pone alrededor del cuerpo: si algo
            tira adentro, el sheet sigue teniendo título y X. */}
        <CompactErrorBoundary componentName="Nuevo Pedido" onClose={onClose}>
          <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
            {cuerpo}
          </RegistroIlegiblesContext.Provider>
          {confirmacion}
          {salida.confirmacion}
        </CompactErrorBoundary>
      </BottomSheet>
    );
  }

  return (
    <ModalBase title="Nuevo Pedido" onClose={cerrarAlta} maxWidth="max-w-2xl" headerExtra={tipoFacturaToggle}>
      <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
        {cuerpo}
      </RegistroIlegiblesContext.Provider>
      {confirmacion}
      {salida.confirmacion}
    </ModalBase>
  );
});

export default ModalPedido;
