/**
 * El build falla si el service worker no se lleva la app entera al teléfono.
 *
 * Por qué existe: entre el 01/12 y el 22/12 de 2026 producción publicó un `sw.js`
 * con ocho íconos y ni una línea de la app. Un `npm audit fix` había subido
 * minimatch a la 11, la `glob` que usa workbox-build no la entiende y ningún
 * comodín de `globPatterns` encontraba nada. El build terminaba bien (sólo un
 * warning), el CI quedaba verde y, sin señal, la app no abría.
 *
 * Corre dentro de `vite build` (`workbox.manifestTransforms` en `vite.config.js`)
 * y no sólo en el CI: Coolify publica con cada push a `main` sin esperarlo, y un
 * build que falla deja publicada la versión anterior.
 */

const ES_DE_LA_APP = /\.(js|css)$/

/** Lo que la app necesita para abrir sin red y no quedó en el precache. */
export function faltantesEnPrecache(enPrecache: Iterable<string>, emitidos: Iterable<string>): string[] {
  const guardados = new Set(enPrecache)
  return ['index.html', ...[...emitidos].filter(archivo => ES_DE_LA_APP.test(archivo))]
    .filter(archivo => !guardados.has(archivo))
}

/** Tira, y con eso corta el build, si al precache le falta algo de la app. */
export function exigirPrecacheCompleto(enPrecache: Iterable<string>, emitidos: Iterable<string>): void {
  const delBuild = [...emitidos]
  // Sin lista de lo emitido no hay contra qué comparar: eso también es una falla, no un OK.
  if (!delBuild.some(archivo => archivo.endsWith('.js'))) {
    throw new Error('Precache sin controlar: no llegó la lista de archivos que emitió el build (ver src/utils/swPrecache.ts).')
  }
  const faltan = faltantesEnPrecache(enPrecache, delBuild)
  if (faltan.length === 0) return
  const muestra = faltan.slice(0, 5).join(', ') + (faltan.length > 5 ? ` y ${faltan.length - 5} más` : '')
  throw new Error(
    `La app no abriría sin señal: el service worker no guarda ${faltan.length} archivo(s) de la app (${muestra}). ` +
    'Si faltan todos, workbox-build no encontró nada con `globPatterns`: mirá en `overrides` de package.json y en ' +
    'el lock (`node_modules/workbox-build/node_modules/minimatch`) qué minimatch usa; con la 11 no anda.'
  )
}
