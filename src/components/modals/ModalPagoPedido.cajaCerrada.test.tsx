/**
 * La oficina entrega o cobra UNA boleta con la caja cerrada: la ventana lo dice y no manda lo que el
 * server va a rechazar, como Entrega y Pago Masivos. La entrega la frena el control del chofer del día de
 * la ENTREGA (también a cuenta corriente); el cobro, la caja de quien cobró en la fecha del COBRO.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

/** El último día que se le confirmó a cada uno (`ultima_fecha_caja_cerrada` + 1 = la mínima). */
const caja = vi.hoisted(() => ({
  minima: {} as Record<string, string>,
  /** «chofer|día» ya controlados (confirmados o en disconformidad). */
  controlada: new Set<string>(),
  /** Las consultas todavía no contestaron, o fallaron. */
  sinDatos: false,
  preguntas: [] as string[],
}))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa && !caja.sinDatos ? caja.minima[de ?? ''] : undefined),
  useFechasMinimasPorCobrador: () => new Map(),
}))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRendicionCerradaQuery: () => ({ data: caja.sinDatos ? undefined : false }),
  useControlRendicionCerradoQuery: (de: string | null, dia: string, activa = true) => {
    if (activa) caja.preguntas.push(`${de}|${dia}`)
    return { data: activa && !caja.sinDatos ? caja.controlada.has(`${de}|${dia}`) : undefined }
  },
}))
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))

import ModalPagoPedido, { type ModalPagoPedidoProps } from './ModalPagoPedido'
import type { PedidoDB, PagoDBWithUsuario, PerfilDB } from '../../types'
import { fijarUsuarioRequestIds, guardarCobroSinConfirmar, leerCobroSinConfirmar } from '../../utils/requestIdPersistente'
import { ErrorDeSupabase } from '../../utils/errorDeSupabase'
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from '../../utils/formatters'

const hoy = fechaLocalISO()
const dia = (n: number) => sumarDiasAFechaISO(hoy, n)
const pedido = { id: '4625', cliente_id: '1', total: 10000, transportista_id: 'c-raul' } as unknown as PedidoDB
const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }, { id: 'c-beto', nombre: 'Beto' }]
const CHOFERES = PERSONAS.slice(1) as unknown as PerfilDB[]

function montar(extra: Partial<ModalPagoPedidoProps> = {}) {
  const onConfirmar = vi.fn().mockResolvedValue(undefined)
  const onEntregarSinPago = vi.fn().mockResolvedValue(undefined)
  render(<ModalPagoPedido pedido={pedido} pagosPrevios={[]} onConfirmar={onConfirmar} onEntregarSinPago={onEntregarSinPago}
    modoEntregaTransportista isAdmin quienesCobran={PERSONAS} yoId="yo" transportistas={CHOFERES} permitirRetiro
    diasAtrasFechaEntrega={7} onClose={vi.fn()} guardando={false} {...extra} />)
  return { onConfirmar, onEntregarSinPago }
}
const cobrarSolo = { modoEntregaTransportista: false, onEntregarSinPago: undefined }

const entregarYCobrar = () => screen.getByRole('button', { name: 'Entregar y registrar pago' })
const aCuenta = () => screen.getByRole('button', { name: 'Entregar a cuenta corriente' })
const registrar = () => screen.getByRole('button', { name: 'Registrar pago' })
const quien = () => screen.getByLabelText(/quién cobró/i)
const ponerEntrega = (d: string) => fireEvent.change(screen.getByLabelText('Fecha de la entrega'), { target: { value: d } })
const ponerCobro = (d: string) => fireEvent.change(screen.getByLabelText('Fecha del cobro'), { target: { value: d } })
const pie = () => screen.getByRole('button', { name: 'Cancelar' }).parentElement
const veces = (re: RegExp) => (document.body.textContent?.match(re) ?? []).length

/** Se le confirmó hasta ese día, incluido. */
const cerrar = (de: string, hasta: string) => {
  caja.minima[de] = sumarDiasAFechaISO(hasta, 1)
  caja.controlada.add(`${de}|${hasta}`)
}

beforeEach(() => { fijarUsuarioRequestIds('yo') })
afterEach(() => {
  cleanup()
  caja.minima = {}; caja.controlada.clear(); caja.sinDatos = false; caja.preguntas = []
  window.localStorage.clear()
})

describe('ModalPagoPedido · la entrega con el control del chofer cerrado ese día', () => {
  it.each([['admin', true], ['encargado', false]] as const)('el %s: un solo aviso, los dos botones apagados y el motivo al lado', (_rol, isAdmin) => {
    cerrar('c-raul', hoy)
    const { onConfirmar, onEntregarSinPago } = montar({ isAdmin })
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeDisabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(`La rendición de Raúl del ${formatDate(hoy)} ya fue controlada o está en disconformidad: esta entrega la reabriría.`)
    // No se miró si los otros días siguen abiertos: se dice así, sin prometerlo.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Para marcar esa entrega hay que resolver o reabrir ese control, o corregir la fecha si se entregó un día que siga abierto.')
    expect(document.body).not.toHaveTextContent(/está cerrada hasta/)
    expect(document.body).not.toHaveTextContent(/se va a rechazar/)
    expect(pie()).toHaveTextContent('La caja de Raúl está cerrada: no se puede marcar la entrega')
    fireEvent.click(entregarYCobrar())
    fireEvent.click(aCuenta())
    expect(onConfirmar).not.toHaveBeenCalled()
    expect(onEntregarSinPago).not.toHaveBeenCalled()
  })

  it('cerrado el día de la entrega y hoy abierto: aconseja corregir la fecha, y con hoy se entrega', async () => {
    cerrar('c-raul', dia(-3))
    const { onEntregarSinPago } = montar({ isAdmin: false })
    ponerEntrega(dia(-3))
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('o corregir la fecha si se entregó un día que siga abierto.')
    ponerEntrega(hoy)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(entregarYCobrar()).toBeEnabled()
    fireEvent.click(aCuenta())
    await waitFor(() => expect(onEntregarSinPago).toHaveBeenCalledWith({ fechaEntrega: hoy }))
  })

  it('con días posteriores ya cerrados nombra el de la entrega: es el único que la frena', () => {
    for (const n of [-5, -4, -3, -2, -1]) cerrar('c-raul', dia(n))
    montar()
    ponerEntrega(dia(-5))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(`La rendición de Raúl del ${formatDate(dia(-5))} ya fue controlada`)
    expect(screen.getByRole('alert')).not.toHaveTextContent(formatDate(dia(-1)))
    // Reabierta la de ese día, la entrega entra aunque los otros sigan cerrados.
    cleanup()
    caja.controlada.delete(`c-raul|${dia(-5)}`)
    montar()
    ponerEntrega(dia(-5))
    expect(aCuenta()).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('si además está cerrada la caja del día del cobro, son dos días: dice los dos', () => {
    cerrar('c-raul', dia(-3))
    cerrar('c-raul', hoy)
    montar({ isAdmin: false })
    ponerEntrega(dia(-3))
    const avisos = screen.getAllByRole('alert').map(a => a.textContent)
    expect(avisos).toHaveLength(2)
    expect(avisos.join(' ')).toContain(`La rendición de Raúl del ${formatDate(dia(-3))} ya fue controlada`)
    expect(avisos.join(' ')).toContain('La rendición de hoy de Raúl ya fue confirmada')
  })

  it('si el rango de la entrega es sólo hoy, no aconseja otra fecha', () => {
    caja.controlada.add(`c-raul|${hoy}`)
    montar({ isAdmin: false, diasAtrasFechaEntrega: 0 })
    expect(screen.getByRole('alert')).toHaveTextContent('Para marcar esa entrega hay que resolver o reabrir ese control.')
  })

  it('en disconformidad también se rechaza: lo dice, una vez', () => {
    caja.controlada.add(`c-raul|${hoy}`)
    montar()
    expect(aCuenta()).toBeDisabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(`La rendición de Raúl del ${formatDate(hoy)} ya fue controlada o está en disconformidad`)
    expect(document.body).not.toHaveTextContent(/entra en la siguiente/)
    expect(pie()).toHaveTextContent('La caja de Raúl ya se controló ese día: no se puede marcar la entrega')
  })

  it('cambiar quién cobró no destraba la entrega', () => {
    cerrar('c-raul', hoy)
    montar()
    fireEvent.change(quien(), { target: { value: '' } })
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeDisabled()
  })

  it('sin saldo, «Confirmar entrega» también se apaga', () => {
    cerrar('c-raul', hoy)
    montar({ pagosPrevios: [{ id: '1', monto: 10000, forma_pago: 'efectivo', fecha: hoy }] as unknown as PagoDBWithUsuario[] })
    expect(screen.getByRole('button', { name: 'Confirmar entrega' })).toBeDisabled()
  })

  it('una boleta sin chofer mira la caja del que se elige; retiró en depósito, la de quien la marca (mig 580)', () => {
    cerrar('c-beto', hoy)
    montar({ pedirChofer: true, pedido: { ...pedido, transportista_id: null } as unknown as PedidoDB })
    expect(screen.queryByRole('alert')).toBeNull()
    const repartio = screen.getAllByRole('combobox').find(c => c.querySelector('option[value="c-beto"]') && c !== quien()) as HTMLSelectElement
    fireEvent.change(repartio, { target: { value: 'c-beto' } })
    expect(aCuenta()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('La rendición de Beto del')
    const retiro = Array.from(repartio.options).find(o => /retir/i.test(o.textContent ?? '')) as HTMLOptionElement
    fireEvent.change(repartio, { target: { value: retiro.value } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(aCuenta()).toBeEnabled()
    cleanup()
    cerrar('yo', hoy)
    montar({ pedirChofer: true, pedido: { ...pedido, transportista_id: null } as unknown as PedidoDB })
    const otra = screen.getAllByRole('combobox').find(c => c.querySelector('option[value="c-beto"]') && c !== quien()) as HTMLSelectElement
    fireEvent.change(otra, { target: { value: retiro.value } })
    expect(aCuenta()).toBeDisabled()
    expect(entregarYCobrar()).toBeDisabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(`Tu rendición del ${formatDate(hoy)} ya fue controlada`)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/chofer/)
    expect(pie()).toHaveTextContent('Tu caja está cerrada: no se puede marcar la entrega')
  })
})

describe('ModalPagoPedido · el cobro con la caja de quien cobró cerrada', () => {
  it('la entrega entra y el cobro no: se apaga sólo el que cobra', async () => {
    // El día de la entrega quedó abierto; se le cerró uno posterior, y el cobro va con el de la entrega.
    cerrar('c-raul', dia(-1))
    const { onEntregarSinPago } = montar()
    ponerCobro(dia(-3))
    ponerEntrega(dia(-3))
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeEnabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(
      `La caja de Raúl está cerrada hasta el ${formatDate(dia(-1))}: su cobro se rechazaría. Cambiá «Quién cobró» si la plata la recibió otra persona, elegí una fecha posterior o reabrí esa caja.`)
    expect(veces(/está cerrada hasta/g)).toBe(1)
    expect(document.body).not.toHaveTextContent(/se va a rechazar/)
    expect(pie()).toHaveTextContent('La caja de Raúl está cerrada: el cobro se rechazaría')
    fireEvent.click(aCuenta())
    await waitFor(() => expect(onEntregarSinPago).toHaveBeenCalledWith({ fechaEntrega: dia(-3) }))
  })

  it('el encargado con la caja del chofer de hoy cerrada: en «Yo» cobra', async () => {
    cerrar('c-raul', hoy)
    const { onConfirmar } = montar({ isAdmin: false, ...cobrarSolo })
    expect(registrar()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Si la plata la recibiste vos, elegí «Yo» en «Quién cobró».')
    fireEvent.change(quien(), { target: { value: '' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(registrar())
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBeNull()
  })

  it('la propia cerrada dice «Tu caja»', () => {
    cerrar('yo', hoy)
    montar(cobrarSolo)
    fireEvent.change(quien(), { target: { value: '' } })
    expect(screen.getByRole('alert')).toHaveTextContent(`Tu caja está cerrada hasta el ${formatDate(hoy)}`)
    expect(pie()).toHaveTextContent('Tu caja está cerrada: el cobro se rechazaría')
  })

  it('el admin corre la entrega a un día abierto con la caja de hoy cerrada: el cobro queda en hoy, lo dice, y en «Yo» se cobra', async () => {
    cerrar('c-raul', hoy)
    const { onConfirmar } = montar()
    ponerEntrega(dia(-1))
    const cobro = screen.getByLabelText('Fecha del cobro')
    expect(cobro).toHaveValue(hoy)
    expect(document.body).not.toHaveTextContent(/no puede ser posterior a hoy/)
    expect(screen.getByRole('alert')).toHaveTextContent(`La caja de Raúl está cerrada hasta el ${formatDate(hoy)}: su cobro se rechazaría.`)
    expect(entregarYCobrar()).toBeDisabled()
    expect(pie()).toHaveTextContent('La caja de Raúl está cerrada: el cobro se rechazaría')
    expect(aCuenta()).toBeEnabled()
    // La propia está abierta: el cobro vuelve a acompañar a la entrega.
    fireEvent.change(quien(), { target: { value: '' } })
    expect(cobro).toHaveValue(dia(-1))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(entregarYCobrar())
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).toMatchObject({ fechaPago: dia(-1), fechaEntrega: dia(-1), cobradoPor: null })
  })

  it('un adelanto de sueldo va a nombre de quien lo carga: no lo frena la caja del chofer', () => {
    cerrar('c-raul', hoy)
    montar({ ...cobrarSolo, admiteAdelantoSueldo: true })
    expect(registrar()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Forma de pago'), { target: { value: 'adelanto_sueldo' } })
    expect(registrar()).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ModalPagoPedido · un cobro sin confirmar y la caja que se cerró después', () => {
  const guardar = () => guardarCobroSinConfirmar({
    pedidoId: '4625', fechaPago: hoy, observaciones: '', pagos: [{ formaPago: 'efectivo', monto: 10000 }],
    clientRequestId: 'clave-1', pagadoAntes: 0, cobradoPor: 'c-raul',
  })

  it('repetirlo igual no se frena, con la misma clave: el server dice si había entrado', async () => {
    cerrar('c-raul', hoy)
    guardar()
    const { onConfirmar } = montar(cobrarSolo)
    expect(registrar()).toBeEnabled()
    expect(screen.getByText(/Este cobro quedó sin confirmar/)).toHaveTextContent(
      `Si no había entrado se rechaza, porque la caja de Raúl está cerrada hasta el ${formatDate(hoy)}.`)
    expect(veces(/está cerrada hasta/g)).toBe(1)
    fireEvent.click(registrar())
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).toMatchObject({ cobradoPor: 'c-raul', clientRequestIds: ['clave-1'] })
  })

  it('si el server lo rechaza, no había entrado: deja de estar en duda y queda el aviso de la caja', async () => {
    cerrar('c-raul', hoy)
    guardar()
    montar({ ...cobrarSolo, onConfirmar: vi.fn().mockRejectedValue(new ErrorDeSupabase('La caja de la sucursal esta cerrada', { code: '42501' }, false)) })
    fireEvent.click(registrar())
    expect(await screen.findByText(/no entró: no se cobró nada/)).toBeInTheDocument()
    expect(screen.queryByText(/Este cobro quedó sin confirmar/)).toBeNull()
    expect(leerCobroSinConfirmar('4625')).toBeNull()
    expect(registrar()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('La caja de Raúl está cerrada')
    fireEvent.change(quien(), { target: { value: '' } })
    expect(registrar()).toBeEnabled()
  })

  it('si se vuelve a cortar la señal, sigue en duda y se puede repetir', async () => {
    cerrar('c-raul', hoy)
    guardar()
    montar({ ...cobrarSolo, onConfirmar: vi.fn().mockRejectedValue(new ErrorDeSupabase('Sin conexión', {}, true)) })
    fireEvent.click(registrar())
    expect(await screen.findByText('Sin conexión')).toBeInTheDocument()
    expect(leerCobroSinConfirmar('4625')?.clientRequestId).toBe('clave-1')
    expect(registrar()).toBeEnabled()
  })

  it('cambiado deja de ser el mismo: se frena', async () => {
    cerrar('c-raul', hoy)
    guardar()
    montar(cobrarSolo)
    const monto = screen.getAllByPlaceholderText(/0[.,]00/)[0]
    fireEvent.change(monto, { target: { value: '9000' } })
    expect(registrar()).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('La caja de Raúl está cerrada')
  })

  it('al entregar no se repite (la entrega entraría y el cobro podría que no): sale por cuenta corriente', () => {
    // Hoy cerrado para cobrar, y la entrega es de un día que quedó abierto.
    cerrar('c-raul', hoy)
    guardar()
    montar()
    ponerEntrega(dia(-2))
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeEnabled()
    expect(screen.getByText(/Este cobro quedó sin confirmar/)).toHaveTextContent('entregá a cuenta corriente y repetilo después desde «Registrar Pago»')
  })
})

describe('ModalPagoPedido · cuándo no se frena nada', () => {
  it('mientras las consultas no contestan, o si fallan, se comporta como siempre', () => {
    cerrar('c-raul', hoy)
    caja.sinDatos = true
    montar()
    expect(entregarYCobrar()).toBeEnabled()
    expect(aCuenta()).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('para el chofer no cambia nada: ni avisos, ni botones apagados, ni consultas', () => {
    cerrar('c-raul', hoy)
    montar({ isAdmin: false, quienesCobran: undefined, yoId: 'c-raul' })
    expect(entregarYCobrar()).toBeEnabled()
    expect(aCuenta()).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(caja.preguntas).toEqual([])
  })
})

describe('ModalPagoPedido · la ruta vieja, con la caja de ese día ya cerrada', () => {
  it.each([['admin', true], ['encargado', false]] as const)('el %s: al abrir se ve y los dos botones están apagados; con un día abierto se prenden', (_rol, isAdmin) => {
    cerrar('c-raul', dia(-3))
    montar({ isAdmin, fechaEntregaInicial: dia(-3) })
    const entrega = screen.getByLabelText('Fecha de la entrega')
    expect(entrega).toHaveValue(dia(-3))
    expect(screen.getByRole('alert')).toHaveTextContent(`La rendición de Raúl del ${formatDate(dia(-3))} ya fue controlada o está en disconformidad: esta entrega la reabriría.`)
    expect(entregarYCobrar()).toBeDisabled()
    expect(aCuenta()).toBeDisabled()
    expect(pie()).toHaveTextContent('La caja de Raúl está cerrada: no se puede marcar la entrega')

    ponerEntrega(dia(-2))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(entregarYCobrar()).toBeEnabled()
    expect(aCuenta()).toBeEnabled()
  })

  it('en una sucursal que cierra todos los días, manda a reabrir la del día de la ruta', () => {
    for (const n of [-5, -4, -3, -2, -1]) cerrar('c-raul', dia(n))
    montar({ fechaEntregaInicial: dia(-5) })
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent(`La rendición de Raúl del ${formatDate(dia(-5))} ya fue controlada`)
    expect(screen.getByRole('alert')).not.toHaveTextContent(formatDate(dia(-1)))
    expect(aCuenta()).toBeDisabled()
  })
})

describe('ModalPagoPedido · el admin lee por qué el cobro va con otro día que la entrega', () => {
  const linea = () => screen.queryByText(/El cobro va con otra fecha que la entrega/)

  it('la caja de ese día está cerrada y no tocó la fecha: lo dice, con de quién es', () => {
    cerrar('c-raul', dia(-3))
    montar({ fechaEntregaInicial: dia(-3) })
    expect(screen.getByLabelText('Fecha del cobro')).toHaveValue(dia(-2))
    expect(linea()).toHaveTextContent('la caja de Raúl ya está cerrada ese día.')
  })

  it('también si corre la entrega a un día cerrado sin venir de una ruta', () => {
    cerrar('c-raul', dia(-3))
    montar()
    expect(linea()).toBeNull()
    ponerEntrega(dia(-3))
    expect(linea()).toBeInTheDocument()
  })

  it('en «Yo», nombra la propia', () => {
    cerrar('yo', dia(-3))
    montar({ fechaEntregaInicial: dia(-3) })
    fireEvent.change(quien(), { target: { value: '' } })
    expect(linea()).toHaveTextContent('tu caja ya está cerrada ese día.')
  })

  it('no lo dice si puso la fecha él, si el día está abierto o si no queda día abierto', () => {
    cerrar('c-raul', dia(-3))
    montar({ fechaEntregaInicial: dia(-3) })
    ponerCobro(dia(-1))
    expect(linea()).toBeNull()
    cleanup()
    montar({ fechaEntregaInicial: dia(-2) })
    expect(linea()).toBeNull()
    cleanup()
    cerrar('c-raul', hoy)
    montar({ fechaEntregaInicial: dia(-3) })
    expect(linea()).toBeNull()
  })

  it('el encargado sigue leyendo la suya', () => {
    cerrar('c-raul', dia(-3))
    montar({ isAdmin: false, fechaEntregaInicial: dia(-3) })
    expect(linea()).toBeNull()
    expect(screen.getByText('El cobro va con la fecha de hoy, aunque la entrega sea de otro día.')).toBeInTheDocument()
  })
})
