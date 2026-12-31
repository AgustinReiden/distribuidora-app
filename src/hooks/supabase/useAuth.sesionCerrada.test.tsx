/**
 * La clave se cambió en otro equipo: la sesión de éste se cerró en el servidor, pero su pase sigue vivo cerca de una
 * hora. El server ya no le muestra nada y las listas quedaban vacías, sin ningún aviso.
 *
 * Con el supabase-js real y el servidor simulado: que la librería conserve la sesión rechazada mientras el pase no
 * venció es justo lo que dejaba a la persona adentro.
 */
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { CLAVE_SESION, dejarSesionEnElTelefono, instalarRed, limpiarRed, ok, sesionDe, sesionGuardada, type Red } from '../../test/redDeSupabase'

let red: Red
let auth: { user: { id: string } | null; perfil: { id: string } | null; login: (e: string, p: string) => Promise<unknown> }

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  red = instalarRed()
})

afterEach(() => {
  cleanup()
  limpiarRed()
  vi.restoreAllMocks()
})

const esperar = (ms = 60): Promise<void> => act(async () => { await new Promise(r => setTimeout(r, ms)) })

async function abrirLaApp(): Promise<void> {
  const { useAuth, AuthProvider } = await import('./useAuth')
  const Ver = (): null => { auth = useAuth() as unknown as typeof auth; return null }
  render(<AuthProvider><Ver /></AuthProvider>)
  await vi.waitFor(() => expect(auth?.perfil?.id ?? auth?.user).toBeTruthy())
  await esperar()
}

async function volverElFoco(): Promise<void> {
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await esperar()
}

/** Se cambió la clave en otro equipo: ni el pase ni la renovación de éste valen. */
function cerrarEnOtroEquipo(): void {
  red.respuestas.mi_sesion_abierta = () => ok(false)
  red.rechazaLaSesion = true
}

const aviso = async (): Promise<string | null> => (await import('../../utils/avisoDeCierreDeSesion')).leerAvisoDeCierre()

describe('la sesión que se cerró en otro equipo sale con un aviso', () => {
  it('al volver a la app: va al ingreso y dice por qué', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    expect(auth.user?.id).toBe('ana')

    cerrarEnOtroEquipo()
    await volverElFoco()

    await vi.waitFor(() => expect(auth.user).toBeNull())
    expect(await aviso()).toBe('sesion-cerrada')
    await vi.waitFor(() => expect(sesionGuardada()).toBeNull())
  })

  it('al abrirla de nuevo, sin esperar a que vuelva el foco', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    cerrarEnOtroEquipo()
    const { useAuth, AuthProvider } = await import('./useAuth')
    const Ver = (): null => { auth = useAuth() as unknown as typeof auth; return null }
    render(<AuthProvider><Ver /></AuthProvider>)

    await vi.waitFor(async () => expect(await aviso()).toBe('sesion-cerrada'))
    await vi.waitFor(() => expect(auth.user).toBeNull())
  })

  it('y puede volver a entrar con la clave nueva', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    cerrarEnOtroEquipo()
    await volverElFoco()
    await vi.waitFor(() => expect(sesionGuardada()).toBeNull())

    red.respuestas = {}
    red.rechazaLaSesion = false
    await act(async () => { await auth.login('ana@ejemplo.test', 'la-de-ahora') })
    await esperar()

    expect(auth.user?.id).toBe('ana')
    expect(auth.perfil?.id).toBe('ana')
  })

  it('pasada la hora, al abrirla: la librería la descarta sola, y también dice por qué, una vez', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    cerrarEnOtroEquipo()
    const { useAuth, AuthProvider } = await import('./useAuth')
    let cargando = true
    const Ver = (): null => { const a = useAuth(); cargando = a.loading; auth = a as unknown as typeof auth; return null }
    const { unmount } = render(<AuthProvider><Ver /></AuthProvider>)
    await vi.waitFor(() => expect(cargando).toBe(false))

    expect(auth.user).toBeNull()
    expect(await aviso()).toBe('sesion-cerrada')

    // Ya lo leyó: abrirla de nuevo sin entrar no lo repite.
    const { olvidarAvisoDeCierre } = await import('../../utils/avisoDeCierreDeSesion')
    unmount()
    olvidarAvisoDeCierre()
    cargando = true
    render(<AuthProvider><Ver /></AuthProvider>)
    await vi.waitFor(() => expect(cargando).toBe(false))
    expect(await aviso()).toBeNull()
  })

  it('pasada la hora, con la app suspendida: dice por qué y conserva las claves de los cobros sin confirmar', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    const { requestIdPersistente } = await import('../../utils/requestIdPersistente')
    const clave = requestIdPersistente('cobro-en-duda')

    localStorage.setItem(CLAVE_SESION, JSON.stringify(sesionDe('ana', -60)))
    cerrarEnOtroEquipo()
    await volverElFoco()

    await vi.waitFor(() => expect(auth.user).toBeNull())
    expect(await aviso()).toBe('sesion-cerrada')

    red.respuestas = {}
    red.rechazaLaSesion = false
    await act(async () => { await auth.login('ana@ejemplo.test', 'la-de-ahora') })
    await esperar()
    expect(requestIdPersistente('cobro-en-duda')).toBe(clave)
  })

  it('salir por su cuenta no deja ningún aviso, tampoco en la otra pestaña ni al volver a abrir', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    // La otra pestaña: borra el perfil guardado y la sesión, y a ésta le llega el SIGNED_OUT.
    localStorage.removeItem('distribuidora:ultimo-perfil')
    const { supabase } = await import('../../lib/supabase')
    await act(async () => { await supabase.auth.signOut({ scope: 'local' }) })
    await vi.waitFor(() => expect(auth.user).toBeNull())
    expect(await aviso()).toBeNull()
  })

  it('cambiar la clave propia no tapa la app: lo que estaba a medio cargar sigue en pantalla', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    const { useAuth, AuthProvider } = await import('./useAuth')
    const cargas: boolean[] = []
    const Ver = (): null => { const a = useAuth(); cargas.push(a.loading); auth = a as unknown as typeof auth; return null }
    render(<AuthProvider><Ver /></AuthProvider>)
    await vi.waitFor(() => expect(auth.perfil?.id).toBe('ana'))
    await esperar()
    cargas.length = 0
    const antes = red.de('perfiles').length

    const { supabase } = await import('../../lib/supabase')
    const interno = supabase.auth as unknown as { _notifyAllSubscribers: (e: string, s: unknown) => Promise<void> }
    await act(async () => { await interno._notifyAllSubscribers('USER_UPDATED', sesionDe('ana', 3600)) })
    await esperar()

    // Se relee (la marca de la provisoria pudo cambiar), sin pasar por el «cargando», que desmonta la app.
    expect(red.de('perfiles').length).toBeGreaterThan(antes)
    expect(cargas).not.toContain(true)
    expect(auth.user?.id).toBe('ana')
  })

  it('el aviso dice qué pasa con lo que estaba a medio cargar y con la cola', async () => {
    const { MENSAJES_DE_CIERRE } = await import('../../utils/avisoDeCierreDeSesion')
    expect(MENSAJES_DE_CIERRE['sesion-cerrada']).toMatch(/se cambió tu clave.*no se guardó.*cola.*se conserva/)
  })
})

describe('lo que no es una sesión cerrada no saca a nadie', () => {
  const casos: Array<[string, () => void]> = [
    ['la sesión sigue abierta', () => { red.respuestas.mi_sesion_abierta = () => ok(true) }],
    ['la función no existe (antes de la migración, o después de volver atrás)', () => {
      red.respuestas.mi_sesion_abierta = () => ({ status: 404, body: { code: 'PGRST202', message: 'Could not find the function', details: null, hint: null } })
      red.rechazaLaSesion = true
    }],
    ['el servidor falla', () => {
      red.respuestas.mi_sesion_abierta = () => ({ status: 500, body: { message: 'x' } })
      red.rechazaLaSesion = true
    }],
    ['dice cerrada, pero el servicio de sesiones no contesta', () => {
      red.respuestas.mi_sesion_abierta = () => ok(false)
      red.alRenovar = () => ({ status: 429, body: { code: 'over_request_rate_limit', error_code: 'over_request_rate_limit', msg: 'Rate limit' } })
    }],
    ['no hay señal', () => { red.senal = false }],
  ]
  for (const [nombre, preparar] of casos) {
    it(nombre, async () => {
      dejarSesionEnElTelefono('ana', 3600)
      await abrirLaApp()

      preparar()
      await volverElFoco()

      expect(auth.user?.id).toBe('ana')
      expect(auth.perfil?.id).toBe('ana')
      expect(await aviso()).toBeNull()
      expect(sesionGuardada()?.usuario).toBe('ana')
    })
  }

  it('al abrir se pregunta una sola vez, y al volver una más', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    expect(red.de('mi_sesion_abierta')).toHaveLength(1)

    await volverElFoco()
    expect(red.de('mi_sesion_abierta')).toHaveLength(2)
  })

  it('otra pestaña ya volvió a entrar: se queda, y pide de nuevo lo que había venido vacío', async () => {
    dejarSesionEnElTelefono('ana', 3600)
    await abrirLaApp()
    const { queryClient } = await import('../../lib/queryClient')
    const reiniciar = vi.spyOn(queryClient, 'resetQueries')

    red.respuestas.mi_sesion_abierta = () => {
      localStorage.setItem(CLAVE_SESION, JSON.stringify(sesionDe('ana', 3600, 7)))
      return ok(false)
    }
    await volverElFoco()

    expect(auth.user?.id).toBe('ana')
    expect(await aviso()).toBeNull()
    expect(reiniciar).toHaveBeenCalledTimes(1)
  })
})
