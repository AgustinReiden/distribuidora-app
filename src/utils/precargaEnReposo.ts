/**
 * Baja de antemano el código de algo que el usuario va a abrir enseguida (el
 * formulario de «Nuevo pedido»), cuando el navegador queda libre.
 *
 * Un modal lazy baja y compila su código recién al tocar el botón: en un
 * teléfono con datos móviles eso es la espera entre el toque y el formulario.
 * Pedido en reposo, el `import()` ya resolvió cuando se toca, y React.lazy lo
 * toma del caché de módulos del navegador sin volver a la red.
 *
 * No precarga con «ahorro de datos» prendido. Un fallo acá no se informa ni
 * recarga: si de verdad falta el código, el lazy del modal (lazyWithReload) se
 * encarga al abrirlo. Devuelve con qué cancelar si el que pidió se desmonta.
 */
type Carga = () => Promise<unknown>

interface ConexionConAhorro {
  saveData?: boolean
}

export function precargarEnReposo(cargas: Carga[], { tope = 3000 }: { tope?: number } = {}): () => void {
  if (typeof window === 'undefined' || cargas.length === 0) return () => {}
  const conexion = (navigator as Navigator & { connection?: ConexionConAhorro }).connection
  if (conexion?.saveData) return () => {}

  let cancelado = false
  let idReposo: number | undefined
  let idTimer: ReturnType<typeof setTimeout> | undefined

  const bajar = (): void => {
    if (cancelado) return
    for (const carga of cargas) carga().catch(() => {})
  }
  const enReposo = (): void => {
    if (cancelado) return
    if ('requestIdleCallback' in window) idReposo = window.requestIdleCallback(bajar, { timeout: tope })
    else idTimer = setTimeout(bajar, 200)
  }

  if (document.readyState === 'complete') enReposo()
  else window.addEventListener('load', enReposo, { once: true })

  return () => {
    cancelado = true
    window.removeEventListener('load', enReposo)
    if (idReposo !== undefined && 'cancelIdleCallback' in window) window.cancelIdleCallback(idReposo)
    if (idTimer !== undefined) clearTimeout(idTimer)
  }
}
