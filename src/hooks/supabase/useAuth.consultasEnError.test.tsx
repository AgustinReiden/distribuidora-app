/**
 * 02-3 de la auditoría del 22/12/2026: la pantalla que falló al volver la señal se
 * tiene que recuperar sola cuando la sesión se renueva.
 *
 * Hoy la consulta sale sin token, el servidor contesta «sin permiso», no se reintenta
 * y queda en error hasta que alguien toca «Reintentar», aunque un minuto después ya
 * haya sesión. Se vuelven a pedir SÓLO las que quedaron en error: pedir todo de nuevo
 * con mala señal es lo que menos conviene.
 *
 * Con el supabase-js y el `queryClient` reales, y el reloj falso.
 */
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  dejarSesionEnElTelefono, instalarRed, limpiarRed, ok, ponerNavegador, sesionGuardada, type Red,
} from '../../test/redDeSupabase'

let red: Red

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(new Date('2026-12-22T10:00:00-03:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  ponerNavegador(true)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  limpiarRed()
})

async function pasar(segundos: number): Promise<void> {
  for (let i = 0; i < segundos; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      await new Promise(resolve => { globalThis.setImmediate(resolve) })
    })
  }
}

it('al volver la señal, lo que quedó en error se pide solo; lo que estaba bien no se vuelve a pedir', async () => {
  dejarSesionEnElTelefono('ana', 1800)
  red.respuestas.zonas = () => ok([{ id: 1, nombre: 'Centro' }])
  red.respuestas.productos = () => ok([{ id: 7, nombre: 'Harina' }])
  const { queryClient } = await import('../../lib/queryClient')
  const { useAuth, AuthProvider } = await import('./useAuth')
  const { supabase } = await import('../../lib/supabase')

  const leer = (tabla: string) => async (): Promise<unknown> => {
    const { data, error } = await supabase.from(tabla).select('id, nombre')
    if (error) throw error
    return data
  }
  const estados: Record<string, string> = {}
  const Lista = ({ tabla }: { tabla: string }): null => {
    estados[tabla] = useQuery({ queryKey: [tabla], queryFn: leer(tabla) }).status
    return null
  }
  let abrirProductos = false
  const Pantalla = () => {
    const { user } = useAuth()
    if (!user) return null
    return <><Lista tabla="zonas" />{abrirProductos && <Lista tabla="productos" />}</>
  }
  const arbol = () => (
    <QueryClientProvider client={queryClient}><AuthProvider><Pantalla /></AuthProvider></QueryClientProvider>
  )

  const { rerender } = render(arbol())
  await pasar(5)
  expect(estados.zonas).toBe('success')
  expect(red.de('zonas')).toHaveLength(1)

  // Se queda sin señal pasado el momento en que la sesión se renueva, y vence. El
  // teléfono dice que hay red: la señal está, pero no pasa datos.
  await pasar(1645)
  red.senal = false
  await pasar(200)
  expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: false })

  // Vuelve, y enseguida se abre la pantalla de productos.
  red.senal = true
  abrirProductos = true
  rerender(arbol())
  await pasar(120)

  expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
  expect(estados.productos).toBe('success')
  expect(red.de('productos').filter(p => p.quien === 'ANONIMO')).toEqual([])
  // La que ya estaba bien no se volvió a pedir.
  expect(red.de('zonas')).toHaveLength(1)
}, 60_000)
