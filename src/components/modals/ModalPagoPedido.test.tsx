/**
 * Tests de `ModalPagoPedido` — la entrega.
 *
 * Al entregar con saldo hay dos botones: "Entregar a cuenta corriente" (no
 * registra pago, el saldo queda) y "Entregar y registrar pago". La cuenta
 * corriente NO es una forma de pago en el selector: entre el #1204 y este
 * cambio lo fue, y el reparto pidió volver al botón (un toque, no dos).
 *
 * Y la regla que no cambia: si no queda saldo, nunca se nombra la cuenta
 * corriente. En Taco Pozo el chofer cobraba en la mano, el modal le ofrecía
 * "Entregar a cuenta corriente (sin cobrar)", y cancelaba — la parada le
 * quedaba sin entregar.
 *
 * #1204: un pedido sin chofer pide quién lo repartió en la misma pantalla.
 */
import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'

// La caja cerrada se prueba en ModalPagoPedido.cajaCerrada.test.tsx: acá, siempre abierta.
vi.mock('../../hooks/useCajaDelCobro', () => {
  const abierta = { estado: 'abierta', cerradaHasta: null, controladaEseDia: false }
  return { useCajaDelCobro: () => abierta, useCajaDeLaEntrega: () => ({ ...abierta, otraFechaSirve: false }) }
})
/** Primer día con la caja abierta. `undefined` = ninguna rendición cerrada. */
let fechaMinimaMock: string | undefined
/** D6 (T5): la caja de cada quien cobró; sin entrada, `fechaMinimaMock` para todos. */
let cajasPorCobrador: Record<string, string> | null = null
// «Quién cobró» trae el barrel de queries, y con él el cliente real (sin .env: "supabaseUrl is required").
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => fechaMinimaMock,
  useFechasMinimasPorCobrador: (cobradores: ReadonlyArray<string | null | undefined>) => new Map(
    cobradores.flatMap(c => {
      const minima = cajasPorCobrador ? cajasPorCobrador[c ?? ''] : fechaMinimaMock
      return minima ? [[c || null, minima] as [string | null, string]] : []
    })),
}))

import ModalPagoPedido, { type ModalPagoPedidoProps } from './ModalPagoPedido'
import { fechaLocalISO } from '../../utils/formatters'
import type { PedidoDB, PagoDBWithUsuario, PerfilDB } from '../../types'

const pedido = { id: '4625', cliente_id: '1', total: 21600 } as unknown as PedidoDB
const choferes = [{ id: 'c-1', nombre: 'Chofer Uno' }] as unknown as PerfilDB[]

const pagoDe = (monto: number, fecha = '2026-08-08'): PagoDBWithUsuario =>
  ({ id: '1', monto, forma_pago: 'efectivo', fecha }) as unknown as PagoDBWithUsuario

function renderModal(
  pagosPrevios: PagoDBWithUsuario[],
  loadingPagosPrevios?: boolean,
  extra: {
    pedirChofer?: boolean
    onConfirmar?: ModalPagoPedidoProps['onConfirmar']
    onEntregarSinPago?: ModalPagoPedidoProps['onEntregarSinPago']
  } = {},
) {
  return render(
    <ModalPagoPedido
      pedido={pedido}
      pagosPrevios={pagosPrevios}
      loadingPagosPrevios={loadingPagosPrevios}
      onConfirmar={extra.onConfirmar ?? vi.fn()}
      modoEntregaTransportista
      onEntregarSinPago={extra.onEntregarSinPago ?? vi.fn()}
      pedirChofer={extra.pedirChofer}
      transportistas={choferes}
      permitirRetiro
      onClose={vi.fn()}
      guardando={false}
    />,
  )
}

/**
 * El input de monto de la primera línea de cobro.
 *
 * Es un `NumberInput` que renderiza `Number(monto) || 0`, así que el valor que
 * se lee del DOM viene normalizado: `''` se ve como `"0"` y `"11600.00"` como
 * `"11600"`.
 */
const inputMonto = (): HTMLInputElement =>
  screen.getAllByPlaceholderText(/0[.,]00/i)[0] as HTMLInputElement

describe('ModalPagoPedido — botón de entrega del chofer', () => {
  it('con saldo pendiente hay botón de cuenta corriente y no es una forma de pago', () => {
    renderModal([])

    expect(screen.getByRole('button', { name: /^entregar y registrar pago$/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^entregar a cuenta corriente$/i })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /cuenta corriente/i })).toBeNull()
  })

  it('a cuenta corriente entrega sin registrar pago, en la fecha elegida, de un toque', async () => {
    const onConfirmar = vi.fn()
    const onEntregarSinPago = vi.fn().mockResolvedValue(undefined)
    renderModal([], false, { onConfirmar, onEntregarSinPago })
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))
    // La fecha elegida, no la de hoy: muerde si la entrega queda fija en hoy (L6, #1603).
    const d = new Date(`${fechaLocalISO()}T12:00:00`)
    d.setDate(d.getDate() - 1)
    const ayer = fechaLocalISO(d)
    fireEvent.change(screen.getByLabelText(/fecha de la entrega/i), { target: { value: ayer } })

    fireEvent.click(screen.getByRole('button', { name: /^entregar a cuenta corriente$/i }))

    await waitFor(() => expect(onEntregarSinPago).toHaveBeenCalledTimes(1))
    expect(onEntregarSinPago.mock.calls[0][0]).toEqual({ fechaEntrega: ayer })
    expect(onConfirmar).not.toHaveBeenCalled()
  })

  it('un cobro parcial registra sólo lo cobrado: el resto queda de saldo', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal([], false, { onConfirmar })
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))
    fireEvent.change(inputMonto(), { target: { value: '10000' } })
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))

    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].pagos).toEqual([{ formaPago: 'efectivo', monto: 10000 }])
  })

  it('sin saldo dice "Confirmar entrega" y NO nombra la cuenta corriente', () => {
    renderModal([pagoDe(21600)])

    expect(screen.getByRole('button', { name: /^confirmar entrega$/i })).toBeTruthy()
    // Lo que hacía cancelar al chofer que ya tenía la plata en la mano.
    expect(screen.queryByText(/cuenta corriente/i)).toBeNull()
  })

  it('cobro parcial sigue ofreciendo la cuenta corriente: queda saldo en la calle', () => {
    renderModal([pagoDe(10000)])

    expect(screen.getByRole('button', { name: /^entregar a cuenta corriente$/i })).toBeTruthy()
  })

  it('un sobrepago no reabre la cuenta corriente', () => {
    renderModal([pagoDe(25000)])

    expect(screen.getByRole('button', { name: /^confirmar entrega$/i })).toBeTruthy()
  })

  it('registrar un pago (no entrega) no ofrece la cuenta corriente', () => {
    render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[]}
        onConfirmar={vi.fn()}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    expect(screen.queryByRole('option', { name: /cuenta corriente/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /cuenta corriente/i })).toBeNull()
  })
})

// #1721: el cobro de la boleta de un empleado ofrece el adelanto de sueldo, como la ficha.
describe('ModalPagoPedido — adelanto de sueldo', () => {
  const renderCobro = (admiteAdelantoSueldo: boolean, onConfirmar = vi.fn()) => render(
    <ModalPagoPedido
      pedido={pedido}
      pagosPrevios={[]}
      onConfirmar={onConfirmar}
      admiteAdelantoSueldo={admiteAdelantoSueldo}
      onClose={vi.fn()}
      guardando={false}
    />,
  )

  it('sin la ficha de un empleado no se ofrece', () => {
    renderCobro(false)
    expect(screen.queryByRole('option', { name: /adelanto de sueldo/i })).toBeNull()
  })

  it('con la ficha de un empleado se ofrece, avisa que no es dinero y viaja como adelanto', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderCobro(true, onConfirmar)
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))

    fireEvent.change(screen.getByRole('combobox', { name: /forma de pago/i }), { target: { value: 'adelanto_sueldo' } })
    expect(screen.getByTestId('aviso-adelanto-sueldo').textContent).toMatch(/no entra a rendiciones ni a caja/i)

    fireEvent.click(screen.getByRole('button', { name: /^registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].pagos).toEqual([{ formaPago: 'adelanto_sueldo', monto: 21600 }])
  })
})

describe('ModalPagoPedido — quién lo repartió (#1204)', () => {
  it('un pedido sin chofer no se entrega sin elegirlo', () => {
    renderModal([], false, { pedirChofer: true })

    expect(screen.getByLabelText('¿Quién lo repartió?')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^entregar y registrar pago$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^entregar a cuenta corriente$/i })).toBeDisabled()
  })

  it('el chofer elegido viaja con el pago', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal([], false, { pedirChofer: true, onConfirmar })
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))
    fireEvent.change(screen.getByLabelText('¿Quién lo repartió?'), { target: { value: 'c-1' } })
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))

    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].eleccionChofer).toEqual({ tipo: 'chofer', transportistaId: 'c-1' })
  })

  it('el retiro en depósito viaja con la entrega a cuenta corriente', async () => {
    const onEntregarSinPago = vi.fn().mockResolvedValue(undefined)
    renderModal([], false, { pedirChofer: true, onEntregarSinPago })
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))
    fireEvent.change(screen.getByLabelText('¿Quién lo repartió?'), { target: { value: '__retiro__' } })
    fireEvent.click(screen.getByRole('button', { name: /^entregar a cuenta corriente$/i }))

    await waitFor(() => expect(onEntregarSinPago).toHaveBeenCalledTimes(1))
    expect(onEntregarSinPago.mock.calls[0][0].eleccionChofer).toEqual({ tipo: 'retiro' })
  })

  it('un pedido con chofer no pregunta', () => {
    renderModal([])
    expect(screen.queryByLabelText('¿Quién lo repartió?')).toBeNull()
  })
})

/**
 * El monto prellenado y la carrera de montaje.
 *
 * EL INCIDENTE
 * ------------
 * En un pedido con pago parcial el modal se abría pidiendo el TOTAL, en rojo
 * ("Excede el saldo pendiente") y con el botón muerto: había que borrar y
 * retipear el saldo a mano. En el mostrador se lee como "la app no me deja
 * cobrar".
 *
 * La causa no era el cálculo del saldo —que está bien— sino el orden: el
 * container hace `setPagosPreviosPedido([])` y recién DESPUÉS `await
 * refreshPagosPedido(...)`, así que el modal monta con `pagosPrevios = []` y en
 * ese instante `saldoPendiente === total`. El initializer de `useState` congela
 * ese valor, y el efecto que lo corrige sólo pisa montos vacíos o en 0 — el
 * total no lo está.
 */
describe('ModalPagoPedido — monto sugerido', () => {
  it('mientras cargan los pagos previos NO prellena el total', () => {
    // Lo que ve el modal en el primer render: sin pagos y cargando. Antes acá
    // quedaba clavado el total ($21.600).
    renderModal([], true)

    expect(inputMonto().value).toBe('0')
  })

  it('con los pagos resueltos sugiere el SALDO, no el total — el caso del incidente', async () => {
    const { rerender } = renderModal([], true)

    // Llegan los pagos previos: $10.000 de $21.600.
    rerender(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[pagoDe(10000)]}
        loadingPagosPrevios={false}
        onConfirmar={vi.fn()}
        modoEntregaTransportista
        onEntregarSinPago={vi.fn()}
        onClose={vi.fn()}
        guardando={false}
      />,
    )

    // El saldo (21.600 - 10.000), no el total. Ese era el bug.
    await waitFor(() => expect(inputMonto().value).toBe('11.600'))
    // Y por lo tanto el botón de cobrar queda usable, sin retipear nada.
    expect(screen.queryByText(/excede el saldo pendiente/i)).toBeNull()
  })

  it('sin pagos previos sugiere el total entero', async () => {
    renderModal([], false)
    await waitFor(() => expect(inputMonto().value).toBe('21.600'))
  })
})

/**
 * Anular un pago de una caja cerrada.
 *
 * EL INCIDENTE: `eliminarPago` era un DELETE pelado. Ya existía un guard para
 * INSERT/UPDATE de pagos con fecha cerrada (mig 165), pero el DELETE quedaba
 * libre: se vació plata de rendiciones ya confirmadas 15 veces, por $936.100.
 * La mig 181 lo rechaza en la base; acá el botón se apaga para que el admin vea
 * por qué en vez de comerse un error crudo de Postgres.
 */
describe('ModalPagoPedido — anular pago', () => {
  afterEach(() => { fechaMinimaMock = undefined; cajasPorCobrador = null })

  const renderConAnular = (pago: PagoDBWithUsuario) => {
    const onAnularPago = vi.fn()
    render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[pago]}
        onConfirmar={vi.fn()}
        onAnularPago={onAnularPago}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    return onAnularPago
  }

  it('con la caja abierta se puede anular', () => {
    fechaMinimaMock = '2026-08-01'
    const onAnularPago = renderConAnular(pagoDe(5000, '2026-08-08'))

    const boton = screen.getByRole('button', { name: /anular pago/i }) as HTMLButtonElement
    expect(boton.disabled).toBe(false)
    boton.click()
    expect(onAnularPago).toHaveBeenCalledWith('1')
  })

  it('con la caja cerrada el botón queda apagado y no llama al handler', () => {
    // La caja está cerrada hasta el 09/08; el pago es del 08.
    fechaMinimaMock = '2026-08-10'
    const onAnularPago = renderConAnular(pagoDe(5000, '2026-08-08'))

    const boton = screen.getByRole('button', { name: /anular pago/i }) as HTMLButtonElement
    expect(boton.disabled).toBe(true)
    boton.click()
    expect(onAnularPago).not.toHaveBeenCalled()
  })

  it('explica por qué no se puede, en vez de apagarse en silencio', () => {
    fechaMinimaMock = '2026-08-10'
    renderConAnular(pagoDe(5000, '2026-08-08'))

    expect(
      screen.getByRole('button', { name: /anular pago/i }).getAttribute('title'),
    ).toMatch(/caja de quien lo cobró ya está cerrada ese día/i)
  })

  // D6 (T5): la caja que traba es la de quien cobró el pago, como en el server.
  it('mira la caja de quien cobró: la de A cerrada no traba un cobro de B', () => {
    cajasPorCobrador = { 'chofer-a': '2026-08-10' }
    const onAnularPago = vi.fn()
    render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[
          { ...pagoDe(5000, '2026-08-08'), id: '1', cobrado_por: 'chofer-a' },
          { ...pagoDe(3000, '2026-08-08'), id: '2', cobrado_por: 'chofer-b' },
        ]}
        onConfirmar={vi.fn()}
        onAnularPago={onAnularPago}
        onEditarFormaPago={vi.fn()}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    const [deA, deB] = screen.getAllByRole('button', { name: /anular pago/i }) as HTMLButtonElement[]
    expect(deA.disabled).toBe(true)
    expect(deB.disabled).toBe(false)
    const [formaA, formaB] = screen.getAllByRole('combobox', { name: 'Editar forma de pago' }) as HTMLSelectElement[]
    expect(formaA.disabled).toBe(true)
    expect(formaB.disabled).toBe(false)
  })

  it('sin ninguna rendición cerrada no bloquea nada', () => {
    fechaMinimaMock = undefined
    const onAnularPago = renderConAnular(pagoDe(5000, '2026-03-01'))

    expect((screen.getByRole('button', { name: /anular pago/i }) as HTMLButtonElement).disabled).toBe(false)
    screen.getByRole('button', { name: /anular pago/i }).click()
    expect(onAnularPago).toHaveBeenCalled()
  })
})

/**
 * COB-2 (#1512, mig 479): un pago que es saldo a favor del cliente aplicado a la boleta
 * (de_saldo_a_favor, a_cuenta o un pedazo) no se anula: el server rechaza el DELETE.
 * Se quita de la boleta y vuelve a ser crédito suelto, y eso no mueve la caja del día.
 */
describe('ModalPagoPedido — quitar de la boleta el saldo a favor aplicado (COB-2)', () => {
  afterEach(() => { fechaMinimaMock = undefined })

  const renderConAcciones = (pago: PagoDBWithUsuario, conQuitar = true) => {
    const onAnularPago = vi.fn()
    const onQuitarDeBoleta = vi.fn().mockResolvedValue(undefined)
    render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[pago]}
        onConfirmar={vi.fn()}
        onAnularPago={onAnularPago}
        onQuitarDeBoleta={conQuitar ? onQuitarDeBoleta : undefined}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    return { onAnularPago, onQuitarDeBoleta }
  }
  const confirmarQuitar = async (): Promise<void> => {
    fireEvent.click(await screen.findByRole('button', { name: 'Sí, quitar' }))
  }
  const aplicado = (extra: Partial<PagoDBWithUsuario>): PagoDBWithUsuario =>
    ({ ...pagoDe(5000, '2026-08-08'), pedido_id: '4625', ...extra }) as PagoDBWithUsuario

  it('un pago de_saldo_a_favor llama a onQuitarDeBoleta y no a onAnularPago', async () => {
    const { onAnularPago, onQuitarDeBoleta } = renderConAcciones(aplicado({ de_saldo_a_favor: true }))

    expect(screen.queryByRole('button', { name: /anular pago/i })).toBeNull()
    const boton = screen.getByRole('button', { name: 'Quitar de la boleta' })
    expect(boton.getAttribute('title')).toBe('Quitar de esta boleta: vuelve a saldo a favor del cliente')
    fireEvent.click(boton)
    await confirmarQuitar()
    expect(onQuitarDeBoleta).toHaveBeenCalledWith('1')
    expect(onAnularPago).not.toHaveBeenCalled()
  })

  // #1721: un adelanto de sueldo no vuelve a saldo a favor: vuelve a la cuenta del empleado.
  it('quitar un adelanto dice que vuelve a la cuenta del empleado, no a saldo a favor', async () => {
    const { onQuitarDeBoleta } = renderConAcciones(aplicado({ a_cuenta: true, forma_pago: 'adelanto_sueldo' }))

    const boton = screen.getByRole('button', { name: 'Quitar de la boleta' })
    expect(boton.getAttribute('title')).toBe('Quitar de esta boleta: el adelanto vuelve a la cuenta del empleado y deja de debérselo')
    fireEvent.click(boton)
    const dialogo = await screen.findByRole('dialog', { name: /quitar de la boleta/i })
    expect(dialogo.textContent).toMatch(/vuelve a la cuenta del empleado y deja de debérselo/)
    expect(dialogo.textContent).not.toMatch(/saldo a favor del cliente:/)
    await confirmarQuitar()
    expect(onQuitarDeBoleta).toHaveBeenCalledWith('1')
  })

  // 1544-b3: en la ficha del cliente el «Quitar» se confirma; acá iba directo.
  it('«Quitar» pide confirmar y no hace nada hasta que se confirma', async () => {
    const { onQuitarDeBoleta } = renderConAcciones(aplicado({ de_saldo_a_favor: true }))

    fireEvent.click(screen.getByRole('button', { name: 'Quitar de la boleta' }))
    const dialogo = await screen.findByRole('dialog', { name: /quitar de la boleta/i })
    expect(onQuitarDeBoleta).not.toHaveBeenCalled()
    expect(dialogo.textContent).toMatch(/vuelve a saldo a favor del cliente/i)

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onQuitarDeBoleta).not.toHaveBeenCalled()
  })

  it('un pago a cuenta o un pedazo también se quitan, no se anulan', async () => {
    for (const marca of [{ a_cuenta: true }, { pago_origen_id: '9' }]) {
      const { onAnularPago, onQuitarDeBoleta } = renderConAcciones(aplicado(marca))
      fireEvent.click(screen.getByRole('button', { name: 'Quitar de la boleta' }))
      await confirmarQuitar()
      expect(onQuitarDeBoleta).toHaveBeenCalledWith('1')
      expect(onAnularPago).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('no se apaga con la caja cerrada: quitarlo no mueve plata del día', async () => {
    fechaMinimaMock = '2026-08-10'
    const { onQuitarDeBoleta } = renderConAcciones(aplicado({ de_saldo_a_favor: true }))

    const boton = screen.getByRole('button', { name: 'Quitar de la boleta' }) as HTMLButtonElement
    expect(boton.disabled).toBe(false)
    fireEvent.click(boton)
    await confirmarQuitar()
    expect(onQuitarDeBoleta).toHaveBeenCalledWith('1')
  })

  it('sin onQuitarDeBoleta no se muestra ningún botón para ese pago', () => {
    renderConAcciones(aplicado({ de_saldo_a_favor: true }), false)

    expect(screen.queryByRole('button', { name: 'Quitar de la boleta' })).toBeNull()
    expect(screen.queryByRole('button', { name: /anular pago/i })).toBeNull()
  })

  it('un cobro común de la boleta sigue con onAnularPago', () => {
    const { onAnularPago, onQuitarDeBoleta } = renderConAcciones(aplicado({}))

    expect(screen.queryByRole('button', { name: 'Quitar de la boleta' })).toBeNull()
    screen.getByRole('button', { name: /anular pago/i }).click()
    expect(onAnularPago).toHaveBeenCalledWith('1')
    expect(onQuitarDeBoleta).not.toHaveBeenCalled()
  })
})

/**
 * #1538: el crédito de una nota de crédito en la boleta. B4: no se rotula "Saldo a favor
 * aplicado" (el trigger lo marca igual cuando la NC baja su propia boleta), va con su rótulo.
 * B2: uno de antes de la 479, sin marcas (los pagos 6492 y 6829), también se quita de la boleta.
 */
describe('ModalPagoPedido — el crédito de una nota de crédito (#1538)', () => {
  const renderCon = (pagos: PagoDBWithUsuario[]) => {
    const onAnularPago = vi.fn()
    const onQuitarDeBoleta = vi.fn().mockResolvedValue(undefined)
    render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={pagos}
        onConfirmar={vi.fn()}
        onAnularPago={onAnularPago}
        onQuitarDeBoleta={onQuitarDeBoleta}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    return { onAnularPago, onQuitarDeBoleta }
  }
  const pagoNC = (extra: Partial<PagoDBWithUsuario> = {}): PagoDBWithUsuario =>
    ({ ...pagoDe(3000, '2026-08-08'), forma_pago: 'nota_credito', nota_credito_id: '24', pedido_id: '4625', ...extra }) as PagoDBWithUsuario

  it('B4: la NC aplicada a la boleta dice "Nota de crédito aplicada", no "Saldo a favor aplicado"', () => {
    renderCon([pagoNC({ de_saldo_a_favor: true })])

    expect(screen.getByText(/^Nota de crédito aplicada:/)).toBeInTheDocument()
    expect(screen.queryByText(/Saldo a favor aplicado/)).toBeNull()
  })

  it('B4: un saldo a favor de verdad sigue con su rótulo, al lado del de la NC', () => {
    renderCon([
      pagoNC({ id: '2', de_saldo_a_favor: true } as Partial<PagoDBWithUsuario>),
      ({ ...pagoDe(500, '2026-08-08'), id: '3', pedido_id: '4625', de_saldo_a_favor: true }) as unknown as PagoDBWithUsuario,
    ])

    expect(screen.getByText(/^Saldo a favor aplicado:/)).toHaveTextContent('500')
    expect(screen.getByText(/^Nota de crédito aplicada:/)).toHaveTextContent('3.000')
  })

  it('B2: una NC de antes de la 479, sin marcas, se quita de la boleta y no se anula', async () => {
    const { onAnularPago, onQuitarDeBoleta } = renderCon([
      pagoNC({ de_saldo_a_favor: false, a_cuenta: false, pago_origen_id: null } as Partial<PagoDBWithUsuario>),
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Quitar de la boleta' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sí, quitar' }))
    expect(onQuitarDeBoleta).toHaveBeenCalledWith('1')
    expect(onAnularPago).not.toHaveBeenCalled()
  })
})

describe('ModalPagoPedido — modo sólo anulación (#1080)', () => {
  const renderBaja = (estado: string) =>
    render(
      <ModalPagoPedido
        pedido={{ ...pedido, estado, total: 0 } as unknown as PedidoDB}
        pagosPrevios={[pagoDe(5000)]}
        onConfirmar={vi.fn()}
        onAnularPago={vi.fn()}
        soloAnulacion
        onClose={vi.fn()}
        guardando={false}
      />,
    )

  it('un cancelado avisa que está cancelado', () => {
    renderBaja('cancelado')
    expect(screen.getByText(/Este pedido está/).textContent).toMatch(/está cancelado\./)
  })
})

describe('ModalPagoPedido — la carga de los pagos previos (#1453)', () => {
  it('mientras cargan los pagos previos no deja cobrar, aunque ya haya un monto', () => {
    renderModal([], true)

    // En ese rato pagosPrevios es [] y el saldo mostrado es el total de la boleta.
    fireEvent.change(inputMonto(), { target: { value: '5000' } })

    expect(screen.getByRole('button', { name: /^entregar y registrar pago$/i })).toBeDisabled()
  })

  it('con los pagos cargados, el mismo monto sí deja cobrar', () => {
    renderModal([], false)

    fireEvent.change(inputMonto(), { target: { value: '5000' } })

    expect(screen.getByRole('button', { name: /^entregar y registrar pago$/i })).toBeEnabled()
  })

  it('si la recarga falló, la lista que queda se marca como desactualizada', () => {
    const { rerender } = render(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[pagoDe(5000)]}
        pagosPreviosFallaron={false}
        onConfirmar={vi.fn()}
        onClose={vi.fn()}
        guardando={false}
      />,
    )
    expect(screen.queryByText(/Desactualizada/)).toBeNull()

    rerender(
      <ModalPagoPedido
        pedido={pedido}
        pagosPrevios={[pagoDe(5000)]}
        pagosPreviosFallaron
        onConfirmar={vi.fn()}
        onClose={vi.fn()}
        guardando={false}
      />,
    )

    expect(screen.getByText(/Desactualizada/)).toBeTruthy()
    expect(screen.getByText(/Pagos previos \(1\)/)).toBeTruthy()
  })
})

