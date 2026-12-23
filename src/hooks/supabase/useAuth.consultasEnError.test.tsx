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
  dejarSesionEnElTelefono, esperar, instalarRed, limpiarRed, ok, ponerNavegador, sesionGuardada, sinPermiso, type Red,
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

/**
 * Con el reloj del teléfono adelantado, toda sesión nueva parece vencida: cada pedido la renueva,
 * y cada renovación avisa. Si el aviso vuelve a pedir algo, no puede dispararse a sí mismo.
 */
async function abrirConElRelojAdelantado(tablas: string[]) {
  dejarSesionEnElTelefono('ana', -3600)
  red.adelantoDelReloj = 2 * 3600
  const { queryClient } = await import('../../lib/queryClient')
  const { useAuth, AuthProvider } = await import('./useAuth')
  const { supabase } = await import('../../lib/supabase')
  const estados: Record<string, string> = {}
  const Lista = ({ tabla }: { tabla: string }): null => {
    const consulta = useQuery({
      queryKey: [tabla],
      queryFn: async (): Promise<unknown> => {
        const { data, error } = await supabase.from(tabla).select('id, nombre')
        if (error) throw error
        return data
      },
    })
    estados[tabla] = consulta.isFetching ? 'pidiendo' : consulta.status
    return null
  }
  const Pantalla = () => (useAuth().user ? <>{tablas.map(t => <Lista key={t} tabla={t} />)}</> : null)
  render(<QueryClientProvider client={queryClient}><AuthProvider><Pantalla /></AuthProvider></QueryClientProvider>)
  await pasar(5)
  return { queryClient, supabase, estados }
}

it('con el reloj adelantado, una consulta con datos que falla una vez se recupera sin renovar en bucle', async () => {
  let falla = false
  red.respuestas.zonas = async () => {
    await esperar(50)
    return falla ? sinPermiso('zonas') : ok([{ id: 1, nombre: 'Centro' }])
  }
  const { queryClient, supabase, estados } = await abrirConElRelojAdelantado(['zonas'])
  expect(estados.zonas).toBe('success')
  falla = true
  void queryClient.refetchQueries({ queryKey: ['zonas'] })
  await pasar(1)
  expect(estados.zonas).toBe('error')
  falla = false
  await pasar(60)
  const antes = red.de('auth/token').length

  void supabase.from('otra').select('id').then(() => {})
  await pasar(4)

  expect(estados.zonas).toBe('success')
  expect(red.de('auth/token').length - antes).toBeLessThan(6)
}, 60_000)

it('con el reloj adelantado, dos consultas que siguen fallando no se despiertan una a la otra', async () => {
  let falla = false
  const contestar = (ms: number, tabla: string) => async () => {
    await esperar(ms)
    return falla ? sinPermiso(tabla) : ok([{ id: 1, nombre: 'Centro' }])
  }
  // La renovación tarda más que la consulta: el aviso de una llega con la otra ya en error.
  red.demoraRenovacion = 200
  red.respuestas.zonas = contestar(20, 'zonas')
  red.respuestas.productos = contestar(20, 'productos')
  const { queryClient, supabase } = await abrirConElRelojAdelantado(['zonas', 'productos'])
  falla = true
  void queryClient.refetchQueries({ queryKey: ['zonas'] })
  await pasar(1)
  void queryClient.refetchQueries({ queryKey: ['productos'] })
  await pasar(40)
  const antes = red.de('auth/token').length

  void supabase.from('otra').select('id').then(() => {})
  await pasar(10)

  expect(red.de('auth/token').length - antes).toBeLessThan(8)
}, 60_000)

it('con el reloj adelantado y el perfil en 502, la relectura del perfil no renueva la sesión en bucle', async () => {
  red.respuestas.perfiles = async () => {
    await esperar(50)
    return { status: 502, body: null }
  }
  await abrirConElRelojAdelantado(['zonas'])
  await pasar(60)
  const antes = red.de('auth/token').length

  await pasar(60)

  expect(red.de('auth/token').length - antes).toBeLessThan(12)
  // No es que dejó de intentar: cuando el servidor contesta, el perfil se lee.
  const lecturas = red.de('perfiles').length
  await pasar(60)
  expect(red.de('perfiles').length).toBeGreaterThan(lecturas)
}, 60_000)
