/** El registro de errores: de qué versión, de quién (sólo el uuid), con qué rol y en qué sucursal. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execSync } from 'node:child_process'
const s = vi.hoisted(() => ({ init: vi.fn(), setUser: vi.fn(), setTag: vi.fn(), setTags: vi.fn() }))
vi.mock('@sentry/react', () => ({ ...s, replayIntegration: vi.fn(), browserTracingIntegration: vi.fn(), feedbackIntegration: vi.fn(), captureException: vi.fn(), captureMessage: vi.fn(), addBreadcrumb: vi.fn(), startSpan: vi.fn(), withScope: vi.fn(), ErrorBoundary: () => null }))
declare const __APP_BUILD_ID__: string
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.stubEnv('VITE_SENTRY_DSN', 'https://public@sentry.example/1'); vi.stubEnv('PROD', true) })
afterEach(() => vi.unstubAllEnvs())
type Mod = { initSentry: () => void; setUser: (u: unknown) => void; identificarSesion: (x: unknown) => void }
const cargar = async () => (await import('./sentry')) as unknown as Mod
const etiquetas = () => Object.assign({}, ...s.setTags.mock.calls.map(c => c[0]), Object.fromEntries(s.setTag.mock.calls))

describe('registro de errores', () => {
  it('E1 · cada error dice de qué versión publicada es', async () => {
    (await cargar()).initSentry()
    expect(s.init.mock.calls[0][0].release).toBe(`distribuidora-app@${__APP_BUILD_ID__}`)
  })
  it('E2 · dice quién, con qué rol y en qué sucursal, sin nombre ni email', async () => {
    (await cargar()).identificarSesion({ id: 'uuid-1', rol: 'preventista', sucursalId: 2, email: 'a@x.invalid', nombre: 'Juan' })
    expect(s.setUser).toHaveBeenLastCalledWith({ id: 'uuid-1' })
    expect(etiquetas()).toEqual({ rol: 'preventista', sucursal_id: '2' })
  })
  it('E3 · al salir se borra', async () => {
    (await cargar()).identificarSesion(null)
    expect(s.setUser).toHaveBeenLastCalledWith(null)
  })
  it('E4 · por ningún camino sale el email o el nombre', async () => {
    const m = await cargar()
    m.setUser?.({ id: 'uuid-1', email: 'a@x.invalid', nombre: 'Juan', username: 'juan' })
    expect(JSON.stringify(s.setUser.mock.calls)).not.toMatch(/invalid|Juan|juan/)
  })
  it('E5 · la app lo usa de verdad al entrar y al cambiar de sucursal', () => {
    let usos = ''
    try { usos = execSync('git grep -l identificarSesion -- src', { encoding: 'utf8' }) } catch { /* sin resultados */ }
    expect(usos.split('\n').filter(f => f && !/lib\/sentry|test/.test(f))).not.toEqual([])
  })
})
