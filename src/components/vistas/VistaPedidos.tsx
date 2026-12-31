/**
 * Vista principal de pedidos
 *
 * Recibe datos ya paginados server-side desde PedidosContainer.
 * Renderiza lista + controles de paginación.
 */
import { ArrowLeft, ShoppingCart } from 'lucide-react';
import CargandoContenido from '../ui/CargandoContenido';
import { SkeletonPedidosList } from '../ui/Skeleton';
import QueryErrorState from '../layout/QueryErrorState';
import Paginacion from '../layout/Paginacion';
import { PedidoCard, PedidoFilters, PedidoStats } from '../pedidos';
import RutaActivaTransportista from '../rutaActiva/RutaActivaTransportista';
import RutaDelChofer from '../chofer/RutaDelChofer';
import type { DatosPagoDividido } from '../rutaActiva/useEntregaParada';
import { esTransportistaPuro as calcularTransportistaPuro } from '../../utils/rutaActiva';
import PedidosViewHeader from '../pedidos/PedidosViewHeader';
import PedidoToolbar from '../pedidos/PedidoToolbar';
import { Button } from '../ui/Button';
import type {
  PedidoDB,
  PedidoSalvedadResumen,
  PedidoGps,
  ClienteDB,
  ProductoDB,
  PerfilDB,
  FiltrosPedidosState,
  MotivoSalvedad,
  RegistrarSalvedadResult
} from '../../types';
import type { PedidoStatsSummary } from '../../hooks/queries';
import { rotuloPeriodo } from '../../utils/periodoMesEnCurso';
import { numeroDePedidoBuscado } from '../../utils/construirFiltrosPedidos';

// =============================================================================
// INTERFACES DE PROPS
// =============================================================================

export interface VistaPedidosProps {
  /** Pedidos de la página actual (ya paginados server-side) */
  pedidos: PedidoDB[];
  /**
   * El check-in GPS de los pedidos de la página, por id (`pedido_gps`, permisos-B4). Lo trae el
   * contenedor sólo para el admin; sin él las tarjetas no muestran el chip de GPS.
   */
  gpsPorPedido?: ReadonlyMap<string, PedidoGps>;
  /**
   * `dataUpdatedAt` de la query de pedidos. Sólo lo usa la card sin conexión,
   * para fechar la deuda previa del cliente.
   */
  saldoActualizadoAt?: number | null;
  /** Total de pedidos que coinciden con los filtros (para paginación) */
  totalCount: number;
  /** Totales por estado/pago sobre todos los pedidos filtrados (no sólo la página) */
  statsSummary: PedidoStatsSummary;
  /** Los totales de los tiles todavía se calculan: se ve "—" y no "0 · $0" (FRT-3). */
  statsCargando?: boolean;
  /** La consulta de totales falló sin datos que mostrar: "—" y un aviso con reintento (FRT-3). */
  statsError?: boolean;
  onRetryStats?: () => void;
  paginaActual: number;
  totalPaginas: number;
  busqueda: string;
  filtros: FiltrosPedidosState;
  isAdmin: boolean;
  isPreventista: boolean;
  isTransportista: boolean;
  isEncargado?: boolean;
  /** Sólo gatea los montos de los KPIs: depósito ve conteos, no plata (#717). */
  isDeposito?: boolean;
  /**
   * Multi-rol (mig 155): el usuario tiene la lista Y el mapa de la ruta, y
   * alterna con el botón "Mi ruta". El transportista puro no lo usa: para él
   * el mapa sigue siendo la pantalla única.
   */
  modoRuta?: boolean;
  onVerMiRuta?: () => void;
  onSalirDeRuta?: () => void;
  /** Paradas sin entregar de hoy, para el badge del botón "Mi ruta". */
  paradasPendientes?: number;
  userId: string;
  clientes: ClienteDB[];
  productos: ProductoDB[];
  transportistas?: PerfilDB[];
  usuarios?: PerfilDB[];
  loading: boolean;
  /** Lo que se ve es todavía la lista de la búsqueda anterior: lo escrito no llegó a la consulta o no volvió. */
  buscando?: boolean;
  /** La query de pedidos falló tras agotar los reintentos (isError). */
  error?: boolean;
  onRetry?: () => void;
  exportando: boolean;
  onBusquedaChange: (busqueda: string) => void;
  onFiltrosChange: (filtros: Partial<FiltrosPedidosState>) => void;
  /** Sólo con búsqueda o filtros puestos: vuelve todo a fábrica (16-2). */
  onLimpiarFiltros?: () => void;
  onPageChange: (page: number) => void;
  /** Sale del pedido puntual (`filtros.pedidoId`) y vuelve a la lista. */
  onVerTodos?: () => void;
  onNuevoPedido: () => void;
  onOptimizarRuta: () => void;
  onCambioEnRuta?: () => void;
  onExportarPDF: () => void;
  onExportarExcel: (modo: 'pagina' | 'filtro') => void;
  onVerHistorial: (pedido: PedidoDB) => void;
  onEditarPedido: (pedido: PedidoDB) => void;
  onEditarNotas?: (pedido: PedidoDB) => void;
  onMarcarEnPreparacion: (pedido: PedidoDB) => void;
  onVolverAPendiente: (pedido: PedidoDB) => void;
  onMarcarEntregado: (pedido: PedidoDB) => void;
  onMarcarEntregadoConSalvedad?: (pedido: PedidoDB) => void;
  onNoEntregado?: (pedido: PedidoDB) => void;
  onDesmarcarEntregado: (pedido: PedidoDB) => void;
  onAnularSalvedad?: (pedido: PedidoDB, salvedad: PedidoSalvedadResumen) => void;
  /** Nota de crédito de venta sobre un pedido entregado (#833). */
  onNotaCreditoVenta?: (pedido: PedidoDB) => void;
  onCancelarPedido?: (pedido: PedidoDB) => void;
  /** Revertir la cancelación (sólo admin). */
  onRevertirCancelacion?: (pedido: PedidoDB) => void;
  onEntregasMasivas?: () => void;
  onPagosMasivos?: () => void;
  onEntregaYPagoMasivos?: () => void;
  /** Abre el modal para que el preventista marque una visita a un cliente. */
  onMarcarVisita?: () => void;
  /** Abre el modal con el timeline de visitas del día del preventista logueado. */
  onVerVisitasHoy?: () => void;
  /** Handler para registrar una salvedad individual desde la vista transportista. */
  onRegistrarSalvedad?: (data: {
    pedidoId: string;
    pedidoItemId: string;
    cantidadAfectada: number;
    motivo: MotivoSalvedad;
    descripcion?: string;
    fotoUrl?: string;
    devolverStock: boolean;
  }) => Promise<RegistrarSalvedadResult>;
  /** Handler legacy para registrar un pago desde la vista transportista (modal cliente). */
  onRegistrarPago?: (data: {
    clienteId: string;
    pedidoId: string | null;
    monto: number;
    formaPago: string;
    referencia: string;
    notas: string;
    fecha: string;
  }) => Promise<unknown>;
  /** Pago dividido sobre la boleta de una parada: una sola llamada con todas las formas (COB-F-3). */
  onRegistrarPagoDividido?: (data: DatosPagoDividido) => Promise<unknown>;
  /** Handler para abrir ModalPagoPedido desde el dropdown del PedidoCard. */
  onAbrirPagoPedido?: (pedido: PedidoDB) => void;
  /**
   * Handler para que el transportista entregue a cuenta corriente (sin cobrar):
   * marca el pedido como entregado sin registrar pago, dejando el saldo pendiente.
   */
  onEntregarSinCobrar?: (pedido: PedidoDB) => void | Promise<void>;
}

export default function VistaPedidos({
  pedidos,
  gpsPorPedido,
  saldoActualizadoAt,
  totalCount,
  statsSummary,
  statsCargando,
  statsError,
  onRetryStats,
  paginaActual,
  totalPaginas,
  busqueda,
  filtros,
  isAdmin,
  isPreventista,
  isTransportista,
  isEncargado,
  isDeposito,
  userId,
  transportistas = [],
  usuarios = [],
  loading,
  buscando,
  error,
  onRetry,
  exportando,
  onBusquedaChange,
  onFiltrosChange,
  onLimpiarFiltros,
  onPageChange,
  onVerTodos,
  onNuevoPedido,
  onOptimizarRuta,
  onCambioEnRuta,
  onExportarPDF,
  onExportarExcel,
  onVerHistorial,
  onEditarPedido,
  onEditarNotas,
  onMarcarEnPreparacion,
  onVolverAPendiente,
  onMarcarEntregado,
  onMarcarEntregadoConSalvedad,
  onNoEntregado,
  onDesmarcarEntregado,
  onAnularSalvedad,
  onNotaCreditoVenta,
  onCancelarPedido,
  onRevertirCancelacion,
  onEntregasMasivas,
  onPagosMasivos,
  onEntregaYPagoMasivos,
  onMarcarVisita,
  onVerVisitasHoy,
  onRegistrarSalvedad,
  onRegistrarPago,
  onRegistrarPagoDividido,
  onAbrirPagoPedido,
  onEntregarSinCobrar,
  modoRuta,
  onVerMiRuta,
  onSalirDeRuta,
  paradasPendientes,
}: VistaPedidosProps) {
  // Lo escrito es un número de pedido: se pide ése y los filtros de arriba no rigen.
  const numeroBuscado = filtros.pedidoId ? null : numeroDePedidoBuscado(busqueda);

  // Transportista puro: el mapa es su pantalla unica, sin toolbar ni lista.
  // La condicion vive en utils/rutaActiva.ts (#823): la comparten
  // PedidosContainer y TopNavigation.
  const esTransportistaPuro = calcularTransportistaPuro({
    isAdmin,
    isPreventista,
    isEncargado: !!isEncargado,
    isTransportista,
  });

  // Multi-rol (mig 155): tiene las dos pantallas y alterna con "Mi ruta".
  // A diferencia de `puedeAlternarRuta` de utils, suma `!!onVerMiRuta`: esta
  // vista tambien se monta sin el container (tests, galeria) con `modoRuta` y
  // sin el handler, y ahi el mapa no se muestra. El container solo pasa
  // `onVerMiRuta` cuando `puedeAlternarRuta` de utils es true.
  const puedeAlternarRuta = isTransportista && !esTransportistaPuro && !!onVerMiRuta;

  // Si es transportista, mostrar la pantalla map-first "Ruta Activa"
  // (reemplaza a VistaRutaTransportista; el flujo de entrega es el mismo).
  if (esTransportistaPuro || (puedeAlternarRuta && modoRuta)) {
    const onVolver = esTransportistaPuro ? undefined : onSalirDeRuta;
    return (
      <RutaDelChofer usuario={userId} onVolver={onVolver}>
        <RutaActivaTransportista
          onMarcarEntregado={onMarcarEntregado}
          userId={userId}
          onRegistrarSalvedad={onRegistrarSalvedad}
          onRegistrarPago={onRegistrarPago}
          onRegistrarPagoDividido={onRegistrarPagoDividido}
          onEntregarSinCobrar={onEntregarSinCobrar}
          onVolver={onVolver}
        />
      </RutaDelChofer>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header con título dinámico + toolbar */}
      <PedidosViewHeader
        filtros={filtros}
        totalCount={totalCount}
        loading={loading}
        actions={
          <PedidoToolbar
            isAdmin={isAdmin}
            isEncargado={isEncargado}
            isPreventista={isPreventista}
            exportando={exportando}
            totalCount={totalCount}
            onNuevoPedido={onNuevoPedido}
            onOptimizarRuta={onOptimizarRuta}
            onCambioEnRuta={onCambioEnRuta}
            onExportarPDF={onExportarPDF}
            onExportarExcel={onExportarExcel}
            onEntregasMasivas={onEntregasMasivas}
            onPagosMasivos={onPagosMasivos}
            onEntregaYPagoMasivos={onEntregaYPagoMasivos}
            onMarcarVisita={onMarcarVisita}
            onVerVisitasHoy={onVerVisitasHoy}
            onVerMiRuta={puedeAlternarRuta ? onVerMiRuta : undefined}
            paradasPendientes={paradasPendientes}
          />
        }
      />

      {/* Un pedido puntual: los filtros y los totales son de la lista, acá no dicen nada. */}
      {filtros.pedidoId ? (
        <Button variant="secondary" size="sm" onClick={onVerTodos}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Ver todos los pedidos
        </Button>
      ) : (
        <>
          {/* Filtros */}
          <PedidoFilters
            busqueda={busqueda}
            filtros={filtros}
            transportistas={transportistas as import('../../types').Usuario[]}
            usuarios={usuarios as import('../../types').Usuario[]}
            isAdmin={isAdmin}
            puedeFiltrarEntrega={isAdmin || isEncargado}
            onBusquedaChange={onBusquedaChange}
            onFiltrosChange={onFiltrosChange}
            onLimpiar={onLimpiarFiltros}
          />

          {/* Resumen de estados, que además filtra la lista al tocarlo (#715). Va por
              el mismo onFiltrosChange que los selects: el reset de página es uno. */}
          <PedidoStats
            summary={statsSummary}
            isEncargado={isEncargado}
            isDeposito={isDeposito}
            filtros={filtros}
            onFiltrosChange={onFiltrosChange}
            cargando={statsCargando}
            error={statsError}
            onReintentar={onRetryStats}
            periodoRotulo={rotuloPeriodo(filtros.fechaDesde, filtros.fechaHasta)}
          />
        </>
      )}

      {/* Lista de pedidos */}
      {loading ? (
        <CargandoContenido><SkeletonPedidosList /></CargandoContenido>
      ) : error ? (
        <QueryErrorState onRetry={onRetry} />
      ) : numeroBuscado !== null && buscando ? (
        // Ni «no lo encontramos» ni la lista de antes con ese título: todavía no se sabe.
        <p role="status" className="text-center py-12 text-gray-500 dark:text-gray-400">Buscando el pedido #{numeroBuscado}…</p>
      ) : pedidos.length === 0 ? (
        <div className="text-center py-12 text-gray-500">
          <ShoppingCart className="w-12 h-12 mx-auto mb-3 opacity-50" />
          <p>
            {filtros.pedidoId
              ? `No encontramos el pedido #${filtros.pedidoId}. Puede ser de otra sucursal, o que no tengas permiso para verlo.`
              : numeroBuscado !== null
                ? `No encontramos el pedido #${numeroBuscado}. Puede ser de otra sucursal, o que no tengas permiso para verlo. Para buscar una dirección, escribí también la calle.`
                : 'No hay pedidos'}
          </p>
        </div>
      ) : (
        <>
          {numeroBuscado !== null && (
            <p className="text-sm text-gray-500 dark:text-gray-400">Pedido #{numeroBuscado}, tenga la fecha y el estado que tenga.</p>
          )}
          <div className="space-y-3">
            {pedidos.map((pedido) => (
              <div
                key={filtros.pedidoId ? `abierto-${pedido.id}` : pedido.id}
              >
                <PedidoCard
                  pedido={pedido}
                  abiertoAlEntrar={Boolean(filtros.pedidoId)}
                  saldoActualizadoAt={saldoActualizadoAt}
                  isAdmin={isAdmin}
                  isPreventista={isPreventista}
                  isTransportista={isTransportista}
                  isEncargado={isEncargado}
                  onVerHistorial={onVerHistorial}
                  onEditarPedido={onEditarPedido}
                  onEditarNotas={onEditarNotas}
                  onMarcarEnPreparacion={onMarcarEnPreparacion}
                  onVolverAPendiente={onVolverAPendiente}
                  onMarcarEntregado={onMarcarEntregado}
                  onMarcarEntregadoConSalvedad={onMarcarEntregadoConSalvedad}
                  onNoEntregado={onNoEntregado}
                  onDesmarcarEntregado={onDesmarcarEntregado}
                  onAnularSalvedad={onAnularSalvedad}
                  onCancelarPedido={onCancelarPedido}
                  onRevertirCancelacion={onRevertirCancelacion}
                  onRegistrarPago={onAbrirPagoPedido}
                  onNotaCreditoVenta={onNotaCreditoVenta}
                  gps={gpsPorPedido?.get(String(pedido.id))}
                />
              </div>
            ))}
          </div>

          <Paginacion
            paginaActual={paginaActual}
            totalPaginas={totalPaginas}
            onPageChange={onPageChange}
            totalItems={totalCount}
            itemsLabel="pedidos"
          />
        </>
      )}
    </div>
  );
}

