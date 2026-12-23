// Límites de tiempo de las llamadas a Google de optimizar-ruta (03-5 de la auditoría de
// punta a punta, 22/12).
//
// Sin un límite propio, con Google colgado la función esperaba hasta que la cortaba la
// plataforma (150 s sin respuesta): el segundo servicio (computeRoutes) no llegaba a
// probarse y la pantalla quedaba en «Optimizando…».
//
// El límite es POR LLAMADA, no del total: una ruta grande hace varias (una por barrida, o
// una por tramo de hasta 23 paradas) y un total le cortaría la última aunque Google esté
// andando bien.
//
// De dónde salen los números:
// - En los registros de prod (del 16 al 23/12/2026) hay dos rutas, y la función ENTERA
//   (permisos, cupo, token y todas las barridas) tardó 3,3 y 4,4 s. Son pocas muestras, así
//   que el límite de una sola llamada va holgado: 20 s, más de cuatro veces la función
//   entera más lenta.
// - Google corta su lado a los 60 s si no se le pide otra cosa: esperar eso, más el segundo
//   servicio, deja a quien arma la ruta más de un minuto sin respuesta.
// - El token y computeRoutes no resuelven un modelo, contestan una consulta: 10 s.
//
// Con el primer servicio colgado, el segundo arranca a los 20 s (10 si lo colgado es el
// token) y, si tampoco contesta, el error sale a los 30.

/** Una llamada a Route Optimization (optimizeTours): una barrida, o la ruta entera. */
export const PLAZO_OPTIMIZE_TOURS_MS = 20_000;

/** El token OAuth de la cuenta de servicio. */
export const PLAZO_TOKEN_MS = 10_000;

/** Una llamada a Routes API (computeRoutes): un tramo del segundo servicio o de la guía. */
export const PLAZO_ROUTES_MS = 10_000;
