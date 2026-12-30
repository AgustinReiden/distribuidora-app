/** D · «Cambiar mi clave», para todos. Y el ingreso con una clave provisoria. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// Un inicio de sesión de mentira que se comporta como el de verdad: la clave de hoy es «vieja-123».
const m = vi.hoisted(() => ({ rol: 'preventista', clave: 'vieja-123', probo: '', sinRed: false, cambios: 0 }))
vi.mock('../../../hooks/supabase/base', () => ({ supabase: { rpc: () => Promise.resolve({ data: null, error: null }), auth: {
  getUser: () => Promise.resolve({ data: { user: { id: 'yo', email: 'yo@ensayo.invalid' } }, error: null }),
  signInWithPassword: ({ password }: { password: string }) => m.sinRed ? Promise.resolve({ data: {}, error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }) }) : (m.probo = password, Promise.resolve(password === m.clave ? { data: { user: { id: 'yo' } }, error: null } : { data: {}, error: Object.assign(new Error('Invalid login credentials'), { status: 400, code: 'invalid_credentials' }) })),
  updateUser: (a: { password: string; current_password?: string }) => {
    if (m.sinRed) return Promise.resolve({ data: {}, error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }) })
    if ((a.current_password ?? m.probo) !== m.clave) return Promise.resolve({ data: {}, error: Object.assign(new Error('Current password is incorrect'), { status: 400 }) })
    m.clave = a.password; m.cambios++; return Promise.resolve({ data: { user: { id: 'yo' } }, error: null })
  },
} } }))
vi.mock('../../../contexts/AuthDataContext', () => ({ useAuthData: () => ({ rolesEfectivos: [m.rol] }) }))
vi.mock('../../../contexts/ThemeContext', () => ({ useTheme: () => ({ darkMode: false, toggleDarkMode: vi.fn() }) }))
vi.mock('../../../hooks/supabase/useAuth', () => ({ useAuth: () => ({ user: { id: 'yo', email: 'yo@ensayo.invalid' } }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => { const n = (t: string) => { const d = document.createElement('p'); d.textContent = t; document.body.append(d) }; return { error: n, success: n, warning: n, info: n } } }))
vi.mock('../../../components/layout/DbNotificationBell', () => ({ default: () => null }))
vi.mock('../../../components/layout/SucursalSelector', () => ({ default: () => null }))
vi.mock('../../../components/perfil/VincularTelegramButton', () => ({ default: () => null }))
vi.mock('../../../hooks/useActualizacionDisponible', () => ({ BUILD_ACTUAL: 'x' }))
import TopNavigation from '../../../components/layout/TopNavigation'

async function abrir(rol = 'preventista') {
  m.rol = rol
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><TopNavigation perfil={{ id: 'yo', nombre: 'Yo', rol } as never} onLogout={vi.fn()} /></MemoryRouter></QueryClientProvider>)
  await userEvent.click(screen.getByRole('button', { name: 'Menu de usuario' }))
  await userEvent.click(screen.getByRole('button', { name: /cambiar mi clave/i }))
  return screen.findByRole('dialog', { name: /cambiar mi clave/i }, { timeout: 15000 })
}
async function llenar(d: HTMLElement, actual: string, nueva: string, repetida = nueva) {
  await userEvent.type(within(d).getByLabelText(/clave actual/i), actual); await userEvent.type(within(d).getByLabelText(/^clave nueva/i), nueva); await userEvent.type(within(d).getByLabelText(/repet/i), repetida)
  await userEvent.click(within(d).getByRole('button', { name: /guardar|cambiar/i }))
}
beforeEach(() => { m.clave = 'vieja-123'; m.probo = ''; m.sinRed = false; m.cambios = 0; document.body.innerHTML = '' })
// El diálogo es lazy: su primer import, con la máquina cargada, pasaba la espera de abrir().
beforeAll(() => import('../../perfil/CambiarMiClave').then(() => undefined), 120000)

describe('Cambiar mi clave', () => {
  it.each(['admin', 'encargado', 'preventista', 'transportista', 'deposito'])('DU1 · la tiene en su menú: %s', async rol => { expect(await abrir(rol)).toBeInTheDocument() })
  it('DU2 · con la actual bien, la cambia', async () => { await llenar(await abrir(), 'vieja-123', 'nueva-4567'); await waitFor(() => expect(m.clave).toBe('nueva-4567')) })
  it('DU3 · con la actual mal, no la cambia y lo dice', async () => { await llenar(await abrir(), 'otra-cosa', 'nueva-4567'); await waitFor(() => expect(document.body).toHaveTextContent(/clave actual.*(no es|incorrecta)/i)); expect(m.cambios).toBe(0) })
  it('DU4 · si las dos nuevas no coinciden, o es corta, no la manda', async () => {
    const d = await abrir(); await llenar(d, 'vieja-123', 'nueva-4567', 'nueva-4568'); expect(d).toHaveTextContent(/no coinciden/i); expect(m.cambios).toBe(0)
    for (const c of [/^clave nueva/i, /repet/i]) { await userEvent.clear(within(d).getByLabelText(c)); await userEvent.type(within(d).getByLabelText(c), 'corta12') }
    await userEvent.click(within(d).getByRole('button', { name: /guardar|cambiar/i })); expect(d).toHaveTextContent(/8 (letras|caracteres)/i); expect(m.cambios).toBe(0)
  })
  it('DU5 · sin señal dice que no hay conexión, no que la clave está mal', async () => { const d = await abrir(); m.sinRed = true; await llenar(d, 'vieja-123', 'nueva-4567'); await waitFor(() => expect(document.body).toHaveTextContent(/conexi|se[ñn]al|internet/i)); expect(document.body).not.toHaveTextContent(/incorrecta/i) })
})
