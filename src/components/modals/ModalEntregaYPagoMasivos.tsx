import { useState, useMemo, memo } from 'react'
import { Loader2, Search, Calendar, Truck } from 'lucide-react'
import ModalBase from './ModalBase'
import QueryErrorState from '../layout/QueryErrorState'
import { Button } from '../ui/Button'
// DENTRO del ModalBase: es un Radix Dialog portaleado con z-50 y un hermano
// `fixed inset-0 z-50` queda detrás del overlay. Ver ModalPedido.
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion'
import { usePedidosParaEntregaYPagoQuery } from '../../hooks/queries'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import {
  getEstadoLabel,
  getEstadoPagoLabel,
  formatDate, formatPrecio, fechaLocalISO,
} from '../../utils/formatters'
import { Badge } from '../ui/Badge'
import FiltrosMasivos from './FiltrosMasivos'
import { filtrarPedidosMasivos, TIPO_FECHA_MASIVAS_POR_DEFECTO, type FiltroMasivo } from '../../utils/filtroMasivas'
import { toneDeEstadoPedido, toneDeEstadoPago } from '../../lib/estadoTones'
import { FORMAS_PAGO_SELECCIONABLES } from '../../constants/formasPago'
import { errorDeFechaEntrega, rangoFechaEntrega } from '../../utils/fechaEntrega'
import { eligeFechaCobro, errorDeFechaCobro, rangoFechaCobro } from '../../utils/fechaCobro'
import { avisosCambioDeChofer, nombreDelChofer } from '../../utils/cambioDeChofer'
import CampoQuienCobro from '../rendiciones/CampoQuienCobro'
import AvisoRendicionCerrada from '../rendiciones/AvisoRendicionCerrada'
import { motivoCajaCerrada, quienCobroDe, textoDeLaCaja, type PersonaQueCobra, type QuienCobro } from '../../utils/quienCobro'
import type { PerfilDB } from '../../types'

export interface ModalEntregaYPagoMasivosProps {
  transportistas: PerfilDB[]
  /**
   * Callback de confirmación.
   * @param transportistaId - ID del transportista a asignar a la entrega
   * @param formaPago - Forma de pago a registrar
   * @param ids - IDs partidos por acción: `idsEntregar` (no entregados → entregar+cobrar)
   *   e `idsCobrar` (ya entregados, p.ej. entrega con salvedad → solo cobrar).
   * @param fecha - Fecha contable de entrega y pago (YYYY-MM-DD)
   * @param cobradoPor - Quién cobró las `idsCobrar` (`null` = quien carga). Lo que se entrega
   *   ahora lo cobra siempre el transportista elegido.
   */
  onConfirm: (
    transportistaId: string,
    formaPago: string,
    ids: { idsEntregar: string[]; idsCobrar: string[] },
    fecha: string,
    cobradoPor?: string | null,
  ) => Promise<void>
  onClose: () => void
  guardando: boolean
  /** Si el caller es encargado (no admin): fecha acotada y check de rendicion. */
  isEncargado?: boolean
  isAdmin?: boolean
  /** Hasta cuántos días atrás cobra el encargado (`fechaCobro.ts`). Sin él, sólo hoy. */
  diasAtrasCobro?: number
  /** Hasta cuántos días atrás fecha una entrega quien no es admin (7 por defecto). */
  diasAtrasFechaEntrega?: number | null
  /**
   * Las personas de la sucursal, para «Quién cobró» las ya entregadas (`quienCobroDe`). Sin esto no
   * se ofrece y son de quien lo carga.
   */
  quienesCobran?: PersonaQueCobra[]
  yoId?: string | null
}

const ModalEntregaYPagoMasivos = memo(function ModalEntregaYPagoMasivos({
  transportistas,
  onConfirm,
  onClose,
  guardando,
  isEncargado = false,
  isAdmin = false,
  diasAtrasCobro = 0,
  diasAtrasFechaEntrega = null,
  quienesCobran,
  yoId,
}: ModalEntregaYPagoMasivosProps) {
  const hoy = fechaLocalISO()
  const esEncargado = isEncargado && !isAdmin
  const reglaCobro = { esAdmin: !esEncargado, esEncargado, diasAtras: diasAtrasCobro, hoy }
  const [selectedTransportista, setSelectedTransportista] = useState('')
  const [selectedFormaPago, setSelectedFormaPago] = useState('')
  // Lo que el usuario tildó, se vea o no. Lo que vale (se cuenta, se confirma y se manda) es
  // `selectedIds`, que más abajo se acota a lo que el filtro deja ver (Fr-B6, como 1598-b8 en pagos).
  const [tildados, setSelectedIds] = useState<Set<string>>(new Set())
  const [busqueda, setBusqueda] = useState('')
  const [filtro, setFiltro] = useState<FiltroMasivo>({
    tipoFecha: TIPO_FECHA_MASIVAS_POR_DEFECTO,
    desde: '',
    hasta: '',
    formaPago: '',
  })
  const [fecha, setFecha] = useState<string>(hoy)
  // Lo que se eligió a mano en «Quién cobró» (`undefined`: no se tocó el campo).
  const [cobradoPorElegido, setCobradoPorElegido] = useState<QuienCobro>(undefined)
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null)

  // Universo: pedidos que aún requieren acción = NO cancelados y NO (entregado Y pagado).
  // Incluye entregados-con-salvedad impagos (solo se cobran, sin re-entregar).
  const { data: pedidos = [], isLoading, isError, refetch } = usePedidosParaEntregaYPagoQuery(true)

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

  const allSelected = pedidosFiltrados.length > 0 && selectedIds.size === pedidosFiltrados.length

  // Los ya entregados (p.ej. entrega con salvedad impaga) solo se cobran; los demás
  // se entregan + cobran. El transportista solo aplica al segundo grupo.
  const { idsEntregar, idsCobrar, choferesCobrar, montoEntregar, montoCobrar } = useMemo(() => {
    const sel = pedidos.filter(p => selectedIds.has(p.id))
    const entregar = sel.filter(p => p.estado !== 'entregado')
    const cobrar = sel.filter(p => p.estado === 'entregado')
    // A cobrar = el saldo pendiente de cada una.
    const saldo = (ps: typeof sel): number =>
      ps.reduce((sum, p) => sum + Math.max(0, (p.total || 0) - (p.monto_pagado ?? 0)), 0)
    return {
      idsEntregar: entregar.map(p => p.id),
      idsCobrar: cobrar.map(p => p.id),
      choferesCobrar: cobrar.map(p => p.transportista_id),
      montoEntregar: saldo(entregar),
      montoCobrar: saldo(cobrar),
    }
  }, [pedidos, selectedIds])
  const totalACobrar = montoEntregar + montoCobrar
  const requiereTransportista = idsEntregar.length > 0
  const hayYaEntregadas = idsCobrar.length > 0

  // Lo que se entrega ahora lo cobra el chofer elegido; quién cobró se pregunta por las ya entregadas.
  const quien = useMemo(() => quienCobroDe({
    choferes: quienesCobran ? choferesCobrar : [],
    entrega: requiereTransportista ? selectedTransportista : null,
    personas: quienesCobran ?? [],
    yoId,
    esAdmin: isAdmin,
    elegido: cobradoPorElegido,
  }), [choferesCobrar, requiereTransportista, selectedTransportista, quienesCobran, yoId, isAdmin, cobradoPorElegido])
  const { cobradoPor, faltaElegir } = quien
  // Con una fecha futura no hay caja que mirar ni que prometer.
  const cajaCobro = useCajaDelCobro(cobradoPor, yoId, fecha, hayYaEntregadas && !errorDeFechaCobro({ ...reglaCobro, fecha }))
  const cajaChofer = useCajaDelCobro(selectedTransportista || undefined, yoId, fecha, requiereTransportista)
  // D6 (T5): la rendición de quien cobra cada parte, no la de cualquiera de la sucursal.
  // La entrega y el cobro son dos llamadas: con la caja del cobro cerrada, la entrega entraría y el cobro
  // no. Con sólo cobros no entraría nada, y también se dice antes.
  const cobroCerrado = cajaCobro.estado === 'cerrada' && (esEncargado || montoCobrar > 0)
  // D8 (T5): el control del chofer ese día ya está cerrado (confirmado, resuelto o en
  // disconformidad): el server rechaza la entrega, así que se avisa y no se manda.
  const bloqueadoPorControl = cajaChofer.controladaEseDia
  // Ese día quedó abierto, pero se le cerró uno posterior: la entrega sola entra; con cobro, no.
  const cobroDelChoferCerrado = cajaChofer.estado === 'cerrada' &&
    (esEncargado || (!bloqueadoPorControl && montoEntregar > 0))
  const bloqueadoPorRendicion = cobroCerrado || cobroDelChoferCerrado

  // Una sola fecha para las dos cosas: rige la del cobro (`fechaCobro.ts`) y, si hay algo que entregar, también
  // la de la entrega (GTO-15 / 1598-b2: el admin, hasta 60 días atrás).
  const reglaEntrega = { esAdmin: isAdmin, diasAtras: diasAtrasFechaEntrega, hoy }
  const topesDeFecha = [rangoFechaCobro(reglaCobro).min, requiereTransportista ? rangoFechaEntrega(reglaEntrega).min : undefined]
  const minFecha = topesDeFecha.filter(Boolean).sort().pop()
  const eligeFecha = eligeFechaCobro(reglaCobro)
  const errorFecha = errorDeFechaCobro({ ...reglaCobro, fecha })
    ?? (requiereTransportista ? errorDeFechaEntrega(fecha, reglaEntrega) : null)

  const canConfirm =
    (!requiereTransportista || !!selectedTransportista) &&
    !!selectedFormaPago &&
    selectedIds.size > 0 &&
    !guardando &&
    !!fecha &&
    !errorFecha &&
    !faltaElegir &&
    !bloqueadoPorRendicion &&
    !bloqueadoPorControl

  const nombreDe = (id: string | null | undefined): string | null =>
    (id && id !== yoId
      ? quienesCobran?.find(p => p.id === id)?.nombre ?? transportistas.find(t => t.id === id)?.nombre
      : null) || null

  // En qué cajas entra la plata: la del chofer que entrega y la de quien cobró las ya entregadas. Si
  // son dos, con cuánto va a cada una.
  const textosDeCaja = (): string[] => {
    if (!quienesCobran || !fecha) return []
    const texto = (id: string | null, caja: typeof cajaCobro): string => textoDeLaCaja({
      cobradoPor: id, personas: id ? [{ id, nombre: nombreDe(id) ?? '' }] : [], yoId, fecha, caja,
    })
    const partes = [
      ...(montoEntregar > 0 ? [{ quien: selectedTransportista, caja: cajaChofer, monto: montoEntregar }] : []),
      ...(montoCobrar > 0 ? [{ quien: cobradoPor ?? yoId ?? null, caja: cajaCobro, monto: montoCobrar }] : []),
    ]
    return partes.length === 2 && partes[0].quien !== partes[1].quien
      ? partes.map(p => `${texto(p.quien, p.caja)}: ${formatPrecio(p.monto)}`)
      : partes.slice(0, 1).map(p => texto(p.quien, p.caja))
  }

  // La entrega la frena la caja del chofer, cobre quien cobre: cambiar «Quién cobró» no la destraba.
  const entregasFrenadas = bloqueadoPorControl || cobroDelChoferCerrado
  const cobraElChofer = cobradoPor !== undefined && (cobradoPor ?? yoId ?? null) === selectedTransportista
  // La caja cerrada se cuenta una sola vez: si es la del chofer, en el aviso de las entregas.
  const avisarCobro = cobroCerrado && !(entregasFrenadas && cobraElChofer)
  const cajaYaAvisada = avisarCobro || (entregasFrenadas && cobraElChofer)

  // Por qué está apagado el botón, a la vista al lado de él.
  const motivoFrenado = (): string | null => {
    if (errorFecha) return 'Revisá la fecha'
    // Antes que «quién cobró»: elegirlo no destraba las entregas.
    if (entregasFrenadas) return motivoCajaCerrada(nombreDe(selectedTransportista), cajaChofer, 'entrega')
    if (faltaElegir) return 'Elegí quién cobró'
    return cobroCerrado ? motivoCajaCerrada(nombreDe(cobradoPor), cajaCobro, 'cobro') : null
  }
  const motivo = motivoFrenado()

  // Entrega + cobro en un solo paso: mueve stock, fecha contable y plata. Se
  // confirma diciendo el desglose exacto. Antes iba de un solo toque.
  const pedirConfirmacion = (): void => {
    const partes: string[] = []
    if (idsEntregar.length > 0) {
      const chofer = transportistas.find(t => String(t.id) === String(selectedTransportista))?.nombre
      partes.push(
        `entregar ${idsEntregar.length} ${idsEntregar.length === 1 ? 'pedido' : 'pedidos'}` +
          `${chofer ? ` por ${chofer}` : ''}`,
      )
    }
    partes.push(`cobrar ${formatPrecio(totalACobrar)}`)
    // 04-2: las que se entregan pasan al chofer elegido. Se avisa de quién eran; no frena.
    // El vale blanco no cuenta: la RPC masiva lo saltea y sigue siendo de su chofer.
    const aEntregar = new Set(idsEntregar)
    const cambios = avisosCambioDeChofer(
      pedidos.filter(p => aEntregar.has(p.id) && p.tipo_factura !== 'VB'), selectedTransportista, transportistas)
    setConfirmConfig({
      visible: true,
      tipo: 'warning',
      titulo: `Confirmar ${selectedIds.size} ${selectedIds.size === 1 ? 'boleta' : 'boletas'}`,
      mensaje: [
        `Se va a ${partes.join(' y ')}, con fecha ${formatDate(fecha)}. ${cambios.map(c => `${c}. `).join('')}`.trim(),
        ...textosDeCaja().map(t => `${t}.`),
        'Esta acción no se puede deshacer en bloque.',
      ].join('\n'),
      onConfirm: () => {
        setConfirmConfig(null)
        const ids = { idsEntregar, idsCobrar }
        void (quienesCobran
          ? onConfirm(selectedTransportista, selectedFormaPago, ids, fecha, cobradoPor ?? null)
          : onConfirm(selectedTransportista, selectedFormaPago, ids, fecha))
      },
    })
  }

  return (
    <ModalBase title="Entrega y Pago Masivos" onClose={onClose} maxWidth="max-w-3xl">
      <div className="p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Selector de transportista */}
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300 flex items-center gap-1">
              <Truck className="w-4 h-4" />
              Transportista
            </label>
            <select
              value={selectedTransportista}
              onChange={e => setSelectedTransportista(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            >
              <option value="">Seleccionar transportista...</option>
              {transportistas.map(t => (
                <option key={t.id} value={t.id}>{t.nombre}</option>
              ))}
            </select>
            {!requiereTransportista && selectedIds.size > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Solo cobro: los pedidos seleccionados ya están entregados.
              </p>
            )}
          </div>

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

          {/* Fecha contable de entrega y pago */}
          <div>
            <label htmlFor="fecha-entrega-y-pago" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300 flex items-center gap-1">
              <Calendar className="w-4 h-4" />
              Fecha
            </label>
            <input
              id="fecha-entrega-y-pago"
              type="date"
              value={fecha}
              onChange={e => setFecha(e.target.value)}
              disabled={!eligeFecha}
              min={minFecha}
              max={hoy}
              aria-invalid={errorFecha ? true : undefined}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white disabled:bg-gray-100 dark:disabled:bg-gray-800 disabled:cursor-not-allowed"
            />
            {errorFecha ? (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">{errorFecha}</p>
            ) : (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {!eligeFecha
                  ? 'Como encargado solo podés registrar con fecha de hoy. Si necesitás otra fecha, pedíselo a un admin.'
                  : `Se aplica a la entrega y al pago. Por defecto hoy${
                    esEncargado ? `; podés ir hasta ${diasAtrasCobro} ${diasAtrasCobro === 1 ? 'día' : 'días'} atrás` : ''}.`}
              </p>
            )}
          </div>
        </div>

        {quienesCobran && hayYaEntregadas && (
          <CampoQuienCobro
            id="quien-cobro-entrega"
            personas={quien.opciones}
            value={cobradoPor}
            yoId={yoId}
            onChange={setCobradoPorElegido}
            ayuda={faltaElegir ?? `Por lo ya entregado (${formatPrecio(montoCobrar)}).${
              cobradoPor === undefined || !fecha || errorFecha || cajaYaAvisada
                ? ''
                : ` ${textoDeLaCaja({ cobradoPor, personas: quien.opciones, yoId, fecha, caja: cajaCobro })}`}`}
            aviso={!cajaYaAvisada && !errorFecha && cajaCobro.estado !== 'abierta'}
          />
        )}

        {entregasFrenadas && (
          <AvisoRendicionCerrada
            de={nombreDe(selectedTransportista)}
            esAdmin={!esEncargado}
            eligeFecha={eligeFecha}
            hasta={cajaChofer.cerradaHasta}
            entregas={{ cuantas: idsEntregar.length, fecha, controlada: bloqueadoPorControl }}
          />
        )}

        {avisarCobro && (
          <AvisoRendicionCerrada
            de={nombreDe(cobradoPor)}
            puedeSerMio={!!cobradoPor}
            esAdmin={!esEncargado}
            eligeFecha={eligeFecha}
            hasta={cajaCobro.cerradaHasta}
            sePuedeElegir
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
              No hay pedidos disponibles para entregar o cobrar
            </div>
          ) : (
            pedidosFiltrados.map(pedido => {
              const saldo = Math.max(0, (pedido.total || 0) - (pedido.monto_pagado ?? 0))
              return (
                <label
                  key={pedido.id}
                  className={`flex items-center p-3 border-b last:border-b-0 dark:border-gray-600 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors ${
                    selectedIds.has(pedido.id) ? 'bg-indigo-50 dark:bg-indigo-900/20' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(pedido.id)}
                    onChange={() => toggleSelect(pedido.id)}
                    className="w-4 h-4 rounded border-gray-300 mr-3 flex-shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-gray-400">#{pedido.id}</span>
                      <Badge tone={toneDeEstadoPedido(pedido.estado)} className="font-medium">
                        {getEstadoLabel(pedido.estado)}
                      </Badge>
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
                    <p className="text-xs text-gray-600 dark:text-gray-300 flex items-center gap-1">
                      <Truck className="w-3 h-3" aria-hidden="true" />
                      {nombreDelChofer(pedido.transportista_id, transportistas)}
                    </p>
                  </div>
                  <div className="text-right ml-3 flex-shrink-0">
                    <p className="font-bold text-blue-600">{formatPrecio(pedido.total)}</p>
                    {saldo > 0 ? (
                      <p className="text-xs text-amber-600">A cobrar: {formatPrecio(saldo)}</p>
                    ) : (
                      <p className="text-xs text-green-600">Ya pagado</p>
                    )}
                  </div>
                </label>
              )
            })
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <div className="text-sm text-gray-600 dark:text-gray-400">
          <span>{selectedIds.size} pedido{selectedIds.size !== 1 ? 's' : ''} seleccionado{selectedIds.size !== 1 ? 's' : ''}</span>
          {selectedIds.size > 0 && (
            <span className="ml-2 font-semibold text-green-600">
              A cobrar: {formatPrecio(totalACobrar)}
            </span>
          )}
          {motivo && (
            <span className="block text-xs text-amber-700 dark:text-amber-400">{motivo}</span>
          )}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2 sm:gap-3">
          <Button onClick={onClose} variant="ghost" size="md">
            Cancelar
          </Button>
          <Button
            onClick={() => canConfirm && pedirConfirmacion()}
            disabled={!canConfirm}
            loading={guardando}
            variant="success"
            size="md"
          >
            Entregar y registrar pago
          </Button>
        </div>
      </div>
      <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />
    </ModalBase>
  )
})

export default ModalEntregaYPagoMasivos
