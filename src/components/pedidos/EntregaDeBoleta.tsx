/**
 * «Marcar Entregado» de una boleta, de principio a fin: la confirmación con fecha, quién la
 * repartió o el cobro, según la boleta. Lo usan Pedidos y el aviso de la ruta que quedó abierta
 * (también desde Recorridos), para que haya un solo camino. Se monta al empezar y `onCerrar` lo
 * desmonta; cambiar de boleta lo monta de nuevo (`key`).
 */
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  useCambiarEstadoMutation,
  useCompletarCambioParadaMutation,
  useTransportistasQuery,
  useUsuariosQuery,
} from '../../hooks/queries'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { usePagos } from '../../hooks/supabase/usePagos'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useTrabajoEnCurso } from '../../hooks/useTrabajoEnCurso'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import { campoFechaDeEntrega } from '../../utils/fechaEntrega'
import { fechaLocalISO } from '../../utils/formatters'
import { datosDeEntrega, necesitaElegirChofer, type EleccionChofer } from '../../utils/choferDeEntrega'
import { cobradorDeLaEntrega, personasDeLaSucursal } from '../../utils/quienCobro'
import { cobrarRecordandoSinConfirmar } from '../../utils/requestIdPersistente'
import { avisoEntregaConPagoFallido, COBRO_YA_HABIA_ENTRADO } from '../../utils/avisoEntregaConPagoFallido'
import { esPedidoDeBaja } from '../../utils/pedidoDeBaja'
import { lazyWithReload } from '../../utils/lazyWithReload'
import type { PedidoDB, PagoDBWithUsuario } from '../../types'
import AvisoRendicionCerrada from '../rendiciones/AvisoRendicionCerrada'
import type { PagoPedidoPayload, EntregaSinPagoPayload } from '../modals/ModalPagoPedido'

const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
const ModalPagoPedido = lazyWithReload(() => import('../modals/ModalPagoPedido'))
const ModalQuienRepartio = lazyWithReload(() => import('../modals/ModalQuienRepartio'))

export interface EntregaDeBoletaProps {
  pedido: PedidoDB
  /** La fecha que se propone (la de la ruta que quedó abierta); sin ella, hoy. */
  fechaInicial?: string
  /** La entrega terminó o se canceló. */
  onCerrar: () => void
}

/**
 * - `cambio`: parada de cambio/devolución, sin cobro.
 * - `confirmar`: ya pagada, sólo la fecha.
 * - `chofer`: sin chofer y sin cobro de por medio: la confirmación lo pregunta (#1204).
 * - `cobro`: con saldo, en la ventana de pago en modo entrega (ahí pide el chofer si falta).
 */
type Paso = 'cambio' | 'confirmar' | 'chofer' | 'cobro'

function pasoDe(pedido: PedidoDB): Paso {
  const sinCobro = pedido.canal === 'cambio' || pedido.estado_pago === 'pagado'
  if (!sinCobro) return 'cobro'
  if (necesitaElegirChofer(pedido)) return 'chofer'
  return pedido.canal === 'cambio' ? 'cambio' : 'confirmar'
}

export default function EntregaDeBoleta({ pedido, fechaInicial, onCerrar }: EntregaDeBoletaProps): React.ReactElement {
  const { user, isAdmin, isEncargado } = useAuthData()
  const notify = useNotification()
  const queryClient = useQueryClient()
  const { politicas } = usePoliticasComercialesQuery()
  const cambiarEstado = useCambiarEstadoMutation()
  const completarCambioParadaMut = useCompletarCambioParadaMutation()
  const { data: transportistas = [] } = useTransportistasQuery()
  const { data: usuariosTodos = [] } = useUsuariosQuery()
  const { registrarPagosBatch, fetchPagosPedido } = usePagos()
  // T4 (#1710): las personas para «Quién cobró», cuando carga la oficina.
  const quienesCobran = isAdmin || isEncargado ? personasDeLaSucursal(usuariosTodos) : undefined

  const [paso] = useState<Paso>(() => pasoDe(pedido))
  const [guardando, setGuardando] = useState(false)
  useTrabajoEnCurso(guardando, 'alta o cobro en curso')

  // 01-1: sólo escribe la última consulta. La que llega tarde se descarta entera.
  const [pagosPrevios, setPagosPrevios] = useState<PagoDBWithUsuario[]>([])
  const [loadingPagosPrevios, setLoadingPagosPrevios] = useState(paso === 'cobro')
  const [pagosPreviosFallaron, setPagosPreviosFallaron] = useState(false)
  const consultaRef = useRef(0)
  const cargarPagosPrevios = useCallback(async () => {
    const mia = ++consultaRef.current
    setLoadingPagosPrevios(true)
    try {
      const previos = await fetchPagosPedido(String(pedido.id))
      if (mia !== consultaRef.current) return
      setPagosPreviosFallaron(previos === null)
      if (previos !== null) setPagosPrevios(previos)
    } finally {
      if (mia === consultaRef.current) setLoadingPagosPrevios(false)
    }
  }, [fetchPagosPedido, pedido.id])
  useEffect(() => {
    if (paso === 'cobro') void cargarPagosPrevios()
    // Una vez al abrir: `fetchPagosPedido` cambia de identidad en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Hoy es el de cuando se abrió: recalculado al pintar, pasada la medianoche pisaba la fecha elegida.
  const [hoy] = useState(fechaLocalISO)
  const campoFecha = () => {
    const campo = campoFechaDeEntrega({ esAdmin: isAdmin, diasAtras: politicas.diasAtrasFechaPedido, hoy })
    return { ...campo, valorInicial: fechaInicial ?? campo.valorInicial, onChange: setFechaEntrega }
  }
  // #1853: sin cobro de por medio, con la rendición del chofer de ese día controlada el server rechaza la
  // entrega: se dice antes. Con cobro lo mira la ventana de pago, y sin chofer, la que lo pregunta.
  const [fechaEntrega, setFechaEntrega] = useState(fechaInicial ?? hoy)
  const chofer = pedido.transportista_id ?? null
  const sinCobro = paso === 'confirmar' || paso === 'cambio'
  const { controladaEseDia: frenada } = useCajaDelCobro(chofer ?? undefined, user?.id, fechaEntrega, sinCobro)
  const bloqueo = frenada && (
    <AvisoRendicionCerrada
      de={chofer === user?.id ? null : transportistas.find(t => t.id === chofer)?.nombre || 'quien repartió'}
      esAdmin={isAdmin}
      entregas={{ cuantas: 1, fecha: fechaEntrega, controlada: true, otraFecha: true }}
    />
  )

  // Parada de cambio/devolución (canal='cambio'): al completarla se ajusta el stock y se marca el
  // pedido entregado en UNA llamada (completar_cambio_de_parada, idempotente; #1677). No hay cobro
  // (total 0). #1343: la RPC recibe el chofer y el día de la entrega y no aplica nada si esa
  // rendición ya fue controlada.
  const confirmarCambio = async (fechaEntrega?: string): Promise<void> => {
    try {
      await completarCambioParadaMut.mutateAsync({
        pedidoId: String(pedido.id),
        transportistaId: pedido.transportista_id ?? null,
        fecha: fechaEntrega || fechaLocalISO(),
      })
      notify.success('Cambio/devolución completado')
    } catch (e) { notify.error((e as Error).message) }
    onCerrar()
  }

  const confirmarEntrega = async (fechaEntrega?: string): Promise<void> => {
    try {
      await cambiarEstado.mutateAsync({ pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega })
      notify.success('Pedido entregado')
    } catch (e) { notify.error((e as Error).message) }
    onCerrar()
  }

  const confirmarConChofer = async (eleccion: EleccionChofer, fechaEntrega: string): Promise<void> => {
    try {
      if (pedido.canal === 'cambio') {
        // El cambio y la entrega van juntos (#1677): si la entrega no entra, el stock no se mueve.
        await completarCambioParadaMut.mutateAsync({
          pedidoId: String(pedido.id),
          transportistaId: eleccion.tipo === 'chofer' ? eleccion.transportistaId : null,
          retiroDeposito: eleccion.tipo === 'retiro',
          fecha: fechaEntrega,
        })
      } else {
        await cambiarEstado.mutateAsync({
          pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega, ...datosDeEntrega(eleccion),
        })
      }
      onCerrar()
      notify.success(pedido.canal === 'cambio' ? 'Cambio/devolución completado' : 'Pedido entregado')
    } catch (e) { notify.error((e as Error).message) }
  }

  // «Entregar sin pago» → solo cambia estado.
  const entregarSinPago = async ({ fechaEntrega, eleccionChofer }: EntregaSinPagoPayload): Promise<void> => {
    setGuardando(true)
    try {
      await cambiarEstado.mutateAsync({
        pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega, ...datosDeEntrega(eleccionChofer),
      })
      // La lista la recarga el onSettled de useCambiarEstadoMutation, que corre
      // antes de que resuelva mutateAsync: invalidarla otra vez acá cancelaba
      // ese refetch y lo volvía a empezar.
      onCerrar()
      notify.success('Pedido entregado sin pago registrado')
    } catch (e) { notify.error((e as Error).message) }
    setGuardando(false)
  }

  // «Entregar y registrar pago» → cambia estado y registra pagos. Orden: primero entrega (mas
  // critica), luego pagos. Si falla algun pago, queda entregado y el usuario puede usar
  // "Registrar Pago" desde el dropdown.
  const entregarConPago = async (payload: PagoPedidoPayload): Promise<void> => {
    // Después del cobro, no antes: el `onSettled` de `cambiarEstado` ya invalidó el recorrido con el
    // pago todavía sin entrar, y el saldo del cliente nunca se refrescaba (lente B10, H5).
    const invalidarTrasEntregaConPago = () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['clientes'] }),
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] }),
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] }),
    ])
    setGuardando(true)
    try {
      // La entrega lleva su propia fecha (la que eligió quien entrega); sin ella, la del cobro.
      await cambiarEstado.mutateAsync({
        pedidoId: pedido.id,
        nuevoEstado: 'entregado',
        fechaEntrega: payload.fechaEntrega ?? payload.fechaPago,
        ...datosDeEntrega(payload.eleccionChofer),
      })
      let cobroRepetido = false
      try {
        // Si falla, el modal se cierra igual: el cobro queda guardado con su
        // clave y el "menú de pago" lo vuelve a proponer con ella (#1410).
        // T4 (#1710): la oficina carga la entrega a nombre del chofer: el cobro es suyo (el admin
        // puede elegir otro). Un retiro en depósito es de quien lo carga. Quien no es de la oficina
        // (el chofer en su pedido) cobra a su nombre. Se recuerda con el cobro sin confirmar.
        const cobradoPor = (isAdmin || isEncargado)
          ? cobradorDeLaEntrega(payload.cobradoPor, payload.eleccionChofer, pedido.transportista_id)
          : null
        const cobro = await cobrarRecordandoSinConfirmar({ ...payload, cobradoPor }, () => registrarPagosBatch({
          clienteId: payload.clienteId,
          pedidoId: payload.pedidoId,
          fecha: payload.fechaPago,
          observaciones: payload.observaciones || null,
          pagos: payload.pagos,
          usuarioId: user?.id ?? null,
          clientRequestIds: payload.clientRequestIds,
          cobradoPor,
        }))
        cobroRepetido = cobro.idempotentReplay
      } catch (pagoErr) {
        notify.error(avisoEntregaConPagoFallido(pedido.id, (pagoErr as Error).message), { persist: true })
        queryClient.invalidateQueries({ queryKey: ['pedidos'] })
        void invalidarTrasEntregaConPago()
        onCerrar()
        return
      }
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      void invalidarTrasEntregaConPago()
      onCerrar()
      notify.success(cobroRepetido ? `Pedido entregado. ${COBRO_YA_HABIA_ENTRADO}` : 'Pedido entregado y pago registrado')
    } catch (e) {
      notify.error((e as Error).message)
      throw e
    } finally {
      setGuardando(false)
    }
  }

  return (
    <Suspense fallback={null}>
      {(paso === 'confirmar' || paso === 'cambio') && (
        <ModalConfirmacion
          config={paso === 'cambio'
            ? {
              visible: true, tipo: 'success', titulo: 'Confirmar cambio/devolución',
              mensaje: `¿Confirmar el cambio/devolución del pedido #${pedido.id}? Se ajustará el stock.`,
              campoFecha: campoFecha(),
              bloqueo,
              onConfirm: fecha => { void confirmarCambio(fecha) },
            }
            : {
              visible: true, tipo: 'success', titulo: 'Confirmar entrega',
              mensaje: `¿Confirmar entrega del pedido #${pedido.id}?`,
              // La fecha es editable porque lo habitual es marcar hoy las entregas de
              // ayer: con la fecha fija en hoy, la rendición del día del reparto
              // quedaba vacía y la del día que se cargó, inflada.
              campoFecha: campoFecha(),
              bloqueo,
              onConfirm: fecha => { void confirmarEntrega(fecha) },
            }}
          onClose={onCerrar}
        />
      )}
      {/* #1204: confirmar la entrega de un pedido sin chofer que no pasa por el cobro */}
      {paso === 'chofer' && (
        <ModalQuienRepartio
          pedido={pedido}
          transportistas={transportistas}
          permitirRetiro={isAdmin || isEncargado}
          onConfirm={(eleccion, fecha) => { void confirmarConChofer(eleccion, fecha) }}
          onClose={onCerrar}
          esAdmin={isAdmin}
          diasAtrasFechaEntrega={politicas.diasAtrasFechaPedido}
          fechaInicial={fechaInicial}
          yoId={user?.id ?? null}
        />
      )}
      {/* Con saldo: un solo botón, y «Cuenta corriente (sin cobrar)». Sin chofer, lo pide ahí (#1204). */}
      {paso === 'cobro' && (
        <ModalPagoPedido
          pedido={pedido}
          pagosPrevios={pagosPrevios}
          loadingPagosPrevios={loadingPagosPrevios}
          pagosPreviosFallaron={pagosPreviosFallaron}
          onReintentarPagosPrevios={() => { void cargarPagosPrevios() }}
          onConfirmar={entregarConPago}
          soloAnulacion={esPedidoDeBaja(pedido.estado)}
          isAdmin={isAdmin}
          diasAtrasCobro={isEncargado ? politicas.diasAtrasCobroEncargado : 0}
          diasAtrasFechaEntrega={politicas.diasAtrasFechaPedido}
          fechaEntregaInicial={fechaInicial}
          modoEntregaTransportista
          onEntregarSinPago={entregarSinPago}
          pedirChofer={necesitaElegirChofer(pedido)}
          transportistas={transportistas}
          permitirRetiro={isAdmin || isEncargado}
          quienesCobran={quienesCobran}
          yoId={user?.id ?? null}
          // Cerrarla a mitad de camino bajaba la marca de cobro en curso entre la entrega y el cobro.
          onClose={() => { if (!guardando) onCerrar() }}
          guardando={guardando}
        />
      )}
    </Suspense>
  )
}
