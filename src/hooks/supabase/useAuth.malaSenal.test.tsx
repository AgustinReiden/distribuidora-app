/**
 * Trabajar con mala señal: la sesión (02-1 y 02-3 de la auditoría del 22/12/2026).
 *
 * El token dura una hora. Quien abre la app pasado ese rato y sin señal terminaba en
 * la pantalla de ingreso, sin forma de volver a entrar: la app tomaba «no pude
 * renovar la sesión» como «esta sesión no vale». Acá se prueba con el supabase-js
 * real y el servidor simulado (`src/test/redDeSupabase.ts`), con el reloj falso.
 *
 * El segundo bloque es lo que hoy anda y tiene que seguir igual: que la app no cierre
 * por la señal no puede significar que no cierre cuando corresponde.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { AuthContextValue } from './useAuth'
import {
  CLAVE_SESION, CLAVE_SUCURSALES, dejarSesionEnElTelefono, esperar, instalarRed, limpiarRed, ok, perfilDe,
  ponerNavegador, sesionDe, sesionGuardada, type Red, type Respuesta,
} from '../../test/redDeSupabase'

let red: Red
let auth: AuthContextValue
/** La pantalla de cada render: `pantallasDurante` mira una vez por segundo y se pierde un parpadeo. */
let renders: Pantalla[] = []

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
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

/** Corre el reloj, dejando que se resuelva lo que quedó en el aire en cada paso. */
async function pasar(segundos: number, paso = 1): Promise<void> {
  for (let t = 0; t < segundos; t += paso) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(paso * 1000)
      await new Promise(resolve => { globalThis.setImmediate(resolve) })
    })
  }
}

type Pantalla = 'CARGANDO' | 'INGRESO' | `APP de ${string}`

const pantalla = (): Pantalla => {
  if (auth.loading) return 'CARGANDO'
  return auth.user && auth.perfil ? `APP de ${auth.user.id}` : 'INGRESO'
}

/** Las pantallas por las que pasó la app en ese rato, sin repetir las seguidas. */
async function pantallasDurante(segundos: number): Promise<Pantalla[]> {
  const vistas: Pantalla[] = [pantalla()]
  for (let i = 0; i < segundos; i++) {
    await pasar(1)
    if (pantalla() !== vistas[vistas.length - 1]) vistas.push(pantalla())
  }
  return vistas
}

async function abrirLaApp(): Promise<void> {
  const { useAuth, AuthProvider } = await import('./useAuth')
  const Ver = (): null => {
    auth = useAuth()
    renders.push(pantalla())
    return null
  }
  render(<AuthProvider><Ver /></AuthProvider>)
}

function quedarSinSenal(): void {
  red.senal = false
  ponerNavegador(false)
}

function volverLaSenal(): void {
  red.senal = true
  ponerNavegador(true)
}

const avisoDeCierre = async (): Promise<string | null> => {
  const { leerAvisoDeCierre } = await import('../../utils/avisoDeCierreDeSesion')
  return leerAvisoDeCierre()
}

describe('02-1 — sin señal, la app abre con lo guardado y no cierra la sesión', () => {
  it('sesión vencida y sin señal (el teléfono lo sabe): abre con el usuario y el perfil guardados', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    localStorage.setItem(CLAVE_SUCURSALES, JSON.stringify({ userId: 'ana', sucursales: [{ id: 2, nombre: 'Norte' }] }))
    quedarSinSenal()

    await abrirLaApp()
    const vistas = await pantallasDurante(60)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(auth.perfil?.nombre).toBe('Usuario ana')
    expect(sesionGuardada()?.usuario).toBe('ana')
    // Las sucursales guardadas son lo que abre el resto de la app: no se pueden perder.
    expect(localStorage.getItem(CLAVE_SUCURSALES)).not.toBeNull()
  })

  it('sesión vencida y señal que no pasa datos (el teléfono dice que hay red): también abre', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.senal = false

    await abrirLaApp()
    const vistas = await pantallasDurante(60)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()?.usuario).toBe('ana')
  })

  it('la renovación tarda más que el tope de la app (20 s): no pasa por el ingreso y la sesión queda renovada', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.demoraRenovacion = 20_000

    await abrirLaApp()
    const vistas = await pantallasDurante(60)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
  })

  it('la librería contesta «sin sesión» por un fallo de red, sin lanzar: no se toma como sesión cerrada', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.senal = false
    // El primer intento agota sus reintentos; el fallo queda anotado un minuto y el
    // siguiente `getSession` devuelve `session: null` con el error, enseguida.
    const { supabase } = await import('../../lib/supabase')
    const primero = supabase.auth.getSession()
    await pasar(40)
    const { data, error } = await primero
    expect(data.session).toBeNull()
    expect(error).not.toBeNull()

    await abrirLaApp()
    const vistas = await pantallasDurante(10)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()?.usuario).toBe('ana')
  })

  it('el arranque llega a su tope (18 s) con el perfil a medio leer: abre con el perfil guardado', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.demoraRenovacion = 12_000
    red.respuestas.perfiles = async () => {
      await esperar(10_000)
      return ok([perfilDe('ana')])
    }

    await abrirLaApp()
    const vistas = await pantallasDurante(60)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
  })

  it('el perfil no se pudo leer y la renovación que sigue falla por la red: abre con el perfil guardado', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    red.respuestas.perfiles = () => ({ status: 401, body: { code: 'PGRST301', message: 'JWT expired', details: null, hint: null } })
    red.senalDeSesion = false
    const { supabase } = await import('../../lib/supabase')
    const intento = supabase.auth.refreshSession()
    await pasar(40)
    expect((await intento).error).not.toBeNull()

    await abrirLaApp()
    const vistas = await pantallasDurante(10)

    expect(vistas).not.toContain('INGRESO')
    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()?.usuario).toBe('ana')
  })
})

describe('02-3 — cuando vuelve la señal', () => {
  it('la sesión se renueva sola, sin pasar por el ingreso', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)

    volverLaSenal()
    const vistas = await pantallasDurante(90)

    expect(vistas).toEqual(['APP de ana'])
    expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
  })

  it('al renovarse, se vuelve a leer el perfil: un cambio de rol se ve en menos de 2 minutos', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    red.perfiles.ana = perfilDe('ana', { rol: 'encargado' })

    volverLaSenal()
    await pasar(120)

    expect(auth.perfil?.rol).toBe('encargado')
  })

  it('si mientras tanto lo desactivaron, sale con su motivo en menos de 2 minutos', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    expect(pantalla()).toBe('APP de ana')
    red.perfiles.ana = perfilDe('ana', { activo: false })

    volverLaSenal()
    await pasar(120)

    expect(pantalla()).toBe('INGRESO')
    expect(await avisoDeCierre()).toBe('desactivado')
  })

  it('si el servidor rechaza la sesión, recién ahí pide ingresar, en menos de 90 segundos', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    expect(pantalla()).toBe('APP de ana')
    red.rechazaLaSesion = true

    volverLaSenal()
    await pasar(90)

    expect(pantalla()).toBe('INGRESO')
    expect(sesionGuardada()).toBeNull()
  })

  it('abierta sin señal con la sesión de Ana vencida, sale Ana y entra Beto: queda Beto', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    expect(pantalla()).toBe('APP de ana')

    await saleAnaYEntraBeto()

    expect(await pantallasDurante(90)).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
  })

  it('abierta sin señal, a las 8 horas sin tocarla se cierra igual por inactividad', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    expect(pantalla()).toBe('APP de ana')

    await pasar(8 * 3600 + 120, 60)

    expect(pantalla()).toBe('INGRESO')
    expect(await avisoDeCierre()).toBe('inactividad')
  })
})

async function saleAnaYEntraBeto(): Promise<void> {
  await act(async () => {
    void auth.logout()
    await vi.advanceTimersByTimeAsync(0)
  })
  await pasar(3)
  expect(pantalla()).toBe('INGRESO')

  volverLaSenal()
  await act(async () => { void auth.login('beto@ejemplo.test', 'x').catch(() => {}) })
  await pasar(5)
  expect(pantalla()).toBe('APP de beto')
}

/**
 * La salida de uno no puede cerrar la sesión del que entra después. Con la sesión vencida,
 * `signOut` de la librería espera la renovación en curso y recién ahí borra la sesión que haya
 * en ese momento, que ya era la de Beto. Con la sesión vigente borra primero (ya andaba).
 */
describe('un teléfono compartido con mala señal: sale Ana y Beto entra enseguida', () => {
  it('con la renovación de Ana a medias: queda Beto', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.senal = false
    await abrirLaApp()
    await pasar(3)

    await saleAnaYEntraBeto()

    expect(await pantallasDurante(90)).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
  })

  it('con el cierre de Ana sin contestar: queda Beto, y el servidor cierra la de Ana', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    await abrirLaApp()
    await pasar(5)
    expect(pantalla()).toBe('APP de ana')
    red.demoraSalida = 30_000

    await saleAnaYEntraBeto()

    expect(await pantallasDurante(90)).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
    expect(red.de('auth/logout').map(p => p.quien)).toEqual(['ana'])
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('sin señal y con la sesión sin vencer: abre con el perfil guardado', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    quedarSinSenal()

    await abrirLaApp()
    await pasar(20)

    expect(pantalla()).toBe('APP de ana')
  })

  it('con señal, una sesión que el servidor rechaza pide ingresar enseguida', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.rechazaLaSesion = true

    await abrirLaApp()
    await pasar(5)

    expect(pantalla()).toBe('INGRESO')
    expect(sesionGuardada()).toBeNull()
  })

  it('al cerrarse por un rechazo del servidor, se conservan las claves de reintento', async () => {
    localStorage.setItem('distribuidora:alta-en-duda:ana', '{"id":"clave-1"}')
    localStorage.setItem('distribuidora:cobros-sin-confirmar:ana', '{"clave":"clave-2"}')
    dejarSesionEnElTelefono('ana', -3600)
    red.rechazaLaSesion = true

    await abrirLaApp()
    await pasar(5)

    expect(pantalla()).toBe('INGRESO')
    expect(localStorage.getItem('distribuidora:alta-en-duda:ana')).toBe('{"id":"clave-1"}')
    expect(localStorage.getItem('distribuidora:cobros-sin-confirmar:ana')).toBe('{"clave":"clave-2"}')
  })

  it('un usuario desactivado no entra y se le dice por qué', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    red.perfiles.ana = perfilDe('ana', { activo: false })

    await abrirLaApp()
    await pasar(5)

    expect(pantalla()).toBe('INGRESO')
    expect(await avisoDeCierre()).toBe('desactivado')
  })

  it('con señal, a las 8 horas sin tocarla se cierra por inactividad', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    await abrirLaApp()
    await pasar(5)
    expect(pantalla()).toBe('APP de ana')

    await pasar(8 * 3600 + 120, 60)

    expect(pantalla()).toBe('INGRESO')
    expect(await avisoDeCierre()).toBe('inactividad')
  })

  it('sin señal, la sesión de Ana no abre con el perfil guardado de otra persona', async () => {
    dejarSesionEnElTelefono('ana', -3600, perfilDe('beto', { rol: 'admin' }))
    quedarSinSenal()

    await abrirLaApp()
    const vistas = await pantallasDurante(60)

    expect(vistas.filter(v => v.startsWith('APP'))).toEqual([])
    expect(auth.perfil).toBeNull()
  })

  it('Ana sale sin señal y entra Beto en el mismo teléfono: queda Beto, y Ana no vuelve sola', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    await abrirLaApp()
    await pasar(5)
    expect(pantalla()).toBe('APP de ana')
    quedarSinSenal()

    await saleAnaYEntraBeto()

    expect(await pantallasDurante(90)).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
  })
})

describe('lo que encontró la revisión del PR', () => {
  it('sesión vigente, sin fila de perfil y la renovación rechazada por el servidor: pide ingresar', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    red.respuestas.perfiles = () => ok([])
    red.rechazaLaSesion = true

    await abrirLaApp()
    await pasar(10)

    expect(pantalla()).toBe('INGRESO')
    expect(sesionGuardada()).toBeNull()
  })

  it('sesión vigente, sin fila de perfil y el servicio de sesiones caído: sigue con lo guardado', async () => {
    dejarSesionEnElTelefono('ana', 1800)
    red.respuestas.perfiles = () => ok([])
    red.caeLaSesion = true

    await abrirLaApp()
    await pasar(45)

    expect(pantalla()).toBe('APP de ana')
    expect(sesionGuardada()?.usuario).toBe('ana')
  })

  it('con la relectura del perfil de Ana colgada, sale Ana y entra Beto: Beto no pasa por el ingreso', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    quedarSinSenal()
    await abrirLaApp()
    await pasar(45)
    expect(pantalla()).toBe('APP de ana')
    red.respuestas.perfiles = async () => {
      const quien = red.de('perfiles').slice(-1)[0].quien
      if (quien === 'ana') return new Promise(() => {})
      await esperar(500)
      return ok([perfilDe(quien)])
    }
    // Sin el evento `online`: la relectura que se cuelga es la de la sesión renovada.
    red.senal = true
    for (let i = 0; i < 90 && !sesionGuardada()?.vigente; i++) await pasar(1)
    expect(sesionGuardada()).toEqual({ usuario: 'ana', vigente: true })
    await pasar(1)

    await saleAnaYEntraBeto()
    renders = ['APP de beto']
    await pasar(40, 0.1)

    expect([...new Set(renders)]).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
  })

  it('sale Ana con la renovación a medias y Beto escribe mal la clave una vez: después entra y queda', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    red.senal = false
    await abrirLaApp()
    await pasar(3)
    await act(async () => {
      void auth.logout()
      await vi.advanceTimersByTimeAsync(0)
    })
    await pasar(3)
    red.senal = true
    red.ingreso = () => ({ status: 400, body: { code: 'invalid_credentials', msg: 'Invalid login credentials' } })
    let motivo: unknown
    await act(async () => { await auth.login('beto@ejemplo.test', 'mal').catch((e: unknown) => { motivo = e }) })
    expect(String(motivo)).toContain('Invalid login credentials')
    red.ingreso = null

    await act(async () => { void auth.login('beto@ejemplo.test', 'x').catch(() => {}) })
    await pasar(1)

    expect(pantalla()).toBe('APP de beto')
    expect(await pantallasDurante(90)).toEqual(['APP de beto'])
    expect(sesionGuardada()?.usuario).toBe('beto')
  })
})

describe('la renovación falla, pero el servidor no rechazó la sesión', () => {
  /** La otra pestaña renovó primero y dejó su sesión en el teléfono. */
  const otraPestanaRenueva = () => localStorage.setItem(CLAVE_SESION, JSON.stringify(sesionDe('ana', 3600, 99)))
  const tokenGuardado = () =>
    (JSON.parse(localStorage.getItem(CLAVE_SESION) ?? 'null') as { refresh_token: string } | null)?.refresh_token
  const yaUsado: Respuesta = {
    status: 400,
    body: {
      code: 'refresh_token_already_used',
      error_code: 'refresh_token_already_used',
      msg: 'Invalid Refresh Token: Already Used',
    },
  }

  async function abrirConLaSesionVigenteYSinFilaDePerfil(alRenovar: () => Respuesta | void): Promise<void> {
    dejarSesionEnElTelefono('ana', 1800)
    red.respuestas.perfiles = () => ok([])
    red.alRenovar = alRenovar
    await abrirLaApp()
    await pasar(10)
    expect(red.de('auth/token').length).toBeGreaterThan(0)
  }

  it('demasiados pedidos (429): sigue con lo guardado', async () => {
    await abrirConLaSesionVigenteYSinFilaDePerfil(() => ({
      status: 429,
      body: { code: 'over_request_rate_limit', error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' },
    }))

    expect(pantalla()).toBe('APP de ana')
    expect(tokenGuardado()).toBe('renovar-ana-0')
  })

  it('otra pestaña guardó una sesión nueva y la librería descarta ésta: sigue, con la de la otra', async () => {
    await abrirConLaSesionVigenteYSinFilaDePerfil(otraPestanaRenueva)

    expect(pantalla()).toBe('APP de ana')
    expect(tokenGuardado()).toBe('renovar-ana-99')
  })

  it('otra pestaña ya renovó y el servidor contesta «ya usada»: sigue, con la de la otra', async () => {
    await abrirConLaSesionVigenteYSinFilaDePerfil(() => {
      otraPestanaRenueva()
      return yaUsado
    })

    expect(pantalla()).toBe('APP de ana')
    expect(tokenGuardado()).toBe('renovar-ana-99')
  })

  it('«ya usada» y en el teléfono sigue la misma: es un rechazo, pide ingresar', async () => {
    await abrirConLaSesionVigenteYSinFilaDePerfil(() => yaUsado)

    expect(pantalla()).toBe('INGRESO')
    expect(sesionGuardada()).toBeNull()
  })

  it('otra pestaña cerró la sesión mientras ésta renovaba: pide ingresar', async () => {
    await abrirConLaSesionVigenteYSinFilaDePerfil(() => localStorage.removeItem(CLAVE_SESION))

    expect(pantalla()).toBe('INGRESO')
    expect(sesionGuardada()).toBeNull()
  })
})
