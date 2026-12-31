/**
 * Modal para cerrar/confirmar una rendición diaria.
 *
 * Flujo:
 *   1. Admin/encargado carga el EFECTIVO CONTADO (ola 3, #1730). La diferencia contra el efectivo a
 *      entregar sale sola, y el estado también: sin diferencia queda confirmada; con diferencia, en
 *      disconformidad (la resuelve un admin). No se elige.
 *      Con «primero se cuenta y después se ve» (`contarAntesDeVer`), hasta tocar «Ya conté» no se muestra
 *      ninguna cifra ni se puede cerrar; lo contado queda guardado (`contar_caja`) y cambiarlo pide el motivo.
 *   2. Agrega observaciones (obligatorias si queda en disconformidad).
 *   3. Revisa los gastos pagados con la plata del día: suma, edita o quita. Cada uno se carga
 *      con el mismo «Registrar gasto» de la vista Gastos, con la plata fija en esta rendición.
 *      El modal trabaja en borrador: no escribe nada hasta confirmar.
 *   4. Al submit se llama `confirmar_rendicion` (RPC) con los cambios
 *      `{vistos, guardar, quitar, pagos_personal_visto, faltantes_visto, cobros_visto}`:
 *      guarda el control y los gastos en una sola transacción. Lo que el modal no tocó no viaja,
 *      así un encargado reconfirma sin pisar lo que cargó un admin.
 */
import { useState, memo, useRef, Suspense } from 'react'
import { Plus, Pencil, Trash2, CheckCircle2, AlertTriangle, FileText } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import NumberInput from '../ui/NumberInput'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { diaArgentino, formatPrecio } from '../../utils/formatters'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { frenoDelCierre, type FrenoDelCierre } from '../../utils/cierreConPendientes'
import { etiquetaComprobante, puedeTocarGasto } from '../../utils/gastos'
import { gastosDeResolucion } from '../../utils/faltantesRendicion'
import {
  cambiosDelCierre,
  diferenciaContado,
  efectivoAEntregar,
  estadoPorContado,
  gastosVistos,
  itemsDelCierre,
  totalDelCierre,
  type ItemCierre,
} from '../../utils/rendicionGastos'
import { usePropsModalGasto } from '../../hooks/usePropsModalGasto'
import { useEmpleadosParaElegirQuery } from '../../hooks/queries/usePersonalQuery'
import type {
  CambiosGastosRendicion,
  CobrosVistos,
  FaltanteDeRendicion,
  GastoDeRendicion,
  GastoVisto,
  GuardarGastoPayload,
} from '../../types/gastos'

import RedondeosDeRendicion from '../rendiciones/RedondeosDeRendicion'
import type { ConteoDeCaja, ConteoGuardado, RedondeosRendicion } from '../../types'

const ModalGasto = lazyWithReload(() => import('./ModalGasto'))

export interface ModalCerrarRendicionProps {
  /** Fecha de la rendición (YYYY-MM-DD) para mostrar en el header */
  fecha: string
  transportistaId: string
  /** Nombre del transportista para contexto */
  transportistaNombre: string
  /** Total cobrado en esa rendición, para mostrar como referencia */
  totalCobrado: number
  /** Total entregado en esa fecha, para que el usuario compare */
  totalEntregado: number
  /** Cobros vinculados a un pedido entregado el mismo dia. */
  totalEntregas: number
  /** Cobros de cuenta corriente (resto: pago sin pedido, FIFO o pedido no
   *  entregado en la fecha). */
  totalCtasCte: number
  /** Efectivo cobrado: de ahí se descuentan los gastos pagados con esa plata. */
  totalEfectivo: number
  /** Lo cobrado de la tarjeta por forma de pago (`cobrosVistosDe`): viaja como visto (#1547). */
  cobrosVistos: CobrosVistos
  /** Lo que se pagó al personal con esa plata (sueldos, liquidaciones): sólo el total, sin nombres. */
  totalPagosPersonal?: number
  /** Lo imputado a empleados al resolver la rendición (movimientos `faltante`): resta del efectivo a entregar. */
  totalFaltantesEmpleados?: number
  /** Rend-B7 (T5): las huellas del resumen; el server rechaza si cambiaron los movimientos aunque no la suma. */
  huellaPagosPersonal?: string
  huellaFaltantes?: string
  /** Los gastos vivos de esta rendición. */
  gastos: GastoDeRendicion[]
  /** Las líneas vivas de la diferencia imputada: sus gastos no se tocan desde acá. */
  faltantes?: FaltanteDeRendicion[]
  /** Observaciones existentes (si la rendición ya tenía) para prellenar */
  observacionesPrevias?: string | null
  /** Callback al confirmar. Recibe estado + observaciones + los cambios en los gastos. */
  onConfirmar: (
    estado: 'confirmada' | 'disconformidad',
    observaciones: string | null,
    gastos: CambiosGastosRendicion
  ) => Promise<void>
  onClose: () => void
  guardando: boolean
  /**
   * T5 (decisión del dueño 28/11): «Editar cierre» de una rendición en disconformidad, sólo del admin.
   * Corrige los gastos sin reabrirla: el resultado queda en disconformidad (se cierra al resolverla).
   */
  corregirDisconformidad?: boolean
  /**
   * Ola 3 (#1730, decisión del dueño 01/12): lo que se contó al cerrar. Al corregir una disconformidad el
   * campo arranca con eso; cambiarlo pide el motivo y va hasta 7 días después del día de la rendición.
   */
  efectivoContadoPrevio?: number | null
  /** #1699 (P1): el detalle de los redondeos del día, para ver al cerrar. */
  redondeos?: RedondeosRendicion | null
  /** La sucursal pide contar antes de ver: sin contar no se muestra cuánto tenía que haber ni se cierra. */
  contarAntesDeVer?: boolean
  /** Lo que ya se contó de esta caja, si se contó y no se cerró. */
  conteoPrevio?: ConteoDeCaja | null
  /** Guarda lo contado; el motivo va cuando cambia lo que ya se había contado. */
  onContar?: (contado: number, motivo?: string) => Promise<ConteoGuardado>
}

/** Días entre el de la rendición y hoy (local): el contado se corrige hasta 7 días después. */
const DIAS_PARA_CORREGIR_CONTADO = 7

/** Qué está abierto en el modal de gasto: uno nuevo, o el ítem que se edita. */
type Editor = { clave: string | null }

function formatFechaCorta(fechaISO: string): string {
  const [y, m, d] = fechaISO.split('-')
  return `${d}/${m}/${y}`
}

const ModalCerrarRendicion = memo(function ModalCerrarRendicion({
  fecha,
  transportistaId,
  transportistaNombre,
  totalCobrado,
  totalEntregado,
  totalEntregas,
  totalCtasCte,
  totalEfectivo,
  cobrosVistos,
  totalPagosPersonal = 0,
  totalFaltantesEmpleados = 0,
  huellaPagosPersonal,
  huellaFaltantes,
  gastos,
  faltantes = [],
  observacionesPrevias,
  onConfirmar,
  onClose,
  guardando,
  corregirDisconformidad = false,
  efectivoContadoPrevio = null,
  redondeos = null,
  contarAntesDeVer = false,
  conteoPrevio = null,
  onContar
}: ModalCerrarRendicionProps) {
  // Ola 3 (#1730): lo que contó quien recibe la plata. Vacío hasta que lo cargue: sin él no se cierra.
  const contadoPrevio = corregirDisconformidad ? efectivoContadoPrevio : null
  // Contar antes de ver: lo último que guardó el server. Sin eso no se muestra nada.
  const [conteo, setConteo] = useState<ConteoDeCaja | null>(() => (contarAntesDeVer ? conteoPrevio : null))
  const oculto = contarAntesDeVer && conteo === null
  const [recontando, setRecontando] = useState(false)
  const [contando, setContando] = useState(false)
  const [motivoRecuento, setMotivoRecuento] = useState('')
  // Alguien la contó mientras la ventana estaba abierta: el server pide el motivo para cambiarlo.
  const [pideMotivo, setPideMotivo] = useState(false)
  const [errorConteo, setErrorConteo] = useState('')
  const [cambioMientrasContaba, setCambioMientrasContaba] = useState(false)
  const [contado, setContado] = useState<number | null>(() => conteo?.contado ?? contadoPrevio)
  const [motivoContado, setMotivoContado] = useState('')
  const cambiaContado = contadoPrevio !== null && contado !== null && contado !== contadoPrevio
  // El día argentino, como `_tablero_hoy()` del server.
  const diasDesdeLaRendicion = Math.round((Date.parse(diaArgentino(new Date().toISOString())) - Date.parse(fecha)) / 86_400_000)
  const contadoVencido = cambiaContado && diasDesdeLaRendicion > DIAS_PARA_CORREGIR_CONTADO
  const ilegibles = useRegistroIlegibles()
  const [observaciones, setObservaciones] = useState<string>(observacionesPrevias || '')
  // Lo que frenó el cierre y se puede confirmar igual. El motivo y lo visto quedan: puede frenar por una cosa y después por la otra.
  const [freno, setFreno] = useState<FrenoDelCierre | null>(null)
  const [motivoIncompleta, setMotivoIncompleta] = useState('')
  const [vistas, setVistas] = useState<number[]>([])
  // Los gastos que mostró el modal al abrirse, con su `updated_at`: el server rechaza el cierre si
  // alguno se cargó, se quitó o se editó mientras tanto.
  const [vistos] = useState<GastoVisto[]>(() => gastosVistos(gastos))
  // Lo pagado al personal que se vio al abrir, congelado como `vistos`: si se leyera el de un refetch
  // con el modal abierto, el server no tendría nada que comparar.
  const [pagosPersonalVisto] = useState(() => totalPagosPersonal)
  // Ídem con lo imputado a empleados: si se resolvió o se deshizo mientras el modal estaba abierto, el
  // server rechaza el cierre.
  const [faltantesVisto] = useState(() => totalFaltantesEmpleados)
  // Ídem con lo cobrado (#1547): si entró, se anuló o cambió de forma un cobro con el modal abierto, el
  // server rechaza el cierre en vez de congelar en la foto algo que no se vio.
  const [cobrosVisto] = useState(() => cobrosVistos)
  const [huellas] = useState(() => ({ pagos: huellaPagosPersonal, faltantes: huellaFaltantes }))
  const [items, setItems] = useState<ItemCierre[]>(() => itemsDelCierre(gastos))
  const [editor, setEditor] = useState<Editor | null>(null)
  const contador = useRef(0)
  const propsGasto = usePropsModalGasto()
  // El vehículo habitual del chofer: el del empleado activo que es ese usuario. Precarga «Agregar gasto».
  const { data: empleados = [] } = useEmpleadosParaElegirQuery()
  const fichaDelChofer = empleados.find(e => e.activo && e.usuario_id === transportistaId)
  const vehiculoHabitual = fichaDelChofer?.vehiculo_id ?? null
  // Ola 3 (#1730): sin ficha de empleado, lo pagado de su bolsillo no se puede cargar todavía.
  const tieneFicha = fichaDelChofer !== undefined
  const quien = {
    esAdmin: propsGasto.esAdmin,
    usuarioId: propsGasto.usuarioId ?? '',
    tieneTodasLasSucursales: propsGasto.tieneTodasLasSucursales,
  }

  const diferencia = totalCobrado - totalEntregado
  const { cantidad: cantidadGastos, total: totalGastos } = totalDelCierre(items)
  const aEntregar = efectivoAEntregar(totalEfectivo, totalGastos, totalPagosPersonal, totalFaltantesEmpleados)
  const faltaMotivo = (recontando || pideMotivo) && !motivoRecuento.trim()
  const yaConte = async (): Promise<void> => {
    if (contado === null || ilegibles.hay || contando || faltaMotivo || !onContar) return
    setContando(true)
    setErrorConteo('')
    try {
      const motivo = motivoRecuento.trim()
      const guardado = await (motivo ? onContar(contado, motivo) : onContar(contado))
      setConteo(guardado)
      setRecontando(false)
      setPideMotivo(false)
      setMotivoRecuento('')
      // Contra lo que traía la ventana al abrirse, sin los gastos en borrador.
      const alAbrir = efectivoAEntregar(totalEfectivo, totalDelCierre(itemsDelCierre(gastos)).total, totalPagosPersonal, totalFaltantesEmpleados)
      setCambioMientrasContaba(Math.abs(guardado.a_entregar - alAbrir) >= 0.005)
    } catch (e) {
      const mensaje = (e as Error).message
      setErrorConteo(mensaje)
      if (/Ya se habían contado/.test(mensaje)) setPideMotivo(true)
    } finally {
      setContando(false)
    }
  }
  const dejarComoEstaba = (): void => {
    setContado(conteo?.contado ?? null)
    setRecontando(false)
    setMotivoRecuento('')
    setErrorConteo('')
  }

  // El estado sale del número (la misma regla del server): no lo elige quien cierra.
  const diferenciaCaja = contado === null ? null : diferenciaContado(aEntregar, contado)
  const estado: 'confirmada' | 'disconformidad' =
    contado === null ? (corregirDisconformidad ? 'disconformidad' : 'confirmada')
      : estadoPorContado(aEntregar, contado, corregirDisconformidad)
  // Los gastos que nacieron de resolver la rendición se ven, pero no se editan ni se quitan sueltos:
  // lo que quedó mal se arregla con «Deshacer resolución».
  const gastosDeLaResolucion = gastosDeResolucion(faltantes)

  const itemEditado = editor?.clave ? items.find(i => i.clave === editor.clave) ?? null : null

  const guardarEnBorrador = async (payload: GuardarGastoPayload): Promise<void> => {
    if (editor?.clave) {
      setItems(prev => prev.map(i =>
        i.clave === editor.clave ? { ...i, payload, editado: i.original !== null } : i))
    } else {
      contador.current += 1
      setItems(prev => [...prev, {
        clave: `n${contador.current}`, original: null, payload, editado: false, quitado: false,
      }])
    }
  }

  const quitar = (item: ItemCierre): void => {
    // Un borrador se va de la lista; uno ya guardado queda marcado y se anula al confirmar.
    setItems(prev => item.original === null
      ? prev.filter(i => i.clave !== item.clave)
      : prev.map(i => (i.clave === item.clave ? { ...i, quitado: true } : i)))
  }

  const deshacerQuitar = (item: ItemCierre): void => {
    setItems(prev => prev.map(i => (i.clave === item.clave ? { ...i, quitado: false } : i)))
  }

  const rubroDe = (item: ItemCierre): string =>
    item.original?.rubro?.nombre
    ?? propsGasto.rubros.find(r => r.id === Number(item.payload.rubro_id))?.nombre
    ?? 'Gasto'

  const vehiculoDe = (item: ItemCierre): string | null => {
    const v = item.original?.vehiculo
      ?? propsGasto.vehiculos.find(x => x.id === Number(item.payload.vehiculo_id))
    return v ? `${v.descripcion} ${v.patente}` : null
  }

  const handleSubmit = async (): Promise<void> => {
    if (contado === null || ilegibles.hay || aEntregar < 0 || contadoVencido || oculto || recontando) return
    if (cambiaContado && !motivoContado.trim()) return
    const cambios = cambiosDelCierre(items, vistos, pagosPersonalVisto, faltantesVisto, cobrosVisto, huellas, contado)
    const correcciones = freno?.tipo === 'correcciones' ? freno.vistas : vistas
    setVistas(correcciones)
    try {
      await onConfirmar(estado, observaciones.trim() || null, {
        ...cambios,
        ...(cambiaContado ? { motivo_contado: motivoContado.trim() } : {}),
        correcciones_vistas: correcciones,
        ...(motivoIncompleta.trim() ? { motivo_incompleta: motivoIncompleta.trim() } : {}),
      })
    } catch (e) {
      setFreno(frenoDelCierre(e))
    }
  }
  const noCerrarTodavia = (): void => {
    setFreno(null)
    setMotivoIncompleta('')
    setVistas([])
  }
  const faltaDecirPorQue = freno?.tipo === 'falta' && motivoIncompleta.trim().length < 3

  return (
    <ModalBase title={corregirDisconformidad ? 'Corregir el cierre' : 'Cerrar rendición'} onClose={onClose} maxWidth="max-w-2xl">
      <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      <div className="p-4 space-y-4">
        {/* Contexto: fecha + transportista */}
        <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Rendición de <span className="font-semibold text-gray-800 dark:text-white">{transportistaNombre}</span>{' '}
            del <span className="font-semibold text-gray-800 dark:text-white">{formatFechaCorta(fecha)}</span>
          </p>
          {oculto ? (
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              Cuánto tiene que haber se ve después de contar.
            </p>
          ) : (<>
          <div className="grid grid-cols-3 gap-3 mt-3 text-sm">
            <div>
              <p className="text-xs text-gray-500">Cobrado</p>
              <p className="font-bold text-gray-800 dark:text-white">{formatPrecio(totalCobrado)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Entregado</p>
              <p className="font-bold text-gray-800 dark:text-white">{formatPrecio(totalEntregado)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Diferencia</p>
              <p className={`font-bold ${diferencia === 0 ? 'text-gray-800 dark:text-white' : diferencia < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                {formatPrecio(diferencia)}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 mt-3 text-sm border-t border-gray-200 dark:border-gray-600 pt-3">
            <div>
              <p className="text-xs text-gray-500">Entregas (cobro del día)</p>
              <p className="font-bold text-emerald-700 dark:text-emerald-400">{formatPrecio(totalEntregas)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Ctas Ctes (cobro de saldos)</p>
              <p className="font-bold text-blue-700 dark:text-blue-400">{formatPrecio(totalCtasCte)}</p>
            </div>
          </div>
          </>)}
        </div>

        {/* Efectivo */}
        {!oculto && <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3 text-sm space-y-1">
          <p className="text-xs font-medium text-gray-500">Efectivo</p>
          <div className="flex items-center justify-between">
            <span className="text-gray-600 dark:text-gray-400">Cobrado en efectivo</span>
            <span className="font-medium text-gray-800 dark:text-white">{formatPrecio(totalEfectivo)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-gray-600 dark:text-gray-400">{`Gastos pagados con esa plata (${cantidadGastos})`}</span>
            <span className="font-medium text-gray-800 dark:text-white">{`− ${formatPrecio(totalGastos)}`}</span>
          </div>
          {totalPagosPersonal > 0 && (
            <p className="text-gray-600 dark:text-gray-400">{`Pagos al personal con esta plata: ${formatPrecio(totalPagosPersonal)}`}</p>
          )}
          {totalFaltantesEmpleados > 0 && (
            <p className="text-gray-600 dark:text-gray-400">{`Faltantes a cargo de empleados: ${formatPrecio(totalFaltantesEmpleados)}`}</p>
          )}
          {/* #1699 (P1): los cobros redondeados (ya están en el efectivo cobrado). */}
          <RedondeosDeRendicion redondeos={redondeos} />
          <div className="flex items-center justify-between border-t border-gray-200 dark:border-gray-600 pt-1">
            <span className="font-semibold text-gray-800 dark:text-white">A entregar</span>
            <span className={`font-bold ${aEntregar < 0 ? 'text-red-600' : 'text-gray-800 dark:text-white'}`}>
              {formatPrecio(aEntregar)}
            </span>
          </div>
          {aEntregar < 0 && (
            <p role="alert" className="text-xs text-red-600">
              {totalFaltantesEmpleados > 0
                ? 'Los gastos, los pagos al personal y los faltantes superan el efectivo cobrado.'
                : totalPagosPersonal > 0
                  ? 'Los gastos y los pagos al personal superan el efectivo cobrado.'
                  : 'Los gastos superan el efectivo cobrado.'}
            </p>
          )}
          {aEntregar < 0 && (
            <p className="text-xs text-red-600">
              {`Así no se cierra (sobran ${formatPrecio(-aEntregar)} de gastos).`}
              {totalPagosPersonal > 0 && ' Si es por un pago al personal, revertilo en Personal y pagalo desde la oficina.'}
              {tieneFicha
                ? ' Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado» (se le devuelve con el sueldo).'
                : ' Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado»: antes hay que darlo de alta en Personal.'}
            </p>
          )}
        </div>}

        {/* Ola 3 (#1730): el efectivo contado. La diferencia y el estado salen de este número. */}
        <div>
          {corregirDisconformidad && (
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
              La rendición sigue en disconformidad: se corrigen sus gastos y el efectivo contado, y se cierra al resolverla.
            </p>
          )}
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="cierre-contado">
            Efectivo contado <span className="text-red-500">*</span>
          </label>
          <NumberInput
            id="cierre-contado"
            value={contado}
            onChange={setContado}
            commitOnChange
            motivoVacio="Poné cuánto efectivo contaste"
            disabled={contando || (conteo !== null && !recontando)}
            className="w-full sm:w-56 px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm disabled:opacity-60"
            aria-describedby="cierre-contado-ayuda"
          />
          {contarAntesDeVer && conteo !== null && conteo.contado_primero !== conteo.contado && (
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
              {`Primero se contaron ${formatPrecio(conteo.contado_primero)}.`}
            </p>
          )}
          {contarAntesDeVer && (recontando || pideMotivo) && (
            <div className="mt-2">
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="cierre-motivo-recuento">
                Por qué cambia lo contado <span className="text-red-500">*</span>
              </label>
              <input
                id="cierre-motivo-recuento"
                type="text"
                value={motivoRecuento}
                onChange={e => setMotivoRecuento(e.target.value)}
                placeholder="Ej: había dos billetes pegados"
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
              />
            </div>
          )}
          {contarAntesDeVer && errorConteo && (
            <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{errorConteo}</p>
          )}
          {contarAntesDeVer && (
            <div className="mt-2 flex flex-wrap gap-2">
              {oculto || recontando ? (
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  onClick={() => { void yaConte() }}
                  disabled={contado === null || ilegibles.hay || contando || faltaMotivo}
                  loading={contando}
                >
                  Ya conté
                </Button>
              ) : (
                <Button type="button" variant="secondary" size="md" onClick={() => setRecontando(true)} disabled={guardando}>
                  Volver a contar
                </Button>
              )}
              {recontando && (
                <Button type="button" variant="ghost" size="md" onClick={dejarComoEstaba} disabled={contando}>
                  Dejarlo como estaba
                </Button>
              )}
            </div>
          )}
          {cambioMientrasContaba && !recontando && (
            <p role="alert" className="mt-2 text-sm text-amber-700 dark:text-amber-300">
              Los cobros o los gastos de esta caja cambiaron mientras contabas. Cerrá esta ventana y volvé a abrirla para
              ver los números de ahora: lo que contaste queda guardado.
            </p>
          )}
          {contadoPrevio !== null && (
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
              {`Al cerrar se contaron ${formatPrecio(contadoPrevio)}.`}
            </p>
          )}
          {cambiaContado && (
            <div className="mt-2">
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1" htmlFor="cierre-motivo-contado">
                Motivo del cambio de lo contado <span className="text-red-500">*</span>
              </label>
              <input
                id="cierre-motivo-contado"
                type="text"
                value={motivoContado}
                onChange={e => setMotivoContado(e.target.value)}
                placeholder="Ej: se volvió a contar y estaban los $ 5.000"
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
              />
              {contadoVencido && (
                <p role="alert" className="mt-1 text-xs text-red-600">
                  {`Lo contado se corrige hasta ${DIAS_PARA_CORREGIR_CONTADO} días después del día de la rendición: el de esta ya no se puede cambiar.`}
                </p>
              )}
            </div>
          )}
          <p id="cierre-contado-ayuda" className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {oculto
              ? 'Contá la plata que te entregan, escribí cuánto hay y tocá «Ya conté». Queda guardado: cambiarlo después pide el motivo.'
              : conteo !== null ? 'Lo que contaste queda guardado. Si hay que contar de nuevo, se escribe por qué cambia.'
              : 'Contá la plata que te entregan y escribí cuánto hay. Ejemplo: a entregar $ 100.000 y contás $ 95.000: faltan $ 5.000 y queda en disconformidad.'}
          </p>
          {diferenciaCaja !== null && !ilegibles.hay && !oculto && !recontando && (
            <div
              role="status"
              className={`mt-2 flex items-start gap-2 rounded-lg p-2 text-sm ${
                estado === 'confirmada'
                  ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300'
                  : 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300'
              }`}
            >
              {estado === 'confirmada'
                ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />}
              <p>
                {diferenciaCaja === 0
                  ? 'Cuadra: no hay diferencia.'
                  : diferenciaCaja > 0
                    ? `Faltan ${formatPrecio(diferenciaCaja)} (a entregar ${formatPrecio(aEntregar)}, contado ${formatPrecio(contado ?? 0)}).`
                    : `Sobran ${formatPrecio(-diferenciaCaja)} (a entregar ${formatPrecio(aEntregar)}, contado ${formatPrecio(contado ?? 0)}).`}
                {' '}
                {corregirDisconformidad
                  ? 'Sigue en disconformidad: se cierra cuando un admin la resuelve.'
                  : estado === 'confirmada'
                    ? 'La rendición queda confirmada.'
                    : 'La rendición queda en disconformidad y la resuelve un admin.'}
              </p>
            </div>
          )}
          <AvisoCamposEnRojo className="mt-2" />
        </div>

        {/* Observaciones */}
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1 flex items-center gap-1">
            <FileText className="w-4 h-4" />
            Observaciones {!oculto && estado === 'disconformidad' && <span className="text-red-500">*</span>}
          </label>
          <textarea
            value={observaciones}
            onChange={e => setObservaciones(e.target.value)}
            rows={3}
            placeholder={!oculto && estado === 'disconformidad'
              ? 'Describí qué hay que revisar (ej: faltan $500 en efectivo, cheque rechazado…)'
              : 'Opcional: notas sobre el día…'}
            className="w-full px-3 py-2 border rounded-lg resize-none dark:bg-gray-700 dark:border-gray-600 dark:text-white text-sm"
          />
        </div>

        {/* Gastos */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Gastos pagados con la plata del día
            </span>
            <Button
              type="button"
              onClick={() => setEditor({ clave: null })}
              variant="ghost"
              size="sm"
              className="gap-1 text-xs text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              Agregar gasto
            </Button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
            Abre el mismo «Registrar gasto», con la plata fija en esta rendición. Cada gasto queda en Gastos con su rubro y su vehículo.
          </p>

          {items.length === 0 ? (
            <div className="text-center py-4 border border-dashed dark:border-gray-600 rounded-lg text-sm text-gray-400">
              Sin gastos pagados con esta plata
            </div>
          ) : (
            <ul className="space-y-2">
              {items.map(item => {
                const rubro = rubroDe(item)
                const vehiculo = vehiculoDe(item)
                const deLaResolucion = item.original !== null && gastosDeLaResolucion.has(item.original.id)
                const puedeTocar = item.original === null || (!deLaResolucion && puedeTocarGasto(item.original, quien))
                const p = item.payload
                return (
                  <li
                    key={item.clave}
                    className="flex items-start justify-between gap-2 p-2 border rounded-lg dark:border-gray-600"
                  >
                    <div className={`min-w-0 flex-1 text-sm ${item.quitado ? 'line-through text-gray-400' : 'text-gray-800 dark:text-white'}`}>
                      <p className="font-medium">{vehiculo ? `${rubro} · ${vehiculo}` : rubro}</p>
                      <p className="text-xs text-gray-500">
                        {etiquetaComprobante(p.comprobante)}
                        {p.comprobante_numero ? ` ${p.comprobante_numero}` : ''}
                        {p.litros ? ` · ${String(p.litros).replace('.', ',')} litros` : ''}
                      </p>
                      {deLaResolucion && (
                        <p className="text-xs text-blue-700 dark:text-blue-300">De la resolución de la diferencia</p>
                      )}
                      {item.quitado && (
                        <p className="text-xs text-amber-600 no-underline">Se quita al confirmar</p>
                      )}
                    </div>
                    <span className={`font-semibold text-sm ${item.quitado ? 'line-through text-gray-400' : 'text-gray-800 dark:text-white'}`}>
                      {formatPrecio(p.monto_total)}
                    </span>
                    {item.quitado ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => deshacerQuitar(item)}>
                        Deshacer
                      </Button>
                    ) : puedeTocar && (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="iconSm"
                          aria-label={`Editar gasto de ${rubro}`}
                          onClick={() => setEditor({ clave: item.clave })}
                        >
                          <Pencil className="w-4 h-4" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="iconSm"
                          aria-label={`Quitar gasto de ${rubro}`}
                          onClick={() => quitar(item)}
                          className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 dark:text-red-400"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Si lo pagó con plata propia, no va acá: se carga como gasto de «Un empleado» y se le devuelve con el sueldo.
          </p>
        </div>
      </div>

      {/* El modal del gasto va ADENTRO de este (regla de Radix): como hermano queda detrás del overlay. */}
      {editor && (
        <Suspense fallback={null}>
          <ModalGasto
            {...propsGasto}
            gasto={itemEditado?.original ?? null}
            borrador={itemEditado?.payload ?? null}
            desdeCierre={{ transportistaId, transportistaNombre, fecha }}
            {...(itemEditado ? {} : { vehiculoInicialId: vehiculoHabitual })}
            onSave={guardarEnBorrador}
            onClose={() => setEditor(null)}
          />
        </Suspense>
      )}

      </RegistroIlegiblesContext.Provider>

      {freno && (
        <div role="alert" className="border-t border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <p className="font-medium">{freno.texto}</p>
          {freno.tipo === 'falta' && (
            <>
              <label htmlFor="cierre-incompleta" className="mt-3 block font-medium">¿Por qué la cerrás igual?</label>
              <textarea
                id="cierre-incompleta"
                rows={2}
                maxLength={500}
                value={motivoIncompleta}
                onChange={e => setMotivoIncompleta(e.target.value)}
                className="mt-1 w-full resize-none rounded-lg border px-3 py-2 text-gray-900 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
              />
            </>
          )}
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800 dark:border-gray-700">
        <Button variant="ghost" size="md" onClick={freno ? noCerrarTodavia : onClose} disabled={guardando}>
          {freno ? 'No cerrar todavía' : 'Cancelar'}
        </Button>
        {!oculto && <Button
          variant={estado === 'confirmada' ? 'success' : 'danger'}
          size="md"
          onClick={handleSubmit}
          disabled={guardando || recontando || contado === null || ilegibles.hay || aEntregar < 0 || contadoVencido
            || (cambiaContado && !motivoContado.trim()) || (estado === 'disconformidad' && !observaciones.trim()) || faltaDecirPorQue}
          loading={guardando}
        >
          {freno ? 'Cerrar igual' : corregirDisconformidad ? 'Guardar la corrección' : estado === 'confirmada' ? 'Confirmar rendición' : 'Marcar disconformidad'}
        </Button>}
      </div>
    </ModalBase>
  )
})

export default ModalCerrarRendicion
