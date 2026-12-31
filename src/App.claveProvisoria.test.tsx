/** C · Entrar con una clave provisoria: antes que nada hay que elegir la propia. */
import '@testing-library/jest-dom/vitest'
import { it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

const m = vi.hoisted(() => ({ provisoria: true }))
const hijos = vi.hoisted(() => ({ children }: { children: ReactNode }) => children)
vi.mock('./lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => null }))
vi.mock('./hooks/supabase', () => ({ AuthProvider: hijos, setErrorNotifier: vi.fn(), useProductos: () => ({ productos: [], refetch: vi.fn() }),
  useAuth: () => ({ user: { id: 'yo', email: 'yo@ensayo.invalid' }, perfil: { id: 'yo', nombre: 'Pepe', rol: 'preventista', activo: true, clave_provisoria: m.provisoria }, loading: false, logout: vi.fn(), isPreventista: true }) }))
vi.mock('./contexts/NotificationContext', () => ({ NotificationProvider: hijos, useNotification: () => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() }) }))
vi.mock('./contexts/SucursalContext', () => ({ SucursalProvider: hijos, useSucursal: () => ({ userId: 'yo', currentSucursalId: null, currentSucursalRolesExtra: [], sucursales: [], loading: false, sinRespuesta: false, reintentar: vi.fn() }) }))
vi.mock('./contexts/ThemeContext', () => ({ ThemeProvider: hijos }))
vi.mock('./components/SinSucursalScreen', () => ({ default: () => <p>la app de siempre</p> }))
vi.mock('./components/auth/LoginScreen', () => ({ default: () => <p>login</p> }))
vi.mock('./hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pedidosPendientes: [], pendientesOtrasSucursales: [] }) }))
vi.mock('./hooks/useSyncManager', () => ({ useSyncManager: () => ({ handleSincronizar: vi.fn() }) }))
vi.mock('./hooks/useRealtimeInvalidation', () => ({ useRealtimeInvalidation: vi.fn() }))
import App from './App'
beforeEach(() => { document.body.innerHTML = '' })

it('CI1 · con una provisoria pide elegir la propia y no abre la app', async () => {
  m.provisoria = true; render(<App />)
  expect(await screen.findByRole('heading', { name: /eleg[ií].*clave|cambi[aá].*clave/i })).toBeInTheDocument()
  expect(screen.queryByText('la app de siempre')).toBeNull(); expect(screen.getByRole('button', { name: /cerrar sesi[oó]n/i })).toBeInTheDocument()
})
it('CI2 · sin provisoria entra como siempre', async () => { m.provisoria = false; render(<App />); expect(await screen.findByText('la app de siempre')).toBeInTheDocument() })
