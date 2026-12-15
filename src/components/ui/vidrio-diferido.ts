/**
 * El vidrio con `React.lazy`. El motor (WebGL2) y su foto del DOM pesan ~43 KB
 * gzip: en el chunk principal lo hacían crecer un 16 %. Así llega después, y
 * hasta entonces el botón y las pestañas se ven con su CSS, que es el mismo que
 * sin WebGL2. Se usa con `<Suspense fallback={null}>`, que no agrega nodos: la
 * capa sigue siendo el primer hijo del host.
 */
import { lazy } from 'react'

export const CapaDeVidrio = lazy(() => import('./vidrio-carga').then((m) => ({ default: m.GlassLayer })))
export const LenteDeVidrio = lazy(() => import('./vidrio-carga').then((m) => ({ default: m.GlassLens })))
