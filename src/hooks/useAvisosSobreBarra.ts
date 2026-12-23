/**
 * useAvisosSobreBarra — mientras una barra pegada abajo (`sticky bottom-…`) está a la vista, sube la pila de avisos
 * (NotificationContext) hasta su techo: los avisos son fijos, van por encima de todo y en la misma esquina, así que tapaban el
 * botón de la barra justo después de usarlo.
 *
 * Escribe `--barra-pegada-h` en `<html>` (0px en index.css), que la pila suma como margen. Se mide y no se pone fijo: al final de
 * la lista la barra deja de estar pegada y queda unos píxeles más arriba. El alto de la barra inferior del celular se descuenta
 * porque la pila ya lo sube por su cuenta.
 */
import { useLayoutEffect, type RefObject } from 'react'

const PROPIEDAD = '--barra-pegada-h'
/** Con la barra más arriba que esto, los avisos entran enteros debajo: no se mueven. */
const LEJOS_DEL_BORDE = 200

function medir(barra: HTMLElement | null): void {
  const estilo = document.documentElement.style
  const alto = window.innerHeight
  const lugar = barra?.getBoundingClientRect()
  if (!lugar || lugar.top >= alto || lugar.bottom <= 0 || alto - lugar.bottom > LEJOS_DEL_BORDE) {
    estilo.removeProperty(PROPIEDAD)
    return
  }
  const valor = `max(0px, ${Math.ceil(alto - lugar.top)}px - var(--bottom-nav-h))`
  if (estilo.getPropertyValue(PROPIEDAD) !== valor) estilo.setProperty(PROPIEDAD, valor)
}

export function useAvisosSobreBarra(barra: RefObject<HTMLElement | null>): void {
  // En cada render: la barra aparece, se va o cambia de alto con lo que muestra la pantalla.
  useLayoutEffect(() => medir(barra.current))

  useLayoutEffect(() => {
    const alMoverse = (): void => medir(barra.current)
    // En captura: el que scrollea puede no ser la ventana.
    window.addEventListener('scroll', alMoverse, { capture: true, passive: true })
    window.addEventListener('resize', alMoverse)
    // Otra parte de la pantalla que se abre o se cierra también la corre.
    const tamano = new ResizeObserver(alMoverse)
    tamano.observe(document.body)
    return () => {
      window.removeEventListener('scroll', alMoverse, { capture: true })
      window.removeEventListener('resize', alMoverse)
      tamano.disconnect()
      document.documentElement.style.removeProperty(PROPIEDAD)
    }
  }, [barra])
}
