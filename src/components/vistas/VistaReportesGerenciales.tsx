import React, { useState, useMemo, useEffect } from 'react'
import {
  Loader2, TrendingUp, TrendingDown, Percent, AlertTriangle, FileText, Building2, CalendarRange, ChevronDown, Target, Download,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import NumberInput from '../ui/NumberInput'
import { Criterio } from '../ui/Criterio'
import { Button } from '../ui/Button'
import { linkAReportes } from '../../utils/paramsReporte'
import { money, moneyC, pct, pctSobre, N, rolLabel, margenNetoMesPct } from './reportes-gerenciales/formato'
import {
  EvolucionChart, DiarioChart, VendedoresChart, CategoriasChart, WaterfallChart, CobranzaDonut, BonifPromosChart,
  MermasMotivoChart,
} from './reportes-gerenciales/charts'
import { labelMotivo, labelClasificacion } from '../../utils/mermasMotivo'
import Sparkline from './reportes-gerenciales/Sparkline'
import Alertas from './reportes-gerenciales/Alertas'
import CombosSeccion from './reportes-gerenciales/CombosSeccion'
import CombosRotacion from './reportes-gerenciales/CombosRotacion'
import ModalMetas from './reportes-gerenciales/ModalMetas'
import ModalAlertaDetalle from './reportes-gerenciales/ModalAlertaDetalle'
import type { ReporteGerencial, ReporteVendedor, AnalisisMensual, MetasGerenciales, Alerta, BonifPromo } from '../../hooks/queries'
import { usePosicionFiscalQuery } from '../../hooks/queries/useReporteGerencialQuery'
import {
  BLOQUES_GERENCIAL, hojasDeBloque, hojasTodo, nombreArchivo,
  type BloqueGerencial,
} from '../../utils/exportGerencial'
import { contribucionEstimada, notasCreditoAparte, resumenCobranza, etiquetaFormaCobranza } from '../../utils/contribucionGerencial'
import { margenSobreConCosto, sinCostoFueraDelMargen } from '../../utils/margenSobreConCosto'
import { descuentoPorMes } from '../../utils/combosReporte'
import { detallesTop } from '../../utils/topGerencial'
import { SelectorEmpleados } from './reportes/SelectorEmpleados'
import {
  AYUDA_FILTRO_EMPLEADOS, FILTRO_EMPLEADOS_DEFAULT, vendedoresGerencialSegunEmpleados, type FiltroEmpleados,
} from '../../utils/ventaEmpleados'
import { ACLARACION_FECHA_DE_VENTA } from '../../utils/diaDeVenta'

// Alertas cuyo detalle es una LISTA (modal). El resto hace scroll a su sección.
const ALERTA_CON_LISTA = new Set(['cobranza_vencida', 'clientes_inactivos', 'productos_sin_costo'])

export interface PeriodoOpt {
  key: string
  label: string
  desde: string
  hasta: string
  esMes: boolean
  periodoMes: string | null // YYYY-MM-01 si es un mes, para el análisis
  parcial: boolean
}

export interface SucursalOpt {
  id: number | null // null = red consolidada
  nombre: string
}

export interface VistaReportesGerencialesProps {
  reporte: ReporteGerencial | undefined
  loading: boolean
  error: string | null
  sucursalSel: number | null
  periodoSel: PeriodoOpt
  opcionesSucursal: SucursalOpt[]
  opcionesPeriodo: PeriodoOpt[]
  onSucursal: (id: number | null) => void
  onPeriodo: (p: PeriodoOpt) => void
  onRango: (desde: string, hasta: string) => void
  incluirNoEntregados: boolean
  onIncluirNoEntregados: (v: boolean) => void
  comparar: boolean
  onComparar: (v: boolean) => void
  metas: MetasGerenciales | null
  metasEditable: boolean
  onGuardarMeta: (venta: number | null, margenNeto: number | null) => void
  guardandoMeta: boolean
  analisis: AnalisisMensual | null
  /**
   * Comision del periodo segun las reglas vigentes (RPC calcular_comisiones,
   * mig 150). Es la MISMA cuenta que muestra /comisiones, asi que las dos
   * pantallas no pueden dar numeros distintos. null = todavia no llego.
   */
  comisionCalculada?: number | null
  comisionCalculadaPrev?: number | null
  /**
   * Comisión REAL por vendedor, del RPC `calcular_comisiones` (mig 150+207).
   * Es lo que se liquida: respeta el rol y las reglas individuales. null =
   * todavía no llegó.
   */
  comisionPorVendedor?: { id: string; nombre: string; comision: number }[] | null
}

// ---- helpers de UI -------------------------------------------------------
function Card({ children, className = '', id }: { children: React.ReactNode; className?: string; id?: string }): React.ReactElement {
  return (
    <div id={id} className={`bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-xl shadow-sm ${className}`}>
      {children}
    </div>
  )
}

function KpiCard({ label, value, sub, accent, delta }: { label: string; value: string; sub?: React.ReactNode; accent: string; delta?: React.ReactNode }): React.ReactElement {
  return (
    <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-xl shadow-sm p-4 relative overflow-hidden">
      <div className="absolute left-0 top-0 bottom-0 w-1" style={{ background: accent }} />
      <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 pl-1">{label}</div>
      <div className="text-2xl font-bold text-gray-900 dark:text-white mt-1.5 pl-1">{value}</div>
      {delta && <div className="mt-0.5 pl-1">{delta}</div>}
      {sub && <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 pl-1">{sub}</div>}
    </div>
  )
}

/** Variación vs período anterior. invert=true ⇒ subir es malo (costos, mermas). */
function Delta({ cur, prev, invert = false }: { cur: number; prev: number | null | undefined; invert?: boolean }): React.ReactElement | null {
  if (prev == null || !isFinite(prev) || prev === 0) return null
  const d = cur - prev
  const ratio = d / Math.abs(prev)
  const flat = Math.abs(ratio) < 0.0005
  const good = invert ? d < 0 : d > 0
  const color = flat ? 'text-gray-400' : good ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
  const arrow = flat ? '→' : d > 0 ? '▲' : '▼'
  return (
    <span className={`text-[11px] font-semibold ${color}`}>
      {arrow} {pct(Math.abs(ratio))} <span className="font-normal text-gray-400">vs ant.</span>
    </span>
  )
}

/** Semáforo de cumplimiento vs meta. factor prorratea la meta por días del mes en curso. */
function Semaforo({ cur, meta, factor }: { cur: number; meta: number | null | undefined; factor: number }): React.ReactElement | null {
  if (meta == null || meta <= 0) return null
  const objetivo = meta * factor
  const cumpl = objetivo > 0 ? cur / objetivo : 0
  const color = cumpl >= 1 ? 'text-emerald-600 dark:text-emerald-400' : cumpl >= 0.85 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400'
  const dot = cumpl >= 1 ? 'bg-emerald-500' : cumpl >= 0.85 ? 'bg-amber-500' : 'bg-red-500'
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${color}`} title={factor < 1 ? 'Meta prorrateada por días transcurridos' : 'Meta del mes'}>
      <span className={`w-2 h-2 rounded-full ${dot}`} />{pct(cumpl)} de la meta
    </span>
  )
}

/**
 * El export es FRACCIONADO: un botón por sección, no un único archivo con todo
 * el dashboard adentro. El armado de las filas vive en `utils/exportGerencial`,
 * con tests — acá sólo queda disparar la descarga.
 */
function BotonExportar({
  onExportar, exportando, titulo, label,
}: {
  onExportar: () => void
  exportando: boolean
  titulo: string
  label?: string
}): React.ReactElement {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={onExportar}
      disabled={exportando}
      loading={exportando}
      title={titulo}
      aria-label={titulo}
      className="text-xs shrink-0"
    >
      {!exportando && <Download className="w-3.5 h-3.5" aria-hidden="true" />}
      {label ?? 'Excel'}
    </Button>
  )
}

function SectionTitle({ icon: Icon, title, hint, right }: { icon: React.ElementType; title: string; hint?: string; right?: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex items-start justify-between gap-3 mb-4">
      <div className="flex items-center gap-2.5">
        <Icon className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
        <div>
          <h2 className="text-lg font-bold text-gray-900 dark:text-white leading-tight">{title}</h2>
          {hint && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{hint}</p>}
        </div>
      </div>
      {right}
    </div>
  )
}

/**
 * El puente hacia /reportes: esta pantalla contesta "cómo vamos", la otra
 * contesta "quién, qué y cuánto exactamente". El link se lleva el período y la
 * sucursal para que el detalle sea el MISMO recorte que se está mirando acá.
 */
function VerDetalle({ tab, desde, hasta, sucursalId }: {
  tab: string; desde?: string; hasta?: string; sucursalId: number | null
}): React.ReactElement {
  return (
    <Link
      to={linkAReportes({ tab, desde, hasta, sucursalId })}
      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
    >
      Ver detalle →
    </Link>
  )
}

/** REP-11: lo que dicen la comisión y la contribución con "Todos". */
const SOLO_ENTREGADAS = 'Se calculan sobre lo entregado: pasá a «Entregadas»'
// 1562-b6: un margen sobre un denominador 0 o negativo no es un porcentaje.
const pctMargen = (x: number | null): string => (x == null ? '—' : pct(x))

const th = 'px-3 py-2.5 text-xs font-semibold text-gray-500 dark:text-gray-400'

/** #1472: lo que distingue a dos filas del ranking que se llaman igual. */
function DetalleTop({ texto }: { texto: string | null }) {
  if (!texto) return null
  return <span className="ml-1.5 text-xs text-gray-500 dark:text-gray-400">· {texto}</span>
}
const td = 'px-3 py-2.5 text-sm text-gray-700 dark:text-gray-200'
const ACCENTS = { blue: '#2563eb', emerald: '#059669', amber: '#d97706', violet: '#7c3aed', red: '#dc2626', cyan: '#0891b2', slate: '#64748b' }

export default function VistaReportesGerenciales({
  reporte, loading, error, sucursalSel, periodoSel, opcionesSucursal, opcionesPeriodo,
  onSucursal, onPeriodo, onRango, incluirNoEntregados, onIncluirNoEntregados,
  comparar, onComparar, metas, metasEditable, onGuardarMeta, guardandoMeta, analisis,
  comisionCalculada, comisionCalculadaPrev, comisionPorVendedor,
}: VistaReportesGerencialesProps): React.ReactElement {
  const [comPct, setComPct] = useState(2)
  // D11 en la Red: mientras nadie toque el %, cada venta simula con el de su sucursal.
  const [comPctEditado, setComPctEditado] = useState(false)
  const [comBase, setComBase] = useState<'nc' | 'ent'>('nc')
  const [detalleAbierto, setDetalleAbierto] = useState(false)
  const [showMetas, setShowMetas] = useState(false)
  // #1727: la venta a empleados en «Equipo comercial» (por defecto se incluye).
  const [empleadosVend, setEmpleadosVend] = useState<FiltroEmpleados>(FILTRO_EMPLEADOS_DEFAULT)

  // Posición fiscal (mig 121): se pide recién al abrir el detalle (perf).
  const { data: posFiscal } = usePosicionFiscalQuery(
    sucursalSel, periodoSel.desde, periodoSel.hasta, detalleAbierto,
  )

  // Prorrateo de la meta: en un mes en curso compara contra la parte transcurrida.
  const metaFactor = useMemo(() => {
    if (!periodoSel.esMes || !periodoSel.periodoMes) return 1
    const [yy, mm] = periodoSel.periodoMes.split('-').map(Number)
    const diasMes = new Date(yy, mm, 0).getDate()
    if (!periodoSel.parcial) return 1
    const diaHasta = Number(periodoSel.hasta.split('-')[2])
    return Math.min(Math.max(diaHasta, 1) / diasMes, 1)
  }, [periodoSel.esMes, periodoSel.periodoMes, periodoSel.parcial, periodoSel.hasta])

  const metasOn = periodoSel.esMes && !!metas && (metas.venta != null || metas.margen_neto != null)

  const [alertaDetalle, setAlertaDetalle] = useState<Alerta | null>(null)

  const irASeccion = (seccion: string): void => {
    setDetalleAbierto(true)
    setTimeout(() => document.getElementById(`sec-${seccion}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
  }

  // Click en una alerta: si tiene lista (clientes que deben, inactivos…) abre un
  // modal con esa lista; si no, baja a la sección relacionada.
  const onAlerta = (a: Alerta): void => {
    if (ALERTA_CON_LISTA.has(a.codigo)) setAlertaDetalle(a)
    else irASeccion(a.seccion)
  }

  useEffect(() => {
    // D11: el % de la política de la sucursal; un 0 configurado también vale (antes quedaba el 2).
    if (reporte?.kpis?.comision_pct_default != null) setComPct(Number(reporte.kpis.comision_pct_default))
    setComPctEditado(false)
  }, [reporte?.kpis?.comision_pct_default])

  const k = reporte?.kpis
  // #1727: con «Sacarla», la venta, los pedidos y el margen sin la venta a empleados (cierran entre sí).
  // La comisión no cambia (decisión del dueño): la real y la simulada salen de la fila de siempre.
  const vendedoresVista = vendedoresGerencialSegunEmpleados(reporte?.vendedores ?? [], empleadosVend)
  // Desde la mig 241 `base_comision` y `venta` son el MISMO universo —la venta
  // canonica, #568—, asi que este selector ya no elige entre dos bases sino
  // entre dos CUENTAS sobre la misma: 'nc' usa `calcular_comisiones` (las reglas
  // vigentes, lo que se liquida) y 'ent' simula un % plano para todos.
  const usaComisionReglas = comBase === 'nc' && comisionCalculada != null
  // D11 en la Red (decisión del dueño del 28/11): con sucursales de % distintos y el % sin
  // tocar, la simulación la hace el server con el % de la sucursal de cada venta.
  const simPorSucursal = !!k?.comision_simulacion?.por_sucursal && !comPctEditado
  const derived = useMemo(() => {
    if (!k) return null
    const comBaseTotal = comBase === 'nc' ? k.base_comision : k.venta
    const simulada = simPorSucursal && k.comision_simulacion
      ? (comBase === 'nc' ? k.comision_simulacion.base : k.comision_simulacion.venta)
      : comBaseTotal * comPct / 100
    const comision = usaComisionReglas ? (comisionCalculada as number) : simulada
    const contrib = contribucionEstimada(k, comision)
    return { comision, contrib }
  }, [k, comPct, comBase, usaComisionReglas, comisionCalculada, simPorSucursal])
  const textoPct = simPorSucursal ? '% de cada sucursal' : `${String(comPct).replace('.', ',')}%`
  /** La comisión simulada de un vendedor: con el % de cada sucursal, o el % plano. */
  const simuladaVendedor = (v: { base_nc: number; venta: number; comision_simulada_base?: number; comision_simulada_venta?: number }): number =>
    simPorSucursal && v.comision_simulada_base != null && v.comision_simulada_venta != null
      ? (comBase === 'nc' ? v.comision_simulada_base : v.comision_simulada_venta)
      : (comBase === 'nc' ? v.base_nc : v.venta) * comPct / 100

  // Período anterior (lo calcula el RPC y viene en reporte.comparativo).
  const kp = comparar ? (reporte?.comparativo ?? null) : null
  const cmp = !!kp
  // REP-11: la venta se reconoce con la ENTREGA (CLAUDE.md, "Venta por
  // vendedor"). Con "Todos" el margen trae también lo no entregado, pero la
  // comisión real es sólo de lo entregado: restarle una a la otra mezcla dos
  // universos. Con "Todos" la comisión y la contribución no se muestran.
  const todos = reporte?.meta?.incluye_no_entregados === true
  const derivedPrev = useMemo(() => {
    if (!kp || todos) return null
    const base = comBase === 'nc' ? kp.base_comision : kp.venta
    const simPrev = simPorSucursal && kp.comision_simulacion
      ? (comBase === 'nc' ? kp.comision_simulacion.base : kp.comision_simulacion.venta)
      : base * comPct / 100
    const comision = comBase === 'nc' && comisionCalculadaPrev != null
      ? comisionCalculadaPrev
      : simPrev
    return { comision, contrib: contribucionEstimada(kp, comision) }
  }, [kp, todos, comPct, comBase, comisionCalculadaPrev, simPorSucursal])

  // Cobranza en tres partes (#845): plata, crédito no dinerario aplicado y pendiente.
  const cobranza = resumenCobranza(reporte?.cobranza ?? { cobrado: 0, pendiente: 0 })

  /**
   * Comisión real por vendedor, indexada por ID del perfil (mig 209).
   *
   * Antes el cruce era por NOMBRE, porque `reporte_gerencial.vendedores[]` no
   * traía el id: dos homónimos habrían compartido la celda de comisión sin que
   * nadie se enterara. Ahora los dos RPCs devuelven el mismo id y el cruce es
   * exacto.
   */
  const comisionRealPorId = useMemo(() => {
    const m = new Map<string, number>()
    for (const v of comisionPorVendedor ?? []) m.set(v.id, v.comision)
    return m
  }, [comisionPorVendedor])

  const hayComisionReal = (comisionPorVendedor?.length ?? 0) > 0

  // La fila "(sin vendedor)" (id null, #1262) está para que la tabla cierre
  // contra la venta: nadie liquida comisión por ella. El simulador sí la
  // cuenta, como el KPI simulado, que es un % de toda la venta (o de
  // base_nc, que en esa fila es 0).
  const comisionReal = (v: ReporteVendedor): number => (v.id ? comisionRealPorId.get(v.id) ?? 0 : 0)

  // Export fraccionado: qué bloque se está bajando (null = ninguno).
  const [exportando, setExportando] = useState<string | null>(null)

  const exportar = async (bloqueId: string): Promise<void> => {
    if (!reporte) return
    setExportando(bloqueId)
    try {
      const bloque = BLOQUES_GERENCIAL.find(b => b.id === bloqueId)
      const hojas = bloque ? hojasDeBloque(reporte, bloque) : hojasTodo(reporte)
      const { createMultiSheetExcel } = await import('../../utils/excel')
      await createMultiSheetExcel(hojas, nombreArchivo(reporte, bloqueId), {
        recurso: 'reporte.gerencial',
        filtros: { desde: periodoSel.desde, hasta: periodoSel.hasta, sucursal_id: sucursalSel, bloque: bloqueId },
      })
    } finally {
      setExportando(null)
    }
  }

  const botonDe = (b: BloqueGerencial): React.ReactElement => (
    <BotonExportar
      onExportar={() => void exportar(b.id)}
      exportando={exportando === b.id}
      titulo={`Descargar ${b.label} en Excel`}
    />
  )

  // Bonificaciones agrupadas por promoción (subtotales + filas por producto).
  /**
   * `mermas_motivo[]` viene en el payload desde la mig 110 y hasta ahora no se
   * renderizaba en ninguna pantalla: llegaba al usuario sólo adentro del Excel.
   */
  const mermasMotivo = useMemo(
    () => [...(reporte?.mermas_motivo ?? [])].sort((a, b) => Number(b.costo) - Number(a.costo)),
    [reporte?.mermas_motivo],
  )

  const bonifAgrupado = useMemo(() => {
    const grupos = new Map<string, { promocion: string; costo: number; valor_venta: number; items: BonifPromo[] }>()
    for (const b of reporte?.bonif_promos ?? []) {
      const g = grupos.get(b.promocion) ?? { promocion: b.promocion, costo: 0, valor_venta: 0, items: [] }
      g.costo += b.costo
      g.valor_venta += b.valor_venta
      g.items.push(b)
      grupos.set(b.promocion, g)
    }
    return [...grupos.values()]
      .map(g => ({ ...g, items: [...g.items].sort((a, b) => b.valor_venta - a.valor_venta) }))
      .sort((a, b) => b.valor_venta - a.valor_venta)
  }, [reporte?.bonif_promos])

  const descCombosMes = useMemo(() => descuentoPorMes(reporte?.combos), [reporte?.combos])

  // #1472: dos filas del ranking que se llaman igual llevan la razón social o la sucursal.
  const detClientes = useMemo(() => detallesTop((reporte?.top_clientes ?? []).map(c => (
    { id: c.cliente_id ?? null, nombre: c.cliente, detalle: c.razon_social }))), [reporte?.top_clientes])
  const detProductos = useMemo(() => detallesTop((reporte?.top_productos ?? []).map(p => (
    { id: p.producto_id ?? null, nombre: p.nombre, detalle: p.sucursal }))), [reporte?.top_productos])

  const totBonif = useMemo(
    () => bonifAgrupado.reduce(
      (acc, g) => ({ costo: acc.costo + g.costo, valor_venta: acc.valor_venta + g.valor_venta }),
      { costo: 0, valor_venta: 0 },
    ),
    [bonifAgrupado],
  )

  return (
    <div className="space-y-5">
      {/* Header + selectores */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Reportes Gerenciales</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {reporte ? `${reporte.meta.sucursal_nombre} · ${periodoSel.label}` : 'Cargando…'}
            <span className="font-medium"> · {incluirNoEntregados ? 'Todos los pedidos' : 'Ventas entregadas'}</span>
            {cmp && reporte?.comparativo && <span className="text-gray-400"> · vs {reporte.comparativo.desde} → {reporte.comparativo.hasta}</span>}
            {periodoSel.parcial && <span className="text-amber-600 dark:text-amber-400 font-medium"> · período en curso (parcial)</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Export: el resumen (KPIs) y el dashboard entero. Cada sección tiene
              además su propio botón — el export es fraccionado a propósito. */}
          {reporte && (
            <>
              <BotonExportar
                onExportar={() => void exportar('resumen')}
                exportando={exportando === 'resumen'}
                titulo="Descargar los KPIs del período en Excel"
                label="Resumen"
              />
              <BotonExportar
                onExportar={() => void exportar('todo')}
                exportando={exportando === 'todo'}
                titulo="Descargar todos los bloques del dashboard en un solo Excel"
                label="Todo"
              />
            </>
          )}
          {/* Toggle: ventas entregadas vs todos los pedidos (pendientes/en camino/entregados) */}
          <div className="flex items-center bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg p-0.5 shadow-sm">
            {([['Entregadas', false], ['Todos', true]] as const).map(([lbl, val]) => (
              <button
                key={lbl}
                type="button"
                onClick={() => onIncluirNoEntregados(val)}
                title={val ? 'Incluye pendientes, en camino (asignados) y entregados' : 'Solo ventas efectivamente entregadas'}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${incluirNoEntregados === val ? 'bg-blue-600 text-white' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onComparar(!comparar)}
            title="Comparar contra el período anterior de igual duración"
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors ${comparar ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
          >
            Comparar
          </button>
          {metasEditable && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowMetas(true)}
              title="Cargar las metas (objetivos) del mes"
              className="gap-1 text-xs shadow-sm"
            >
              <Target className="w-3.5 h-3.5" /> Metas
            </Button>
          )}
          <div className="flex items-center gap-1.5 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg px-2.5 py-1.5 shadow-sm">
            <Building2 className="w-4 h-4 text-gray-400" />
            <select
              value={String(sucursalSel ?? 'red')}
              onChange={(e) => onSucursal(e.target.value === 'red' ? null : Number(e.target.value))}
              className="bg-transparent text-sm font-medium text-gray-800 dark:text-gray-100 focus:outline-none"
            >
              {opcionesSucursal.map(s => (
                <option key={String(s.id ?? 'red')} value={String(s.id ?? 'red')}>{s.nombre}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg px-2.5 py-1.5 shadow-sm">
            <CalendarRange className="w-4 h-4 text-gray-400" />
            <select
              value={periodoSel.key}
              onChange={(e) => { const p = opcionesPeriodo.find(o => o.key === e.target.value); if (p) onPeriodo(p) }}
              className="bg-transparent text-sm font-medium text-gray-800 dark:text-gray-100 focus:outline-none"
            >
              {opcionesPeriodo.map(p => <option key={p.key} value={p.key}>{p.key === 'custom' ? 'Personalizado…' : p.label}</option>)}
            </select>
          </div>
          {/* Rango personalizado: date pickers desde/hasta */}
          {periodoSel.key === 'custom' && (
            <div className="flex items-center gap-1.5 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg px-2.5 py-1.5 shadow-sm">
              <input
                type="date"
                value={periodoSel.desde}
                max={periodoSel.hasta || undefined}
                onChange={(e) => onRango(e.target.value, periodoSel.hasta)}
                className="bg-transparent text-sm text-gray-800 dark:text-gray-100 focus:outline-none"
                aria-label="Desde"
              />
              <span className="text-gray-400 text-xs">→</span>
              <input
                type="date"
                value={periodoSel.hasta}
                min={periodoSel.desde || undefined}
                onChange={(e) => onRango(periodoSel.desde, e.target.value)}
                className="bg-transparent text-sm text-gray-800 dark:text-gray-100 focus:outline-none"
                aria-label="Hasta"
              />
            </div>
          )}
        </div>
      </div>

      {error && (
        <Card className="p-5 border-red-200 dark:border-red-900">
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        </Card>
      )}

      {loading || !reporte || !k || !derived ? (
        <div className="flex items-center justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <KpiCard label={incluirNoEntregados ? 'Venta (todos)' : 'Venta entregada'} value={moneyC(k.venta)} sub={`${N.format(k.pedidos)} pedidos`} accent={ACCENTS.blue}
              delta={<div className="space-y-1">
                <div className="flex items-center justify-between gap-2">{cmp ? <Delta cur={k.venta} prev={kp!.venta} /> : <span />}<Sparkline data={(reporte.serie_diaria ?? []).map((s) => Number(s[1]))} /></div>
                {metasOn && metas?.venta != null && <Semaforo cur={k.venta} meta={metas.venta} factor={metaFactor} />}
              </div>} />
            <KpiCard label="Margen real" value={moneyC(k.margen_real ?? k.margen_comercial)}
              sub={<><b>{pctMargen(margenSobreConCosto(k.margen_real ?? k.margen_comercial, k.venta_real ?? k.venta, sinCostoFueraDelMargen(k, k.venta_real != null ? k.ingreso_real_sin_costo : k.ingreso_sin_costo)))}</b> s/ venta real (Σ ingresos reales − costos reales)</>}
              accent={ACCENTS.emerald}
              delta={cmp && kp!.margen_real != null ? <Delta cur={k.margen_real ?? 0} prev={kp!.margen_real} /> : undefined} />
            <KpiCard label="Margen comercial" value={moneyC(k.margen_comercial)} sub={<><b>{pctMargen(margenSobreConCosto(k.margen_comercial, k.venta, sinCostoFueraDelMargen(k, k.ingreso_sin_costo)))}</b> s/ venta final con costo, antes de bonif.</>} accent={ACCENTS.cyan}
              delta={cmp ? <Delta cur={k.margen_comercial} prev={kp!.margen_comercial} /> : undefined} />
            <KpiCard label="Bonificaciones" value={moneyC(k.bonif)} sub={<><b>{pctSobre(k.bonif, k.venta)}</b> de la venta</>} accent={ACCENTS.amber}
              delta={cmp ? <Delta cur={k.bonif} prev={kp!.bonif} invert /> : undefined} />
            {/* #1193: informativo. El descuento del combo ya está adentro de la venta,
                así que NO entra en la cascada ni en el margen neto (se contaría dos veces). */}
            {reporte.combos && reporte.combos.kpis.combos_vendidos > 0 && (
              <KpiCard label="Descuento por combos" value={moneyC(reporte.combos.kpis.descuento)}
                sub={<><b>{pctSobre(reporte.combos.kpis.descuento, k.venta)}</b> de la venta · {N.format(reporte.combos.kpis.combos_vendidos)} combos · informativo, ya está en la venta</>}
                accent={ACCENTS.cyan}
                delta={cmp && reporte.combos.kpis.descuento_anterior != null ? <Delta cur={reporte.combos.kpis.descuento} prev={reporte.combos.kpis.descuento_anterior} invert /> : undefined} />
            )}
            <KpiCard label="Margen neto" value={moneyC(k.margen_neto)} sub={<><b>{pctMargen(margenSobreConCosto(k.margen_neto, k.venta, sinCostoFueraDelMargen(k, k.ingreso_sin_costo)))}</b> post bonif.</>} accent={ACCENTS.violet}
              delta={<div className="space-y-1">
                {cmp && <Delta cur={k.margen_neto} prev={kp!.margen_neto} />}
                {metasOn && metas?.margen_neto != null && <Semaforo cur={k.margen_neto} meta={metas.margen_neto} factor={metaFactor} />}
              </div>} />
            {todos ? (
              <KpiCard label="Comisión" value="—" sub={SOLO_ENTREGADAS} accent={ACCENTS.slate} />
            ) : (
              <KpiCard label={usaComisionReglas ? 'Comisión (reglas)' : `Comisión ${textoPct}`} value={moneyC(derived.comision)} sub={usaComisionReglas ? 'según reglas vigentes · igual que /comisiones' : simPorSucursal ? 'simulación: el % de cada sucursal, sin mirar rol ni reglas' : 'simulación: % plano, sin mirar rol ni reglas'} accent={ACCENTS.slate}
                delta={cmp && derivedPrev ? <Delta cur={derived.comision} prev={derivedPrev.comision} invert /> : undefined} />
            )}
            <KpiCard label="Mermas" value={moneyC(k.mermas)}
              sub={k.mermas_perdida != null
                ? <>Pérdida <b>{moneyC(k.mermas_perdida)}</b> · Ajustes {moneyC(k.mermas_ajuste ?? 0)} · Muestras {moneyC(k.mermas_muestra ?? 0)}</>
                : 'producto perdido'}
              accent={ACCENTS.red}
              delta={cmp ? <Delta cur={k.mermas} prev={kp!.mermas} invert /> : undefined} />
            {/* Consumo interno (vales blancos, a costo): NO es venta, está fuera de la venta,
                el CMV y los márgenes de arriba. Sólo se muestra si el RPC lo devuelve (una
                respuesta vieja o cacheada no trae `consumo_interno`). */}
            {k.consumo_interno != null && (
              <KpiCard label="Consumo interno" value={moneyC(k.consumo_interno.monto)}
                sub={<>{N.format(k.consumo_interno.pedidos)} {k.consumo_interno.pedidos === 1 ? 'vale blanco' : 'vales blancos'} · a costo, fuera de la venta</>}
                accent={ACCENTS.slate}
                delta={cmp && kp!.consumo_interno != null ? <Delta cur={k.consumo_interno.monto} prev={kp!.consumo_interno.monto} /> : undefined} />
            )}
            {/* #845: notas de crédito de venta del período (en el día de venta de su boleta).
                REP-D (#1545): ya están restadas de la venta y de los márgenes (llega
                venta_bruta); con un RPC anterior las resta la contribución. */}
            <KpiCard label="Notas de crédito" value={moneyC(k.notas_credito_venta ?? 0)}
              sub={<>{N.format(k.notas_credito_venta_n ?? 0)} de venta · <b>{pctSobre(k.notas_credito_venta ?? 0, k.venta_bruta ?? k.venta)}</b> de la venta{k.venta_bruta != null ? ', ya restadas' : ''}</>}
              accent={ACCENTS.red}
              delta={cmp && kp!.notas_credito_venta != null ? <Delta cur={k.notas_credito_venta ?? 0} prev={kp!.notas_credito_venta} invert /> : undefined} />
            {todos ? (
              <KpiCard label="Contribución est." value="—" sub={SOLO_ENTREGADAS} accent={ACCENTS.emerald} />
            ) : (
              <KpiCard label="Contribución est." value={moneyC(derived.contrib)} sub={<><b>{pctSobre(derived.contrib, k.venta)}</b> antes de gastos fijos</>} accent={ACCENTS.emerald}
                delta={cmp && derivedPrev ? <Delta cur={derived.contrib} prev={derivedPrev.contrib} /> : undefined} />
            )}
            <KpiCard label="Ticket promedio" value={moneyC(k.ticket)} sub={`${N.format(k.clientes)} clientes · ${N.format(k.clientes_nuevos)} nuevos`} accent={ACCENTS.blue}
              delta={cmp ? <Delta cur={k.ticket} prev={kp!.ticket} /> : undefined} />
          </div>

          {/* Descuentos de proveedores (mig 280, #867): notas de crédito de compra
              sin mercadería. Ya están sumados en los márgenes de arriba. */}
          {(k.descuentos_proveedores ?? 0) > 0 && (
            <div data-testid="descuentos-proveedores" className="flex flex-wrap items-center gap-x-5 gap-y-1 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg px-4 py-2.5 text-sm text-emerald-900 dark:text-emerald-200">
              <span>Descuentos de proveedores: <b>{moneyC(k.descuentos_proveedores ?? 0)}</b></span>
              <span className="text-xs">Notas de crédito sin mercadería del período (FC: neto + II · ZZ: total). Ya sumados a los márgenes.</span>
            </div>
          )}

          {/* Terna fiscal (mig 124): solo si hay ventas FC en el período (todo-ZZ ⇒ real = final) */}
          {(k.fc_pedidos ?? 0) > 0 && k.venta_real != null && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg px-4 py-2.5 text-sm text-blue-900 dark:text-blue-200">
              <span>Venta <b>final</b>: {moneyC(k.venta)}</span>
              <span>Venta <b>neta</b> (venta − IVA débito; en ZZ, el final): <b>{moneyC(k.venta_neta ?? k.venta_real)}</b></span>
              <span>IVA débito de la venta: <b>{moneyC(k.iva_debito ?? 0)}</b></span>
              <span>Mix: FC {moneyC(k.fc_venta ?? 0)} ({N.format(k.fc_pedidos ?? 0)}) · ZZ {moneyC(k.zz_venta ?? 0)} ({N.format(k.zz_pedidos ?? 0)})</span>
            </div>
          )}

          {/* Cargo de envío (mig cargo_5): sólo si en el período hubo pedidos cobrados,
              gratis o bonificados. `null` (la sucursal no cobra envío) o una respuesta
              vieja sin la clave: no aparece la palabra. El envío NO está en la venta. */}
          {reporte.envios != null && (
            <div data-testid="envios" className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg px-4 py-3">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">Envíos</p>
              <dl className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-x-4 gap-y-2 text-sm">
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Facturado por envíos</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{money(reporte.envios.recaudado)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Pagaron</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{N.format(reporte.envios.cobrados)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Gratis</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{N.format(reporte.envios.gratis)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Bonificados</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{N.format(reporte.envios.bonificados)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">% que pagó</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{pct(reporte.envios.pct_cobrado)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Venta de productos</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{moneyC(reporte.envios.venta_productos)}</dd></div>
                <div><dt className="text-xs text-gray-500 dark:text-gray-400">Venta + envíos</dt><dd className="font-semibold tabular-nums text-gray-900 dark:text-gray-100">{moneyC(reporte.envios.venta_total)}</dd></div>
              </dl>
            </div>
          )}

          {/* Flag: productos sin costo */}
          {reporte.flags.pct_sin_costo >= 1 && (
            <div className="flex items-start gap-2.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-4 py-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="text-sm text-amber-800 dark:text-amber-200">
                <b>Ventas sin costo:</b> el {pct(reporte.flags.pct_sin_costo / 100)} de la venta ({money(reporte.flags.ingreso_sin_costo)}) proviene de productos sin costo cargado,
                y queda fuera de los márgenes. Conviene completar el maestro de costos.
              </p>
            </div>
          )}

          {/* Qué requiere tu atención */}
          {(reporte.alertas ?? []).length > 0 && (
            <div className="flex justify-end -mb-3">
              <BotonExportar
                onExportar={() => void exportar('alertas')}
                exportando={exportando === 'alertas'}
                titulo="Descargar las alertas del período en Excel"
                label="Alertas a Excel"
              />
            </div>
          )}
          <Alertas items={reporte.alertas ?? []} onSelect={onAlerta} />

          {/* Detalle completo: colapsable; los gráficos montan recién al abrir (perf) */}
          <button
            type="button"
            onClick={() => setDetalleAbierto((o) => !o)}
            className="flex items-center gap-1.5 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline"
          >
            <ChevronDown className={`w-4 h-4 transition-transform ${detalleAbierto ? 'rotate-180' : ''}`} />
            {detalleAbierto ? 'Ocultar detalle' : 'Ver detalle completo (evolución, vendedores, categorías, cobranza…)'}
          </button>

          {detalleAbierto && (<>
          {/* Posición fiscal del período (mig 121) — estimación de gestión */}
          {posFiscal && (
            <Card id="sec-fiscal" className="p-5">
              <SectionTitle icon={FileText} title="Posición fiscal (FC/ZZ)" hint="Estimación de gestión — no reemplaza la liquidación del contador. II es costo; percepciones son créditos. La venta va acá en el día del pedido, no en el de la entrega: su total puede no coincidir con el de arriba." />
              <div className="grid md:grid-cols-3 gap-5 text-sm">
                <div>
                  <p className="text-xs font-semibold text-gray-500 mb-2">Ventas</p>
                  <div className="space-y-1 text-gray-700 dark:text-gray-300">
                    <p>FC: <b>{moneyC(posFiscal.ventas.fc_venta)}</b> ({N.format(posFiscal.ventas.fc_pedidos)} pedidos · {posFiscal.ventas.pct_fc}%)</p>
                    <p>ZZ: <b>{moneyC(posFiscal.ventas.zz_venta)}</b> ({N.format(posFiscal.ventas.zz_pedidos)} pedidos)</p>
                    {(posFiscal.ventas.vb_pedidos ?? 0) > 0 && (
                      <p className="text-xs text-gray-500">Consumo interno (vales blancos, informativo, fuera de la venta): {moneyC(posFiscal.ventas.vb_monto ?? 0)} ({N.format(posFiscal.ventas.vb_pedidos ?? 0)})</p>
                    )}
                    <p>IVA débito: <b>{moneyC(posFiscal.ventas.iva_debito)}</b></p>
                    {/* Sin fila de impuestos internos en la venta (#1470): la distribuidora no es
                        sujeto de II, así que el impuesto es costo de compra y no se traslada al
                        cliente (mig 122). El II va en Compras, como costo. */}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-gray-500 mb-2">Compras</p>
                  <div className="space-y-1 text-gray-700 dark:text-gray-300">
                    <p>FC: <b>{moneyC(posFiscal.compras.fc_total)}</b> ({N.format(posFiscal.compras.fc_compras)} · {posFiscal.compras.pct_fc}%)</p>
                    <p>ZZ: <b>{moneyC(posFiscal.compras.zz_total)}</b> ({N.format(posFiscal.compras.zz_compras)})</p>
                    <p>IVA crédito: <b>{moneyC(posFiscal.compras.iva_credito)}</b></p>
                    {(posFiscal.compras.iva_fletes ?? 0) > 0 && (
                      <p className="text-xs text-gray-500">Incluye IVA de fletes con factura del transportista: {moneyC(posFiscal.compras.iva_fletes ?? 0)}</p>
                    )}
                    <p>Imp. internos soportados: {moneyC(posFiscal.compras.ii_compras)}</p>
                    {((posFiscal.compras.iva_notas_credito ?? 0) > 0 || (posFiscal.compras.ii_notas_credito ?? 0) > 0) && (
                      <p className="text-xs text-gray-500">
                        Ya descontadas las notas de crédito: IVA {moneyC(posFiscal.compras.iva_notas_credito ?? 0)} · II {moneyC(posFiscal.compras.ii_notas_credito ?? 0)}
                      </p>
                    )}
                    <p>Percepciones: IVA {moneyC(posFiscal.compras.percepcion_iva)} · IIBB {moneyC(posFiscal.compras.percepcion_iibb)}</p>
                    {(posFiscal.gastos?.cantidad ?? 0) > 0 && posFiscal.gastos && (
                      <p className="text-xs text-gray-500">
                        Gastos con factura A o M ({N.format(posFiscal.gastos.cantidad)}): IVA {moneyC(posFiscal.gastos.iva_credito)} · percepciones IVA {moneyC(posFiscal.gastos.percepcion_iva)} · IIBB {moneyC(posFiscal.gastos.percepcion_iibb)}
                      </p>
                    )}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-gray-500 mb-2">Posición IVA</p>
                  <div className="space-y-1 text-gray-700 dark:text-gray-300">
                    <p>Débito − crédito − percepción IVA:</p>
                    <p className={`text-xl font-bold ${posFiscal.posicion.saldo_tecnico >= 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                      {moneyC(posFiscal.posicion.saldo_tecnico)}
                    </p>
                    <p className="text-xs text-gray-500">
                      {posFiscal.posicion.saldo_tecnico >= 0 ? 'IVA a pagar estimado del período' : 'Crédito fiscal a favor del período'}
                    </p>
                    <p className="text-xs text-gray-500">Percepciones a favor acumuladas: {moneyC(posFiscal.posicion.percepciones_a_favor)}</p>
                  </div>
                </div>
              </div>
            </Card>
          )}

          {/* Evolución mensual */}
          <Card id="sec-evolucion" className="p-5">
            <SectionTitle icon={TrendingUp} title="Evolución mensual" hint="Venta, bonificaciones y margen neto por mes." right={botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'evolucion')!)} />
            <div className="grid lg:grid-cols-3 gap-5">
              <div className="lg:col-span-2 h-72"><EvolucionChart data={reporte.mensual} sinCostoDe={m => sinCostoFueraDelMargen(k, m.ingreso_sin_costo)} /></div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead><tr className="border-b dark:border-gray-700">
                    <th className={`${th} text-left`}>Mes</th><th className={`${th} text-right`}>Venta</th>
                    <th className={`${th} text-right`}>Bonif.</th>
                    {descCombosMes.size > 0 && <th className={`${th} text-right`} title="Descuento otorgado por combos (informativo, ya está en la venta)">Desc. combos</th>}
                    <th className={`${th} text-right`}>Mg neto</th>
                  </tr></thead>
                  <tbody className="divide-y dark:divide-gray-700/60">
                    {reporte.mensual.map(m => (
                      <tr key={m.mes}>
                        <td className={`${td} font-medium`}>{m.mes}</td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(m.venta)}</td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(m.bonif)}</td>
                        {descCombosMes.size > 0 && <td className={`${td} text-right tabular-nums`}>{moneyC(descCombosMes.get(m.mes) ?? 0)}</td>}
                        <td className={`${td} text-right tabular-nums`}>{pctMargen(margenNetoMesPct(m, sinCostoFueraDelMargen(k, m.ingreso_sin_costo)))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          {/* Waterfall + diario */}
          <div className="grid lg:grid-cols-2 gap-5">
            <Card className="p-5">
              <SectionTitle icon={TrendingUp} title="De la venta a la contribución" hint="Composición del resultado, paso a paso." />
              {todos ? (
                <div className="h-72 flex items-center justify-center text-center text-sm text-gray-500 dark:text-gray-400">
                  <p>Contribución: —. {SOLO_ENTREGADAS}.</p>
                </div>
              ) : (
                <div className="h-72"><WaterfallChart venta={k.venta} cmv={k.cmv} bonif={k.bonif} mermas={k.mermas} comision={derived.comision} descuentos={k.descuentos_proveedores ?? 0} notasCredito={notasCreditoAparte(k)} sinCosto={sinCostoFueraDelMargen(k, k.ingreso_sin_costo)} /></div>
              )}
            </Card>
            <Card className="p-5">
              <SectionTitle icon={TrendingUp} title="Ritmo diario de ventas" hint="Facturación entregada por día." />
              <div className="h-72"><DiarioChart data={reporte.serie_diaria} /></div>
            </Card>
          </div>

          {/* Vendedores + comisiones */}
          <Card className="p-5">
            <SectionTitle
              icon={Percent} title="Equipo comercial y comisiones"
              hint="La comisión se recalcula en vivo."
              right={
                <div className="flex items-center gap-2">
                {botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'vendedores')!)}
                <VerDetalle tab="preventistas" desde={periodoSel.desde} hasta={periodoSel.hasta} sucursalId={sucursalSel} />
                {!todos && (
                <div className="flex items-center gap-3 bg-gray-50 dark:bg-gray-700/40 border dark:border-gray-600 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">Comisión</span>
                    <NumberInput aria-label="Porcentaje de comisión a simular" sinMiles min={0} max={100} motivoMax="No puede pasar de 100 %" value={comPct} onChange={v => { setComPct(v); setComPctEditado(true) }} commitOnChange emptyValue={0}
                      className="w-14 px-2 py-1 border rounded text-center text-sm font-semibold dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
                    <span className="text-sm font-medium text-gray-600 dark:text-gray-300">%</span>
                  </div>
                  {/* Desde la mig 241 las dos bases son la MISMA venta canonica, asi que
                      este selector ya no elige base: elige COMO se calcula la comision
                      sobre ella. Los values siguen siendo 'nc'/'ent' por compatibilidad
                      con el resto del archivo; lo que cambia es que 'nc' usa las reglas
                      vigentes y 'ent' simula un % plano. */}
                  <select value={comBase} onChange={(e) => setComBase(e.target.value as 'nc' | 'ent')}
                    aria-label="Como calcular la comision"
                    className="text-xs font-medium bg-white dark:bg-gray-700 border dark:border-gray-600 rounded px-2 py-1 text-gray-700 dark:text-gray-200">
                    <option value="nc">Reglas vigentes</option>
                    <option value="ent">% plano</option>
                  </select>
                </div>
                )}
                </div>
              }
            />
            <div className="grid lg:grid-cols-3 gap-5">
            {todos && <p className="lg:col-span-3 text-xs text-gray-500 dark:text-gray-400 -mt-2">Comisión: {SOLO_ENTREGADAS}.</p>}
            <Criterio className="mb-3">Venta por vendedor = pedidos <strong>entregados</strong>, de cualquier canal de venta (app o bot), por fecha de entrega ({ACLARACION_FECHA_DE_VENTA}). Es la misma definición que "Por Preventista" de Reportes, que la comisión y que el bot: los cuatro tienen que dar el mismo número.</Criterio>
            <div className="lg:col-span-3 flex flex-wrap items-end gap-3 -mt-1">
              <SelectorEmpleados id="gerencial-empleados" value={empleadosVend} onChange={setEmpleadosVend} />
              <p className="text-xs text-gray-500 dark:text-gray-400 max-w-xl">{AYUDA_FILTRO_EMPLEADOS}</p>
            </div>
              <div className="lg:col-span-2 overflow-x-auto">
                <table className="w-full">
                  <thead><tr className="border-b dark:border-gray-700">
                    <th className={`${th} text-left`}>Vendedor</th><th className={`${th} text-right`}>Venta</th>
                    <th className={`${th} text-right`}>Mg neto</th><th className={`${th} text-right`}>% neto</th>
                    {hayComisionReal && !todos && (
                      <th className={`${th} text-right`} title="Lo que se liquida: según las reglas vigentes y el rol de cada uno. Es el mismo número que /comisiones.">
                        Comisión
                      </th>
                    )}
                    {!todos && (
                    <th className={`${th} text-right ${hayComisionReal ? 'text-gray-400 dark:text-gray-500' : ''}`}
                        title={hayComisionReal ? (simPorSucursal ? 'Simulación: el % de la sucursal de cada venta, sin mirar rol ni reglas. No es lo que se paga.' : 'Simulación: el mismo % para todos, sin mirar rol ni reglas. No es lo que se paga.') : undefined}>
                      {hayComisionReal ? `Simulado ${textoPct}` : 'Comisión'}
                    </th>
                    )}
                  </tr></thead>
                  <tbody className="divide-y dark:divide-gray-700/60">
                    {reporte.vendedores.map((orig, idx) => ({ orig, v: vendedoresVista[idx] }))
                      .sort((a, b) => b.v.venta - a.v.venta).map(({ orig, v }, i) => {
                      const mn = v.margen_comercial - v.bonif
                      // 1562-b6: sobre la venta con costo, como el margen.
                      const mnp = margenSobreConCosto(mn, v.venta, sinCostoFueraDelMargen(reporte.kpis, v.venta_sin_costo))
                      return (
                        <tr key={v.nombre + i} className="hover:bg-gray-50 dark:hover:bg-gray-700/40">
                          <td className={td}>
                            <span className="font-semibold text-gray-800 dark:text-white">{v.nombre}</span>
                            {v.rol && <span className="ml-2 text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border border-gray-300 dark:border-gray-600 text-gray-500 dark:text-gray-400">{rolLabel(v.rol)}</span>}
                          </td>
                          <td className={`${td} text-right tabular-nums`}>{moneyC(v.venta)}</td>
                          <td className={`${td} text-right tabular-nums ${mn < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{moneyC(mn)}</td>
                          <td className={`${td} text-right tabular-nums font-medium ${mnp == null ? 'text-gray-400' : mnp < 0.1 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>{pctMargen(mnp)}</td>
                          {hayComisionReal && !todos && (
                            <td className={`${td} text-right tabular-nums font-bold text-gray-900 dark:text-white`}>
                              {money(comisionReal(v))}
                            </td>
                          )}
                          {/* Simulación. Va apagada cuando al lado está la real,
                              para que nadie lea el número del simulador como si
                              fuera el que se paga. */}
                          {!todos && (
                          <td className={`${td} text-right tabular-nums ${hayComisionReal ? 'text-gray-400 dark:text-gray-500' : 'font-bold text-gray-900 dark:text-white'}`}>
                            {money(simuladaVendedor(orig))}
                          </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 dark:border-gray-600 font-bold">
                      <td className={`${td} text-gray-900 dark:text-white`}>Total</td>
                      <td className={`${td} text-right tabular-nums`}>{moneyC(vendedoresVista.reduce((s, v) => s + v.venta, 0))}</td>
                      <td className={`${td} text-right tabular-nums`}>{moneyC(vendedoresVista.reduce((s, v) => s + v.margen_comercial - v.bonif, 0))}</td>
                      <td className={td}></td>
                      {hayComisionReal && !todos && (
                        <td className={`${td} text-right tabular-nums`}>
                          {money(reporte.vendedores.reduce((s, v) => s + comisionReal(v), 0))}
                        </td>
                      )}
                      {!todos && (
                      <td className={`${td} text-right tabular-nums ${hayComisionReal ? 'text-gray-400 dark:text-gray-500 font-normal' : ''}`}>
                        {money(reporte.vendedores.reduce((s, v) => s + simuladaVendedor(v), 0))}
                      </td>
                      )}
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="h-72"><VendedoresChart data={vendedoresVista} /></div>
            </div>
          </Card>

          {/* Categorías */}
          <Card id="sec-categorias" className="p-5">
            <SectionTitle icon={TrendingUp} title="Mezcla por categoría" hint="Venta y margen comercial. △ = tiene ventas sin costo, que quedan fuera del margen." right={<div className="flex items-center gap-3">{botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'categorias')!)}<VerDetalle tab="rentabilidad" desde={periodoSel.desde} hasta={periodoSel.hasta} sucursalId={sucursalSel} /></div>} />
            <div className="grid lg:grid-cols-3 gap-5">
              <div className="lg:col-span-2 h-80"><CategoriasChart data={reporte.categorias} /></div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead><tr className="border-b dark:border-gray-700">
                    <th className={`${th} text-left`}>Categoría</th><th className={`${th} text-right`}>Venta</th><th className={`${th} text-right`}>Mg com.</th>
                  </tr></thead>
                  <tbody className="divide-y dark:divide-gray-700/60">
                    {reporte.categorias.map(c => (
                      <tr key={c.categoria}>
                        <td className={`${td} font-medium`}>{c.sin_costo && <span className="text-amber-500">△ </span>}{c.categoria}</td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(c.venta)}</td>
                        <td className={`${td} text-right tabular-nums ${c.margen_comercial < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{moneyC(c.margen_comercial)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          {/* Top productos / clientes */}
          <div className="grid lg:grid-cols-2 gap-5">
            <Card className="p-5">
              <SectionTitle icon={TrendingUp} title="Top 10 productos" hint="Por facturación de venta real." right={<div className="flex items-center gap-3">{botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'top-productos')!)}<VerDetalle tab="rentabilidad" desde={periodoSel.desde} hasta={periodoSel.hasta} sucursalId={sucursalSel} /></div>} />
              <table className="w-full">
                <thead><tr className="border-b dark:border-gray-700">
                  <th className={`${th} text-left`}>Producto</th><th className={`${th} text-right`}>Unid.</th><th className={`${th} text-right`}>Venta</th>
                </tr></thead>
                <tbody className="divide-y dark:divide-gray-700/60">
                  {reporte.top_productos.map((p, i) => (
                    <tr key={p.producto_id ?? `${p.nombre}-${i}`}>
                      <td className={td}><span className="text-gray-400 font-semibold mr-1.5">{i + 1}</span>{p.nombre}<DetalleTop texto={detProductos[i]} /></td>
                      <td className={`${td} text-right tabular-nums`}>{N.format(p.unidades)}</td>
                      <td className={`${td} text-right tabular-nums`}>{moneyC(p.venta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card id="sec-clientes" className="p-5">
              <SectionTitle icon={TrendingUp} title="Top 10 clientes" hint="Por facturación entregada." right={<div className="flex items-center gap-3">{botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'top-clientes')!)}<VerDetalle tab="clientes" desde={periodoSel.desde} hasta={periodoSel.hasta} sucursalId={sucursalSel} /></div>} />
              <Criterio className="mb-3">Suma de los ítems de pedidos <strong>entregados</strong>, de cualquier canal de venta, por fecha de entrega ({ACLARACION_FECHA_DE_VENTA}). Son los 10 primeros: el listado completo está en Reportes.</Criterio>
              <table className="w-full">
                <thead><tr className="border-b dark:border-gray-700">
                  <th className={`${th} text-left`}>Cliente</th><th className={`${th} text-right`}>Ped.</th><th className={`${th} text-right`}>Venta</th>
                </tr></thead>
                <tbody className="divide-y dark:divide-gray-700/60">
                  {reporte.top_clientes.map((c, i) => (
                    <tr key={c.cliente_id ?? c.cliente + i}>
                      <td className={td}><span className="text-gray-400 font-semibold mr-1.5">{i + 1}</span>{c.cliente}<DetalleTop texto={detClientes[i]} /></td>
                      <td className={`${td} text-right tabular-nums`}>{c.pedidos}</td>
                      <td className={`${td} text-right tabular-nums`}>{moneyC(c.venta)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>

          {/* Cobranza + costos */}
          <div className="grid lg:grid-cols-2 gap-5">
            <Card id="sec-cobranza" className="p-5">
              <SectionTitle icon={TrendingUp} title="Cobranza y formas de pago" hint={`Pagos registrados de las ventas del período. ${pct(cobranza.pctCobrado)} cobrado en plata.`} right={<div className="flex items-center gap-3">{botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'cobranza')!)}<VerDetalle tab="cuentas" sucursalId={sucursalSel} /></div>} />
              <Criterio className="mb-3">Pagos <strong>registrados</strong> de los pedidos <strong>del período</strong>. No es el saldo de cuenta corriente: para eso, Cuentas por Cobrar, que es una foto al día de hoy y por eso el link no se lleva el período. <strong>Cobrado</strong> es sólo plata: las notas de crédito y los adelantos de sueldo cancelan deuda pero van aparte, como crédito aplicado.</Criterio>
              <div className="grid grid-cols-2 gap-4 items-center">
                <div className="h-48"><CobranzaDonut cobranza={reporte.cobranza} /></div>
                <table className="w-full">
                  <tbody className="divide-y dark:divide-gray-700/60">
                    {reporte.cobranza.formas.map(f => (
                      <tr key={f.forma_pago} className={f.no_dineraria ? 'text-gray-500 dark:text-gray-400' : undefined}>
                        <td className={`${td} capitalize`}>
                          {f.forma_pago === 'redondeo' ? etiquetaFormaCobranza(f) : f.forma_pago}
                          {f.no_dineraria && f.forma_pago !== 'redondeo' && <span className="ml-1.5 normal-case text-xs text-gray-500 dark:text-gray-400">(no dinerario)</span>}
                        </td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(f.monto)}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <td className={`${td} text-emerald-600 dark:text-emerald-400`}>Cobrado</td>
                      <td className={`${td} text-right tabular-nums text-emerald-600 dark:text-emerald-400`}>{moneyC(cobranza.cobrado)}</td>
                    </tr>
                    {/* #845: NC y adelantos de sueldo cancelan deuda pero no son plata. */}
                    {cobranza.creditoAplicado > 0 && (
                      <tr className="font-semibold">
                        <td className={`${td} text-gray-600 dark:text-gray-300`}>Crédito aplicado (NC y adelantos)</td>
                        <td className={`${td} text-right tabular-nums text-gray-600 dark:text-gray-300`}>{moneyC(cobranza.creditoAplicado)}</td>
                      </tr>
                    )}
                    {/* #1747: Cobrado es la plata que entró; el redondeo explica la diferencia con lo que canceló. */}
                    {cobranza.redondeo !== 0 && (
                      <tr className="font-semibold">
                        <td className={`${td} text-gray-600 dark:text-gray-300`}>
                          Redondeo <span className="font-normal text-xs">({cobranza.redondeo < 0 ? 'entró de menos' : 'entró de más'})</span>
                        </td>
                        <td className={`${td} text-right tabular-nums text-gray-600 dark:text-gray-300`}>{moneyC(-cobranza.redondeo)}</td>
                      </tr>
                    )}
                    <tr className="font-semibold">
                      <td className={`${td} text-rose-600 dark:text-rose-400`}>Pendiente</td>
                      <td className={`${td} text-right tabular-nums text-rose-600 dark:text-rose-400`}>{moneyC(cobranza.pendiente)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Card>
            <Card id="sec-mermas" className="p-5">
              {/* El id sec-mermas es un ancla: la alerta `mermas_alza` baja acá
                  (irASeccion -> getElementById). Si se renombra, el deep-link de
                  la alerta se rompe en silencio. Por eso la card se monta
                  siempre, aunque no haya mermas en el período. */}
              <SectionTitle
                icon={TrendingDown} title="Mermas del período"
                hint="Producto dado de baja: rotura, vencimiento, robo, decomiso, devolución, muestras y ajustes de inventario."
                right={<div className="flex items-center gap-3">{mermasMotivo.length > 0 ? botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'mermas')!) : null}<VerDetalle tab="mermas" desde={periodoSel.desde} hasta={periodoSel.hasta} sucursalId={sucursalSel} /></div>}
              />
              {/* Palabra por palabra el mismo texto que la pestaña Mermas de
                  /reportes: es la prueba de que los dos números se leen igual. */}
              <Criterio className="mb-3">
                Mermas por <strong>día de carga</strong>, valuadas al <strong>costo congelado al momento</strong>;
                las anteriores al snapshot, al costo de hoy. El total <strong>excluye</strong> promociones y
                reversión de promoción.
              </Criterio>
              {mermasMotivo.length === 0 ? (
                <p className="px-3 py-6 text-sm text-gray-500 dark:text-gray-400">Sin mermas registradas en el período.</p>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-3 mb-4">
                    {/* Los tres baldes salen de los KPIs del RPC, no de sumar el
                        array: así cruzan por construcción con la KpiCard de arriba. */}
                    <div className="rounded-lg bg-rose-50 dark:bg-rose-900/20 px-3 py-2">
                      <p className="text-xs text-gray-500 dark:text-gray-400">Pérdida</p>
                      <p className="text-sm font-semibold tabular-nums text-rose-700 dark:text-rose-300">{moneyC(k.mermas_perdida ?? 0)}</p>
                    </div>
                    <div className="rounded-lg bg-gray-100 dark:bg-gray-700/40 px-3 py-2">
                      <p className="text-xs text-gray-500 dark:text-gray-400">Ajustes</p>
                      <p className="text-sm font-semibold tabular-nums text-gray-700 dark:text-gray-200">{moneyC(k.mermas_ajuste ?? 0)}</p>
                    </div>
                    <div className="rounded-lg bg-amber-50 dark:bg-amber-900/20 px-3 py-2">
                      <p className="text-xs text-gray-500 dark:text-gray-400">Muestras</p>
                      <p className="text-sm font-semibold tabular-nums text-amber-700 dark:text-amber-300">{moneyC(k.mermas_muestra ?? 0)}</p>
                    </div>
                  </div>
                  <div className="h-56 mb-3"><MermasMotivoChart data={mermasMotivo} /></div>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr className="border-b dark:border-gray-700">
                        <th className={`${th} text-left`}>Motivo</th><th className={`${th} text-left`}>Clasif.</th>
                        <th className={`${th} text-right`}>Unidades</th><th className={`${th} text-right`}>Costo</th><th className={`${th} text-right`}>% del total</th>
                      </tr></thead>
                      <tbody className="divide-y dark:divide-gray-700/60">
                        {mermasMotivo.map(m => (
                          <tr key={m.motivo}>
                            <td className={`${td} font-medium`}>{labelMotivo(m.motivo)}</td>
                            <td className={`${td} text-gray-500 dark:text-gray-400`}>{labelClasificacion(m.clasificacion)}</td>
                            <td className={`${td} text-right tabular-nums`}>{N.format(m.unidades)}</td>
                            <td className={`${td} text-right tabular-nums`}>{moneyC(m.costo)}</td>
                            <td className={`${td} text-right tabular-nums text-gray-500 dark:text-gray-400`}>{pct(k.mermas ? m.costo / k.mermas : 0)}</td>
                          </tr>
                        ))}
                        <tr className="font-semibold border-t dark:border-gray-700">
                          <td className={td} colSpan={3}>Total</td>
                          <td className={`${td} text-right tabular-nums`}>{moneyC(k.mermas)}</td>
                          <td className={`${td} text-right tabular-nums text-gray-500 dark:text-gray-400`}>100,0%</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Card>
          </div>

          {/* Compras: desembolso del período, NO es el costo de lo vendido (eso es
              el CMV). Vivía mezclado en "Otros costos" junto a mermas y bonif.,
              donde la columna Bonif. era la misma que ya está en Evolución. */}
          <Card id="sec-compras" className="p-5">
            <SectionTitle icon={TrendingUp} title="Compras del período" hint="Compras a proveedores, netas de sus notas de crédito, más transferencias netas entre sucursales, por mes. Excluye canceladas. No es el CMV." right={botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'compras')!)} />
            <Criterio className="mb-3">Suma del total de las compras por <strong>fecha de compra</strong>, excluyendo canceladas, menos sus <strong>notas de crédito</strong> (por la fecha de la nota), más las <strong>transferencias netas</strong> entre sucursales (lo recibido suma, lo enviado resta, a costo con IVA del origen, por fecha de aceptación, desde el 05/10/2026). Es mercadería que entró en el período, no el costo de lo vendido: eso es el CMV. En la Red las transferencias se cancelan.</Criterio>
            {((k.compras_transferencias ?? 0) !== 0 || (k.compras_notas_credito ?? 0) !== 0) && (
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
                Facturas: <b>{moneyC(k.compras_facturas ?? k.compras - (k.compras_transferencias ?? 0) + (k.compras_notas_credito ?? 0))}</b>
                {(k.compras_notas_credito ?? 0) !== 0 && <> · Notas de crédito: <b>−{moneyC(k.compras_notas_credito ?? 0)}</b></>}
                {(k.compras_transferencias ?? 0) !== 0 && <> · Transferencias netas: <b>{moneyC(k.compras_transferencias ?? 0)}</b></>}
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr className="border-b dark:border-gray-700">
                  <th className={`${th} text-left`}>Mes</th><th className={`${th} text-right`}>Compras</th>
                </tr></thead>
                <tbody className="divide-y dark:divide-gray-700/60">
                  {reporte.mensual.map(m => (
                    <tr key={m.mes}>
                      <td className={`${td} font-medium`}>{m.mes}</td>
                      <td className={`${td} text-right tabular-nums`}>{moneyC(m.compras)}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold border-t dark:border-gray-700">
                    <td className={td}>Total</td>
                    <td className={`${td} text-right tabular-nums`}>{moneyC(k.compras)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>

          {/* Bonificaciones y promociones: qué se regaló y cuánto vale */}
          {bonifAgrupado.length > 0 && (
            <Card id="sec-bonif" className="p-5">
              <SectionTitle
                icon={TrendingUp} title="Bonificaciones y promociones"
                hint="Qué se regaló, de qué promoción salió y cuánto vale: costo real vs precio de lista. Unidades en botellas (bot.) cuando la promo es fraccionada."
                right={botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'bonificaciones')!)}
              />
              <div className="grid lg:grid-cols-3 gap-5">
                <div className="lg:col-span-2 h-72"><BonifPromosChart data={reporte.bonif_promos ?? []} /></div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr className="border-b dark:border-gray-700">
                      <th className={`${th} text-left`}>Producto</th><th className={`${th} text-right`}>Unid.</th>
                      <th className={`${th} text-right`}>Costo</th><th className={`${th} text-right`}>Valor venta</th>
                    </tr></thead>
                    {bonifAgrupado.map(g => (
                      <tbody key={g.promocion} className="divide-y dark:divide-gray-700/60">
                        <tr className="bg-gray-50 dark:bg-gray-700/40">
                          <td colSpan={2} className={`${td} font-semibold text-gray-900 dark:text-white`}>
                            {g.promocion}
                            <span className="ml-2 text-[10px] font-medium text-gray-400">{pctSobre(g.valor_venta, k.venta)} de la venta</span>
                          </td>
                          <td className={`${td} text-right tabular-nums font-semibold`}>{moneyC(g.costo)}</td>
                          <td className={`${td} text-right tabular-nums font-semibold`}>{moneyC(g.valor_venta)}</td>
                        </tr>
                        {g.items.map(b => (
                          <tr key={g.promocion + b.producto}>
                            <td className={`${td} pl-5`}>
                              {b.producto}
                              {b.es_fraccion && <span className="ml-1.5 text-[10px] font-semibold uppercase px-1 py-0.5 rounded border border-amber-300 dark:border-amber-700 text-amber-600 dark:text-amber-400">bot.</span>}
                            </td>
                            <td className={`${td} text-right tabular-nums`}>{N.format(b.unidades)}</td>
                            <td className={`${td} text-right tabular-nums`}>{moneyC(b.costo)}</td>
                            <td className={`${td} text-right tabular-nums`}>{moneyC(b.valor_venta)}</td>
                          </tr>
                        ))}
                      </tbody>
                    ))}
                    <tfoot>
                      <tr className="border-t-2 dark:border-gray-600 font-bold">
                        <td className={`${td} text-gray-900 dark:text-white`}>Total</td>
                        <td className={td}></td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(totBonif.costo)}</td>
                        <td className={`${td} text-right tabular-nums`}>{moneyC(totBonif.valor_venta)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </Card>
          )}

          {/* Combos (#1193): venta, descuento y margen real por combo y por producto */}
          {((reporte.combos && reporte.combos.combos.length > 0) || (reporte.combosRotacion && reporte.combosRotacion.combos.length > 0)) && (
            <Card id="sec-combos" className="p-5">
              <SectionTitle
                icon={TrendingUp} title="Combos"
                hint="Cuánto se vendió en combos, cuánto descuento se otorgó y qué margen real dejaron. Abrí un combo para ver cada producto."
                right={botonDe(BLOQUES_GERENCIAL.find(b => b.id === 'combos')!)}
              />
              {reporte.combos && reporte.combos.combos.length > 0 && <CombosSeccion combos={reporte.combos} />}
              {reporte.combosRotacion && <div className="mt-5"><CombosRotacion data={reporte.combosRotacion} /></div>}
            </Card>
          )}

          {/* Análisis mensual (Claude Code) */}
          <Card className="p-5">
            <SectionTitle icon={FileText} title="Análisis del período" hint="Lectura ejecutiva generada con Claude Code." />
            {analisis?.analisis_md ? (
              <div className="text-sm text-gray-700 dark:text-gray-200 leading-relaxed space-y-2">
                <ReactMarkdown components={{
                  h1: ({ children }) => <h3 className="text-base font-bold text-gray-900 dark:text-white mt-3 mb-1">{children}</h3>,
                  h2: ({ children }) => <h3 className="text-base font-bold text-gray-900 dark:text-white mt-3 mb-1">{children}</h3>,
                  h3: ({ children }) => <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100 mt-2 mb-1">{children}</h4>,
                  p: ({ children }) => <p className="mb-2">{children}</p>,
                  ul: ({ children }) => <ul className="list-disc pl-5 space-y-1 mb-2">{children}</ul>,
                  ol: ({ children }) => <ol className="list-decimal pl-5 space-y-1 mb-2">{children}</ol>,
                  strong: ({ children }) => <strong className="font-semibold text-gray-900 dark:text-white">{children}</strong>,
                }}>{analisis.analisis_md}</ReactMarkdown>
                {analisis.generado_at && (
                  <p className="text-xs text-gray-400 pt-2 border-t dark:border-gray-700">
                    Generado por {analisis.generado_por ?? '—'} · {new Date(analisis.generado_at).toLocaleDateString('es-AR')}
                  </p>
                )}
              </div>
            ) : (
              <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                <FileText className="w-10 h-10 mx-auto mb-3 opacity-40" />
                <p className="font-medium">Sin análisis para {periodoSel.esMes ? periodoSel.label : 'el período'}</p>
                <p className="text-xs mt-1">
                  {periodoSel.esMes
                    ? 'Generalo desde Claude Code con el comando /reporte-mensual.'
                    : 'El análisis escrito se asocia a meses; elegí un mes para verlo.'}
                </p>
              </div>
            )}
          </Card>
          </>)}
        </>
      )}

      {showMetas && (
        <ModalMetas
          metas={metas}
          periodoLabel={periodoSel.label}
          sucursalNombre={reporte?.meta.sucursal_nombre ?? ''}
          guardando={guardandoMeta}
          onGuardar={(v, m) => { onGuardarMeta(v, m); setShowMetas(false) }}
          onClose={() => setShowMetas(false)}
        />
      )}

      {alertaDetalle && (
        <ModalAlertaDetalle
          titulo={alertaDetalle.titulo}
          codigo={alertaDetalle.codigo}
          sucursalId={sucursalSel}
          desde={periodoSel.desde}
          hasta={periodoSel.hasta}
          incluirNoEntregados={incluirNoEntregados}
          onClose={() => setAlertaDetalle(null)}
        />
      )}
    </div>
  )
}
