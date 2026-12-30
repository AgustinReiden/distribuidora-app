import { useState, useMemo, useEffect } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import type { ChangeEvent } from 'react';
import { Users, Plus, Edit2, Trash2, Search, MapPin, Phone, FileText, Tag, Building2, AlertTriangle, RotateCcw, Download, UserX } from 'lucide-react';
import LoadingSpinner from '../layout/LoadingSpinner';
import QueryErrorState from '../layout/QueryErrorState';
import Paginacion from '../layout/Paginacion';
import ClientesViewHeader from '../clientes/ClientesViewHeader';
import ClienteStats from '../clientes/ClienteStats';
import { useZonasEstandarizadasQuery, useUsuariosQuery } from '../../hooks/queries';
import { useSucursal } from '../../contexts/SucursalContext';
import { useNotification } from '../../contexts/NotificationContext';
import { formatPrecio } from '../../utils/formatters';
import { cn } from '../../lib/utils';
import { Button } from '../ui/Button';
import type { ClienteDB } from '../../types';
import { buscarClientes } from '../../utils/buscarEntidades';
import BotonLimpiar from '../ui/BotonLimpiar';
import {
  useFiltrosRecordados,
  usePaginaPorAmbito,
  useSoltarFiltroHuerfano,
  SIN_AMBITO,
  type AmbitoFiltros,
} from '../../hooks/useFiltrosRecordados';

const ITEMS_PER_PAGE = 18;

/**
 * Valor centinela del filtro de zona para "clientes sin zona asignada".
 * No puede chocar con un id de zona real (son numéricos).
 */
const SIN_ZONA = '__sin_zona__';

const filtrosDeFabrica = () => ({
  busqueda: '',
  filtroRubro: 'todos',
  // '' = todas las zonas (incluye clientes sin zona). Filtramos por id de zona
  // estandarizada — ignoramos el campo legado `zona` (texto).
  filtroZonaId: '',
  filtroSaldo: 'todos' as 'todos' | 'deben' | 'no_deben',
});

/** Llegadas desde un aviso ya atendidas: volver a esa entrada con «atrás» no borra lo que se filtró después. */
const llegadasAtendidas = new Set<string>();

/** Tocar el aviso de un cliente manda sobre lo guardado: un filtro puesto lo escondería. */
function AlLlegarDesdeAviso({ alLlegar }: { alLlegar: () => void }) {
  const location = useLocation();
  const llegada = (location.state as { desdeAviso?: boolean } | null)?.desdeAviso ? location.key : null;
  useEffect(() => {
    if (!llegada || llegadasAtendidas.has(llegada)) return;
    llegadasAtendidas.add(llegada);
    alLlegar();
  }, [llegada, alLlegar]);
  return null;
}

// =============================================================================
// INTERFACES DE PROPS
// =============================================================================

export interface VistaClientesProps {
  clientes: ClienteDB[];
  loading: boolean;
  /** La query de clientes falló tras agotar los reintentos (isError). */
  error?: boolean;
  onRetry?: () => void;
  isAdmin: boolean;
  isPreventista: boolean;
  isEncargado: boolean;
  onNuevoCliente: () => void;
  onEditarCliente: (cliente: ClienteDB) => void;
  onEliminarCliente: (id: string) => void;
  /** Da de baja (activo = false) sin eliminar; para cualquier cliente activo. */
  onDesactivarCliente: (id: string) => void;
  /** Vuelve a poner activo un cliente dado de baja. */
  onReactivarCliente: (id: string) => void;
  /** Estado del check "Ver inactivos" (lo gobierna el container: cambia la query). */
  verInactivos: boolean;
  onVerInactivosChange: (valor: boolean) => void;
  /** Si el usuario puede desactivar/reactivar (admin o encargado). */
  puedeDesactivar: boolean;
  onVerFichaCliente?: (cliente: ClienteDB) => void;
  /** Solo se pasa cuando el usuario es admin (gating en el container). */
  onGestionarZonas?: () => void;
  /** Abre el panel de deudores en mora. Solo se pasa a admin/encargado. */
  onVerDeudores?: () => void;
  /** Quién mira y dónde: con esto la búsqueda y los filtros se recuerdan al volver (16-2). */
  ambito?: AmbitoFiltros;
}

// =============================================================================
// COMPONENT
// =============================================================================

export default function VistaClientes({
  clientes,
  loading,
  error,
  onRetry,
  isAdmin,
  isPreventista,
  isEncargado,
  onNuevoCliente,
  onEditarCliente,
  onEliminarCliente,
  onDesactivarCliente,
  onReactivarCliente,
  verInactivos,
  onVerInactivosChange,
  puedeDesactivar,
  onVerFichaCliente,
  onGestionarZonas,
  onVerDeudores,
  ambito = SIN_AMBITO
}: VistaClientesProps) {
  const { filtros, cambiar, limpiar, hayCambios } = useFiltrosRecordados('clientes', ambito, filtrosDeFabrica);
  const { busqueda, filtroRubro, filtroZonaId, filtroSaldo } = filtros;
  const [paginaActual, setPaginaActual] = usePaginaPorAmbito(ambito);
  const conRouter = useInRouterContext();

  const rubros = useMemo((): string[] => {
    const rubrosSet = new Set<string>(clientes.map(c => c.rubro).filter((r): r is string => Boolean(r)));
    return ['todos', ...Array.from(rubrosSet).sort()];
  }, [clientes]);

  const { data: zonas = [] } = useZonasEstandarizadasQuery();
  const { data: usuarios = [] } = useUsuariosQuery();
  useSoltarFiltroHuerfano(filtroRubro, rubros.slice(1), () => cambiar({ filtroRubro: 'todos' }), ['todos']);
  useSoltarFiltroHuerfano(filtroZonaId, zonas.map(z => String(z.id)), () => cambiar({ filtroZonaId: '' }), [SIN_ZONA]);
  const { currentSucursalNombre } = useSucursal();
  const notify = useNotification();
  const [exportando, setExportando] = useState(false);

  // Cuántos clientes quedaron sin zona. Se muestra en la opción del filtro
  // porque es justamente el trabajo pendiente que hay que ver de un vistazo.
  const sinZonaCount = useMemo(
    () => clientes.filter(c => c.zona_id == null).length,
    [clientes]
  );

  const clientesFiltrados = useMemo((): ClienteDB[] => {
    // Como conjunto: la tabla conserva su orden y sus otros filtros.
    const coinciden = new Set(buscarClientes(clientes, busqueda));
    return clientes.filter((c: ClienteDB) => {
      const matchBusqueda = coinciden.has(c);

      const matchRubro = filtroRubro === 'todos' || c.rubro === filtroRubro;

      const matchZona = !filtroZonaId
        || (filtroZonaId === SIN_ZONA
          ? c.zona_id == null
          : (c.zona_id != null && String(c.zona_id) === filtroZonaId));

      const saldo = c.saldo_cuenta ?? 0;
      const matchSaldo =
        filtroSaldo === 'todos' ||
        (filtroSaldo === 'deben' && saldo > 0) ||
        (filtroSaldo === 'no_deben' && saldo <= 0);

      return matchBusqueda && matchRubro && matchZona && matchSaldo;
    });
  }, [clientes, busqueda, filtroRubro, filtroZonaId, filtroSaldo]);

  const totalPaginas = Math.ceil(clientesFiltrados.length / ITEMS_PER_PAGE);
  const clientesPaginados = useMemo(() => {
    const inicio = (paginaActual - 1) * ITEMS_PER_PAGE;
    return clientesFiltrados.slice(inicio, inicio + ITEMS_PER_PAGE);
  }, [clientesFiltrados, paginaActual]);

  const filtrar = (parche: Partial<typeof filtros>) => { cambiar(parche); setPaginaActual(1); };
  const handleBusqueda = (e: ChangeEvent<HTMLInputElement>) => filtrar({ busqueda: e.target.value });
  const handleRubro = (e: ChangeEvent<HTMLSelectElement>) => filtrar({ filtroRubro: e.target.value });
  const handleZona = (e: ChangeEvent<HTMLSelectElement>) => filtrar({ filtroZonaId: e.target.value });
  const handleSaldo = (e: ChangeEvent<HTMLSelectElement>) =>
    filtrar({ filtroSaldo: e.target.value as 'todos' | 'deben' | 'no_deben' });
  const handleLimpiar = () => {
    limpiar();
    setPaginaActual(1);
    if (verInactivos) onVerInactivosChange(false);
  };
  const hayAlgoPuesto = hayCambios || verInactivos;

  // Exporta lo que el panel muestra (filtros + "Ver inactivos"). El botón y el
  // saldo son sólo de admin/encargado: es la cartera entera con plata.
  const puedeExportar = isAdmin || isEncargado;
  const handleExportar = async () => {
    if (clientesFiltrados.length === 0) { notify.error('No hay clientes para exportar'); return; }
    setExportando(true);
    try {
      const [{ armarFilasClientes }, { createAndDownloadExcel }, { fechaLocalISO }] = await Promise.all([
        import('../../utils/exportClientes'),
        import('../../utils/excel'),
        import('../../utils/formatters'),
      ]);
      const filas = armarFilasClientes(clientesFiltrados, {
        zonas: zonas.map(z => ({ id: z.id, nombre: z.nombre })),
        perfiles: usuarios.map(u => ({ id: u.id, nombre: u.nombre })),
        sucursalNombre: currentSucursalNombre,
        incluirSaldo: puedeExportar,
      });
      await createAndDownloadExcel(
        filas,
        `clientes_${fechaLocalISO()}`,
        {
          recurso: 'clientes.listado',
          filtros: {
            busqueda: busqueda || null,
            rubro: filtroRubro,
            zona_id: filtroZonaId || null,
            saldo: filtroSaldo,
            ver_inactivos: verInactivos,
          },
        },
        'Clientes',
        { columnWidth: 20 },
      );
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Error al exportar clientes');
    } finally {
      setExportando(false);
    }
  };

  const filtrosActivos = !!(busqueda || filtroRubro !== 'todos' || filtroZonaId !== '' || filtroSaldo !== 'todos');

  // Compone un sufijo descriptivo italic para el header (ej: "con deuda", "del
  // rubro Almacén", "de Centro"). Prioriza por especificidad: saldo > rubro >
  // zona > búsqueda libre.
  const filtroDescriptivo = useMemo((): string | null => {
    if (filtroSaldo === 'deben') return 'con deuda';
    if (filtroSaldo === 'no_deben') return 'al día';
    if (filtroRubro !== 'todos') return `del rubro ${filtroRubro}`;
    if (filtroZonaId === SIN_ZONA) return 'sin zona asignada';
    if (filtroZonaId) {
      const z = zonas.find(z => String(z.id) === filtroZonaId);
      return z ? `de ${z.nombre}` : null;
    }
    if (busqueda.trim()) return `que coinciden con "${busqueda.trim()}"`;
    return null;
  }, [filtroSaldo, filtroRubro, filtroZonaId, busqueda, zonas]);

  const canCreate = isAdmin || isPreventista || isEncargado;

  return (
    <div className="space-y-4">
      {conRouter && <AlLlegarDesdeAviso alLlegar={handleLimpiar} />}
      {/* Header editorial */}
      <ClientesViewHeader
        totalClientes={clientes.length}
        loading={loading}
        filtroDescriptivo={filtroDescriptivo}
        actions={
          <div className="flex flex-wrap items-center gap-2 justify-end">
            {onVerDeudores && (
              <Button
                variant="secondary"
                size="md"
                onClick={onVerDeudores}
                className={cn(
                  'gap-2 px-4',
                  'shadow-warm',
                  'hover:border-stone-300 dark:hover:border-gray-600 hover:shadow-warm-md',
                  'active:shadow-warm',
                  'transition-[box-shadow,background-color,border-color] duration-150',
                )}
              >
                <AlertTriangle className="w-[18px] h-[18px] text-amber-600" aria-hidden="true" />
                <span>Deuda vencida</span>
              </Button>
            )}
            {puedeExportar && (
              <Button
                variant="secondary"
                size="md"
                onClick={handleExportar}
                disabled={exportando || loading}
                className="gap-2 px-4"
              >
                <Download className="w-[18px] h-[18px]" aria-hidden="true" />
                <span>{exportando ? 'Exportando…' : 'Exportar Excel'}</span>
              </Button>
            )}
            {isAdmin && onGestionarZonas && (
              <Button
                variant="secondary"
                size="md"
                onClick={onGestionarZonas}
                className={cn(
                  'gap-2 px-4',
                  'shadow-warm',
                  'hover:border-stone-300 dark:hover:border-gray-600 hover:shadow-warm-md',
                  'active:shadow-warm',
                  'transition-[box-shadow,background-color,border-color] duration-150',
                )}
              >
                <MapPin className="w-[18px] h-[18px] text-purple-600" aria-hidden="true" />
                <span>Gestionar Zonas</span>
              </Button>
            )}
            {canCreate && (
              <Button
                variant="hero"
                size="md"
                onClick={onNuevoCliente}
                className="group relative gap-2.5"
              >
                <Plus className="relative w-[18px] h-[18px]" aria-hidden="true" />
                <span className="relative">Nuevo cliente</span>
              </Button>
            )}
          </div>
        }
      />

      {/* Filtros */}
      <div className="flex flex-col sm:flex-row gap-2 items-stretch">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" aria-hidden="true" />
          <input
            type="text"
            value={busqueda}
            onChange={handleBusqueda}
            className="w-full h-10 sm:h-9 pl-9 pr-3 rounded-lg border text-sm bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-stone-200 dark:border-gray-700 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-400"
            placeholder="Buscar por nombre, CUIT, dirección o teléfono..."
            aria-label="Buscar clientes por nombre, CUIT, dirección o teléfono"
          />
        </div>
        {rubros.length > 1 && (
          <div>
            <label htmlFor="filtro-rubro-clientes" className="sr-only">Filtrar clientes por rubro</label>
            <select
              id="filtro-rubro-clientes"
              value={filtroRubro}
              onChange={handleRubro}
              className="h-10 sm:h-9 pl-3 pr-8 rounded-lg border text-sm appearance-none bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-stone-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-400"
            >
              {rubros.map(rubro => (
                <option key={rubro} value={rubro}>
                  {rubro === 'todos' ? 'Todos los rubros' : rubro}
                </option>
              ))}
            </select>
          </div>
        )}
        {zonas.length > 0 && (
          <div>
            <label htmlFor="filtro-zona-clientes" className="sr-only">Filtrar clientes por zona</label>
            <select
              id="filtro-zona-clientes"
              value={filtroZonaId}
              onChange={handleZona}
              className="h-10 sm:h-9 pl-3 pr-8 rounded-lg border text-sm appearance-none bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-stone-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-400"
            >
              <option value="">Todas las zonas</option>
              {zonas.map(z => (
                <option key={z.id} value={z.id}>{z.nombre}</option>
              ))}
              {sinZonaCount > 0 && (
                <option value={SIN_ZONA}>Sin zona asignada ({sinZonaCount})</option>
              )}
            </select>
          </div>
        )}
        <div>
          <label htmlFor="filtro-saldo-clientes" className="sr-only">Filtrar clientes por estado de cuenta</label>
          <select
            id="filtro-saldo-clientes"
            value={filtroSaldo}
            onChange={handleSaldo}
            className="h-10 sm:h-9 pl-3 pr-8 rounded-lg border text-sm appearance-none bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-stone-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-400"
          >
            <option value="todos">Estado de cuenta: Todos</option>
            <option value="deben">Deben</option>
            <option value="no_deben">No deben</option>
          </select>
        </div>
      </div>

      {/* Stats */}
      <ClienteStats clientes={clientes} />

      {/* Ver inactivos: el unico camino de vuelta para un cliente dado de baja.
          Cambia la query (no filtra en memoria), por eso lo gobierna el container. */}
      {puedeDesactivar && (
        <label className="flex items-center gap-2 text-xs font-medium text-stone-600 dark:text-stone-300 cursor-pointer select-none w-fit">
          <input
            type="checkbox"
            checked={verInactivos}
            onChange={(e) => onVerInactivosChange(e.target.checked)}
            className="rounded border-stone-300 dark:border-gray-600 text-amber-600 focus:ring-amber-500"
          />
          Ver clientes inactivos
        </label>
      )}

      {/* Contador de resultados (solo si hay filtros activos) */}
      {(filtrosActivos || hayAlgoPuesto) && (
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium tracking-[0.1em] text-stone-500 dark:text-stone-400">
            {filtrosActivos && (
              <>Mostrando {clientesFiltrados.length.toLocaleString('es-AR')} de {clientes.length.toLocaleString('es-AR')} clientes</>
            )}
          </div>
          {hayAlgoPuesto && <BotonLimpiar onClick={handleLimpiar} className="-my-3 sm:-my-2" />}
        </div>
      )}

      {/* Lista de clientes */}
      {loading ? <LoadingSpinner /> : error ? <QueryErrorState onRetry={onRetry} /> : clientesFiltrados.length === 0 ? (
        <div className="text-center py-12 text-stone-500">
          <Users className="w-12 h-12 mx-auto mb-3 opacity-50" />
          <p>{filtrosActivos ? 'No se encontraron clientes con esos criterios' : 'No hay clientes'}</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {clientesPaginados.map((cliente) => (
            <ClienteCard
              key={cliente.id}
              cliente={cliente}
              isAdmin={isAdmin}
              canEditar={isAdmin || isEncargado || isPreventista}
              puedeDesactivar={puedeDesactivar}
              onEditar={() => onEditarCliente(cliente)}
              onEliminar={() => onEliminarCliente(cliente.id)}
              onDesactivar={() => onDesactivarCliente(cliente.id)}
              onReactivar={() => onReactivarCliente(cliente.id)}
              onVerFicha={onVerFichaCliente ? () => onVerFichaCliente(cliente) : undefined}
            />
          ))}
        </div>
      )}

      <Paginacion
        paginaActual={paginaActual}
        totalPaginas={totalPaginas}
        onPageChange={setPaginaActual}
        totalItems={clientesFiltrados.length}
        itemsLabel="clientes"
      />
    </div>
  );
}

// =============================================================================
// CLIENTE CARD
// =============================================================================

interface ClienteCardProps {
  cliente: ClienteDB;
  isAdmin: boolean;
  canEditar: boolean;
  puedeDesactivar: boolean;
  onEditar: () => void;
  onEliminar: () => void;
  onDesactivar: () => void;
  onReactivar: () => void;
  onVerFicha?: () => void;
}

function ClienteCard({ cliente, isAdmin, canEditar, puedeDesactivar, onEditar, onEliminar, onDesactivar, onReactivar, onVerFicha }: ClienteCardProps) {
  const inactivo = cliente.activo === false;
  const saldo = cliente.saldo_cuenta ?? 0;
  const saldoColor =
    saldo > 0 ? 'text-rose-700 dark:text-rose-300'
    : saldo < 0 ? 'text-emerald-700 dark:text-emerald-300'
    : 'text-stone-500 dark:text-stone-400';

  return (
    <div
      className={`group bg-white dark:bg-gray-800 border rounded-xl shadow-warm hover:shadow-warm-md dark:hover:border-gray-600 transition-[box-shadow,border-color] duration-200 overflow-hidden flex flex-col ${
        inactivo
          ? 'border-stone-300 dark:border-gray-600 opacity-60 grayscale'
          : 'border-stone-200/80 dark:border-gray-700 hover:border-stone-300'
      }`}
    >
      {/* Crumb + acciones admin */}
      <div className="px-4 pt-3 flex items-center justify-between gap-2">
        <div className="text-[10.5px] font-semibold tracking-[0.18em] text-stone-500 dark:text-stone-400 flex items-center gap-0 min-w-0 flex-wrap">
          {inactivo && (
            <span className="mr-2 px-1.5 py-0.5 rounded bg-stone-200 dark:bg-gray-700 text-stone-700 dark:text-stone-300 tracking-normal">
              Inactivo
            </span>
          )}
          {cliente.codigo != null && (
            <span className="tabular-nums">#{cliente.codigo}</span>
          )}
          {cliente.codigo != null && cliente.rubro && (
            <span
              className="inline-block w-1 h-1 rounded-full bg-amber-500/70 align-middle mx-2"
              aria-hidden="true"
            />
          )}
          {cliente.rubro && (
            <span className="inline-flex items-center gap-1 truncate">
              <Tag className="w-3 h-3" aria-hidden="true" />
              {cliente.rubro}
            </span>
          )}
        </div>
        {(canEditar || isAdmin) && (
          <div className="flex gap-0.5 flex-shrink-0">
            {canEditar && (
              <Button
                variant="ghost"
                size="iconSm"
                onClick={onEditar}
                className="text-stone-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30"
                aria-label={`Editar cliente ${cliente.nombre_fantasia}`}
              >
                <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
              </Button>
            )}
            {inactivo ? (
              puedeDesactivar && (
                <Button
                  variant="ghost"
                  size="iconSm"
                  onClick={onReactivar}
                  className="text-stone-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/30"
                  aria-label={`Reactivar cliente ${cliente.nombre_fantasia}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                </Button>
              )
            ) : (
              <>
                {puedeDesactivar && (
                  <Button
                    variant="ghost"
                    size="iconSm"
                    onClick={onDesactivar}
                    className="text-stone-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/30"
                    aria-label={`Desactivar cliente ${cliente.nombre_fantasia}`}
                    title="Desactivar: deja de aparecer en el panel y en los pedidos, sin perder su historial."
                  >
                    <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                )}
                {isAdmin && (
                  <Button
                    variant="ghost"
                    size="iconSm"
                    onClick={onEliminar}
                    className="text-stone-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"
                    aria-label={`Eliminar cliente ${cliente.nombre_fantasia}`}
                    title="Eliminar. Si el cliente tiene historial, se ofrece desactivarlo."
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Nombre fantasía */}
      <h3 className="px-4 mt-1 text-lg font-semibold text-stone-900 dark:text-white leading-tight break-words">
        {cliente.nombre_fantasia}
      </h3>

      {/* Razón social */}
      {cliente.razon_social && (
        <p className="px-4 mt-0.5 text-sm text-stone-500 dark:text-stone-400 flex items-center gap-1.5 min-w-0">
          <Building2 className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
          <span className="truncate">{cliente.razon_social}</span>
        </p>
      )}

      {/* CUIT */}
      {cliente.cuit && (
        <p className="px-4 mt-0.5 text-xs text-stone-400 dark:text-stone-500 font-mono tabular-nums">
          {cliente.cuit}
        </p>
      )}

      {/* Contacto */}
      <div className="px-4 mt-2 space-y-1.5 text-sm text-stone-600 dark:text-stone-300">
        {cliente.direccion && (
          <div className="flex items-start gap-1.5">
            <MapPin className="w-4 h-4 mt-0.5 flex-shrink-0 text-stone-400 dark:text-stone-500" aria-hidden="true" />
            <span className="break-words">{cliente.direccion}</span>
          </div>
        )}
        {cliente.telefono && (
          <div className="flex items-center gap-1.5">
            <Phone className="w-4 h-4 flex-shrink-0 text-stone-400" aria-hidden="true" />
            <a href={`tel:${cliente.telefono}`} className="text-blue-600 dark:text-blue-400 hover:underline">
              {cliente.telefono}
            </a>
          </div>
        )}
      </div>

      {/* Geo pill */}
      {cliente.latitud != null && cliente.longitud != null && (
        <span className="ml-4 mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/60 dark:bg-emerald-900/20 dark:text-emerald-300 dark:border-emerald-800/40 self-start">
          <MapPin className="w-3 h-3" aria-hidden="true" />
          Geolocalizado
        </span>
      )}

      {/* Spacer para empujar el footer abajo */}
      <div className="flex-1 min-h-[12px]" />

      {/* Footer con gradient + saldo + botón Ver Ficha */}
      <div className="mt-3 px-4 py-3 bg-stone-50/70 dark:bg-gray-900/40 border-t border-stone-200/70 dark:border-gray-700/60 flex items-end justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold tracking-[0.14em] text-stone-500 dark:text-stone-400 leading-none">
            Saldo
          </p>
          <p
            className={`mt-1 text-base tabular-nums leading-none truncate ${saldoColor}`}
            style={{ fontWeight: 800, letterSpacing: '-0.025em' }}
            title={saldo > 0 ? 'Cliente con deuda' : saldo < 0 ? 'Saldo a favor del cliente' : 'Sin saldo pendiente'}
          >
            {formatPrecio(saldo)}
          </p>
        </div>
        {onVerFicha && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onVerFicha}
            className="gap-1.5 text-xs font-semibold shadow-warm hover:shadow-warm-md hover:border-stone-300 dark:hover:border-gray-600 transition-[box-shadow,border-color] duration-150 flex-shrink-0"
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            Ver ficha
          </Button>
        )}
      </div>
    </div>
  );
}
