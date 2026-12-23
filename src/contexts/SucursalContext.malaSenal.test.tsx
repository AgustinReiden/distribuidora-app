/**
 * Los roles extra cuando falla sólo esa consulta (02-6 de la auditoría del 22/12/2026).
 *
 * Beto es preventista y además reparte. Si al abrir fallaba la consulta de roles extra,
 * entraba sin lo de repartir, y encima esa versión incompleta se guardaba en el teléfono
 * sobre la buena: abierta después sin señal, seguía igual.
 */
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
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
