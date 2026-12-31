/** A · La pantalla Historial. Contrato: ruta /historial, HistorialContainer (default) y la RPC historial_cambios. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ComponentType } from 'react'
import { GUARDAS_RUTAS } from '../../lib/guardasRutas'

const m = vi.hoisted(() => ({ rol: 'admin', rpc: vi.fn(), dos: true }))
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc: m.rpc, from: () => { const q: Record<string, unknown> = {}; for (const k of ['select', 'eq', 'in', 'order']) q[k] = () => q; q.then = (r: (v: unknown) => void) => r({ data: [], error: null }); return q } } }))
vi.mock('../../contexts/AuthDataContext', () => ({ useAuthData: () => ({ rolesEfectivos: [m.rol], isAdmin: m.rol === 'admin' }) }))
vi.mock('../../contexts/ThemeContext', () => ({ useTheme: () => ({ darkMode: false, toggleDarkMode: vi.fn() }) }))
vi.mock('../../components/layout/DbNotificationBell', () => ({ default: () => null }))
vi.mock('../../components/layout/SucursalSelector', () => ({ default: () => null }))
vi.mock('../../components/perfil/VincularTelegramButton', () => ({ default: () => null }))
vi.mock('../../hooks/useActualizacionDisponible', () => ({ BUILD_ACTUAL: 'x' }))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }) }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ userId: 'yo', currentSucursalId: 1, currentSucursalNombre: 'Tucumán', hasMultipleSucursales: m.dos, sucursales: [{ id: 1, nombre: 'Tucumán' }, ...(m.dos ? [{ id: 2, nombre: 'Taco Pozo' }] : [])] }) }))
import TopNavigation from '../../components/layout/TopNavigation'

const pantallas = import.meta.glob('/src/components/containers/HistorialContainer.tsx')
const FILAS = [
  { id: '1', cuando: '2026-12-28T22:30:00-03:00', quien: 'Ana', usuario_id: 'a', sucursal_id: 1, sucursal: 'Tucumán', tipo: 'precios', que: 'Precio de «Harina»', cambios: [{ dato: 'Precio', antes: '$ 1.000', despues: '$ 1.200' }], cantidad: 1 },
  { id: '2', cuando: '2026-12-28T10:00:00-03:00', quien: null, usuario_id: null, sucursal_id: null, sucursal: null, tipo: 'permisos', que: 'Rol de Lola', cambios: [{ dato: 'Rol', antes: 'Preventista', despues: 'Depósito' }], cantidad: 1 },
]
async function abrir(resp: unknown = { data: FILAS, error: null }) {
  m.rpc.mockResolvedValue(resp)
  const cargar = Object.values(pantallas)[0]
  if (!cargar) throw new Error('no existe la pantalla Historial')
  const { default: C } = (await cargar()) as { default: ComponentType }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><C /></MemoryRouter></QueryClientProvider>)
}
// La primera carga compila la pantalla: con la máquina ocupada tarda más que el tope de una prueba.
beforeAll(async () => { await Object.values(pantallas)[0]?.() }, 120_000)
beforeEach(() => { vi.clearAllMocks(); m.rol = 'admin'; m.dos = true })

describe('Historial — quién la encuentra', () => {
  it.each([['admin', true], ['encargado', false], ['preventista', false], ['transportista', false], ['deposito', false]])('AF1 · en el menú: %s → %s', async (rol, ve) => {
    m.rol = rol as string
    render(<MemoryRouter><TopNavigation perfil={{ id: 'yo', nombre: 'Yo', rol } as never} onLogout={vi.fn()} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: 'Menu de usuario' }))
    expect(screen.queryAllByRole('button', { name: 'Historial' }).length > 0).toBe(ve)
  })
  it('AF2 · la dirección escrita a mano también es sólo de admin', () => {
    const g = (GUARDAS_RUTAS as unknown as Record<string, { permite: (f: Record<string, boolean>) => boolean }>)['/historial']
    expect(g, 'no hay guarda para /historial').toBeDefined()
    expect(g.permite({ isAdmin: true })).toBe(true)
    expect(g.permite({ isAdmin: false, isEncargado: true, isPreventista: true, isTransportista: true, isDeposito: true })).toBe(false)
  })
})
describe('Historial — la pantalla', () => {
  it('AF3 · dice quién, cuándo (hora argentina), qué, antes y después', async () => {
    await abrir()
    const t = (await screen.findByText(/Precio de «Harina»/)).closest('li,tr,article')!
    for (const x of [/Ana/, /28\/12/, /22:30/, /\$\s?1\.000/, /\$\s?1\.200/]) expect(t).toHaveTextContent(x)
  })
  it('AF4 · lo hecho desde el panel no queda con el nombre en blanco', async () => {
    await abrir()
    expect((await screen.findByText(/Rol de Lola/)).closest('li,tr,article')).toHaveTextContent(/fuera de la app|desde el panel|sistema/i)
  })
  it('AF5 · con dos sucursales dice de cuál es cada cambio y deja filtrar', async () => {
    await abrir()
    expect((await screen.findByText(/Precio de «Harina»/)).closest('li,tr,article')).toHaveTextContent('Tucumán')
    expect(screen.getByLabelText(/sucursal/i)).toBeInTheDocument()
  })
  it('AF5b · con una sola sucursal no aparece ese filtro', async () => { m.dos = false; await abrir(); await screen.findByText(/Precio de «Harina»/); expect(screen.queryByLabelText(/sucursal/i)).toBeNull() })
  it('AF6 · filtra por tipo, persona y fechas', async () => {
    await abrir(); await screen.findByText(/Precio de «Harina»/)
    expect(screen.getByLabelText(/persona|quién/i)).toBeInTheDocument(); expect(screen.getByLabelText(/desde/i)).toBeInTheDocument(); expect(screen.getByLabelText(/hasta/i)).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText(/tipo/i), 'cobros')
    expect(m.rpc.mock.lastCall).toEqual(['historial_cambios', expect.objectContaining({ p_tipo: 'cobros' })])
  })
  it('AF7 · es sólo para mirar', async () => {
    await abrir(); await screen.findByText(/Precio de «Harina»/)
    expect(within(document.body).queryByRole('button', { name: /borrar|eliminar|editar|deshacer/i })).toBeNull()
  })
  it('AF8 · si no se pudo leer lo dice; no parece que no hubo cambios', async () => {
    await abrir({ data: null, error: { message: 'Failed to fetch' } })
    expect(await screen.findByRole('button', { name: /reintentar/i })).toBeInTheDocument()
    expect(screen.queryByText(/no hay cambios|sin cambios/i)).toBeNull()
  })
  it('sacar un dato no se lee igual que ponerlo, y de lo que se borró entero se muestra lo que tenía', async () => {
    const base = { ...FILAS[0], cantidad: 1 }
    await abrir({ data: [
      { ...base, id: 'p', que: 'Descuentos de «Sol»', es_baja: false, cambios: [{ dato: 'Bebidas', antes: null, despues: '5 %' }] },
      { ...base, id: 's', que: 'Descuentos de «Luna»', es_baja: false, cambios: [{ dato: 'Bebidas', antes: '5 %', despues: null }] },
      { ...base, id: 'b', que: 'Proveedor «Molino»: baja', es_baja: true, cambios: [{ dato: 'Teléfono', antes: '222', despues: null }] },
    ], error: null })
    const de = async (que: RegExp) => (await screen.findByText(que)).closest('li')!
    expect(await de(/Sol/)).toHaveTextContent(/Bebidas: 5 %$/)
    expect(await de(/Luna/)).toHaveTextContent(/Bebidas: 5 %.*se sacó$/)
    expect(await de(/Molino/)).toHaveTextContent(/Teléfono: 222$/)
  })
  it('un guardado del que se muestra una parte dice cuántos cambios fueron', async () => {
    const cambios = Array.from({ length: 100 }, (_, i) => ({ dato: `Producto ${i}`, antes: '$ 1', despues: '$ 2' }))
    await abrir({ data: [{ ...FILAS[0], que: '300 precios cambiados', cantidad: 300, renglones: 300, recortado: true, cambios }], error: null })
    await userEvent.click(await screen.findByRole('button', { name: 'Ver 97 más' }))
    expect(screen.getByText('Es una parte: en total fueron 300 cambios.')).toBeInTheDocument()
  })
})
