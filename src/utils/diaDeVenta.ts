/**
 * El día de venta de un pedido (#1891, decisión del dueño): lo entregado, el día argentino en que se
 * entregó; lo que falta entregar, la fecha del pedido. Los pedidos con fecha anterior al 1/8/2026 siguen
 * por la fecha del pedido.
 *
 * La app NO lo calcula: lo da la base. Los reportes lo traen hecho y las consultas a `pedidos` piden y
 * filtran por `dia_venta`, una columna computada sobre la misma función SQL (`_dia_de_venta`). `*` no la
 * trae. Acá están sólo los cortes que se dicen en pantalla, que salen del espejo que
 * `scripts/check-dia-de-venta.mjs` compara contra la base.
 */
import espejo from './diaDeVenta.espejo.json'

/** '2026-08-01' → '1/8/2026'. */
const enTexto = (iso: string): string => iso.split('-').reverse().map(Number).join('/')

/** Desde qué fecha de pedido la venta va por la entrega. */
export const VENTA_POR_ENTREGA_DESDE = enTexto(espejo.desde)

/** Desde qué fecha de pedido las metas y Rendimiento van por la entrega. */
export const METAS_POR_ENTREGA_DESDE = enTexto(espejo.metas_desde)

/** Va entre paréntesis después de «fecha de entrega». */
export const ACLARACION_FECHA_DE_VENTA = `los cargados antes del ${VENTA_POR_ENTREGA_DESDE}, por la del pedido`
