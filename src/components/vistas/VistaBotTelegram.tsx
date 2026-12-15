/**
 * VistaBotTelegram — Vista admin de observabilidad del bot Telegram (Phase 4 task 4.2).
 *
 * Layout:
 *   - Header con icono Send + título + botón refresh.
 *   - 4 stats cards (mensajes hoy / errores 24h / usuarios activos / digests del mes).
 *   - Sección 1: usuarios vinculados: activo, apagado por un admin o desvinculado (#1339).
 *   - Sección 2: mensajes automáticos — el resumen propio del admin y el de cada preventista
 *     (resumen diario + aviso semanal de clientes atrasados), en tarjetas.
 *   - Sección 3: digests recientes (último mes) paginados.
 *   - Sección 4: audit log con filtros (fecha, tipo, perfil), paginado, modal de detalle.
 *
 * Gating: si !isAdmin → Navigate a /dashboard. La RPC también gatea por rol
 * desde la migración 019, así que es defensa en profundidad.
 */
import { useMemo, useState, type ChangeEvent, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import {
  Send,
  RefreshCw,
  Users,
  AlertTriangle,
  MessageSquare,
  Mail,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pencil,
  X,
} from 'lucide-react';
import { useAuthData } from '../../contexts/AuthDataContext';
import { formatDateTime, formatFecha } from '../../utils/formatters';
import CargandoContenido from '../ui/CargandoContenido';
import { Skeleton, SkeletonTable } from '../ui/Skeleton';
import type {
  BotAuditEvent,
  BotAuditFilters,
  BotAuditSummary,
  BotDigestEnviado,
  BotToggleUsuarioInput,
  BotToggleUsuarioResult,
  BotVinculado,
} from '../../hooks/queries/useBotAdmin';
import { describirAviso, describirResumenDiario, labelSeccion } from '../../utils/digestSecciones';
import type {
  BotDigestConfig,
  GuardarAvisoAtrasadosInput,
  GuardarConfigDigestInput,
} from '../../hooks/queries/useBotDigestConfig';
import ModalConfigDigest from '../modals/ModalConfigDigest';
import { Button } from '../ui/Button';
import { SinVidrio, EnCapa } from '../ui/vidrio';

const TIPO_OPCIONES: Array<{ value: string; label: string }> = [
  { value: '', label: 'Todos los tipos' },
  { value: 'mensaje', label: 'Mensaje' },
  { value: 'comando', label: 'Comando' },
  { value: 'tool_call', label: 'Tool call' },
  { value: 'respuesta', label: 'Respuesta' },
  { value: 'error', label: 'Error' },
];

const TIPO_BADGE: Record<string, string> = {
  mensaje: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300',
  comando: 'bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300',
  tool_call: 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300',
  respuesta: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300',
  error: 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300',
};

const PAGE_SIZE_DIGESTS = 20;
const PAGE_SIZE_AUDIT = 50;

export interface VistaBotTelegramProps {
  // Datos
  vinculados: BotVinculado[];
  configDigest: BotDigestConfig[];
  digests: BotDigestEnviado[];
  auditEvents: BotAuditEvent[];
  auditSummary: BotAuditSummary | null;

  // Filtros + paginación
  filters: BotAuditFilters;
  onFiltersChange: (next: BotAuditFilters) => void;
  auditPage: number;
  onAuditPageChange: (next: number) => void;
  digestsPage: number;
  onDigestsPageChange: (next: number) => void;

  // Loading flags
  loadingVinculados: boolean;
  loadingConfigDigest: boolean;
  loadingDigests: boolean;
  loadingAudit: boolean;
  loadingSummary: boolean;

  // Acciones
  onRefresh: () => void;
  onToggleUsuario: (input: BotToggleUsuarioInput) => Promise<BotToggleUsuarioResult>;
  onGuardarConfigDigest: (input: GuardarConfigDigestInput) => Promise<void>;
  onGuardarAvisoAtrasados?: (input: GuardarAvisoAtrasadosInput) => Promise<void>;
}

export default function VistaBotTelegram(props: VistaBotTelegramProps): ReactElement {
  const { isAdmin } = useAuthData();

  const {
    vinculados,
    configDigest,
    digests,
    auditEvents,
    auditSummary,
    filters,
    onFiltersChange,
    auditPage,
    onAuditPageChange,
    digestsPage,
    onDigestsPageChange,
    loadingVinculados,
    loadingConfigDigest,
    loadingDigests,
    loadingAudit,
    loadingSummary,
    onRefresh,
    onToggleUsuario,
    onGuardarConfigDigest,
    onGuardarAvisoAtrasados,
  } = props;

  // Modal con detalle de evento (JSON pretty).
  const [eventoDetalle, setEventoDetalle] = useState<BotAuditEvent | null>(null);
  // Toggle en curso (para deshabilitar el badge mientras corre la mutation).
  const [togglingId, setTogglingId] = useState<number | null>(null);
  // Fila de configuración que se está editando (null = modal cerrado).
  const [configEditando, setConfigEditando] = useState<BotDigestConfig | null>(null);

  // ============================================================================
  // Paginación local — hooks ANTES del early return para respetar rules-of-hooks.
  // ============================================================================
  const digestsPaginados = useMemo(() => {
    const start = digestsPage * PAGE_SIZE_DIGESTS;
    return digests.slice(start, start + PAGE_SIZE_DIGESTS);
  }, [digests, digestsPage]);

  const auditPaginados = useMemo(() => {
    const start = auditPage * PAGE_SIZE_AUDIT;
    return auditEvents.slice(start, start + PAGE_SIZE_AUDIT);
  }, [auditEvents, auditPage]);

  if (!isAdmin) {
    return <Navigate to="/dashboard" replace />;
  }

  // ============================================================================
  // Stats cards
  // ============================================================================
  // Mig 325: la lista trae la fila propia (es_propio, primera) y los preventistas
  // de las sucursales del admin; nunca a otros admins.
  const configPropia = configDigest.find((c) => c.es_propio) ?? null;
  const configPreventistas = configDigest.filter((c) => !c.es_propio);
  const usuariosActivos = vinculados.filter((u) => u.activo).length;
  const erroresUltimas24h = auditSummary?.errores_recientes ?? 0;
  // "Mensajes (rango)": tomamos el count del tipo `mensaje` del summary del rango
  // actual. Si el filtro abarca solo hoy, refleja el día; si abarca más, queda
  // claro porque el rango lo dibuja arriba el componente.
  const mensajesEnRango =
    auditSummary?.por_tipo?.find((t) => t.tipo === 'mensaje')?.count ?? 0;
  const digestsEnviados = digests.length;
  // bot_admin_audit_log clampea p_limit a 200 (mig 019): auditEvents.length
  // por sí solo no dice si hay más eventos que los traídos. El summary sí
  // tiene el total real del rango — se usa para el "mostrando X de N".
  const totalEventos = auditSummary?.total_eventos ?? auditEvents.length;

  const digestsTotalPages = Math.max(1, Math.ceil(digests.length / PAGE_SIZE_DIGESTS));
  const auditTotalPages = Math.max(1, Math.ceil(auditEvents.length / PAGE_SIZE_AUDIT));

  // ============================================================================
  // Handlers
  // ============================================================================
  // #1339: apagar deja la marca del admin (#1311), también sobre alguien que ya
  // estaba inactivo, y no se deshace con un código: el confirm lo dice.
  const handleToggleUsuario = async (u: BotVinculado, activo: boolean): Promise<void> => {
    const nombre = u.perfil_nombre ?? u.telegram_username ?? 'este usuario';
    const ok = window.confirm(
      activo
        ? `¿Volver a prender el bot de ${nombre}?`
        : `¿Apagar el bot de ${nombre}? Queda apagado en todos sus chats hasta que un admin lo vuelva a prender: con un código no vuelve solo.`,
    );
    if (!ok) return;
    setTogglingId(u.telegram_user_id);
    try {
      await onToggleUsuario({ telegram_user_id: u.telegram_user_id, activo });
    } finally {
      setTogglingId(null);
    }
  };

  const handleFilterTipo = (e: ChangeEvent<HTMLSelectElement>): void => {
    const value = e.target.value;
    onFiltersChange({ ...filters, tipo: value === '' ? undefined : value });
    onAuditPageChange(0);
  };

  const handleFilterPerfil = (e: ChangeEvent<HTMLSelectElement>): void => {
    const value = e.target.value;
    onFiltersChange({ ...filters, perfil_id: value === '' ? undefined : value });
    onAuditPageChange(0);
  };

  const handleFilterDesde = (e: ChangeEvent<HTMLInputElement>): void => {
    onFiltersChange({ ...filters, desde: e.target.value });
    onAuditPageChange(0);
  };

  const handleFilterHasta = (e: ChangeEvent<HTMLInputElement>): void => {
    onFiltersChange({ ...filters, hasta: e.target.value });
    onAuditPageChange(0);
  };

  // ============================================================================
  // Render
  // ============================================================================
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-blue-600 rounded-lg">
            <Send className="w-5 h-5 text-white" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Bot Telegram</h1>
            <p className="text-gray-600 dark:text-gray-400 text-sm">
              Quién usa el bot, qué mensajes automáticos recibe y qué consultó.
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          size="md"
          onClick={onRefresh}
          aria-label="Refrescar datos"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          <span className="text-sm font-medium">Refrescar</span>
        </Button>
      </div>

      {/* Stats cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatsCard
          label="Mensajes (rango)"
          value={mensajesEnRango}
          loading={loadingSummary}
          icon={MessageSquare}
          tone="blue"
        />
        <StatsCard
          label="Errores 24h"
          value={erroresUltimas24h}
          loading={loadingSummary}
          icon={AlertTriangle}
          tone={erroresUltimas24h > 0 ? 'red' : 'gray'}
          tooltip="Siempre muestra errores en las últimas 24 horas, independiente del filtro de fechas"
        />
        <StatsCard
          label="Usuarios activos"
          value={usuariosActivos}
          loading={loadingVinculados}
          icon={Users}
          tone="green"
        />
        <StatsCard
          label="Digests enviados (mes)"
          value={digestsEnviados}
          loading={loadingDigests}
          icon={Mail}
          tone="purple"
        />
      </div>

      {/* Sección 1: usuarios vinculados */}
      <section
        aria-labelledby="bot-vinculados-h"
        className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm"
      >
        <div className="px-4 py-3 border-b dark:border-gray-700 flex items-center justify-between">
          <h2 id="bot-vinculados-h" className="text-lg font-semibold text-gray-800 dark:text-white">
            Usuarios vinculados
          </h2>
          <span className="text-sm text-gray-500 dark:text-gray-400">
            {vinculados.length} total — {usuariosActivos} activos
          </span>
        </div>
        {loadingVinculados ? (
          <CargandoContenido><SkeletonTable rows={4} columns={7} /></CargandoContenido>
        ) : vinculados.length === 0 ? (
          <div className="text-center py-8 text-gray-500 dark:text-gray-400">
            <Users className="w-10 h-10 mx-auto mb-2 opacity-50" aria-hidden="true" />
            <p>No hay usuarios vinculados.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full" role="table">
              <thead className="bg-gray-50 dark:bg-gray-700/50">
                <tr>
                  <Th>Nombre</Th>
                  <Th>Email</Th>
                  <Th>Rol</Th>
                  <Th>Sucursal</Th>
                  <Th>Vinculado</Th>
                  <Th>Último uso</Th>
                  <Th>Activo</Th>
                </tr>
              </thead>
              <SinVidrio.Provider value>
                <tbody className="divide-y dark:divide-gray-700">
                  {vinculados.map((u) => (
                    <tr
                      key={u.telegram_user_id}
                      className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-gray-800 dark:text-white">
                        {u.perfil_nombre ?? '(sin nombre)'}
                        {u.telegram_username && (
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            @{u.telegram_username}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400">
                        {u.perfil_email ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400">{u.rol}</td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400">
                        {u.sucursal_nombre ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400 text-sm">
                        {formatFecha(u.vinculado_at)}
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400 text-sm">
                        {u.ultimo_uso_at ? formatDateTime(u.ultimo_uso_at) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <EstadoBotUsuario
                          usuario={u}
                          ocupado={togglingId === u.telegram_user_id}
                          onCambiar={(activo) => handleToggleUsuario(u, activo)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </SinVidrio.Provider>
            </table>
          </div>
        )}
      </section>

      {/* Sección 2: mensajes automáticos (resumen propio + preventistas) */}
      <section
        aria-labelledby="bot-config-digest-h"
        className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm"
      >
        <div className="px-4 sm:px-5 py-4 border-b dark:border-gray-700">
          <h2
            id="bot-config-digest-h"
            className="text-lg font-semibold text-gray-800 dark:text-white"
          >
            Mensajes automáticos
          </h2>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Cada persona recibe estos mensajes en Telegram sin tener que pedirlos. Acá
            configurás el tuyo y el de tus preventistas.
          </p>
        </div>
        {loadingConfigDigest ? (
          <CargandoContenido>
            <div className="p-4 sm:p-5 space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          </CargandoContenido>
        ) : (
          <div className="p-4 sm:p-5 space-y-8">
            <div>
              <h3 className="mb-3 text-sm font-semibold text-gray-500 dark:text-gray-400">
                Tu resumen
              </h3>
              {configPropia ? (
                <TarjetaMensajes
                  config={configPropia}
                  propio
                  onConfigurar={() => setConfigEditando(configPropia)}
                />
              ) : (
                <p className="rounded-lg border border-dashed dark:border-gray-600 px-4 py-4 text-sm text-gray-500 dark:text-gray-400">
                  Todavía no vinculaste tu usuario al bot, así que no hay un resumen para
                  configurar. Vinculalo desde Perfil, en Vincular Telegram.
                </p>
              )}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-semibold text-gray-500 dark:text-gray-400">
                Tus preventistas
              </h3>
              {configPreventistas.length === 0 ? (
                <div className="rounded-lg border border-dashed dark:border-gray-600 px-4 py-6 text-center text-sm text-gray-500 dark:text-gray-400">
                  <Clock className="w-8 h-8 mx-auto mb-2 opacity-50" aria-hidden="true" />
                  <p className="font-medium text-gray-700 dark:text-gray-200">
                    Todavía no hay preventistas con el bot vinculado.
                  </p>
                  <p className="mt-1">
                    Para vincularlo, el preventista entra a la app, va a Perfil y toca Vincular
                    Telegram. Después le manda el código que le aparece al bot.
                  </p>
                </div>
              ) : (
                <ul className="grid gap-4 lg:grid-cols-2">
                  {configPreventistas.map((c) => (
                    <li key={c.perfil_id}>
                      <TarjetaMensajes config={c} onConfigurar={() => setConfigEditando(c)} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Sección 3: digests recientes */}
      <section
        aria-labelledby="bot-digests-h"
        className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm"
      >
        <div className="px-4 py-3 border-b dark:border-gray-700 flex items-center justify-between">
          <h2 id="bot-digests-h" className="text-lg font-semibold text-gray-800 dark:text-white">
            Digests recientes (último mes)
          </h2>
          <span className="text-sm text-gray-500 dark:text-gray-400">{digests.length} envíos</span>
        </div>
        {loadingDigests ? (
          <CargandoContenido><SkeletonTable rows={4} columns={5} /></CargandoContenido>
        ) : digests.length === 0 ? (
          <div className="text-center py-8 text-gray-500 dark:text-gray-400">
            <Mail className="w-10 h-10 mx-auto mb-2 opacity-50" aria-hidden="true" />
            <p>Aún no se enviaron digests en el último mes.</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full" role="table">
                <thead className="bg-gray-50 dark:bg-gray-700/50">
                  <tr>
                    <Th>Fecha</Th>
                    <Th>Admin</Th>
                    <Th>Sucursal</Th>
                    <Th>Status</Th>
                    <Th>Detalle / Error</Th>
                  </tr>
                </thead>
                <tbody className="divide-y dark:divide-gray-700">
                  {digestsPaginados.map((d) => (
                    <tr
                      key={`${d.admin_perfil_id}_${d.fecha}_${d.sent_at}`}
                      className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                    >
                      <td className="px-4 py-3 text-gray-700 dark:text-gray-200">
                        <div className="font-medium">{formatFecha(d.fecha)}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400">
                          {formatDateTime(d.sent_at)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400">
                        {d.perfil_nombre ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-gray-600 dark:text-gray-400">
                        {d.sucursal_nombre ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-1 rounded-full text-xs font-medium ${
                            d.status === 'ok'
                              ? 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                              : d.status === 'error'
                                ? 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300'
                                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'
                          }`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400 max-w-xs truncate">
                        {resumirErrorMeta(d.error_meta)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {digestsTotalPages > 1 && (
              <Paginacion
                page={digestsPage}
                totalPages={digestsTotalPages}
                onChange={onDigestsPageChange}
              />
            )}
          </>
        )}
      </section>

      {/* Sección 4: audit log */}
      <section
        aria-labelledby="bot-audit-h"
        className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm"
      >
        <div className="px-4 py-3 border-b dark:border-gray-700 flex items-center justify-between">
          <h2 id="bot-audit-h" className="text-lg font-semibold text-gray-800 dark:text-white">
            Audit log
          </h2>
          <span className="text-sm text-gray-500 dark:text-gray-400">
            {totalEventos > auditEvents.length
              ? `mostrando ${auditEvents.length} de ${totalEventos} eventos`
              : `${auditEvents.length} eventos`}
          </span>
        </div>

        {/* Filtros */}
        <div className="px-4 py-3 border-b dark:border-gray-700 grid grid-cols-2 md:grid-cols-4 gap-2">
          <label className="flex flex-col text-xs text-gray-600 dark:text-gray-400">
            Desde
            <input
              type="date"
              value={filters.desde}
              onChange={handleFilterDesde}
              className="mt-1 px-2 py-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded text-sm"
              aria-label="Fecha desde"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-600 dark:text-gray-400">
            Hasta
            <input
              type="date"
              value={filters.hasta}
              onChange={handleFilterHasta}
              className="mt-1 px-2 py-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded text-sm"
              aria-label="Fecha hasta"
            />
          </label>
          <label className="flex flex-col text-xs text-gray-600 dark:text-gray-400">
            Tipo
            <select
              value={filters.tipo ?? ''}
              onChange={handleFilterTipo}
              className="mt-1 px-2 py-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded text-sm"
              aria-label="Filtrar por tipo"
            >
              {TIPO_OPCIONES.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-xs text-gray-600 dark:text-gray-400">
            Perfil
            <select
              value={filters.perfil_id ?? ''}
              onChange={handleFilterPerfil}
              className="mt-1 px-2 py-1 border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded text-sm"
              aria-label="Filtrar por perfil"
            >
              <option value="">Todos los perfiles</option>
              {vinculados.map((u) => (
                <option key={u.perfil_id} value={u.perfil_id}>
                  {u.perfil_nombre ?? u.perfil_email ?? u.perfil_id}
                </option>
              ))}
            </select>
          </label>
        </div>

        {loadingAudit ? (
          <CargandoContenido><SkeletonTable rows={4} columns={7} /></CargandoContenido>
        ) : auditEvents.length === 0 ? (
          <div className="text-center py-8 text-gray-500 dark:text-gray-400">
            <MessageSquare className="w-10 h-10 mx-auto mb-2 opacity-50" aria-hidden="true" />
            <p>No hay eventos en el rango seleccionado.</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full" role="table">
                <thead className="bg-gray-50 dark:bg-gray-700/50">
                  <tr>
                    <Th>Fecha</Th>
                    <Th>Perfil</Th>
                    <Th>Rol</Th>
                    <Th>Tipo</Th>
                    <Th>Tool</Th>
                    <Th>Resumen</Th>
                    <Th>Detalle</Th>
                  </tr>
                </thead>
                <tbody className="divide-y dark:divide-gray-700">
                  {auditPaginados.map((ev) => {
                    const badge = TIPO_BADGE[ev.tipo] ?? 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300';
                    return (
                      <tr key={ev.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors">
                        <td className="px-4 py-3 text-xs text-gray-600 dark:text-gray-400 whitespace-nowrap">
                          {formatDateTime(ev.created_at)}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-200">
                          {ev.perfil_nombre ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">
                          {ev.rol ?? '—'}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-1 rounded-full text-xs font-medium ${badge}`}>
                            {ev.tipo}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400">
                          {ev.tool_name ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-400 max-w-xs truncate">
                          {resumirEvento(ev)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => setEventoDetalle(ev)}
                            className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            ver
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {auditTotalPages > 1 && (
              <Paginacion
                page={auditPage}
                totalPages={auditTotalPages}
                onChange={onAuditPageChange}
              />
            )}
          </>
        )}
      </section>

      {/* Modal detalle de evento */}
      {configEditando && (
        <ModalConfigDigest
          config={configEditando}
          onClose={() => setConfigEditando(null)}
          onGuardar={onGuardarConfigDigest}
          onGuardarAviso={onGuardarAvisoAtrasados}
        />
      )}

      {eventoDetalle && (
        <DetalleEventoModal
          evento={eventoDetalle}
          onClose={() => setEventoDetalle(null)}
        />
      )}
    </div>
  );
}

// =============================================================================
// SUBCOMPONENTS
// =============================================================================

/**
 * Las secciones prendidas, en una línea. Muestra las tres primeras y cuenta el
 * resto: la lista completa son diez y no entra.
 */
function ResumenSecciones({ secciones }: { secciones: string[] }): ReactElement {
  if (secciones.length === 0) {
    return <span className="italic text-gray-400 dark:text-gray-500">ninguna</span>;
  }
  const visibles = secciones.slice(0, 3).map(labelSeccion);
  const resto = secciones.length - visibles.length;
  return (
    <span title={secciones.map(labelSeccion).join(', ')}>
      {visibles.join(', ')}
      {resto > 0 && ` +${resto}`}
    </span>
  );
}

interface EstadoBotUsuarioProps {
  usuario: BotVinculado;
  ocupado: boolean;
  onCambiar: (activo: boolean) => void;
}

const PILDORA = 'px-3 py-1 rounded-full text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * Los tres estados de un chat (#1339):
 *   · activo — se puede apagar;
 *   · apagado por un admin (marca en `bot_apagados_por_admin`) — sólo un admin
 *     lo vuelve a prender, con un código no vuelve;
 *   · desvinculado (inactivo sin marca) — puede volver solo con un código; el
 *     admin lo puede prender, o apagar, que le deja la marca sin prenderlo antes.
 */
function EstadoBotUsuario({ usuario: u, ocupado, onCambiar }: EstadoBotUsuarioProps): ReactElement {
  const nombre = u.perfil_nombre ?? u.telegram_username ?? '';
  if (u.activo) {
    return (
      <button
        type="button"
        onClick={() => onCambiar(false)}
        disabled={ocupado}
        className={`${PILDORA} bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 hover:bg-green-200 dark:hover:bg-green-900/50`}
        aria-label={`Apagar el bot de ${nombre}`}
      >
        Activo
      </button>
    );
  }
  if (u.apagado_por_admin) {
    return (
      <div className="space-y-1">
        <button
          type="button"
          onClick={() => onCambiar(true)}
          disabled={ocupado}
          className={`${PILDORA} bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/50`}
          aria-label={`Volver a prender el bot de ${nombre}`}
        >
          Apagado por un admin
        </button>
        {(u.apagado_por_nombre || u.apagado_at) && (
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {[u.apagado_por_nombre, u.apagado_at ? formatFecha(u.apagado_at) : null].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <span className="inline-block px-3 py-1 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
        Desvinculado
      </span>
      <p className="text-xs text-gray-500 dark:text-gray-400">Puede volver solo con un código.</p>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onCambiar(true)}
          disabled={ocupado}
          aria-label={`Volver a prender el bot de ${nombre}`}
        >
          Prender
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => onCambiar(false)}
          disabled={ocupado}
          aria-label={`Apagar el bot de ${nombre}`}
        >
          Apagar
        </Button>
      </div>
    </div>
  );
}

interface TarjetaMensajesProps {
  config: BotDigestConfig;
  /** true = es la fila del admin que mira el panel. */
  propio?: boolean;
  onConfigurar: () => void;
}

/**
 * Una persona y lo que le llega por Telegram, en palabras: no una fila de
 * tabla, para que apile bien en el celular. Los preventistas muestran además el
 * aviso semanal de clientes atrasados; el admin no lo tiene.
 */
function TarjetaMensajes({ config: c, propio = false, onConfigurar }: TarjetaMensajesProps): ReactElement {
  const esPreventista = c.rol === 'preventista';
  const nombre = c.perfil_nombre ?? '(sin nombre)';
  const subtitulo = [esPreventista ? 'Preventista' : 'Admin', c.sucursal_nombre]
    .filter(Boolean)
    .join(' · ');
  return (
    <article
      aria-label={propio ? 'Tu resumen' : `Mensajes de ${nombre}`}
      className="h-full rounded-lg border dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/30 p-4 sm:p-5 flex flex-col gap-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-gray-800 dark:text-white truncate">{nombre}</p>
          <p className="text-xs text-gray-500 dark:text-gray-400">{subtitulo}</p>
        </div>
        <Button
          type="button"
          variant={propio ? 'primary' : 'secondary'}
          size={propio ? 'md' : 'sm'}
          onClick={onConfigurar}
          className="gap-1.5 shrink-0"
          aria-label={`Cambiar el resumen de ${propio ? 'tu usuario' : nombre}`}
        >
          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
          Cambiar
        </Button>
      </div>
      <dl className="space-y-3 text-sm">
        <div>
          <dt className="text-gray-500 dark:text-gray-400">Resumen diario</dt>
          <dd className="font-medium text-gray-800 dark:text-gray-100">
            {describirResumenDiario(c)}
            {!c.configurado && (
              <span className="ml-2 text-xs font-normal italic text-gray-400 dark:text-gray-500">
                sin configurar
              </span>
            )}
            {/* #1387: el resumen sale por cada sucursal asignada; sin ninguna no le llega. */}
            {c.activo && c.sucursales?.length === 0 && (
              <span className="block mt-1 text-xs font-normal text-amber-700 dark:text-amber-300">
                No le llega: no tiene ninguna sucursal asignada.
              </span>
            )}
          </dd>
        </div>
        {c.activo && (
          <div>
            <dt className="text-gray-500 dark:text-gray-400">Qué incluye</dt>
            <dd className="text-gray-700 dark:text-gray-200">
              <ResumenSecciones secciones={c.secciones} />
            </dd>
          </div>
        )}
        {esPreventista && c.aviso_atrasados && (
          <div>
            <dt className="text-gray-500 dark:text-gray-400">Aviso de clientes atrasados</dt>
            <dd className="font-medium text-gray-800 dark:text-gray-100">
              {describirAviso(c.aviso_atrasados)}
            </dd>
          </div>
        )}
      </dl>
      {c.configurado && c.actualizado_at && (
        <p className="mt-auto text-xs text-gray-400 dark:text-gray-500">
          Última edición: {formatDateTime(c.actualizado_at)}
          {c.actualizado_por && ` · por ${c.actualizado_por}`}
        </p>
      )}
    </article>
  );
}

function Th({ children }: { children: ReactNode }): ReactElement {
  return (
    <th
      scope="col"
      className="px-4 py-3 text-left text-xs font-medium text-gray-700 dark:text-gray-300"
    >
      {children}
    </th>
  );
}

interface StatsCardProps {
  label: string;
  value: number;
  loading: boolean;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  tone: 'blue' | 'green' | 'red' | 'purple' | 'gray';
  tooltip?: string;
}

function StatsCard({ label, value, loading, icon: Icon, tone, tooltip }: StatsCardProps): ReactElement {
  const toneClasses: Record<StatsCardProps['tone'], string> = {
    blue: 'bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400',
    green: 'bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400',
    red: 'bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400',
    purple: 'bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400',
    gray: 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400',
  };
  return (
    <div
      className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm p-4 flex items-center gap-3"
      title={tooltip}
    >
      <div className={`p-2 rounded-lg ${toneClasses[tone]}`}>
        <Icon className="w-5 h-5" aria-hidden />
      </div>
      <div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {label}
        </p>
        <p className="text-2xl font-bold text-gray-800 dark:text-white">
          {loading ? '…' : value}
        </p>
      </div>
    </div>
  );
}

interface PaginacionProps {
  page: number;
  totalPages: number;
  onChange: (next: number) => void;
}

function Paginacion({ page, totalPages, onChange }: PaginacionProps): ReactElement {
  return (
    <div className="px-4 py-3 border-t dark:border-gray-700 flex items-center justify-between">
      <span className="text-sm text-gray-600 dark:text-gray-400">
        Página {page + 1} de {totalPages}
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="iconSm"
          onClick={() => onChange(Math.max(0, page - 1))}
          disabled={page === 0}
          className="border border-gray-300 dark:border-gray-700"
          aria-label="Página anterior"
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="iconSm"
          onClick={() => onChange(Math.min(totalPages - 1, page + 1))}
          disabled={page >= totalPages - 1}
          className="border border-gray-300 dark:border-gray-700"
          aria-label="Página siguiente"
        >
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

interface DetalleEventoModalProps {
  evento: BotAuditEvent;
  onClose: () => void;
}

function DetalleEventoModal({ evento, onClose }: DetalleEventoModalProps): ReactElement {
  const json = JSON.stringify(
    {
      id: evento.id,
      created_at: evento.created_at,
      tipo: evento.tipo,
      tool_name: evento.tool_name,
      perfil_id: evento.perfil_id,
      perfil_nombre: evento.perfil_nombre,
      rol: evento.rol,
      telegram_user_id: evento.telegram_user_id,
      texto_usuario: evento.texto_usuario,
      texto_bot: evento.texto_bot,
      parametros: evento.parametros,
      resultado_meta: evento.resultado_meta,
    },
    null,
    2,
  );

  return (
    <EnCapa.Provider value>
      <div
        className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="evento-detalle-h"
        onClick={onClose}
      >
        <div
          className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-3xl w-full max-h-[80vh] overflow-hidden flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-4 py-3 border-b dark:border-gray-700 flex items-center justify-between">
            <h3 id="evento-detalle-h" className="font-semibold text-gray-800 dark:text-white">
              Evento #{evento.id} — {evento.tipo}
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="iconSm"
              onClick={onClose}
              aria-label="Cerrar detalle"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
          <pre className="overflow-auto p-4 text-xs text-gray-700 dark:text-gray-200 bg-gray-50 dark:bg-gray-900 flex-1">
            {json}
          </pre>
        </div>
      </div>
    </EnCapa.Provider>
  );
}

// =============================================================================
// HELPERS
// =============================================================================

function resumirEvento(ev: BotAuditEvent): string {
  if (ev.texto_usuario) return ev.texto_usuario;
  if (ev.tool_name) return `tool: ${ev.tool_name}`;
  if (ev.texto_bot) return ev.texto_bot;
  return '—';
}

function resumirErrorMeta(meta: unknown): string {
  if (!meta) return '—';
  if (typeof meta === 'string') return meta;
  try {
    const stringified = JSON.stringify(meta);
    return stringified.length > 80 ? `${stringified.slice(0, 80)}…` : stringified;
  } catch {
    return '—';
  }
}
