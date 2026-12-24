import { describe, expect, it } from 'vitest'
import { camionesSalieronAl, hayQuePreguntarPorCamiones, tieneQueHaber, vendidoEnDeposito, type ProductoPlanillaControlStock } from './controlStockDeposito'

const prod = (stock: number, vendido: number, camiones: number): ProductoPlanillaControlStock => ({
  producto_id: 1, codigo: 'A', nombre: 'Cola', categoria: null,
  stock, vendido_en_deposito: vendido, tiene_que_haber: stock + vendido, en_camiones_de_hoy: camiones,
})

describe('lo que tiene que haber en el depósito', () => {
  // De 100: 40 libres, 30 vendidos sin salir y 30 en el camión de hoy.
  it.each([
    ['ya salieron: lo de los camiones no está', true, 30, 70],
    ['todavía no: lo de los camiones sigue en el piso', false, 60, 100],
  ])('%s', (_, salieron, vendido, total) => {
    const p = prod(40, 30, 30)
    expect(vendidoEnDeposito(p, salieron)).toBe(vendido)
    expect(tieneQueHaber(p, salieron)).toBe(total)
    expect(p.stock + vendidoEnDeposito(p, salieron)).toBe(tieneQueHaber(p, salieron))
  })

  it('sin nada en los camiones, la respuesta no cambia la cuenta', () => {
    const p = prod(60, 40, 0)
    expect(tieneQueHaber(p, true)).toBe(100)
    expect(tieneQueHaber(p, false)).toBe(100)
  })

  it.each([
    ['«Todavía no», el mismo día', false, '2026-12-22', false],
    ['«Todavía no», al otro día: esos ya salieron, y los de hoy son otros', false, '2026-12-23', true],
    ['«Ya salieron», el mismo día', true, '2026-12-22', true],
    ['«Ya salieron», al otro día', true, '2026-12-23', true],
  ])('%s', (_, camionesSalieron, hoy, esperado) => {
    expect(camionesSalieronAl(hoy, { dia: '2026-12-22', camionesSalieron })).toBe(esperado)
  })

  it('se pregunta sólo si algo de lo elegido va en los camiones de hoy', () => {
    expect(hayQuePreguntarPorCamiones([prod(10, 5, 0), prod(3, 0, 0)])).toBe(false)
    expect(hayQuePreguntarPorCamiones([prod(10, 5, 0), prod(3, 0, 1)])).toBe(true)
    expect(hayQuePreguntarPorCamiones([])).toBe(false)
  })
})
