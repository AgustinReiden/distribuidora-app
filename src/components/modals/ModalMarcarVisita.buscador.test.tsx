/**
 * El buscador de «Marcar visita» (auditoría 11-4), tipeando en la pantalla.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { CLIENTES_BUSCADOR, TABLA_BUSCADOR_CLIENTES, muchosClientes } from '../../test/clientesBuscador.fixtures'
import type { ClienteDB } from '../../types'

vi.mock('../GeolocationGate', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('../../hooks/queries', () => ({ useRegistrarVisitaMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) }))
vi.mock('../../hooks/useGeolocationCapture', () => ({ useGeolocationCapture: () => vi.fn() }))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({}) }))

import ModalMarcarVisita from './ModalMarcarVisita'

function montar(clientes: ClienteDB[] = CLIENTES_BUSCADOR) {
  const user = userEvent.setup()
  render(<ModalMarcarVisita clientes={clientes} userId="u1" isAdmin isPreventista={false} onClose={() => {}} />)
  return user
}

const campo = () => screen.getByPlaceholderText(/buscar por nombre/i)
const listados = () => {
  const l = screen.queryByRole('list')
  return l ? within(l).getAllByRole('button').map(b => b.querySelector('p')?.textContent) : []
}

describe('marcar visita › buscador (11-4)', () => {
  it.each([...TABLA_BUSCADOR_CLIENTES, ['340', 'El Cañón'] as [string, string]])('«%s»', async (consulta, esperado) => {
    const user = montar()
    await user.type(campo(), consulta)
    expect(listados()).toEqual([esperado])
  })

  it('sin búsqueda, alfabético', () => {
    montar()
    expect(listados()).toEqual(['Despensa La Esquina', 'El Cañón', 'Kiosco El Sol'])
  })

  it('con búsqueda, las mejores primero aunque el alfabeto diga otra cosa', async () => {
    const user = montar([
      { id: '1', nombre_fantasia: 'Autoservicio', direccion: 'Norte 5', activo: true },
      { id: '2', nombre_fantasia: 'Norteño', direccion: 'Sur 1', activo: true },
    ] as unknown as ClienteDB[])
    await user.type(campo(), 'norte')
    expect(listados()).toEqual(['Norteño', 'Autoservicio'])
  })

  it('tope de 50 y dice cuántos quedan', async () => {
    const user = montar(muchosClientes(60))
    expect(listados()).toHaveLength(50)
    expect(screen.getByText('Hay 10 más, seguí escribiendo')).toBeInTheDocument()
    await user.type(campo(), 'almacen')
    expect(listados()).toHaveLength(50)
    expect(screen.getByText('Hay 10 más, seguí escribiendo')).toBeInTheDocument()
  })

  it('el aviso va en una región viva que ya estaba, y el texto del campo es corto', async () => {
    const user = montar(muchosClientes(60))
    const aviso = screen.getByText('Hay 10 más, seguí escribiendo')
    expect(aviso).toHaveAttribute('aria-live', 'polite')
    await user.type(campo(), 'almacen 07')
    expect(aviso).toBeInTheDocument()
    expect(aviso).toHaveTextContent('')
    expect(campo().getAttribute('placeholder')!.length).toBeLessThanOrEqual(32)
    expect(campo().getAttribute('aria-label')).toMatch(/nombre.*dirección.*CUIT.*teléfono.*código/i)
  })

  it('cuando entran todas las coincidencias no avisa nada', async () => {
    const user = montar(muchosClientes(60))
    await user.type(campo(), 'almacen 07')
    expect(listados()).toEqual(['Almacén 07'])
    expect(screen.queryByText(/seguí escribiendo|Mostrando/)).not.toBeInTheDocument()
  })
})
