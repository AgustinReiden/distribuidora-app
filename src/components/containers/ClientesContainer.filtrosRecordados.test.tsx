/** 16-2: «Ver clientes inactivos» también se recuerda al volver (cambia la consulta: vive en el container). */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { consultas } = vi.hoisted(() => ({ consultas: [] as boolean[] }))

vi.mock('../../hooks/queries', () => ({
  useClientesOperativosQuery: ({ includeInactivos }: { includeInactivos: boolean }) => {
    consultas.push(includeInactivos)
    return { data: [], isLoading: false, isError: false, refetch: vi.fn() }
  },
  useClienteQuery: () => ({ data: undefined }),
  useCrearClienteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useActualizarClienteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useEliminarClienteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCrearPedidoCambioEnRutaMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  contarReferenciasDeCliente: vi.fn(),
  verificarDuplicadoCliente: vi.fn(),
  useUsuariosQuery: () => ({ data: [] }),
  useProductosQuery: () => ({ data: [] }),
  useClienteAdmiteAdelantoQuery: () => ({ data: undefined }),
  usePedidosParaImputarQuery: () => ({ data: undefined }),
}))
vi.mock('../../hooks/supabase', () => ({
  usePagos: () => ({ obtenerResumenCuenta: vi.fn(), registrarPago: vi.fn(), registrarPagoFIFO: vi.fn(), registrarPagoCombinadoFIFO: vi.fn() }),
}))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ user: { id: 'u1' }, perfil: { rol: 'admin' }, isAdmin: true, isPreventista: false, isEncargado: false, currentSucursalId: 1 }),
}))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { diasAtrasCobroEncargado: 3 } }),
}))
vi.mock('../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../vistas/VistaClientes', () => ({
  default: ({ verInactivos, onVerInactivosChange }: { verInactivos: boolean; onVerInactivosChange: (v: boolean) => void }) => (
    <button type="button" aria-pressed={verInactivos} onClick={() => onVerInactivosChange(true)}>Ver inactivos</button>
  ),
}))

import ClientesContainer from './ClientesContainer'
import { olvidarFiltrosRecordados } from '../../hooks/useFiltrosRecordados'

const montar = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ClientesContainer />
  </QueryClientProvider>,
)

beforeEach(() => {
  olvidarFiltrosRecordados()
  consultas.length = 0
})

describe('ClientesContainer — «Ver inactivos» al volver (16-2)', () => {
  it('sigue puesto y la primera consulta ya va con él', async () => {
    const primera = montar()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Ver inactivos' }))
    primera.unmount()
    consultas.length = 0

    montar()
    expect(await screen.findByRole('button', { name: 'Ver inactivos' })).toHaveAttribute('aria-pressed', 'true')
    expect(consultas[0]).toBe(true)
  })
})
