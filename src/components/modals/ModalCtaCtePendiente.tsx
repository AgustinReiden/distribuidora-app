/**
 * ModalCtaCtePendiente — detalle y total de los pedidos ENTREGADOS que quedaron
 * pendientes de cobro (cuenta corriente).
 *
 * Se abre desde la pantalla de Rendiciones y arranca con el MISMO rango de
 * fechas que se esta mirando ahi, para poder cuadrar "entregue X / cobre Y /
 * quedo Z en cta cte" sobre el mismo periodo. El rango filtra por FECHA DE
 * ENTREGA (el dia en que se genero la deuda), no por fecha de pago.
 *
 * Datos: RPC `obtener_pedidos_ctacte_pendientes` (mig 138), una fila por pedido.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Download, Loader2, Users, FileText, Clock } from 'lucide-react'
import ModalBase from './ModalBase'
import EnlaceCliente from '../enlaces/EnlaceCliente'
import EnlacePedido from '../enlaces/EnlacePedido'
import { Button } from '../ui/Button'
import { NumberInput } from '../ui/NumberInput'
import { supabase } from '../../hooks/supabase/base'
import { formatPrecio } from '../../utils/formatters'
import { errorDeSupabase } from '../../utils/errorDeSupabase'

export interface CtaCtePendienteRow {
  pedido_id: number
  fecha_pedido: string
  fecha_entrega: string
  dias: number
  cliente_id: number
  cliente_nombre: string
  transportista_nombre: string
  total: number
  cobrado: number
  saldo: number
  estado_pago: string
}

export interface ModalCtaCtePendienteProps {
  fechaDesde: string
  fechaHasta: string
  /** Transportista del filtro de la vista ('' = todos) */
  transportistaId?: string
  onClose: () => void
}

function formatFechaCorta(fechaISO: string | null): string {
  if (!fechaISO) return '—'
  const [y, m, d] = fechaISO.split('-')
  return `${d}/${m}/${y}`
}

function ModalCtaCtePendiente({
  fechaDesde,
  fechaHasta,
  transportistaId,
  onClose
}: ModalCtaCtePendienteProps) {
  const [filas, setFilas] = useState<CtaCtePendienteRow[]>([])
  const [loading, setLoading] = useState(true)
  /** Por qué no se pudo cargar. Sin esto, una falla se veía igual que "no hay pendientes". */
  const [errorCarga, setErrorCarga] = useState('')
  const [exportando, setExportando] = useState(false)
  /** false = solo el rango de la rendicion · true = toda la deuda viva */
  const [verTodo, setVerTodo] = useState(false)
  /** Antigüedad mínima en días. 0 = sin filtro. El objetivo del negocio es que
   *  ninguna cuenta pase de 7 días. */
  const [diasMin, setDiasMin] = useState(0)

  useEffect(() => {
    let cancelado = false
    setLoading(true)
    setErrorCarga('')
    void (async () => {
      const { data, error } = await supabase.rpc('obtener_pedidos_ctacte_pendientes', {
        p_desde: verTodo ? null : fechaDesde,
        p_hasta: verTodo ? null : fechaHasta,
        p_transportista_id: transportistaId || null
      })
      if (cancelado) return
      if (error) {
        setFilas([])
        setErrorCarga(
          errorDeSupabase(error, 'Sin conexión. Revisá la señal e intentá de nuevo.').message ||
            'Error desconocido',
        )
      } else {
        setFilas((data || []).map((r: Record<string, unknown>) => ({
          pedido_id: Number(r.pedido_id),
          fecha_pedido: String(r.fecha_pedido ?? ''),
          fecha_entrega: String(r.fecha_entrega ?? ''),
          dias: Number(r.dias) || 0,
          cliente_id: Number(r.cliente_id),
          cliente_nombre: String(r.cliente_nombre ?? 'Cliente'),
          transportista_nombre: String(r.transportista_nombre ?? 'Sin asignar'),
          total: Number(r.total) || 0,
          cobrado: Number(r.cobrado) || 0,
          saldo: Number(r.saldo) || 0,
          estado_pago: String(r.estado_pago ?? 'pendiente')
        })))
      }
      setLoading(false)
    })()
    return () => { cancelado = true }
  }, [fechaDesde, fechaHasta, transportistaId, verTodo])

  // Filas que se muestran. TODO lo demás (totales, pie de tabla y Excel) se
  // calcula sobre ESTE array: si no, los totales contradicen a la tabla.
  const filasVisibles = useMemo(
    () => (diasMin > 0 ? filas.filter(f => f.dias >= diasMin) : filas),
    [filas, diasMin]
  )

  const totales = useMemo(() => ({
    pedidos: filasVisibles.length,
    clientes: new Set(filasVisibles.map(f => f.cliente_id)).size,
    total: filasVisibles.reduce((a, f) => a + f.total, 0),
    cobrado: filasVisibles.reduce((a, f) => a + f.cobrado, 0),
    saldo: filasVisibles.reduce((a, f) => a + f.saldo, 0)
  }), [filasVisibles])

  const handleExportar = useCallback(async () => {
    if (filasVisibles.length === 0) return
    setExportando(true)
    try {
      const data = filasVisibles.map(f => ({
        Cliente: f.cliente_nombre,
        Pedido: f.pedido_id,
        'Fecha pedido': formatFechaCorta(f.fecha_pedido),
        'Fecha entrega': formatFechaCorta(f.fecha_entrega),
        Días: f.dias,
        Transportista: f.transportista_nombre,
        Total: f.total,
        Cobrado: f.cobrado,
        Saldo: f.saldo,
        Estado: f.estado_pago
      }))
      const { createMultiSheetExcel } = await import('../../utils/excel')
      const sufijo = verTodo ? 'todo' : `${fechaDesde}_a_${fechaHasta}`
      const sufijoDias = diasMin > 0 ? `-${diasMin}dias` : ''
      await createMultiSheetExcel(
        [{ name: 'Cta Cte pendiente', data, columnWidths: [28, 9, 13, 13, 7, 20, 14, 14, 14, 11] }],
        `ctacte-pendiente${sufijoDias}-${sufijo}`,
        {
          recurso: 'clientes.cuenta_corriente_pendiente',
          filtros: {
            desde: verTodo ? null : fechaDesde,
            hasta: verTodo ? null : fechaHasta,
            ver_todo: verTodo,
            transportista_id: transportistaId || null,
            dias_min: diasMin,
          },
        }
      )
    } finally {
      setExportando(false)
    }
  }, [filasVisibles, verTodo, fechaDesde, fechaHasta, diasMin, transportistaId])

  return (
    <ModalBase
      title="Entregado sin cobrar"
      description="Lo que se entregó en esas fechas y todavía se debe (cuenta corriente)"
      onClose={onClose}
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4">
        {/* Contexto del rango + toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {verTodo
              ? 'Toda la deuda viva (sin filtro de fechas)'
              : <>Entregas del <strong>{formatFechaCorta(fechaDesde)}</strong> al <strong>{formatFechaCorta(fechaHasta)}</strong></>}
          </p>
          <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
            <input
              type="checkbox"
              checked={verTodo}
              onChange={e => setVerTodo(e.target.checked)}
              className="rounded"
            />
            Ver toda la deuda
          </label>
        </div>

        {/* Antigüedad: el objetivo es que ninguna cuenta pase de 7 días. */}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-600 dark:text-gray-300 flex items-center gap-1">
            <Clock className="w-4 h-4" /> Vencidas hace:
          </span>
          {[7, 15, 30].map(d => (
            <button
              key={d}
              onClick={() => setDiasMin(diasMin === d ? 0 : d)}
              className={`px-3 py-1 rounded-lg border transition-colors ${
                diasMin === d
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
            >
              {d}+ días
            </button>
          ))}
          <span className="text-gray-400">o</span>
          {/* B20 (D17): era `type="number"`; los miles los pone el campo y una coma no entra. */}
          <NumberInput
            integer
            min={0}
            commitOnChange
            value={diasMin || null}
            onChange={n => setDiasMin(n)}
            onVaciar={() => setDiasMin(0)}
            aria-label="Días mínimos de deuda"
            placeholder="días"
            className="w-20 px-2 py-1 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
          />
          {diasMin > 0 && (
            <Button
              onClick={() => setDiasMin(0)}
              variant="ghost"
              size="sm"
              className="underline"
            >
              Quitar filtro
            </Button>
          )}
          {diasMin > 0 && (
            <span className="text-xs text-gray-500">
              {filasVisibles.length} de {filas.length} pedidos
            </span>
          )}
        </div>

        {/* Totales */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <p className="text-xs text-gray-500 flex items-center gap-1"><FileText className="w-3 h-3" />Pedidos</p>
            <p className="text-xl font-bold text-gray-800 dark:text-white">{totales.pedidos}</p>
          </div>
          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <p className="text-xs text-gray-500 flex items-center gap-1"><Users className="w-3 h-3" />Clientes</p>
            <p className="text-xl font-bold text-gray-800 dark:text-white">{totales.clientes}</p>
          </div>
          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
            <p className="text-xs text-gray-500">Entregado</p>
            <p className="text-lg font-bold text-gray-800 dark:text-white">{formatPrecio(totales.total)}</p>
            <p className="text-xs text-gray-500 mt-0.5">Cobrado: {formatPrecio(totales.cobrado)}</p>
          </div>
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3">
            <p className="text-xs text-blue-700 dark:text-blue-300">Saldo en cta cte</p>
            <p className="text-lg font-bold text-blue-700 dark:text-blue-300">{formatPrecio(totales.saldo)}</p>
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            onClick={() => { void handleExportar() }}
            disabled={exportando || loading || filasVisibles.length === 0}
            variant="secondary"
            size="sm"
            className="gap-1.5"
          >
            <Download className="w-4 h-4" />
            {exportando ? 'Exportando…' : 'Exportar Excel'}
          </Button>
        </div>

        {/* Detalle */}
        {loading ? (
          <div className="flex items-center justify-center py-10 text-gray-500 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            Cargando…
          </div>
        ) : errorCarga ? (
          <p role="alert" className="py-10 flex items-start justify-center gap-1.5 text-sm text-red-600 dark:text-red-400">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>No se pudo cargar la cuenta corriente pendiente: {errorCarga}</span>
          </p>
        ) : filasVisibles.length === 0 ? (
          <p className="text-center py-10 text-gray-500">
            {diasMin > 0
              ? `No hay cuentas con ${diasMin} días o más de antigüedad en este período.`
              : 'No hay pedidos entregados pendientes de cobro en este período.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
                  <th className="py-2 pr-2 font-medium">Cliente</th>
                  <th className="py-2 px-2 font-medium">Pedido</th>
                  <th className="py-2 px-2 font-medium">Entrega</th>
                  <th className="py-2 px-2 font-medium text-right">Días</th>
                  <th className="py-2 px-2 font-medium text-right">Total</th>
                  <th className="py-2 px-2 font-medium text-right">Cobrado</th>
                  <th className="py-2 pl-2 font-medium text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {filasVisibles.map(f => (
                  <tr key={f.pedido_id} className="border-b border-gray-100 dark:border-gray-700/50">
                    <td className="py-2 pr-2 text-gray-800 dark:text-gray-200">
                      <EnlaceCliente clienteId={f.cliente_id} nombre={f.cliente_nombre} />
                      {f.estado_pago === 'parcial' && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded text-xs bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                          parcial
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-2 text-gray-500">
                      <EnlacePedido pedidoId={f.pedido_id} cerrarAntes={onClose}>#{f.pedido_id}</EnlacePedido>
                    </td>
                    <td className="py-2 px-2 text-gray-500">{formatFechaCorta(f.fecha_entrega)}</td>
                    <td className="py-2 px-2 text-right text-gray-500">{f.dias}</td>
                    <td className="py-2 px-2 text-right text-gray-700 dark:text-gray-300">{formatPrecio(f.total)}</td>
                    <td className="py-2 px-2 text-right text-emerald-600 dark:text-emerald-400">
                      {f.cobrado > 0 ? formatPrecio(f.cobrado) : '—'}
                    </td>
                    <td className="py-2 pl-2 text-right font-semibold text-blue-700 dark:text-blue-300">{formatPrecio(f.saldo)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-gray-300 dark:border-gray-600">
                  <td colSpan={4} className="py-2 pr-2 font-semibold text-gray-700 dark:text-gray-200">
                    Total ({totales.pedidos} pedido{totales.pedidos !== 1 ? 's' : ''})
                  </td>
                  <td className="py-2 px-2 text-right font-semibold text-gray-700 dark:text-gray-200">{formatPrecio(totales.total)}</td>
                  <td className="py-2 px-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">{formatPrecio(totales.cobrado)}</td>
                  <td className="py-2 pl-2 text-right font-bold text-blue-700 dark:text-blue-300">{formatPrecio(totales.saldo)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </ModalBase>
  )
}

export default memo(ModalCtaCtePendiente)
