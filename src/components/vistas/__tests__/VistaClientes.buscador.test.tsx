/**
 * El buscador de la pantalla Clientes (auditoría 01-4 y 11-4), tipeando en la pantalla.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CLIENTES_BUSCADOR, TABLA_BUSCADOR_CLIENTES } from '../../../test/clientesBuscador.fixtures'
import type { ClienteDB } from '../../../types'

vi.mock('../../../hooks/queries', () => ({
  useZonasEstandarizadasQuery: () => ({ data: [] }),
  useUsuariosQuery: () => ({ data: [] }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalNombre: 'Centro' }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({}) }))

import VistaClientes from '../VistaClientes'

function montar(clientes: ClienteDB[] = CLIENTES_BUSCADOR) {
  const user = userEvent.setup()
  render(
    <VistaClientes
      clientes={clientes} loading={false} isAdmin isPreventista={false} isEncargado={false}
      onNuevoCliente={() => {}} onEditarCliente={() => {}} onEliminarCliente={() => {}}
      onDesactivarCliente={() => {}} onReactivarCliente={() => {}} verInactivos={false}
      onVerInactivosChange={() => {}} puedeDesactivar
    />,
  )
  return user
}

const campo = () => screen.getByRole('textbox', { name: /buscar clientes/i })
/** Los nombres que se ven, en el orden de la pantalla. */
const listados = (clientes: ClienteDB[] = CLIENTES_BUSCADOR) =>
  screen.queryAllByText(t => clientes.some(c => c.nombre_fantasia === t)).map(e => e.textContent)

describe('Clientes › buscador (01-4 y 11-4)', () => {
  it.each(TABLA_BUSCADOR_CLIENTES)('«%s»', async (consulta, esperado) => {
    const user = montar()
    await user.type(campo(), consulta)
    expect(listados()).toEqual([esperado])
  })

  it('la tabla conserva su orden: no reordena por lo mejor que coincide', async () => {
    const clientes = [
      { id: '1', nombre_fantasia: 'Autoservicio', direccion: 'Norte 5', activo: true },
      { id: '2', nombre_fantasia: 'Norteño', direccion: 'Sur 1', activo: true },
      { id: '3', nombre_fantasia: 'Otro', direccion: 'Oeste 2', activo: true },
    ] as unknown as ClienteDB[]
    const user = montar(clientes)
    await user.type(campo(), 'norte')
    expect(listados(clientes)).toEqual(['Autoservicio', 'Norteño'])
  })

  it('el filtro de saldo sigue valiendo junto con la búsqueda', async () => {
    const clientes = CLIENTES_BUSCADOR.map(c => ({ ...c, saldo_cuenta: c.id === '1' ? 500 : 0 }))
    const user = montar(clientes)
    await user.selectOptions(screen.getByRole('combobox', { name: /estado de cuenta/i }), 'deben')
    await user.type(campo(), 'canon')
    expect(listados()).toEqual([])
  })
})
