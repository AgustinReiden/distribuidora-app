/**
 * Red simulada para probar con el supabase-js REAL (paquete «Trabajar con mala señal»).
 *
 * Lo que se simula es el servidor, no la librería: la renovación del token, sus
 * reintentos, su espera después de un fallo y el pedido que sale con la clave
 * anónima cuando no hay token son de supabase-js, y son justo lo que decide si la
 * app abre o cierra la sesión. Con la librería mockeada esos casos no existen.
 *
 * Uso: `const red = instalarRed()` ANTES de importar `lib/supabase` (el cliente lee
 * la URL al cargarse), y los módulos de la app con `await import(...)` después de
 * `vi.resetModules()`. `limpiarRed()` en el afterEach.
 */
import { vi } from 'vitest'

export const CLAVE_SESION = 'distribuidora_v2'
export const CLAVE_PERFIL = 'distribuidora:ultimo-perfil'
export const CLAVE_SUCURSALES = 'distribuidora:ultimas-sucursales'

const URL_FALSA = 'https://falso.supabase.co'
const CLAVE_ANONIMA = 'CLAVE-ANONIMA'

const base64url = (o: unknown): string => {
  const binario = String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const leerBase64url = (s: string): Record<string, unknown> =>
  JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>

/** Una sesión como la guarda supabase-js. `venceEnSeg` negativo: ya venció. */
export function sesionDe(usuario: string, venceEnSeg: number, vuelta = 0) {
  const vence = Math.floor(Date.now() / 1000) + venceEnSeg
  return {
    access_token: `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ sub: usuario, exp: vence, vuelta })}.firma`,
    refresh_token: `renovar-${usuario}-${vuelta}`,
    token_type: 'bearer',
    expires_in: venceEnSeg,
    expires_at: vence,
    user: {
      id: usuario,
      email: `${usuario}@ejemplo.test`,
      aud: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    },
  }
}

export interface PerfilFalso { id: string; nombre: string; rol: string; activo: boolean }

export const perfilDe = (id: string, cambios: Partial<PerfilFalso> = {}): PerfilFalso =>
  ({ id, nombre: `Usuario ${id}`, rol: 'preventista', activo: true, ...cambios })

export interface PedidoALaRed {
  /** Segundos desde que se instaló la red. */
  segundo: number
  /** `perfiles`, `crear_pedido_idempotente`, `auth/token`… */
  recurso: string
  /** Con qué filtros y columnas: dos pedidos iguales tienen la misma. */
  consulta: string
  /** El usuario del token, o `ANONIMO` si salió con la clave pública. */
  quien: string
  sucursal: string | null
  /** Si había señal cuando se pidió. */
  conSenal: boolean
}

export interface Respuesta { status: number; body: unknown }

export const ok = (body: unknown): Respuesta => ({ status: 200, body })

/** Lo que devuelve PostgREST cuando un permiso falta. */
export const sinPermiso = (recurso: string): Respuesta => ({
  status: 401,
  body: { code: '42501', message: `permission denied for table ${recurso}`, details: null, hint: null },
})

export interface Red {
  /** false: nada llega al servidor (`Failed to fetch`). */
  senal: boolean
  /** false: sólo la renovación y el ingreso no llegan (señal que va y viene). */
  senalDeSesion: boolean
  /** Lo que tarda en contestar la renovación del token, en ms. */
  demoraRenovacion: number
  /** Lo que tarda en contestar el cierre de sesión, en ms. */
  demoraSalida: number
  /** Cuánto adelanta el reloj del teléfono respecto del servidor, en segundos. */
  adelantoDelReloj: number
  /** true: el servidor contesta que esa sesión ya no vale. */
  rechazaLaSesion: boolean
  /** true: el servicio de sesiones contesta 503 (el gateway llega, la renovación no). */
  caeLaSesion: boolean
  /** Lo que pasa mientras se renueva. Sin devolver nada, el servidor contesta lo de siempre. */
  alRenovar: (() => Respuesta | void) | null
  perfiles: Record<string, PerfilFalso>
  /** Respuestas por recurso; lo que no está contesta una lista vacía. */
  respuestas: Record<string, () => Respuesta | Promise<Respuesta>>
  /** Lo que contesta el ingreso con contraseña. */
  ingreso: ((email: string) => Respuesta | Promise<Respuesta>) | null
  pedidos: PedidoALaRed[]
  /** Los pedidos a un recurso, en orden. */
  de: (recurso: string) => PedidoALaRed[]
}

/** `navigator.onLine` y su evento, como los da el teléfono. */
export function ponerNavegador(conectado: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => conectado })
  window.dispatchEvent(new Event(conectado ? 'online' : 'offline'))
}

export function esperar(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

function respuestaHttp({ status, body }: Respuesta): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'content-range': '*/0' },
  })
}

export function instalarRed(): Red {
  vi.stubEnv('VITE_SUPABASE_URL', URL_FALSA)
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', CLAVE_ANONIMA)
  // La app abre un canal de tiempo real; acá no hay a quién.
  vi.stubGlobal('WebSocket', class {
    readyState = 0
    close(): void {}
    send(): void {}
    addEventListener(): void {}
    removeEventListener(): void {}
  })

  const inicio = Date.now()
  let vuelta = 0
  const red: Red = {
    senal: true,
    senalDeSesion: true,
    demoraRenovacion: 0,
    demoraSalida: 0,
    adelantoDelReloj: 0,
    rechazaLaSesion: false,
    caeLaSesion: false,
    alRenovar: null,
    perfiles: {},
    respuestas: {},
    ingreso: null,
    pedidos: [],
    de: recurso => red.pedidos.filter(p => p.recurso === recurso),
  }

  vi.stubGlobal('fetch', async (entrada: Parameters<typeof fetch>[0] | URL, init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const url = entrada instanceof Request ? entrada.url : String(entrada)
    const cabeceras = new Headers(init?.headers)
    const token = (cabeceras.get('Authorization') ?? '').replace('Bearer ', '')
    const esDeSesion = url.includes('/auth/v1/')
    const recurso = esDeSesion
      ? `auth/${url.split('/auth/v1/')[1].split('?')[0]}`
      : url.match(/\/v1\/(?:rpc\/)?(\w+)/)?.[1] ?? url
    const quien = !token || token === CLAVE_ANONIMA
      ? 'ANONIMO'
      : String(leerBase64url(token.split('.')[1]).sub)
    const conSenal = red.senal && (!esDeSesion || red.senalDeSesion)
    red.pedidos.push({
      segundo: Math.round((Date.now() - inicio) / 1000),
      recurso,
      consulta: `${init?.method ?? 'GET'} ${url.replace(URL_FALSA, '')} ${typeof init?.body === 'string' ? init.body : ''}`.trim(),
      quien,
      sucursal: cabeceras.get('X-Sucursal-ID'),
      conSenal,
    })
    if (!conSenal) throw new TypeError('Failed to fetch')

    if (url.includes('grant_type=password')) {
      const { email } = JSON.parse(String(init?.body)) as { email: string }
      if (red.ingreso) return respuestaHttp(await red.ingreso(email))
      return respuestaHttp(ok(sesionDe(email.split('@')[0], 3600 - red.adelantoDelReloj, ++vuelta)))
    }
    if (recurso === 'auth/token') {
      if (red.demoraRenovacion > 0) await esperar(red.demoraRenovacion)
      const respuesta = red.alRenovar?.()
      if (respuesta) return respuestaHttp(respuesta)
      if (red.caeLaSesion) return respuestaHttp({ status: 503, body: { msg: 'upstream connect error' } })
      if (red.rechazaLaSesion) {
        return respuestaHttp({
          status: 400,
          body: {
            code: 'refresh_token_not_found',
            error_code: 'refresh_token_not_found',
            msg: 'Invalid Refresh Token: Refresh Token Not Found',
          },
        })
      }
      const { refresh_token } = JSON.parse(String(init?.body)) as { refresh_token: string }
      return respuestaHttp(ok(sesionDe(refresh_token.split('-')[1], 3600 - red.adelantoDelReloj, ++vuelta)))
    }
    if (recurso === 'auth/logout' && red.demoraSalida > 0) await esperar(red.demoraSalida)
    if (esDeSesion) return new Response(null, { status: 204 })

    if (quien === 'ANONIMO') return respuestaHttp(sinPermiso(recurso))
    if (red.respuestas[recurso]) return respuestaHttp(await red.respuestas[recurso]())
    if (recurso === 'perfiles') return respuestaHttp(ok([red.perfiles[quien] ?? perfilDe(quien)]))
    return respuestaHttp(ok([]))
  })

  return red
}

export function limpiarRed(): void {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
}

/** La sesión que quedó en el teléfono: de quién es y si sigue vigente. */
export function sesionGuardada(): { usuario: string; vigente: boolean } | null {
  const crudo = localStorage.getItem(CLAVE_SESION)
  if (!crudo) return null
  const s = JSON.parse(crudo) as { expires_at: number; user: { id: string } }
  return { usuario: s.user.id, vigente: s.expires_at * 1000 > Date.now() }
}

/** Deja en el teléfono lo que quedó de la última vez que `usuario` usó la app. */
export function dejarSesionEnElTelefono(
  usuario: string,
  venceEnSeg: number,
  perfil: PerfilFalso | null = perfilDe(usuario),
): void {
  localStorage.setItem(CLAVE_SESION, JSON.stringify(sesionDe(usuario, venceEnSeg)))
  if (perfil) localStorage.setItem(CLAVE_PERFIL, JSON.stringify(perfil))
}
