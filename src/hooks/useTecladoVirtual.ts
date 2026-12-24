import { useSyncExternalStore } from 'react';

/**
 * Cuánto del fondo de la ventana tapa el teclado virtual, y cuánto alto queda
 * visible arriba de él. En px; `null` sin `visualViewport` (jsdom, navegadores
 * viejos) o sin teclado.
 *
 * El teclado achica el viewport VISUAL y no el de layout (Chrome Android desde
 * la 108, iOS siempre), así que ni `vh` ni `dvh` se enteran. La cuenta es la
 * distancia entre el fondo del viewport visual y el fondo del de layout.
 * Debajo de 1 px es redondeo, no teclado.
 */
export interface Teclado {
  tapa: number;
  visible: number;
}

function hayVisualViewport(): boolean {
  return typeof window !== 'undefined' && !!window.visualViewport;
}

function suscribirTeclado(onCambio: () => void): () => void {
  if (!hayVisualViewport()) return () => {};
  const vv = window.visualViewport!;
  vv.addEventListener('resize', onCambio);
  vv.addEventListener('scroll', onCambio);
  return () => {
    vv.removeEventListener('resize', onCambio);
    vv.removeEventListener('scroll', onCambio);
  };
}

// La instantánea es un string para que `useSyncExternalStore` la compare por
// valor: un objeto nuevo en cada lectura lo haría re-renderizar sin fin.
function leerTeclado(): string {
  if (!hayVisualViewport()) return '';
  const vv = window.visualViewport!;
  // Con zoom de dos dedos el viewport visual también se achica, sin teclado.
  // Ahí el sheet tiene que agrandarse con el zoom, no reacomodarse.
  if (typeof vv.scale === 'number' && Math.abs(vv.scale - 1) > 0.01) return '';
  const tapa = Math.round(window.innerHeight - vv.height - vv.offsetTop);
  return tapa > 1 ? `${tapa}|${Math.floor(vv.height)}` : '';
}

const sinTeclado = (): string => '';

const suscribirNada = (): (() => void) => () => {};

/** Sólo si está abierto: no redibuja cada vez que cambia su alto. */
export function useHayTeclado(): boolean {
  return useSyncExternalStore(suscribirTeclado, () => leerTeclado() !== '', () => false);
}

/** Con `activo` apagado ni se suscribe: devuelve siempre `null`. */
export function useTecladoVirtual(activo: boolean): Teclado | null {
  const instantanea = useSyncExternalStore(
    activo ? suscribirTeclado : suscribirNada,
    activo ? leerTeclado : sinTeclado,
    sinTeclado,
  );
  if (!instantanea) return null;
  const [tapa, visible] = instantanea.split('|').map(Number);
  return { tapa, visible };
}
