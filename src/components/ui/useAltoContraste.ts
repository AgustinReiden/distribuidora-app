/**
 * Si el alto contraste está prendido. Lee la clase `high-contrast` de `<html>`,
 * que es la que pone `ThemeContext` (y la galería): así el vidrio no depende del
 * provider de tema, y los tests que lo mockean no tienen que saber de él. El
 * vidrio se apaga en alto contraste y el botón queda con `high-contrast.css`.
 */
import { useSyncExternalStore } from 'react'

function suscribir(avisar: () => void): () => void {
  const observador = new MutationObserver(avisar)
  observador.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observador.disconnect()
}

const leer = (): boolean => document.documentElement.classList.contains('high-contrast')

export function useAltoContraste(): boolean {
  return useSyncExternalStore(suscribir, leer, () => false)
}
