/**
 * Qué consultas ya ven un evento de realtime de `pedidos`.
 *
 * Una mutación de pedidos invalida la lista y la ruta en su `onSuccess` /
 * `onSettled`. Unos cientos de milisegundos después llega por realtime el evento
 * de esa misma fila, y `useRealtimeInvalidation` volvía a invalidar todo: cada
 * entrega, cobro, edición o cancelación recargaba la lista y la ruta dos veces.
 *
 * La regla no depende de qué mutación se hizo (una revisión mostró que atarla a
 * las mutaciones dejaba huecos: el alta que el server reconoce como repetida no
 * escribe nada y el cobro que viene después se tomaba por su eco). Una consulta
 * ya ve un evento si su última lectura que TERMINÓ BIEN arrancó después del
 * commit de ese evento. La lectura en curso, la que falló o la que se canceló no
 * cuentan. El commit lo trae el evento (`commit_timestamp`, hora del server) y la
 * lectura se mide con el reloj del teléfono, así que hace falta el desfase entre
 * los dos relojes. Cada evento da una cota: llegada − commit = desfase +
 * latencia, y la latencia nunca es negativa, así que el mínimo de esas restas es
 * mayor o igual que el desfase real. Con ese mínimo la cuenta da «arrancó
 * después» sólo cuando de verdad fue así: si se equivoca, se equivoca recargando
 * de más. El reloj del teléfono es `performance.timeOrigin + performance.now()`,
 * que no salta si alguien cambia la hora, pero tampoco lo corrige NTP: se desvía
 * del de la base unas décimas de segundo por hora. Por eso la cota sale sólo de
 * los eventos del último minuto (`VIGENCIA_COTA_MS`), donde la deriva es de
 * milisegundos; el evento que se está juzgando siempre es uno de ellos.
 *
 * Un evento sin `commit_timestamp` (o con uno que no se entiende) y la
 * reconexión recargan todo, como siempre.
 */
import type { Query, QueryCache } from '@tanstack/react-query'

export const ahoraMonotono = (): number => performance.timeOrigin + performance.now()

/** El inicio de la lectura en curso y el de la última que terminó bien. */
const lecturaEnCurso = new WeakMap<Query, number>()
const lecturaBuena = new WeakMap<Query, number>()

/** Las cotas del desfase (llegada − commit) de los eventos recientes, en ms. */
export const VIGENCIA_COTA_MS = 60_000
const MUESTRAS = 100
const cotas: { cota: number; llegada: number }[] = []

/**
 * Anota cuándo arranca cada lectura y la da por buena cuando termina bien. Una
 * que falla deja de contar (la consulta se queda con los datos de antes). Se
 * llama una vez, sobre el QueryCache.
 */
export function seguirLecturas(cache: QueryCache): () => void {
  return cache.subscribe(evento => {
    if (evento.type !== 'updated') return
    const q = evento.query
    const accion = evento.action
    if (accion.type === 'fetch') {
      lecturaEnCurso.set(q, ahoraMonotono())
    } else if (accion.type === 'success') {
      // `setQueryData` también despacha 'success', sin lectura: no cuenta.
      if (accion.manual) return
      const inicio = lecturaEnCurso.get(q)
      if (inicio !== undefined) lecturaBuena.set(q, inicio)
      lecturaEnCurso.delete(q)
    } else if (accion.type === 'error') {
      lecturaEnCurso.delete(q)
      lecturaBuena.delete(q)
    }
  })
}

/** El commit de un evento en ms (hora del server), o null si no se entiende. */
export function commitDe(payload: unknown): number | null {
  const ts = (payload as { commit_timestamp?: unknown } | null)?.commit_timestamp
  if (typeof ts !== 'string' || ts === '') return null
  const ms = Date.parse(ts)
  if (!Number.isFinite(ms)) return null
  // Date.parse trunca los microsegundos: el commit real puede ser hasta 1 ms
  // después (hasta 1 s si viniera sin fracción). Se redondea para arriba, que es
  // el lado seguro.
  return ms + (/\d{2}:\d{2}:\d{2}[.,]\d/.test(ts) ? 1 : 1000)
}

/** Lo llama el hook al recibir cada evento con commit. */
export function anotarLlegada(commit: number, llegada = ahoraMonotono()): void {
  cotas.push({ cota: llegada - commit, llegada })
  if (cotas.length > MUESTRAS) cotas.shift()
}

/**
 * ¿La consulta ya leyó después de ese commit? Sin una cota del último minuto o
 * sin lectura buena, no.
 */
export function yaVeElCommit(query: Query, commit: number, ahora = ahoraMonotono()): boolean {
  const inicio = lecturaBuena.get(query)
  if (inicio === undefined) return false
  let desfase = Infinity
  for (const c of cotas) {
    if (ahora - c.llegada <= VIGENCIA_COTA_MS && c.cota < desfase) desfase = c.cota
  }
  if (desfase === Infinity) return false
  // `inicio − desfase` es una cota inferior del inicio en hora del server.
  return inicio - desfase >= commit
}

/** Para los tests. */
export function _reiniciarEcoRealtime(): void {
  cotas.length = 0
}
