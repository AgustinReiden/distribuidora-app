/** El botón y su ventana dicen lo que muestran: «Deuda vencida» (decisión del dueño, 29/12/2026). */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../../hooks/queries', () => ({
  useZonasEstandarizadasQuery: () => ({ data: [] }),
  useUsuariosQuery: () => ({ data: [] }),
  useDeudoresMoraQuery: () => ({ data: [], isLoading: false, isError: false }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalNombre: 'Centro' }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({}) }))

import VistaClientes from '../VistaClientes'
import ModalDeudoresMora from '../../modals/ModalDeudoresMora'

describe('Clientes › Deuda vencida', () => {
  it('el encargado ve el botón «Deuda vencida», y ya no «Deudores»', async () => {
    const onVerDeudores = vi.fn()
    const nada = () => {}
    render(<VistaClientes clientes={[]} loading={false} isAdmin={false} isPreventista={false} isEncargado
      onNuevoCliente={nada} onEditarCliente={nada} onEliminarCliente={nada} onDesactivarCliente={nada} onReactivarCliente={nada}
      verInactivos={false} onVerInactivosChange={nada} puedeDesactivar onVerDeudores={onVerDeudores} />)
    expect(screen.queryByRole('button', { name: 'Deudores' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Deuda vencida' }))
    expect(onVerDeudores).toHaveBeenCalled()
  })

  it('la ventana se llama igual que el botón', () => {
    render(<ModalDeudoresMora onClose={vi.fn()} onVerFicha={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Deuda vencida' })).toBeInTheDocument()
  })
})
