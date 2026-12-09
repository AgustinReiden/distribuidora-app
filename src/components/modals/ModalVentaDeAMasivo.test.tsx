/**
 * Venta de a N por categoría (#1774, D3) y su choque con el mínimo de venta (D1), de los dos lados:
 * el paso nuevo contra los mínimos del rubro, y el mínimo nuevo contra los pasos. Con algún choque no
 * se deja aplicar y se nombran los productos (la base tampoco aplicaría nada).
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ModalVentaDeAMasivo from './ModalVentaDeAMasivo'
import ModalMinimoVentaMasivo from './ModalMinimoVentaMasivo'
import type { ProductoDB } from '../../types'
import type { CategoriaDB } from '../../hooks/queries/useCategoriasQuery'

const mutateAsync = vi.fn()
vi.mock('../../hooks/queries', () => ({
  useActualizarVentaDeAMasivoMutation: () => ({ mutateAsync, isPending: false }),
  useActualizarMinimoVentaMasivoMutation: () => ({ mutateAsync, isPending: false }),
}))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}))

const categorias = [{ id: 'c1', nombre: 'Aguas', activa: true }] as unknown as CategoriaDB[]
const productos = [
  { id: 'p1', nombre: 'Agua 500', categoria_id: 'c1', cantidad_minima_venta: 4, venta_de_a: null },
  { id: 'p2', nombre: 'Agua 1500', categoria_id: 'c1', cantidad_minima_venta: null, venta_de_a: 4 },
] as unknown as ProductoDB[]

beforeEach(() => {
  mutateAsync.mockReset()
  mutateAsync.mockResolvedValue({ success: true, actualizados: 2 })
})

describe('ModalVentaDeAMasivo', () => {
  function abrir() {
    render(<ModalVentaDeAMasivo productos={productos} categorias={categorias} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Categoría'), { target: { value: 'c1' } })
  }

  it('un paso que choca con un mínimo lo nombra y no deja aplicar (D1)', () => {
    abrir()
    expect(screen.getByRole('alert')).toHaveTextContent('El mínimo de venta tiene que ser múltiplo de 3, y 1 producto no lo cumple')
    expect(screen.getByRole('alert')).toHaveTextContent('Agua 500 (mínimo 4)')
    expect(screen.getByRole('button', { name: 'Aplicar de a 3' })).toBeDisabled()
  })

  it('un paso que no choca se aplica a la categoría', () => {
    abrir()
    fireEvent.change(screen.getByLabelText('Se vende de a'), { target: { value: '2' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar de a 2' }))
    expect(mutateAsync).toHaveBeenCalledWith({ categoriaId: 'c1', paso: 2 })
  })

  it('0 vuelve a «de a una» y manda null', () => {
    abrir()
    fireEvent.change(screen.getByLabelText('Se vende de a'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Volver a de a una' }))
    expect(mutateAsync).toHaveBeenCalledWith({ categoriaId: 'c1', paso: null })
  })
})

describe('ModalMinimoVentaMasivo con la venta de a N (D1)', () => {
  function abrir() {
    render(<ModalMinimoVentaMasivo productos={productos} categorias={categorias} onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Categoría'), { target: { value: 'c1' } })
  }

  it('un mínimo que no es múltiplo del paso de un producto lo nombra y no deja aplicar', () => {
    abrir()
    expect(screen.getByRole('alert')).toHaveTextContent('3 no es múltiplo de la venta de a N de 1 producto')
    expect(screen.getByRole('alert')).toHaveTextContent('Agua 1500 (de a 4)')
    expect(screen.getByRole('button', { name: 'Aplicar mínimo' })).toBeDisabled()
  })

  it('un mínimo múltiplo se deja aplicar', () => {
    abrir()
    fireEvent.change(screen.getByLabelText('Mínimo de unidades'), { target: { value: '8' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aplicar mínimo' })).toBeEnabled()
  })
})
