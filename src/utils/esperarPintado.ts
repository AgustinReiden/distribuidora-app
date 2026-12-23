/** Con la pestaña de atrás el navegador no dibuja cuadros: pasado esto se sigue igual. */
const TOPE_MS = 200

/**
 * Espera a que el navegador dibuje lo que se acaba de renderizar.
 *
 * Para mostrar «Armando…» antes de un trabajo que traba la pantalla (jsPDF corre en el mismo
 * hilo): sin esta espera el cartel se dibuja recién cuando el trabajo ya terminó. El cuadro
 * avisa ANTES de pintar, así que se deja pasar un turno más.
 */
export function esperarPintado(): Promise<void> {
  return new Promise(resolve => {
    const tope = setTimeout(resolve, TOPE_MS)
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(tope); resolve() }, 0))
  })
}
