/**
 * Lo que se carga aparte (chunk propio) del vidrio: la capa de los botones y la
 * lente de las pestañas, con los ajustes de toda la app. Lo importa sólo
 * `vidrio-diferido.ts`, con `import()`.
 */
import './ajustes-vidrio'
export { GlassLayer } from '../liquid-glass/glass-layer'
export { GlassLens } from '../liquid-glass/glass-lens'
