/**
 * Lo que ve el preventista cuando todavía no le cargaron los objetivos del mes (10-6): hoy el panel
 * desaparece sin explicación. Tiene que ver una línea que lo diga, en «Hoy» y en el tablero; el admin no.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const { rol, avance } = vi.hoisted(() => ({
  rol: { isAdmin: false, isPreventista: true },
  avance: { data: undefined as unknown },
}))

const SIN_METAS = {
  preventista_id: 'u1', nombre: 'Pablo', periodo: '2027-01-01', dias_transcurridos: 2, dias_periodo: 31,
  metas: [], resumen: { total: 0, cumplidas: 0, en_riesgo: 0 }, productos_sin_marca: 0,
}

vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/queries/useReposicionQuery', () => ({ useReposicionQuery: () => ({ data: undefined }) }))
vi.mock('../../hooks/queries', () => ({
  useAvanceMetasQuery: () => avance,
  useClientesOperativosQuery: () => ({ data: [] }),
  useVisitasHoyQuery: () => ({ data: [], isLoading: false, error: null }),
  useMetricasQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useProductosQuery: () => ({ data: [] }),
  periodoMensual: () => '2027-01-01',
}))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ user: { id: 'u1' }, ...rol, isEncargado: false, authReady: true }),
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ error: vi.fn(), success: vi.fn() }) }))
vi.mock('../../hooks/supabase', () => ({ useBackup: () => ({ exportando: false, descargarJSON: vi.fn() }) }))
vi.mock('../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => {} }))
vi.mock('../../utils/precargaEnReposo', () => ({ precargarEnReposo: () => () => {} }))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../rendiciones/AvisoCajasSinCerrar', () => ({ default: () => null }))

import HoyContainer from './HoyContainer'
import DashboardContainer from './DashboardContainer'

const AVISO = 'Todavía no tenés objetivos cargados para enero.'
const PANTALLAS = [['Hoy', HoyContainer], ['Dashboard', DashboardContainer]] as const
const esperarVista = () => screen.findByRole('heading', { level: 1 })

// Las vistas se cargan antes: con la PC cargada el import diferido tarda más que la espera por defecto.
beforeAll(async () => {
  await Promise.all([import('../vistas/VistaHoy'), import('../vistas/VistaDashboard')])
}, 60_000)

beforeEach(() => {
  rol.isAdmin = false
  rol.isPreventista = true
  avance.data = SIN_METAS
})
afterEach(() => vi.clearAllMocks())

describe.each(PANTALLAS)('%s · sin objetivos cargados', (_nombre, Pantalla) => {
  it('el preventista lee que todavía no se los cargaron', async () => {
    render(<Pantalla />)
    await esperarVista()
    expect(screen.getByText(AVISO)).toBeInTheDocument()
  })

  it('el admin no ve esa línea, y mientras no llegan los datos nadie la ve', async () => {
    rol.isAdmin = true
    rol.isPreventista = false
    const { unmount } = render(<Pantalla />)
    await esperarVista()
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument()
    unmount()

    rol.isAdmin = false
    rol.isPreventista = true
    avance.data = undefined
    render(<Pantalla />)
    await esperarVista()
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument()
  })
})
