/** 16-2: volver a Salvedades y encontrar los filtros como estaban. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SalvedadesFiltros } from '../../../hooks/queries'

const { llamadas, estado } = vi.hoisted(() => ({
  llamadas: [] as Array<{ filtros: SalvedadesFiltros; pagina: number }>,
  estado: { sucursal: 1, choferes: [{ id: 'uuid-t1', nombre: 'Juan Reparto' }] },
}))

vi.mock('../../../hooks/queries', () => ({
  SALVEDADES_PAGE_SIZE: 20,
  useSalvedadesQuery: (filtros: SalvedadesFiltros, pagina: number) => {
    llamadas.push({ filtros, pagina })
    return { data: [], total: 0, isLoading: false, isFetching: false, isError: false, isSuccess: true, isPlaceholderData: false, error: null, refetch: vi.fn() }
  },
  useEstadisticasSalvedadesQuery: () => ({ data: undefined, isError: false, error: null, isFetching: false, refetch: vi.fn() }),
  useTransportistasQuery: () => ({ data: estado.choferes }),
  useResolverSalvedadMutation: () => ({ mutateAsync: vi.fn() }),
  useAnularSalvedadMutation: () => ({ mutateAsync: vi.fn() }),
  useAnularSalvedadSoloMarcaMutation: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ perfil: { id: 'u1', rol: 'admin' }, user: { id: 'u1' } }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: estado.sucursal }) }))
vi.mock('../../modals/ModalResolverSalvedad', () => ({ default: () => null }))
vi.mock('../../modals/ModalAnularSalvedad', () => ({ default: () => null }))
vi.mock('../../modals/ModalCerrarSalvedadesEnLote', () => ({ default: () => null }))

import VistaSalvedades from '../VistaSalvedades'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'

const combo = (name: string) => screen.getByRole('combobox', { name })

beforeEach(() => {
  olvidarFiltrosRecordados()
  llamadas.length = 0
  estado.sucursal = 1
  estado.choferes = [{ id: 'uuid-t1', nombre: 'Juan Reparto' }]
})

describe('VistaSalvedades — los filtros al volver (16-2)', () => {
  it('siguen puestos, la primera consulta va con ellos y «Limpiar» vuelve a fábrica', async () => {
    const user = userEvent.setup()
    const primera = render(<VistaSalvedades />)
    const fabrica = llamadas[llamadas.length - 1].filtros
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
    await user.selectOptions(combo('Estado'), 'todas')
    await user.click(screen.getByRole('button', { name: '30 días' }))
    await user.selectOptions(combo('Transportista'), 'uuid-t1')
    primera.unmount()
    llamadas.length = 0

    render(<VistaSalvedades />)
    expect(llamadas[0].filtros).toMatchObject({ estado: 'todas', transportistaId: 'uuid-t1' })
    expect(screen.getByRole('button', { name: '30 días' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(llamadas[llamadas.length - 1].filtros).toEqual(fabrica)
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
  })

  it('un chofer guardado que ya no está en la lista se suelta', async () => {
    const user = userEvent.setup()
    const primera = render(<VistaSalvedades />)
    await user.selectOptions(combo('Transportista'), 'uuid-t1')
    primera.unmount()

    estado.choferes = [{ id: 'uuid-t2', nombre: 'Pedro Camión' }]
    render(<VistaSalvedades />)
    expect(llamadas[llamadas.length - 1].filtros.transportistaId).toBeNull()
  })
})
