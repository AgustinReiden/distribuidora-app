/**
 * Tests de `useEntregaParada` — el cierre del modal de cobranza.
 *
 * El bug que cubren (Taco Pozo, 08/08/2026): el chofer cobraba, veía "Pago
 * registrado", y la parada le seguía apareciendo impaga y sin entregar.
 *
 * `pedidoParaCobrar` es una foto sacada al ABRIR el modal. Al cerrarlo se
 * llamaba a `onMarcarEntregado` con esa foto, donde `monto_pagado` seguía en 0.
 * El contenedor mira `estado_pago` para decidir: si no está pagado, en vez de
 * confirmar la entrega vuelve a abrir el modal de cobranza. Resultado: cobro
 * asentado en la base, parada pendiente en pantalla, y un loop.
 *
 * La regla que hay que sostener: al cerrar con un cobro exitoso, el pedido que
 * se manda ya tiene que reflejar lo cobrado.
 */
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useEntregaParada, type PedidoConCliente, type DatosPago } from './useEntregaParada'

const pedido = (over: Partial<PedidoConCliente> = {}): PedidoConCliente => ({
  id: '4625',
  total: 21600,
  monto_pagado: 0,
  estado: 'asignado',
  estado_pago: 'pendiente',
  cliente: { id: '1', nombre_fantasia: 'SABRI ARIAS' },
  items: [],
  ...over,
} as unknown as PedidoConCliente)

const datosPago = (monto: number): DatosPago => ({
  clienteId: '1', pedidoId: '4625', monto, formaPago: 'efectivo',
  referencia: '', notas: '', fecha: '2026-08-08',
})

function setup() {
  const onMarcarEntregado = vi.fn()
  const onRegistrarPago = vi.fn().mockResolvedValue({ id: '1', monto: 0 })
  const { result } = renderHook(() =>
    useEntregaParada({ onMarcarEntregado, onRegistrarPago }),
  )
  return { onMarcarEntregado, onRegistrarPago, result }
}

describe('useEntregaParada — cierre del modal de cobranza', () => {
  it('al cobrar el total, marca entregado con el pedido YA pagado', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPago(datosPago(21600)) })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado).toHaveBeenCalledTimes(1)
    // Sin esto el contenedor reabre el modal de cobranza en vez de entregar.
    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({
      id: '4625', estado_pago: 'pagado', monto_pagado: 21600,
    })
  })

  it('suma las lineas de un pago dividido (una llamada por forma de pago)', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPago(datosPago(10000)) })
    await act(async () => { await result.current.confirmarPago(datosPago(11600)) })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({
      estado_pago: 'pagado', monto_pagado: 21600,
    })
  })

  it('cobro parcial: entrega marcada como parcial, no como pagada', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPago(datosPago(10000)) })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({
      estado_pago: 'parcial', monto_pagado: 10000,
    })
  })

  it('parte sobre un pedido que ya venia con un pago previo', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido({ monto_pagado: 1600, estado_pago: 'parcial' })))
    await act(async () => { await result.current.confirmarPago(datosPago(20000)) })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({
      estado_pago: 'pagado', monto_pagado: 21600,
    })
  })

  it('si se cierra sin cobrar, no marca entregado', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido()))
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado).not.toHaveBeenCalled()
  })

  it('no arrastra lo cobrado de una parada a la siguiente', async () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPago(datosPago(21600)) })
    act(() => result.current.cerrarModalPago())

    // Segunda parada, mismo monto de pedido, cobro parcial
    act(() => result.current.marcarEntregado(pedido({ id: '4626' })))
    await act(async () => { await result.current.confirmarPago(datosPago(5000)) })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado.mock.calls[1][0]).toMatchObject({
      id: '4626', estado_pago: 'parcial', monto_pagado: 5000,
    })
  })

  it('un pedido ya pagado va derecho a entregar, sin abrir cobranza', () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido({ estado_pago: 'pagado', monto_pagado: 21600 })))

    expect(result.current.pedidoParaCobrar).toBeNull()
    expect(onMarcarEntregado).toHaveBeenCalledTimes(1)
  })
})

/**
 * Una boleta impaga que no se puede cobrar se FRENA, no se entrega.
 *
 * `marcarEntregado` pedia `&& pedido.cliente` para abrir la cobranza, y cuando
 * faltaba el caso caia por abajo: la parada se marcaba entregada sin pasar por
 * el cobro y sin registrar un peso. El chofer la veia en verde y seguia viaje.
 * No es hipotetico: hay pedidos con `cliente_id` NULL, y el embed
 * `cliente:clientes(...)` tambien vuelve null si RLS tapa la fila.
 */
describe('useEntregaParada — parada sin datos de cliente', () => {
  it('NO entrega una boleta impaga si no puede abrir la cobranza', () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(pedido({ cliente: undefined })))

    expect(onMarcarEntregado).not.toHaveBeenCalled()
    expect(result.current.pedidoParaCobrar).toBeNull()
    expect(result.current.errorCobranza).toContain('4625')
  })

  it('si YA esta pagada, la falta de cliente no bloquea la entrega', () => {
    const { onMarcarEntregado, result } = setup()

    act(() => result.current.marcarEntregado(
      pedido({ cliente: undefined, estado_pago: 'pagado', monto_pagado: 21600 }),
    ))

    expect(onMarcarEntregado).toHaveBeenCalledTimes(1)
    expect(result.current.errorCobranza).toBeNull()
  })

  it('el error se puede limpiar para reintentar', () => {
    const { result } = setup()

    act(() => result.current.marcarEntregado(pedido({ cliente: undefined })))
    expect(result.current.errorCobranza).not.toBeNull()

    act(() => result.current.limpiarErrorCobranza())
    expect(result.current.errorCobranza).toBeNull()
  })
})

describe('useEntregaParada — cobro sin confirmar (#1410)', () => {
  it('si el cobro falla, avisa para que la pantalla vuelva a leer el recorrido', async () => {
    const onCobroSinConfirmar = vi.fn()
    const onRegistrarPago = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    const { result } = renderHook(() =>
      useEntregaParada({ onMarcarEntregado: vi.fn(), onRegistrarPago, onCobroSinConfirmar }),
    )

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => {
      await expect(result.current.confirmarPago(datosPago(21600))).rejects.toThrow('Sin conexión')
    })

    expect(onCobroSinConfirmar).toHaveBeenCalledTimes(1)
  })

  it('si el cobro sale bien, no hace falta releer nada', async () => {
    const onCobroSinConfirmar = vi.fn()
    const { result } = renderHook(() =>
      useEntregaParada({
        onMarcarEntregado: vi.fn(),
        onRegistrarPago: vi.fn().mockResolvedValue({ id: '1', monto: 0 }),
        onCobroSinConfirmar,
      }),
    )

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPago(datosPago(21600)) })

    expect(onCobroSinConfirmar).not.toHaveBeenCalled()
  })

  it('el saldo a cobrar sale de la lectura viva del recorrido, no de la foto', () => {
    let paradas = [pedido()]
    const { result, rerender } = renderHook(() =>
      useEntregaParada({ onMarcarEntregado: vi.fn(), onRegistrarPago: vi.fn(), paradas }),
    )

    act(() => result.current.marcarEntregado(pedido()))
    expect(result.current.saldoParaCobrar).toBe(21600)

    // El primer intento entró aunque no llegó la respuesta: la relectura lo trae.
    paradas = [pedido({ monto_pagado: 10000, estado_pago: 'parcial' })]
    rerender()

    expect(result.current.saldoParaCobrar).toBe(11600)
  })

  it('sin la parada en la lectura, el saldo es el de la foto', () => {
    const { result } = renderHook(() =>
      useEntregaParada({ onMarcarEntregado: vi.fn(), onRegistrarPago: vi.fn(), paradas: [] }),
    )

    act(() => result.current.marcarEntregado(pedido({ monto_pagado: 1600, estado_pago: 'parcial' })))

    expect(result.current.saldoParaCobrar).toBe(20000)
  })
})

describe('useEntregaParada — el cierre tras un cobro sin confirmar (#1410)', () => {
  const conClave = (monto: number, clientRequestId: string): DatosPago => ({ ...datosPago(monto), clientRequestId })

  it('un dividido reintentado no suma dos veces la línea que el server devolvió', async () => {
    const onMarcarEntregado = vi.fn()
    const onRegistrarPago = vi.fn()
      .mockResolvedValueOnce({ id: '1', monto: 6000 })
      .mockRejectedValueOnce(new Error('Sin conexión'))
      .mockResolvedValue({ id: '2', monto: 6000 })
    const { result } = renderHook(() => useEntregaParada({ onMarcarEntregado, onRegistrarPago }))

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => {
      await result.current.confirmarPago(conClave(6000, 'linea-0'))
      await expect(result.current.confirmarPago(conClave(6000, 'linea-1'))).rejects.toThrow()
      // Reintento: la línea 0 vuelve con su clave (el server la devuelve) y entra la 1.
      await result.current.confirmarPago(conClave(6000, 'linea-0'))
      await result.current.confirmarPago(conClave(6000, 'linea-1'))
    })
    act(() => result.current.cerrarModalPago())

    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({ monto_pagado: 12000, estado_pago: 'parcial' })
  })

  it('cierra con la lectura viva si sabe más que lo cobrado en la pasada', async () => {
    // Boleta de 21600: cobró 10000, entró sin respuesta; el chofer después cargó
    // 11600 con otro monto (otra clave). Lo cobrado en la pasada dice 11600.
    const onMarcarEntregado = vi.fn()
    const onRegistrarPago = vi.fn()
      .mockRejectedValueOnce(new Error('Sin conexión'))
      .mockResolvedValue({ id: '2', monto: 11600 })
    let paradas = [pedido()]
    const { result, rerender } = renderHook(() =>
      useEntregaParada({ onMarcarEntregado, onRegistrarPago, paradas }),
    )

    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => {
      await expect(result.current.confirmarPago(conClave(10000, 'a'))).rejects.toThrow()
      await result.current.confirmarPago(conClave(11600, 'b'))
    })
    paradas = [pedido({ monto_pagado: 21600, estado_pago: 'pagado' })]
    rerender()
    act(() => result.current.cerrarModalPago())

    // Con la foto sola daba parcial, y el contenedor le volvía a abrir el cobro.
    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({ monto_pagado: 21600, estado_pago: 'pagado' })
  })
})

describe('useEntregaParada — pago dividido en una sola llamada (COB-F-3)', () => {
  it('suma el dividido bajo su única clave y marca entregado con la boleta pagada', async () => {
    const onMarcarEntregado = vi.fn()
    const onRegistrarPagoDividido = vi.fn().mockResolvedValue({ id: '1', monto: 21600 })
    const { result } = renderHook(() => useEntregaParada({ onMarcarEntregado, onRegistrarPago: vi.fn(), onRegistrarPagoDividido }))
    const datos = {
      clienteId: '1', pedidoId: '4625', notas: '', fecha: '2026-08-08', clientRequestId: 'k-1',
      pagos: [{ formaPago: 'efectivo', monto: 10000 }, { formaPago: 'transferencia', monto: 11600 }],
    }

    // (en la pantalla real conviven el cobro simple y el dividido)
    act(() => result.current.marcarEntregado(pedido()))
    await act(async () => { await result.current.confirmarPagoDividido(datos) })
    // Un reintento con la misma clave (el server lo devuelve como replay) no se suma de nuevo.
    await act(async () => { await result.current.confirmarPagoDividido(datos) })
    act(() => result.current.cerrarModalPago())

    expect(onRegistrarPagoDividido).toHaveBeenCalledTimes(2)
    expect(onMarcarEntregado).toHaveBeenCalledTimes(1)
    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({ estado_pago: 'pagado', monto_pagado: 21600 })
  })

  it('si el cobro falla, avisa y propaga el error', async () => {
    const onCobroSinConfirmar = vi.fn()
    const onRegistrarPagoDividido = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    const { result } = renderHook(() => useEntregaParada({
      onMarcarEntregado: vi.fn(), onRegistrarPagoDividido, onCobroSinConfirmar,
    }))

    await act(async () => {
      await expect(result.current.confirmarPagoDividido({
        clienteId: '1', pedidoId: '4625', notas: '', fecha: '2026-08-08', clientRequestId: 'k-1',
        pagos: [{ formaPago: 'efectivo', monto: 1 }, { formaPago: 'tarjeta', monto: 2 }],
      })).rejects.toThrow('Sin conexión')
    })
    expect(onCobroSinConfirmar).toHaveBeenCalledTimes(1)
  })
})

describe('useEntregaParada — el cobro en el reparto (#1699)', () => {
  function setupReparto() {
    const onMarcarEntregado = vi.fn()
    const onEntregarSinCobrar = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useEntregaParada({ onMarcarEntregado, onRegistrarPago: vi.fn(), onEntregarSinCobrar }),
    )
    return { onMarcarEntregado, onEntregarSinCobrar, result }
  }

  it('la boleta de la parada queda paga (con el redondeo): sigue como un cobro y la entrega se confirma', async () => {
    const { onMarcarEntregado, onEntregarSinCobrar, result } = setupReparto()
    act(() => result.current.marcarEntregado(pedido({ total: 3571 } as Partial<PedidoConCliente>)))
    // El server dice que a la boleta de la parada no le queda nada.
    await act(async () => { await result.current.confirmarCobroReparto(0) })
    expect(onEntregarSinCobrar).not.toHaveBeenCalled()
    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({ estado_pago: 'pagado', monto_pagado: 3571 })
    expect(result.current.pedidoParaCobrar).toBeNull()
  })

  it('la contraboleta: cobró sólo la boleta anterior y la de hoy se entrega a cuenta corriente', async () => {
    const { onMarcarEntregado, onEntregarSinCobrar, result } = setupReparto()
    act(() => result.current.marcarEntregado(pedido({ total: 500 } as Partial<PedidoConCliente>)))
    // El cobro no tocó la boleta de la parada: no viene en la respuesta.
    await act(async () => { await result.current.confirmarCobroReparto(null) })
    expect(onMarcarEntregado).not.toHaveBeenCalled()
    expect(onEntregarSinCobrar).toHaveBeenCalledTimes(1)
    expect(onEntregarSinCobrar.mock.calls[0][0]).toMatchObject({ id: '4625' })
    expect(result.current.pedidoParaCobrar).toBeNull()
  })

  it('B5: el chofer no eligió la boleta de la parada pero lo de más la pagó por FIFO: se confirma como paga', async () => {
    const { onMarcarEntregado, onEntregarSinCobrar, result } = setupReparto()
    act(() => result.current.marcarEntregado(pedido({ total: 500 } as Partial<PedidoConCliente>)))
    await act(async () => { await result.current.confirmarCobroReparto(0) })
    expect(onEntregarSinCobrar).not.toHaveBeenCalled()
    expect(onMarcarEntregado.mock.calls[0][0]).toMatchObject({ estado_pago: 'pagado', monto_pagado: 500 })
  })

  it('lo de más pagó una parte de la boleta de la parada: se entrega a cuenta corriente', async () => {
    const { onMarcarEntregado, onEntregarSinCobrar, result } = setupReparto()
    act(() => result.current.marcarEntregado(pedido({ total: 500 } as Partial<PedidoConCliente>)))
    await act(async () => { await result.current.confirmarCobroReparto(200) })
    expect(onMarcarEntregado).not.toHaveBeenCalled()
    expect(onEntregarSinCobrar).toHaveBeenCalledTimes(1)
  })
})
