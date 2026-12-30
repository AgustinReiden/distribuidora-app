import { useState, useMemo, memo } from 'react'
import { Loader2, Search, Calendar } from 'lucide-react'
import ModalBase from './ModalBase'
import QueryErrorState from '../layout/QueryErrorState'
import { Button } from '../ui/Button'
// La confirmación se renderiza DENTRO del ModalBase: ModalBase es un Radix
// Dialog que portalea su contenido con z-50, así que un hermano `fixed inset-0
// z-50` pierde el empate de z-index y queda inalcanzable. Misma convención que
// ModalPedido/ModalEditarPedido.
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion'
import { usePedidosNoPagadosQuery } from '../../hooks/queries'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import { getEstadoPagoLabel, formatDate, formatPrecio, fechaLocalISO } from '../../utils/formatters'
import { Badge } from '../ui/Badge'
import FiltrosMasivos from './FiltrosMasivos'
import { filtrarPedidosMasivos, TIPO_FECHA_MASIVAS_POR_DEFECTO, type FiltroMasivo } from '../../utils/filtroMasivas'
import { toneDeEstadoPago } from '../../lib/estadoTones'
import { FORMAS_PAGO_SELECCIONABLES } from '../../constants/formasPago'
import CampoQuienCobro from '../rendiciones/CampoQuienCobro'
import AvisoRendicionCerrada from '../rendiciones/AvisoRendicionCerrada'
import { eligeFechaCobro, errorDeFechaCobro, rangoFechaCobro } from '../../utils/fechaCobro'
import { motivoCajaCerrada, quienCobroDe, textoDeLaCaja, type PersonaQueCobra, type QuienCobro } from '../../utils/quienCobro'

export interface ModalPagosMasivosProps {
  /**
   * Callback de confirmación.
   * @param formaPago - Forma de pago seleccionada
   * @param pedidoIds - IDs de los pedidos seleccionados
   * @param fechaPago - Fecha contable a aplicar al pago (YYYY-MM-DD)
   */
  onConfirm: (formaPago: string, pedidoIds: string[], fechaPago: string, cobradoPor?: string | null) => Promise<void>
  onClose: () => void
  guardando: boolean
  /** Si el caller es encargado (no admin): fecha acotada y check de rendicion. */
  isEncargado?: boolean
  isAdmin?: boolean
  /** Hasta cuántos días atrás cobra el encargado (`fechaCobro.ts`). Sin él, sólo hoy. */
  diasAtrasCobro?: number
  /**
   * Las personas de la sucursal, para «Quién cobró»: se propone al chofer de las boletas y, si son de
   * más de uno, hay que elegir (`quienCobroDe`). Sin esto no se ofrece y es de quien lo carga.
   */
  quienesCobran?: PersonaQueCobra[]
  yoId?: string | null
}

const ModalPagosMasivos = memo(function ModalPagosMasivos({
  onConfirm,
  onClose,
  guardando,
  isEncargado = false,
  isAdmin = false,
  diasAtrasCobro = 0,
  quienesCobran,
  yoId,
}: ModalPagosMasivosProps) {
  // Lo que se eligió a mano en «Quién cobró» (`undefined`: no se tocó el campo).
  const [cobradoPorElegido, setCobradoPorElegido] = useState<QuienCobro>(undefined)
  const hoy = fechaLocalISO()
  const esEncargado = isEncargado && !isAdmin
  const reglaFecha = { esAdmin: !esEncargado, esEncargado, diasAtras: diasAtrasCobro, hoy }
  const eligeFecha = eligeFechaCobro(reglaFecha)
  const [selectedFormaPago, setSelectedFormaPago] = useState('')
  // Lo que el usuario tildó, visible o no. Lo que vale (se cuenta, se confirma y se manda) es
  // `selectedIds`, que más abajo se acota a lo que el filtro deja ver (1598-b8).
  const [tildados, setSelectedIds] = useState<Set<string>>(new Set())
  const [busqueda, setBusqueda] = useState('')
  // Arranca acotado al mes en curso. La query no filtra por fecha y trae TODO
  // el backlog de impagos de la sucursal (116 boletas / $6,6M al 18/08, la más
  // vieja del 25/03). Con el filtro vacío, "Seleccionar todos" abarcaba cinco
  // meses de deuda y se cobraba de un saque.
  const [filtro, setFiltro] = useState<FiltroMasivo>({
    tipoFecha: TIPO_FECHA_MASIVAS_POR_DEFECTO,
    desde: `${hoy.slice(0, 7)}-01`,
    hasta: '',
    formaPago: '',
  })
  const [fechaPago, setFechaPago] = useState<string>(hoy)
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null)

  const { data: pedidos = [], isLoading, isError, refetch } = usePedidosNoPagadosQuery(true)

  const pedidosFiltrados = useMemo(() => {
    // Fecha (de entrega por defecto, como «Armar ruta») y forma de pago: #1698.
    let resultado = filtrarPedidosMasivos(pedidos, filtro)
    if (busqueda.trim()) {
      const term = busqueda.toLowerCase()
      resultado = resultado.filter(p =>
        p.cliente?.nombre_fantasia?.toLowerCase().includes(term) ||
        p.cliente?.direccion?.toLowerCase().includes(term) ||
        String(p.id).includes(term)
      )
    }
    return resultado
  }, [pedidos, busqueda, filtro])

  const selectedIds = useMemo(() => {
    const visibles = new Set(pedidosFiltrados.map(p => p.id))
    return new Set([...tildados].filter(id => visibles.has(id)))
  }, [tildados, pedidosFiltrados])

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = () => {
    if (selectedIds.size === pedidosFiltrados.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(pedidosFiltrados.map(p => p.id)))
    }
  }

  const quien = useMemo(() => quienCobroDe({
    choferes: quienesCobran ? pedidos.filter(p => selectedIds.has(p.id)).map(p => p.transportista_id) : [],
    personas: quienesCobran ?? [],
    yoId,
    esAdmin: isAdmin,
    elegido: cobradoPorElegido,
  }), [pedidos, selectedIds, quienesCobran, yoId, isAdmin, cobradoPorElegido])
  const { cobradoPor, faltaElegir } = quien
  const errorFecha = errorDeFechaCobro({ ...reglaFecha, fecha: fechaPago })
  // D6 (T5): la rendición de quien cobra (la elegida o la propia), no la de cualquiera de la sucursal.
  const caja = useCajaDelCobro(cobradoPor, yoId, fechaPago, !errorFecha)
  const textoCaja = cobradoPor === undefined || !fechaPago || errorFecha
    ? null
    : textoDeLaCaja({ cobradoPor, personas: quien.opciones, yoId, fecha: fechaPago, caja })

  const allSelected = pedidosFiltrados.length > 0 && selectedIds.size === pedidosFiltrados.length
  // Al admin lo frena el server igual que al encargado: se lo dice antes, cuando hay algo que cobrar.
  const bloqueadoPorRendicion = caja.estado === 'cerrada' && (esEncargado || selectedIds.size > 0)
  const canConfirm =
    !!selectedFormaPago &&
    selectedIds.size > 0 &&
    !guardando &&
    !!fechaPago &&
    !errorFecha &&
    !faltaElegir &&
    !bloqueadoPorRendicion

  const nombreDeLaCaja = cobradoPor ? quien.opciones.find(p => p.id === cobradoPor)?.nombre ?? null : null
  // Por qué está apagado el botón, a la vista al lado de él.
  const motivoFrenado = (): string | null => {
    if (faltaElegir) return 'Elegí quién cobró'
    if (errorFecha) return 'Revisá la fecha del pago'
    return bloqueadoPorRendicion ? motivoCajaCerrada(nombreDeLaCaja, caja, 'cobro') : null
  }
  const motivo = motivoFrenado()

  // Lo que se va a cobrar es el SALDO, no el total: un pedido con pago parcial
  // sólo aporta lo que le falta. Antes sumaba `p.total` e inflaba el número que
  // el encargado usa para decidir (mismo criterio que ModalEntregaYPagoMasivos).
  const totalSeleccionado = useMemo(() => {
    return pedidos
      .filter(p => selectedIds.has(p.id))
      .reduce((sum, p) => sum + Math.max(0, (p.total || 0) - (p.monto_pagado || 0)), 0)
  }, [pedidos, selectedIds])

  /** Rango de fechas de lo seleccionado, para que la confirmación no mienta. */
  const rangoSeleccionado = useMemo(() => {
    const fechas = pedidos
      .filter(p => selectedIds.has(p.id))
      .map(p => p.fecha || p.created_at?.split('T')[0] || '')
      .filter(Boolean)
      .sort()
    if (fechas.length === 0) return null
    return { desde: fechas[0], hasta: fechas[fechas.length - 1] }
  }, [pedidos, selectedIds])

  const pedirConfirmacion = (): void => {
    const n = selectedIds.size
    // Las boletas tienen su fecha y el pago la suya: cada una con su nombre.
    let fechaDeLasBoletas = ''
    if (rangoSeleccionado) {
      const { desde, hasta } = rangoSeleccionado
      fechaDeLasBoletas = desde === hasta
        ? `${n === 1 ? 'Fecha de la boleta' : 'Fecha de las boletas'}: ${formatDate(desde)}.`
        : `Fecha de las boletas: entre el ${formatDate(desde)} y el ${formatDate(hasta)}.`
    }
    setConfirmConfig({
      visible: true,
      tipo: 'warning',
      titulo: `Cobrar ${n} ${n === 1 ? 'boleta' : 'boletas'}`,
      mensaje: [
        `Se ${n === 1 ? 'va' : 'van'} a registrar ${n} ${n === 1 ? 'pago' : 'pagos'} por ${formatPrecio(totalSeleccionado)}.`,
        fechaDeLasBoletas,
        `Fecha del pago: ${formatDate(fechaPago)}.`,
        quienesCobran && textoCaja ? `${textoCaja}.` : '',
        'Esta acción no se puede deshacer en bloque.',
      ].filter(Boolean).join('\n'),
      onConfirm: () => {
        setConfirmConfig(null)
        void (quienesCobran
          ? onConfirm(selectedFormaPago, Array.from(selectedIds), fechaPago, cobradoPor ?? null)
          : onConfirm(selectedFormaPago, Array.from(selectedIds), fechaPago))
      },
    })
  }

  return (
    <ModalBase title="Pagos Masivos" onClose={onClose} maxWidth="max-w-3xl">
      <div className="p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {/* Selector de forma de pago */}
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Forma de pago
            </label>
            <select
              value={selectedFormaPago}
              onChange={e => setSelectedFormaPago(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            >
              <option value="">Seleccionar forma de pago...</option>
              {FORMAS_PAGO_SELECCIONABLES.map(fp => (
                <option key={fp.value} value={fp.value}>{fp.label}</option>
              ))}
            </select>
          </div>

          {quienesCobran && (
            <CampoQuienCobro
              id="quien-cobro-masivo"
              personas={quien.opciones}
              value={cobradoPor}
              yoId={yoId}
              onChange={setCobradoPorElegido}
              // Con la caja cerrada lo cuenta el aviso de abajo, una sola vez.
              ayuda={faltaElegir ?? (selectedIds.size > 0 && !bloqueadoPorRendicion ? textoCaja ?? undefined : undefined)}
              aviso={selectedIds.size > 0 && !bloqueadoPorRendicion && caja.estado !== 'abierta'}
            />
          )}

          {/* Fecha contable del pago */}
          <div>
            <label htmlFor="fecha-pago-masivo" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300 flex items-center gap-1">
              <Calendar className="w-4 h-4" />
              Fecha del pago
            </label>
            <input
              id="fecha-pago-masivo"
              type="date"
              value={fechaPago}
              onChange={e => setFechaPago(e.target.value)}
              disabled={!eligeFecha}
              min={rangoFechaCobro(reglaFecha).min}
              max={hoy}
              aria-invalid={errorFecha ? true : undefined}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white disabled:bg-gray-100 dark:disabled:bg-gray-800 disabled:cursor-not-allowed"
            />
            {errorFecha ? (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">{errorFecha}</p>
            ) : (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {!eligeFecha
                  ? 'Como encargado solo podés registrar pagos con fecha de hoy. Si necesitás otra fecha, pedíselo a un admin.'
                  : `Se imputa a la rendición de esa fecha. Por defecto hoy${
                    esEncargado ? `; podés ir hasta ${diasAtrasCobro} ${diasAtrasCobro === 1 ? 'día' : 'días'} atrás` : ''}.`}
              </p>
            )}
          </div>
        </div>

        {bloqueadoPorRendicion && (
          <AvisoRendicionCerrada
            de={nombreDeLaCaja}
            puedeSerMio={!!cobradoPor}
            esAdmin={!esEncargado}
            eligeFecha={eligeFecha}
            hasta={caja.cerradaHasta}
            sePuedeElegir={!!quienesCobran}
          />
        )}

        {/* Filtros: fecha (entrega o pedido) y forma de pago */}
        <FiltrosMasivos filtro={filtro} onChange={setFiltro} conFormaPago />

        {/* Busqueda */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            placeholder="Buscar por cliente, direccion o #pedido..."
            value={busqueda}
            onChange={e => setBusqueda(e.target.value)}
            className="w-full pl-9 pr-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
          />
        </div>

        {/* Seleccionar todos */}
        {pedidosFiltrados.length > 0 && (
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="w-4 h-4 rounded border-gray-300"
            />
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Seleccionar todos ({pedidosFiltrados.length})
            </span>
          </label>
        )}

        {/* Lista de pedidos */}
        <div className="max-h-96 overflow-y-auto border rounded-lg dark:border-gray-600">
          {isLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
              <span className="ml-2 text-gray-500">Cargando pedidos...</span>
            </div>
          ) : isError ? (
            // H2 de la revisión de C7: un error de lectura no es «no hay pedidos».
            <QueryErrorState onRetry={() => { void refetch() }} />
          ) : pedidosFiltrados.length === 0 ? (
            <div className="text-center py-8 text-gray-500">
              No hay pedidos pendientes de pago
            </div>
          ) : (
            pedidosFiltrados.map(pedido => (
              <label
                key={pedido.id}
                className={`flex items-center p-3 border-b last:border-b-0 dark:border-gray-600 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors ${
                  selectedIds.has(pedido.id) ? 'bg-green-50 dark:bg-green-900/20' : ''
                }`}
              >
                <input
                  type="checkbox"
                  checked={selectedIds.has(pedido.id)}
                  onChange={() => toggleSelect(pedido.id)}
                  className="w-4 h-4 rounded border-gray-300 mr-3 flex-shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-400">#{pedido.id}</span>
                    <Badge tone={toneDeEstadoPago(pedido.estado_pago)} className="font-medium">
                      {getEstadoPagoLabel(pedido.estado_pago)}
                    </Badge>
                  </div>
                  <p className="font-medium text-gray-800 dark:text-white truncate">
                    {pedido.cliente?.nombre_fantasia || 'Sin cliente'}
                  </p>
                  <p className="text-xs text-gray-500 truncate">
                    {pedido.cliente?.direccion}
                  </p>
                </div>
                <div className="text-right ml-3 flex-shrink-0">
                  <p className="font-bold text-blue-600">{formatPrecio(pedido.total)}</p>
                  {(pedido.monto_pagado ?? 0) > 0 && (
                    <p className="text-xs text-green-600">Pagado: {formatPrecio(pedido.monto_pagado ?? 0)}</p>
                  )}
                </div>
              </label>
            ))
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <div className="text-sm text-gray-600 dark:text-gray-400">
          <span>{selectedIds.size} pedido{selectedIds.size !== 1 ? 's' : ''} seleccionado{selectedIds.size !== 1 ? 's' : ''}</span>
          {selectedIds.size > 0 && (
            <span className="ml-2 font-semibold text-green-600">
              Total: {formatPrecio(totalSeleccionado)}
            </span>
          )}
          {motivo && (
            <span className="block text-xs text-amber-700 dark:text-amber-400">{motivo}</span>
          )}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2 sm:gap-3">
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="success"
            size="md"
            onClick={() => canConfirm && pedirConfirmacion()}
            disabled={!canConfirm}
            loading={guardando}
          >
            Marcar como Pagados
          </Button>
        </div>
      </div>
      <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />
    </ModalBase>
  )
})

export default ModalPagosMasivos
