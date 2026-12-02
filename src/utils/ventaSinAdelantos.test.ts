import { describe, it, expect } from 'vitest'
import {
  FILTRO_ADELANTOS_DEFAULT,
  filasPreventistasSegunAdelantos,
  filtroAdelantosDe,
  sacaAdelantos,
  totalAdelantos,
  vendedoresGerencialSegunAdelantos,
  ventaSegunAdelantos,
} from './ventaSinAdelantos'

// El ejemplo del issue #1727: un preventista vende $ 100.000 a clientes y $ 10.000 a un empleado
// pagado con adelanto. Por defecto $ 110.000; sin adelantos, $ 100.000.
describe('ventaSinAdelantos (#1727)', () => {
  it('por defecto incluye lo pagado con adelanto (decisión del dueño 28/11)', () => {
    expect(FILTRO_ADELANTOS_DEFAULT).toBe('incluir')
    expect(sacaAdelantos(FILTRO_ADELANTOS_DEFAULT)).toBe(false)
    expect(ventaSegunAdelantos({ venta: 110000, pedidos: 5, ventaAdelanto: 10000, pedidosSoloAdelanto: 1 }, 'incluir'))
      .toEqual({ venta: 110000, pedidos: 5 })
  })

  it('sacándolo resta la venta pagada con adelanto y las boletas pagadas enteras así', () => {
    expect(ventaSegunAdelantos({ venta: 110000, pedidos: 5, ventaAdelanto: 10000, pedidosSoloAdelanto: 1 }, 'sacar'))
      .toEqual({ venta: 100000, pedidos: 4 })
  })

  it('una boleta pagada en parte con adelanto sigue contando como pedido: sale sólo su parte', () => {
    // $ 1.000 con $ 400 de adelanto: el server manda 400 y 0 boletas pagadas enteras.
    expect(ventaSegunAdelantos({ venta: 1000, pedidos: 1, ventaAdelanto: 400, pedidosSoloAdelanto: 0 }, 'sacar'))
      .toEqual({ venta: 600, pedidos: 1 })
  })

  it('una respuesta de antes de #1727 (sin los campos) no resta nada', () => {
    expect(ventaSegunAdelantos({ venta: 500, pedidos: 2 }, 'sacar')).toEqual({ venta: 500, pedidos: 2 })
    expect(ventaSegunAdelantos({ venta: 500, pedidos: 2, ventaAdelanto: null, pedidosSoloAdelanto: null }, 'sacar'))
      .toEqual({ venta: 500, pedidos: 2 })
  })

  it('redondea al centavo', () => {
    expect(ventaSegunAdelantos({ venta: 0.3, pedidos: 1, ventaAdelanto: 0.1 }, 'sacar').venta).toBe(0.2)
  })

  it('filtroAdelantosDe: sólo «sacar» saca; lo demás es el default', () => {
    expect(filtroAdelantosDe('sacar')).toBe('sacar')
    expect(filtroAdelantosDe('incluir')).toBe('incluir')
    expect(filtroAdelantosDe('cualquiera')).toBe('incluir')
    expect(filtroAdelantosDe(null)).toBe('incluir')
  })

  it('totalAdelantos suma lo pagado con adelanto de las filas', () => {
    expect(totalAdelantos([{ a: 10000 }, { a: 400.1 }, { a: undefined }], (f) => f.a)).toBe(10400.1)
  })

  describe('Por Preventista', () => {
    const filas = [
      { id: 'p1', totalVentas: 111500, cantidadPedidos: 4, totalPagado: 100600, totalPendiente: 0, ventasAdelanto: 10900, pedidosSoloAdelanto: 2 },
      { id: 'p2', totalVentas: 2500, cantidadPedidos: 2, totalPagado: 1000, totalPendiente: 0, ventasAdelanto: 1600, pedidosSoloAdelanto: 1 },
      { id: 'e', totalVentas: 500, cantidadPedidos: 1, totalPagado: 0, totalPendiente: 0, ventasAdelanto: 500, pedidosSoloAdelanto: 1 },
    ]

    it('por defecto devuelve las mismas filas', () => {
      expect(filasPreventistasSegunAdelantos(filas, 'incluir')).toBe(filas)
    })

    it('sacándolo resta, no toca Pagado ni Pendiente y saca a quien sólo vendió con adelanto', () => {
      const r = filasPreventistasSegunAdelantos(filas, 'sacar')
      expect(r.map((f) => [f.id, f.totalVentas, f.cantidadPedidos, f.totalPagado])).toEqual([
        ['p1', 100600, 2, 100600],
        ['p2', 900, 1, 1000],
      ])
    })
  })

  describe('el gerencial', () => {
    it('cambia sólo la venta y los pedidos de cada vendedor', () => {
      const v = [{ id: 'p1', venta: 110000, pedidos: 5, margen_comercial: 40000, venta_adelanto: 10000, pedidos_solo_adelanto: 1 }]
      expect(vendedoresGerencialSegunAdelantos(v, 'incluir')).toBe(v)
      expect(vendedoresGerencialSegunAdelantos(v, 'sacar')).toEqual([
        { id: 'p1', venta: 100000, pedidos: 4, margen_comercial: 40000, venta_adelanto: 10000, pedidos_solo_adelanto: 1 },
      ])
    })
  })
})
