// Límites de tiempo de las llamadas a Google de optimizar-ruta (03-5 de la auditoría de
// punta a punta, 22/12).
//
// Sin un límite propio, con Google colgado la función esperaba hasta que la cortaba la
// plataforma (150 s sin respuesta): el segundo servicio (computeRoutes) no llegaba a
// probarse y la pantalla quedaba en «Optimizando…».
//
// El límite es POR LLAMADA: una ruta grande hace varias, una detrás de otra (una por barrida, o
// una por tramo de hasta 23 paradas), y un total chico le cortaría la última aunque Google esté
// andando bien.
//
// De dónde salen los números de optimizeTours: la tabla de tiempos que recomienda Google
// (developers.google.com/maps/documentation/route-optimization/timeouts), según los envíos del
// request. Con ventanas de horario: de 9 a 32, entre 10 s (holgadas) y 20 s (estrictas); de 33 a
// 100, entre 30 y 60. Van 20 s hasta 32 paradas y 45 para más, el medio de la segunda franja:
// con 60 no entrarían dos barridas grandes y el segundo servicio antes del corte.
// El token y computeRoutes no resuelven un modelo, contestan una consulta: 10 s.
//
// La suma. Las barridas son hasta cinco, y todas grandes y lentas pasarían los 150 s sin que
// ninguna llegue a su límite. Por eso cada llamada recibe además sólo lo que queda (`hastaCuando`):
// - el primer servicio, hasta los 100 s desde que entró el pedido: el token (10) y dos barridas
//   grandes al límite (45 + 45);
// - el segundo, hasta los 140: le quedan 40 aunque el primero haya usado todo, y más si se cayó
//   antes. Una barrida que se corta va derecho al segundo servicio, no prueba las otras;
// - quedan 10 para contestar antes de los 150, y la pantalla espera 160 (`ESPERA_MAXIMA_MS`).

/** El token OAuth de la cuenta de servicio. */
export const PLAZO_TOKEN_MS = 10_000;

/** Una llamada a Routes API (computeRoutes): un tramo del segundo servicio o de la guía. */
export const PLAZO_ROUTES_MS = 10_000;

/** Una llamada a Route Optimization (optimizeTours), según las paradas de ESA llamada. */
export function plazoOptimizeTours(paradas: number): number {
  return paradas <= 32 ? 20_000 : 45_000;
}

/** Hasta qué hora (ms) puede correr cada servicio de un pedido que entró a la hora `inicio`. */
export function hastaCuando(inicio: number): { primerServicio: number; todo: number } {
  return { primerServicio: inicio + 100_000, todo: inicio + 140_000 };
}

/** El límite de una llamada, recortado a lo que queda hasta `hasta` (sin `hasta`, entero). */
export function plazoRestante(plazo: number, hasta: number | undefined, ahora = Date.now()): number {
  return hasta === undefined ? plazo : Math.max(0, Math.min(plazo, hasta - ahora));
}
