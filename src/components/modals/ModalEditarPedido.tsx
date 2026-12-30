import { Suspense, useCallback, useState, memo, useEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { AlertCircle, Package, Plus, Minus, Trash2, Search, X, ShoppingCart, Pencil, Gift, RefreshCw, UserCheck, Check } from 'lucide-react';
import ModalBase from './ModalBase';
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion';
import NumberInput from '../ui/NumberInput';
import { Button } from '../ui/Button';
import { avisoVencidas, textoStock, vencidasPorProducto, type VencidasDeProducto } from '../../utils/vencidas';
import { formatPrecio, parseDateSafe, fechaHaceDias, diaArgentino, fechaLocalISO } from '../../utils/formatters';
import { fechaReferenciaPromo as fechaReferenciaPromoDe } from '../../utils/fechaReferenciaPromo';
import { fechaPedidoFueraDeRango, mensajeFechaAnteriorAlPiso, pisoFechaPedido } from '../../utils/fechaPedido';
import { errorDeFechaEntrega, rangoFechaEntrega } from '../../utils/fechaEntrega';
import { techoFechaEntregaProgramada } from '../../utils/fechaEntregaProgramada';
import EtiquetaRefechado from '../pedidos/EtiquetaRefechado';
import { useZodValidation } from '../../hooks/useZodValidation';
import { usePromocionPedido, type RegaloOverride } from '../../hooks/usePromocionPedido';
import { construirOrigenPrecioItems, type OrigenPrecioItem } from '../../utils/origenPrecio';
import { useRendiciones } from '../../hooks/supabase/useRendiciones';
import { usePromocionesListQuery, usePedidoSustitucionesQuery, usePromoCuposQuery, usePromoMapQuery } from '../../hooks/queries/usePromocionesQuery';
import { promosSinRegaloEnElPedido } from '../../utils/promosSinRegalo';
import { entradaDeConsulta, motivoDatosDePrecio, resumirDatosDePrecio, sePuedeReintentarDatos } from '../../utils/datosDePrecio';
import { cadenaDelRegalo, cantidadBaseDeLinea, conservarRepartos, regaloParaEditar } from '../../utils/repartoRegalo';
import { regaloQueNoCrece } from '../../utils/regaloPromoApagada';
import { primeraLineaDeLaPromo, regaloDelPedidoParaPromo } from '../../utils/regaloDelPedido';
import { regaloReferenciaDeRpc } from '../../hooks/queries/useSustituirRegaloMutation';
import { traerRegalosDelPedido, type RegalosDelPedido } from '../../hooks/queries/regalosDelPedido';
import { avisosDeCupo, promosConRegalo } from '../../utils/cupoPromo';
import { AvisoCupoPromo } from '../ui/AvisoCupoPromo';
import { usePreventistasAsignablesQuery } from '../../hooks/queries/useUsuariosQuery';
import { calcularNetoVenta, parsePrecio } from '../../utils/calculations';
import { motivoPrecioTipeado, numeroConMiles } from '../../utils/normalizarNumero';
import { CampoNumero } from '../ui/CampoNumero';
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo';
import { alicuotaIvaVenta } from '../../utils/alicuotaIvaVenta';
import { esTipoVB } from '../../utils/valeBlanco';
import { aplicarDescuentoClienteItems, resolverDescuentoPctCliente, esDescuentoDeCategoria } from '../../utils/descuentoCliente';
import { cantidadesPorProducto, moqQueBloqueaLaEdicion, obtenerMOQ, pasoQueBloqueaLaEdicion, validarPasoPedido } from '../../utils/precioMayorista';
import { cantidadInicialDeA, motivoVentaDeA, pasosDeProductos, restarDeA, sumarDeA } from '../../utils/ventaDeA';
import { motivoPisoDeVentaEnLaEdicion, pisoDeVentaEnLaEdicion } from '../../utils/minimoVentaEdicion';
import { esProductoMostrable } from '../../utils/productosOperativos';
import { buscarProductos } from '../../utils/buscarEntidades';
import { tienePrecioDeVenta } from '../../utils/precioVenta';
import { factorDeLaLinea } from '../../utils/unidadesRegalo';
import { unidadesDeLaBarra } from '../../utils/regaloOtroEmpaque';
import { debeReiniciarLineas, huellaLineasGuardadas, type InicioDeLineas } from '../../utils/lineasEdicionPedido';
import type { CambioDeVersion } from '../../utils/versionPedido';
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery';
import { cargoTrasEdicion, franjaCargo, reglaMinimoDe, ventaDePedido, type CargoEnvioEstado, type DecisionEnvio } from '../../utils/montoMinimo';
import { esRechazoDeEnvio, RechazoDeNegocioError } from '../../utils/rechazoDeNegocio';
import { regaloSustitutoCaro, CODIGO_REGALO_SUSTITUTO_SOBRE_TOPE } from '../../utils/regaloSustitutoCaro';
import { supabase } from '../../lib/supabase';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/Dialog';
import { useFotosCombosPedidoQuery } from '../../hooks/queries/useCombosQuery';
import { aplicarCombosAlPedido, camposCombo, crearOraculoPrecios, textoComboConPrecioCambiado, type CamposCombo } from '../../utils/combosPedido';
import { sugerirCombos, type SugerenciaCombo } from '../../utils/comboSugerencia';
import { orquestarPrecios, type ItemResuelto } from '../../utils/orquestacionPrecios';
import { TEXTO_MOTIVO, cambiosDePrecio, distintosDeHoy, listaDeLaVenta, oraculoDeLaVenta, type LineaVendida } from '../../utils/precioVendido';
import type { ItemPedido } from '../../utils/precioMayorista';
import SugerenciasCombo from '../pedidos/SugerenciasCombo';
import type { PedidoDB, ProductoDB, PedidoItemDB, ClienteDB } from '../../types';
import type { CambiarClientePayload } from './ModalCambiarCliente';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles';
import { useTecladoVirtual } from '../../hooks/useTecladoVirtual';

const ModalSustituirRegalo = lazyWithReload(() => import('./ModalSustituirRegalo'));
const ModalCambiarCliente = lazyWithReload(() => import('./ModalCambiarCliente'));

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): ver ModalCambioProducto.tsx
// para el incidente de chunk desincronizado que motivó la regla.
// Pago se gestiona en ModalRegistrarPago (separate flow), no aqui.
// eslint-disable-next-line react-refresh/only-export-components
export const modalEditarPedidoSchema = z.object({
  notas: z.string().optional()
})

/** Item del pedido para edición. Incluye fiscales opcionales que se pueblan al guardar.
 *  Los campos de combo (#1191) sólo los lleva una línea que se guarda en un combo. */
export interface PedidoEditItem extends CamposCombo {
  productoId: string;
  nombre: string;
  cantidad: number;
  precioUnitario: number;
  cantidadOriginal: number;
  esNuevo?: boolean;
  precioOverride?: boolean;
  esBonificacion?: boolean;
  promocionId?: string;
  neto_unitario?: number;
  iva_unitario?: number;
  impuestos_internos_unitario?: number;
  porcentaje_iva?: number;
  /**
   * H1 de la revisión de C2 (decisión del dueño del 19/11): el regalo vuelve a su producto de
   * la promo, sin el cambio que había hecho un admin. Viaja como `regalo_original`.
   */
  regaloOriginal?: boolean;
}

/** Datos a guardar del pedido. Pago se gestiona en ModalRegistrarPago. */
export interface PedidoSaveData {
  notas: string;
  fecha?: string;
  fechaEntrega?: string;
  fechaEntregaProgramada?: string;
}

/** Props del componente ModalEditarPedido */
export interface ModalEditarPedidoProps {
  /** Pedido a editar */
  pedido: PedidoDB | null;
  /** Lista de productos disponibles */
  productos?: ProductoDB[];
  /** Lo vencido que hay de cada producto: se avisa y no frena. Sin el dato, no se dice nada. */
  vencidos?: VencidasDeProducto[];
  /** Permite agregar/eliminar items y modificar cantidades. Default: isAdmin. */
  canEditItems?: boolean;
  /** Permite editar precios unitarios. Default: isAdmin. */
  canEditPrices?: boolean;
  /** Permite cambiar fecha de entrega / entrega programada. Default: isAdmin. */
  canEditFechaEntrega?: boolean;
  /**
   * Permite cambiar la fecha DEL PEDIDO. Default: isAdmin. Solo admin/encargado
   * (#1155): mover la fecha cambia con qué promos se mide el pedido, y el
   * preventista no la toca (el server lo cierra en pedidos_proteger_columnas).
   */
  canEditFechaPedido?: boolean;
  /** Permite sustituir el producto de un regalo de promo. Default: false. Solo admin/encargado. */
  canSustituirRegalo?: boolean;
  /**
   * Permite cambiar un regalo por un producto de otra categoría u otro empaque
   * (#950, cantidad sugerida por valor). Default: false. Solo admin.
   */
  canCambiarRegaloDeProducto?: boolean;
  /** Permite quitar una promoción del pedido (con confirmación). Default: false. Admin/preventista/encargado. */
  canEliminarPromo?: boolean;
  /** Permite reasignar el preventista del pedido. Default: false. Solo admin. */
  canEditPreventista?: boolean;
  /** Permite cambiar el cliente del pedido (cancela el viejo + crea uno nuevo). Default: false. Solo admin. */
  canCambiarCliente?: boolean;
  /** Lista de clientes para el buscador del cambio de cliente. */
  clientes?: ClienteDB[];
  /** Callback al confirmar el cambio de cliente. Resuelve cuando la RPC terminó. */
  onCambiarCliente?: (payload: CambiarClientePayload) => Promise<void>;
  /** @deprecated usar canEditItems/canEditPrices/canEditFechaEntrega. Mantiene compat. */
  isAdmin?: boolean;
  /** Callback al guardar datos */
  onSave: (data: PedidoSaveData) => void | Promise<void>;
  /**
   * Callback al guardar items. `decisionEnvio`: la respuesta del admin o del
   * encargado al diálogo del cargo de envío (sólo cuando la hubo).
   */
  onSaveItems?: (items: PedidoEditItem[], origenes?: OrigenPrecioItem[], decisionEnvio?: DecisionEnvio) => Promise<void>;
  /**
   * Quien edita no decide el cargo de envío (no es admin ni encargado): si la
   * edición cruza la franja, el server lo recalcula solo y no hay diálogo.
   */
  esPreventista?: boolean;
  /** Callback al cambiar el preventista asignado al pedido (solo admin) */
  onCambiarPreventista?: (nuevoPreventistaId: string) => Promise<void>;
  /** Callback al cerrar */
  onClose: () => void;
  /**
   * #1376: sustituir o repartir un regalo le mueve la versión al pedido. La
   * edición abierta la tiene que adoptar, o su guardado se rechaza contra uno mismo.
   */
  onRegaloCambiado?: (version?: CambioDeVersion) => void;
  /** Indica si está guardando */
  guardando: boolean;
}

const ModalEditarPedido = memo(function ModalEditarPedido({
  pedido: pedidoRecibido,
  productos = [],
  vencidos,
  canEditItems,
  canEditPrices,
  canEditFechaEntrega,
  canEditFechaPedido,
  canSustituirRegalo = false,
  canCambiarRegaloDeProducto = false,
  canEliminarPromo = false,
  canEditPreventista = false,
  canCambiarCliente = false,
  clientes = [],
  isAdmin = false,
  esPreventista = false,
  onSave,
  onSaveItems,
  onCambiarPreventista,
  onCambiarCliente,
  onClose,
  onRegaloCambiado,
  guardando
}: ModalEditarPedidoProps) {
  // Cambiar un regalo se guarda en el momento, con la edición abierta. Sin volver a leerlo seguía a
  // la vista el de antes («REGALO x5» después de guardar 10) y parecía que no se había guardado.
  // Las líneas y sus cambios se reemplazan juntos (`traerRegalosDelPedido`), nunca uno sin el otro.
  // Las de venta no se tocan: lo que se está editando sale de `pedidoRecibido`.
  const [regalosHoy, setRegalosHoy] = useState<RegalosDelPedido | null>(null);
  const [relecturaRegalos, setRelecturaRegalos] = useState<'listo' | 'leyendo' | 'fallo'>('listo');
  const pedido = useMemo(() => {
    if (!regalosHoy || !pedidoRecibido) return pedidoRecibido;
    return {
      ...pedidoRecibido,
      items: [...(pedidoRecibido.items ?? []).filter(i => !i.es_bonificacion), ...regalosHoy.lineas],
    };
  }, [regalosHoy, pedidoRecibido]);
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles();
  // 15-17: el teclado del celular no achica la ventana (ni `vh` ni `dvh` se enteran) y «Guardar»
  // quedaba debajo. Con él abierto, la ventana toma el alto y el centro de lo que queda a la vista.
  const teclado = useTecladoVirtual(true);
  const [cuerpo, setCuerpo] = useState<HTMLDivElement | null>(null);
  const tapa = teclado?.tapa ?? 0;
  const visible = teclado?.visible ?? 0;
  useEffect(() => {
    const ventana = cuerpo?.closest<HTMLElement>('[role="dialog"]');
    if (!ventana || !tapa) return;
    ventana.style.setProperty('--centro-visible', `${window.innerHeight - tapa - visible / 2}px`);
    ventana.style.setProperty('--alto-visible', `${Math.max(visible - 8, 0)}px`);
    const activo = document.activeElement;
    if (activo instanceof HTMLElement && ventana.contains(activo)) activo.scrollIntoView?.({ block: 'nearest' });
    return () => {
      ventana.style.removeProperty('--centro-visible');
      ventana.style.removeProperty('--alto-visible');
    };
  }, [cuerpo, tapa, visible]);
  // Resolver flags de permiso. Si el caller pasa los flags nuevos los usamos;
  // si no, fallback al isAdmin legacy.
  const puedeEditarItems = canEditItems ?? isAdmin;
  const puedeEditarPrecios = canEditPrices ?? isAdmin;
  const vencidas = useMemo(() => vencidasPorProducto(vencidos), [vencidos]);
  const puedeEditarFechas = canEditFechaEntrega ?? isAdmin;
  const puedeEditarFechaPedido = canEditFechaPedido ?? isAdmin;
  const puedeEditarPreventista = canEditPreventista;

  const [notas, setNotas] = useState<string>(pedido?.notas || "");
  const [fecha, setFecha] = useState<string>(pedido?.fecha || "");
  // #1344: el día argentino, el que usa el server para la rendición. Cortar el
  // timestamptz en la 'T' da el día UTC: una entrega de las 22:30 caía en el día
  // siguiente, y se consultaba el control de otro día.
  const fechaEntregaOriginal = pedido?.fecha_entrega ? diaArgentino(pedido.fecha_entrega) : "";
  const [fechaEntrega, setFechaEntrega] = useState<string>(fechaEntregaOriginal);
  const fechaEntregaProgramadaOriginal = pedido?.fecha_entrega_programada || "";
  const [fechaEntregaProgramada, setFechaEntregaProgramada] = useState<string>(fechaEntregaProgramadaOriginal);
  const [errorValidacion, setErrorValidacion] = useState<string>('');
  // Guardado en curso DESDE EL CLICK (#826). `guardando` (prop) recién se prende
  // en handleGuardarEdicion, o sea después de `await onSaveItems`: durante la RPC
  // de items el botón seguía habilitado y un doble click disparaba varios
  // actualizar_pedido_items. El ref cierra la reentrancia sin esperar al render
  // (dos clicks en el mismo tick ven el mismo estado); el state es para pintarlo.
  const guardandoRef = useRef(false);
  const [guardandoLocal, setGuardandoLocal] = useState<boolean>(false);
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null);
  // cargo_2_edicion: la pregunta del envío al admin o al encargado, con lo que
  // hace falta para reintentar el guardado con su respuesta.
  const [preguntaEnvio, setPreguntaEnvio] = useState<PreguntaEnvio | null>(null);

  // Promos que el usuario quitó a mano en esta edición. Guarda {id, nombre} para
  // mostrar la fila "quitada" + restaurar sin re-resolver. Al guardar, la promo
  // excluida no viaja en itemsBonif y actualizar_pedido_items borra su regalo.
  const [promosEliminadas, setPromosEliminadas] = useState<Array<{ promoId: string; promoNombre: string }>>([]);
  // PRM-2 (#1515): las promos que dispararían con el pedido como está guardado pero
  // de las que no tiene regalo arrancan quitadas (ver promosSinRegaloEnElPedido).
  // Acá van las que el usuario pidió agregar.
  const [promosAgregadas, setPromosAgregadas] = useState<string[]>([]);
  // H1 de la revisión de C2 (#1592, decisión del dueño del 19/11): «No deja guardar así: o
  // vuelve al regalo original (R) o el pedido queda como está. Este bloqueo no es silencioso
  // sino que se avisa». Las promos cuyo regalo el usuario volvió a su producto, y el rechazo
  // del server cuando el aviso no se pudo dar antes.
  const [regalosAlOriginal, setRegalosAlOriginal] = useState<string[]>([]);
  // `sinStock`: no se puede volver al regalo original porque no hay stock (decisión del dueño:
  // «si no hay stock no se regala»): el aviso sólo ofrece dejar el pedido como estaba.
  const [rechazoRegaloCaro, setRechazoRegaloCaro] = useState<{ mensaje: string; promos: string[]; sinStock?: boolean } | null>(null);

  // Zod validation (solo notas; el pago se maneja en ModalRegistrarPago)
  const { validate } = useZodValidation(modalEditarPedidoSchema);

  // Consulta de control de rendición (para warning al cambiar fecha_entrega)
  const { consultarControl, controlCerrado } = useRendiciones();

  // Estado para edición de items (solo admin)
  const [items, setItems] = useState<PedidoEditItem[]>([]);
  const [itemsOriginales, setItemsOriginales] = useState<PedidoEditItem[]>([]);
  const [mostrarBuscador, setMostrarBuscador] = useState<boolean>(false);
  const [busquedaProducto, setBusquedaProducto] = useState<string>('');
  const [itemsModificados, setItemsModificados] = useState<boolean>(false);
  // Lo que ya estaba vendido conserva su precio (`precioVendido.ts`): las líneas de venta como están
  // guardadas. Con el botón «Actualizar a precios de hoy» el usuario pide lo contrario, a la vista.
  const [loVendido, setLoVendido] = useState<LineaVendida[]>([]);
  // Los productos que iban con una promo de regalo en lo último que se guardó desde acá (guardado a medias).
  const [promoGuardada, setPromoGuardada] = useState<ReadonlySet<string> | null>(null);
  const [preciosDeHoy, setPreciosDeHoy] = useState<boolean>(false);
  // Sólo lo que tocó el usuario en los renglones (sin `bonifDifierenDeDB`: un regalo que la promo de hoy ya no
  // da prende `itemsModificados` sin que nadie toque nada). Es lo que decide «Salir sin guardar» (N5, C7).
  const [lineasTocadas, setLineasTocadas] = useState<boolean>(false);
  const [errorStock, setErrorStock] = useState<string | null>(null);
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  // T8 de la tercera pasada: tocar la X marca «cancelando» ANTES de que el navegador pueda sacarle el
  // foco al precio; el blur que venga después no lo guarda. Así cancelar no depende de quién gana.
  const cancelandoPrecioRef = useRef(false);
  // Dónde va el motivo en rojo de la cantidad de cada renglón: debajo de la fila, no adentro de la
  // píldora − campo + (H7 de la revisión de B23).
  const motivosCantidadRef = useRef(new Map<string, HTMLDivElement>());
  const [editingPriceValue, setEditingPriceValue] = useState<string>('');

  // Sustitucion de regalos: el row persistido a editar (id real de pedido_items).
  const [sustItemTarget, setSustItemTarget] = useState<PedidoItemDB | null>(null);

  // Cambio de cliente: abre el sub-modal y trackea el loading de la RPC.
  const [mostrarCambioCliente, setMostrarCambioCliente] = useState<boolean>(false);
  const [cambiandoCliente, setCambiandoCliente] = useState<boolean>(false);

  // Verificar si el pedido está entregado (no editable)
  const pedidoEntregado = pedido?.estado === 'entregado';
  // Cancelado: el stock ya se devolvio, y sustituir el regalo lo devolveria
  // otra vez (#841; el server tambien lo rechaza).
  const pedidoCancelado = pedido?.estado === 'cancelado';

  // Cambiar cliente: solo admin, pedido no entregado/cancelado y que no sea un
  // pedido de cambio/devolución (canal='cambio', total=0). Se exige no tener
  // cambios de items sin guardar para no recrear con datos inconsistentes.
  // Un vale blanco tampoco: no se edita ni cambia de cliente, se cancela y se
  // recarga (N9). El container ni abre este modal para un VB.
  const puedeCambiarCliente = Boolean(
    canCambiarCliente && onCambiarCliente && pedido &&
    pedido.estado !== 'entregado' && !pedidoCancelado && pedido.canal !== 'cambio' &&
    !esTipoVB(pedido.tipo_factura),
  );

  const handleConfirmarCambioCliente = async (payload: CambiarClientePayload): Promise<void> => {
    if (!onCambiarCliente) return;
    setCambiandoCliente(true);
    try {
      await onCambiarCliente(payload);
      setMostrarCambioCliente(false); // el container suele cerrar todo el modal en éxito
    } catch {
      // El caller notifica el error; dejamos el sub-modal abierto para reintentar.
    } finally {
      setCambiandoCliente(false);
    }
  };

  // Regalos persistidos en DB (items con es_bonificacion=true). A diferencia
  // de las bonificacionesCalculadas que se recalculan localmente, estas son
  // las filas REALES de pedido_items con su `id`, necesarias para invocar
  // la RPC `sustituir_regalo_pedido`.
  const regalosPersistidos = useMemo<PedidoItemDB[]>(
    () => (pedido?.items ?? []).filter(i => i.es_bonificacion === true),
    [pedido]
  );

  // Mapa promocion_id -> { regalo_mueve_stock, ajuste_producto_id,
  // unidades_por_bloque } para el modal de sustitucion (modo y barras).
  const { data: promociones = [] } = usePromocionesListQuery();
  const promoInfoMap = useMemo(() => {
    const m = new Map<string, {
      mueveStock: boolean;
      ajusteProductoId: string | null;
      productoRegaloId: string | null;
      unidadesPorBloque: number | null;
      nombre: string | null;
    }>();
    for (const p of promociones) {
      m.set(String(p.id), {
        mueveStock: Boolean(p.regalo_mueve_stock),
        ajusteProductoId: p.ajuste_producto_id ? String(p.ajuste_producto_id) : null,
        productoRegaloId: p.producto_regalo_id ? String(p.producto_regalo_id) : null,
        unidadesPorBloque: p.unidades_por_bloque ?? null,
        nombre: p.nombre ?? null,
      });
    }
    return m;
  }, [promociones]);

  // Sustituciones de regalo del pedido (mig 058/059/060). Cuando el resolver
  // de promos regenera una bonificacion con el producto original, mapeamos
  // al sustituto vigente para no pisar la decision del admin al guardar
  // (defensa en profundidad junto al trigger SQL trg_aplicar_sustituciones_regalo).
  const sustitucionesQuery = usePedidoSustitucionesQuery(pedido?.id);
  const {
    data: sustitucionesDeLaConsulta = [],
    isLoading: sustitucionesLoading,
    isFetching: sustitucionesFetching,
  } = sustitucionesQuery;
  const sustituciones = regalosHoy?.sustituciones ?? sustitucionesDeLaConsulta;
  // #1191: la foto de los combos que el pedido ya tiene (pedido_combos).
  const fotosCombosQuery = useFotosCombosPedidoQuery(pedido?.id ? String(pedido.id) : undefined);
  const fotosCombos = fotosCombosQuery.data;
  // #950: mientras las sustituciones no cargaron, la lista esta vacia y
  // las bonificaciones salen con el producto y la cantidad ORIGINALES. Guardar
  // en ese momento reinsertaba el regalo sin la sustitucion (y sin la cantidad
  // convertida por valor). No se compara ni se guarda hasta que cargan.
  // Lo mismo mientras se vuelven a leer los regalos después de cambiar uno; si esa lectura falla se
  // sigue con los de antes, que el server resuelve bien (salvo que no se hubieran llegado a leer).
  const sustitucionesCargando = Boolean(sustitucionesLoading || sustitucionesFetching)
    || relecturaRegalos === 'leyendo' || (relecturaRegalos === 'fallo' && !regalosHoy);
  const releerRegalos = async () => {
    if (!pedidoRecibido) return;
    setRelecturaRegalos('leyendo');
    try {
      setRegalosHoy(await traerRegalosDelPedido(pedidoRecibido.id));
      setRelecturaRegalos('listo');
    } catch {
      setRelecturaRegalos('fallo');
    }
  };
  const alCambiarUnRegalo = (version?: CambioDeVersion) => {
    onRegaloCambiado?.(version);
    // La consulta de los cambios se vuelve a pedir sola: se deja fija la foto de antes, línea y
    // cambios a la vez, hasta tener las dos nuevas.
    const cambiosDeAntes = sustitucionesQuery.data;
    if (cambiosDeAntes) {
      setRegalosHoy(prev => prev ?? {
        lineas: (pedidoRecibido?.items ?? []).filter(i => i.es_bonificacion),
        sustituciones: cambiosDeAntes,
      });
    }
    void releerRegalos();
  };

  // Inicializar items del pedido — sólo no-bonificaciones.
  // Las bonificaciones se recalculan reactivamente a partir del estado no-bonif
  // vía usePromocionPedido (ver abajo). Así, editar cantidades, agregar o
  // eliminar productos recalcula las promos automáticamente.
  //
  // FRV-1 (#1598): no cada vez que cambia la identidad de `pedido` o de
  // `productos`. Reasignar el preventista copia el pedido y los productos se
  // vuelven a pedir al reconectar: cada vez, lo editado volvía a lo guardado sin
  // aviso. Se rehace con otro pedido o con otras líneas guardadas, y con un
  // refresco sólo si no hay nada sin guardar (`debeReiniciarLineas`).
  const inicioLineasRef = useRef<InicioDeLineas | null>(null);
  // Lo escribe el efecto que detecta cambios (abajo): ¿las líneas difieren de lo guardado?
  const lineasTocadasRef = useRef(false);
  // H1 de la revisión de C7: los renglones ya se guardaron pero el `pedido` que recibe el modal todavía es
  // el de antes (la edición quedó a medias: fallaron las fechas o las notas). Un refresco de `productos` no
  // tiene que volver las líneas a ese `pedido` viejo: lo guardado vale más que lo que dice la foto.
  const lineasGuardadasSinRefrescarRef = useRef(false);
  useEffect(() => {
    if (pedidoRecibido?.items) {
      const inicio: InicioDeLineas = {
        pedidoId: String(pedidoRecibido.id),
        huella: huellaLineasGuardadas(pedidoRecibido.items),
      };
      if (!debeReiniciarLineas(inicioLineasRef.current, inicio, lineasTocadasRef.current || lineasGuardadasSinRefrescarRef.current)) return;
      lineasGuardadasSinRefrescarRef.current = false;
      inicioLineasRef.current = inicio;
      // #1191: un producto en combo se guarda en dos líneas (la del combo y la
      // suelta). Acá es UNA fila por producto: los combos se vuelven a armar
      // sobre el carrito, igual que al cargar el pedido. La línea suelta manda
      // el precio y el origen; si sólo hay línea de combo, su precio sin combo.
      const porProducto = new Map<string, PedidoItemDB[]>();
      for (const linea of pedidoRecibido.items) {
        if (linea.es_bonificacion) continue;
        const pid = String(linea.producto_id);
        porProducto.set(pid, [...(porProducto.get(pid) ?? []), linea]);
      }
      const itemsFormateados = [...porProducto.values()]
        .map(lineas => {
          const suelta = lineas.find(l => !l.combo_id);
          const item: PedidoItemDB = {
            ...(suelta ?? lineas[0]),
            cantidad: lineas.reduce((s, l) => s + Number(l.cantidad), 0),
            precio_unitario: suelta
              ? suelta.precio_unitario
              : Number(lineas[0].precio_sin_combo_unitario ?? lineas[0].precio_unitario),
          };
          // Marcar precioOverride SOLO cuando el precio lo puso una persona
          // (mig 148). Antes se infería comparando contra el precio de lista de
          // hoy, y eso metía en la misma bolsa a todo lo vendido con escala
          // mayorista o con descuento del cliente: el override congelaba la
          // escala (bajar de 50 a 5 fardos dejaba el precio de 50) y, al
          // guardar, `construirOrigenPrecioItems` etiquetaba el ítem como
          // 'manual' y pisaba el origen real, así que la venta se comisionaba
          // con otra regla.
          //
          // 'desconocido' y NULL sí congelan: son precios que difieren de lista
          // sin que nadie haya dicho por qué (el NULL es pre-mig-148). Ahí no
          // hay nada que re-resolver y re-cotizar sería inventar.
          const producto = productos.find(p => p.id === item.producto_id);
          const base = producto?.precio;
          const origen = item.origen_precio;
          const override = origen === 'manual'
            || ((origen == null || origen === 'desconocido')
              && base != null
              && Math.abs(Number(item.precio_unitario) - Number(base)) > 0.001);
          return {
            productoId: item.producto_id,
            nombre: item.producto?.nombre || 'Producto desconocido',
            cantidad: item.cantidad,
            precioUnitario: item.precio_unitario,
            cantidadOriginal: item.cantidad,
            ...(override ? { precioOverride: true } : {}),
          };
        });
      setItems(itemsFormateados);
      setItemsOriginales(JSON.parse(JSON.stringify(itemsFormateados)));
      const aMano = new Set(itemsFormateados.filter(i => 'precioOverride' in i).map(i => String(i.productoId)));
      setLoVendido(pedidoRecibido.items.filter(l => !l.es_bonificacion).map(l => ({
        productoId: String(l.producto_id),
        cantidad: Number(l.cantidad),
        precio: Number(l.precio_unitario),
        comboId: l.combo_id ? String(l.combo_id) : null,
        precioSinCombo: l.precio_sin_combo_unitario == null ? null : Number(l.precio_sin_combo_unitario),
        lista: aMano.has(String(l.producto_id)) || l.precio_lista_al_crear == null ? null : Number(l.precio_lista_al_crear),
      })));
      setPromoGuardada(null);
      setPreciosDeHoy(false);
    }
  }, [pedidoRecibido, productos]);

  // Armar input con precios base para la resolución. Para items con override
  // manual usamos ese precio; para los demás, la lista: la del día de la venta
  // si el pedido ya lo tenía (`precioVendido.ts`), la de hoy si es nuevo o si
  // se pidió actualizar.
  const listaVendida = useMemo(() => listaDeLaVenta(loVendido), [loVendido]);
  const conPrecioBase = useCallback((lista: readonly ItemPedido[], conListaDeHoy: boolean): ItemPedido[] => {
    return lista.map(item => {
      if (item.precioOverride) {
        return {
          productoId: item.productoId,
          cantidad: item.cantidad,
          precioUnitario: item.precioUnitario,
          precioOverride: true,
        };
      }
      const pid = String(item.productoId);
      const deLaVenta = listaVendida.get(pid);
      const deHoy = productos.find(p => String(p.id) === pid)?.precio || deLaVenta || item.precioUnitario;
      return {
        productoId: item.productoId,
        cantidad: item.cantidad,
        precioUnitario: conListaDeHoy ? deHoy : (deLaVenta ?? deHoy),
      };
    });
  }, [productos, listaVendida]);
  const itemsConPrecioDeHoy = useMemo(() => conPrecioBase(items, true), [conPrecioBase, items]);
  const itemsConPrecioBase = useMemo(
    () => (preciosDeHoy ? itemsConPrecioDeHoy : conPrecioBase(items, false)),
    [preciosDeHoy, itemsConPrecioDeHoy, conPrecioBase, items],
  );

  // Re-resolver promos + mayorista usando la FECHA DEL PEDIDO topada a hoy
  // (#1152, el mismo LEAST que regalo_fuera_de_promo). Así promos vigentes al
  // momento de la creación siguen aplicando, promos creadas DESPUÉS del pedido
  // no se aplican retroactivamente, y una fecha futura no adelanta promos que
  // todavía no empezaron.
  const fechaReferenciaPromo = fechaReferenciaPromoDe(pedido?.fecha);
  // #1300: una promo se apaga sola al llegar a su límite. Sin esto el regalo del
  // pedido que completó el cupo desaparecía de lo recalculado y `bonifDifierenDeDB`
  // prendía el guardado solo: se perdía el regalo, se liberaba cupo y la promo
  // quedaba apagada. Vale para toda promo apagada: la política rige el alta.
  const promosDelPedido = useMemo(() => promosConRegalo(pedido?.items), [pedido]);

  // PRM-2 (#1515): quitar una promo al cargar el pedido no deja rastro, y al editar
  // volvía: aparecía el regalo y `bonifDifierenDeDB` prendía el guardado solo,
  // aunque se tocara sólo una nota. Un pedido que ya existe no gana un regalo que
  // no tenía salvo que el usuario lo pida ("Agregar"). Se mira con las líneas como
  // están guardadas: una promo que empieza a disparar porque se agregaron
  // productos sí aplica, como en el alta. El promoMap es el mismo que usa
  // usePromocionPedido (misma clave).
  const { data: promoMapDelPedido, refetch: reintentarPromos } = usePromoMapQuery(fechaReferenciaPromo, promosDelPedido);
  // #1538 (B3): mientras esta consulta no contesta, `promosNoPedidas` sale vacía y la promo
  // no queda excluida; si usePromocionPedido ya recalculó el regalo, `bonifDifierenDeDB`
  // prendía el guardado solo (PRM-2 otra vez). Se espera a tener el mapa, no a `isLoading`:
  // un error o una clave nueva también lo dejan sin datos.
  const promoMapDelPedidoListo = promoMapDelPedido !== undefined;
  const promosSinRegaloAlAbrir = useMemo(() => {
    if (!pedido?.items || pedido.estado === 'entregado') return [];
    const porProducto = new Map<string, ItemPedido>();
    for (const linea of pedido.items) {
      if (linea.es_bonificacion) continue;
      const pid = String(linea.producto_id);
      const previo = porProducto.get(pid);
      if (previo) previo.cantidad += Number(linea.cantidad);
      else porProducto.set(pid, { productoId: pid, cantidad: Number(linea.cantidad), precioUnitario: Number(linea.precio_unitario) });
    }
    return promosSinRegaloEnElPedido([...porProducto.values()], promoMapDelPedido, promosDelPedido);
  }, [pedido, promoMapDelPedido, promosDelPedido]);
  const promosNoPedidas = useMemo(
    () => promosSinRegaloAlAbrir.filter(p => !promosAgregadas.includes(p.promoId)),
    [promosSinRegaloAlAbrir, promosAgregadas],
  );

  const promosEliminadasSet = useMemo(
    () => new Set([...promosEliminadas.map(p => p.promoId), ...promosNoPedidas.map(p => p.promoId)]),
    [promosEliminadas, promosNoPedidas],
  );
  // El regalo que el pedido YA tiene manda sobre el default vigente de la promo.
  //
  // Al crear el pedido el admin puede elegir el producto del regalo, y eso se
  // persiste sólo como el `producto_id` de la fila de bonificación — no queda
  // fila en `pedido_sustituciones_regalo`. Al reabrir para editar, este hook
  // recalculaba desde la promo y devolvía el default de HOY: el regalo pactado
  // cambiaba de sabor. Peor, `bonifDifierenDeDB` detectaba la diferencia y
  // prendía el guardado solo, así que alcanzaba con tocar una observación para
  // persistir el cambio — con el camión ya cargado con el otro producto.
  //
  // Una promo repartida en sabores tiene VARIAS líneas: van todas como partes
  // del override, con su cantidad, así lo que se muestra es lo que se guarda.
  // Si la cantidad de la promo cambió, el reparto ya no cierra y
  // `orquestarPrecios` deja el regalo default (lo mismo que hace el server en
  // `actualizar_pedido_items`, mig 275); `conservarRepartos` lo avisa.
  //
  // #1090: la cantidad de cada parte es su CORTE (`cantidadBaseDeLinea`: la de
  // la raíz de su clave), no la de la línea. Una parte cambiada por valor
  // (Y2 → Z4 → Y3) queda en la unidad del sustituto, y con la de la línea el
  // reparto dejaba de cerrar contra la promo y se perdía en cualquier guardado.
  // Sólo se usa para ver si el reparto cierra: lo que se muestra y se compara
  // con lo guardado sale de las líneas (`conservarRepartos`).
  const overridesRegaloDelPedido = useMemo(() => {
    const overrides: Record<string, RegaloOverride> = {};
    for (const item of pedido?.items || []) {
      if (!item.es_bonificacion || item.promocion_id == null) continue;
      const key = String(item.promocion_id);
      const override = overrides[key] ?? (overrides[key] = { partes: [] });
      override.partes.push({
        productoId: String(item.producto_id),
        cantidad: cantidadBaseDeLinea(sustituciones, item.promocion_id, item.regalo_cadena_id, Number(item.cantidad)),
        descripcionRegalo: item.descripcion_regalo ?? undefined,
      });
    }
    return overrides;
  }, [pedido, sustituciones]);

  const {
    itemsFinales,
    moqMap,
    minimosProducto,
    violacionesMOQ,
    preciosResueltos,
    isLoading: promosLoading,
    promosError,
    promosCargadas,
    promoResolucion,
    pricingMap,
    promoMap,
    combos,
    combosConPrecioCambiado,
    entradasDatosPrecio,
    reintentarDatosPrecio,
  } = usePromocionPedido(itemsConPrecioBase, fechaReferenciaPromo, overridesRegaloDelPedido, promosEliminadasSet,
    undefined,
    // #1191: los combos vigentes (sin contar los de este pedido contra el tope)
    // y la foto de los que el pedido ya tiene, que se miden contra esa foto.
    // promos-B5 (decisión del dueño del 25/11): quien no es admin no le suma a un combo que
    // cambió de precio desde que se armó el pedido.
    { pedidoId: pedido?.id ? String(pedido.id) : undefined, fotos: fotosCombos, promosDelPedido,
      sumaConPrecioCambiado: !!isAdmin });

  // El cliente del pedido, con sus descuentos. Viene del embed de
  // `PEDIDO_CLIENT_COLS`; el alta (PedidosContainer) y el cambio de cliente ya
  // aplicaban el descuento y la edición no, así que un producto agregado acá
  // entraba a lista y el cliente lo pagaba de más.
  const clienteDelPedido = pedido?.cliente ?? null;

  const orquestar = useCallback(
    (carrito: ItemPedido[], sinPromos: ReadonlySet<string>) =>
      orquestarPrecios({ items: carrito, promoMap, pricingMap, promosEliminadas: sinPromos, overridesRegalo: overridesRegaloDelPedido }),
    [promoMap, pricingMap, overridesRegaloDelPedido],
  );
  // Qué productos de lo vendido iban con una promo de regalo: ésos no llevaban precio por cantidad.
  const promoDeLoVendido = useMemo(
    () => promoGuardada ?? orquestar(conPrecioBase(itemsOriginales, false), new Set(promosSinRegaloAlAbrir.map(p => p.promoId))).promoResolucion.productosConPromo,
    [promoGuardada, orquestar, conPrecioBase, itemsOriginales, promosSinRegaloAlAbrir],
  );

  // De un carrito con las promos y las escalas ya resueltas a lo que se guarda: el descuento del cliente
  // (general + por categoría; no toca los puestos a mano ni los regalos) y encima los combos (#1191), como en
  // el alta. Con `loVendidoComoEstaba`, lo que el pedido ya tenía conserva su precio, y los combos se arman
  // sobre ese precio.
  const armar = useCallback((carrito: ItemPedido[], lineas: ItemResuelto[], productosConPromo: Set<string>, loVendidoComoEstaba: boolean) => {
    const entrada = (itemsBase: ItemPedido[], sinDescuento: ItemResuelto[]) => ({
      itemsBase,
      lineas: aplicarDescuentoClienteItems(sinDescuento, productos, clienteDelPedido).items,
      productosConPromo,
      pricingMap,
      productos,
      cliente: clienteDelPedido,
    });
    const cotizado = entrada(carrito, lineas);
    if (!loVendidoComoEstaba) return { ...aplicarCombosAlPedido({ ...cotizado, combos }), sinCombos: cotizado.lineas, motivoDe: () => null };

    const deHoy = conPrecioBase(carrito, true);
    const oraculo = oraculoDeLaVenta({
      vendidas: loVendido,
      aMano: new Set([...itemsOriginales, ...carrito].filter(i => i.precioOverride).map(i => String(i.productoId))),
      ahora: cantidadesPorProducto(carrito),
      combosAcumulables: new Set(combos.filter(c => c.combinaEscalas).map(c => c.id)),
      promoAntes: promoDeLoVendido,
      promoAhora: productosConPromo,
      pricingMap,
      cotizado: crearOraculoPrecios(cotizado),
      limites: puedeEditarPrecios ? null : crearOraculoPrecios(entrada(deHoy, orquestar(deHoy, promosEliminadasSet).itemsSinDescuentoCliente)),
    });
    const conPrecioVendido = cotizado.lineas.map(l => (l.esBonificacion || l.precioOverride
      ? l
      : { ...l, precioUnitario: oraculo.precioLibre(String(l.productoId), new Map()) }));
    const resultado = aplicarCombosAlPedido({ ...cotizado, lineas: conPrecioVendido, combos, oraculo });
    const excluidas = cantidadesPorProducto(resultado.aplicados.filter(c => !c.combinaEscalas).flatMap(c => c.lineas));
    return { ...resultado, sinCombos: conPrecioVendido, motivoDe: (pid: string) => oraculo.motivo(pid, excluidas) };
  }, [productos, clienteDelPedido, pricingMap, combos, conPrecioBase, loVendido, itemsOriginales, promoDeLoVendido, puedeEditarPrecios, orquestar, promosEliminadasSet]);
  const cotizar = useCallback((carrito: ItemPedido[], loVendidoComoEstaba: boolean) => {
    const o = orquestar(carrito, promosEliminadasSet);
    return armar(carrito, o.itemsSinDescuentoCliente, o.promoResolucion.productosConPromo, loVendidoComoEstaba);
  }, [orquestar, armar, promosEliminadasSet]);

  // Lo que se muestra como total y lo que se guarda salen de acá.
  const resultadoCombos = useMemo(
    () => armar(itemsConPrecioBase, itemsFinales, promoResolucion.productosConPromo, !preciosDeHoy),
    [armar, itemsConPrecioBase, itemsFinales, promoResolucion, preciosDeHoy],
  );
  const resultadoDeHoy = useMemo(
    () => (preciosDeHoy ? resultadoCombos : cotizar(itemsConPrecioDeHoy, false)),
    [preciosDeHoy, resultadoCombos, cotizar, itemsConPrecioDeHoy],
  );
  // Todo renglón que ya estaba y cambia de precio con este guardado lo dice: nunca en silencio.
  const cambiosPrecio = useMemo(
    () => cambiosDePrecio(loVendido, resultadoCombos.lineas, resultadoCombos.motivoDe),
    [loVendido, resultadoCombos],
  );
  const valenOtroPrecioHoy = useMemo(
    () => distintosDeHoy(loVendido, resultadoCombos.lineas, resultadoDeHoy.lineas),
    [loVendido, resultadoCombos, resultadoDeHoy],
  );
  const pasaAPreciosDeHoy = preciosDeHoy && cambiosPrecio.size > 0;
  const totalFinal = resultadoCombos.total;

  // #1194: la sugerencia de combos. La cotización de lo agregado repite el
  // camino de arriba (orquestación sin cliente, descuento del cliente, combos)
  // para que el ahorro prometido sea el que va a dar este pedido. El stock de
  // la edición cuenta las unidades que el pedido ya reservó, como
  // `handleCantidadChange`.
  const [combosDescartados, setCombosDescartados] = useState<ReadonlySet<string>>(() => new Set());
  const { politicas } = usePoliticasComercialesQuery();
  const mostrarSinStock = politicas.mostrarSinStock;
  // #1514 (decisión del dueño): quien no es admin (el encargado) mueve la fecha del
  // pedido de hoy hasta los días hacia atrás de la política, como en el alta; el server
  // lo rechaza igual. Sólo cuando la cambia: un pedido más viejo que el piso se sigue
  // editando sin tocarle la fecha.
  const fechaPedidoCambio = !!fecha && fecha !== (pedido?.fecha || '');
  const fechaFueraDeRango = !isAdmin && puedeEditarFechaPedido && fechaPedidoCambio
    ? fechaPedidoFueraDeRango(fecha, politicas.diasAtrasFechaPedido)
    : null;
  const mensajeFechaFueraDeRango = fechaFueraDeRango?.tipo === 'futura'
    ? 'La fecha del pedido no puede ser posterior a hoy. Si se entrega más adelante, cambiá la fecha programada de entrega.'
    : fechaFueraDeRango?.tipo === 'anterior'
      ? mensajeFechaAnteriorAlPiso(fechaFueraDeRango.piso, fechaFueraDeRango.dias)
      : null;
  // 1598 (L6 #1603): la fecha de una entrega ya hecha tiene piso y techo (`fechaEntrega.ts`, espejo
  // de `_fecha_entrega_fuera_de_rango`). El server sólo la juzga cuando el día cambia: un pedido con
  // la entrega más vieja que el piso se sigue editando sin tocarla.
  const reglaEntrega = { esAdmin: !!isAdmin, diasAtras: politicas.diasAtrasFechaPedido };
  const rangoEntrega = rangoFechaEntrega(reglaEntrega);
  const errorFechaEntrega = puedeEditarFechas && pedidoEntregado && fechaEntrega && fechaEntrega !== fechaEntregaOriginal
    ? errorDeFechaEntrega(fechaEntrega, reglaEntrega)
    : null;
  const sugerenciasCombos = useMemo(() => {
    if (combos.length === 0 || itemsConPrecioBase.length === 0) return [];
    const porId = new Map(productos.map(p => [String(p.id), p]));
    return sugerirCombos({
      items: itemsConPrecioBase,
      combos,
      actual: resultadoCombos,
      cotizar: otros => cotizar(otros, !preciosDeHoy),
      precioDe: pid => Number(porId.get(pid)?.precio ?? 0),
      puedeAgregar: (pid, _agregar, total) => {
        const p = porId.get(pid);
        const reservadas = itemsOriginales.find(o => String(o.productoId) === pid)?.cantidad || 0;
        return !!p
          && esProductoMostrable(p, { mostrarSinStock })
          && Number(p.stock) + reservadas >= total
          && total >= obtenerMOQ(pid, minimosProducto)
          // #1774: no sugerir lo que dejaría el pedido trabado por la venta de a N (salvo VB y admin).
          && (isAdmin || esTipoVB(pedido?.tipo_factura) || !(Number(p.venta_de_a) > 1 && total % Number(p.venta_de_a) !== 0));
      },
      descartados: combosDescartados,
    });
  }, [combos, itemsConPrecioBase, productos, cotizar, preciosDeHoy, resultadoCombos, itemsOriginales, mostrarSinStock, minimosProducto, combosDescartados, isAdmin, pedido?.tipo_factura]);
  const agregarSugerencia = (s: SugerenciaCombo): void => {
    setErrorStock(null);
    for (const a of s.agregar) {
      const enCarrito = items.find(i => String(i.productoId) === a.productoId && !i.precioOverride);
      if (enCarrito) {
        setItems(prev => prev.map(i => (String(i.productoId) === a.productoId && !i.precioOverride
          ? { ...i, cantidad: i.cantidad + a.cantidad }
          : i)));
      } else {
        const producto = productos.find(p => String(p.id) === a.productoId);
        if (!producto) continue;
        setItems(prev => [...prev, {
          productoId: producto.id,
          nombre: producto.nombre,
          cantidad: a.cantidad,
          precioUnitario: producto.precio,
          cantidadOriginal: 0,
          esNuevo: true,
        }]);
      }
    }
  };
  // Las líneas de combo de cada producto, para mostrarlas en su fila.
  const lineasComboPorProducto = useMemo(() => {
    const map = new Map<string, typeof resultadoCombos.lineas>();
    for (const l of resultadoCombos.lineas) {
      if (!l.comboId) continue;
      const pid = String(l.productoId);
      map.set(pid, [...(map.get(pid) ?? []), l]);
    }
    return map;
  }, [resultadoCombos]);

  // Qué % de descuento del cliente le tocó a cada producto y si salió de una
  // regla por categoría. Es el contexto que `construirOrigenPrecioItems` necesita
  // para distinguir 'desc_cliente' de 'desc_categoria' en vez de caer a 'lista'.
  const { descuentoClientePct, descuentoPorCategoria } = useMemo(() => {
    const pct = new Map<string, number>();
    const porCategoria = new Set<string>();
    if (clienteDelPedido) {
      for (const item of items) {
        const pid = String(item.productoId);
        const producto = productos.find(p => String(p.id) === pid);
        const p = resolverDescuentoPctCliente(clienteDelPedido, producto?.categoria);
        if (p > 0) {
          pct.set(pid, p);
          if (esDescuentoDeCategoria(clienteDelPedido, producto?.categoria)) porCategoria.add(pid);
        }
      }
    }
    return { descuentoClientePct: pct, descuentoPorCategoria: porCategoria };
  }, [items, productos, clienteDelPedido]);

  const hayPromosQuitadas = promosEliminadas.length > 0;

  // VTA-2 (#1543): si se van a guardar ítems, las líneas de regalo salen de
  // `bonificacionesCalculadas`, que sin el promoMap queda vacía; y
  // `actualizar_pedido_items` borra y reinserta todo, o sea que el pedido perdería
  // sus regalos. Con la consulta de promos cargando o caída no se manda nada. Guardar
  // sólo fecha o notas no pasa por acá. `reintentarPromos` es el refetch del mismo
  // promoMap (misma clave que usa usePromocionPedido).
  const guardaItems = ((itemsModificados && puedeEditarItems) || hayPromosQuitadas) && !pedidoEntregado && !!onSaveItems;
  const promosNoListas = promosLoading || promosError || !promosCargadas;
  // FRV-2 (#1559): lo mismo para el resto de lo que arma el precio. `actualizar_pedido_items`
  // borra y reinserta las líneas, y sin la foto de combos del pedido un combo vencido
  // desaparece: sus líneas viajan a precio suelto. Las escalas, los mínimos y los combos
  // vigentes caídos dan la misma cuenta a lista. Las promos siguen con su aviso (VTA-2).
  const opcionesMotivoDatos = { bloqueaSinSenal: true };
  const datosPrecio = resumirDatosDePrecio([
    ...entradasDatosPrecio.filter(e => e.nombre !== 'las promociones'),
    ...(pedido?.id ? [entradaDeConsulta('los combos del pedido', fotosCombosQuery)] : []),
    // H3 de la revisión de C2 (#1603): si las sustituciones del pedido no cargan, `data`
    // queda en [] sin «cargando» y el regalo viajaba como el producto final con la cantidad
    // de la promo: el server lo leía como la línea de hoy (1592-b1) y lo rechazaba, o lo
    // guardaba sin su cadena. Sin ellas no se guardan los ítems: se ofrece reintentar.
    ...(pedido?.id ? [entradaDeConsulta('los cambios de regalo del pedido', sustitucionesQuery)] : []),
  ]);
  const motivoDatosPrecio = motivoDatosDePrecio(datosPrecio, opcionesMotivoDatos);
  const sePuedeReintentarDatosPrecio = sePuedeReintentarDatos(datosPrecio, opcionesMotivoDatos);
  const reintentarDatos = () => {
    reintentarDatosPrecio();
    void fotosCombosQuery.refetch?.();
    void sustitucionesQuery.refetch?.();
  };
  const esperandoPromos = guardaItems && (promosNoListas || motivoDatosPrecio !== null);

  // Mínimos de venta incumplidos (mig 147/169). Bloquean Guardar como en
  // ModalPedido: sin esto el trigger `validar_minimo_venta_item` aborta el
  // guardado ENTERO —fechas y notas incluidas— del lado del server.
  // Sólo aplica donde los items son editables: un pedido entregado puede tener
  // líneas por debajo de un mínimo que subió después, y eso no puede impedir
  // corregirle la fecha de entrega.
  // #1559 (CAT-3): la política rige el alta. Un producto que el pedido ya tenía
  // debajo de un mínimo que subió después no traba la edición mientras no baje;
  // el nuevo y el que baja, sí. Es la regla del server (validar_minimo_venta_item).
  const cantidadesOriginales = cantidadesPorProducto(itemsOriginales);
  const bloqueoMOQ = puedeEditarItems && !pedidoEntregado
    ? moqQueBloqueaLaEdicion(
        violacionesMOQ,
        cantidadesOriginales,
      )
    : [];
  // El piso de la cantidad de cada producto sale de esa misma regla (H1 de la revisión de B23): un
  // renglón viejo debajo del mínimo de hoy no se pone en rojo mientras no baje de lo que tenía.
  const pisoDeVenta = (productoId: string): number =>
    pisoDeVentaEnLaEdicion(productoId, moqMap.get(String(productoId)) || 1, cantidadesOriginales);

  // Venta de a N (#1774): el + y el − van de a N para todos. La regla rige como el mínimo: no para el
  // vale blanco ni para el admin (D2), y no es retroactiva: un producto que el pedido ya tenía con una
  // cantidad que no es múltiplo (el paso cambió después) no traba mientras no cambie. Es la regla del
  // server (validar_venta_de_a_item).
  const pasos = useMemo(() => pasosDeProductos(productos), [productos]);
  const pasoExento = isAdmin || esTipoVB(pedido?.tipo_factura);
  const bloqueoPaso = puedeEditarItems && !pedidoEntregado && !pasoExento
    ? pasoQueBloqueaLaEdicion(validarPasoPedido(items, pasos), cantidadesOriginales)
    : [];

  // Quitar una promo del pedido (con alerta). Se aplica al guardar: la promo
  // excluida no genera bonificación y el RPC borra su regalo + restaura stock.
  const handleQuitarPromo = (promoId: string, promoNombre: string): void => {
    setConfirmConfig({
      visible: true,
      tipo: 'warning',
      titulo: 'Quitar promoción',
      mensaje: `¿Quitar la promoción "${promoNombre}" de este pedido? Al guardar se elimina la bonificación y se restaura el stock si corresponde.`,
      onConfirm: () => {
        setConfirmConfig(null);
        setPromosEliminadas(prev =>
          prev.some(p => p.promoId === promoId) ? prev : [...prev, { promoId, promoNombre }],
        );
      },
    });
  };

  const handleRestaurarPromo = (promoId: string): void => {
    setPromosEliminadas(prev => prev.filter(p => p.promoId !== promoId));
  };

  // PRM-2: el usuario pide el regalo de una promo que el pedido no tenía.
  const handleAgregarPromo = (promoId: string): void => {
    setPromosAgregadas(prev => (prev.includes(promoId) ? prev : [...prev, promoId]));
  };

  // Mapa de precios resueltos para mostrar en cada item no-bonif: el de la
  // parte suelta, que es el que se persiste. Si va entero en combos, el que
  // tendría sin ellos (el del combo se muestra aparte).
  const preciosResueltosMap = useMemo(() => {
    const sueltos = new Map(resultadoCombos.lineas.filter(l => !l.esBonificacion && !l.comboId).map(l => [String(l.productoId), l.precioUnitario]));
    const sinCombos = new Map(resultadoCombos.sinCombos.filter(l => !l.esBonificacion).map(l => [String(l.productoId), l.precioUnitario]));
    const map = new Map<string, number>();
    for (const item of items) {
      const pid = String(item.productoId);
      const precio = item.precioOverride ? item.precioUnitario : (sueltos.get(pid) ?? sinCombos.get(pid));
      if (precio !== undefined) map.set(item.productoId, precio);
    }
    return map;
  }, [resultadoCombos, items]);

  // Bonificaciones calculadas para mostrar como filas read-only.
  //
  // Un regalo sustituido se MUESTRA (y se compara contra lo guardado) con la
  // cadena de sustituciones ya aplicada: el producto final y la cantidad
  // convertida. Pero se ENVIA como lo calcula la promo, con el producto con el
  // que arranco la cadena: el trigger del server es el que aplica la
  // sustitucion. Mandar el sustituto ya aplicado (#965) le borraba la
  // descripcion a la linea, perdia la cantidad convertida por valor y se
  // quedaba en el primer eslabon de una cadena A→P→Q.
  //
  // Y un regalo repartido en sabores (mig 275, #831) son VARIAS lineas de la
  // misma promo: el resolver devuelve una sola, asi que si la cantidad total
  // de la promo no cambio se muestran y se guardan las lineas que ya estaban.
  // H2 de la segunda revisión de C2: el server mide el regalo cambiado contra el corte guardado
  // de su línea (`regalo_corte`), que el front lee por RPC. Sin ese dato la pantalla no avisa
  // antes: decide el server, y su rechazo muestra el mismo aviso.
  // La RPC `regalo_corte_de_linea` es de admin y encargado; para el resto, o si falla, null.
  const idsConCadena = (pedido?.items ?? [])
    .filter(i => i.es_bonificacion && i.regalo_cadena_id && i.id != null)
    .map(i => String(i.id))
    .join(',');
  const [cortesGuardados, setCortesGuardados] = useState<Map<string, number | null>>(() => new Map());
  useEffect(() => {
    if (!idsConCadena) return;
    let vigente = true;
    void Promise.all(idsConCadena.split(',').map(async (id): Promise<[string, number | null]> => {
      try {
        const { data, error } = await supabase.rpc('regalo_corte_de_linea', { p_pedido_item_id: Number(id) });
        const corte = Number(data);
        return [id, !error && data != null && Number.isFinite(corte) && corte > 0 ? corte : null];
      } catch {
        return [id, null];
      }
    })).then(pares => { if (vigente) setCortesGuardados(new Map(pares)); });
    return () => { vigente = false; };
  }, [idsConCadena]);
  // N1 (tanda 6 bis de #1603): el regalo de referencia de cada promo repartida en sabores (la
  // RPC `regalo_referencia_de_linea`, de admin y encargado), para saber si un reparto que deja
  // de cerrar puede volver a la raíz de sus líneas. Sin el dato queda el regalo de hoy.
  const lineasDeReparto = useMemo(() => {
    const porPromo = new Map<string, number>();
    for (const i of pedido?.items ?? []) {
      if (i.es_bonificacion && i.promocion_id != null) {
        porPromo.set(String(i.promocion_id), (porPromo.get(String(i.promocion_id)) ?? 0) + 1);
      }
    }
    return [...porPromo].filter(([, n]) => n > 1).map(([promo]) => {
      const primera = primeraLineaDeLaPromo(pedido?.items ?? [], promo);
      return `${promo}:${primera?.id ?? ''}`;
    }).filter(par => !par.endsWith(':')).join(',');
  }, [pedido]);
  const [referenciasDeReparto, setReferenciasDeReparto] = useState<Map<string, string | null>>(() => new Map());
  useEffect(() => {
    if (!lineasDeReparto) return;
    let vigente = true;
    void Promise.all(lineasDeReparto.split(',').map(async (par): Promise<[string, string | null]> => {
      const [promo, id] = par.split(':');
      try {
        const { data, error } = await supabase.rpc('regalo_referencia_de_linea', { p_pedido_item_id: Number(id) });
        return [promo, error ? null : (regaloReferenciaDeRpc(data)?.productoId ?? null)];
      } catch {
        return [promo, null];
      }
    })).then(pares => { if (vigente) setReferenciasDeReparto(new Map(pares)); });
    return () => { vigente = false; };
  }, [lineasDeReparto]);
  const { bonificacionesCalculadas, repartosPerdidos } = useMemo(() => {
    // promos-B6 (tanda 6 de #1603, decisión del dueño del 24/11): el regalo de una promo que
    // ya no rige se conserva pero no crece, como mide el server (regalo_fuera_de_promo). Lo
    // guardado, en cortes. El admin no tiene ese tope. Una promo con varias líneas (un reparto
    // que se conserva) no creció: sólo se mira la de una línea.
    const bonifsPorPromo = new Map<string, number>();
    for (const i of itemsFinales) {
      if (i.esBonificacion) bonifsPorPromo.set(String(i.promoId), (bonifsPorPromo.get(String(i.promoId)) ?? 0) + 1);
    }
    const hoy = fechaLocalISO();
    const sinCrecer = (bonif: { promoId?: string | number | null; cantidad: number }): number => {
      if (isAdmin || bonif.promoId == null || bonifsPorPromo.get(String(bonif.promoId)) !== 1) return bonif.cantidad;
      const conservado = (pedido?.items ?? [])
        .filter(i => i.es_bonificacion && String(i.promocion_id) === String(bonif.promoId))
        .reduce((s, i) => s + cantidadBaseDeLinea(sustituciones, i.promocion_id, i.regalo_cadena_id, Number(i.cantidad)), 0);
      return regaloQueNoCrece({
        cantidad: bonif.cantidad,
        promo: promociones.find(p => String(p.id) === String(bonif.promoId)) ?? null,
        fechaPedido: pedido?.fecha ? String(pedido.fecha).slice(0, 10) : null,
        hoy,
        conservado,
      });
    };
    const calculadas = itemsFinales
      .filter(i => i.esBonificacion)
      .map(bonifResuelta => ({ ...bonifResuelta, cantidad: sinCrecer(bonifResuelta) }))
      .map(bonif => {
        // #1057: la cadena de la línea, no la de toda la promo.
        const cadenaId = cadenaDelRegalo(pedido?.items ?? [], sustituciones, bonif.promoId, bonif.productoId);
        const { envio, muestra } = regaloParaEditar(sustituciones, bonif.promoId, cadenaId, bonif.productoId, bonif.cantidad);
        const regaloPromo = productos.find(p => String(p.id) === envio.productoId);
        // H1 (decisión del dueño del 19/11): el regalo que el usuario volvió a su producto se
        // muestra y viaja como el regalo de la promo, con lo que da ahora, sin el cambio.
        const alOriginal = muestra.productoId !== envio.productoId
          && regalosAlOriginal.includes(String(bonif.promoId));
        if (alOriginal) {
          return {
            productoId: envio.productoId,
            nombre: regaloPromo?.nombre || bonif.promoNombre || 'Regalo',
            cantidad: envio.cantidad,
            promoNombre: bonif.promoNombre,
            promocionId: bonif.promoId,
            esSustituido: false,
            productoIdEnvio: envio.productoId,
            cantidadEnvio: envio.cantidad,
            regaloOriginal: true,
            sustitutoCaro: false,
            nombreRegaloPromo: regaloPromo?.nombre ?? null,
          };
        }
        const producto = productos.find(p => String(p.id) === muestra.productoId);
        // H1: ¿el sustituto de otro rubro pasa a valer más que lo que da la promo ahora?
        const lineasDeLaPromo = (pedido?.items ?? []).filter(i => i.es_bonificacion
          && String(i.promocion_id) === String(bonif.promoId));
        const lineaGuardada = lineasDeLaPromo.find(i => String(i.producto_id) === muestra.productoId
          && (i.regalo_cadena_id ?? null) === (cadenaId ?? null));
        // Sin ninguna línea de la promo, el regalo se cayó y vuelve con la cadena enganchada:
        // el server lo mide como que bajó (H1 de la segunda revisión de C2). Con la línea, su
        // corte guardado si se pudo leer; si no, no se sabe (null) y no se avisa antes.
        const corteGuardado = lineasDeLaPromo.length === 0
          ? Number.POSITIVE_INFINITY
          : lineaGuardada?.id != null ? (cortesGuardados.get(String(lineaGuardada.id)) ?? null) : null;
        const sustitutoCaro = muestra.productoId !== envio.productoId && regaloSustitutoCaro({
          esAdmin: !!isAdmin,
          regalo: regaloPromo,
          sustituto: producto,
          corteNuevo: envio.cantidad,
          corteGuardado,
          cantidadSustituto: muestra.cantidad,
          porLinea: promoInfoMap.get(String(bonif.promoId))?.mueveStock ?? false,
        });
        return {
          productoId: muestra.productoId,
          nombre: producto?.nombre || bonif.promoNombre || 'Regalo',
          cantidad: muestra.cantidad,
          promoNombre: bonif.promoNombre,
          promocionId: bonif.promoId,
          esSustituido: muestra.productoId !== envio.productoId,
          productoIdEnvio: envio.productoId,
          cantidadEnvio: envio.cantidad,
          regaloOriginal: false,
          sustitutoCaro,
          nombreRegaloPromo: regaloPromo?.nombre ?? null,
        };
      });
    const { bonificaciones, repartosPerdidos: perdidos } = conservarRepartos(
      calculadas,
      (pedido?.items ?? []).filter(i => i.es_bonificacion),
      (linea, plantilla) => {
        const productoId = String(linea.producto_id);
        const producto = productos.find(p => String(p.id) === productoId);
        return {
          ...plantilla,
          productoId,
          nombre: producto?.nombre || plantilla.nombre,
          cantidad: Number(linea.cantidad),
          esSustituido: true,
          // Las lineas de un reparto viajan con su producto y su CORTE (#1090):
          // el server suma los cortes, ve que el reparto cierra y conserva las
          // lineas que tiene, con su cantidad real.
          productoIdEnvio: productoId,
          cantidadEnvio: cantidadBaseDeLinea(sustituciones, linea.promocion_id, linea.regalo_cadena_id,
            Number(linea.cantidad)),
          // Un reparto conservado va tal cual (el server no lo mide).
          regaloOriginal: false,
          sustitutoCaro: false,
        };
      },
      // #1090: el reparto se compara contra la promo en cortes, como el server.
      linea => cantidadBaseDeLinea(sustituciones, linea.promocion_id, linea.regalo_cadena_id, Number(linea.cantidad)),
    );
    // N1 (tanda 6 bis de #1603), decisión del dueño: el regalo del pedido es el que la promo
    // daba cuando nació. Un reparto que ya no cierra vuelve a ESE regalo (la raíz de sus
    // líneas), no al que la promo da hoy: si el admin cambió el regalo de la promo (R por P),
    // la edición pasaba R a P sin que nadie lo pidiera. Sólo si la raíz es la referencia o de
    // su rubro, que es lo que el server acepta; si no, el de hoy, como en la 545.
    const conRegaloDelPedido = bonificaciones.map(b => {
      if (b.promocionId == null || !perdidos.includes(String(b.promocionId))) return b;
      const refId = referenciasDeReparto.get(String(b.promocionId)) ?? null;
      const pid = regaloDelPedidoParaPromo(pedido?.items ?? [], sustituciones, b.promocionId,
        refId ? productos.find(p => String(p.id) === refId) : null,
        id => productos.find(p => String(p.id) === id));
      if (!pid || pid === String(b.productoId)) return b;
      const producto = productos.find(p => String(p.id) === pid);
      return { ...b, productoId: pid, productoIdEnvio: pid, nombre: producto?.nombre || b.nombre, esSustituido: false };
    });
    return { bonificacionesCalculadas: conRegaloDelPedido, repartosPerdidos: perdidos };
  }, [itemsFinales, productos, sustituciones, pedido, regalosAlOriginal, isAdmin, promoInfoMap, cortesGuardados, promociones, referenciasDeReparto]);

  // H1: lo que el aviso tiene que decir, antes de tocar Guardar (con lo que el modal sabe) o
  // con el rechazo del server. Nada se cambia solo: el usuario elige volver al regalo de la
  // promo o dejar el pedido como estaba.
  const regalosCaros = bonificacionesCalculadas.filter(b => b.sustitutoCaro);
  const volverRegalosAlOriginal = (promos: string[]): void => {
    // H4 de la segunda revisión de C2 (decisión del dueño: «si no hay stock no se regala»): si
    // el regalo de la promo no tiene stock para lo que da ahora, no se puede volver a él; el
    // aviso lo dice y ofrece sólo dejar el pedido como estaba.
    const sinStock = bonificacionesCalculadas.filter(b => promos.includes(String(b.promocionId))
      && b.esSustituido
      && (promoInfoMap.get(String(b.promocionId))?.mueveStock ?? false)
      && Number(productos.find(p => String(p.id) === b.productoIdEnvio)?.stock ?? Infinity) < b.cantidadEnvio);
    if (sinStock.length > 0) {
      setRechazoRegaloCaro({
        mensaje: sinStock.map(b => {
          const stock = Number(productos.find(p => String(p.id) === b.productoIdEnvio)?.stock ?? 0);
          return `«${b.nombreRegaloPromo ?? 'el regalo de la promo'}» no tiene stock para volver al regalo original (hay ${stock} y hacen falta ${b.cantidadEnvio})`;
        }).join('; ') + '. Si no hay stock no se regala: dejá el pedido como estaba.',
        promos,
        sinStock: true,
      });
      return;
    }
    setRegalosAlOriginal(prev => Array.from(new Set([...prev, ...promos])));
    setRechazoRegaloCaro(null);
    setErrorValidacion('');
  };

  // #1283: el cupo se mide en cortes, y una línea sustituida muestra otra unidad.
  const { data: cuposPromo } = usePromoCuposQuery(pedido?.id ? String(pedido.id) : undefined);
  const avisosCupo = useMemo(
    () => avisosDeCupo(cuposPromo, bonificacionesCalculadas.map(b => ({
      promocionId: b.promocionId,
      promoNombre: b.promoNombre,
      cantidad: b.cantidadEnvio,
    }))),
    [cuposPromo, bonificacionesCalculadas],
  );

  // Detectar si las bonificaciones recalculadas difieren de las que estaban
  // guardadas en el pedido. Si difieren, hay que marcar "modificado" para que
  // el user vea el nuevo total y pueda guardar (arregla pedidos con promos
  // obsoletas por edición previa sin recálculo).
  const bonifDifierenDeDB = useMemo(() => {
    // En un pedido entregado los items son de sólo lectura, así que una promo
    // que se desactivó DESPUÉS de la entrega hacía que las bonificaciones
    // recalculadas (ninguna) difirieran de las guardadas: se prendía
    // `itemsModificados`, `doGuardar` llamaba a actualizar_pedido_items, el
    // server contestaba "No se puede editar un pedido ya entregado" y el cambio
    // de fecha_entrega o de notas se perdía con él.
    if (pedidoEntregado) return false;
    if (promosLoading || sustitucionesCargando || !promoMapDelPedidoListo || !pedido?.items || items.length === 0) return false;
    // Sin las sustituciones (la consulta falló) los regalos salen sin su cambio y diferirían de lo
    // guardado: eso prendía `itemsModificados` y frenaba hasta guardar una nota. No se compara.
    if (sustitucionesQuery.data == null) return false;
    const originales = pedido.items.filter(i => i.es_bonificacion);
    if (originales.length !== bonificacionesCalculadas.length) return true;
    const mapOrig = new Map(originales.map(b => [String(b.producto_id), b.cantidad]));
    for (const b of bonificacionesCalculadas) {
      if (mapOrig.get(String(b.productoId)) !== b.cantidad) return true;
    }
    return false;
  }, [pedidoEntregado, promosLoading, sustitucionesCargando, promoMapDelPedidoListo, pedido, items, bonificacionesCalculadas, sustitucionesQuery.data]);

  // Cargo de envío (mig 389, #1220): lo fijó el servidor al crear. pedidos.total
  // lo incluye, `totalFinal` no. cargo_2_edicion: si la edición cruza la franja
  // se reconsidera (cargoTrasEdicion, espejo de la regla del server): para el
  // preventista se muestra lo que va a quedar; para el admin o el encargado, el
  // de ahora hasta que decida. Sin `cargo_envio_estado` (antes de la migración)
  // el pedido es 'no_aplica' y conserva su cargo, como hacía la 389.
  const cargoEnvioPedido = Number(pedido?.cargo_envio) || 0;
  const estadoEnvio: CargoEnvioEstado = pedido?.cargo_envio_estado ?? 'no_aplica';
  const reglaEnvio = reglaMinimoDe(politicas);
  const totalProductosGuardado = ventaDePedido({ total: Number(pedido?.total) || 0, cargo_envio: cargoEnvioPedido });
  const totalItems = itemsModificados ? totalFinal : totalProductosGuardado;
  const cargoTrasEditar = itemsModificados
    ? cargoTrasEdicion({
        estado: estadoEnvio, cargoActual: cargoEnvioPedido, totalViejo: totalProductosGuardado,
        totalNuevo: totalItems, regla: reglaEnvio, esPreventista, decision: null,
      }).cargo
    : cargoEnvioPedido;
  const cargoEnvioVigente = totalItems > 0 ? cargoTrasEditar : 0;
  const total = totalItems + cargoEnvioVigente;
  // El desglose aparece si hay envío, o si el pedido lo tenía y la edición se lo
  // saca. Una sucursal que nunca cobró envío no ve la palabra.
  const mostrarDesgloseEnvio = cargoEnvioVigente > 0 || cargoEnvioPedido > 0;
  // #1191: los combos que el pedido va a llevar, para el resumen del total.
  const combosDelPedido = itemsModificados || hayPromosQuitadas ? resultadoCombos.aplicados : [];

  // Detectar si hubo cambios en items (cantidad, precio, agregados o eliminados)
  useEffect(() => {
    if (itemsOriginales.length === 0) {
      // Un pedido sin líneas de venta: lo agregado tampoco se pisa con un refresco.
      lineasTocadasRef.current = items.length > 0;
      setLineasTocadas(items.length > 0);
      return;
    }

    const cambios = pasaAPreciosDeHoy || items.length !== itemsOriginales.length ||
      items.some((item) => {
        const original = itemsOriginales.find(o => o.productoId === item.productoId);
        if (!original) return true; // item nuevo
        if (original.cantidad !== item.cantidad) return true;
        // El override puede venir precargado (precio negociado/regalo) sin ser un
        // cambio del usuario: solo cuenta si difiere del estado original.
        if (Boolean(item.precioOverride) !== Boolean(original.precioOverride)) return true;
        if (Math.abs((original.precioUnitario ?? 0) - (item.precioUnitario ?? 0)) > 0.001) return true;
        return false;
      }) ||
      itemsOriginales.some(o => !items.find(i => i.productoId === o.productoId));

    lineasTocadasRef.current = cambios;
    setLineasTocadas(cambios);
    setItemsModificados(cambios || bonifDifierenDeDB);
  }, [items, itemsOriginales, bonifDifierenDeDB, pasaAPreciosDeHoy]);

  // Productos disponibles para AGREGAR. Sólo filtra esta lista: los ítems ya
  // cargados siguen resolviendo nombre y precio aunque su producto se haya
  // desactivado después. El agotado se ve deshabilitado si la política
  // `mostrarSinStock` está prendida (mismo criterio que ModalPedido). La
  // política se lee más arriba: la usa también la sugerencia de combos.
  const coincidencias = useMemo(() => {
    if (!busquedaProducto.trim()) return [];
    return buscarProductos(
      productos.filter(p => !items.find(i => i.productoId === p.id) && esProductoMostrable(p, { mostrarSinStock })),
      busquedaProducto,
    );
  }, [productos, items, busquedaProducto, mostrarSinStock]);
  const productosDisponibles = coincidencias.slice(0, 10);
  const coincidenciasDeMas = coincidencias.length - productosDisponibles.length;

  // Funciones para editar items
  const handleCantidadChange = (productoId: string, delta: number): void => {
    setErrorStock(null);
    setItems(prev => prev.map(item => {
      if (item.productoId === productoId) {
        const paso = pasos.get(String(productoId));
        const nuevaCantidad = delta > 0
          ? Math.max(pisoDeVenta(productoId), sumarDeA(item.cantidad, paso))
          : restarDeA(item.cantidad, paso, pisoDeVenta(productoId));
        // Verificar stock disponible
        const producto = productos.find(p => p.id === productoId);
        const cantidadOriginal = itemsOriginales.find(o => o.productoId === productoId)?.cantidad || 0;
        const stockDisponible = (producto?.stock || 0) + cantidadOriginal;

        if (nuevaCantidad > stockDisponible) {
          setErrorStock(`Stock insuficiente para "${item.nombre}". Disponible: ${stockDisponible}`);
          return item;
        }
        return { ...item, cantidad: nuevaCantidad };
      }
      return item;
    }));
  };

  // Setea la cantidad tipeada (el input editable). El mínimo de venta y el stock disponible los pone
  // el campo en rojo, con su motivo (B23): lo que llega ya los cumple, y acá no se recorta nada.
  const handleCantidadSet = (productoId: string, value: number): void => {
    setErrorStock(null);
    setItems(prev => prev.map(item => (item.productoId === productoId ? { ...item, cantidad: value } : item)));
  };

  const handleEliminarItem = (productoId: string): void => {
    setItems(prev => prev.filter(item => item.productoId !== productoId));
  };

  const handlePrecioChange = (productoId: string, nuevoPrecio: number): void => {
    if (nuevoPrecio <= 0) return;
    setItems(prev => prev.map(item =>
      item.productoId === productoId
        ? { ...item, precioUnitario: nuevoPrecio, precioOverride: true }
        : item
    ));
  };

  // Confirma el precio en edicion. Se invoca desde Enter, blur y el boton ✓.
  // El boton es clave en mobile: el `onBlur` en touch no siempre dispara de
  // forma confiable, asi que damos una via explicita para commitear el valor.
  const commitEditingPrice = (): void => {
    if (editingPriceId == null) return;
    if (cancelandoPrecioRef.current) return;
    // Lo que no se entiende (o un precio 0) queda abierto, en rojo y con el motivo: ni Enter, ni el
    // botón, ni tocar afuera lo descartan en silencio (B20, como el alta).
    if (motivoPrecioTipeado(editingPriceValue)) return;
    const newPrice = parsePrecio(editingPriceValue);
    if (newPrice > 0) handlePrecioChange(editingPriceId, newPrice);
    setEditingPriceId(null);
  };

  const handleAgregarProducto = (producto: ProductoDB): void => {
    // Del catálogo completo (`minimosProducto`), NO de `moqMap`: ese sólo cubre
    // lo que ya está en el carrito, así que un producto todavía no agregado daba
    // undefined y entraba con cantidad 1 — en violación de su propio mínimo y
    // reventando el guardado entero contra `validar_minimo_venta_item`.
    // Mismo criterio que ModalPedido.
    const cantidadInicial = cantidadInicialDeA(obtenerMOQ(String(producto.id), minimosProducto), pasos.get(String(producto.id)));
    // El precio entra a lista a propósito: el descuento del cliente y la escala
    // mayorista los aplica el pipeline (usePromocionPedido →
    // aplicarDescuentoClienteItems → preciosResueltosMap), que es lo que se
    // muestra y lo que se persiste. Fijarlo acá lo congelaría.
    setItems(prev => [...prev, {
      productoId: producto.id,
      nombre: producto.nombre,
      cantidad: cantidadInicial,
      precioUnitario: producto.precio,
      cantidadOriginal: 0,
      esNuevo: true
    }]);
    setBusquedaProducto('');
    setMostrarBuscador(false);
  };

  const conGuardadoUnico = async (fn: () => Promise<void>): Promise<void> => {
    if (guardandoRef.current) return;
    guardandoRef.current = true;
    setGuardandoLocal(true);
    try {
      await fn();
    } finally {
      guardandoRef.current = false;
      setGuardandoLocal(false);
    }
  };

  const handleGuardar = (): Promise<void> => conGuardadoUnico(guardarSinGuard);

  const guardarSinGuard = async (): Promise<void> => {
    // H5 de la segunda lente: con un número en rojo (el precio del admin abierto, una cantidad) no
    // se guarda el pedido.
    if (ilegibles.hay) return;
    setErrorValidacion('');
    setErrorStock(null);

    // Validar con Zod (solo notas)
    const result = validate({ notas });
    if (!result.success) {
      const firstError = Object.values(result.errors || {})[0] || 'Error de validación';
      setErrorValidacion(firstError);
      return;
    }

    // #1514: la fecha del pedido fuera del piso o del techo no se manda.
    if (mensajeFechaFueraDeRango) {
      setErrorValidacion(mensajeFechaFueraDeRango);
      return;
    }

    if (errorFechaEntrega) {
      setErrorValidacion(errorFechaEntrega);
      return;
    }

    // Si cambió la fecha_entrega (admin/encargado + pedido entregado), consultar control de rendición
    const fechaEntregaCambio = puedeEditarFechas && pedidoEntregado && fechaEntrega && fechaEntrega !== fechaEntregaOriginal;
    if (fechaEntregaCambio && pedido?.transportista_id) {
      try {
        const transportistaId = pedido.transportista_id;
        const estadoDe = async (dia: string) => {
          const [control, cerrado] = await Promise.all([
            consultarControl(transportistaId, dia),
            controlCerrado(transportistaId, dia),
          ]);
          return { dia, ...control, cerrado };
        };
        const dias = await Promise.all(
          (fechaEntregaOriginal ? [fechaEntregaOriginal, fechaEntrega] : [fechaEntrega]).map(estadoDe)
        );
        const quien = (d: { controlada_por_nombre: string | null }) => d.controlada_por_nombre || 'un usuario';
        const cerrados = dias.filter(d => d.cerrado);
        if (cerrados.length > 0) {
          // #1342: un día controlado (confirmado o resuelto) se reabre a propósito,
          // desde Rendiciones. El server rechaza el cambio: avisamos antes y no
          // guardamos nada.
          const avisos = cerrados.map(d => `La rendición del ${d.dia} ya fue controlada por ${quien(d)}.`);
          const mensaje = `${avisos.join('\n')}\n\nPara cambiar la fecha de entrega, primero reabrí ese control desde Rendiciones. No se guardó ningún cambio.`;
          setConfirmConfig({
            visible: true,
            tipo: 'warning',
            titulo: 'Rendición ya controlada',
            mensaje,
            textoConfirmar: 'Entendido',
            onConfirm: () => setConfirmConfig(null),
          });
          return;
        }
        // Un control abierto (en disconformidad) sí se descarta al mover la entrega,
        // como siempre: se avisa y se pide confirmar.
        const abiertos = dias.filter(d => d.controlada);
        if (abiertos.length > 0) {
          const avisos = abiertos.map(d => `La rendición del ${d.dia} tiene un control de ${quien(d)} sin cerrar.`);
          const mensaje = `${avisos.join('\n')}\n\nSi procedés, ese control se anulará y la rendición deberá volver a controlarse. ¿Continuar?`;
          setConfirmConfig({
            visible: true,
            tipo: 'warning',
            titulo: 'Rendición con control abierto',
            mensaje,
            onConfirm: () => {
              setConfirmConfig(null);
              void conGuardadoUnico(() => doGuardar(notas, true));
            },
          });
          return;
        }
      } catch {
        // Si falla la consulta, seguimos: si el día está controlado, el server
        // rechaza el cambio igual (#1342).
      }
    }

    await doGuardar(notas, !!fechaEntregaCambio);
  };

  const doGuardar = async (
    notasFinal: string,
    fechaEntregaCambio: boolean,
    decisionEnvio?: DecisionEnvio,
  ): Promise<void> => {
    try {
      // Si hay cambios en items (con permiso de edición) O se quitó alguna promo
      // a mano, guardar items con precios resueltos, desglose fiscal y las
      // bonificaciones recalculadas (que ya excluyen las promos quitadas). Quitar
      // una promo no requiere permiso de edición de ítems: el RPC
      // actualizar_pedido_items autoriza admin/encargado/preventista.
      // `&& !pedidoEntregado`: el server rechaza el UPDATE de un pedido
      // entregado y ese throw se llevaba puesto el `onSave` de fecha/notas, que
      // sí es legal. La UI ya es de sólo lectura ahí; esto cierra el camino.
      if (((itemsModificados && puedeEditarItems) || hayPromosQuitadas) && !pedidoEntregado && onSaveItems) {
        // #950: sin las sustituciones cargadas, los regalos irian con el
        // producto y la cantidad originales. El boton ya esta deshabilitado;
        // esto cubre cualquier otro camino que llegue aca.
        if (sustitucionesCargando) {
          setErrorValidacion('Todavía se están cargando los cambios de regalo del pedido. Esperá un momento y volvé a guardar.');
          return;
        }
        // VTA-2 (#1543): sin las promos, los regalos del pedido se borrarían.
        if (promosNoListas) {
          setErrorValidacion(promosError
            ? 'No se pudieron cargar las promociones, y sin ellas se perderían los regalos del pedido. Reintentá la carga antes de guardar.'
            : 'Todavía se están cargando las promociones del pedido. Esperá un momento y volvé a guardar.');
          return;
        }
        // FRV-2 (#1559): sin la foto de combos, las escalas, los mínimos o los combos vigentes.
        if (motivoDatosPrecio) {
          setErrorValidacion(motivoDatosPrecio);
          return;
        }
        // H1 (decisión del dueño del 19/11): el aviso está a la vista y el botón deshabilitado.
        if (regalosCaros.length > 0) {
          return;
        }
        const tipoFactura = pedido?.tipo_factura || 'ZZ';

        // Items no-bonif con precio resuelto + desglose fiscal. #1191: salen de
        // las líneas con combos (cada producto en su parte de combo y su parte
        // suelta); sin combos son las mismas filas del estado, con el mismo
        // precio que muestra `preciosResueltosMap`.
        const itemsNoBonif: PedidoEditItem[] = resultadoCombos.lineas.filter(l => !l.esBonificacion).map(linea => {
          const pid = String(linea.productoId);
          // Las filas del estado traen el id como llega de la base (number en
          // runtime): sin el String, la fila no aparecía y el precio tipeado se
          // guardaba sin `precioOverride`, o sea como 'lista'.
          const fila = items.find(i => String(i.productoId) === pid);
          const item: PedidoEditItem = {
            ...(fila ?? { productoId: pid, nombre: '', cantidadOriginal: 0 }),
            productoId: pid,
            cantidad: linea.cantidad,
            precioUnitario: linea.precioUnitario,
            ...camposCombo(linea),
          };
          const precioFinal = linea.comboId ? linea.precioUnitario : (preciosResueltosMap.get(pid) ?? linea.precioUnitario);
          // 1559-b17: `pid` es string y `p.id` llega number: sin el String no había
          // producto y el desglose salía al 21 % sin impuestos internos para todo.
          const producto = productos.find(p => String(p.id) === pid);
          const pctIva = alicuotaIvaVenta(producto);
          const pctImpInt = producto?.impuestos_internos ?? 0;
          const desglose = calcularNetoVenta(precioFinal, pctIva, pctImpInt, tipoFactura);
          return {
            ...item,
            precioUnitario: precioFinal,
            neto_unitario: desglose.neto,
            iva_unitario: desglose.iva,
            impuestos_internos_unitario: desglose.impuestosInternos,
            porcentaje_iva: pctIva,
          };
        });

        // Bonificaciones recalculadas → precio 0, promocionId del hook. Van
        // como las calcula la promo (#965): el server aplica la sustitucion.
        const itemsBonif: PedidoEditItem[] = bonificacionesCalculadas.map(bonif => ({
          ...(bonif.regaloOriginal ? { regaloOriginal: true } : {}),
          productoId: bonif.productoIdEnvio,
          nombre: bonif.nombre,
          cantidad: bonif.cantidadEnvio,
          cantidadOriginal: 0,
          precioUnitario: 0,
          esBonificacion: true,
          promocionId: bonif.promocionId,
          neto_unitario: 0,
          iva_unitario: 0,
          impuestos_internos_unitario: 0,
          porcentaje_iva: 0,
        }));

        // Por que se cobro cada precio (mig 148/149). Es OBLIGATORIO mandarlo
        // en la edicion: actualizar_pedido_items borra y reinserta los items, o
        // sea que sin esto el origen registrado al crear el pedido se pierde y
        // la venta pasa a comisionarse con la regla generica.
        const todosLosItems = [...itemsNoBonif, ...itemsBonif];
        // #1191: una línea de combo ya es 'combo' (lo pone el server) y
        // registrar_origen_precio_items no la toca; su origen calculado acá
        // terminaría en la línea suelta del mismo producto.
        const origenes = construirOrigenPrecioItems(
          todosLosItems.filter(it => !it.comboId).map(it => ({
            productoId: it.productoId,
            precioUnitario: it.precioUnitario,
            esBonificacion: it.esBonificacion,
            precioOverride: it.precioOverride,
          })),
          { preciosResueltos, descuentoClientePct, descuentoPorCategoria },
        );
        // cargo_2_edicion: si la edición cruza la franja del envío y quien edita
        // decide (admin o encargado), se le pregunta antes de guardar. El total
        // de productos es la misma cuenta que hace el server.
        if (!decisionEnvio) {
          const totalProductosNuevo = itemsNoBonif.reduce((s, it) => s + it.cantidad * it.precioUnitario, 0);
          const tras = cargoTrasEdicion({
            estado: estadoEnvio, cargoActual: cargoEnvioPedido, totalViejo: totalProductosGuardado,
            totalNuevo: totalProductosNuevo, regla: reglaEnvio, esPreventista, decision: null,
          });
          if (tras.requiereDecision) {
            const franja = franjaCargo(totalProductosNuevo, reglaEnvio);
            setPreguntaEnvio({
              franja,
              cargo: franja === 'debajo' ? reglaEnvio.cargoEnvio : cargoEnvioPedido,
              totalProductos: totalProductosNuevo,
              notas: notasFinal,
              fechaEntregaCambio,
            });
            return;
          }
        }
        try {
          await onSaveItems(todosLosItems, origenes, decisionEnvio);
          // H1 de la revisión de C7: los renglones ya están guardados. Si lo que sigue (fechas, notas) falla y
          // el modal queda abierto, lo guardado es lo «original»: el disponible (stock + lo que el pedido
          // tiene), el piso de venta, el aviso de cambios y el «Anterior» se miden contra eso. Con lo que había
          // al abrir, el refetch del stock ya descontado ponía en rojo lo recién guardado.
          lineasGuardadasSinRefrescarRef.current = true;
          setItemsOriginales(JSON.parse(JSON.stringify(items)));
          setItems(items.map(i => ({ ...i, cantidadOriginal: i.cantidad })));
          const listaUsada = new Map(itemsConPrecioBase.filter(i => !i.precioOverride).map(i => [String(i.productoId), i.precioUnitario]));
          setLoVendido(itemsNoBonif.map(i => ({
            productoId: String(i.productoId),
            cantidad: i.cantidad,
            precio: i.precioUnitario,
            comboId: i.comboId ?? null,
            precioSinCombo: i.precioSinCombo ?? null,
            lista: listaUsada.get(String(i.productoId)) ?? null,
          })));
          setPromoGuardada(promoResolucion.productosConPromo);
          setPreciosDeHoy(false);
        } catch (err) {
          // La política cambió mientras el modal estaba abierto: el server pide
          // la decisión que el modal no supo pedir. Se pregunta y se reintenta.
          if (esRechazoDeEnvio(err)) {
            const d = err.detalle ?? {};
            setPreguntaEnvio({
              franja: d.franja === 'arriba' ? 'arriba' : 'debajo',
              cargo: Number(d.cargo) || 0,
              totalProductos: Number(d.total_productos) || 0,
              notas: notasFinal,
              fechaEntregaCambio,
            });
            return;
          }
          throw err;
        }
      }
      // Guardar el resto de los datos
      const fechaEntregaProgramadaCambio = puedeEditarFechas && !pedidoEntregado && fechaEntregaProgramada !== fechaEntregaProgramadaOriginal;
      await onSave({
        notas: notasFinal,
        ...(puedeEditarFechaPedido && fecha ? { fecha } : {}),
        ...(fechaEntregaCambio ? { fechaEntrega } : {}),
        ...(fechaEntregaProgramadaCambio ? { fechaEntregaProgramada } : {})
      });
    } catch (err) {
      // H1: el server rechazó el regalo cambiado que vale más que lo que da la promo ahora.
      // Se muestra el aviso con las dos salidas, no un error suelto.
      if (err instanceof RechazoDeNegocioError && err.codigo === CODIGO_REGALO_SUSTITUTO_SOBRE_TOPE) {
        const promos = Array.isArray(err.detalle?.promociones)
          ? (err.detalle.promociones as unknown[]).map(String)
          : bonificacionesCalculadas.filter(b => b.esSustituido).map(b => String(b.promocionId));
        setRechazoRegaloCaro({ mensaje: err.message, promos });
        return;
      }
      // H4: se intentó volver al regalo original y el server no lo dejó (p. ej. sin stock):
      // el aviso sigue a la vista, con el motivo, y la salida es dejar el pedido como estaba.
      const alOriginal = bonificacionesCalculadas.filter(b => b.regaloOriginal).map(b => String(b.promocionId));
      if (alOriginal.length > 0) {
        setRegalosAlOriginal([]);
        setRechazoRegaloCaro({
          mensaje: `No se pudo volver al regalo original: ${(err as Error).message || 'el server lo rechazó'} Si no hay stock no se regala: dejá el pedido como estaba.`,
          promos: alOriginal,
          sinStock: true,
        });
        return;
      }
      const error = err as Error;
      setErrorValidacion(error.message || 'Error al guardar los cambios');
    }
  };

  const responderEnvio = (decision: DecisionEnvio): void => {
    const pregunta = preguntaEnvio;
    setPreguntaEnvio(null);
    if (!pregunta) return;
    void conGuardadoUnico(() => doGuardar(pregunta.notas, pregunta.fechaEntregaCambio, decision));
  };

  // La X, Escape y el «atrás» del teléfono preguntan «Salir sin guardar» si lo editado difiere de lo guardado
  // (decisión 4 del dueño, #1603): renglones, promos, notas, fechas. Un pedido sin tocar no pregunta.
  const hayCambiosSinGuardar = lineasTocadas || hayPromosQuitadas || promosAgregadas.length > 0
    || notas !== (pedido?.notas || '')
    || fecha !== (pedido?.fecha || '')
    || fechaEntrega !== fechaEntregaOriginal
    || fechaEntregaProgramada !== fechaEntregaProgramadaOriginal;

  const getStockDisponible = (productoId: string): number => {
    const producto = productos.find(p => p.id === productoId);
    const cantidadOriginal = itemsOriginales.find(o => o.productoId === productoId)?.cantidad || 0;
    return (producto?.stock || 0) + cantidadOriginal;
  };

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <ModalBase
      title={`Editar Pedido #${pedido?.id}`}
      description="Editar items, fechas y notas del pedido. El pago se gestiona desde el menú del pedido."
      onClose={onClose}
      maxWidth="max-w-2xl"
      hayCambios={hayCambiosSinGuardar}
      guardando={guardando || guardandoLocal}
      // 15-17: una sola zona que scrollea y «Guardar» siempre a la vista, también con el teclado.
      bodyBare
      className="top-[var(--centro-visible,50%)] max-h-[var(--alto-visible,90vh)]"
    >
      {/* El scroll de afuera es sólo red: si los avisos de abajo no entran, se leen igual. */}
      <div ref={setCuerpo} className="flex flex-1 min-h-0 flex-col overflow-y-auto overscroll-contain">
      <div className="flex-1 min-h-24 overflow-y-auto overscroll-contain p-4 space-y-4">
        {/* Info del cliente */}
        <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-3 border dark:border-gray-600">
          <p className="text-sm text-gray-600 dark:text-gray-400">Cliente</p>
          <p className="font-medium dark:text-white">{pedido?.cliente?.nombre_fantasia}</p>
          <p className="text-sm text-gray-500 dark:text-gray-400">{pedido?.cliente?.direccion}</p>
        </div>

        {/* Alerta de pedido entregado */}
        {pedidoEntregado && (
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-yellow-600" />
              <p className="text-sm text-yellow-700 dark:text-yellow-400">
                Este pedido ya fue entregado. Los productos no se pueden modificar.
              </p>
            </div>
          </div>
        )}

        {/* Sección de productos - Vista de solo lectura cuando no se pueden editar items o el pedido está entregado */}
        {(!puedeEditarItems || pedidoEntregado) && pedido && (pedido.items?.length ?? 0) > 0 && (
          <div className="border dark:border-gray-600 rounded-lg overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700 px-4 py-3 flex items-center gap-2">
              <ShoppingCart className="w-5 h-5 text-blue-600" />
              <span className="font-medium dark:text-white">Productos del Pedido</span>
              <span className="text-xs text-gray-500">(solo lectura)</span>
            </div>
            <div className="divide-y dark:divide-gray-600">
              {/* Se oculta el regalo de una promo quitada (aún sin guardar): su
                  gestión vive en "Promociones aplicadas". El resto se muestra igual. */}
              {pedido.items?.filter(item => !(item.es_bonificacion && item.promocion_id != null && promosEliminadasSet.has(String(item.promocion_id)))).map(item => (
                <div key={item.producto_id} className="p-3 flex items-center justify-between">
                  <div className="flex-1">
                    <p className="font-medium text-sm dark:text-white">{item.producto?.nombre || 'Producto'}</p>
                    <p className="text-xs text-gray-500">{formatPrecio(item.precio_unitario)} c/u</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-sm dark:text-white">x{item.cantidad}</span>
                    <span className="font-semibold text-blue-600">{formatPrecio(item.cantidad * item.precio_unitario)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Sección de productos editable (puede editar items y pedido no entregado) */}
        {puedeEditarItems && !pedidoEntregado && (
          <div className="border dark:border-gray-600 rounded-lg overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700 px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-5 h-5 text-blue-600" />
                <span className="font-medium dark:text-white">Productos del Pedido</span>
                {itemsModificados && (
                  <span className="text-xs bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400 px-2 py-0.5 rounded">
                    Modificado
                  </span>
                )}
              </div>
              <Button
                onClick={() => setMostrarBuscador(!mostrarBuscador)}
                variant="ghost"
                size="sm"
                // hover:bg-transparent: el original no tenía fondo al hover, solo
                // oscurecía el texto. Además, sin esto el ghost hereda
                // "hover:bg-gray-100" y ModalEditarPedido.test.jsx (líneas 199-201,
                // "not the Agregar button") lo confunde con los +/- de cantidad,
                // que filtran botones por ese literal + ícono Plus.
                className="gap-1 text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 hover:bg-transparent dark:hover:bg-transparent"
              >
                <Plus className="w-4 h-4" />
                Agregar
              </Button>
            </div>

            {/* Buscador de productos */}
            {mostrarBuscador && (
              <div className="p-3 border-b dark:border-gray-600 bg-blue-50 dark:bg-blue-900/20">
                <div className="relative w-full">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 pointer-events-none" />
                  <input
                    type="text"
                    value={busquedaProducto}
                    onChange={e => setBusquedaProducto(e.target.value)}
                    placeholder="Buscar producto por nombre o código..."
                    className="block w-full pl-10 pr-10 py-2.5 min-h-11 text-base border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    autoFocus
                  />
                  {busquedaProducto && (
                    <button
                      onClick={() => { setBusquedaProducto(''); setMostrarBuscador(false); }}
                      className="absolute right-3 top-1/2 -translate-y-1/2"
                    >
                      <X className="w-4 h-4 text-gray-400" />
                    </button>
                  )}
                </div>
                {/* Fuera de la lista con scroll, para que se vea sin bajar; siempre montado, para que se anuncie. */}
                <p aria-live="polite" aria-atomic="true" className={coincidenciasDeMas > 0 ? 'mt-1 text-xs text-gray-500' : undefined}>
                  {coincidenciasDeMas > 0 ? `Hay ${coincidenciasDeMas} más, seguí escribiendo` : ''}
                </p>
                {productosDisponibles.length > 0 && (
                  <div className="mt-2 max-h-40 overflow-y-auto bg-white dark:bg-gray-800 rounded border dark:border-gray-600">
                    {productosDisponibles.map(producto => {
                      // Sin precio de venta o agotado: se ve pero no se puede
                      // agregar (igual que ModalPedido). Sin precio, el trigger
                      // rechazaba el guardado entero recién al final. Un vale
                      // blanco no llega a este modal, así que no hay excepción VB.
                      const sinPrecio = !tienePrecioDeVenta(producto);
                      const sinStock = !sinPrecio && !(Number(producto.stock) > 0);
                      const noDisponible = sinPrecio || sinStock;
                      return (
                        <button
                          key={producto.id}
                          type="button"
                          onClick={noDisponible ? undefined : () => handleAgregarProducto(producto)}
                          aria-disabled={noDisponible}
                          title={
                            sinPrecio
                              ? 'Pendiente de carga de precio de venta: no se puede vender'
                              : sinStock
                                ? 'Sin stock disponible: no se puede vender'
                                : undefined
                          }
                          className={`w-full px-3 py-2 text-left flex justify-between items-center border-b last:border-b-0 dark:border-gray-600 ${
                            noDisponible
                              ? 'opacity-60 cursor-not-allowed bg-stone-50 dark:bg-gray-900/40'
                              : 'hover:bg-gray-50 dark:hover:bg-gray-700'
                          }`}
                        >
                          <div>
                            <p className="text-sm font-medium dark:text-white">
                              {producto.nombre}
                              {pasos.get(String(producto.id)) && <span className="ml-1.5 px-1.5 py-0.5 bg-sky-100 text-sky-700 rounded text-xs font-medium">De a {pasos.get(String(producto.id))}</span>}
                            </p>
                            <p className={vencidas.has(String(producto.id)) ? 'text-xs font-medium text-amber-700 dark:text-amber-300' : 'text-xs text-gray-500'}>{producto.codigo} - {textoStock(producto.stock, vencidas.get(String(producto.id)))}</p>
                          </div>
                          {sinPrecio ? (
                            <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">Sin precio</span>
                          ) : (
                            <span className="text-sm font-semibold text-blue-600">{formatPrecio(producto.precio)}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Lista de items */}
            <div className="divide-y dark:divide-gray-600">
              {items.length === 0 ? (
                <div className="p-4 text-center text-gray-500">
                  <Package className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  <p className="text-sm">No hay productos en el pedido</p>
                </div>
              ) : (
                items.map(item => {
                  const stockDisponible = getStockDisponible(item.productoId);
                  const cambio = item.cantidad - (item.cantidadOriginal || 0);
                  const precioResuelto = preciosResueltosMap.get(item.productoId) ?? item.precioUnitario;
                  const cambioPrecio = cambiosPrecio.get(String(item.productoId));
                  const hoyVale = valenOtroPrecioHoy.get(String(item.productoId));
                  const vencidaDelItem = vencidas.get(String(item.productoId));

                  return (
                    <div
                      key={item.productoId}
                      className={`p-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between ${
                        item.esNuevo ? 'bg-green-50 dark:bg-green-900/10' :
                          cambio !== 0 ? 'bg-yellow-50 dark:bg-yellow-900/10' : ''
                      }`}
                    >
                      {/* En el celular la fila se apila (datos arriba, controles abajo):
                          en 393px la línea "$ c/u - Stock disp" no se partía y empujaba
                          los controles fuera del modal, que recortaba el basurero. */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="font-medium text-sm dark:text-white min-w-0">
                            {item.nombre}
                            {pasos.get(String(item.productoId)) && <span className="ml-1.5 px-1.5 py-0.5 bg-sky-100 text-sky-700 rounded text-xs font-medium">De a {pasos.get(String(item.productoId))}</span>}
                          </p>
                          {item.precioOverride && (
                            <span className="inline-flex items-center gap-0.5 text-xs px-1.5 py-0.5 bg-orange-100 text-orange-700 rounded-full font-medium shrink-0">
                              <Pencil className="w-3 h-3" />
                              Manual
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500">
                          {editingPriceId === item.productoId ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="text-orange-600">$</span>
                              {/* B20 (D17): los miles los pone el campo y el punto tipeado es la coma. */}
                              <CampoNumero
                                aria-label="Editar precio unitario"
                                value={editingPriceValue}
                                onChange={setEditingPriceValue}
                                motivo={motivoPrecioTipeado(editingPriceValue)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') {
                                    cancelandoPrecioRef.current = false;
                                    commitEditingPrice();
                                  } else if (e.key === 'Escape') {
                                    setEditingPriceId(null);
                                  }
                                }}
                                onBlur={commitEditingPrice}
                                className="w-24 px-2 py-1 text-sm border border-orange-300 rounded bg-orange-50 dark:bg-orange-900/20 dark:border-orange-600 dark:text-white focus:ring-2 focus:ring-orange-500 focus:outline-none"
                                autoFocus
                              />
                              <button
                                type="button"
                                aria-label="Confirmar precio"
                                onPointerDown={e => e.preventDefault()}
                                onClick={() => { cancelandoPrecioRef.current = false; commitEditingPrice(); }}
                                className="p-1 text-white bg-orange-500 hover:bg-orange-600 rounded shrink-0"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              {/* Punto 8 de la segunda pasada: en un teléfono no hay Escape (y en la compu
                                  cierra todo el modal). La X deja el precio como estaba, aunque lo tipeado
                                  esté en rojo. */}
                              <button
                                type="button"
                                aria-label="Cancelar precio"
                                onPointerDown={e => { e.preventDefault(); cancelandoPrecioRef.current = true; }}
                                onClick={() => { cancelandoPrecioRef.current = false; setEditingPriceId(null); }}
                                className="p-1 text-stone-500 hover:text-stone-700 dark:text-gray-400 dark:hover:text-gray-200 rounded shrink-0"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <span className="text-orange-600">c/u</span>
                            </div>
                          ) : (
                            <span
                              className={`${item.precioOverride ? 'text-orange-600 font-medium' : ''} ${puedeEditarPrecios ? 'cursor-pointer hover:underline' : ''}`}
                              onClick={() => {
                                if (puedeEditarPrecios) {
                                  cancelandoPrecioRef.current = false;
                                  setEditingPriceId(item.productoId);
                                  setEditingPriceValue(numeroConMiles(precioResuelto));
                                }
                              }}
                            >
                              {formatPrecio(precioResuelto)} c/u
                              {puedeEditarPrecios && <Pencil className="w-3 h-3 inline ml-0.5 text-gray-400" />}
                            </span>
                          )}
                          <span>-</span>
                          <span>Stock disp: {stockDisponible}</span>
                          {item.esNuevo && (
                            <span className="text-green-600 font-medium">Nuevo</span>
                          )}
                          {!item.esNuevo && cambio !== 0 && (
                            <span className={cambio > 0 ? 'text-yellow-600' : 'text-orange-600'}>
                              ({cambio > 0 ? '+' : ''}{cambio})
                            </span>
                          )}
                        </div>
                        {/* Un renglón que ya estaba y cambia de precio lo dice; el que conserva el de la
                            venta avisa a cuánto está hoy. */}
                        {cambioPrecio ? (
                          <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                            {`Se vendió a ${formatPrecio(cambioPrecio.vendido)} · ${TEXTO_MOTIVO[cambioPrecio.motivo]}`}
                          </p>
                        ) : hoyVale !== undefined && puedeEditarItems && !pedidoEntregado ? (
                          <p className="text-xs text-gray-500 dark:text-gray-400">{`Precio de la venta · hoy vale ${formatPrecio(hoyVale)}`}</p>
                        ) : null}
                        {vencidaDelItem && puedeEditarItems && !pedidoEntregado && (
                          <p className="text-xs text-amber-700 dark:text-amber-300">{avisoVencidas(vencidaDelItem)}</p>
                        )}
                        {/* #1191: la parte de este producto que va en un combo. */}
                        {(lineasComboPorProducto.get(String(item.productoId)) ?? []).map(l => (
                          <p key={l.comboId} className="text-xs text-emerald-700 dark:text-emerald-400">
                            {l.cantidad} en {l.comboNombre} a {formatPrecio(l.precioUnitario)} c/u
                          </p>
                        ))}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                        {/* Controles de cantidad */}
                        <div className="flex items-center border dark:border-gray-600 rounded-lg">
                          <Button
                            onClick={() => handleCantidadChange(item.productoId, -1)}
                            disabled={item.cantidad <= cantidadInicialDeA(pisoDeVenta(item.productoId), pasos.get(String(item.productoId)))}
                            variant="ghost"
                            size="iconSm"
                            className="rounded-l-lg rounded-r-none"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <NumberInput
                            integer
                            min={pisoDeVenta(item.productoId)}
                            motivoMin={motivoPisoDeVentaEnLaEdicion(moqMap.get(String(item.productoId)) || 1, pisoDeVenta(item.productoId))}
                            multiplo={pasoExento ? undefined : pasos.get(String(item.productoId))}
                            motivoMultiplo={motivoVentaDeA(pasos.get(String(item.productoId)) ?? 1)}
                            multiploExento={cantidadesOriginales.get(String(item.productoId))}
                            max={stockDisponible}
                            motivoMax={`Hay ${stockDisponible} disponibles`}
                            motivoVacio="Poné una cantidad"
                            contenedorMotivo={() => motivosCantidadRef.current.get(String(item.productoId)) ?? null}
                            value={item.cantidad}
                            onChange={(n) => handleCantidadSet(item.productoId, n)}
                            aria-label="Cantidad"
                            className="w-12 px-1 py-1 text-center font-medium dark:text-white bg-transparent focus:outline-none"
                          />
                          <Button
                            onClick={() => handleCantidadChange(item.productoId, 1)}
                            disabled={item.cantidad >= stockDisponible}
                            variant="ghost"
                            size="iconSm"
                            className="rounded-r-lg rounded-l-none"
                          >
                            <Plus className="w-4 h-4" />
                          </Button>
                        </div>

                        {/* Subtotal */}
                        <span className="font-semibold text-blue-600 min-w-[80px] text-right">
                          {formatPrecio(item.cantidad * precioResuelto)}
                        </span>

                        {/* Eliminar */}
                        <Button
                          onClick={() => handleEliminarItem(item.productoId)}
                          variant="ghost"
                          size="iconSm"
                          className="text-red-500 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                      {/* El motivo en rojo de la cantidad, con el ancho de la fila (vacío no ocupa lugar). */}
                      <div
                        data-testid="motivo-cantidad"
                        className="basis-full empty:hidden"
                        ref={el => {
                          if (el) motivosCantidadRef.current.set(String(item.productoId), el);
                          else motivosCantidadRef.current.delete(String(item.productoId));
                        }}
                      />
                    </div>
                  );
                })
              )}

              {/* Bonificaciones recalculadas (read-only) */}
              {bonificacionesCalculadas.map(bonif => (
                <div
                  key={`bonif-${bonif.productoId}-${bonif.promocionId ?? 'anon'}`}
                  className="p-3 flex items-center justify-between bg-green-50 dark:bg-green-900/20"
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Gift className="w-4 h-4 text-green-600 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-sm dark:text-white">{bonif.nombre}</p>
                      <p className="text-xs text-green-600 font-medium">
                        REGALO x{bonif.cantidad}
                        {bonif.promoNombre ? ` · ${bonif.promoNombre}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-bold text-green-600">$0</span>
                    {canEliminarPromo && bonif.promocionId && (
                      <button
                        type="button"
                        onClick={() => handleQuitarPromo(String(bonif.promocionId), bonif.promoNombre ?? bonif.nombre)}
                        className="p-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 rounded"
                        title="Quitar esta promoción del pedido"
                        aria-label="Quitar promoción"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <AvisoCupoPromo avisos={avisosCupo} />
              {repartosPerdidos.length > 0 && (
                <p className="p-3 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20">
                  Cambió la cantidad de un regalo repartido en sabores: al guardar queda en un solo producto.
                  Volvé a repartirlo desde &quot;Regalos del pedido&quot;.
                </p>
              )}
              {/* Promos quitadas a mano — restaurables antes de guardar */}
              {promosEliminadas.map(p => (
                <div key={`promo-quitada-${p.promoId}`} className="p-3 flex items-center justify-between bg-gray-50 dark:bg-gray-800/40">
                  <p className="text-xs text-gray-500 dark:text-gray-400 min-w-0 truncate">
                    Promoción quitada: <span className="font-medium">{p.promoNombre}</span>
                  </p>
                  <Button
                    type="button"
                    onClick={() => handleRestaurarPromo(p.promoId)}
                    variant="ghost"
                    size="sm"
                    className="text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                  >
                    Restaurar
                  </Button>
                </div>
              ))}
              {/* PRM-2: promos que el pedido no tenía — el regalo se agrega sólo si se pide */}
              {promosNoPedidas.map(p => (
                <div key={`promo-no-pedida-${p.promoId}`} className="p-3 flex items-center justify-between bg-gray-50 dark:bg-gray-800/40">
                  <p className="text-xs text-gray-500 dark:text-gray-400 min-w-0">
                    El pedido no tiene el regalo de <span className="font-medium">{p.promoNombre}</span>: no se agrega solo.
                  </p>
                  {!pedidoEntregado && (
                    <Button
                      type="button"
                      onClick={() => handleAgregarPromo(p.promoId)}
                      variant="ghost"
                      size="sm"
                      className="text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                    >
                      Agregar
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Promociones aplicadas — visible cuando NO se editan ítems (encargado/
            preventista ven la vista de solo lectura), para poder quitar/restaurar
            una promo. Los admins la manejan en la lista editable de arriba. */}
        {canEliminarPromo && !puedeEditarItems && !pedidoEntregado && (bonificacionesCalculadas.length > 0 || hayPromosQuitadas) && (
          <div className="border dark:border-gray-600 rounded-lg overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700 px-4 py-3 flex items-center gap-2">
              <Gift className="w-5 h-5 text-green-600" />
              <span className="font-medium dark:text-white">Promociones aplicadas</span>
            </div>
            <div className="divide-y dark:divide-gray-600">
              {bonificacionesCalculadas.map(bonif => (
                <div key={`promo-ro-${bonif.productoId}-${bonif.promocionId ?? 'anon'}`} className="p-3 flex items-center justify-between bg-green-50 dark:bg-green-900/20">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Gift className="w-4 h-4 text-green-600 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-sm dark:text-white truncate">{bonif.nombre}</p>
                      <p className="text-xs text-green-600 font-medium">
                        REGALO x{bonif.cantidad}{bonif.promoNombre ? ` · ${bonif.promoNombre}` : ''}
                      </p>
                    </div>
                  </div>
                  {bonif.promocionId && (
                    <Button
                      type="button"
                      onClick={() => handleQuitarPromo(String(bonif.promocionId), bonif.promoNombre ?? bonif.nombre)}
                      variant="ghost"
                      size="sm"
                      className="gap-1 shrink-0 text-red-600 dark:text-red-400 border border-red-300 dark:border-red-700 hover:bg-red-100 dark:hover:bg-red-900/30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Quitar
                    </Button>
                  )}
                </div>
              ))}
              {promosEliminadas.map(p => (
                <div key={`promo-ro-quitada-${p.promoId}`} className="p-3 flex items-center justify-between bg-gray-50 dark:bg-gray-800/40">
                  <p className="text-xs text-gray-500 dark:text-gray-400 min-w-0 truncate">
                    Promoción quitada: <span className="font-medium">{p.promoNombre}</span>
                  </p>
                  <Button
                    type="button"
                    onClick={() => handleRestaurarPromo(p.promoId)}
                    variant="ghost"
                    size="sm"
                    className="text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                  >
                    Restaurar
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Regalos persistidos del pedido — solo para admin/encargado, para
            sustituir el producto del regalo (mig 058). No se muestra si no hay
            regalos persistidos o si el usuario no tiene permiso. */}
        {canSustituirRegalo && regalosPersistidos.length > 0 && !pedidoEntregado && !pedidoCancelado && (
          <div className="border dark:border-gray-700 rounded-lg overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700/50 px-3 py-2 border-b dark:border-gray-700">
              <p className="text-sm font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
                <Gift className="w-4 h-4 text-emerald-600" />
                Regalos del pedido (sustituibles)
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {canCambiarRegaloDeProducto
                  ? 'Podés cambiar el producto o regalar más de lo que da la promo. Se guarda en el momento, queda registrado quién y por qué, y el stock se acomoda solo.'
                  : 'Podés cambiar el producto del regalo. Se guarda en el momento, queda registrado quién y por qué, y el stock se acomoda solo.'}
              </p>
            </div>
            <div className="divide-y dark:divide-gray-700">
              {regalosPersistidos.map(regalo => (
                <div
                  key={`regalo-real-${regalo.id}`}
                  className="p-3 flex items-center justify-between bg-emerald-50/40 dark:bg-emerald-900/10"
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <Gift className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-sm dark:text-white truncate">
                        {regalo.producto?.nombre || `Producto #${regalo.producto_id}`}
                      </p>
                      <p className="text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                        REGALO x{regalo.cantidad}
                        {/* El nombre de la promo y no descripcion_regalo: ese texto es fijo
                            de la promo ("2 Botellas...") y no acompana la cantidad ni las
                            sustituciones, asi que al lado de "REGALO x8" mentia. */}
                        {regalo.promocion_id
                          ? ` · ${promoInfoMap.get(String(regalo.promocion_id))?.nombre ?? `promo #${regalo.promocion_id}`}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <Button
                    onClick={() => setSustItemTarget(regalo)}
                    disabled={relecturaRegalos !== 'listo'}
                    variant="ghost"
                    size="sm"
                    className="gap-1 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/30"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {canCambiarRegaloDeProducto ? 'Cambiar o regalar más' : 'Cambiar regalo'}
                  </Button>
                </div>
              ))}
            </div>
            {relecturaRegalos === 'fallo' && (
              <div role="alert" className="flex items-center justify-between gap-2 px-3 py-2 border-t dark:border-gray-700 bg-amber-50 dark:bg-amber-900/20">
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  El cambio de regalo quedó guardado, pero acá se ve el de antes: no se pudo volver a leer.
                </p>
                <Button type="button" onClick={() => { void releerRegalos(); }} variant="ghost" size="sm" className="shrink-0 text-amber-800 dark:text-amber-200">
                  Reintentar
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Lo vendido no cambia de precio solo: se ofrece, con lo que cambiaría el total. */}
        {puedeEditarItems && !pedidoEntregado && (valenOtroPrecioHoy.size > 0 || preciosDeHoy) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-lg p-3 border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20">
            <p role="status" className="text-sm text-amber-800 dark:text-amber-200">
              {preciosDeHoy
                ? 'Los productos van a los precios de hoy.'
                : `${valenOtroPrecioHoy.size === 1 ? 'Hay 1 producto ya vendido que hoy tiene' : `Hay ${valenOtroPrecioHoy.size} productos ya vendidos que hoy tienen`} otro precio. A precios de hoy, los productos sumarían ${formatPrecio(resultadoDeHoy.total)}.`}
            </p>
            <Button
              type="button"
              onClick={() => setPreciosDeHoy(v => !v)}
              disabled={guardando}
              variant="ghost"
              size="sm"
              className="shrink-0 gap-1 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/30"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              {preciosDeHoy ? 'Volver a los precios de la venta' : 'Actualizar a precios de hoy'}
            </Button>
          </div>
        )}

        {/* Total del pedido */}
        <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 border border-blue-200 dark:border-blue-800">
          {mostrarDesgloseEnvio && (
            <div className="space-y-0.5 text-sm text-blue-700 dark:text-blue-300 mb-2" data-testid="desglose-envio">
              <div className="flex justify-between">
                <span>Productos</span>
                <span>{formatPrecio(totalItems)}</span>
              </div>
              <div className="flex justify-between">
                <span>Envío</span>
                <span>{formatPrecio(cargoEnvioVigente)}</span>
              </div>
            </div>
          )}
          <div className="flex justify-between items-center">
            <span className="text-blue-700 dark:text-blue-300 font-medium">Total del Pedido</span>
            <div className="text-right">
              <span className="text-2xl font-bold text-blue-600 dark:text-blue-400">{formatPrecio(total)}</span>
              {itemsModificados && (
                <p className="text-xs text-blue-500">
                  Anterior: {formatPrecio(pedido?.total || 0)}
                </p>
              )}
              {cambiosPrecio.size > 0 && (
                <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                  {cambiosPrecio.size === 1 ? '1 producto cambia de precio' : `${cambiosPrecio.size} productos cambian de precio`}
                </p>
              )}
            </div>
          </div>
          {/* #1191: los combos con los que se va a guardar. */}
          {combosDelPedido.length > 0 && (
            <div className="mt-2 space-y-0.5">
              {combosDelPedido.map(c => (
                <p key={c.comboId} className="text-xs text-emerald-700 dark:text-emerald-400">
                  {c.nombre} × {c.cantidadCombos} · ahorro {formatPrecio(c.ahorro)}
                </p>
              ))}
            </div>
          )}
          {/* promos-B5: un combo que cambió de precio no crece (quien no es admin). */}
          {!isAdmin && (combosConPrecioCambiado ?? []).map(c => (
            <p key={`combo-precio-${c.id}`} role="status" className="mt-2 p-2 rounded text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/20">
              {textoComboConPrecioCambiado(c)}
            </p>
          ))}
          {/* #1194: los combos a los que les falta poco. */}
          <SugerenciasCombo
            sugerencias={sugerenciasCombos}
            nombreDe={pid => productos.find(p => String(p.id) === pid)?.nombre ?? `Producto #${pid}`}
            onAgregar={agregarSugerencia}
            onDescartar={id => setCombosDescartados(prev => new Set([...prev, id]))}
          />
        </div>

        {/* Cambiar cliente (solo admin). Recrea el pedido para otro cliente
            cuando se eligió mal el cliente al cargarlo. */}
        {puedeCambiarCliente && (
          <div>
            <Button
              type="button"
              onClick={() => setMostrarCambioCliente(true)}
              disabled={guardando || cambiandoCliente || itemsModificados}
              title={itemsModificados ? 'Guardá los cambios de items antes de cambiar el cliente' : undefined}
              variant="ghost"
              size="md"
              className="w-full text-blue-700 dark:text-blue-300 border border-blue-300 dark:border-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900/30"
            >
              <UserCheck className="w-4 h-4" />
              Cambiar cliente
            </Button>
            {itemsModificados && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Guardá primero los cambios de items para poder cambiar el cliente.
              </p>
            )}
          </div>
        )}

        {/* Fecha del pedido (solo admin/encargado, #1155) */}
        {puedeEditarFechaPedido && (
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">Fecha del Pedido</label>
            <input
              type="date"
              value={fecha}
              onChange={e => {
                const nueva = e.target.value;
                // Cascade: la fecha de entrega programada acompaña a la de pedido,
                // preservando el desfase (día siguiente por defecto, como en el alta).
                // No aplica a pedidos ya entregados (ese input no se muestra).
                if (nueva && !pedidoEntregado) {
                  if (fecha) {
                    const delta = Math.round(
                      (parseDateSafe(nueva).getTime() - parseDateSafe(fecha).getTime()) / 86400000
                    );
                    if (delta !== 0) {
                      setFechaEntregaProgramada(
                        fechaEntregaProgramada
                          ? fechaHaceDias(-delta, parseDateSafe(fechaEntregaProgramada))
                          : fechaHaceDias(-1, parseDateSafe(nueva))
                      );
                    }
                  } else if (!fechaEntregaProgramada) {
                    setFechaEntregaProgramada(fechaHaceDias(-1, parseDateSafe(nueva)));
                  }
                }
                setFecha(nueva);
              }}
              min={isAdmin ? undefined : pisoFechaPedido(politicas.diasAtrasFechaPedido)}
              max={isAdmin ? undefined : fechaLocalISO()}
              aria-invalid={mensajeFechaFueraDeRango ? true : undefined}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
            {mensajeFechaFueraDeRango && (
              <p role="alert" className="mt-1 text-xs text-rose-600">{mensajeFechaFueraDeRango}</p>
            )}
          </div>
        )}

        {/* Fecha programada de entrega (puede editar fechas + pedido NO entregado) */}
        {puedeEditarFechas && !pedidoEntregado && (
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">
              Fecha programada de entrega
            </label>
            <input
              type="date"
              value={fechaEntregaProgramada}
              onChange={e => setFechaEntregaProgramada(e.target.value)}
              // 1559-b6 (D21): hasta 60 días adelante, como el server.
              max={techoFechaEntregaProgramada()}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
            {fechaEntregaProgramada !== fechaEntregaProgramadaOriginal && (
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                Se actualizará la fecha estimada de entrega del pedido.
              </p>
            )}
            {/* #1697: la entrega ya pasó sola al día siguiente por una no entrega. */}
            <EtiquetaRefechado pedido={pedido} className="mt-2" />
          </div>
        )}

        {/* Fecha de entrega (admin/encargado + pedido entregado) - determina el día de rendición */}
        {puedeEditarFechas && pedidoEntregado && (
          <div>
            <label className="block text-sm font-medium mb-1 dark:text-gray-200">
              Fecha de Entrega
              <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">(determina el día de rendición)</span>
            </label>
            <input
              type="date"
              value={fechaEntrega}
              onChange={e => setFechaEntrega(e.target.value)}
              min={rangoEntrega.min}
              max={rangoEntrega.max}
              aria-invalid={errorFechaEntrega ? true : undefined}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
            {errorFechaEntrega && (
              <p role="alert" className="mt-1 text-xs text-rose-600">{errorFechaEntrega}</p>
            )}
            {fechaEntrega !== fechaEntregaOriginal && (
              <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                Cambiar esta fecha moverá el pedido a la rendición del día elegido. Si alguno de los días ya está controlado, primero hay que reabrirlo desde Rendiciones.
              </p>
            )}
          </div>
        )}

        {/* Preventista asignado — solo admin puede reasignar. Util cuando un
            preventista tomo el pedido en persona pero no lo cargo en la app:
            admin lo carga y reasigna para que cuente en sus etiquetas/
            estadisticas/comisiones. El cambio persiste al instante (RPC
            atomico) y no espera al boton Guardar.

            Lo extraemos a sub-componente para que la query de preventistas
            solo se invoque cuando el campo es visible (necesita
            SucursalProvider en arbol; tests sin provider deben pasar). */}
        {puedeEditarPreventista && onCambiarPreventista && pedido && (
          <SelectorPreventistaPedido
            pedido={pedido}
            disabled={guardando || pedidoEntregado}
            onCambiar={onCambiarPreventista}
          />
        )}
        {puedeEditarPreventista && pedidoEntregado && (
          <p className="text-xs text-gray-500">El pedido ya fue entregado; el preventista no se puede cambiar.</p>
        )}

        {/* Notas */}
        <div>
          <label className="block text-sm font-medium mb-1 dark:text-gray-200">Notas / Observaciones</label>
          <textarea
            value={notas}
            onChange={e => setNotas(e.target.value)}
            className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            placeholder="Observaciones importantes para la preparación del pedido..."
            rows={2}
          />
        </div>
      </div>

      {/* Error de stock */}
      {errorStock && (
        <div className="mx-4 mb-2 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
          <p className="text-sm text-yellow-600 dark:text-yellow-400">{errorStock}</p>
        </div>
      )}

      {/* Mínimos de venta incumplidos (bloquean guardar) */}
      {bloqueoMOQ.length > 0 && (
        <div role="alert" className="mx-4 mb-2 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-600 rounded-lg text-sm text-amber-900 dark:text-amber-200">
          <strong>No se puede guardar:</strong> los siguientes productos no cumplen el mínimo de compra:
          <ul className="list-disc ml-5 mt-1">
            {bloqueoMOQ.map(v => {
              const producto = productos.find(p => String(p.id) === String(v.productoId));
              return (
                <li key={v.productoId}>
                  {producto?.nombre || v.productoId}: mínimo {v.cantidadMinima}, cargaste {v.cantidadActual}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Venta de a N incumplida (bloquea guardar, #1774) */}
      {bloqueoPaso.length > 0 && (
        <div role="alert" className="mx-4 mb-2 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-600 rounded-lg text-sm text-amber-900 dark:text-amber-200">
          <strong>No se puede guardar:</strong> estos productos se venden de a varios:
          <ul className="list-disc ml-5 mt-1">
            {bloqueoPaso.map(v => {
              const producto = productos.find(p => String(p.id) === String(v.productoId));
              return (
                <li key={v.productoId}>
                  {producto?.nombre || v.productoId}: se vende de a {v.paso}, cargaste {v.cantidadActual}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* VTA-2 (#1543): las promos no cargaron y se están guardando ítems. */}
      {guardaItems && promosNoListas && !promosLoading && (
        <div role="alert" className="mx-4 mb-2 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-600 rounded-lg text-sm text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
          <span><strong>No se puede guardar:</strong> no se pudieron cargar las promociones y sin ellas se perderían los regalos del pedido.</span>
          <Button onClick={() => { void reintentarPromos(); }} variant="ghost" size="sm">
            Reintentar
          </Button>
        </div>
      )}

      {/* FRV-2 (#1559): falta la foto de combos, las escalas, los mínimos o los combos vigentes. */}
      {guardaItems && !promosNoListas && motivoDatosPrecio && (
        <div role="alert" className="mx-4 mb-2 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-600 rounded-lg text-sm text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
          <span><strong>No se puede guardar:</strong> {motivoDatosPrecio}</span>
          {sePuedeReintentarDatosPrecio && (
            <Button onClick={reintentarDatos} variant="ghost" size="sm">
              Reintentar
            </Button>
          )}
        </div>
      )}

      {/* H1 (decisión del dueño del 19/11): el regalo cambiado vale más que lo que da la promo ahora. */}
      {guardaItems && (regalosCaros.length > 0 || rechazoRegaloCaro) && (
        <div role="alert" aria-label="Regalo cambiado" className="mx-4 mb-2 p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-600 rounded-lg text-sm text-amber-900 dark:text-amber-200 space-y-2">
          {rechazoRegaloCaro ? (
            <p><strong>No se puede guardar así:</strong> {rechazoRegaloCaro.mensaje}</p>
          ) : (
            <p>
              <strong>No se puede guardar así:</strong>{' '}
              {/* #1773: el mismo texto que el rechazo del server (regalo_sustituto_sobre_tope). */}
              {regalosCaros.map(b => `el regalo «${b.nombre}» × ${b.cantidad} vale más, a precio de lista, que «${b.nombreRegaloPromo ?? 'su regalo'}» × ${b.cantidadEnvio}, lo que da la promo${b.promoNombre ? ` «${b.promoNombre}»` : ''} con el regalo que tenía cuando se armó el pedido`).join('; ')}.
              {' '}Volvé el regalo a su producto o dejá el pedido como estaba.
            </p>
          )}
          <div className="flex flex-wrap gap-2 justify-end">
            <Button onClick={onClose} variant="ghost" size="sm">
              Dejar el pedido como estaba
            </Button>
            {!rechazoRegaloCaro?.sinStock && (
              <Button
                onClick={() => volverRegalosAlOriginal(rechazoRegaloCaro?.promos ?? regalosCaros.map(b => String(b.promocionId)))}
                variant="primary"
                size="sm"
              >
                Volver al regalo original
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Error de validación */}
      {errorValidacion && (
        <div className="mx-4 mb-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <p className="text-sm text-red-600 dark:text-red-400">{errorValidacion}</p>
        </div>
      )}

      {/* N4: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
      <AvisoCamposEnRojo className="px-4 pt-2" />
      <div className="flex justify-end space-x-3 p-4 border-t bg-gray-50 dark:bg-gray-800">
        <Button onClick={onClose} variant="ghost" size="md" className="min-h-11 sm:min-h-0">
          Cancelar
        </Button>
        <Button
          onClick={handleGuardar}
          disabled={ilegibles.hay || guardando || guardandoLocal || sustitucionesCargando || esperandoPromos || bloqueoMOQ.length > 0 || bloqueoPaso.length > 0 || (guardaItems && regalosCaros.length > 0) || (puedeEditarItems && !pedidoEntregado && items.length === 0)}
          loading={guardando || guardandoLocal}
          variant="primary"
          size="md"
          className="min-h-11 sm:min-h-0"
        >
          {itemsModificados ? 'Guardar Todo' : 'Guardar'}
        </Button>
      </div>
      </div>
      <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />
      {/* cargo_2_edicion: DENTRO del modal (Radix la apila arriba; como hermano en
          el container quedaría detrás del overlay). */}
      <DialogoDecisionEnvio pregunta={preguntaEnvio} onResponder={responderEnvio} onCancelar={() => setPreguntaEnvio(null)} />

      {/* Modal de sustitucion de regalo (lazy) */}
      {sustItemTarget && sustItemTarget.producto && (
        <Suspense fallback={null}>
          {(() => {
            const info = sustItemTarget.promocion_id
              ? promoInfoMap.get(String(sustItemTarget.promocion_id))
              : null;
            // PRM-1 (#1592): el regalo que da la promo (o su contenedor, como el server) y el
            // factor de su barra: el bulto del contenedor de la promo, o el factor de la promo.
            const regaloPromoId = info?.productoRegaloId ?? info?.ajusteProductoId ?? null;
            const regaloPromo = regaloPromoId ? productos.find(p => String(p.id) === regaloPromoId) ?? null : null;
            const contenedorPromo = info?.ajusteProductoId
              ? productos.find(p => String(p.id) === info.ajusteProductoId) ?? null
              : regaloPromo;
            const factorRegaloPromo = unidadesDeLaBarra(contenedorPromo?.unidades_por_bulto, info?.unidadesPorBloque) ?? 1;
            return (
              <ModalSustituirRegalo
                pedidoItemId={sustItemTarget.id}
                productoOriginal={sustItemTarget.producto}
                cantidadOriginal={sustItemTarget.cantidad}
                // #1376: el modo de la foto del pedido, como el server; la promo de hoy sólo si no hay.
                regaloMueveStock={sustItemTarget.regalo_mueve_stock_foto ?? info?.mueveStock ?? true}
                promocionId={sustItemTarget.promocion_id ?? null}
                unidadesPorBloque={info?.unidadesPorBloque ?? null}
                ajusteProductoIdOriginal={info?.ajusteProductoId ?? null}
                factorOriginal={factorDeLaLinea({
                  cantidad: sustItemTarget.cantidad,
                  es_bonificacion: true,
                  unidades_por_bloque_al_crear: sustItemTarget.unidades_por_bloque_al_crear,
                  regalo_mueve_stock_foto: sustItemTarget.regalo_mueve_stock_foto,
                  promocion: info
                    ? { unidades_por_bloque: info.unidadesPorBloque, regalo_mueve_stock: info.mueveStock }
                    : sustItemTarget.promocion,
                })}
                puedeCambiarDeProducto={canCambiarRegaloDeProducto}
                regaloPromo={regaloPromo}
                factorRegaloPromo={factorRegaloPromo}
                onSustituido={alCambiarUnRegalo}
                onClose={() => setSustItemTarget(null)}
              />
            );
          })()}
        </Suspense>
      )}

      {/* Modal de cambio de cliente (lazy) */}
      {mostrarCambioCliente && pedido && (
        <Suspense fallback={null}>
          <ModalCambiarCliente
            pedido={pedido}
            productos={productos}
            clientes={clientes}
            onConfirmar={handleConfirmarCambioCliente}
            onClose={() => setMostrarCambioCliente(false)}
            guardando={cambiandoCliente}
          />
        </Suspense>
      )}
    </ModalBase>
    </RegistroIlegiblesContext.Provider>
  );
});

/** La pregunta del envío: qué franja, cuánto y con qué se reintenta el guardado. */
interface PreguntaEnvio {
  franja: 'debajo' | 'arriba';
  /** Debajo: el envío vigente que se agregaría. Arriba: el que tiene y se sacaría. */
  cargo: number;
  totalProductos: number;
  notas: string;
  fechaEntregaCambio: boolean;
}

/**
 * El admin o el encargado deciden si el pedido que cruzó la franja paga el envío
 * (cargo_2_edicion). Debajo del umbral: "¿Agregar envío?"; arriba: "¿Sacar el
 * envío?". Cancelar (o Escape) no guarda nada.
 */
function DialogoDecisionEnvio({ pregunta, onResponder, onCancelar }: {
  pregunta: PreguntaEnvio | null;
  onResponder: (decision: DecisionEnvio) => void;
  onCancelar: () => void;
}) {
  if (!pregunta) return null;
  const debajo = pregunta.franja === 'debajo';
  const total = formatPrecio(pregunta.totalProductos);
  const cargo = formatPrecio(pregunta.cargo);
  const mensaje = debajo
    ? `El pedido quedó en ${total}. ¿Agregar envío de ${cargo}?`
    : `El pedido quedó en ${total}. ¿Sacar el envío de ${cargo}?`;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancelar(); }}>
      <DialogContent
        aria-modal="true"
        className="max-w-sm w-[calc(100%-2rem)] data-[state=open]:!animate-none"
        // Clic afuera no cierra: la salida es Cancelar o Escape.
        onInteractOutside={(e) => e.preventDefault()}
      >
        <div className="p-6">
          <DialogTitle className="text-lg text-center mb-2">Cargo de envío</DialogTitle>
          <DialogDescription className="text-base text-center text-gray-600 dark:text-gray-300">
            {mensaje}
          </DialogDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-2 px-4 pb-4">
          <Button onClick={onCancelar} variant="ghost" size="sm">Cancelar</Button>
          {debajo ? (
            <>
              <Button onClick={() => onResponder('no_cobrar')} variant="secondary" size="sm">No cobrar</Button>
              <Button onClick={() => onResponder('cobrar')} variant="primary" size="sm">Agregar envío</Button>
            </>
          ) : (
            <>
              <Button onClick={() => onResponder('cobrar')} variant="secondary" size="sm">Dejar envío</Button>
              <Button onClick={() => onResponder('no_cobrar')} variant="primary" size="sm">Sacar envío</Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ModalEditarPedido;

// =============================================================================
// SUB-COMPONENTE: selector de preventista del pedido (solo admin)
// =============================================================================

interface SelectorPreventistaPedidoProps {
  pedido: PedidoDB;
  disabled: boolean;
  onCambiar: (nuevoPreventistaId: string) => Promise<void>;
}

function SelectorPreventistaPedido({ pedido, disabled, onCambiar }: SelectorPreventistaPedidoProps) {
  // T9: el cambio de vendedor acepta también al que actúa como preventista por el rol extra.
  const { data: preventistasAsignables = [] } = usePreventistasAsignablesQuery({ conExtraPreventista: true });
  const [saving, setSaving] = useState<boolean>(false);

  return (
    <div>
      <label className="block text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
        <UserCheck className="w-4 h-4 text-blue-600" />
        Preventista asignado
      </label>
      <select
        value={pedido.usuario_id ?? ''}
        disabled={saving || disabled}
        onChange={async (e) => {
          const nuevo = e.target.value;
          if (!nuevo || nuevo === pedido.usuario_id) return;
          setSaving(true);
          try {
            await onCambiar(nuevo);
          } catch {
            // El caller notifica el error. Solo limpiamos el flag.
          } finally {
            setSaving(false);
          }
        }}
        className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm disabled:opacity-50"
      >
        {/* Si el usuario_id actual no esta en la lista (preventista de otra
            sucursal, eliminado, etc), igual lo mostramos para no perder el
            contexto del pedido. */}
        {pedido.usuario_id && !preventistasAsignables.some(p => p.id === pedido.usuario_id) && (
          <option value={pedido.usuario_id}>(Actual — fuera de la lista)</option>
        )}
        {preventistasAsignables.map(p => (
          <option key={p.id} value={p.id}>{p.nombre}</option>
        ))}
      </select>
    </div>
  );
}
