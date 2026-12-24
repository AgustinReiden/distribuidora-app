import { describe, expect, it } from 'vitest'
import { armarPreviewControlStock, buscarProductoControlStock } from './controlStockPreview'
import type { ProductoPlanillaControlStock } from './controlStockDeposito'
import type { ControlStockRow } from './excel'

const fila = (over: Partial<ControlStockRow>): ControlStockRow =>
  ({ codigo: null, nombre: null, stockReal: 0, stockPlanilla: 0, tieneQueHaber: 0, ...over })

const prod = (
  id: number, nombre: string, stock: number, codigo: string | null = null, vendido = 0, camiones = 0,
): ProductoPlanillaControlStock => ({
  producto_id: id, nombre, codigo, categoria: null,
  stock, vendido_en_deposito: vendido, tiene_que_haber: stock + vendido, en_camiones_de_hoy: camiones,
})

describe('armarPreviewControlStock', () => {
  it('60 libres y 40 vendidos sin salir, se cuentan 100: no hay nada que ajustar', () => {
    const r = armarPreviewControlStock(
      [fila({ codigo: 'A', stockPlanilla: 60, tieneQueHaber: 100, stockReal: 100 })], [prod(1, 'Agua', 60, 'A', 40)], true,
    )
    expect(r).toMatchObject({ cambios: [], recontar: [], sinCambio: 1 })
  })

  it('mismo caso, se cuentan 97: faltan 3, y el stock pasa de 60 a 57', () => {
    const { cambios } = armarPreviewControlStock(
      [fila({ codigo: 'A', stockPlanilla: 60, tieneQueHaber: 100, stockReal: 97 })], [prod(1, 'Agua', 60, 'A', 40)], true,
    )
    expect(cambios).toEqual([expect.objectContaining({
      tieneQueHaber: 100, stockPlanilla: 60, diferencia: -3, stockActual: 60, stockNuevo: 57, quedaNegativo: false,
    })])
  })

  it('#1254: se descarga con 12, se cuentan 10 y se venden 3 → queda en 7, no en 10', () => {
    // La venta bajó el stock a 9 y subió lo vendido sin salir a 3: sigue teniendo que haber 12.
    const r = armarPreviewControlStock(
      [fila({ codigo: 'A', stockPlanilla: 12, tieneQueHaber: 12, stockReal: 10 })], [prod(1, 'Agua', 9, 'A', 3)], true,
    )
    expect(r.recontar).toEqual([])
    expect(r.cambios).toEqual([expect.objectContaining({ diferencia: -2, stockActual: 9, stockNuevo: 7, quedaNegativo: false })])
  })

  it('un pedido cancelado en el medio tampoco cambia el resultado', () => {
    const { cambios, recontar } = armarPreviewControlStock(
      [fila({ codigo: 'A', stockPlanilla: 60, tieneQueHaber: 100, stockReal: 97 })], [prod(1, 'Agua', 100, 'A', 0)], true,
    )
    expect(recontar).toEqual([])
    expect(cambios[0]).toMatchObject({ diferencia: -3, stockNuevo: 97 })
  })

  it.each([
    ['entró una compra de 50', 150, 0, 150],
    ['entraron 50 y se vendieron 50: el stock quedó igual', 100, 50, 150],
    ['salió el camión con 40', 60, 0, 60],
  ])('%s: no se aplica y se pide recontar, contado lo que sea', (_, stock, vendido, ahora) => {
    for (const stockReal of [97, 100, 150]) {
      const r = armarPreviewControlStock(
        [fila({ codigo: 'A', stockPlanilla: 100, tieneQueHaber: 100, stockReal }), fila({ codigo: 'B', stockPlanilla: 30, tieneQueHaber: 30, stockReal: 28 })],
        [prod(1, 'Agua', stock, 'A', vendido), prod(2, 'Birra', 30, 'B')],
        true,
      )
      expect(r.recontar).toEqual([{ producto: expect.objectContaining({ producto_id: 1 }), tieneQueHaber: 100, tieneQueHaberAhora: ahora }])
      expect(r.cambios.map(c => c.producto.producto_id)).toEqual([2])
      expect(r.sinCambio).toBe(0)
    }
  })

  it('con los camiones de hoy sin salir, lo que llevan cuenta; si se entregó en el medio, a recontar', () => {
    const planilla = [fila({ codigo: 'A', stockPlanilla: 60, tieneQueHaber: 100, stockReal: 97 })]
    expect(armarPreviewControlStock(planilla, [prod(1, 'Agua', 60, 'A', 0, 40)], false).cambios[0]).toMatchObject({ diferencia: -3, stockNuevo: 57 })
    expect(armarPreviewControlStock(planilla, [prod(1, 'Agua', 60, 'A', 0, 0)], false).recontar).toHaveLength(1)
  })

  it('si falta más que el stock libre, se marca (la RPC no lo aplica)', () => {
    const { cambios } = armarPreviewControlStock(
      [fila({ codigo: 'A', stockPlanilla: 60, tieneQueHaber: 100, stockReal: 30 })], [prod(1, 'Agua', 60, 'A', 40)], true,
    )
    expect(cambios[0]).toMatchObject({ stockNuevo: -10, quedaNegativo: true })
  })

  it('un producto en dos filas va a repetidos y no a cambios', () => {
    const r = armarPreviewControlStock(
      [fila({ codigo: 'A', tieneQueHaber: 10, stockReal: 8 }), fila({ nombre: 'agua', tieneQueHaber: 10, stockReal: 7 })],
      [prod(1, 'Agua', 10, 'A')], true,
    )
    expect(r.cambios).toEqual([])
    expect(r.repetidos).toEqual([{ producto: expect.objectContaining({ producto_id: 1 }), filas: 2 }])
  })

  it('el código de un producto con el nombre de otro no se le carga a ninguno', () => {
    const corrida = fila({ codigo: 'B', nombre: 'Agua', tieneQueHaber: 10, stockReal: 8 })
    const r = armarPreviewControlStock([corrida], [prod(1, 'Agua', 10, 'A'), prod(2, 'Birra', 10, 'B')], true)
    expect(r.codigosDeOtro).toEqual([{ fila: corrida, producto: expect.objectContaining({ nombre: 'Birra' }) }])
    expect(r.cambios).toEqual([])
    expect(r.recontar).toEqual([])
  })

  it('lo que no se puede asociar a un producto queda aparte', () => {
    const r = armarPreviewControlStock([fila({ codigo: 'ZZ', nombre: 'Nada', stockReal: 3 })], [prod(1, 'Agua', 10, 'A')], true)
    expect(r.sinAsociar).toHaveLength(1)
    expect(r.cambios).toEqual([])
  })
})

describe('buscarProductoControlStock', () => {
  const productos = [prod(1, 'Agua  Mineral', 1, 'A'), prod(2, 'Birra', 1, null)]

  it('por código si el nombre es el suyo, sin mirar mayúsculas ni espacios', () => {
    expect(buscarProductoControlStock({ codigo: ' a', nombre: ' AGUA mineral ' }, productos)).toMatchObject({ producto: { producto_id: 1 }, esDeOtro: false })
    expect(buscarProductoControlStock({ codigo: 'A', nombre: null }, productos)).toMatchObject({ producto: { producto_id: 1 }, esDeOtro: false })
  })

  it('con el código de uno y el nombre de otro, avisa que es de otro', () => {
    expect(buscarProductoControlStock({ codigo: 'A', nombre: 'otra cosa' }, productos)).toMatchObject({ producto: { producto_id: 1 }, esDeOtro: true })
  })

  it('sin código, o con uno que no existe, por nombre', () => {
    expect(buscarProductoControlStock({ codigo: 'X', nombre: '  birra ' }, productos)).toMatchObject({ producto: { producto_id: 2 }, esDeOtro: false })
    expect(buscarProductoControlStock({ codigo: 'X', nombre: null }, productos)).toBeUndefined()
  })
})
