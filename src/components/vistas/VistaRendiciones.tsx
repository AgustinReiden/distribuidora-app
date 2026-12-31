/**
 * Vista de rendiciones (resumen auto-calculado + cierre + resolucion).
 * Muestra resumen por (dia de pago, transportista) con breakdown por forma de
 * pago, total entregado ese dia (comparador secundario), gastos del dia y
 * estado (pendiente/confirmada/disconformidad/resuelta).
 *
 * #724: el transportista entra como "Mis cobros". Las RPC de lectura ya le
 * devuelven sólo su propia fila (y 42501 si pide la de otro); acá se le sacan
 * las acciones de control, que el servidor le rechazaría (`permisos.ts`: no se
 * muestra un botón que el servidor rechaza), el filtro de transportista y lo
 * que sale de la cuenta corriente de los clientes (deuda pendiente y ficha).
 */
import React, { Suspense, useState, useEffect, useCallback, useMemo } from 'react'
import {
  Banknote,
  Calendar,
  User,
  CheckCircle,
  Clock,
  Filter,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  FileText,
  Receipt,
  Download,
  Wallet,
  Users,
  IdCard
} from 'lucide-react'
import { diaArgentino, fechaHaceDias, fechaLocalISO, formatDateTime, formatPrecio } from '../../utils/formatters'

/** Ola 3 (#1730, decisión del dueño 01/12): el encargado reabre hasta 7 días después del día de la rendición. */
const DIAS_ENCARGADO_REABRE = 7
/** Días entre el día de la rendición y hoy argentino (como `_tablero_hoy()`). */
function diasDesde(fecha: string): number {
  return Math.round((Date.parse(diaArgentino(new Date().toISOString())) - Date.parse(fecha)) / 86_400_000)
}
import { Button } from '../ui/Button'
import QueryErrorState from '../layout/QueryErrorState'
import { supabase } from '../../hooks/supabase/base'
import { useRendiciones } from '../../hooks/supabase'
import { useQueryClient } from '@tanstack/react-query'
import { useTransportistasQuery, useUsuariosQuery, useClienteQuery, gastosKeys, personalKeys } from '../../hooks/queries'
import { useNotification } from '../../contexts/NotificationContext'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { FORMAS_PAGO, formaPagoLabel } from '../../constants/formasPago'
import type { ResumenRendicionDiaria, PerfilDB, EstadoRendicion, CambiosGastosRendicion, ClienteDB, ConteoGuardado, ResolucionRendicion } from '../../types'
import { claveRendicion, cobrosVistosDe, efectivoAEntregar, quienCerro } from '../../utils/rendicionGastos'
import { gastosDeResolucion, textoFaltante } from '../../utils/faltantesRendicion'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { faltantesParaMostrar, pendienteDelFaltante, puedeCorregirCobro, quienesCobranDe } from '../../utils/quienCobro'
import CorregirCobro from '../rendiciones/CorregirCobro'
import CobrarFaltante from '../rendiciones/CobrarFaltante'
import DiferenciasCajaMes from '../rendiciones/DiferenciasCajaMes'
import AvisoCajasSinCerrar from '../rendiciones/AvisoCajasSinCerrar'
import { conteosDeCajaKeys, useConteosDeCajaQuery } from '../../hooks/queries/useConteosDeCajaQuery'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { cajasSinCerrarKeys } from '../../hooks/queries/useCajasSinCerrarQuery'
import { rendicionCerradaKeys } from '../../hooks/queries/useRendicionCerradaQuery'
import { ultimaFechaCajaCerradaKeys } from '../../hooks/queries/useUltimaFechaCajaCerradaQuery'
import { filtrosDeCajasSinCerrar, quedaSinCerrar, quedaSinControlar } from '../../utils/cajasSinCerrar'
import ParaRevisarDelReparto from '../rendiciones/ParaRevisarDelReparto'
import TransferenciasAVerificar from '../rendiciones/TransferenciasAVerificar'
import { vueltaDelRepartoKeys } from '../../hooks/queries/useVueltaDelRepartoQuery'
import { frenoDelCierre } from '../../utils/cierreConPendientes'
import RedondeosDeRendicion from '../rendiciones/RedondeosDeRendicion'
import type { PersonaQueCobra } from '../rendiciones/CampoQuienCobro'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { SinVidrio } from '../ui/vidrio'
import EnlacePedido from '../enlaces/EnlacePedido'
import BotonLimpiar from '../ui/BotonLimpiar'
import { useFiltrosRecordados, useSoltarFiltroHuerfano } from '../../hooks/useFiltrosRecordados'

const SIN_CONEXION_DETALLE = 'Sin conexión. Revisá la señal e intentá de nuevo.'

const ModalCerrarRendicion = lazyWithReload(() => import('../modals/ModalCerrarRendicion'))
const ModalResolverRendicion = lazyWithReload(() => import('../modals/ModalResolverRendicion'))
const ModalDeshacerResolucion = lazyWithReload(() => import('../modals/ModalDeshacerResolucion'))
const ModalCtaCtePendiente = lazyWithReload(() => import('../modals/ModalCtaCtePendiente'))
const ModalFichaCliente = lazyWithReload(() => import('../modals/ModalFichaCliente'))
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
const ModalReabrirControl = lazyWithReload(() => import('../modals/ModalReabrirControl'))

function formatFechaCorta(fechaISO: string): string {
  const [y, m, d] = fechaISO.split('-')
  return `${d}/${m}/${y}`
}

// WP-15 (#705): mapa estático, clases completas — Tailwind no ve una clase de
// texto/color armada en runtime por interpolación (no hay safelist). Cubre
// los 7 colores que puede traer `meta.color` (ver FORMAS_PAGO en
// constants/formasPago.ts); una clave fuera de ese set cae al neutro.
const FORMA_PAGO_TEXT_COLOR: Record<string, string> = {
  emerald: 'text-emerald-700 dark:text-emerald-400',
  sky: 'text-sky-700 dark:text-sky-400',
  purple: 'text-purple-700 dark:text-purple-400',
  amber: 'text-amber-700 dark:text-amber-400',
  indigo: 'text-indigo-700 dark:text-indigo-400',
  rose: 'text-rose-700 dark:text-rose-400',
  slate: 'text-slate-700 dark:text-slate-400',
  orange: 'text-orange-700 dark:text-orange-400',
  teal: 'text-teal-700 dark:text-teal-400'
}

const FORMA_PAGO_TEXT_COLOR_NEUTRAL = 'text-gray-700 dark:text-gray-400'

const ESTADO_STYLES: Record<EstadoRendicion, { label: string; badge: string }> = {
  pendiente: {
    label: 'Pendiente',
    badge: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
  },
  confirmada: {
    label: 'Confirmada',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
  },
  disconformidad: {
    label: 'Disconformidad',
    badge: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
  },
  resuelta: {
    label: 'Resuelta',
    badge: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
  }
}

/** Una pendiente de antes de que la sucursal empezara a cerrar cajas (`quedaSinControlar`). */
const SIN_CONTROLAR_STYLE = {
  label: 'Sin controlar',
  badge: 'border border-dashed border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-400'
}

/** Fila del detalle de una rendición: cliente + quién cobró (RPC obtener_detalle_rendicion, migs 135/137/140). */
interface DetalleRendicionCliente {
  cliente_id: number
  cliente_nombre: string
  /** Usuario que registró el pago. Ojo: puede no ser el transportista de la
   *  rendición — un saldo viejo cobrado en el mostrador figura bajo el
   *  transportista que repartió ese pedido. */
  cobrado_por_id: string | null
  cobrado_por: string
  total: number
  total_entregas: number
  total_ctascte: number
  efectivo: number
  transferencia: number
  cheque: number
  tarjeta: number
  otros: number
  cantidad_pagos: number
}

/** Un pago individual dentro de la rendición (RPC obtener_pagos_rendicion_cliente, mig 142). */
interface PagoRendicion {
  pago_id: number
  created_at: string
  monto: number
  forma_pago: string
  referencia: string | null
  notas: string | null
  pedido_id: number | null
  pedido_fecha: string | null
  pedido_estado: string | null
  cobrado_por: string
  es_entrega_del_dia: boolean
}

/** Claves de forma de pago que se pueden usar para filtrar el detalle. */
type FormaKey = 'efectivo' | 'transferencia' | 'cheque' | 'tarjeta' | 'otros'

const FORMA_LABELS: Record<FormaKey, string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  cheque: 'Cheque',
  tarjeta: 'Tarjeta',
  otros: 'Otros'
}

interface ResumenCardProps {
  resumen: ResumenRendicionDiaria
  onCerrar: (resumen: ResumenRendicionDiaria) => void
  onResolver: (resumen: ResumenRendicionDiaria) => void
  onDeshacer?: (resumen: ResumenRendicionDiaria) => void
  /** Reabrir un día controlado, a propósito (#1342): es el único camino desde la app. */
  onReabrir: (resumen: ResumenRendicionDiaria) => void
  onVerFicha: (clienteId: number) => void
  /** Transportista mirando lo suyo (#724): sin cerrar/resolver ni ficha del cliente. */
  soloLectura?: boolean
  /** Encargado mirando su propia rendición (#1328): no la cierra ni la resuelve. */
  esPropia?: boolean
  /** Sólo el admin resuelve una disconformidad y deshace una resolución; el encargado ve que la resuelve un admin. */
  esAdmin?: boolean
  /** Quien mira es encargado (corrige cobros de una rendición abierta de un chofer). */
  esEncargado?: boolean
  /**
   * T4 (#1710): la rendición es de un encargado (lo que cobró en la oficina). La confirma un admin,
   * nunca un encargado.
   */
  esDeEncargado?: boolean
  /** Sólo para el admin: a quién le puede pasar un cobro o quién recibió lo que pagó el cliente. */
  personas?: PersonaQueCobra[]
  yoId?: string | null
  /** Es de antes de que la sucursal empezara a cerrar: no se pide, pero se puede cerrar igual. */
  sinControlar?: boolean
  /** Con «primero se cuenta y después se ve», una sin cerrar que nadie contó: no dice ninguna cifra. */
  sinContar?: boolean
  /** Algo cambió (un cobro corregido, lo que pagó el cliente): recargar. */
  onCambio?: () => void
}

function ResumenCard({ resumen, onCerrar, onResolver, onDeshacer, onReabrir, onVerFicha, soloLectura = false, esPropia = false, esAdmin = false, esEncargado = false, esDeEncargado = false, personas, yoId, sinControlar = false, sinContar = false, onCambio }: ResumenCardProps): React.ReactElement {
  const [expandido, setExpandido] = useState(false)
  // T4: el cobro que se está corrigiendo y la línea de faltante que el cliente está pagando.
  const [corrigiendo, setCorrigiendo] = useState<number | null>(null)
  const [cobrandoFaltante, setCobrandoFaltante] = useState<number | null>(null)
  const sePuedeCorregir = !soloLectura && puedeCorregirCobro({ esAdmin, esEncargado, estado: resumen.estado, esDeEncargado })
  const faltantesVistos = faltantesParaMostrar(resumen.total_faltantes_empleados)
  const [detalle, setDetalle] = useState<DetalleRendicionCliente[] | null>(null)
  const [loadingDetalle, setLoadingDetalle] = useState(false)
  // Un error del backend tiene que verse. Antes se hacía setDetalle([]) y el
  // fallo quedaba disfrazado de "no hay datos" (así pasó inadvertido meses que
  // la RPC fallaba por un tipo mal declarado).
  const [errorDetalle, setErrorDetalle] = useState<string>('')
  const [exportando, setExportando] = useState(false)
  // Drill-down al pago: fila abierta (cliente+cobrador) y sus pagos ya traídos.
  const [filaAbierta, setFilaAbierta] = useState<string | null>(null)
  const [pagosPorFila, setPagosPorFila] = useState<Record<string, PagoRendicion[]>>({})
  const [cargandoPagos, setCargandoPagos] = useState<string | null>(null)
  // Drill-down: al clickear una forma de pago del breakdown se filtra el detalle
  // por cliente para ver quien compone ese total.
  const [formaFiltro, setFormaFiltro] = useState<FormaKey | null>(null)
  const estadoStyle = sinControlar ? SIN_CONTROLAR_STYLE : ESTADO_STYLES[resumen.estado]

  const desgloses = useMemo(() => {
    const mapa: Record<string, number> = {
      efectivo: resumen.total_efectivo,
      transferencia: resumen.total_transferencia,
      cheque: resumen.total_cheque,
      cuenta_corriente: resumen.total_cuenta_corriente,
      tarjeta: resumen.total_tarjeta,
      otros: resumen.total_otros
    }
    return FORMAS_PAGO
      .map(fp => ({ meta: fp, value: mapa[fp.value] || 0 }))
      .filter(d => d.value > 0)
  }, [resumen])

  const diferencia = resumen.total_general - resumen.total_entregado
  const diferenciaStr = diferencia === 0
    ? 'Cobrado igual a entregado'
    : diferencia > 0
      ? `+${formatPrecio(diferencia)} cobrado sobre entregado`
      : `${formatPrecio(diferencia)} cobrado menos que entregado`

  // Detalle por cliente: se carga cada vez que se expande la tarjeta.
  // OJO: las deps NO pueden incluir `detalle`/`loadingDetalle`. Al setear el
  // loading se re-dispararia el effect, su cleanup cancelaria el fetch en vuelo
  // y el "Cargando detalle..." quedaba colgado para siempre.
  useEffect(() => {
    if (!expandido || sinContar) return
    let cancelado = false
    setLoadingDetalle(true)
    void (async () => {
      const { data, error } = await supabase.rpc('obtener_detalle_rendicion', {
        p_fecha: resumen.fecha,
        p_transportista_id: resumen.transportista_id
      })
      if (cancelado) return
      if (error) {
        // El mensaje se muestra detrás de "No se pudo cargar el detalle:", así que el de
        // sin conexión no repite esa frase.
        setErrorDetalle(errorDeSupabase(error, SIN_CONEXION_DETALLE).message || 'No se pudo cargar el detalle')
        setDetalle([])
      } else {
        setErrorDetalle('')
        setDetalle((data || []).map((r: Record<string, unknown>) => ({
          cliente_id: Number(r.cliente_id),
          cliente_nombre: String(r.cliente_nombre ?? 'Cliente'),
          cobrado_por_id: (r.cobrado_por_id as string | null) ?? null,
          cobrado_por: String(r.cobrado_por ?? 'Sin usuario'),
          total: Number(r.total) || 0,
          total_entregas: Number(r.total_entregas) || 0,
          total_ctascte: Number(r.total_ctascte) || 0,
          efectivo: Number(r.efectivo) || 0,
          transferencia: Number(r.transferencia) || 0,
          cheque: Number(r.cheque) || 0,
          tarjeta: Number(r.tarjeta) || 0,
          // Vale blanco ya no es forma de pago: si la RPC todavía devuelve la columna por
          // cliente, se pliega a "otros" (`?? 0` si ya no existe).
          otros: (Number(r.otros) || 0) + (Number(r.vale_blanco ?? 0) || 0),
          cantidad_pagos: Number(r.cantidad_pagos) || 0
        })))
      }
      setLoadingDetalle(false)
    })()
    return () => { cancelado = true }
  }, [expandido, sinContar, resumen.fecha, resumen.transportista_id])

  const clientesCtasCtes = useMemo(
    () => (detalle ?? []).filter(d => d.total_ctascte > 0),
    [detalle]
  )

  // Quién cargó cada cobro de esta rendición. Desde la T4 (#1710) la rendición es de quien cobró;
  // la oficina puede haber cargado a su nombre (la entrega con pago, la parada).
  const porCobrador = useMemo(() => {
    const m = new Map<string, number>()
    for (const d of detalle ?? []) m.set(d.cobrado_por, (m.get(d.cobrado_por) ?? 0) + d.total)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [detalle])

  // Filas visibles: con filtro activo, solo los clientes que aportaron a esa forma.
  const detalleVisible = useMemo(() => {
    if (!detalle) return []
    if (!formaFiltro) return detalle
    return detalle.filter(d => (d[formaFiltro] || 0) > 0)
  }, [detalle, formaFiltro])

  const filaKey = (d: DetalleRendicionCliente) => `${d.cliente_id}-${d.cobrado_por_id ?? 'x'}`

  /** Abre/cierra una fila del detalle y trae sus pagos la primera vez. */
  const toggleFila = useCallback(async (d: DetalleRendicionCliente) => {
    const key = filaKey(d)
    if (filaAbierta === key) { setFilaAbierta(null); return }
    setFilaAbierta(key)
    if (pagosPorFila[key]) return

    setCargandoPagos(key)
    const { data, error } = await supabase.rpc('obtener_pagos_rendicion_cliente', {
      p_fecha: resumen.fecha,
      p_transportista_id: resumen.transportista_id,
      p_cliente_id: d.cliente_id
    })
    if (error) {
      setErrorDetalle(errorDeSupabase(error, SIN_CONEXION_DETALLE).message || 'No se pudieron cargar los pagos')
      setPagosPorFila(prev => ({ ...prev, [key]: [] }))
    } else {
      setPagosPorFila(prev => ({
        ...prev,
        [key]: (data || []).map((r: Record<string, unknown>) => ({
          pago_id: Number(r.pago_id),
          created_at: String(r.created_at ?? ''),
          monto: Number(r.monto) || 0,
          forma_pago: String(r.forma_pago ?? ''),
          referencia: (r.referencia as string | null) ?? null,
          notas: (r.notas as string | null) ?? null,
          pedido_id: r.pedido_id != null ? Number(r.pedido_id) : null,
          pedido_fecha: (r.pedido_fecha as string | null) ?? null,
          pedido_estado: (r.pedido_estado as string | null) ?? null,
          cobrado_por: String(r.cobrado_por ?? 'Sin usuario'),
          es_entrega_del_dia: Boolean(r.es_entrega_del_dia)
        }))
      }))
    }
    setCargandoPagos(null)
  }, [filaAbierta, pagosPorFila, resumen.fecha, resumen.transportista_id])

  const handleExportarExcel = useCallback(async () => {
    if (!detalle || detalle.length === 0) return
    setExportando(true)
    try {
      const filas = detalle.map(d => ({
        Cliente: d.cliente_nombre,
        Cargó: d.cobrado_por,
        Total: d.total,
        'Entregas (dia)': d.total_entregas,
        'Ctas Ctes': d.total_ctascte,
        Efectivo: d.efectivo,
        Transferencia: d.transferencia,
        Cheque: d.cheque,
        Tarjeta: d.tarjeta,
        Otros: d.otros,
        'Nro pagos': d.cantidad_pagos
      }))
      const { createMultiSheetExcel } = await import('../../utils/excel')
      await createMultiSheetExcel(
        [{ name: 'Detalle', data: filas, columnWidths: [28, 16, 14, 14, 14, 12, 14, 12, 12, 10, 8] }],
        `rendicion-${resumen.transportista_nombre}-${resumen.fecha}`.replace(/\s+/g, '_'),
        { recurso: 'rendiciones.excel', filtros: { fecha: resumen.fecha, transportista_id: resumen.transportista_id } }
      )
    } finally {
      setExportando(false)
    }
  }, [detalle, resumen.transportista_nombre, resumen.fecha, resumen.transportista_id])

  const efectivoAEntregarResumen = efectivoAEntregar(
    resumen.total_efectivo, resumen.total_gastos, resumen.total_pagos_personal, resumen.total_faltantes_empleados,
  )
  const gastosDeLaResolucion = gastosDeResolucion(resumen.faltantes)

  return (
    <div data-tarjeta-rendicion className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-xs overflow-hidden">
      <div className="p-4">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div className="flex-1 min-w-[200px]">
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <User className="w-4 h-4 text-gray-500" />
              <span className="font-semibold text-gray-800 dark:text-white">
                {resumen.transportista_nombre}
              </span>
              {esDeEncargado && (
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">
                  Encargado · cobros de la oficina
                </span>
              )}
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${estadoStyle.badge}`}>
                {estadoStyle.label}
              </span>
            </div>
            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400 flex-wrap">
              <Calendar className="w-4 h-4" />
              <span>{formatFechaCorta(resumen.fecha)}</span>
              <span className="px-2 py-0.5 rounded-full text-xs bg-gray-100 dark:bg-gray-700">
                {resumen.cantidad_pedidos} {resumen.cantidad_pedidos === 1 ? 'pedido entregado' : 'pedidos entregados'}
              </span>
            </div>
          </div>

          {!sinContar && <div className="text-right">
            <p className="text-xs text-gray-500 dark:text-gray-400">Cobrado ese día</p>
            <p className="text-2xl font-bold text-gray-800 dark:text-white">
              {formatPrecio(resumen.total_general)}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Entregado: <span className="font-medium">{formatPrecio(resumen.total_entregado)}</span>
            </p>
          </div>}
        </div>

        {sinContar ? (
          <div className="mt-4 bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <p className="text-xs text-gray-500 dark:text-gray-400">Cobros y efectivo a entregar</p>
            <p className="font-semibold text-gray-800 dark:text-white">Se ve después de contar</p>
          </div>
        ) : (<>

        {/* Division Entregas vs Ctas Ctes */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          <div className="bg-emerald-50 dark:bg-emerald-900/15 border border-emerald-200 dark:border-emerald-800 rounded-lg p-2.5">
            <p className="text-xs text-emerald-700 dark:text-emerald-300">Entregas (cobro del día)</p>
            <p className="font-bold text-emerald-700 dark:text-emerald-400">{formatPrecio(resumen.total_entregas)}</p>
          </div>
          <div className="bg-blue-50 dark:bg-blue-900/15 border border-blue-200 dark:border-blue-800 rounded-lg p-2.5">
            <p className="text-xs text-blue-700 dark:text-blue-300">Ctas Ctes (cobro de saldos)</p>
            <p className="font-bold text-blue-700 dark:text-blue-400">{formatPrecio(resumen.total_ctascte)}</p>
          </div>
        </div>

        {/* Breakdown por forma de pago (solo las que tienen monto) */}
        {desgloses.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-4">
            {desgloses.map(({ meta, value }) => (
              <div key={meta.value} className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-2">
                <p className="text-xs text-gray-500 dark:text-gray-400">{meta.label}</p>
                <p className={`font-bold ${FORMA_PAGO_TEXT_COLOR[meta.color] ?? FORMA_PAGO_TEXT_COLOR_NEUTRAL}`}>{formatPrecio(value)}</p>
              </div>
            ))}
          </div>
        )}

        {/* Efectivo a entregar: lo cobrado en efectivo menos los gastos y los pagos al personal con esa plata */}
        {(resumen.total_efectivo > 0 || resumen.cantidad_gastos > 0 || resumen.total_pagos_personal > 0 || resumen.total_faltantes_empleados !== 0 || resumen.faltantes.length > 0) && (
          <div className="mt-4 bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <p className="text-xs text-gray-500 dark:text-gray-400">Efectivo a entregar</p>
            <p className={`text-xl font-bold ${efectivoAEntregarResumen < 0 ? 'text-red-600' : 'text-gray-800 dark:text-white'}`}>
              {formatPrecio(efectivoAEntregarResumen)}
            </p>
            {(resumen.cantidad_gastos > 0 || resumen.total_pagos_personal > 0 || resumen.total_faltantes_empleados !== 0) && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {[
                  `${formatPrecio(resumen.total_efectivo)} cobrados en efectivo`,
                  resumen.cantidad_gastos > 0
                    ? `${formatPrecio(resumen.total_gastos)} de ${resumen.cantidad_gastos} ${resumen.cantidad_gastos === 1 ? 'gasto pagado' : 'gastos pagados'} con esa plata`
                    : null,
                  resumen.total_pagos_personal > 0
                    ? `${formatPrecio(resumen.total_pagos_personal)} pagados al personal con esa plata`
                    : null,
                  faltantesVistos.cargados > 0
                    ? `${formatPrecio(faltantesVistos.cargados)} de faltantes a cargo de empleados`
                    : null,
                ].filter(Boolean).join(' − ')}
                {faltantesVistos.cobradosContraFaltantes > 0 &&
                  ` + ${formatPrecio(faltantesVistos.cobradosContraFaltantes)} que pagaron clientes contra faltantes de choferes`}
              </p>
            )}
            {resumen.efectivo_contado != null && (
              <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                {`Contado al cerrar: ${formatPrecio(resumen.efectivo_contado)}`}
                {` · ${(() => {
                  const dif = Math.round((efectivoAEntregarResumen - resumen.efectivo_contado) * 100) / 100
                  return dif === 0 ? 'sin diferencia' : dif > 0 ? `faltan ${formatPrecio(dif)}` : `sobran ${formatPrecio(-dif)}`
                })()}`}
              </p>
            )}
            {resumen.efectivo_contado_original != null && (
              <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                {`Corregido: se habían contado ${formatPrecio(resumen.efectivo_contado_original)}`}
                {resumen.contado_corregido_motivo ? ` · ${resumen.contado_corregido_motivo}` : ''}
              </p>
            )}
            {/* #1736 (decisión del dueño 02/12): cada reapertura, y de una disconformidad la nota del desacuerdo. */}
            {(resumen.reaperturas ?? []).map((r, i) => (
              <p key={`${r.reabierta_at}-${i}`} className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                {`Reabierta ${formatDateTime(r.reabierta_at)}: ${r.motivo}`}
                {r.efectivo_contado != null ? ` · se habían contado ${formatPrecio(r.efectivo_contado)}` : ''}
                {r.estado_anterior === 'disconformidad'
                  ? ` · estaba en disconformidad${r.disconformidad_at ? ` desde ${formatDateTime(r.disconformidad_at)}` : ''}`
                    + `${r.disconformidad_observaciones ? `: «${r.disconformidad_observaciones}»` : ''}`
                  : ''}
              </p>
            ))}
            {/* #1699 (P1): el detalle de los redondeos del día. */}
            <RedondeosDeRendicion redondeos={resumen.redondeos} className="mt-0.5" />
            {efectivoAEntregarResumen < 0 && (
              <p role="alert" className="text-xs text-red-600 mt-0.5">
                {resumen.total_faltantes_empleados > 0
                  ? 'Los gastos, los pagos al personal y los faltantes superan el efectivo cobrado.'
                  : resumen.total_pagos_personal > 0
                    ? 'Los gastos y los pagos al personal superan el efectivo cobrado.'
                    : 'Los gastos superan el efectivo cobrado.'}
              </p>
            )}
            {resumen.gastos.length > 0 && (
              <div className="mt-2 flex items-center gap-2 text-xs flex-wrap">
                {resumen.gastos.map(g => (
                  <span
                    key={g.id}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300"
                  >
                    <Receipt className="w-3 h-3" aria-hidden="true" />
                    {`${g.rubro?.nombre ?? 'Gasto'}${g.vehiculo ? ` · ${g.vehiculo.descripcion} ${g.vehiculo.patente}` : ''} · ${formatPrecio(g.monto_total)}`}
                    {gastosDeLaResolucion.has(g.id) && (
                      <span className="font-medium">De la resolución de la diferencia</span>
                    )}
                  </span>
                ))}
              </div>
            )}
            {/* Ola 3 (#1730): el sobrante de caja no es una diferencia imputada: va con su rótulo. */}
            {resumen.faltantes.some(f => f.causal === 'sobrante') && (
              <div className="mt-2">
                <p className="text-xs font-medium text-gray-600 dark:text-gray-300">Sobrante de caja</p>
                <ul className="mt-1 space-y-0.5 text-xs text-gray-700 dark:text-gray-300">
                  {resumen.faltantes.filter(f => f.causal === 'sobrante').map(f => (
                    <li key={f.id}>{textoFaltante(f)}</li>
                  ))}
                </ul>
              </div>
            )}
            {resumen.faltantes.some(f => f.causal !== 'sobrante') && (
              <div className="mt-2">
                <p className="text-xs font-medium text-gray-600 dark:text-gray-300">Diferencia imputada</p>
                <ul className="mt-1 space-y-0.5 text-xs text-gray-700 dark:text-gray-300">
                  {resumen.faltantes.filter(f => f.causal !== 'sobrante').map(f => {
                    const pendiente = pendienteDelFaltante(f)
                    const recuperado = Number(f.recuperado ?? 0)
                    return (
                      <li key={f.id}>
                        {textoFaltante(f)}
                        {recuperado > 0 && (
                          <span className="text-emerald-700 dark:text-emerald-300"> · el cliente ya pagó {formatPrecio(recuperado)}</span>
                        )}
                        {!soloLectura && esAdmin && pendiente > 0 && cobrandoFaltante !== f.id && (
                          <button
                            type="button"
                            onClick={() => setCobrandoFaltante(f.id)}
                            className="ml-2 text-blue-600 dark:text-blue-400 underline"
                          >
                            Lo pagó el cliente
                          </button>
                        )}
                        {cobrandoFaltante === f.id && (
                          <CobrarFaltante
                            faltanteId={f.id}
                            pendiente={pendiente}
                            personas={personas ?? []}
                            yoId={yoId}
                            onCancelar={() => setCobrandoFaltante(null)}
                            onHecho={() => { setCobrandoFaltante(null); onCambio?.() }}
                          />
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        </>)}

        {/* Indicador de observaciones */}
        {resumen.observaciones && (
          <div className="mt-3 flex items-center gap-3 text-xs flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">
              <FileText className="w-3 h-3" />
              Con observaciones
            </span>
          </div>
        )}

        {/* Footer con estado + acciones */}
        <div className="flex items-center justify-between mt-4 pt-3 border-t border-gray-200 dark:border-gray-700 flex-wrap gap-2">
          <div className="flex items-center gap-2 text-sm">
            {resumen.estado === 'confirmada' && (
              <>
                <CheckCircle className="w-5 h-5 text-emerald-500" />
                <div>
                  <p className="font-medium text-emerald-700 dark:text-emerald-400">Confirmada</p>
                  {resumen.controlada_at && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {new Date(resumen.controlada_at).toLocaleString('es-AR')}
                      {resumen.controlada_por_nombre && ` por ${resumen.controlada_por_nombre}`}
                    </p>
                  )}
                </div>
              </>
            )}
            {resumen.estado === 'disconformidad' && (
              <>
                <AlertTriangle className="w-5 h-5 text-red-500" />
                <div>
                  <p className="font-medium text-red-700 dark:text-red-400">Disconformidad</p>
                  {resumen.controlada_at && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      Reportada {new Date(resumen.controlada_at).toLocaleString('es-AR')}
                      {resumen.controlada_por_nombre && ` por ${resumen.controlada_por_nombre}`}
                    </p>
                  )}
                </div>
              </>
            )}
            {resumen.estado === 'resuelta' && (
              <>
                <CheckCircle className="w-5 h-5 text-blue-500" />
                <div>
                  <p className="font-medium text-blue-700 dark:text-blue-400">Resuelta</p>
                  {resumen.resuelta_at && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {new Date(resumen.resuelta_at).toLocaleString('es-AR')}
                      {resumen.resuelta_por_nombre && ` por ${resumen.resuelta_por_nombre}`}
                    </p>
                  )}
                </div>
              </>
            )}
            {/* T5 (decisión del dueño 28/11): toda rendición cerrada dice quién la cerró. */}
            {quienCerro(resumen) && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                Cerró: {quienCerro(resumen)}
              </span>
            )}
            {resumen.estado === 'pendiente' && (
              <>
                <Clock className="w-5 h-5 shrink-0 text-gray-400" />
                <p className="text-gray-600 dark:text-gray-400">
                  {sinControlar ? 'Sin controlar: es de antes de empezar a cerrar las cajas' : 'Pendiente de control'}
                </p>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setExpandido(!expandido)}
              className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
            >
              {expandido ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              Detalle
            </Button>

            {soloLectura ? null : esPropia || (esDeEncargado && !esAdmin) ? (
              (resumen.estado === 'pendiente' || resumen.estado === 'disconformidad') && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {esDeEncargado ? 'La rendición de un encargado la confirma un admin' : 'Tu rendición la confirma otro encargado o un admin'}
                </p>
              )
            ) : resumen.estado === 'disconformidad' ? (
              esAdmin ? (
                <>
                  {/* T5 (decisión del dueño 28/11): el admin corrige los gastos sin reabrirla. */}
                  <Button
                    onClick={() => onCerrar(resumen)}
                    variant="secondary"
                    size="md"
                  >
                    Editar cierre
                  </Button>
                  <Button
                    onClick={() => onResolver(resumen)}
                    variant="primary"
                    size="md"
                  >
                    Resolver
                  </Button>
                  {/* #1736 (decisión del dueño 02/12): el admin también la reabre, con motivo, para corregir
                      una entrega; después la vuelve a cerrar y a resolver. */}
                  <Button
                    onClick={() => onReabrir(resumen)}
                    variant="secondary"
                    size="md"
                  >
                    Reabrir control
                  </Button>
                </>
              ) : (
                <p className="text-xs text-gray-500 dark:text-gray-400">La resuelve un admin</p>
              )
            ) : resumen.estado === 'resuelta' || resumen.faltantes.length > 0 ? (
              // #1547 (REN-4): reabrir o editar el cierre dejaba el faltante cargado al empleado. Una
              // resolución se deshace toda junta, con «Deshacer resolución» (sólo el admin, abajo).
              !esAdmin && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Para reabrirla, un admin tiene que deshacer la resolución
                </p>
              )
            ) : (
              <>
                {/* Ola 3 (#1730, decisión del dueño 01/12): una confirmada no se corrige por abajo: se reabre
                    y se vuelve a cerrar con el efectivo contado. */}
                {resumen.estado === 'confirmada' ? (
                  // Decisión del dueño 01/12: un encargado reabre sólo la que cerró él; la de un admin, un admin.
                  esAdmin || (resumen.controlada_por_id != null && resumen.controlada_por_id === yoId
                              && diasDesde(resumen.fecha) <= DIAS_ENCARGADO_REABRE) ? (
                    <Button
                      onClick={() => onReabrir(resumen)}
                      variant="secondary"
                      size="md"
                    >
                      Reabrir control
                    </Button>
                  ) : (
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {resumen.controlada_por_id === yoId
                        ? `Pasaron más de ${DIAS_ENCARGADO_REABRE} días: la reabre un admin`
                        : `La reabre ${resumen.controlada_por_nombre ? `${resumen.controlada_por_nombre} o ` : ''}un admin`}
                    </p>
                  )
                ) : (
                  <Button
                    onClick={() => onCerrar(resumen)}
                    variant="primary"
                    size="md"
                  >
                    Cerrar rendición
                  </Button>
                )}
              </>
            )}

            {!soloLectura && esAdmin && onDeshacer && (resumen.estado === 'resuelta' || resumen.faltantes.length > 0) && (
              <Button
                onClick={() => onDeshacer(resumen)}
                variant="secondary"
                size="md"
              >
                Deshacer resolución
              </Button>
            )}
          </div>
        </div>

        {expandido && sinContar && (
          <p className="mt-4 pt-3 border-t border-gray-200 dark:border-gray-700 text-sm text-gray-600 dark:text-gray-300">
            {esPropia || (esDeEncargado && !esAdmin)
              ? `Los cobros de esta caja se ven cuando la cuente ${esDeEncargado ? 'un admin' : 'otro encargado o un admin'}.`
              : 'Los cobros de esta caja se ven después de contar: tocá «Cerrar rendición», escribí cuánto hay y «Ya conté».'}
          </p>
        )}

        {expandido && !sinContar && (
          <div className="mt-4 pt-3 border-t border-gray-200 dark:border-gray-700 text-sm space-y-3">
            <div>
              <p className="text-xs text-gray-500 mb-2">
                Breakdown completo por forma de pago
                <span className="text-gray-400"> · clickeá una para ver qué clientes la componen</span>
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {([
                  ['efectivo', 'Efectivo', resumen.total_efectivo],
                  ['transferencia', 'Transferencia', resumen.total_transferencia],
                  ['cheque', 'Cheque', resumen.total_cheque],
                  ['tarjeta', 'Tarjeta', resumen.total_tarjeta],
                  ['otros', 'Otros', resumen.total_otros]
                ] as [FormaKey, string, number][]).map(([key, label, valor]) => (
                  <button
                    key={key}
                    onClick={() => setFormaFiltro(formaFiltro === key ? null : key)}
                    disabled={valor === 0}
                    className={`text-left px-1.5 py-1 rounded transition-colors disabled:cursor-default ${
                      formaFiltro === key
                        ? 'bg-blue-100 dark:bg-blue-900/30 ring-1 ring-blue-400'
                        : valor > 0 ? 'hover:bg-gray-100 dark:hover:bg-gray-700' : ''
                    }`}
                  >
                    <span className="text-gray-500">{label}:</span>{' '}
                    <span className="font-medium">{formatPrecio(valor)}</span>
                  </button>
                ))}
                {/* Cuenta corriente como forma de pago está deprecada (ya no se registran pagos así):
                    solo se muestra para datos históricos con monto, evitando un $0 permanente que confunde.
                    La cuenta corriente real (cobro de saldos) se ve arriba en la tarjeta "Ctas Ctes". */}
                {resumen.total_cuenta_corriente > 0 && (
                  <div className="px-1.5 py-1"><span className="text-gray-500">Cuenta Cte.:</span> <span className="font-medium">{formatPrecio(resumen.total_cuenta_corriente)}</span></div>
                )}
              </div>
              {/* #832: informativo, separado. No es plata que rinda el transportista:
                  no suma a ningún bucket ni al total de la rendición. */}
              {resumen.total_adelanto_sueldo > 0 && (
                <p className="mt-2 px-1.5 text-xs text-gray-500">
                  {formaPagoLabel('adelanto_sueldo')} (informativo, no entra al total):{' '}
                  <span className="font-medium">{formatPrecio(resumen.total_adelanto_sueldo)}</span>
                </p>
              )}
            </div>

            {/* Detalle por cliente (Ítem 4) + export a Excel */}
            <div>
              <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                <p className="text-xs text-gray-500 flex items-center gap-1 flex-wrap">
                  <Users className="w-3 h-3" />
                  Detalle por cliente
                  {detalle && !formaFiltro && (
                    <span className="text-gray-400">
                      · {detalle.length} cliente{detalle.length !== 1 ? 's' : ''}
                      {clientesCtasCtes.length > 0 && ` · ${clientesCtasCtes.length} con ctas ctes (${formatPrecio(resumen.total_ctascte)})`}
                    </span>
                  )}
                  {formaFiltro && (
                    <button
                      onClick={() => setFormaFiltro(null)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300"
                    >
                      {FORMA_LABELS[formaFiltro]}: {detalleVisible.length} cliente{detalleVisible.length !== 1 ? 's' : ''} ✕
                    </button>
                  )}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => { void handleExportarExcel() }}
                  disabled={exportando || !detalle || detalle.length === 0}
                  className="text-xs gap-1"
                >
                  <Download className="w-3 h-3" />
                  {exportando ? 'Exportando…' : 'Exportar Excel'}
                </Button>
              </div>

              {/* Quién cobró: la rendición agrupa por transportista, pero la
                  plata la puede haber cobrado otro (típico: un saldo viejo
                  cobrado en el mostrador desde la ficha del cliente). */}
              {!loadingDetalle && porCobrador.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {porCobrador.map(([nombre, monto]) => (
                    <span
                      key={nombre}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300"
                    >
                      Cargó {nombre}: <strong>{formatPrecio(monto)}</strong>
                    </span>
                  ))}
                </div>
              )}

              {errorDetalle && (
                <p className="text-xs text-red-600 dark:text-red-400 py-2 flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>No se pudo cargar el detalle: {errorDetalle}</span>
                </p>
              )}

              {loadingDetalle ? (
                <p className="text-xs text-gray-400 py-2">Cargando detalle…</p>
              ) : detalleVisible.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-gray-500 dark:text-gray-400 text-left border-b border-gray-200 dark:border-gray-700">
                        <th className="py-1 pr-2 font-medium">Cliente</th>
                        <th className="py-1 px-2 font-medium">Cargó</th>
                        {formaFiltro && <th className="py-1 px-2 font-medium text-right">{FORMA_LABELS[formaFiltro]}</th>}
                        <th className="py-1 px-2 font-medium text-right">Total</th>
                        <th className="py-1 px-2 font-medium text-right">Entregas</th>
                        <th className="py-1 pl-2 font-medium text-right">Ctas Ctes</th>
                      </tr>
                    </thead>
                    <SinVidrio.Provider value>
                      <tbody>
                        {detalleVisible.map(d => {
                          const key = filaKey(d)
                          const abierta = filaAbierta === key
                          const pagos = pagosPorFila[key]
                          const colSpan = formaFiltro ? 6 : 5
                          return (
                            <React.Fragment key={key}>
                              <tr
                                onClick={() => { void toggleFila(d) }}
                                className={`border-b border-gray-100 dark:border-gray-700/50 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40 ${abierta ? 'bg-gray-50 dark:bg-gray-700/40' : ''}`}
                              >
                                <td className="py-1 pr-2 text-gray-700 dark:text-gray-300">
                                  <span className="inline-flex items-center gap-1">
                                    {abierta ? <ChevronUp className="w-3 h-3 text-gray-400" /> : <ChevronDown className="w-3 h-3 text-gray-400" />}
                                    {d.cliente_nombre}
                                  </span>
                                </td>
                                <td className="py-1 px-2 text-gray-500">{d.cobrado_por}</td>
                                {formaFiltro && (
                                  <td className="py-1 px-2 text-right font-semibold text-blue-700 dark:text-blue-300">{formatPrecio(d[formaFiltro])}</td>
                                )}
                                <td className="py-1 px-2 text-right font-medium text-gray-800 dark:text-gray-200">{formatPrecio(d.total)}</td>
                                <td className="py-1 px-2 text-right text-emerald-600 dark:text-emerald-400">{d.total_entregas > 0 ? formatPrecio(d.total_entregas) : '—'}</td>
                                <td className="py-1 pl-2 text-right text-blue-600 dark:text-blue-400">{d.total_ctascte > 0 ? formatPrecio(d.total_ctascte) : '—'}</td>
                              </tr>

                              {abierta && (
                                <tr className="border-b border-gray-100 dark:border-gray-700/50">
                                  <td colSpan={colSpan} className="py-2 px-2 bg-gray-50/60 dark:bg-gray-900/30">
                                    {cargandoPagos === key ? (
                                      <p className="text-xs text-gray-400">Cargando pagos…</p>
                                    ) : pagos && pagos.length > 0 ? (
                                      <div className="space-y-1.5">
                                        {pagos.map(p => (
                                          <div key={p.pago_id} className="flex items-start justify-between gap-2 flex-wrap">
                                            <div className="min-w-0">
                                              <span className="font-medium text-gray-800 dark:text-gray-200">{formatPrecio(p.monto)}</span>
                                              <span className="text-gray-500"> · {formaPagoLabel(p.forma_pago)}</span>
                                              <span className="text-gray-400"> · {formatDateTime(p.created_at)}</span>
                                              {p.pedido_id && (
                                                <span className="text-gray-500"> · {/* La oficina llega al pedido desde acá (16-6). */}
                                                  <EnlacePedido pedidoId={p.pedido_id} puede={!soloLectura}>Pedido #{p.pedido_id}</EnlacePedido>
                                                  {p.pedido_fecha ? ` (${formatFechaCorta(p.pedido_fecha)})` : ''}
                                                </span>
                                              )}
                                              {!p.pedido_id && <span className="text-gray-500"> · Pago a cuenta</span>}
                                              {p.referencia && <span className="text-gray-400"> · Ref: {p.referencia}</span>}
                                              <span className="text-gray-400"> · cargó {p.cobrado_por}</span>
                                              {p.notas && <p className="text-gray-400 italic">{p.notas}</p>}
                                              {sePuedeCorregir && !['adelanto_sueldo', 'nota_credito'].includes(p.forma_pago) && corrigiendo !== p.pago_id && (
                                                <button
                                                  type="button"
                                                  onClick={(e) => { e.stopPropagation(); setCorrigiendo(p.pago_id) }}
                                                  className="text-blue-600 dark:text-blue-400 underline"
                                                >
                                                  Corregir
                                                </button>
                                              )}
                                              {corrigiendo === p.pago_id && (
                                                <CorregirCobro
                                                  pagoId={p.pago_id}
                                                  formaActual={p.forma_pago}
                                                  esAdmin={esAdmin}
                                                  personas={personas}
                                                  soloForma={resumen.estado === 'disconformidad'}
                                                  onCancelar={() => setCorrigiendo(null)}
                                                  onHecho={() => {
                                                    setCorrigiendo(null)
                                                    setPagosPorFila({})
                                                    setFilaAbierta(null)
                                                    setExpandido(false)
                                                    onCambio?.()
                                                  }}
                                                />
                                              )}
                                            </div>
                                            <span className={`px-1.5 py-0.5 rounded shrink-0 ${
                                              p.es_entrega_del_dia
                                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                                                : 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                                            }`}>
                                              {p.es_entrega_del_dia ? 'Entrega del día' : 'Ctas Ctes'}
                                            </span>
                                          </div>
                                        ))}
                                        {!soloLectura && (
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={(e) => { e.stopPropagation(); onVerFicha(d.cliente_id) }}
                                            className="mt-1 text-xs gap-1"
                                          >
                                            <IdCard className="w-3 h-3" /> Ver ficha del cliente
                                          </Button>
                                        )}
                                      </div>
                                    ) : (
                                      <p className="text-xs text-gray-400">Sin pagos para mostrar.</p>
                                    )}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          )
                        })}
                      </tbody>
                    </SinVidrio.Provider>
                    {formaFiltro && (
                      <tfoot>
                        <tr className="border-t border-gray-300 dark:border-gray-600">
                          <td className="py-1 pr-2 font-medium text-gray-600 dark:text-gray-300" colSpan={2}>Total {FORMA_LABELS[formaFiltro]}</td>
                          <td className="py-1 px-2 text-right font-bold text-blue-700 dark:text-blue-300">
                            {formatPrecio(detalleVisible.reduce((acc, d) => acc + (d[formaFiltro] || 0), 0))}
                          </td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              ) : (
                <p className="text-xs text-gray-400 py-2">
                  {formaFiltro ? 'Ningún cliente pagó con esa forma ese día.' : 'Sin pagos ese día.'}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <Banknote className="w-3 h-3" />
              <span>{diferenciaStr}</span>
            </div>

            {resumen.observaciones && (
              <div>
                <p className="text-xs text-gray-500 mb-1">Observaciones</p>
                <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap bg-gray-50 dark:bg-gray-700/50 p-2 rounded">
                  {resumen.observaciones}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

type EstadoFiltro = 'todas' | 'sin_cerrar' | 'pendientes' | 'confirmadas' | 'disconformidad' | 'resueltas'

/** Los últimos 7 días, todos los choferes y todos los estados. */
const filtrosDeFabrica = () => ({
  fechaDesde: fechaHaceDias(7),
  fechaHasta: fechaLocalISO(),
  transportistaFiltro: '',
  estadoFiltro: 'todas' as EstadoFiltro,
})

export default function VistaRendiciones(): React.ReactElement {
  const notify = useNotification()
  // La guarda de /rendiciones deja entrar a admin, encargado y transportista
  // (#724). Todo lo que no es oficina es el transportista viendo lo suyo.
  const { isAdmin, isEncargado, user } = useAuthData()
  const esOficina = isAdmin || isEncargado
  const {
    resumenes,
    loading,
    error: falloLaCarga,
    fetchResumen,
    confirmarRendicion,
    contarCaja,
    resolverRendicion,
    deshacerResolucion,
    desmarcarControlada
  } = useRendiciones()
  const { data: transportistas = [] } = useTransportistasQuery()
  // T4 (#1710): el rol de cada uno (la rendición de un encargado) y a quién puede elegir el admin.
  const { data: usuarios = [] } = useUsuariosQuery()
  const encargados = useMemo(() => new Set(usuarios.filter(u => u.rol === 'encargado').map(u => u.id)), [usuarios])
  const personasQueCobran = useMemo(() => (isAdmin ? quienesCobranDe(usuarios) : []), [isAdmin, usuarios])

  const [cerrarResumen, setCerrarResumen] = useState<ResumenRendicionDiaria | null>(null)
  const [resolverResumen, setResolverResumen] = useState<ResumenRendicionDiaria | null>(null)
  const [deshacerResumen, setDeshacerResumen] = useState<ResumenRendicionDiaria | null>(null)
  const [reabrirResumen, setReabrirResumen] = useState<ResumenRendicionDiaria | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [verCtaCte, setVerCtaCte] = useState(false)
  // Ficha del cliente abierta desde el detalle de una rendición. Se resuelve
  // por id contra la base, como en ReportesContainer: la lista de clientes no
  // trae inactivos, y un pago de un cliente dado de baja es historial que la
  // ficha tiene que mostrar (#1315).
  const [clienteFichaId, setClienteFichaId] = useState<number | null>(null)
  const { data: clienteFicha = null } = useClienteQuery(clienteFichaId == null ? '' : String(clienteFichaId))
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  // Desde qué día cierra cajas la sucursal (sin fecha, o para el chofer, null: todo como siempre).
  const { politicas: { cierraCajasDesde, contarAntesDeVer }, ...politica } = usePoliticasComercialesQuery()

  // Los filtros sobreviven a salir de la pantalla (16-2).
  const { filtros, cambiar, limpiar, hayCambios } = useFiltrosRecordados(
    'rendiciones', { usuarioId: user?.id, sucursalId: currentSucursalId }, filtrosDeFabrica)
  const { fechaDesde, fechaHasta, transportistaFiltro, estadoFiltro } = filtros
  useSoltarFiltroHuerfano(
    esOficina ? transportistaFiltro : '',
    transportistas.map((t: PerfilDB) => String(t.id)),
    () => cambiar({ transportistaFiltro: '' }),
  )

  // «Primero se cuenta y después se ve»: una sin cerrar no dice cuánto tiene que haber hasta que se contó.
  // Es de la oficina: el chofer sigue viendo lo suyo. Mientras no se sabe cómo es la sucursal (cargando, o no se pudo
  // leer: lo guardado en el teléfono puede ser de antes de prenderlo), no se muestra.
  const pideContar = esOficina && contarAntesDeVer === true
  const politicaFallo = esOficina && politica.isError === true && !politica.data
  const sinSaberSiPide = esOficina && (politica.isLoading === true || politicaFallo)
  const conteos = useConteosDeCajaQuery(currentSucursalId, fechaDesde, fechaHasta, pideContar)
  const conteoDe = (r: ResumenRendicionDiaria) => conteos.get(claveRendicion(r.transportista_id, r.fecha)) ?? null
  const sinContar = (r: ResumenRendicionDiaria): boolean => pideContar && r.estado === 'pendiente' && conteoDe(r) === null

  const cargar = useCallback(async (): Promise<void> => {
    await fetchResumen(fechaDesde, fechaHasta, transportistaFiltro || null)
  }, [fechaDesde, fechaHasta, transportistaFiltro, fetchResumen])

  useEffect(() => {
    cargar()
  }, [cargar])

  const handleCerrar = useCallback(async (
    estado: 'confirmada' | 'disconformidad',
    observaciones: string | null,
    gastos: CambiosGastosRendicion
  ): Promise<void> => {
    if (!cerrarResumen) return
    setGuardando(true)
    try {
      await confirmarRendicion(
        cerrarResumen.fecha,
        cerrarResumen.transportista_id,
        estado,
        observaciones,
        gastos
      )
      // Los gastos del cierre se guardaron con él: la vista Gastos no puede mostrar una lista vieja.
      queryClient.invalidateQueries({ queryKey: gastosKeys.todas() })
      notify.success(estado === 'confirmada' ? 'Rendición confirmada' : 'Disconformidad registrada')
      queryClient.invalidateQueries({ queryKey: vueltaDelRepartoKeys.all(currentSucursalId) })
      setCerrarResumen(null)
    } catch (e) {
      // Lo que se puede confirmar igual lo muestra la ventana; lo demás ya lo notificó el hook.
      if (frenoDelCierre(e)) throw e
    } finally {
      setGuardando(false)
    }
  }, [cerrarResumen, confirmarRendicion, notify, queryClient, currentSucursalId])

  const handleContar = async (contado: number, motivo?: string): Promise<ConteoGuardado> => {
    if (!cerrarResumen) throw new Error('No hay ninguna caja abierta')
    const guardado = await contarCaja(cerrarResumen.fecha, cerrarResumen.transportista_id, contado, motivo)
    queryClient.invalidateQueries({ queryKey: conteosDeCajaKeys.all(currentSucursalId) })
    return guardado
  }

  // Resolver y deshacer mueven plata de otras pantallas: los gastos de la resolución (Gastos) y las deudas
  // de los empleados (Personal). Se invalida también si la llamada falló, porque pudo haber llegado.
  const invalidarLoImputado = useCallback((): void => {
    queryClient.invalidateQueries({ queryKey: gastosKeys.todas() })
    queryClient.invalidateQueries({ queryKey: personalKeys.all(currentSucursalId) })
  }, [queryClient, currentSucursalId])

  const handleResolver = useCallback(async (observaciones: string, resolucion: ResolucionRendicion): Promise<void> => {
    if (!resolverResumen) return
    setGuardando(true)
    try {
      await resolverRendicion(
        resolverResumen.fecha,
        resolverResumen.transportista_id,
        observaciones,
        resolucion
      )
      notify.success('Disconformidad resuelta')
      setResolverResumen(null)
    } catch {
      // Error ya notificado
    } finally {
      setGuardando(false)
      invalidarLoImputado()
    }
  }, [resolverResumen, resolverRendicion, notify, invalidarLoImputado])

  const handleDeshacer = useCallback(async (motivo: string): Promise<void> => {
    if (!deshacerResumen) return
    setGuardando(true)
    try {
      await deshacerResolucion(deshacerResumen.fecha, deshacerResumen.transportista_id, motivo)
      notify.success('Resolución deshecha')
      setDeshacerResumen(null)
    } catch {
      // Error ya notificado
    } finally {
      setGuardando(false)
      invalidarLoImputado()
    }
  }, [deshacerResumen, deshacerResolucion, notify, invalidarLoImputado])

  // Lo que deshace el modal es lo que muestra la tarjeta hoy: se lee de la lista viva, no de la foto de
  // cuando se abrió el modal (un refetch pudo traer otras líneas).
  const faltantesParaDeshacer = useMemo(() => {
    if (!deshacerResumen) return []
    const vivo = resumenes.find(r =>
      r.fecha === deshacerResumen.fecha && r.transportista_id === deshacerResumen.transportista_id)
    return (vivo ?? deshacerResumen).faltantes
  }, [deshacerResumen, resumenes])

  // #1342: reabrir un día es a propósito y desde acá. Una entrega, una edición o una
  // masiva que lo reabrirían se rechazan en el server y mandan a esta pantalla.
  const handleReabrir = useCallback(async (motivo: string): Promise<void> => {
    if (!reabrirResumen) return
    setGuardando(true)
    try {
      await desmarcarControlada(reabrirResumen.fecha, reabrirResumen.transportista_id, motivo)
      notify.success('Control reabierto: la rendición vuelve a estar pendiente')
      setReabrirResumen(null)
    } catch {
      // Error ya notificado en el hook
    } finally {
      setGuardando(false)
    }
  }, [reabrirResumen, desmarcarControlada, notify])

  const resumenesFiltrados = useMemo(() => {
    if (estadoFiltro === 'todas') return resumenes
    if (estadoFiltro === 'sin_cerrar') return resumenes.filter(r => quedaSinCerrar(r, cierraCajasDesde))
    if (estadoFiltro === 'pendientes') return resumenes.filter(r => r.estado === 'pendiente' && !quedaSinControlar(r, cierraCajasDesde))
    if (estadoFiltro === 'confirmadas') return resumenes.filter(r => r.estado === 'confirmada')
    if (estadoFiltro === 'disconformidad') return resumenes.filter(r => r.estado === 'disconformidad')
    if (estadoFiltro === 'resueltas') return resumenes.filter(r => r.estado === 'resuelta')
    return resumenes
  }, [resumenes, estadoFiltro, cierraCajasDesde])

  const stats = useMemo(() => ({
    total: resumenes.length,
    confirmadas: resumenes.filter(r => r.estado === 'confirmada').length,
    pendientes: resumenes.filter(r => r.estado === 'pendiente' && !quedaSinControlar(r, cierraCajasDesde)).length,
    disconformidad: resumenes.filter(r => r.estado === 'disconformidad').length
  }), [resumenes, cierraCajasDesde])
  // Los totales suman sólo las que se ven: con las otras adentro, la diferencia diría cuánto tienen.
  const visibles = resumenes.filter(r => !sinContar(r))
  const ocultas = resumenes.length - visibles.length
  const totalVisible = (campo: 'total_general' | 'total_entregado'): string =>
    sinSaberSiPide ? '…'
      : ocultas > 0 && visibles.length === 0 ? 'Se ve después de contar'
        : formatPrecio(visibles.reduce((sum, r) => sum + r[campo], 0))
  const notaDeOcultas = ocultas > 0 && visibles.length > 0 && (
    <p className="text-xs text-gray-500 dark:text-gray-400">
      {`Sin ${ocultas === 1 ? 'la caja' : `las ${ocultas} cajas`} sin contar`}
    </p>
  )

  // Cerrar, reabrir o resolver una caja cambia la cuenta del aviso, y lo que las ventanas de cobro y de
  // entrega saben de esa caja (con lo viejo, dejaban apagado lo que el server ya acepta).
  useEffect(() => {
    for (const queryKey of [cajasSinCerrarKeys.all(currentSucursalId), rendicionCerradaKeys.all, ultimaFechaCajaCerradaKeys.all]) {
      queryClient.invalidateQueries({ queryKey })
    }
  }, [resumenes, queryClient, currentSucursalId])

  return (
    <div className="space-y-4 p-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white flex items-center gap-2">
            <Banknote className="w-6 h-6" />
            {esOficina ? 'Rendiciones Diarias' : 'Mis cobros'}
          </h1>
          <p className="text-gray-500 mt-1 text-sm">
            {esOficina
              ? 'Resumen auto-calculado por transportista y día (basado en fecha de pago)'
              : 'Lo que cobraste cada día y si la oficina ya lo controló (por fecha de pago)'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Deuda del mismo rango que la rendición, para poder cuadrar
              entregado vs cobrado vs pendiente en un solo lugar. */}
          {esOficina && (
            <Button
              onClick={() => setVerCtaCte(true)}
              variant="secondary"
              size="md"
            >
              <Wallet className="w-4 h-4" />
              Entregado sin cobrar
            </Button>
          )}
          <Button
            onClick={() => {
              void cargar()
              queryClient.invalidateQueries({ queryKey: vueltaDelRepartoKeys.all(currentSucursalId) })
            }}
            disabled={loading}
            variant="primary"
            size="md"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refrescar
          </Button>
        </div>
      </div>

      {esOficina && <AvisoCajasSinCerrar onVerlas={desde => cambiar(filtrosDeCajasSinCerrar(desde))} />}

      {/* Lo que el teléfono de los choferes dejó para que decida la oficina. */}
      {esOficina && <ParaRevisarDelReparto esAdmin={isAdmin} usuarioId={user?.id ?? null} onResuelto={() => { void cargar() }} />}

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Total</p>
          <p className="text-2xl font-bold">{stats.total}</p>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Confirmadas</p>
          <p className="text-2xl font-bold text-emerald-600">{stats.confirmadas}</p>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Pendientes</p>
          <p className="text-2xl font-bold text-amber-600">{stats.pendientes}</p>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Disconformidad</p>
          <p className="text-2xl font-bold text-red-600">{stats.disconformidad}</p>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Cobrado total</p>
          <p className="text-lg font-bold">{totalVisible('total_general')}</p>
          {notaDeOcultas}
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-lg p-3 shadow-sm">
          <p className="text-xs text-gray-500">Entregado total</p>
          <p className="text-lg font-bold">{totalVisible('total_entregado')}</p>
          {notaDeOcultas}
        </div>
      </div>

      {/* Ola 3 (#1730, decisión del dueño 01/12): las diferencias de caja del mes de «Hasta», sólo de la oficina. */}
      {esOficina && <DiferenciasCajaMes dia={fechaHasta} recarga={resumenes} />}

      {/* Ola 3 (#1730, decisión del dueño 30/11): las transferencias se verifican aparte; la rendición del efectivo no las espera. */}
      {esOficina && <TransferenciasAVerificar esAdmin={isAdmin} />}

      {/* Filtros */}
      <div className="bg-white dark:bg-gray-800 rounded-lg p-4 shadow-sm">
        <div className="flex items-center gap-2 mb-3">
          <Filter className="w-4 h-4 text-gray-500" />
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Filtros</h3>
          {hayCambios && <BotonLimpiar onClick={limpiar} className="ml-auto -my-3 sm:-my-2" />}
        </div>
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${esOficina ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3`}>
          <div>
            <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Desde</label>
            <input
              type="date"
              value={fechaDesde}
              onChange={(e) => cambiar({ fechaDesde: e.target.value })}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Hasta</label>
            <input
              type="date"
              value={fechaHasta}
              onChange={(e) => cambiar({ fechaHasta: e.target.value })}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
            />
          </div>
          {esOficina && (
            <div>
              <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Transportista</label>
              <select
                value={transportistaFiltro}
                onChange={(e) => cambiar({ transportistaFiltro: e.target.value })}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
              >
                <option value="">Todos</option>
                {transportistas.map((t: PerfilDB) => (
                  <option key={t.id} value={t.id}>{t.nombre}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs text-gray-600 dark:text-gray-400 mb-1">Estado</label>
            <select
              value={estadoFiltro}
              onChange={(e) => cambiar({ estadoFiltro: e.target.value as EstadoFiltro })}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-sm"
            >
              <option value="todas">Todas</option>
              {/* Lo del aviso: sólo donde la sucursal cierra cajas. */}
              {(cierraCajasDesde || estadoFiltro === 'sin_cerrar') && <option value="sin_cerrar">Sin cerrar</option>}
              <option value="pendientes">Pendientes</option>
              <option value="confirmadas">Confirmadas</option>
              <option value="disconformidad">Disconformidad</option>
              <option value="resueltas">Resueltas</option>
            </select>
          </div>
        </div>
      </div>

      {/* Lista */}
      {politicaFallo ? (
        <QueryErrorState onRetry={() => { void politica.refetch() }} />
      ) : loading || sinSaberSiPide ? (
        <div className="text-center py-12">
          <RefreshCw className="w-8 h-8 animate-spin mx-auto text-gray-400" />
          <p className="mt-4 text-gray-500">Cargando rendiciones...</p>
        </div>
      ) : falloLaCarga && resumenes.length === 0 ? (
        // Un error de carga no es «no hay rendiciones» (Fr-B4): se dice y se puede reintentar.
        <QueryErrorState onRetry={() => { void cargar() }} />
      ) : resumenesFiltrados.length === 0 ? (
        <div className="text-center py-12 bg-white dark:bg-gray-800 rounded-lg shadow-sm">
          <Banknote className="w-12 h-12 text-gray-300 mx-auto" />
          <p className="mt-4 text-gray-500">No hay rendiciones en el rango seleccionado</p>
        </div>
      ) : (
        <div className="space-y-3">
          {resumenesFiltrados.map(r => (
            <ResumenCard
              key={`${r.fecha}-${r.transportista_id}`}
              resumen={r}
              onCerrar={setCerrarResumen}
              onResolver={setResolverResumen}
              onDeshacer={setDeshacerResumen}
              onReabrir={setReabrirResumen}
              onVerFicha={setClienteFichaId}
              soloLectura={!esOficina}
              esPropia={!isAdmin && r.transportista_id === user?.id}
              esAdmin={isAdmin}
              esEncargado={!!isEncargado}
              esDeEncargado={encargados.has(r.transportista_id)}
              personas={personasQueCobran}
              yoId={user?.id ?? null}
              sinControlar={quedaSinControlar(r, cierraCajasDesde)}
              sinContar={sinContar(r)}
              onCambio={() => { void cargar() }}
            />
          ))}
        </div>
      )}

      {/* Modales */}
      {cerrarResumen && (
        <Suspense fallback={null}>
          <ModalCerrarRendicion
            fecha={cerrarResumen.fecha}
            transportistaId={cerrarResumen.transportista_id}
            transportistaNombre={cerrarResumen.transportista_nombre}
            totalCobrado={cerrarResumen.total_general}
            totalEntregado={cerrarResumen.total_entregado}
            totalEntregas={cerrarResumen.total_entregas}
            totalCtasCte={cerrarResumen.total_ctascte}
            totalEfectivo={cerrarResumen.total_efectivo}
            cobrosVistos={cobrosVistosDe(cerrarResumen)}
            totalPagosPersonal={cerrarResumen.total_pagos_personal}
            totalFaltantesEmpleados={cerrarResumen.total_faltantes_empleados}
            huellaPagosPersonal={cerrarResumen.huella_pagos_personal}
            huellaFaltantes={cerrarResumen.huella_faltantes}
            gastos={cerrarResumen.gastos}
            faltantes={cerrarResumen.faltantes}
            observacionesPrevias={cerrarResumen.observaciones}
            onConfirmar={handleCerrar}
            onClose={() => setCerrarResumen(null)}
            guardando={guardando}
            corregirDisconformidad={cerrarResumen.estado === 'disconformidad'}
            efectivoContadoPrevio={cerrarResumen.efectivo_contado ?? null}
            redondeos={cerrarResumen.redondeos ?? null}
            contarAntesDeVer={pideContar && cerrarResumen.estado === 'pendiente'}
            conteoPrevio={conteoDe(cerrarResumen)}
            onContar={handleContar}
          />
        </Suspense>
      )}

      {resolverResumen && (
        <Suspense fallback={null}>
          <ModalResolverRendicion
            fecha={resolverResumen.fecha}
            transportistaId={resolverResumen.transportista_id}
            transportistaNombre={resolverResumen.transportista_nombre}
            observacionesPrevias={resolverResumen.observaciones}
            aEntregar={efectivoAEntregar(
              resolverResumen.total_efectivo,
              resolverResumen.total_gastos,
              resolverResumen.total_pagos_personal,
              resolverResumen.total_faltantes_empleados,
            )}
            efectivoContado={resolverResumen.efectivo_contado ?? null}
            gastos={resolverResumen.gastos}
            totalPagosPersonal={resolverResumen.total_pagos_personal}
            cobrosVistos={cobrosVistosDe(resolverResumen)}
            totalFaltantesEmpleados={resolverResumen.total_faltantes_empleados}
            huellaPagosPersonal={resolverResumen.huella_pagos_personal}
            huellaFaltantes={resolverResumen.huella_faltantes}
            onResolver={handleResolver}
            onClose={() => setResolverResumen(null)}
            guardando={guardando}
          />
        </Suspense>
      )}

      {deshacerResumen && (
        <Suspense fallback={null}>
          <ModalDeshacerResolucion
            fecha={deshacerResumen.fecha}
            transportistaNombre={deshacerResumen.transportista_nombre}
            faltantes={faltantesParaDeshacer}
            onDeshacer={handleDeshacer}
            onClose={() => setDeshacerResumen(null)}
            guardando={guardando}
          />
        </Suspense>
      )}

      {reabrirResumen && (
        <Suspense fallback={null}>
          <ModalReabrirControl
            fechaCorta={formatFechaCorta(reabrirResumen.fecha)}
            transportistaNombre={reabrirResumen.transportista_nombre}
            guardando={guardando}
            onReabrir={(motivo) => { if (!guardando) void handleReabrir(motivo) }}
            onClose={() => setReabrirResumen(null)}
          />
        </Suspense>
      )}

      {verCtaCte && (
        <Suspense fallback={null}>
          <ModalCtaCtePendiente
            fechaDesde={fechaDesde}
            fechaHasta={fechaHasta}
            transportistaId={transportistaFiltro}
            onClose={() => setVerCtaCte(false)}
          />
        </Suspense>
      )}

      {clienteFicha && (
        <Suspense fallback={null}>
          <ModalFichaCliente
            cliente={clienteFicha as ClienteDB}
            onClose={() => setClienteFichaId(null)}
          />
        </Suspense>
      )}
    </div>
  )
}
