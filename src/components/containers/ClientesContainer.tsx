/**
 * ClientesContainer
 *
 * Container que carga clientes bajo demanda usando TanStack Query.
 * Maneja estado de modales y operaciones CRUD.
 */
import React, { Suspense, useState, useCallback, useMemo, useRef } from 'react'
import { Loader2 } from 'lucide-react'
import {
  useClientesOperativosQuery,
  useClienteQuery,
  useCrearClienteMutation,
  useActualizarClienteMutation,
  useEliminarClienteMutation,
  contarReferenciasDeCliente,
  verificarDuplicadoCliente,
  useProductosQuery,
  useCrearPedidoCambioEnRutaMutation,
  useClienteAdmiteAdelantoQuery,
  usePedidosParaImputarQuery,
  useUsuariosQuery,
  type RegistrarCambioInput,
} from '../../hooks/queries'
import { personasDeLaSucursal } from '../../utils/quienCobro'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { usePagos } from '../../hooks/supabase'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import { useFiltrosRecordados } from '../../hooks/useFiltrosRecordados'
import { useQueryClient } from '@tanstack/react-query'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { invalidarMora } from '../../hooks/queries/invalidacionesDeuda'
import { puedeRegistrarPagoCliente, puedeDesactivarCliente, puedeEliminarCliente } from '../../lib/permisos'
import { preventistaIdsDelAlta } from '../../utils/asignacionClienteAlAlta'
import type { ClienteDB, Pedido } from '../../types'
import { pedidosImputables } from '../../utils/imputacionCredito'
import type { ClienteSaveData } from '../modals/ModalCliente'
import { cambiaIdentidadDuplicado, SIN_DUPLICADO_RPC } from '../../utils/duplicadoCliente'
import { asignacionContraLaBase } from '../../utils/zonasPreventista'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { useRequestIdEstable } from '../../hooks/useRequestIdEstable'
import { formatCurrency, formatPrecio } from '../../utils/formatters'

// Lazy load de componentes
const VistaClientes = lazyWithReload(() => import('../vistas/VistaClientes'))
const ModalCliente = lazyWithReload(() => import('../modals/ModalCliente'))
const ModalFichaCliente = lazyWithReload(() => import('../modals/ModalFichaCliente'))
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
const ModalZonas = lazyWithReload(() => import('../modals/ModalZonas'))
const ModalRegistrarPago = lazyWithReload(() => import('../modals/ModalRegistrarPago'))
const ModalDeudoresMora = lazyWithReload(() => import('../modals/ModalDeudoresMora'))
const ModalCambioProducto = lazyWithReload(() => import('../modals/ModalCambioProducto'))

const sinInactivos = () => ({ verInactivos: false })

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

interface ConfirmConfig {
  visible: boolean
  tipo?: 'danger' | 'warning' | 'success'
  titulo?: string
  mensaje?: string
  onConfirm?: () => void
}

export default function ClientesContainer(): React.ReactElement {
  const { user, perfil, isAdmin, isPreventista, isEncargado, currentSucursalId } = useAuthData()
  const notify = useNotification()
  const queryClient = useQueryClient()
  const { registrarPago, registrarPagoFIFO, registrarPagoCombinadoFIFO, obtenerResumenCuenta } = usePagos()
  // T4 (#1710): la oficina elige «Quién cobró» en la ficha; el modal decide a quién ofrece y propone.
  const { data: usuariosTodos } = useUsuariosQuery()
  const quienesCobran = useMemo(
    () => (isAdmin || isEncargado ? personasDeLaSucursal(usuariosTodos ?? []) : undefined),
    [isAdmin, isEncargado, usuariosTodos],
  )
  const { politicas } = usePoliticasComercialesQuery()
  const rol = perfil?.rol
  const puedePago = puedeRegistrarPagoCliente(rol)
  // Preventista editando un cliente existente: solo puede tocar datos de
  // contacto/atención (razón social, dirección, teléfono, contacto, rubro,
  // horarios, notas). El resto lo gestiona admin/encargado.
  const edicionRestringida = isPreventista && !isAdmin && !isEncargado

  // "Ver inactivos": el panel es el unico lugar desde donde se reactiva un
  // cliente dado de baja, asi que tiene que poder mostrarlos a pedido.
  const ambito = { usuarioId: user?.id, sucursalId: currentSucursalId }
  const { filtros: { verInactivos }, cambiar: cambiarInactivos } =
    useFiltrosRecordados('clientes:inactivos', ambito, sinInactivos)
  const setVerInactivos = useCallback((v: boolean) => cambiarInactivos({ verInactivos: v }), [cambiarInactivos])

  // Queries
  const { data: clientes = [], isLoading, isError, refetch } = useClientesOperativosQuery({ includeInactivos: verInactivos })
  const { data: productos = [] } = useProductosQuery()
  const puedeCambio = isAdmin || isEncargado

  // Mutations
  const crearCliente = useCrearClienteMutation()
  // La clave del alta (C4b v2): el mismo formulario reintentado lleva la misma y el server no crea
  // otro cliente; otro contenido es otra alta.
  const claveAlta = useRequestIdEstable()
  const actualizarCliente = useActualizarClienteMutation()
  const eliminarCliente = useEliminarClienteMutation()
  const crearCambioEnRutaMut = useCrearPedidoCambioEnRutaMutation()

  // Estado de modales
  const [modalClienteOpen, setModalClienteOpen] = useState(false)
  const [modalFichaOpen, setModalFichaOpen] = useState(false)
  const [modalZonasOpen, setModalZonasOpen] = useState(false)
  const [modalDeudoresOpen, setModalDeudoresOpen] = useState(false)
  const [clienteFichaId, setClienteFichaId] = useState<string | null>(null)
  const [clientePago, setClientePago] = useState<ClienteDB | null>(null)
  const [saldoPendientePago, setSaldoPendientePago] = useState<number>(0)
  // COB-F-6: si el resumen de cuenta falla, el modal de pago dice "saldo no disponible"
  // en vez de mostrar un 0 inventado.
  const [saldoPagoNoDisponible, setSaldoPagoNoDisponible] = useState(false)
  // FRV-3: el resumen del cliente que se está abriendo todavía no llegó.
  const [saldoPagoCargando, setSaldoPagoCargando] = useState(false)
  const intentoPagoRef = useRef(0)
  // El modal de pago ofrece siempre «adelanto de sueldo»: sólo vale si el cliente es
  // la ficha de un empleado, y eso se consulta recién con el modal abierto.
  const { data: clienteEsEmpleado } = useClienteAdmiteAdelantoQuery(clientePago ? clientePago.id : null)
  // #1721 (decisión del dueño 28/11): el adelanto de sueldo va contra una boleta concreta, nunca
  // a cuenta. Con la ficha de un empleado el modal ofrece sus boletas pendientes para elegir.
  const { data: boletasDelEmpleado } = usePedidosParaImputarQuery(
    clientePago ? String(clientePago.id) : undefined,
    clienteEsEmpleado === true,
  )
  const boletasPago = useMemo<Pedido[]>(() => {
    if (!clientePago || clienteEsEmpleado !== true) return []
    return pedidosImputables(boletasDelEmpleado ?? []).map(p => ({
      id: p.id,
      cliente_id: clientePago.id,
      estado_pago: 'pendiente',
      total: p.total,
      monto_pagado: p.montoPagado,
      fecha: p.fecha,
      transportista_id: p.transportistaId,
    }) as unknown as Pedido)
  }, [clientePago, clienteEsEmpleado, boletasDelEmpleado])
  // Cambio/devolución como parada, desde la ficha del cliente.
  const [cambioCliente, setCambioCliente] = useState<ClienteDB | null>(null)

  // La ficha la carga `ModalFichaCliente` con su propio `useFichaCliente`. Llamarlo
  // también acá bajaba cada ficha dos veces (todos los pedidos y todos los pagos
  // del cliente, dos veces), y el resultado de esta llamada no se usaba.

  // Se resuelve por ID contra la base y no buscando en `clientes`: con
  // "Ver inactivos" apagado esa lista no trae los desactivados, y la ficha se
  // abre igual desde el panel de deudores, donde un inactivo con saldo sigue
  // figurando.
  const { data: clienteFicha } = useClienteQuery(clienteFichaId ?? '')

  // Estado de edición
  const [clienteEditando, setClienteEditando] = useState<ClienteDB | null>(null)

  // Confirm modal state
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ visible: false })

  // Cerrar todos los modales al cambiar de sucursal: useFichaCliente y
  // usePagos usan useState local (no son TanStack Queries), por lo que la
  // invalidacion global de SucursalContext no los limpia.
  useResetOnSucursalChange(() => {
    setModalClienteOpen(false)
    setModalFichaOpen(false)
    setModalZonasOpen(false)
    setModalDeudoresOpen(false)
    setCambioCliente(null)
    setClienteFichaId(null)
    setClientePago(null)
    setClienteEditando(null)
    setConfirmConfig({ visible: false })
  })

  // Handlers
  const handleNuevoCliente = useCallback(() => {
    setClienteEditando(null)
    setModalClienteOpen(true)
  }, [])

  const handleEditarCliente = useCallback((cliente: ClienteDB) => {
    setClienteEditando(cliente)
    setModalClienteOpen(true)
  }, [])

  // Borrar un cliente con pedidos NO es una operacion inocente: hasta la mig 200
  // la FK era ON DELETE SET NULL y los pedidos quedaban sin dueno en silencio.
  // Asi se perdieron 9 pedidos por $200.070 (mig 199), en cuatro borrados que
  // eran una deduplicacion legitima: lo que faltaba era que la app dijera que se
  // estaba llevando puesto. Ahora se cuenta primero y se ofrece desactivar.
  const handleEliminarCliente = useCallback(async (clienteId: string) => {
    const cliente = clientes.find(c => c.id === clienteId)
    if (!cliente) return
    const nombre = cliente.nombre_fantasia || cliente.razon_social

    let referencias: Awaited<ReturnType<typeof contarReferenciasDeCliente>>
    try {
      referencias = await contarReferenciasDeCliente(clienteId)
    } catch {
      // Sin poder contar no se pregunta: preguntar sin saber es lo que causo el problema.
      notify.error('No se pudo verificar si el cliente tiene movimientos. No se eliminó nada.')
      return
    }

    if (!referencias.bloqueanBorrado) {
      if (!puedeEliminarCliente(rol)) {
        notify.error('Solo un administrador puede eliminar clientes.')
        return
      }
      setConfirmConfig({
        visible: true, tipo: 'danger', titulo: 'Eliminar cliente',
        mensaje: `¿Eliminar "${nombre}"? No tiene pedidos ni movimientos asociados.`,
        onConfirm: async () => {
          setConfirmConfig({ visible: false })
          try {
            await eliminarCliente.mutateAsync(clienteId)
            notify.success('Cliente eliminado')
          } catch (err) {
            // deleteCliente ya traduce el 23503 a un mensaje que dice que lo traba.
            notify.error(err instanceof Error ? err.message : 'Error al eliminar cliente')
          }
        },
      })
      return
    }

    if (!puedeDesactivarCliente(rol)) {
      notify.error('No tenés permiso para desactivar clientes.')
      return
    }

    // Con movimientos la base rechaza el DELETE (FKs RESTRICT, migs 200/024/089/265).
    // Se explica por que y se ofrece la accion que si corresponde: desactivarlo.
    const detalle: string[] = []
    if (referencias.pedidos.cantidad > 0) {
      detalle.push(
        `${referencias.pedidos.cantidad} ${referencias.pedidos.cantidad === 1 ? 'pedido' : 'pedidos'} ` +
        `por ${formatCurrency(referencias.pedidos.total)}`
      )
    }
    if (referencias.cambiosProductos > 0) {
      detalle.push(`${referencias.cambiosProductos} ${referencias.cambiosProductos === 1 ? 'cambio' : 'cambios'} de producto`)
    }
    if (referencias.recorridoCambios > 0) {
      detalle.push(`${referencias.recorridoCambios} ${referencias.recorridoCambios === 1 ? 'parada' : 'paradas'} de cambio`)
    }
    if (referencias.pagos > 0) {
      detalle.push(`${referencias.pagos} ${referencias.pagos === 1 ? 'pago' : 'pagos'}`)
    }

    setConfirmConfig({
      visible: true, tipo: 'warning', titulo: 'El cliente tiene historial',
      mensaje:
        `"${nombre}" tiene ${detalle.join(' y ')}. ` +
        'No se puede eliminar sin perder eso del historial y de la cuenta corriente. ' +
        'Al confirmar se DESACTIVA: deja de aparecer en el panel y en los pedidos, ' +
        'pero sus datos siguen intactos y visibles en los reportes.',
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        try {
          await actualizarCliente.mutateAsync({ id: clienteId, data: { activo: false } })
          notify.success(`"${nombre}" quedó desactivado`)
        } catch {
          notify.error('Error al desactivar el cliente')
        }
      },
    })
  }, [clientes, eliminarCliente, actualizarCliente, notify, rol])

  // Desactivar a secas, sin pasar por "Eliminar": la baja es una decision
  // comercial (el cliente dejo de comprar), no depende de si tiene historial.
  // Por el tacho solo se llegaba con historial, y el encargado sin historial
  // chocaba con "solo un administrador puede eliminar".
  const handleDesactivarCliente = useCallback((clienteId: string) => {
    const cliente = clientes.find(c => c.id === clienteId)
    if (!cliente) return
    const nombre = cliente.nombre_fantasia || cliente.razon_social
    if (!puedeDesactivarCliente(rol)) {
      notify.error('No tenés permiso para desactivar clientes.')
      return
    }
    setConfirmConfig({
      visible: true, tipo: 'warning', titulo: 'Desactivar cliente',
      mensaje:
        `¿Desactivar "${nombre}"? Deja de aparecer en el panel y para tomarle pedidos, ` +
        'pero su historial y su cuenta corriente siguen intactos. ' +
        'Se reactiva desde "Ver clientes inactivos".',
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        try {
          await actualizarCliente.mutateAsync({ id: clienteId, data: { activo: false } })
          notify.success(`"${nombre}" quedó desactivado`)
        } catch {
          notify.error('Error al desactivar el cliente')
        }
      },
    })
  }, [clientes, actualizarCliente, notify, rol])

  // Reactivar: la contracara de desactivar. Sin esto la baja logica seria un
  // viaje de ida y el unico camino de vuelta seria crear un cliente nuevo, que
  // es exactamente lo que parte el historial en dos.
  const handleReactivarCliente = useCallback(async (clienteId: string) => {
    const cliente = clientes.find(c => c.id === clienteId)
    if (!cliente) return
    const nombre = cliente.nombre_fantasia || cliente.razon_social
    if (!puedeDesactivarCliente(rol)) {
      notify.error('No tenés permiso para reactivar clientes.')
      return
    }
    try {
      await actualizarCliente.mutateAsync({ id: clienteId, data: { activo: true } })
      notify.success(`"${nombre}" volvió a estar activo`)
    } catch {
      notify.error('Error al reactivar el cliente')
    }
  }, [clientes, actualizarCliente, notify, rol])

  const handleGuardarCambioEnRuta = useCallback(async (data: RegistrarCambioInput) => {
    try {
      await crearCambioEnRutaMut.mutateAsync(data)
      notify.success('Cambio/devolución agregado como parada del recorrido')
      setCambioCliente(null)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo crear la parada de cambio')
      throw err
    }
  }, [crearCambioEnRutaMut, notify])

  const handleVerFichaCliente = useCallback((cliente: ClienteDB) => {
    setClienteFichaId(cliente.id)
    setModalFichaOpen(true)
  }, [])

  // Abre la ficha desde el panel de deudores (la RPC devuelve cliente_id numérico).
  const handleVerFichaDesdeDeudores = useCallback((clienteId: number) => {
    setModalDeudoresOpen(false)
    setClienteFichaId(String(clienteId))
    setModalFichaOpen(true)
  }, [])

  const handleAbrirRegistrarPago = useCallback(async (cliente: ClienteDB) => {
    if (!puedePago) return
    // FRV-3: el modal abre antes de que llegue el resumen, y el saldo del estado es
    // el del cliente anterior. Se limpia al abrir, y mientras el resumen de ESTE
    // cliente no llegó el modal dice "cargando" en vez de un saldo. Una respuesta
    // que llega tarde (de otro cliente, o con el modal ya cerrado) no se aplica.
    const intento = ++intentoPagoRef.current
    setClientePago(cliente)
    setSaldoPendientePago(0)
    setSaldoPagoNoDisponible(false)
    setSaldoPagoCargando(true)
    let resumen: Awaited<ReturnType<typeof obtenerResumenCuenta>> = null
    try {
      resumen = await obtenerResumenCuenta(cliente.id)
    } catch {
      resumen = null
    }
    if (intento !== intentoPagoRef.current) return
    setSaldoPendientePago(resumen?.saldo_actual ?? 0)
    setSaldoPagoNoDisponible(resumen === null)
    setSaldoPagoCargando(false)
    setModalFichaOpen(false)
  }, [puedePago, obtenerResumenCuenta])

  const handleConfirmarPagoSimple = useCallback(async (datosPago: {
    clienteId: string
    pedidoId: string | null
    monto: number
    formaPago: string
    referencia: string
    notas: string
    fecha: string
    clientRequestId?: string
    cobradoPor?: string | null
  }) => {
    const pago = await registrarPago({
      clienteId: datosPago.clienteId,
      pedidoId: datosPago.pedidoId,
      monto: datosPago.monto,
      formaPago: datosPago.formaPago,
      referencia: datosPago.referencia,
      notas: datosPago.notas,
      fecha: datosPago.fecha,
      usuarioId: user?.id ?? '',
      clientRequestId: datosPago.clientRequestId,
      cobradoPor: datosPago.cobradoPor,
    })
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    queryClient.invalidateQueries({ queryKey: ['clientes'] })
    invalidarMora(queryClient) // 1544-b1: el cobro baja la deuda y el cliente puede salir de la lista de mora
    notify.success(pago.idempotentReplay
      ? 'Ese pago ya había entrado en tu intento anterior: no se cobró dos veces.'
      : 'Pago registrado correctamente')
    return pago
  }, [registrarPago, user?.id, queryClient, notify])

  const handleConfirmarPagoFIFO = useCallback(async (input: {
    clienteId: string
    monto: number
    formaPago: string
    fecha?: string
    referencia?: string
    notas?: string
    clientRequestId?: string
    cobradoPor?: string | null
  }) => {
    const result = await registrarPagoFIFO(input)
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    queryClient.invalidateQueries({ queryKey: ['clientes'] })
    invalidarMora(queryClient) // 1544-b1
    if (result.sobrante > 0) {
      notify.success(`Pago registrado. ${formatPrecio(result.sobrante)} quedó como saldo a favor.`)
    } else {
      notify.success('Pago registrado y aplicado a pedidos pendientes')
    }
    return result
  }, [registrarPagoFIFO, queryClient, notify])

  const handleConfirmarPagoCombinadoFIFO = useCallback(async (input: {
    clienteId: string
    metodos: { monto: number; formaPago: string }[]
    fecha?: string
    referencia?: string
    notas?: string
    clientRequestId?: string
    cobradoPor?: string | null
  }) => {
    const result = await registrarPagoCombinadoFIFO(input)
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    queryClient.invalidateQueries({ queryKey: ['clientes'] })
    invalidarMora(queryClient) // 1544-b1
    if (result.sobrante > 0) {
      notify.success(`Pago registrado. ${formatPrecio(result.sobrante)} quedó como saldo a favor.`)
    } else {
      notify.success('Pago registrado y aplicado a pedidos pendientes')
    }
    return result
  }, [registrarPagoCombinadoFIFO, queryClient, notify])

  const handleGestionarZonas = useCallback(() => {
    setModalZonasOpen(true)
  }, [])

  /**
   * El guard de duplicados, la única puerta (mig 250). Se lo pasamos al modal
   * para que la confirmación se renderice ADENTRO: como hermano acá quedaría
   * detrás del overlay de Radix y fallaría en silencio.
   *
   * Mira dónde está el cliente —dirección y distancia—, nunca cómo se llama:
   * la regla por nombre se sacó en la mig 260 porque marcaba homónimos, que en
   * un padrón de comercios de barrio son la norma.
   */
  const handleVerificarDuplicado = useCallback(async (data: ClienteSaveData) => {
    const entrada = {
      latitud: data.latitud ?? null,
      longitud: data.longitud ?? null,
      direccion: data.direccion ?? null,
    }

    // Editando y sin tocar dónde está el cliente: no hay duplicado nuevo que
    // detectar. El guard rige el alta y la mudanza, no cada edición (#684).
    if (clienteEditando && !cambiaIdentidadDuplicado(clienteEditando, entrada)) {
      return SIN_DUPLICADO_RPC
    }

    return verificarDuplicadoCliente({
      ...entrada,
      excluir_id: clienteEditando?.id ?? null,
    })
  }, [clienteEditando])

  const handleGuardarCliente = useCallback(async (data: ClienteSaveData) => {
    // Transform from camelCase (form) to snake_case (database)
    const isCreating = !clienteEditando
    // "Solo administradores" (mig 214) es el tercer estado de asignacion y es
    // EXCLUYENTE con la N-a-N: un cliente reservado no lleva preventistas. Si
    // igual mandaramos ids, el trigger trg_cliente_preventistas_no_reservado
    // rechaza el INSERT. Solo admin puede marcarlo (RLS + trigger de la base).
    const reservadoAdmin = isAdmin && (data.reservado_admin ?? false)
    // Solo admin puede editar las asignaciones desde la UI. Un preventista
    // editando un cliente NO debe tocar la tabla N-a-N (RLS lo rechazaria y
    // ademas no vio el selector). La unica excepcion: al crear, el preventista
    // se auto-asigna para que el cliente quede visible solo para el y admins.
    // La regla es una, la misma del alta rápida del pedido (FRV-2, tanda 6): `preventistaIdsDelAlta`.
    const ids: string[] | undefined = (isAdmin || isCreating)
      ? preventistaIdsDelAlta({
        isAdmin, isPreventista, userId: user?.id, baseIds: data.preventista_ids, reservadoAdmin,
      })
      : undefined

    // Preventista editando: patch acotado a los campos que puede tocar.
    // CUIT, nombre fantasía, zona, crédito, descuentos y asignaciones quedan
    // fuera para que no se sobrescriban desde esta UI.
    //
    // Los campos de texto opcionales van `|| null` y NO `|| undefined` (FRT-4):
    // `undefined` no viaja en el UPDATE, así que vaciar el teléfono, el contacto,
    // los horarios, el rubro o las notas mostraba "Cliente actualizado" y el valor
    // viejo volvía con el refetch. El alta (`createCliente`) ya coercía a null.
    if (!isCreating && edicionRestringida) {
      const patchRestringido = {
        // El usuario ya confirmó el aviso adentro del modal (ver comentario en
        // dbData más abajo); sin esto el guard de updateCliente vuelve a tirar
        // el error y el guardado queda en loop.
        duplicado_confirmado: data.duplicadoConfirmado ?? false,
        razon_social: data.razonSocial || data.nombreFantasia,
        direccion: data.direccion,
        aclaracion_direccion: data.aclaracionDireccion?.trim() || null,
        latitud: data.latitud,
        longitud: data.longitud,
        place_id: data.place_id ?? null,
        telefono: data.telefono || null,
        contacto: data.contacto || null,
        horarios_atencion: data.horarios_atencion || null,
        // dias_atencion faltaba en el patch: el selector de días de ModalCliente
        // se editaba pero nunca se persistía (el bitmask lo usa el ruteo).
        dias_atencion: data.dias_atencion ?? null,
        sin_horario_fijo: data.sin_horario_fijo,
        horario_entrega: data.horario_entrega || null,
        rubro: data.rubro || null,
        notas: data.notas || null,
        // La versión con la que se abrió la ficha (C4b v2): si otro la guardó, no se pisa.
        updated_at_esperado: clienteEditando!.updated_at ?? null,
      }
      try {
        await actualizarCliente.mutateAsync({ id: clienteEditando!.id, data: patchRestringido })
        notify.success('Cliente actualizado')
        setModalClienteOpen(false)
        setClienteEditando(null)
      } catch (error) {
        notify.error((error as Error).message || 'Error al guardar cliente')
        throw error
      }
      return
    }

    const dbData = {
      // El usuario ya confirmó el aviso adentro del modal. `createCliente`
      // vuelve a llamar al guard como última línea de defensa y sin esto un
      // aviso confirmado lo frenaría igual.
      duplicado_confirmado: data.duplicadoConfirmado ?? false,
      razon_social: data.razonSocial || data.nombreFantasia,
      nombre_fantasia: data.nombreFantasia,
      direccion: data.direccion,
      aclaracion_direccion: data.aclaracionDireccion?.trim() || null,
      // `|| null` por lo mismo que en el patch de arriba: vaciar el campo tiene que viajar.
      telefono: data.telefono || null,
      cuit: data.cuit || null,
      // La coerción '' → null para zona_id vive en useClientesQuery (createCliente y
      // updateCliente). Acá solo pasamos el valor del form sin transform.
      zona_id: data.zona_id,
      latitud: data.latitud,
      longitud: data.longitud,
      place_id: data.place_id ?? null,
      contacto: data.contacto || null,
      horarios_atencion: data.horarios_atencion || null,
      dias_atencion: data.dias_atencion ?? null,
      sin_horario_fijo: data.sin_horario_fijo,
      horario_entrega: data.horario_entrega || null,
      rubro: data.rubro || null,
      notas: data.notas || null,
      ...(ids !== undefined ? { preventista_ids: ids } : {}),
      // Lo que tenía al abrir la ficha: se guarda sólo lo que el usuario cambió,
      // así una ficha abierta no deshace el link de zona que hizo otro (#1316).
      // Salvo que el guardado mueva la asignación en la base: cambiar la zona o
      // liberar un reservado disparan el trigger de la zona en el UPDATE, y ahí
      // la lista del formulario (que el modal ya recalculó con el dueño, o que el
      // admin eligió) reemplaza lo que haya. Liberar sin elegir a nadie deja al
      // dueño de la zona.
      ...(ids !== undefined && clienteEditando && !asignacionContraLaBase(clienteEditando, data.zona_id, reservadoAdmin, ids)
        ? { preventista_ids_previos: clienteEditando.preventista_ids ?? [] }
        : {}),
      // Descuentos por categoría: solo admin puede escribirlos (RLS de
      // cliente_descuentos_categoria exige es_admin()). Para no-admin omitimos
      // la clave para que replaceCategoriaDiscounts ni se ejecute.
      ...(isAdmin ? {
        // Crédito del cliente (#1156): descuento, límite y días sólo los edita el
        // admin (trg_clientes_saldo_y_credito_solo_admin). Para no-admin la clave
        // no viaja: así un cliente cacheado con valores viejos no pisa lo que el
        // admin cambió ni da 42501, y el alta toma los defaults de createCliente.
        limite_credito: data.limiteCredito,
        dias_credito: data.diasCredito,
        descuento_porcentaje: data.descuentoPorcentaje,
        // Visibilidad (mig 214): solo admin la administra. El allow-list de la
        // mig 080 se lo bloquea al preventista y trg_clientes_reservado_solo_admin
        // al encargado, pero igual no mandamos la clave si no es admin.
        reservado_admin: reservadoAdmin,
        // FC/ZZ/VB por defecto de pedidos (mig 116): solo admin lo edita (el guard
        // trigger de clientes lo bloquea para preventistas de todas formas). 'VB'
        // (cliente de consumo interno) además lo exige el trigger clientes_vb_solo_admin:
        // un no-admin que lo mandara recibiría 42501, por eso la clave no viaja sin admin.
        tipo_factura_default: data.tipoFacturaDefault ?? 'ZZ',
        // Sin compra mínima / sin cargo de envío (#1656, D4a): sólo las cambia el admin
        // (trg_clientes_excepciones_solo_admin rechaza a otro rol), así que la clave no
        // viaja sin admin.
        sin_compra_minima: data.sinCompraMinima ?? false,
        sin_cargo_envio: data.sinCargoEnvio ?? false,
        descuentos_categoria: data.descuentosPorCategoria
          .filter(d => d.categoria && d.categoria.trim() !== '')
          .map(d => ({ categoria: d.categoria.trim(), descuento_porcentaje: d.porcentaje })),
      } : {})
    }

    try {
      if (clienteEditando) {
        // La versión con la que se abrió la ficha (C4b v2): si otro la guardó, no se pisa.
        await actualizarCliente.mutateAsync({
          id: clienteEditando.id,
          data: { ...dbData, updated_at_esperado: clienteEditando.updated_at ?? null },
        })
        notify.success('Cliente actualizado')
      } else {
        const huella = JSON.stringify(dbData)
        await crearCliente.mutateAsync({ ...dbData, clave: claveAlta(huella) })
        claveAlta.olvidar([huella])
        notify.success('Cliente creado')
      }
      setModalClienteOpen(false)
      setClienteEditando(null)
    } catch (error) {
      notify.error((error as Error).message || 'Error al guardar cliente')
      throw error
    }
  }, [clienteEditando, actualizarCliente, crearCliente, notify, isAdmin, isPreventista, edicionRestringida, user, claveAlta])

  return (
    <>
      <Suspense fallback={<LoadingState />}>
        <VistaClientes
          clientes={clientes}
          loading={isLoading}
          error={isError}
          onRetry={refetch}
          isAdmin={isAdmin}
          isPreventista={isPreventista}
          isEncargado={isEncargado}
          onNuevoCliente={handleNuevoCliente}
          onEditarCliente={handleEditarCliente}
          onEliminarCliente={handleEliminarCliente}
          onDesactivarCliente={handleDesactivarCliente}
          onReactivarCliente={handleReactivarCliente}
          verInactivos={verInactivos}
          onVerInactivosChange={setVerInactivos}
          puedeDesactivar={puedeDesactivarCliente(rol)}
          onVerFichaCliente={handleVerFichaCliente}
          onGestionarZonas={isAdmin ? handleGestionarZonas : undefined}
          onVerDeudores={(isAdmin || isEncargado) ? () => setModalDeudoresOpen(true) : undefined}
          ambito={ambito}
        />
      </Suspense>

      {/* Modal Cliente */}
      {modalClienteOpen && (
        <Suspense fallback={null}>
          <ModalCliente
            cliente={clienteEditando}
            onSave={handleGuardarCliente}
            onVerificarDuplicado={handleVerificarDuplicado}
            onClose={() => {
              setModalClienteOpen(false)
              setClienteEditando(null)
            }}
            guardando={crearCliente.isPending || actualizarCliente.isPending}
            isAdmin={isAdmin}
            edicionRestringida={edicionRestringida && !!clienteEditando}
          />
        </Suspense>
      )}

      {/* Modal Deudores en mora */}
      {modalDeudoresOpen && (
        <Suspense fallback={null}>
          <ModalDeudoresMora
            onClose={() => setModalDeudoresOpen(false)}
            onVerFicha={handleVerFichaDesdeDeudores}
          />
        </Suspense>
      )}

      {/* Modal Ficha Cliente */}
      {modalFichaOpen && clienteFichaId && (
        <Suspense fallback={null}>
          <ModalFichaCliente
            cliente={clienteFicha ?? clientes.find(c => c.id === clienteFichaId) ?? null}
            onClose={() => {
              setModalFichaOpen(false)
              setClienteFichaId(null)
            }}
            onRegistrarPago={puedePago ? handleAbrirRegistrarPago : undefined}
            onCambioEnRuta={puedeCambio ? (cliente) => setCambioCliente(cliente) : undefined}
          />
        </Suspense>
      )}

      {/* Modal Cambio/Devolución como parada (cliente fijo desde su ficha) */}
      {cambioCliente && (
        <Suspense fallback={null}>
          <ModalCambioProducto
            clientes={clientes}
            productos={productos}
            modo="enRuta"
            clienteFijo={cambioCliente}
            onSave={async (data) => { await handleGuardarCambioEnRuta(data as RegistrarCambioInput) }}
            onClose={() => setCambioCliente(null)}
          />
        </Suspense>
      )}

      {/* Modal Registrar Pago — flujo desde ficha de cliente con imputacion FIFO */}
      {clientePago && (
        <Suspense fallback={null}>
          <ModalRegistrarPago
            cliente={clientePago}
            saldoPendiente={saldoPendientePago}
            saldoNoDisponible={saldoPagoNoDisponible}
            saldoCargando={saldoPagoCargando}
            pedidos={boletasPago}
            onClose={() => {
              // Una respuesta pendiente de este modal ya no tiene a quién abrirle nada.
              intentoPagoRef.current++
              setSaldoPagoCargando(false)
              setClientePago(null)
            }}
            onConfirmar={handleConfirmarPagoSimple as any}
            onConfirmarFIFO={handleConfirmarPagoFIFO}
            onConfirmarCombinadoFIFO={handleConfirmarPagoCombinadoFIFO}
            permitirAdelantoSueldo
            isAdmin={isAdmin}
            diasAtrasCobro={isEncargado ? politicas.diasAtrasCobroEncargado : 0}
            clienteEsEmpleado={clienteEsEmpleado ?? null}
            quienesCobran={quienesCobran}
            yoId={user?.id ?? null}
          />
        </Suspense>
      )}

      {/* Modal Zonas (admin) */}
      {modalZonasOpen && (
        <Suspense fallback={null}>
          <ModalZonas onClose={() => setModalZonasOpen(false)} />
        </Suspense>
      )}

      {/* Modal Confirmación */}
      {confirmConfig.visible && (
        <Suspense fallback={null}>
          <ModalConfirmacion
            config={{
              visible: true,
              tipo: confirmConfig.tipo || 'warning',
              titulo: confirmConfig.titulo || '',
              mensaje: confirmConfig.mensaje || '',
              onConfirm: confirmConfig.onConfirm || (() => {}),
            }}
            onClose={() => setConfirmConfig({ visible: false })}
          />
        </Suspense>
      )}
    </>
  )
}
