/**
 * Ningún pedido sale como anónimo si hay una sesión guardada (02-3 de la auditoría
 * del 22/12/2026).
 *
 * Con el token vencido y la renovación a medias, supabase-js no tiene token y manda el
 * pedido con la clave pública. El servidor contesta «sin permiso» (42501), que para la
 * app es un NO del servidor: la pantalla queda en error y el alta ni ofrece guardarse
 * en el teléfono. Es un problema de señal y se tiene que ver como tal.
 *
 * El ingreso y la renovación (`/auth/v1/`) van SIEMPRE con la clave pública: si el
 * freno los alcanzara, nadie podría volver a entrar. Por eso tiene su propio test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { dejarSesionEnElTelefono, instalarRed, limpiarRed, ok, sesionGuardada, type Red } from '../test/redDeSupabase'
import { esFalloDeRed } from '../utils/falloDeRed'

let red: Red

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(new Date('2026-12-22T10:00:00-03:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  limpiarRed()
})

/** Espera `promesa` corriendo el reloj, hasta un minuto. */
async function resolver<T>(promesa: PromiseLike<T>): Promise<T> {
  let fin: { valor: T } | null = null
  void Promise.resolve(promesa).then(valor => { fin = { valor } })
  for (let i = 0; i < 60 && !fin; i++) {
    await vi.advanceTimersByTimeAsync(1000)
    await new Promise(resolve => { globalThis.setImmediate(resolve) })
  }
  if (!fin) throw new Error('No contestó en un minuto')
  return (fin as { valor: T }).valor
}

describe('con una sesión guardada que no se pudo renovar', () => {
  beforeEach(() => {
    dejarSesionEnElTelefono('ana', -3600)
    // La señal va y viene: la renovación no llega, lo demás sí.
    red.senalDeSesion = false
  })

  it('una lectura no sale como anónima, y su error se reconoce como falta de señal', async () => {
    const { supabase } = await import('./supabase')

    const { error } = await resolver(supabase.from('productos').select('id'))

    expect(red.de('productos').filter(p => p.quien === 'ANONIMO')).toEqual([])
    expect(error).not.toBeNull()
    expect(esFalloDeRed(error)).toBe(true)
  })

  it('un guardado no sale como anónimo, y su error se reconoce como falta de señal', async () => {
    const { supabase } = await import('./supabase')

    const { error } = await resolver(supabase.rpc('crear_pedido_idempotente', {}))

    expect(red.de('crear_pedido_idempotente').filter(p => p.quien === 'ANONIMO')).toEqual([])
    expect(error).not.toBeNull()
    expect(esFalloDeRed(error)).toBe(true)
  })

  it('el ingreso y la renovación salen igual: la sesión vuelve cuando el servidor contesta', async () => {
    const { supabase } = await import('./supabase')
    await resolver(supabase.from('productos').select('id'))
    red.senalDeSesion = true

    const { data, error } = await resolver(supabase.auth.signInWithPassword({ email: 'ana@ejemplo.test', password: 'x' }))

    expect(error).toBeNull()
    expect(data.user?.id).toBe('ana')
    expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
    // Y a partir de ahí los pedidos salen con su usuario.
    red.respuestas.productos = () => ok([{ id: 1 }])
    const lectura = await resolver(supabase.from('productos').select('id'))
    expect(lectura.data).toEqual([{ id: 1 }])
    expect(red.de('productos').slice(-1)[0]?.quien).toBe('ana')
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('sin ninguna sesión guardada, los pedidos salen y contesta el servidor', async () => {
    const { supabase } = await import('./supabase')

    const { error } = await resolver(supabase.from('productos').select('id'))

    expect(red.de('productos')).toHaveLength(1)
    expect(error?.code).toBe('42501')
  })

  it('con la sesión al día, los pedidos salen con su usuario', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    red.respuestas.productos = () => ok([{ id: 1 }])
    const { supabase } = await import('./supabase')

    const { data } = await resolver(supabase.from('productos').select('id'))

    expect(data).toEqual([{ id: 1 }])
    expect(red.de('productos').map(p => p.quien)).toEqual(['ana'])
  })
})
