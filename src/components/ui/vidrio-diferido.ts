/**
 * El vidrio con `React.lazy`. El motor (WebGL2) y su foto del DOM pesan ~43 KB
 * gzip: en el chunk principal lo hacían crecer un 16 %. Así llega después, y
 * hasta entonces el botón y las pestañas se ven con su CSS, que es el mismo que
 * sin WebGL2. Se usa con `<Suspense fallback={null}>`, que no agrega nodos: la
 * capa sigue siendo el primer hijo del host.
 */
import { lazy, type ComponentProps, type ComponentType } from 'react'

type Vidrio = typeof import('./vidrio-carga')
type Capa = ComponentType<ComponentProps<Vidrio['GlassLayer']>>
type Lente = ComponentType<ComponentProps<Vidrio['GlassLens']>>

// #1831: es decoración. Si el archivo no baja (mala señal), no se dibuja y el host queda con su CSS;
// sin esto la falla subía al ErrorBoundary de la app.
const sinEfecto = () => null

export const CapaDeVidrio = lazy(() => import('./vidrio-carga').then(
  (m): { default: Capa } => ({ default: m.GlassLayer }),
  (): { default: Capa } => ({ default: sinEfecto }),
))
export const LenteDeVidrio = lazy(() => import('./vidrio-carga').then(
  (m): { default: Lente } => ({ default: m.GlassLens }),
  (): { default: Lente } => ({ default: sinEfecto }),
))
