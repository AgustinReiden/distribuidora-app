/**
 * Los roles extra cuando falla sólo esa consulta (02-6 de la auditoría del 22/12/2026).
 *
 * Beto es preventista y además reparte. Si al abrir fallaba la consulta de roles extra,
 * entraba sin lo de repartir, y encima esa versión incompleta se guardaba en el teléfono
 * sobre la buena: abierta después sin señal, seguía igual.
 */
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { CLAVE_SUCURSALES, dejarSesionEnElTelefono, instalarRed, limpiarRed, ok, type Red } from '../test/redDeSupabase'

let red: Red

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  dejarSesionEnElTelefono('beto', 1800)
  red.respuestas.usuario_sucursales = () => ok([
    { id: 1, usuario_id: 'beto', sucursal_id: 2, es_default: true, sucursal: { id: 2, nombre: 'Norte' } },
  ])
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  limpiarRed()
})

const fallaPasajera = () => ({
  status: 500,
  body: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null },
})

function guardarCopia(userId: string, rolesExtra: string[]): void {
  localStorage.setItem(CLAVE_SUCURSALES, JSON.stringify({
    userId, sucursales: [{ id: 2, nombre: 'Norte', rol: 'preventista', rolesExtra }],
  }))
}

const rolesEnLaCopia = (): string[] | undefined =>
  (JSON.parse(localStorage.getItem(CLAVE_SUCURSALES) ?? 'null') as { sucursales: Array<{ rolesExtra: string[] }> } | null)
    ?.sucursales[0].rolesExtra

async function rolesExtraAlAbrir(): Promise<string[]> {
  const { SucursalProvider, useSucursal } = await import('./SucursalContext')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useSucursal(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <SucursalProvider userId="beto" globalRol="preventista">{children}</SucursalProvider>
      </QueryClientProvider>
    ),
  })
  await waitFor(() => expect(result.current.currentSucursalId).toBe(2))
  return result.current.currentSucursalRolesExtra
}

describe('02-6 — falla sólo la consulta de roles extra', () => {
  it('usa los de la copia guardada del mismo usuario', async () => {
    guardarCopia('beto', ['transportista'])
    red.respuestas.perfil_roles = fallaPasajera

    expect(await rolesExtraAlAbrir()).toEqual(['transportista'])
  })

  it('no pisa la copia guardada con la versión sin roles', async () => {
    guardarCopia('beto', ['transportista'])
    red.respuestas.perfil_roles = fallaPasajera

    await rolesExtraAlAbrir()

    expect(rolesEnLaCopia()).toEqual(['transportista'])
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('la copia de otra persona no le presta sus roles', async () => {
    guardarCopia('ana', ['transportista'])
    red.respuestas.perfil_roles = fallaPasajera

    expect(await rolesExtraAlAbrir()).toEqual([])
  })

  it('si el servidor contesta que ya no reparte, se le saca, también de la copia', async () => {
    guardarCopia('beto', ['transportista'])
    red.respuestas.perfil_roles = () => ok([])

    expect(await rolesExtraAlAbrir()).toEqual([])
    expect(rolesEnLaCopia()).toEqual([])
  })
})

describe('lo que encontró la revisión del PR', () => {
  type Quien = { userId: string }

  async function montar(userId = 'beto') {
    const { SucursalProvider, useSucursal } = await import('./SucursalContext')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let quien: Quien = { userId }
    const vista = renderHook(() => useSucursal(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>
          <SucursalProvider userId={quien.userId} globalRol="preventista">{children}</SucursalProvider>
        </QueryClientProvider>
      ),
    })
    return { ...vista, entra: (otro: string) => { quien = { userId: otro }; vista.rerender() } }
  }
  const veces = (): number => red.de('usuario_sucursales').length

  it('la respuesta tardía de Ana, con los roles extra en error, no borra la copia de Beto', async () => {
    let contestarle = (): void => {}
    const deAna = new Promise<void>(resolve => { contestarle = resolve })
    const respuestaDeBeto = red.respuestas.usuario_sucursales
    red.respuestas.usuario_sucursales = async () => { await deAna; return ok([]) }
    red.respuestas.perfil_roles = async () => { await deAna; return fallaPasajera() }
    const { result, entra } = await montar('ana')
    await waitFor(() => expect(veces()).toBe(1))
    red.respuestas.usuario_sucursales = respuestaDeBeto
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])
    entra('beto')
    await waitFor(() => expect(result.current.currentSucursalRolesExtra).toEqual(['transportista']))

    contestarle()
    await new Promise(resolve => { setTimeout(resolve, 100) })

    expect(rolesEnLaCopia()).toEqual(['transportista'])
    expect(result.current.currentSucursalId).toBe(2)
  })

  it('abierta con la copia, al volver la red pregunta de nuevo; confirmada, no pregunta más', async () => {
    guardarCopia('beto', [])
    const buena = red.respuestas.usuario_sucursales
    red.respuestas.usuario_sucursales = fallaPasajera
    const { result } = await montar()
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.currentSucursalId).toBe(2)
    red.respuestas.usuario_sucursales = buena
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])

    act(() => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(result.current.currentSucursalRolesExtra).toEqual(['transportista']))

    const antes = veces()
    act(() => { window.dispatchEvent(new Event('online')) })
    await new Promise(resolve => { setTimeout(resolve, 100) })
    expect(veces()).toBe(antes)
  })

  it('si falló sólo la de roles extra, también vuelve a preguntar', async () => {
    red.respuestas.perfil_roles = fallaPasajera
    const { result } = await montar()
    await waitFor(() => expect(result.current.currentSucursalId).toBe(2))
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])

    act(() => { window.dispatchEvent(new Event('online')) })

    await waitFor(() => expect(result.current.currentSucursalRolesExtra).toEqual(['transportista']))
  })

  it('si al volver a preguntar falla otra vez, sigue con lo que había', async () => {
    guardarCopia('beto', ['transportista'])
    red.respuestas.usuario_sucursales = fallaPasajera
    const { result } = await montar()
    await waitFor(() => expect(result.current.loading).toBe(false))
    const antes = veces()

    act(() => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(veces()).toBe(antes + 1))
    await new Promise(resolve => { setTimeout(resolve, 100) })

    expect(result.current.currentSucursalId).toBe(2)
    expect(result.current.currentSucursalRolesExtra).toEqual(['transportista'])
    expect(result.current.loading).toBe(false)
    expect(result.current.sinRespuesta).toBe(false)
  })

  it('volver a preguntar no cambia la sucursal de esta pestaña por la que eligió otra', async () => {
    const dos = [{ id: 2, nombre: 'Norte' }, { id: 3, nombre: 'Sur' }]
    localStorage.setItem(CLAVE_SUCURSALES, JSON.stringify({
      userId: 'beto', sucursales: dos.map(s => ({ ...s, rol: 'preventista', rolesExtra: [] })),
    }))
    red.respuestas.usuario_sucursales = fallaPasajera
    const { result } = await montar()
    await waitFor(() => expect(result.current.currentSucursalId).toBe(2))
    const { SUCURSAL_STORAGE_KEY } = await import('../lib/sucursalStorageKey')
    localStorage.setItem(SUCURSAL_STORAGE_KEY, '3')
    red.respuestas.usuario_sucursales = () => ok(dos.map((s, i) => (
      { id: i, usuario_id: 'beto', sucursal_id: s.id, es_default: s.id === 3, sucursal: s }
    )))
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])

    act(() => { window.dispatchEvent(new Event('online')) })

    await waitFor(() => expect(result.current.currentSucursalRolesExtra).toEqual(['transportista']))
    expect(result.current.currentSucursalId).toBe(2)
  })
})
