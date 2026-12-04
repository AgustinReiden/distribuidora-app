import type { Barrida } from './barridas'

/**
 * El guardado de las rutas de un armado (#1677): todas las rutas y sus barridas van en UNA
 * llamada a `aplicar_ordenes_rutas`. Si una ruta se rechaza no se guarda ninguna (todo o nada;
 * PENDIENTE: D1 del dueño), y si las barridas no se pueden marcar la ruta queda guardada igual
 * (mig 142: son un dato informativo) y la respuesta lo dice con `barridas_ok: false`.
 */

export interface ParadaConBarrida {
  pedido_id: string | number
  barrida?: Barrida | null
}

/** Las barridas a marcar: sólo las paradas que tienen una. */
export function barridasDe(
  paradas: readonly ParadaConBarrida[],
): Array<{ pedido_id: string | number; barrida: Barrida }> {
  return paradas
    .filter((o): o is ParadaConBarrida & { barrida: Barrida } => o.barrida != null)
    .map(o => ({ pedido_id: o.pedido_id, barrida: o.barrida }))
}

/** La respuesta dice que la ruta se guardó pero las barridas no se marcaron. */
export function barridasSinMarcar(respuesta: unknown): boolean {
  return typeof respuesta === 'object' && respuesta !== null
    && (respuesta as { barridas_ok?: unknown }).barridas_ok === false
}
