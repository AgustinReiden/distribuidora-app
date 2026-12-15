/**
 * El menú ⋮ de una fila (MenuAcciones): sin acciones no se dibuja, y lo que
 * borra o anula va al final, después de una línea.
 */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Minus, Trash2, Power } from 'lucide-react'
import { MenuAcciones } from './MenuAcciones'

describe('MenuAcciones', () => {
  it('sin acciones no hay ⋮', () => {
    render(<MenuAcciones etiqueta="Más acciones para X" acciones={[]} />)
    expect(screen.queryByRole('button', { name: 'Más acciones para X' })).not.toBeInTheDocument()
  })

  it('lo peligroso va al final, separado, y cada item llama a lo suyo', async () => {
    const borrar = vi.fn()
    const baja = vi.fn()
    render(
      <MenuAcciones
        etiqueta="Más acciones para X"
        acciones={[
          { id: 'borrar', label: 'Borrar', icon: Trash2, onSelect: borrar, peligro: true },
          { id: 'baja', label: 'Baja de stock', icon: Minus, onSelect: baja },
          { id: 'act', label: 'Desactivar', icon: Power, onSelect: vi.fn(), ayuda: 'Conserva el historial' },
        ]}
      />
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Más acciones para X' }))
    const menu = screen.getByRole('menu')
    const nombres = within(menu).getAllByRole('menuitem').map((i) => i.textContent)
    expect(nombres).toEqual(['Baja de stock', 'DesactivarConserva el historial', 'Borrar'])
    expect(within(menu).getByRole('separator')).toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Borrar' }))
    expect(borrar).toHaveBeenCalledTimes(1)
    expect(baja).not.toHaveBeenCalled()
  })
})
