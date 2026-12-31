/** F · En Usuarios: dar de alta a alguien en la sucursal del admin. Con respuestas simuladas del servidor. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import UsuariosContainer from '../../../components/containers/UsuariosContainer'

const CLAVE = 'Kq7-mTz4-wR9'
const m = vi.hoisted(() => ({ dos: false, rpc: vi.fn(), invoke: vi.fn(), error: vi.fn() }))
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
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ userId: 'yo', currentSucursalId: 2, currentSucursalNombre: 'Taco Pozo', hasMultipleSucursales: m.dos, sucursales: [{ id: 2, nombre: 'Taco Pozo' }, ...(m.dos ? [{ id: 1, nombre: 'Tucumán' }] : [])] }) }))

const LAZY = { timeout: 20000 }
async function abrir() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsuariosContainer /></QueryClientProvider>)
  await screen.findByRole('button', { name: /editar usuario pepe/i }, LAZY)
  await userEvent.click(screen.getByRole('button', { name: /nuevo usuario/i }))
  return screen.findByRole('dialog', { name: /nuevo usuario/i }, LAZY)
}
async function llenar(d: HTMLElement, email = 'nadia@ensayo.invalid') {
  await userEvent.type(within(d).getByLabelText(/nombre/i), 'Nadia'); await userEvent.type(within(d).getByLabelText(/correo|email/i), email); await userEvent.selectOptions(within(d).getByLabelText(/rol/i), 'deposito')
}
const enviar = (d: HTMLElement) => userEvent.click(within(d).getByRole('button', { name: /dar de alta|crear/i }))
beforeEach(() => { vi.clearAllMocks(); m.dos = false; localStorage.clear(); sessionStorage.clear(); m.invoke.mockResolvedValue({ data: { success: true, clave: CLAVE }, error: null }); m.rpc.mockResolvedValue({ data: [], error: null }) })

describe('Alta de un usuario', () => {
  it('FU1 · el admin de Taco Pozo lo da de alta en su sucursal y ve la clave una sola vez', async () => {
    const d = await abrir(); expect(d, 'dice en qué sucursal nace').toHaveTextContent('Taco Pozo'); await llenar(d); await enviar(d)
    expect(m.invoke).toHaveBeenCalledWith('alta-usuario', { body: { nombre: 'Nadia', email: 'nadia@ensayo.invalid', rol: 'deposito', sucursal_id: 2 } })
    expect(await screen.findByText(CLAVE)).toBeInTheDocument()
    await userEvent.click(within(screen.getByText(CLAVE).closest('[role=dialog]') as HTMLElement).getAllByRole('button', { name: /listo|ya la anot|cerrar/i })[0])
    await waitFor(() => expect(screen.queryByText(CLAVE)).toBeNull()); expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(CLAVE)
  })
  it('FU2 · uno de las dos elige la sucursal', async () => { m.dos = true; const d = await abrir(); await llenar(d); await userEvent.selectOptions(within(d).getByLabelText(/sucursal/i), 'Tucumán'); await enviar(d); expect(m.invoke.mock.calls[0][1].body.sucursal_id).toBe(1) })
  it('FU3 · no ofrece crear otro administrador', async () => { const d = await abrir(); expect(within(within(d).getByLabelText(/rol/i)).queryByRole('option', { name: /admin/i })).toBeNull() })
  it('FU4 · con el correo mal escrito no lo manda; si ya existe, lo dice y no pierde lo cargado', async () => {
    const d = await abrir(); await llenar(d, 'nadia'); await enviar(d); expect(m.invoke).not.toHaveBeenCalled(); expect(d).toHaveTextContent(/correo.*(válido|bien|completo)/i)
    m.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error('non-2xx'), { context: new Response(JSON.stringify({ success: false, error: 'Ya hay un usuario con ese correo.' }), { status: 409 }) }) })
    await userEvent.type(within(d).getByLabelText(/correo|email/i), '@ensayo.invalid'); await enviar(d)
    await waitFor(() => expect(document.body.textContent + JSON.stringify(m.error.mock.calls)).toContain('Ya hay un usuario con ese correo.')); expect(within(d).getByLabelText(/nombre/i)).toHaveValue('Nadia')
  })
})
