/** C y E · En Usuarios: poner una clave provisoria y cambiar las sucursales. Todo con respuestas simuladas del servidor. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import UsuariosContainer from '../../../components/containers/UsuariosContainer'

const CLAVE = 'Kq7-mTz4-wR9'
const m = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn(), error: vi.fn() }))
const USUARIOS = [
  { id: 'yo', nombre: 'Rita', rol: 'admin', activo: true, zona: '' }, { id: 'ana', nombre: 'Ana', rol: 'admin', activo: true, zona: '' },
  { id: 'pepe', nombre: 'Pepe', rol: 'preventista', activo: true, zona: '' },
]
vi.mock('../../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => null }))
vi.mock('../../../hooks/supabase/base', () => {
  const tabla = (t: string) => {
    const filas = t === 'perfiles' ? USUARIOS : t === 'usuario_sucursales' ? [{ usuario_id: 'pepe', sucursal_id: 1, es_default: true, sucursal: { id: 1, nombre: 'Tucumán' }, perfil: USUARIOS[2] }] : t === 'sucursales' ? [{ id: 1, nombre: 'Tucumán', activa: true }, { id: 2, nombre: 'Taco Pozo', activa: true }] : []
    const q: Record<string, unknown> = {}
    for (const k of ['select', 'eq', 'in', 'order', 'neq', 'is', 'or', 'limit', 'abortSignal']) q[k] = () => q
    q.maybeSingle = q.single = () => Promise.resolve({ data: filas[0] ?? null, error: null })
    q.then = (r: (v: unknown) => void) => r({ data: filas, error: null })
    return q
  }
  return { supabase: { rpc: m.rpc, from: tabla, functions: { invoke: m.invoke } } }
})
vi.mock('../../../hooks/supabase/useAuth', () => ({ useAuth: () => ({ user: { id: 'yo' } }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({ warning: vi.fn(), error: m.error, success: vi.fn(), info: vi.fn() }) }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ userId: 'yo', currentSucursalId: 1, currentSucursalNombre: 'Tucumán', hasMultipleSucursales: true, sucursales: [{ id: 1, nombre: 'Tucumán' }, { id: 2, nombre: 'Taco Pozo' }] }) }))

const LAZY = { timeout: 20000 }
async function abrirPagina() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsuariosContainer /></QueryClientProvider>)
  await screen.findByRole('button', { name: /editar usuario pepe/i }, LAZY)
}
async function abrirA(quien: string) {
  await abrirPagina()
  await userEvent.click(screen.getByRole('button', { name: new RegExp(`editar usuario ${quien}`, 'i') }))
  if (quien !== 'Rita') await screen.findByText('Editar Usuario', {}, LAZY)
}
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear()
  m.invoke.mockResolvedValue({ data: { success: true, clave: CLAVE }, error: null })
  m.rpc.mockImplementation((f: string, a: Record<string, unknown>) => Promise.resolve({ error: null, data: f === 'cambiar_sucursales_usuario' ? { success: true, simulado: a.p_simular, zonas: ['Zona Norte'], clientes: 3, metas: 1, permiso_extra: false } : [] }))
})
const poner = () => screen.getByRole('button', { name: /poner clave provisoria/i })

describe('Clave provisoria', () => {
  it('CU1 · la pide con confirmación y la muestra una sola vez', async () => {
    await abrirA('Pepe'); await userEvent.click(poner())
    expect(m.invoke, 'antes de confirmar no hace nada').not.toHaveBeenCalled()
    const d = await screen.findByRole('dialog', { name: /clave provisoria/i })
    expect(d).toHaveTextContent(/se (le )?cierra|cierra.*sesi/i)
    await userEvent.click(within(d).getByRole('button', { name: /poner clave|confirmar/i }))
    expect(m.invoke).toHaveBeenCalledWith('clave-provisoria', { body: { usuario_id: 'pepe' } })
    expect(await screen.findByText(CLAVE)).toBeInTheDocument(); expect(screen.getByRole('button', { name: /copiar/i })).toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('dialog', { name: /clave provisoria/i })).getAllByRole('button', { name: /listo|ya la anot|cerrar/i })[0])
    await waitFor(() => expect(screen.queryByText(CLAVE)).toBeNull())
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(CLAVE)
  })
  it('CU2 · a otro administrador no se le ofrece', async () => {
    await abrirA('Pepe'); poner(); cleanup()
    await abrirA('Ana'); expect(screen.queryByRole('button', { name: /poner clave provisoria/i })).toBeNull()
  })
  it('CU3 · si el servidor dice que no, muestra el motivo y ninguna clave', async () => {
    m.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response(JSON.stringify({ success: false, error: 'También trabaja en otra sucursal.' }), { status: 403 }) }) })
    await abrirA('Pepe'); await userEvent.click(poner())
    await userEvent.click(within(await screen.findByRole('dialog', { name: /clave provisoria/i })).getByRole('button', { name: /poner clave|confirmar/i }))
    await waitFor(() => expect(document.body.textContent + JSON.stringify(m.error.mock.calls)).toContain('También trabaja en otra sucursal.'))
  })
})
describe('Sucursales de un usuario', () => {
  const casilla = (n: string) => screen.findByRole('checkbox', { name: new RegExp(`^${n}`, 'i') })
  it('EU1 · muestra en cuáles trabaja', async () => { await abrirA('Pepe'); expect(await casilla('Tucumán')).toBeChecked(); expect(await casilla('Taco Pozo')).not.toBeChecked() })
  it('EU2 · al sacar una avisa qué suelta, antes de guardar', async () => {
    await abrirA('Pepe'); await userEvent.click(await casilla('Taco Pozo')); await userEvent.click(await casilla('Tucumán'))
    await waitFor(() => { expect(document.body).toHaveTextContent('Zona Norte'); expect(document.body).toHaveTextContent(/3 clientes/); expect(document.body).toHaveTextContent(/1 meta/) })
    expect(m.rpc.mock.calls.filter(([f, a]) => f === 'cambiar_sucursales_usuario' && a.p_simular !== true)).toHaveLength(0)
  })
  it('EU3 · sin ninguna no deja guardar y dice por qué', async () => {
    await abrirA('Pepe'); await userEvent.click(await casilla('Tucumán')); await userEvent.click(screen.getByRole('button', { name: /guardar/i }))
    expect(document.body).toHaveTextContent(/al menos una sucursal/i)
    expect(m.rpc.mock.calls.filter(([f, a]) => f !== 'emails_de_usuarios' && a?.p_simular !== true)).toHaveLength(0)
  })
})
