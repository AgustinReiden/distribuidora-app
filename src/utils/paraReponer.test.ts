import { describe, expect, it } from 'vitest'
import { diasQueAlcanza, productosParaReponer, type Reposicion } from './paraReponer'

const prod = (id: number, nombre: string, stock: number, stock_minimo: number | null = 10) => ({ id, nombre, stock, stock_minimo })
const repo = (producto_id: number, vendido: number): Reposicion => ({ producto_id, vendido, proveedor: null, otras: [] })
const PRODUCTOS = [
  prod(7, 'Agua', 500), prod(8, 'Discontinuado', 0, 0), prod(1, 'Cola', 0), prod(2, 'Naranja', 0),
  prod(3, 'Yerba', 10), prod(4, 'Fideo viejo', 0), prod(5, 'Azúcar', 0, 0), prod(6, 'Lima', 8), prod(9, 'Galletas', 4),
]
const REPO = [repo(1, 60), repo(2, 90), repo(3, 60), repo(5, 30), repo(6, 0), repo(9, 60)]
const nombres = (r?: Reposicion[]) => productosParaReponer(PRODUCTOS, r).map(p => p.nombre)

describe('productosParaReponer', () => {
  it('primero lo que se vende y está en cero, aunque tenga la alerta apagada; después lo que se termina antes', () => {
    expect(nombres(REPO)).toEqual(['Naranja', 'Cola', 'Azúcar', 'Galletas', 'Yerba', 'Fideo viejo', 'Lima'])
  })
  it('sin el dato rige la regla del mínimo, y en el orden en que vienen', () => {
    expect(nombres()).toEqual(['Cola', 'Naranja', 'Yerba', 'Fideo viejo', 'Lima', 'Galletas'])
  })
})

describe('diasQueAlcanza', () => {
  it('al ritmo de los últimos 30 días, para abajo; sin ventas no inventa', () => {
    expect(diasQueAlcanza(10, 60)).toBe(5)
    expect(diasQueAlcanza(1, 60)).toBe(0)
    expect(diasQueAlcanza(10, 0)).toBeNull()
  })
})
