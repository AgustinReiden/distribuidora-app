/**
 * Manda a la oficina lo que el chofer terminó.
 *
 * Una pasada a la vez, en el orden en que se cargó y cada cosa con su clave y su sucursal: el servidor devuelve lo de la
 * primera vez si la clave ya entró, así que repetir nunca cobra dos veces. Sólo es un rechazo lo que contestó la base con un
 * motivo; una falla de red, de sesión o del servidor ocupado se vuelve a probar sola.
 *
 * Arranca con la app abierta en cualquier pantalla (`arrancar`), no sólo en la ruta: con el teléfono en el bolsillo y la app
 * cerrada no sale nada, y la pantalla lo dice.
 */
import { supabase, MARCA_DE_BUILD } from './supabase'
import { agregar, cambiar, leerCola, recordar, type EnCola, type NuevaEnCola, type RespuestaParada } from './colaReparto'
import { esErrorDeJwt, esErrorReintentable } from '../utils/errorDeSupabase'
import { conPlazoDeRed } from '../utils/retryWithBackoff'
import { getErrorMessage } from '../utils/errorHandling'
import { pareceSesionVencida } from '../utils/pareceSesionVencida'
import { renovarSesion } from '../utils/sesionVencida'
import { logger } from '../utils/logger'

/** Con señal que no pasa datos un pedido no falla: queda colgado. */
const PLAZO_MS = 20_000
const ESPERAS_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000]
/** Cada cuánto le avisa a la oficina que el teléfono está vivo, aunque no haya cambiado nada. */
const CONTACTO_MS = 5 * 60_000

export interface FotoDelEnvio {
  /** De quién es. */
  usuario: string | null
  cola: readonly EnCola[]
  /** Ya se leyó lo que había guardado. */
  lista: boolean
  /** El teléfono dice que hay señal, pero el último intento no llegó. */
  fallaRed: boolean
  mandando: boolean
  /** Sube cada vez que entra algo: hay que volver a pedir la ruta. */
  entraron: number
}
const VACIA: FotoDelEnvio = { usuario: null, cola: [], lista: false, fallaRed: false, mandando: false, entraron: 0 }
let foto = VACIA
const oyentes = new Set<() => void>()
const poner = (cambio: Partial<FotoDelEnvio>): void => { foto = { ...foto, ...cambio }; oyentes.forEach(f => f()) }
export const fotoDelEnvio = (): FotoDelEnvio => foto
export const oirEnvio = (f: () => void): (() => void) => { oyentes.add(f); return () => { oyentes.delete(f) } }

/** Lo que falta que la oficina reciba: una corrección que no aceptó no cambia nada, así que no cuenta. */
export const faltaMandar = (x: EnCola): boolean => x.estado === 'pendiente' || (x.estado === 'rechazada' && x.tipo === 'parada')

export type Resultado<T> =
  | { que: 'entro'; datos: T }
  | { que: 'rechazo'; error: string }
  /** No llegó, o no se sabe si llegó. */
  | { que: 'red' }
  | { que: 'ocupado' }
  | { que: 'sesion' }

const LA_SESION = 'mi_sesion_abierta'

/** Una llamada del reparto, con su plazo y su sucursal, y qué quiere decir lo que contestó. */
export async function llamar<T>(fn: string, args: Record<string, unknown>, sucursal: number, plazo = PLAZO_MS): Promise<Resultado<T>> {
  let error: unknown
  try {
    const r = await conPlazoDeRed(async signal => await supabase.rpc(fn as never, args as never).setHeader('X-Sucursal-ID', String(sucursal)).abortSignal(signal), plazo)
    if (!r.error) { poner({ fallaRed: false }); return { que: 'entro', datos: r.data as T } }
    error = r.error
  } catch (e) { error = e }
  const code = String((error as { code?: unknown } | null)?.code ?? '')
  const mensaje = getErrorMessage(error)
  // Sin código, o con el que pone el proxy, no fue la base la que contestó.
  if (code === '' || code.startsWith('HTTP_')) {
    if (esDePrograma(error)) { logger.error('[envioReparto] No se pudo armar el envío:', error); return { que: 'ocupado' } }
    poner({ fallaRed: true })
    return { que: 'red' }
  }
  poner({ fallaRed: false })
  if (esErrorDeJwt(error) || pareceSesionVencida(mensaje) || /permission denied/i.test(mensaje)) return { que: 'sesion' }
  // 57014 (tardó demasiado) y PGRST202 (el servidor se está actualizando) no dicen nada de la parada.
  if (esErrorReintentable(error) || code === '57014' || code === 'PGRST202') return { que: 'ocupado' }
  // Con la sesión cerrada desde otro equipo la base no dice que venció: dice que no es chofer (624). Eso no es de la parada.
  if (code === '42501' && fn !== LA_SESION) {
    const abierta = await llamar<boolean>(LA_SESION, {}, sucursal, plazo)
    if (abierta.que === 'red' || abierta.que === 'sesion') return abierta
    if (abierta.que === 'entro' && abierta.datos === false) return { que: 'sesion' }
  }
  return { que: 'rechazo', error: mensaje.trim() || 'La oficina no la aceptó' }
}
/** Un error de programa no es falta de señal: se anota, y se vuelve a probar igual. */
const esDePrograma = (error: unknown): boolean => error instanceof TypeError && !/fetch|network|load failed/i.test(error.message)

let usuario: string | null = null
let activos = 0
/** Sube cada vez que se abre: una pasada que empezó antes no sigue con lo que había leído. */
let tanda = 0
let fallos = 0
let reloj: ReturnType<typeof setTimeout> | undefined
let enVuelo: Promise<void> | null = null
let otraVez = false
/** Las sucursales a las que avisar cuántas quedan, y lo último que se les dijo. */
const contactos = new Map<number, { dicho: number | null; cuando: number }>()
/** Con la próxima pasada, aunque la cantidad sea la misma: cambió cuáles son o por qué. */
const avisarYa = (sucursal: number): void => { contactos.set(sucursal, { dicho: null, cuando: 0 }) }
/** Entró una: la oficina la descontó de lo último que se le dijo, así que si todavía faltan hay que decirlo de nuevo. */
const entroUna = (sucursal: number): void => { if (contactos.get(sucursal)?.dicho !== 0) avisarYa(sucursal) }

let guardadas = 0

/** Vuelve a leer lo guardado y lo muestra. */
export async function releer(): Promise<readonly EnCola[]> {
  const de = usuario
  // Una lectura que empezó antes de guardar otra no la trae: mostrarla haría aparecer sin terminar una parada ya guardada.
  let cola: EnCola[]
  let vuelta: number
  do { vuelta = guardadas; cola = de ? await leerCola(de) : [] } while (vuelta !== guardadas)
  if (de === usuario) poner({ cola, lista: true })
  return cola
}

/** La guarda, la muestra y la manda. Falla si no la pudo guardar. No espera el envío: el chofer sigue con la próxima. */
export async function guardarYMandar(x: NuevaEnCola): Promise<void> {
  const guardada = await agregar(x)
  guardadas += 1
  if (guardada.usuario === usuario && !foto.cola.some(y => y.id === guardada.id)) poner({ cola: [...foto.cola, guardada] })
  void enviarPendientes()
}

function mandarUna(x: NuevaEnCola): Promise<Resultado<RespuestaParada>> {
  if (x.tipo === 'parada') return llamar('terminar_parada', { p_parada: x.envio, p_client_request_id: x.clave }, x.sucursal)
  const { parada_id, motivo, nota, propuesta } = x.envio
  return llamar('pedir_correccion_parada', { p_parada_id: parada_id, p_motivo: motivo, p_nota: nota, p_propuesta: propuesta, p_client_request_id: x.clave }, x.sucursal)
}

/** Para cuando el teléfono no la puede guardar y hay señal: derecho a la oficina, con la misma clave. */
export async function mandarSinGuardar(x: NuevaEnCola): Promise<boolean> {
  const r = await mandarUna(x)
  if (r.que === 'entro' && (x.tipo === 'correccion' || r.datos?.parada_id != null)) recordar(x, 'enviada', { respuesta: r.datos })
  else if (r.que === 'rechazo') { recordar(x, 'rechazada', { error: r.error }); avisarYa(x.sucursal) }
  else return false
  poner({ entraron: foto.entraron + 1 })
  await releer()
  if (r.que === 'rechazo') void enviarPendientes()
  return true
}

interface Resuelta { clave: string; motivo: string }
/** Las que el sistema no aceptó, para que la oficina sepa cuáles son: qué había cargado y por qué no entró. */
const lasQueNoEntraron = (sucursal: number): Array<{ clave: string; envio: unknown; error: string | null }> => foto.cola
  .filter(x => x.sucursal === sucursal && x.tipo === 'parada' && x.estado === 'rechazada')
  .map(x => ({ clave: x.clave, envio: { ...x.envio, visto: undefined }, error: x.error }))

/** Las que le faltan a la oficina. La corrección que espera a una que no entró no es otra parada. */
const cuantasQuedan = (sucursal: number): number => foto.cola.filter(x => x.sucursal === sucursal && faltaMandar(x)
  && !(x.tipo === 'correccion' && x.envio.parada_id == null && foto.cola.some(y => y.tipo === 'parada' && y.clave === x.de && y.estado === 'rechazada'))).length

/** La oficina se ocupó de ésas: quedan a la vista con lo que dijo, y no se mandan más. La corrección que esperaba a una, tampoco. */
async function anotarResueltas(resueltas: readonly Resuelta[]): Promise<void> {
  let cambio = false
  for (const { clave, motivo } of resueltas) {
    for (const x of foto.cola) {
      const suya = x.tipo === 'parada' ? x.clave === clave && x.estado === 'rechazada' : x.de === clave && x.envio.parada_id == null
      if (!suya) continue
      await cambiar(x.id, { estado: 'resuelta', resolucion: motivo })
      cambio = true
    }
  }
  if (!cambio) return
  await releer()
  // Que la oficina sepa que ya no le queda.
  otraVez = true
}

/** Una pasada por lo pendiente. Devuelve si hay que volver a probar solo. */
async function pasada(): Promise<boolean> {
  let reintentar = false
  let renovada = false
  const de = usuario
  const mia = tanda
  const sigue = (): boolean => usuario === de && activos > 0 && tanda === mia
  const cola = [...await releer()]
  // También donde no está parado: esa oficina tiene que saber que le falta una, aunque el chofer no vuelva a abrir ahí.
  for (const x of cola) if (faltaMandar(x) && !contactos.has(x.sucursal)) avisarYa(x.sucursal)
  for (let i = 0; i < cola.length; i++) {
    let x = cola[i]
    // Cerró sesión, o entró otro: lo de éste no puede salir con la sesión del otro.
    if (!sigue()) return false
    if (x.estado !== 'pendiente') continue
    // Una corrección sale después de su parada, con el número que le dieron: también la que se pidió mientras esa parada viajaba.
    if (x.tipo === 'correccion' && x.envio.parada_id == null) {
      const { de: suya, envio } = x
      const madre = cola.find(y => y.tipo === 'parada' && y.clave === suya)
      // La oficina la resolvió mientras la corregía: ya no hay parada que corregir, y sin esto quedaría esperándola siempre.
      if (madre?.estado === 'resuelta') {
        await cambiar(x.id, { estado: 'resuelta', resolucion: madre.resolucion })
        await releer()
        continue
      }
      const numero = madre?.estado === 'enviada' ? madre.respuesta?.parada_id : null
      if (numero == null) continue
      x = cola[i] = { ...x, envio: { ...envio, parada_id: numero } }
      await cambiar(x.id, { envio: x.envio })
    }
    const r = await mandarUna(x)
    if (r.que === 'entro' && (x.tipo === 'correccion' || r.datos?.parada_id != null)) {
      const entro = { estado: 'enviada', error: null, respuesta: x.tipo === 'parada' ? r.datos : null } as const
      cola[i] = { ...x, ...entro }
      await cambiar(x.id, entro)
      fallos = 0
      if (x.tipo === 'parada' || !contactos.has(x.sucursal)) entroUna(x.sucursal)
      poner({ entraron: foto.entraron + 1 })
      await releer()
    } else if (r.que === 'rechazo') {
      await cambiar(x.id, { estado: 'rechazada', error: r.error })
      avisarYa(x.sucursal)
      await releer()
    } else if (r.que === 'sesion' && !renovada && await renovarSesion()) {
      renovada = true
      i -= 1
    } else {
      reintentar = true
      // Sin señal o sin sesión las demás tampoco salen; con el servidor ocupado, quizás sí.
      if (r.que === 'red' || r.que === 'sesion') return true
    }
  }
  for (const [sucursal, c] of contactos) {
    if (!sigue()) return false
    const quedan = cuantasQuedan(sucursal)
    if (c.dicho === quedan && Date.now() - c.cuando < CONTACTO_MS) continue
    const r = await llamar<{ resueltas?: Resuelta[] } | null>('reparto_contacto', { p_sin_mandar: Math.min(quedan, 1000), p_version: MARCA_DE_BUILD.slice(0, 60), p_rechazadas: lasQueNoEntraron(sucursal) }, sucursal)
    // Si no le corresponde avisar (ya no reparte ahí), no se insiste.
    if (r.que === 'entro' || r.que === 'rechazo') contactos.set(sucursal, { dicho: quedan, cuando: Date.now() })
    else reintentar = true
    if (r.que === 'entro' && r.datos?.resueltas?.length) await anotarResueltas(r.datos.resueltas)
  }
  return reintentar
}

function programar(ms: number): void {
  clearTimeout(reloj)
  if (activos > 0) reloj = setTimeout(() => { void enviarPendientes() }, ms)
}

/** Manda lo que haya. Si ya está mandando, hace otra pasada al terminar. */
export function enviarPendientes(): Promise<void> {
  if (enVuelo) { otraVez = true; return enVuelo }
  clearTimeout(reloj)
  enVuelo = (async () => {
    let reintentar = false
    try {
      do {
        otraVez = false
        if (typeof navigator !== 'undefined' && navigator.onLine === false) { await releer(); reintentar = true; break }
        poner({ mandando: true })
        reintentar = await pasada()
      } while (otraVez)
    } catch (e) {
      logger.error('[envioReparto] Se cortó el envío:', e)
      reintentar = true
    } finally {
      poner({ mandando: false })
      enVuelo = null
    }
    programar(reintentar ? ESPERAS_MS[Math.min(fallos++, ESPERAS_MS.length - 1)] : CONTACTO_MS)
  })()
  return enVuelo
}

/** La pantalla nueva está abierta en esa sucursal: la oficina tiene que saber que el teléfono está al día. */
export function avisarContacto(sucursal: number): void {
  if (contactos.has(sucursal)) return
  contactos.set(sucursal, { dicho: null, cuando: 0 })
  void enviarPendientes()
}

const alVolver = (): void => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  fallos = 0
  void enviarPendientes()
}

/** Empieza a mandar lo de ese usuario; devuelve cómo dejar de hacerlo. Lo pueden pedir varias pantallas a la vez. */
export function arrancar(quien: string): () => void {
  if (usuario !== quien) {
    usuario = quien
    contactos.clear()
    fallos = 0
    poner({ ...VACIA, usuario, entraron: foto.entraron })
  }
  activos += 1
  if (activos === 1) {
    tanda += 1
    window.addEventListener('online', alVolver)
    document.addEventListener('visibilitychange', alVolver)
  }
  void enviarPendientes()
  let parado = false
  return () => {
    if (parado) return
    parado = true
    activos -= 1
    if (activos > 0) return
    clearTimeout(reloj)
    contactos.clear()
    window.removeEventListener('online', alVolver)
    document.removeEventListener('visibilitychange', alVolver)
  }
}
