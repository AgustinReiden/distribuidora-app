/**
 * Cuándo se monta el vidrio de un host (un botón, la barra de pestañas).
 *
 * El vidrio sólo dibuja lo visible, pero al montarse crea su lienzo, sus
 * observadores y lee los estilos del host, y eso caía en el mismo cuadro en que
 * se abre la pantalla. Por eso se monta tarde, y sólo donde hace falta:
 *  1. cuando el navegador queda libre después de la carga (`requestIdleCallback`,
 *     con un tope de 2 s): abrir una pantalla no paga el alta de ningún lienzo;
 *  2. cuando el host está a la vista o cerca (un IntersectionObserver para todos,
 *     con 200 px de margen): un botón al pie de una página larga no monta nada
 *     hasta que uno se acerca. Una vez montado, queda montado;
 *  3. de a uno por vez: los que se ven juntos (una barra de herramientas, los que
 *     entran al bajar la página) hacen fila y cada uno espera su propio rato libre
 *     del navegador. Montados juntos, el alta de todos caía en una sola tarea
 *     larga, y el scroll se trababa justo cuando aparecían.
 * Hasta entonces el host se ve con su CSS, que es el mismo que sin WebGL2.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

// ── 1. El navegador libre ────────────────────────────────────────────────────
let libre = false
const avisosLibre = new Set<() => void>()
let esperando = false

function esperarLibre(): void {
  if (esperando || typeof window === 'undefined') return
  esperando = true
  const marcar = (): void => {
    libre = true
    avisosLibre.forEach((avisar) => avisar())
  }
  const enReposo = (): void => {
    if ('requestIdleCallback' in window) window.requestIdleCallback(marcar, { timeout: 2000 })
    else setTimeout(marcar, 200)
  }
  if (document.readyState === 'complete') enReposo()
  else window.addEventListener('load', enReposo, { once: true })
}

function suscribirLibre(avisar: () => void): () => void {
  avisosLibre.add(avisar)
  esperarLibre()
  return () => avisosLibre.delete(avisar)
}

const leerLibre = (): boolean => libre

// ── 2. A la vista o cerca ────────────────────────────────────────────────────
const alVerse = new WeakMap<Element, () => void>()
let observador: IntersectionObserver | null = null

function observar(el: Element, avisar: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    avisar()
    return () => {}
  }
  observador ??= new IntersectionObserver(
    (entradas) => {
      for (const e of entradas) {
        if (!e.isIntersecting) continue
        alVerse.get(e.target)?.()
        alVerse.delete(e.target)
        observador?.unobserve(e.target)
      }
    },
    { rootMargin: '200px' },
  )
  alVerse.set(el, avisar)
  observador.observe(el)
  return () => {
    alVerse.delete(el)
    observador?.unobserve(el)
  }
}

// ── 3. De a uno ──────────────────────────────────────────────────────────────
const fila: Array<() => void> = []
let turnoPedido = false

function atenderFila(): void {
  if (turnoPedido || fila.length === 0) return
  turnoPedido = true
  const atender = (): void => {
    turnoPedido = false
    fila.shift()?.()
    atenderFila()
  }
  // Con tope: en una pantalla que nunca queda libre (una animación larga) el
  // vidrio igual llega, sin hacer fila para siempre.
  if ('requestIdleCallback' in window) window.requestIdleCallback(atender, { timeout: 300 })
  else setTimeout(atender, 16)
}

function pedirTurno(dar: () => void): () => void {
  fila.push(dar)
  atenderFila()
  return () => {
    const i = fila.indexOf(dar)
    if (i >= 0) fila.splice(i, 1)
  }
}

/**
 * Devuelve la ref para el host y si ya se puede montar su vidrio. Con
 * `activo = false` no observa nada.
 */
export function useVidrioMontable(activo: boolean): [(el: Element | null) => void, boolean] {
  const navegadorLibre = useSyncExternalStore(suscribirLibre, leerLibre, () => false)
  const [host, setHost] = useState<Element | null>(null)
  const [visto, setVisto] = useState(false)
  const [turno, setTurno] = useState(false)
  const ref = useCallback((el: Element | null) => setHost(el), [])
  useEffect(() => {
    if (!activo || visto || !host) return
    return observar(host, () => setVisto(true))
  }, [activo, visto, host])
  useEffect(() => {
    if (!activo || !navegadorLibre || !visto || turno) return
    return pedirTurno(() => setTurno(true))
  }, [activo, navegadorLibre, visto, turno])
  return [ref, activo && turno]
}
