/**
 * ModalPagoPedido — registrar/anular pagos asociados a un pedido especifico.
 *
 * Reemplaza la seccion de pago que vivia dentro de ModalEditarPedido. Soporta
 * dos modos de invocacion:
 *  - Estandar: admin/encargado lo abre desde el dropdown "Registrar Pago".
 *  - `modoEntregaTransportista`: se abre al marcar como entregado. Con saldo,
 *    dos botones: "Entregar a cuenta corriente" (no registra pago, queda
 *    saldo) y "Entregar y registrar pago". Sin saldo, "Confirmar entrega".
 *    Si el pedido no tiene chofer, pregunta quién lo repartió (#1204).
 *
 * Persistencia: cada forma de pago se guarda como una row separada en `pagos`
 * (mejor para reportes que el formato `[Pago combinado: ...]` en notas). El
 * trigger SQL `actualizar_estado_pago_pedido` recalcula `pedidos.estado_pago`
 * y `pedidos.monto_pagado` automaticamente.
 *
 * Sobrepago bloqueado en frontend (totalIngresado > saldoPendiente). Anulacion
 * de pagos previos solo si el caller pasa `onAnularPago` (solo admin). Un pago que es
 * saldo a favor del cliente aplicado a la boleta (`esSaldoAFavorAplicado`) NO se anula:
 * no se borra, se quita de la boleta y vuelve a ser crédito suelto del cliente. Eso es
 * `onQuitarDeBoleta` (solo admin, COB-2, mig 479); sin él, ese pago no ofrece botón.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, DollarSign, Plus, Trash2, AlertCircle, X } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import NumberInput from '../ui/NumberInput'
import MontoLeido from '../ui/MontoLeido'
import { formatPrecio, fechaLocalISO, formatDate, formatDateTime, getFormaPagoLabel } from '../../utils/formatters'
import { parsePrecio } from '../../utils/calculations'
import AvisoRendicionCerrada from '../rendiciones/AvisoRendicionCerrada'
import QuienCobroEnSuCaja from '../rendiciones/QuienCobroEnSuCaja'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import { eligeFechaCobro, errorDeFechaCobro, rangoFechaCobro } from '../../utils/fechaCobro'
import { errorDeCajaCerrada, cobradorDeLaEntrega, motivoCajaCerrada, quienCobroDe, type PersonaQueCobra, type QuienCobro } from '../../utils/quienCobro'
import { esSaldoAFavorAplicado, notaCreditoAplicada, saldoAFavorAplicado, textoNotaCreditoAplicada, textoSaldoAFavorAplicado } from '../../utils/saldoAFavor'
import { FORMAS_PAGO_SELECCIONABLES, esFormaPagoNoDineraria } from '../../constants/formasPago'
import { useFechaMinimaPago, useFechasMinimasPorCobrador } from '../../hooks/queries/useUltimaFechaCajaCerradaQuery'
import { errorDeFechaEntrega, rangoFechaEntrega, diasAtrasFechaEntrega as diasDeLaEntrega } from '../../utils/fechaEntrega'
import {
  huellaCobroPedido,
  cobroPudoHaberEntrado,
  leerCobroSinConfirmar,
  borrarCobroSinConfirmar,
  estadoCobroSinConfirmar,
} from '../../utils/requestIdPersistente'
import { useRequestIdPersistente } from '../../hooks/useRequestIdPersistente'
import CampoQuienRepartio from './CampoQuienRepartio'
// La confirmación va DENTRO del ModalBase (regla de CLAUDE.md): como hermano en el container
// quedaría detrás del overlay de Radix y fallaría en silencio.
import ModalConfirmacion, { type ModalConfirmacionConfig } from './ModalConfirmacion'
import type { EleccionChofer } from '../../utils/choferDeEntrega'
import type { PedidoDB, PagoDBWithUsuario, PerfilDB } from '../../types'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { useClavesDeRenglones } from '../../hooks/useClavesDeRenglones'

export interface PagoPedidoPayload {
  pedidoId: string
  clienteId: string
  fechaPago: string
  /**
   * Sólo en modo entrega: el día en que se entregó, que no es el del cobro (un chofer que no es
   * admin cobra con la fecha de hoy aunque la entrega sea de hace unos días). Sin él, la del pago.
   */
  fechaEntrega?: string
  observaciones?: string
  pagos: Array<{ formaPago: string; monto: number }>
  /**
   * UUID de idempotencia por línea de `pagos`, alineado por posición (mig 167).
   * Estable mientras no cambien los montos/formas: un reintento tras un error
   * de red no duplica el cobro.
   */
  clientRequestIds?: string[]
  /** Sólo en modo entrega, si el pedido no tenía chofer (#1204). */
  eleccionChofer?: EleccionChofer
  /**
   * Lo pagado de la boleta al intentar el cobro. Si el cobro queda sin
   * confirmar, con esto se sabe al reabrir si entró o si la boleta se movió.
   */
  pagadoAntes: number
  /**
   * T4 (#1710): quién cobró, si carga la oficina (`null` = quien carga). Sin el campo, el container
   * decide: en modo entrega, el chofer; si no, quien carga.
   */
  cobradoPor?: string | null
}

/** Entregar sin registrar pago: fecha de la entrega y, si faltaba, el chofer. */
export interface EntregaSinPagoPayload {
  fechaEntrega: string
  eleccionChofer?: EleccionChofer
}

export interface ModalPagoPedidoProps {
  pedido: PedidoDB
  pagosPrevios: PagoDBWithUsuario[]
  loadingPagosPrevios?: boolean
  /**
   * No se pudieron cargar los pagos previos (#1410). Sin ellos no se sabe cuánto
   * falta ni si un cobro sin confirmar entró: no se deja cobrar hasta que carguen.
   */
  pagosPreviosFallaron?: boolean
  /** Vuelve a pedir los pagos previos. */
  onReintentarPagosPrevios?: () => void
  onConfirmar: (payload: PagoPedidoPayload) => Promise<void>
  /** Si esta presente, se permite anular pagos previos (admin/encargado). */
  onAnularPago?: (pagoId: string) => Promise<void>
  /**
   * Si esta presente (solo admin), se puede quitar de la boleta un pago que es saldo a favor
   * aplicado: vuelve a ser crédito suelto del cliente, sin mover la caja (COB-2, mig 479).
   * Ese pago no se anula con `onAnularPago`: el server rechaza el DELETE.
   */
  onQuitarDeBoleta?: (pagoId: string) => Promise<void>
  /**
   * Si esta presente, se permite editar la forma de pago de pagos previos
   * (admin/encargado). El backend bloquea la edicion si la rendicion del
   * dia del pago esta cerrada.
   */
  onEditarFormaPago?: (pagoId: string, nuevaForma: string) => Promise<void>
  /**
   * Solo ver y anular pagos previos, sin poder registrar uno nuevo.
   * Es el caso del pedido CANCELADO: cobrarlo no corresponde, pero si tenia
   * pagos hay que poder verlos y anularlos. Antes ese pedido no ofrecia ninguna
   * accion de pago, asi que el unico camino era SQL.
   */
  soloAnulacion?: boolean
  /**
   * Sólo un admin carga un cobro con otra fecha que hoy: el server rechaza lo demás
   * (#1246, FRV-2 #1598). Quien no lo es ve la fecha de hoy y no puede cambiarla.
   * Sin este prop se asume que no es admin.
   */
  isAdmin?: boolean
  /** Hasta cuántos días atrás cobra el encargado (`fechaCobro.ts`). Sin él, sólo hoy. */
  diasAtrasCobro?: number
  /**
   * `politicas_comerciales.dias_atras_fecha_pedido` de la sucursal: hasta cuántos días
   * atrás quien no es admin puede fechar una entrega sin cobro (`fechaEntrega.ts`, L6 #1603).
   */
  diasAtrasFechaEntrega?: number | null
  /**
   * Modo entrega: la fecha que se propone en vez de hoy (la de la ruta que quedó abierta). No se
   * acota al rango del rol: si queda afuera, se dice en rojo y no se guarda.
   */
  fechaEntregaInicial?: string
  /** Activa el flujo "Entregar sin pago / Entregar y registrar pago". */
  modoEntregaTransportista?: boolean
  /** Solo aplica con modoEntregaTransportista. */
  onEntregarSinPago?: (payload: EntregaSinPagoPayload) => Promise<void>
  /**
   * Modo entrega con un pedido sin chofer (#1204): pide quién lo repartió en
   * la misma pantalla. El server rechaza la entrega sin chofer ni retiro.
   */
  pedirChofer?: boolean
  transportistas?: PerfilDB[]
  /** "Retiró en depósito": sólo admin y encargado. */
  permitirRetiro?: boolean
  /**
   * Las personas de la sucursal, para «Quién cobró» (admin y encargado): de qué caja es el cobro. Se
   * propone al chofer de la boleta, o al que la entrega; sin chofer, «Yo» (`quienCobroDe`).
   */
  quienesCobran?: PersonaQueCobra[]
  /** El id de quien carga (para no repetirlo en «Quién cobró»). */
  yoId?: string | null
  /**
   * El cliente de la boleta es la ficha de un empleado y quien cobra es admin o encargado: el cobro
   * ofrece «Adelanto de sueldo» (#1721, como el cobro desde la ficha del cliente). Lo cobra
   * `registrar_pagos_pedido`, que vuelve a mirar el rol y el empleado.
   */
  admiteAdelantoSueldo?: boolean
  onClose: () => void
  guardando: boolean
}

interface LineaPago {
  formaPago: string
  monto: string
}

// Opciones de forma de pago seleccionables. `cuenta_corriente` no es una forma
// de pago: registrar un "pago" en cuenta corriente marcaba el pedido como pagado
// sin que el cliente pagara. Entregar fiado es su propio botón, "Entregar a
// cuenta corriente", que no registra pago y deja el saldo. Entre el #1204 y
// este cambio fue una opción del selector, y el reparto pidió volver al botón:
// es un toque en vez de cambiar la forma y confirmar.
const FORMAS_PAGO_OPCIONES: Array<{ value: string; label: string }> =
  FORMAS_PAGO_SELECCIONABLES.map(m => ({ value: m.value, label: m.label }))

const FORMA_ADELANTO_SUELDO = { value: 'adelanto_sueldo', label: 'Adelanto de sueldo' }

const ModalPagoPedido = memo(function ModalPagoPedido({
  pedido,
  pagosPrevios,
  loadingPagosPrevios,
  pagosPreviosFallaron = false,
  onReintentarPagosPrevios,
  onConfirmar,
  onAnularPago,
  onQuitarDeBoleta,
  onEditarFormaPago,
  soloAnulacion,
  isAdmin = false,
  diasAtrasCobro = 0,
  diasAtrasFechaEntrega,
  fechaEntregaInicial,
  modoEntregaTransportista,
  onEntregarSinPago,
  pedirChofer,
  transportistas = [],
  permitirRetiro = false,
  quienesCobran,
  yoId,
  admiteAdelantoSueldo = false,
  onClose,
  guardando,
}: ModalPagoPedidoProps) {
  // El cobro nuevo ofrece el adelanto sólo con la ficha de un empleado; editar la forma de un
  // pago ya hecho sigue con las formas comunes.
  const formasCobroNuevo = admiteAdelantoSueldo
    ? [...FORMAS_PAGO_OPCIONES, FORMA_ADELANTO_SUELDO]
    : FORMAS_PAGO_OPCIONES
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles()
  const yaPagado = useMemo(
    () => pagosPrevios.reduce((s, p) => s + (p.monto || 0), 0),
    [pagosPrevios],
  )
  const total = pedido.total || 0
  const saldoPendiente = Math.max(0, total - yaPagado)
  // #1469: lo que la boleta trajo del saldo a favor del cliente (ya está en `yaPagado`).
  const saldoFavor = useMemo(() => saldoAFavorAplicado(pagosPrevios), [pagosPrevios])
  // #1538 (B4): el crédito de una nota de crédito va con su rótulo, no como saldo a favor.
  const notaCredito = useMemo(() => notaCreditoAplicada(pagosPrevios), [pagosPrevios])

  // Un cobro de esta boleta que quedó sin confirmar (#1410): se vuelve a proponer
  // tal cual, con su clave, mientras la boleta siga como estaba al intentarlo.
  const [sinConfirmar, setSinConfirmar] = useState(() => leerCobroSinConfirmar(String(pedido.id)))
  // Lo pagado de la boleta se conoce: los pagos previos cargaron. Antes de eso
  // (cargando, o la carga falló) no se decide nada del cobro sin confirmar.
  const pagosConocidos = !loadingPagosPrevios && !pagosPreviosFallaron
  // El monto de un cobro sin confirmar que, mirando la boleta, ya había entrado.
  const [cobroQueYaEntro, setCobroQueYaEntro] = useState<number | null>(null)

  // Hoy es el del momento en que se abrió el modal (L7, #1603): recalculado en cada
  // render, un cobro reintentado pasada la medianoche cambiaba de huella y viajaba
  // con otra clave. Si cambió el día, se avisa en vez de cobrar (`handleSubmit`).
  const [hoy] = useState(fechaLocalISO)
  const fechaPropuesta = modoEntregaTransportista ? fechaEntregaInicial : undefined
  // Las dos fechas van juntas (ver abajo): con una entrega de otro día, el cobro del admin la sigue.
  const [fechaElegida, setFechaPago] = useState<string>(sinConfirmar?.fechaPago ?? fechaPropuesta ?? hoy)
  // La fecha de la ENTREGA es otra que la del cobro (L6 #1603, 1598): tiene su propio rango
  // (`fechaEntrega.ts`: quien no es admin, hasta N días atrás) y la elige quien entrega. La del
  // cobro tiene la suya (`fechaCobro.ts`): el encargado, unos días; el chofer, sólo hoy.
  const reglaCobro = { esAdmin: isAdmin, esEncargado: true, diasAtras: diasAtrasCobro }
  const eligeFecha = eligeFechaCobro(reglaCobro)
  const pisoCobro = rangoFechaCobro({ ...reglaCobro, hoy }).min
  const reglaEntrega = { esAdmin: isAdmin, diasAtras: diasAtrasFechaEntrega, hoy }
  const rangoEntrega = rangoFechaEntrega(reglaEntrega)
  const diasEntrega = diasDeLaEntrega(reglaEntrega)
  const [fechaEntregaElegida, setFechaEntrega] = useState<string>(fechaPropuesta ?? hoy)
  const errorFechaPropuesta = fechaPropuesta ? errorDeFechaEntrega(fechaEntregaElegida, reglaEntrega) : null
  // Las dos fechas se acompañan por defecto, en los dos sentidos (decisión del dueño, H3): cambio la
  // del cobro y la entrega la sigue, cambio la de la entrega y la del cobro la sigue. Pero pueden
  // ser distintas: un campo que el usuario editó a mano no se vuelve a pisar. Cada una se acota a
  // su propio rango (el de la entrega por rol, el del cobro por la caja cerrada), y lo que se manda
  // es lo que se ve. Quien no elige la fecha del cobro (siempre hoy) no tiene nada que seguir.
  const [cobroTocado, setCobroTocado] = useState<boolean>(!!sinConfirmar)
  const [entregaTocada, setEntregaTocada] = useState<boolean>(false)
  // D6 (T5): para anular un cobro o cambiarle la forma, la caja de quien lo cobró (como el server:
  // pagos_guard_anulacion_caja_cerrada y actualizar_forma_pago_pago); un cobro sin dueño, la de la sucursal.
  const fechasMinimas = useFechasMinimasPorCobrador(pagosPrevios.map(p => p.cobrado_por))
  const cajaCerradaDe = (p: { fecha?: string | null; cobrado_por?: string | null }): boolean => {
    const minima = fechasMinimas.get(p.cobrado_por || null)
    return !!minima && !!p.fecha && p.fecha < minima
  }
  const [observaciones, setObservaciones] = useState<string>(sinConfirmar?.observaciones ?? '')
  // Arranca VACIO a proposito. El container abre el modal y recien despues
  // resuelve los pagos previos (setPagosPreviosPedido([]) + await refresh...),
  // asi que en el primer render `saldoPendiente` vale el total entero. Con el
  // valor prellenado ahi, un pedido a medias cobrar se abria pidiendo el total,
  // en rojo y con el boton muerto: habia que borrar y retipear a mano. El
  // efecto de abajo lo completa cuando los pagos previos ya estan.
  // N11 de la segunda pasada: «Se registra» no muestra el monto de antes de un renglón en rojo.
  // Por clave del renglón (T6), no por índice: quitar uno no desfasa los demás.
  const [lineasEnRojo, setLineasEnRojo] = useState<ReadonlySet<number>>(new Set())
  const marcarLineaEnRojo = (clave: number, valido: boolean): void => {
    setLineasEnRojo(prev => {
      if (valido === !prev.has(clave)) return prev
      const sig = new Set(prev)
      if (valido) sig.delete(clave)
      else sig.add(clave)
      return sig
    })
  }
  const [lineas, setLineas] = useState<LineaPago[]>(
    sinConfirmar
      ? sinConfirmar.pagos.map(p => ({ formaPago: p.formaPago, monto: p.monto.toFixed(2) }))
      : [{ formaPago: 'efectivo', monto: '' }],
  )
  const [error, setError] = useState<string>('')
  const [confirmConfig, setConfirmConfig] = useState<ModalConfirmacionConfig | null>(null)
  const [eleccionChofer, setEleccionChofer] = useState<EleccionChofer | null>(null)
  const faltaChofer = !!modoEntregaTransportista && !!pedirChofer && !eleccionChofer
  // T4: lo que se eligió en «Quién cobró» (undefined: no se tocó el campo). Un cobro sin confirmar
  // vuelve con la caja con la que viajó; sin el dato, viajó sin nadie: era de quien lo cargó.
  const [cobradoPorElegido, setCobradoPorElegido] = useState<QuienCobro>(
    () => (sinConfirmar ? sinConfirmar.cobradoPor ?? null : undefined))
  const choferDeLaBoleta = modoEntregaTransportista
    ? cobradorDeLaEntrega(undefined, eleccionChofer, pedido.transportista_id)
    : pedido.transportista_id
  const quien = quienCobroDe({
    choferes: [choferDeLaBoleta],
    personas: quienesCobran ?? [],
    yoId,
    esAdmin: isAdmin,
    elegido: cobradoPorElegido,
  })
  // Un adelanto de sueldo no es de ninguna caja: va a nombre de quien lo carga, y la caja cerrada del chofer
  // no lo frena. La de quien lo carga sí (`guard_pago_fecha_cerrada`), y se avisa como la de cualquier cobro (#1853).
  // Uno sin confirmar se repite como viajó.
  const esAdelanto = (l: { formaPago: string }): boolean => l.formaPago === FORMA_ADELANTO_SUELDO.value
  const soloAdelanto = lineas.every(esAdelanto)
  // Quien no es de la oficina no elige: en la entrega, la caja es la del chofer; si no, la propia.
  const cobradoPorVisible: QuienCobro = quienesCobran
    ? soloAdelanto
      ? (sinConfirmar?.pagos.every(esAdelanto) ? sinConfirmar.cobradoPor : null) ?? null
      : quien.cobradoPor
    : cobradoPorElegido !== undefined
      ? cobradoPorElegido
      : modoEntregaTransportista ? choferDeLaBoleta : null
  // D6 (T5): la fecha mínima del cobro nuevo es la de la caja de quien cobra (la elegida o la propia): el
  // día siguiente a su último cierre. Los cobros ya hechos miran la de quien los cobró (`cajaCerradaDe`).
  const fechaMinimaCobro = useFechaMinimaPago(true, cobradoPorVisible ?? yoId)
  // Quien no elige la fecha cobra con hoy. Al entregar, la que nadie tocó respeta los días que tiene quien
  // carga y la caja cerrada de quien cobró, sin pasar de hoy: con la de hoy ya cerrada, queda en hoy y el
  // aviso dice que se va a rechazar.
  const minimaPropuesta = [pisoCobro, fechaMinimaCobro].reduce<string>((m, f) => (f && f > m ? f : m), '')
  const cobroPropuesto = fechaElegida && fechaElegida < minimaPropuesta ? minimaPropuesta : fechaElegida
  const fechaPago = !eligeFecha
    ? hoy
    : modoEntregaTransportista && !cobroTocado
      ? (cobroPropuesto > hoy ? hoy : cobroPropuesto)
      : fechaElegida
  // Contra el hoy de ahora, no el de cuando se abrió: pasada la medianoche el día nuevo no es futuro.
  const errorFechaPago = errorDeFechaCobro({ ...reglaCobro, fecha: fechaPago })
  // Se propone otro día para el cobro porque el de la entrega cae en una caja ya cerrada (o es de antes de lo
  // que puede cargar el encargado) y nadie tocó la fecha: se dice por qué. Si no queda día abierto, ya lo dice
  // el aviso de la caja.
  const cobroCorridoPorDias = !!modoEntregaTransportista && eligeFecha && !cobroTocado && !errorFechaPago
    && !!pisoCobro && !!fechaEntregaElegida && fechaEntregaElegida < pisoCobro
  const cobroCorridoPorCaja = !!modoEntregaTransportista && eligeFecha && !cobroTocado && !faltaChofer
    && !!fechaMinimaCobro && !!fechaEntregaElegida
    && fechaEntregaElegida < fechaMinimaCobro && fechaPago >= fechaMinimaCobro && !errorFechaPago
  // pagoId en curso de edicion de forma_pago (para mostrar spinner inline).
  const [editandoPagoId, setEditandoPagoId] = useState<string | null>(null)

  // Idempotencia (mig 167): `enVueloRef` corta el doble toque instantaneo y
  // `requestIdPersistente` hace que el reintento tras un error reuse el mismo
  // UUID, aunque se haya cerrado el modal o recargado la app (#1410).
  const enVueloRef = useRef<boolean>(false)
  const { requestId, olvidar } = useRequestIdPersistente()

  // Con los pagos previos a la vista se decide qué hacer con el cobro sin
  // confirmar. Si la boleta sigue igual, no entró: queda propuesto. Si subió
  // justo lo del cobro, entró: se avisa y no se propone. Si se movió por otro
  // camino, proponerlo invitaría a cobrar dos veces. En los dos últimos se
  // descarta del todo, también de la memoria del modal: su clave no vuelve a
  // viajar, y un cobro igual después es otro cobro. Si los pagos no cargaron,
  // no se decide nada (y no se deja cobrar): "no cargó" no es "cambió".
  useEffect(() => {
    if (!pagosConocidos || !sinConfirmar) return
    const estado = estadoCobroSinConfirmar(sinConfirmar, yaPagado)
    if (estado === 'no_entro') return
    borrarCobroSinConfirmar(String(pedido.id))
    setSinConfirmar(null)
    if (estado === 'entro') setCobroQueYaEntro(sinConfirmar.pagos.reduce((s, p) => s + p.monto, 0))
    setFechaPago(fechaLocalISO())
    setObservaciones('')
    setCobradoPorElegido(undefined)
    setLineas([{ formaPago: 'efectivo', monto: saldoPendiente > 0 ? saldoPendiente.toFixed(2) : '' }])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagosConocidos, yaPagado])

  // Sugiere el saldo cuando ya se sabe cual es, y lo reajusta si los pagos
  // previos cambian (anulacion). Solo pisa una linea vacia: lo que el usuario
  // haya tipeado no se toca.
  //
  // El gate de `loadingPagosPrevios` es la mitad del fix: sin el, este efecto
  // corria en el primer render —cuando pagosPrevios todavia es []— y dejaba
  // prellenado el total, que ya no volvia a corregirse porque la linea dejaba
  // de estar vacia.
  useEffect(() => {
    if (!pagosConocidos) return
    if (saldoPendiente > 0 && lineas.length === 1 && (!lineas[0].monto || parsePrecio(lineas[0].monto) === 0)) {
      setLineas([{ formaPago: lineas[0].formaPago, monto: saldoPendiente.toFixed(2) }])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saldoPendiente, pagosConocidos])

  const totalIngresado = useMemo(
    () => lineas.reduce((s, l) => s + parsePrecio(l.monto), 0),
    [lineas],
  )
  const excedeSaldo = totalIngresado > saldoPendiente + 0.001
  const algunMontoValido = lineas.some(l => parsePrecio(l.monto) > 0)
  const pagosDeLasLineas = (): PagoPedidoPayload['pagos'] => lineas
    .filter(l => parsePrecio(l.monto) > 0)
    .map(l => ({ formaPago: l.formaPago, monto: parsePrecio(l.monto) }))

  // La caja cerrada, cuando carga la oficina: como en Entrega y Pago Masivos, se dice y se frena antes de
  // que rebote. Quien reparte ve lo de siempre.
  const deLaOficina = !!quienesCobran && !soloAnulacion
  // En qué rendición entra la entrega: la del chofer, o la de quien la marca si se retiró en el depósito
  // (mig 580). El control de ese día la frena, se cobre o quede a cuenta corriente.
  const duenioDeLaEntrega = !modoEntregaTransportista || faltaChofer
    ? null
    : (eleccionChofer?.tipo === 'retiro' ? yoId : choferDeLaBoleta) ?? null
  const cajaEntrega = useCajaDelCobro(duenioDeLaEntrega ?? undefined, yoId, fechaEntregaElegida, deLaOficina)
  const cajaCobro = useCajaDelCobro(cobradoPorVisible, yoId, fechaPago,
    deLaOficina && !faltaChofer && !errorFechaPago && saldoPendiente > 0)
  const entregaFrenada = cajaEntrega.controladaEseDia
  const cobroCerrado = cajaCobro.estado === 'cerrada'
  // Un cobro sin confirmar, repetido igual, no se frena aunque la caja se haya cerrado después: el server
  // contesta si había entrado (repite la respuesta) o si no (lo rechaza), y es la única forma de saberlo.
  // Al entregar sí se frena: la entrega entraría y el cobro podría que no.
  const repiteSinConfirmar = !modoEntregaTransportista && !!sinConfirmar && pagosConocidos
    && (sinConfirmar.cobradoPor ?? null) === cobradoPorVisible
    && huellaCobroPedido({ pedidoId: String(pedido.id), fechaPago, observaciones, pagos: pagosDeLasLineas() }) === huellaCobroPedido(sinConfirmar)
  const cobroFrenado = cobroCerrado && !repiteSinConfirmar
  // La misma caja (de la misma persona y el mismo día) se cuenta una sola vez, en el aviso de la entrega.
  const contadaEnLaEntrega = entregaFrenada && fechaPago === fechaEntregaElegida
    && (cobradoPorVisible ?? yoId ?? null) === duenioDeLaEntrega
  const avisarCobro = cobroFrenado && !contadaEnLaEntrega

  /** De quién es esa caja; `null` = de quien carga. */
  const nombreDe = (id: string | null | undefined, sinNombre: string): string | null => {
    if (!id || id === yoId) return null
    return [...quien.opciones, ...(quienesCobran ?? []), ...transportistas].find(p => p.id === id)?.nombre || sinNombre
  }
  const nombreDelCobro = nombreDe(cobradoPorVisible, 'quien cobró')
  const nombreDeLaEntrega = nombreDe(duenioDeLaEntrega, 'quien repartió')
  const motivoFrenado = (): string | null => {
    if (entregaFrenada) return motivoCajaCerrada(nombreDeLaEntrega, cajaEntrega, 'entrega')
    return cobroFrenado ? motivoCajaCerrada(nombreDelCobro, cajaCobro, 'cobro') : null
  }
  const motivo = motivoFrenado()

  // T6 de la tercera pasada: claves estables por renglón (con el índice, quitar uno le pasaba el
  // borrador en rojo al de abajo).
  const clavesLineas = useClavesDeRenglones(lineas.length)

  const handleAgregarLinea = (): void => {
    // Auto-sugerir el saldo restante: cliente pidio que el monto del nuevo
    // renglon se prellene con (saldo - sumaActual). Sigue siendo editable.
    const restante = Math.max(0, saldoPendiente - totalIngresado)
    setLineas(prev => [
      ...prev,
      { formaPago: 'transferencia', monto: restante > 0 ? restante.toFixed(2) : '' },
    ])
    clavesLineas.agregar()
  }

  const handleQuitarLinea = (index: number): void => {
    setLineas(prev => prev.filter((_, i) => i !== index))
    clavesLineas.quitar(index)
  }

  const handleLineaChange = (index: number, patch: Partial<LineaPago>): void => {
    setLineas(prev => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  }

  const handleSubmit = async (): Promise<void> => {
    if (ilegibles.hay) return
    if (enVueloRef.current) return
    setError('')
    if (pagosPreviosFallaron) {
      setError('No se pudieron cargar los pagos de esta boleta: volvé a cargarlos antes de cobrar.')
      return
    }
    if (saldoPendiente <= 0) {
      setError('El pedido ya esta completamente pagado.')
      return
    }
    if (!algunMontoValido) {
      setError('Ingresa al menos un monto mayor a 0.')
      return
    }
    if (excedeSaldo) {
      setError(
        `El total ingresado (${formatPrecio(totalIngresado)}) excede el saldo pendiente (${formatPrecio(saldoPendiente)}).`,
      )
      return
    }
    if (!fechaPago) {
      setError('Ingresa la fecha de pago.')
      return
    }
    if (!eligeFecha && fechaLocalISO() !== hoy) {
      setError('Cambió el día desde que abriste esta pantalla: cerrala y volvé a abrirla para cobrar con la fecha de hoy.')
      return
    }
    // Quien no elige la fecha cobra con hoy (`fechaPago`, lo que se ve y se manda). Compararlo con
    // `fechaElegida` trababa a quien tenía un cobro sin confirmar de otro día: el campo está
    // deshabilitado y muestra hoy, y no había cómo corregirlo (lente B10, H2).
    if (modoEntregaTransportista) {
      // Una fecha vacía no se juzga en `errorDeFechaEntrega`, y viajaba como '' hasta caer en hoy
      // sin que nadie lo dijera (H4): se exige.
      if (!fechaEntregaElegida) {
        setError('Ingresá la fecha de la entrega.')
        return
      }
      const errorEntrega = errorDeFechaEntrega(fechaEntregaElegida, reglaEntrega)
      if (errorEntrega) {
        setError(errorEntrega)
        return
      }
    }
    if (faltaChofer) {
      setError('Elegí quién repartió el pedido.')
      return
    }
    if (quienesCobran && cobradoPorVisible === undefined) {
      setError(quien.faltaElegir ?? 'Elegí quién cobró.')
      return
    }
    const eleccion = modoEntregaTransportista && pedirChofer && eleccionChofer ? eleccionChofer : undefined
    const pagos = pagosDeLasLineas()

    // Huella: todo lo que define "este cobro y no otro". Cambiar un monto o una forma de pago
    // acuña UUIDs nuevos; reintentar lo mismo, aunque se cambie quién cobró, reusa los de antes.
    const cobradoPor = quienesCobran ? cobradoPorVisible : sinConfirmar?.cobradoPor
    const huella = huellaCobroPedido({ pedidoId: String(pedido.id), fechaPago, observaciones, pagos })
    const huellas = pagos.map((_, i) => `${huella}#${i}`)
    // El cobro sin confirmar viajó con su clave (la del alta no sale de esta
    // huella): si se reintenta igual, va con esa.
    const reintentaSinConfirmar = !!sinConfirmar && huella === huellaCobroPedido(sinConfirmar)
    const clientRequestIds = huellas.map((h, i) =>
      i === 0 && reintentaSinConfirmar ? sinConfirmar!.clientRequestId : requestId(h))

    enVueloRef.current = true
    try {
      await onConfirmar({
        pedidoId: String(pedido.id),
        clienteId: String(pedido.cliente_id),
        fechaPago,
        ...(modoEntregaTransportista ? { fechaEntrega: fechaEntregaElegida } : {}),
        observaciones: observaciones.trim() || undefined,
        pagos,
        clientRequestIds,
        pagadoAntes: yaPagado,
        ...(eleccion ? { eleccionChofer: eleccion } : {}),
        // T4: la caja es parte de la solicitud. Sin el campo, el reintento va con la caja con la que
        // viajó: con otra, el server lo toma por otro cobro y rechaza la clave.
        ...(quienesCobran || (reintentaSinConfirmar && cobradoPor !== undefined) ? { cobradoPor } : {}),
      })
      // Que resuelva no prueba que el cobro entró: la entrega con pago cierra el
      // modal sin tirar si el cobro falla. Ese camino guarda el cobro sin
      // confirmar con su clave, y el modal la vuelve a tomar de ahí.
      olvidar(huellas)
    } catch (e) {
      if (cobroCerrado && repiteSinConfirmar && !cobroPudoHaberEntrado(e)) {
        // El server contestó: el de antes no había entrado. Deja de estar en duda y el aviso dice lo de la caja.
        borrarCobroSinConfirmar(String(pedido.id))
        setSinConfirmar(null)
        setError('El cobro que había quedado sin confirmar no entró: no se cobró nada.')
        return
      }
      setError(errorDeCajaCerrada((e as Error).message, cobradoPor ?? null, quien.opciones, yoId) || 'Error al registrar el pago')
    } finally {
      enVueloRef.current = false
    }
  }

  const handleEditarFormaPago = async (pagoId: string, nuevaForma: string): Promise<void> => {
    if (!onEditarFormaPago) return
    setError('')
    setEditandoPagoId(pagoId)
    try {
      await onEditarFormaPago(pagoId, nuevaForma)
    } catch (e) {
      setError((e as Error).message || 'Error al actualizar forma de pago')
    } finally {
      setEditandoPagoId(null)
    }
  }

  // 1544-b3: quitar el saldo a favor aplicado se confirma, como en la ficha del cliente.
  // #1721: un adelanto de sueldo no vuelve a saldo a favor: vuelve a la cuenta del empleado.
  const pedirQuitarDeBoleta = (pagoId: string, formaPago?: string | null): void => {
    if (!onQuitarDeBoleta) return
    setConfirmConfig({
      visible: true,
      tipo: 'warning',
      titulo: 'Quitar de la boleta',
      mensaje: formaPago === 'adelanto_sueldo'
        ? 'El adelanto de sueldo sale de esta boleta: vuelve a la cuenta del empleado y deja de debérselo, y la boleta lo vuelve a deber. No queda a favor del cliente.'
        : 'El pago sale de esta boleta y vuelve a saldo a favor del cliente: el saldo no cambia y la caja no se mueve. Queda a favor hasta su próximo uso.',
      textoConfirmar: 'Sí, quitar',
      onConfirm: () => {
        setConfirmConfig(null)
        void onQuitarDeBoleta(pagoId)
      },
    })
  }

  const handleEntregarSinPago = async (fechaEntrega: string): Promise<void> => {
    if (!onEntregarSinPago) return
    setError('')
    if (faltaChofer) {
      setError('Elegí quién repartió el pedido.')
      return
    }
    const errorFecha = errorDeFechaEntrega(fechaEntrega, reglaEntrega)
    if (errorFecha) {
      setError(errorFecha)
      return
    }
    if (enVueloRef.current) return
    enVueloRef.current = true
    try {
      await onEntregarSinPago({
        fechaEntrega,
        ...(pedirChofer && eleccionChofer ? { eleccionChofer } : {}),
      })
    } catch (e) {
      setError((e as Error).message || 'Error al marcar como entregado')
    } finally {
      enVueloRef.current = false
    }
  }

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <ModalBase
      title={modoEntregaTransportista ? `Entregar Pedido #${pedido.id}` : `Registrar Pago — Pedido #${pedido.id}`}
      description="Registrar o anular pagos del pedido. Cada forma de pago se guarda como un movimiento separado."
      onClose={onClose}
      maxWidth="max-w-xl"
    >
      <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
        {/* Header con totales */}
        <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-3 border dark:border-gray-600">
          <p className="text-sm text-gray-600 dark:text-gray-400">{pedido.cliente?.nombre_fantasia}</p>
          <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
            <div>
              <p className="text-xs text-gray-500">Total pedido</p>
              <p className="font-semibold dark:text-white">{formatPrecio(total)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Ya pagado</p>
              <p className="font-semibold text-green-700 dark:text-green-400">{formatPrecio(yaPagado)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Saldo pendiente</p>
              <p className={`font-semibold ${saldoPendiente > 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-500'}`}>
                {formatPrecio(saldoPendiente)}
              </p>
            </div>
          </div>
          {saldoFavor > 0 && (
            <p className="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {textoSaldoAFavorAplicado(saldoFavor)} (está dentro de lo ya pagado: no se le cobra al cliente)
            </p>
          )}
          {notaCredito > 0 && (
            <p className="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {textoNotaCreditoAplicada(notaCredito)} (está dentro de lo ya pagado: no se le cobra al cliente)
            </p>
          )}
        </div>

        {pagosPreviosFallaron && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            <p>
              No se pudieron cargar los pagos de esta boleta. Sin ellos no se sabe cuánto falta ni si un
              cobro anterior ya entró: no se puede cobrar hasta que carguen.
            </p>
            {onReintentarPagosPrevios && (
              <Button variant="secondary" size="sm" className="mt-2" onClick={onReintentarPagosPrevios}>
                Volver a cargar los pagos
              </Button>
            )}
          </div>
        )}

        {/* Pagos previos */}
        {loadingPagosPrevios ? (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="w-4 h-4 animate-spin" /> Cargando pagos previos...
          </div>
        ) : pagosPrevios.length > 0 && (
          <div className="border dark:border-gray-600 rounded-lg overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700 px-3 py-2 text-sm font-medium dark:text-white">
              Pagos previos ({pagosPrevios.length})
              {/* Si la recarga falló, esta es la lista de antes: puede no ser la de hoy. */}
              {pagosPreviosFallaron && (
                <span className="ml-2 text-xs font-normal text-red-600 dark:text-red-400">
                  Desactualizada: no se pudo volver a cargar
                </span>
              )}
            </div>
            <div className="divide-y dark:divide-gray-600">
              {pagosPrevios.map(p => {
                const editandoEste = editandoPagoId === p.id
                return (
                  <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium dark:text-white">{formatPrecio(p.monto)}</span>
                        {/* #832/#833: una forma no dineraria (adelanto de sueldo, crédito de
                            nota de crédito) no cambia de forma (la RPC lo rechaza): se muestra
                            como etiqueta fija. */}
                        {onEditarFormaPago && !esFormaPagoNoDineraria(p.forma_pago) ? (
                          <div className="flex items-center gap-1">
                            <span className="text-gray-400">·</span>
                            <select
                              value={p.forma_pago || 'efectivo'}
                              onChange={e => { void handleEditarFormaPago(p.id, e.target.value) }}
                              disabled={guardando || editandoEste || cajaCerradaDe(p)}
                              className="text-xs px-1.5 py-0.5 border rounded dark:bg-gray-700 dark:border-gray-600 dark:text-white disabled:opacity-50"
                              aria-label="Editar forma de pago"
                              title={cajaCerradaDe(p)
                                ? 'La caja de quien cobró ya está cerrada ese día. Reabrí su rendición para cambiarla.'
                                : 'Editar forma de pago'}
                            >
                              {/* Pago histórico con forma ya no seleccionable (ej: cuenta_corriente):
                                  se muestra deshabilitada para no cambiarla en silencio. */}
                              {p.forma_pago && !FORMAS_PAGO_OPCIONES.some(o => o.value === p.forma_pago) && (
                                <option value={p.forma_pago} disabled>{getFormaPagoLabel(p.forma_pago)}</option>
                              )}
                              {FORMAS_PAGO_OPCIONES.map(o => (
                                <option key={o.value} value={o.value}>{o.label}</option>
                              ))}
                            </select>
                            {editandoEste && <Loader2 className="w-3 h-3 animate-spin text-gray-400" />}
                          </div>
                        ) : (
                          <span className="text-gray-500">· {getFormaPagoLabel(p.forma_pago)}</span>
                        )}
                      </div>
                      <p className="text-xs text-gray-500">
                        {p.de_saldo_a_favor && (
                          <span className="font-medium text-emerald-700 dark:text-emerald-400">Saldo a favor · </span>
                        )}
                        {p.created_at && formatDateTime(p.created_at)}
                        {p.usuario?.nombre ? ` · ${p.usuario.nombre}` : ''}
                      </p>
                      {p.notas && <p className="text-xs text-gray-400 italic">{p.notas}</p>}
                    </div>
                    {esSaldoAFavorAplicado({ ...p, pedido_id: p.pedido_id ?? pedido.id }) ? (
                      // Saldo a favor aplicado: no se borra, se quita de la boleta. No mira la
                      // caja cerrada: el server no lo frena porque no mueve plata del día.
                      onQuitarDeBoleta && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="iconSm"
                          onClick={() => pedirQuitarDeBoleta(p.id, p.forma_pago)}
                          disabled={guardando}
                          className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 dark:text-red-400"
                          aria-label="Quitar de la boleta"
                          title={p.forma_pago === 'adelanto_sueldo'
                            ? 'Quitar de esta boleta: el adelanto vuelve a la cuenta del empleado y deja de debérselo'
                            : 'Quitar de esta boleta: vuelve a saldo a favor del cliente'}
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      )
                    ) : onAnularPago && (() => {
                      // Un pago de una caja ya cerrada no se anula: se pudo
                      // vaciar plata de rendiciones confirmadas 15 veces, por
                      // $936.100. La mig 181 lo rechaza en la base; acá el botón
                      // se apaga y dice por qué, para no llegar al error crudo.
                      // D6 (T5): la caja de quien lo cobró, como el server.
                      const cajaCerrada = cajaCerradaDe(p)
                      return (
                        <Button
                          type="button"
                          variant="ghost"
                          size="iconSm"
                          onClick={() => { if (!cajaCerrada) void onAnularPago(p.id) }}
                          disabled={guardando || cajaCerrada}
                          className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 dark:text-red-400"
                          aria-label="Anular pago"
                          title={
                            cajaCerrada
                              ? 'La caja de quien lo cobró ya está cerrada ese día. Reabrí su rendición para poder anularlo.'
                              : 'Anular pago'
                          }
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      )
                    })()}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Aviso del modo solo-anulacion */}
        {soloAnulacion && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
            Este pedido está <strong>cancelado</strong>. No se pueden registrar pagos
            nuevos; sí se pueden anular los que hayan quedado registrados.
          </div>
        )}

        {modoEntregaTransportista && pedirChofer && (
          <CampoQuienRepartio
            transportistas={transportistas}
            permitirRetiro={permitirRetiro}
            value={eleccionChofer}
            onChange={eleccion => {
              setError('')
              setEleccionChofer(eleccion)
            }}
          />
        )}

        {quienesCobran && !soloAnulacion && (
          <QuienCobroEnSuCaja
            id="quien-cobro-pedido"
            quien={quien}
            yoId={yoId}
            // Una fecha futura no entra en ninguna caja: no se promete.
            fecha={errorFechaPago ? '' : fechaPago}
            sinCaja={faltaChofer ? 'Elegí quién repartió y te propone su caja.' : null}
            yaAvisada={cobroCerrado || contadaEnLaEntrega}
            soloAdelanto={soloAdelanto}
            onChange={id => {
              // El rechazo era de la caja de antes.
              setError('')
              setCobradoPorElegido(id)
            }}
          />
        )}

        {avisarCobro && (
          <AvisoRendicionCerrada
            de={nombreDelCobro}
            puedeSerMio={!!cobradoPorVisible && cobradoPorVisible !== yoId}
            esAdmin={isAdmin}
            eligeFecha={eligeFecha}
            hasta={cajaCobro.cerradaHasta}
            sePuedeElegir={!soloAdelanto}
          />
        )}

        {cobroQueYaEntro != null && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300">
            El cobro de {formatPrecio(cobroQueYaEntro)} que había quedado sin confirmar ya entró: no hace falta volver a cargarlo.
          </div>
        )}

        {/* La fecha de la entrega: aparte de la del cobro, y también sin saldo (sólo confirma). */}
        {modoEntregaTransportista && (
          <div>
            <label htmlFor="fecha-entrega-pedido" className="block text-sm font-medium mb-1 dark:text-gray-200">
              Fecha de la entrega
            </label>
            <input
              id="fecha-entrega-pedido"
              type="date"
              value={fechaEntregaElegida}
              min={rangoEntrega.min}
              max={rangoEntrega.max}
              onChange={e => {
                const nueva = e.target.value
                setError('')
                setFechaEntrega(nueva)
                setEntregaTocada(true)
                if (eligeFecha && !cobroTocado && nueva) setFechaPago(nueva)
              }}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
            {errorFechaPropuesta ? (
              <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{errorFechaPropuesta}</p>
            ) : (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                La entrega puede ir hasta{' '}
                {diasEntrega === 0 ? 'hoy' : `${diasEntrega} ${diasEntrega === 1 ? 'día' : 'días'} atrás`}.
              </p>
            )}
          </div>
        )}

        {entregaFrenada && (
          <AvisoRendicionCerrada
            de={nombreDeLaEntrega}
            esAdmin={isAdmin}
            entregas={{ cuantas: 1, fecha: fechaEntregaElegida, controlada: true, otraFecha: rangoEntrega.min < rangoEntrega.max }}
          />
        )}

        {/* Form nuevo pago */}
        {!soloAnulacion && saldoPendiente > 0 ? (
          <>
            {sinConfirmar && pagosConocidos && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
                Este cobro quedó sin confirmar. Registrarlo con los mismos datos no lo duplica:
                si ya había entrado, se reconoce y no se vuelve a cobrar.
                {cobroCerrado && repiteSinConfirmar && (
                  ` Si no había entrado se rechaza, porque ${nombreDelCobro ? `la caja de ${nombreDelCobro}` : 'tu caja'} está cerrada${
                    cajaCobro.cerradaHasta ? ` hasta el ${formatDate(cajaCobro.cerradaHasta)}` : ''}.`
                )}
                {cobroFrenado && modoEntregaTransportista && !entregaFrenada && (
                  ' Con esa caja cerrada no se puede repetir acá: entregá a cuenta corriente y repetilo después desde «Registrar Pago».'
                )}
              </div>
            )}
            <div>
              <label htmlFor="fecha-pago-pedido" className="block text-sm font-medium mb-1 dark:text-gray-200">
                {modoEntregaTransportista ? 'Fecha del cobro' : 'Fecha de pago'}
              </label>
              <input
                id="fecha-pago-pedido"
                type="date"
                value={fechaPago}
                // El server no acepta un pago con fecha futura ni de antes de lo que puede cargar cada uno
                // (`fechaCobro.ts`): el chofer y el preventista quedan fijos en hoy.
                min={eligeFecha ? minimaPropuesta || undefined : hoy}
                max={hoy}
                disabled={!eligeFecha}
                aria-invalid={errorFechaPago ? true : undefined}
                onChange={e => {
                  const nueva = e.target.value
                  setError('')
                  setCobroTocado(true)
                  setFechaPago(nueva)
                  if (modoEntregaTransportista && !entregaTocada && nueva) {
                    setFechaEntrega(nueva < rangoEntrega.min ? rangoEntrega.min : nueva > rangoEntrega.max ? rangoEntrega.max : nueva)
                  }
                }}
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white disabled:opacity-60"
              />
              {errorFechaPago && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{errorFechaPago}</p>
              )}
              {!eligeFecha && !modoEntregaTransportista && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Solo podés registrar el cobro con la fecha de hoy. Si necesitás otra fecha, pedísela a un admin.
                </p>
              )}
              {!eligeFecha && modoEntregaTransportista && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  El cobro va con la fecha de hoy, aunque la entrega sea de otro día.
                </p>
              )}
              {eligeFecha && !isAdmin && !errorFechaPago && !cobroCorridoPorCaja && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  {cobroCorridoPorDias && 'El cobro va con otra fecha que la entrega: '}
                  {cobroCorridoPorDias ? 'podés' : 'Podés'} cargarlo hasta {diasAtrasCobro} {diasAtrasCobro === 1 ? 'día' : 'días'} atrás.
                </p>
              )}
              {cobroCorridoPorCaja && (
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  El cobro va con otra fecha que la entrega: {nombreDelCobro ? `la caja de ${nombreDelCobro}` : 'tu caja'} ya
                  está cerrada ese día.
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-sm font-medium dark:text-gray-200 flex items-center gap-2">
                  <DollarSign className="w-4 h-4 text-green-600" /> Pago
                </label>
                <button
                  type="button"
                  onClick={handleAgregarLinea}
                  className="text-xs text-blue-600 hover:underline flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" /> Agregar forma de pago
                </button>
              </div>
              <div className="space-y-2">
                {lineas.map((linea, index) => (
                  <div key={clavesLineas.de(index)} className="flex items-center gap-2">
                    <select
                      value={linea.formaPago}
                      onChange={e => handleLineaChange(index, { formaPago: e.target.value })}
                      aria-label="Forma de pago"
                      className="flex-1 px-2 py-2 text-sm border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                    >
                      {formasCobroNuevo.map(o => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                    <div className="flex-1">
                      <div className="relative">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                        <NumberInput
                          min={0}
                          emptyValue={0}
                          commitOnChange
                          value={Number(linea.monto) || 0}
                          onChange={(n) => handleLineaChange(index, { monto: String(n) })}
                          onValidez={valido => marcarLineaEnRojo(clavesLineas.de(index), valido)}
                          placeholder="0.00"
                          className="w-full pl-6 pr-2 py-2 text-sm border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white font-semibold"
                        />
                      </div>
                      <MontoLeido monto={lineasEnRojo.has(clavesLineas.de(index)) ? 0 : parsePrecio(linea.monto)} />
                    </div>
                    {lineas.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleQuitarLinea(index)}
                        className="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                        aria-label="Quitar linea de pago"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {lineas.some(l => l.formaPago === FORMA_ADELANTO_SUELDO.value) && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-2" data-testid="aviso-adelanto-sueldo">
                  El adelanto de sueldo cancela la boleta y se le descuenta al empleado: no es dinero, no entra a rendiciones ni a caja.
                </p>
              )}
              <div className={`mt-2 text-right text-sm ${excedeSaldo ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>
                Total a registrar:{' '}
                <span className={`font-bold ${excedeSaldo ? 'text-red-600 dark:text-red-400' : 'text-gray-800 dark:text-white'}`}>
                  {formatPrecio(totalIngresado)}
                </span>
                {excedeSaldo && (
                  <span className="block text-xs">Excede el saldo pendiente ({formatPrecio(saldoPendiente)})</span>
                )}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-1 dark:text-gray-200">Observaciones (opcional)</label>
              <textarea
                value={observaciones}
                onChange={e => setObservaciones(e.target.value)}
                rows={2}
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                placeholder="Notas sobre el pago, numero de transferencia, cheque, etc."
              />
            </div>
          </>
        ) : (
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 flex items-start gap-2">
            <AlertCircle className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
            <div className="text-sm">
              <p className="font-medium text-green-800 dark:text-green-300">Pedido completamente pagado</p>
              <p className="text-green-700 dark:text-green-400">No queda saldo pendiente.</p>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="mx-4 mb-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        </div>
      )}

      {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
      <AvisoCamposEnRojo className="mb-2" />
      <div className="flex flex-wrap justify-end gap-2 p-4 border-t bg-gray-50 dark:bg-gray-800">
        {motivo && (
          <p className="w-full text-right text-xs text-amber-700 dark:text-amber-400">{motivo}</p>
        )}
        <Button variant="ghost" size="md" onClick={onClose}>
          Cancelar
        </Button>
        {/* Entrega sin saldo: el pedido ya está cobrado y esto sólo confirma la
            entrega. Ofrecerle "cuenta corriente" al chofer que acaba de recibir
            la plata en la mano lo hacía cancelar, y la parada le quedaba sin
            entregar: sin saldo no hay formulario ni se nombra la cuenta corriente. */}
        {modoEntregaTransportista && onEntregarSinPago && saldoPendiente <= 0 && (
          <Button
            variant="primary"
            size="md"
            onClick={() => { void handleEntregarSinPago(fechaEntregaElegida) }}
            disabled={guardando || faltaChofer || entregaFrenada}
            loading={guardando}
          >
            Confirmar entrega
          </Button>
        )}
        {/* Con saldo, entregar fiado es un toque: no registra pago, el saldo
            queda en la cuenta corriente, en la fecha elegida. No mira las
            líneas de pago a propósito: ni un monto en 0 lo traba. */}
        {modoEntregaTransportista && onEntregarSinPago && saldoPendiente > 0 && (
          <Button
            variant="secondary"
            size="md"
            className="border-amber-400 text-amber-800 hover:bg-amber-50 dark:border-amber-600 dark:text-amber-300 dark:hover:bg-amber-900/20"
            onClick={() => { void handleEntregarSinPago(fechaEntregaElegida) }}
            disabled={guardando || faltaChofer || !fechaEntregaElegida || entregaFrenada}
            loading={guardando}
          >
            Entregar a cuenta corriente
          </Button>
        )}
        {!soloAnulacion && saldoPendiente > 0 && (
          <Button
            variant="primary"
            size="md"
            onClick={() => { void handleSubmit() }}
            disabled={guardando || loadingPagosPrevios || pagosPreviosFallaron || excedeSaldo || !algunMontoValido || faltaChofer || !!errorFechaPago || entregaFrenada || cobroFrenado || ilegibles.hay}
            loading={guardando}
          >
            {modoEntregaTransportista ? 'Entregar y registrar pago' : 'Registrar pago'}
          </Button>
        )}
      </div>
      <ModalConfirmacion config={confirmConfig} onClose={() => setConfirmConfig(null)} />
    </ModalBase>
    </RegistroIlegiblesContext.Provider>
  )
})

export default ModalPagoPedido
