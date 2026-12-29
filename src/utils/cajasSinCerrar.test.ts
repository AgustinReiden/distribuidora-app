import { afterEach, describe, expect, it, vi } from 'vitest'
import { filtrosDeCajasSinCerrar, leerCajasSinCerrar, quedaSinControlar, textoCajasSinCerrar } from './cajasSinCerrar'

const FILA = {
  sucursal_id: 1, sucursal: 'Tucumán', cierra_desde: '2027-01-04', cantidad: 4,
  mas_vieja: '2027-01-04', dias_mas_vieja: 7, ultima_cerrada: null,
}
const texto = (over: Record<string, unknown> = {}) => textoCajasSinCerrar(leerCajasSinCerrar([{ ...FILA, ...over }]))

describe('textoCajasSinCerrar', () => {
  it('dice cuántas, desde la más vieja, y la última cerrada', () => {
    expect(texto()).toBe('Tucumán: 4 cajas sin cerrar desde el 04/01/2027 · última cerrada: nunca')
    expect(texto({ cantidad: 1, mas_vieja: '2027-01-08', ultima_cerrada: '2027-01-07' }))
      .toBe('Tucumán: 1 caja sin cerrar desde el 08/01/2027 · última cerrada: 07/01/2027')
  })

  it('sin fecha de arranque o sin ninguna, no hay aviso', () => {
    expect(texto({ cierra_desde: null })).toBeNull()
    expect(texto({ cantidad: 0, mas_vieja: null })).toBeNull()
  })

  it('sin fila (no es de la oficina, o la función no está) tampoco', () => {
    for (const data of [null, undefined, []]) expect(textoCajasSinCerrar(leerCajasSinCerrar(data))).toBeNull()
  })
})

describe('filtrosDeCajasSinCerrar', () => {
  afterEach(() => { vi.useRealTimers() })

  it('va hasta hace 3 días, como la cuenta del server: las de ayer y anteayer no entran en el aviso', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // De noche en Argentina ya es el día siguiente en UTC: manda el día argentino.
    vi.setSystemTime(new Date('2027-01-11T22:30:00-03:00'))
    expect(filtrosDeCajasSinCerrar('2027-01-04')).toEqual(
      { fechaDesde: '2027-01-04', fechaHasta: '2027-01-08', transportistaFiltro: '', estadoFiltro: 'sin_cerrar' })
  })
})

describe('quedaSinControlar', () => {
  const caja = (fecha: string, estado = 'pendiente') => ({ fecha, estado })
  it('una pendiente de antes de la fecha, sí; desde ese día, no', () => {
    expect(quedaSinControlar(caja('2027-01-03'), '2027-01-04')).toBe(true)
    expect(quedaSinControlar(caja('2027-01-04'), '2027-01-04')).toBe(false)
  })
  it('una vieja con diferencia no se esconde', () => {
    expect(quedaSinControlar(caja('2027-01-02', 'disconformidad'), '2027-01-04')).toBe(false)
  })
  it('sin fecha, nada cambia', () => {
    expect(quedaSinControlar(caja('2020-01-01'), null)).toBe(false)
    expect(quedaSinControlar(caja('2020-01-01'), undefined)).toBe(false)
  })
})
