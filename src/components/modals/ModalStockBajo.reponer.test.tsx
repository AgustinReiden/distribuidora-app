/**
 * La lista de «Stock bajo» sirve para reponer: qué se vende y no hay, cuánto, de quién y dónde hay.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import ModalStockBajo from './ModalStockBajo'
import type { ProductoDB } from '../../types'

const prod = (id: number, nombre: string, stock: number, stock_minimo: number | null = 10) =>
  ({ id, nombre, codigo: `C${id}`, stock, stock_minimo, categoria: 'Bebidas', activo: true, precio: 1500, sucursal_id: 1 }) as unknown as ProductoDB
interface Repo { producto_id: number; vendido: number; proveedor: string | null; otras: Array<{ sucursal_id: number; sucursal: string; stock: number }> }
const repo = (producto_id: number, vendido: number, proveedor: string | null = null, enOtra?: number): Repo =>
  ({ producto_id, vendido, proveedor, otras: enOtra === undefined ? [] : [{ sucursal_id: 2, sucursal: 'Taco Pozo', stock: enOtra }] })

const PRODUCTOS = [
  prod(1, 'Cola 3L', 0), prod(2, 'Naranja 3L', 0), prod(3, 'Yerba', 10), prod(4, 'Fideo viejo', 0),
  prod(5, 'Azúcar', 0, 0), prod(6, 'Lima lata', 8),
]
const REPO = [repo(1, 60, 'Refrescos SA', 200), repo(2, 90, 'Refrescos SA', 0), repo(3, 60, null), repo(5, 30, 'Molino'), repo(6, 0)]
const abrir = (reposicion?: Repo[], productos = PRODUCTOS) =>
  render(<ModalStockBajo {...({ productos, reposicion, onClose: vi.fn() } as Parameters<typeof ModalStockBajo>[0])} />)
const grupo = (n: RegExp) => screen.getByRole('region', { name: n })
const fila = (g: HTMLElement, nombre: string) => within(g).getByText(nombre).closest('li') as HTMLElement

describe('el grupo «Se venden y no hay»', () => {
  it('va primero, con lo que está en cero y se vendió en 30 días, de lo que más se vende a lo que menos', () => {
    abrir(REPO)
    const g = grupo(/se venden y no hay/i)
    const nombres = within(g).getAllByRole('listitem').map(li => ['Cola 3L', 'Naranja 3L', 'Yerba', 'Fideo viejo', 'Azúcar', 'Lima lata'].find(n => li.textContent?.includes(n)))
    expect(nombres).toEqual(['Naranja 3L', 'Cola 3L', 'Azúcar'])
    expect(screen.getAllByRole('region')[0]).toBe(g)
  })
  it('cada uno dice lo vendido, el proveedor y cuánto hay en la otra sucursal', () => {
    abrir(REPO)
    const cola = fila(grupo(/se venden y no hay/i), 'Cola 3L')
    expect(cola).toHaveTextContent(/60[^.]*30 días/i)
    expect(cola).toHaveTextContent('Refrescos SA')
    expect(cola).toHaveTextContent(/Taco Pozo[^0-9]*200/)
  })
  it('el que tiene el mínimo en 0 y se queda en cero aparece igual', () => {
    abrir(REPO)
    expect(fila(grupo(/se venden y no hay/i), 'Azúcar')).toHaveTextContent('Molino')
  })
  it('en los que todavía quedan dice para cuántos días alcanza: 10 y se venden 2 por día, 5 días', () => {
    abrir(REPO)
    const g = screen.getAllByRole('region')[1]
    expect(fila(g, 'Yerba')).toHaveTextContent(/alcanza para 5 días/i)
    expect(fila(g, 'Yerba')).toHaveTextContent(/sin proveedor/i)
  })
  it('el que no se vende va abajo y lo dice; no inventa días', () => {
    abrir(REPO)
    const g = screen.getAllByRole('region')[1]
    expect(fila(g, 'Fideo viejo')).toHaveTextContent(/sin ventas en 30 días/i)
    expect(fila(g, 'Lima lata')).toHaveTextContent(/sin ventas en 30 días/i)
    expect(fila(g, 'Lima lata')).not.toHaveTextContent(/alcanza/i)
  })
  it('(cuidar) si el dato no llegó, la lista se ve como hoy y no dice que no se vendió nada', () => {
    abrir(undefined)
    expect(screen.getByText('Cola 3L')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/sin ventas|vendidos? 0|alcanza para 0/i)
  })
})
