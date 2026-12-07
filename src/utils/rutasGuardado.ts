import type { Barrida } from './barridas'

/**
 * El guardado de las rutas de un armado (#1677): todas las rutas y sus barridas van en UNA
 * llamada a `aplicar_ordenes_rutas`. Cada chofer es su unidad (decisión del dueño D1, 07/12): se
 * guardan las rutas de los choferes que andan, y la del que falla no deja nada y vuelve en
 * `fallidas`, para avisarlo con su nombre. Si las barridas no se pueden marcar la ruta queda
 * guardada igual (mig 142: son un dato informativo) y la respuesta lo dice con `barridas_ok: false`.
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

export interface RutaFallida {
  transportistaId: string
  nombre: string | null
  mensaje: string
}

/** Las rutas que no se guardaron, con el chofer y el motivo. */
export function rutasFallidas(respuesta: unknown): RutaFallida[] {
  if (typeof respuesta !== 'object' || respuesta === null) return []
  const lista = (respuesta as { fallidas?: unknown }).fallidas
  if (!Array.isArray(lista)) return []
  return lista
    .filter((f): f is Record<string, unknown> => typeof f === 'object' && f !== null)
    .map(f => ({
      transportistaId: String(f.transportista_id ?? ''),
      nombre: typeof f.nombre === 'string' && f.nombre.trim() !== '' ? f.nombre : null,
      mensaje: typeof f.mensaje === 'string' ? f.mensaje : '',
    }))
}

/**
 * El aviso de una ruta que no se guardó: nombra al chofer. Su ruta queda como estaba antes del
 * armado (si no tenía, sus pedidos siguen sin chofer), así que no promete más que eso.
 */
export function avisoRutaFallida(f: RutaFallida, nombreConocido?: string): string {
  const quien = f.nombre ?? nombreConocido ?? 'un chofer'
  return `La ruta de ${quien} no se guardó: queda como estaba antes de armarla` + (f.mensaje ? `. ${f.mensaje}` : '.')
}
