/**
 * De qué chofer es cada boleta en «Entrega y Pago Masivos» (04-2). El nombre sale de la lista de
 * choferes que la ventana ya tiene, no de una consulta: si fallara, tiraría la lista de cobro.
 */
type ConId = { id: string; nombre?: string | null }
type Boleta = { transportista_id?: string | null }

/** «Sin chofer», su nombre, o «Otro chofer» si no está en la lista (dado de baja, por ejemplo). */
export function nombreDelChofer(transportistaId: string | null | undefined, choferes: readonly ConId[]): string {
  if (!transportistaId) return 'Sin chofer'
  return choferes.find(c => String(c.id) === String(transportistaId))?.nombre || 'Otro chofer'
}

/**
 * «2 boletas eran de Carlos y pasan a Raúl», una frase por chofer. No cuenta las que no tenían
 * chofer ni las que ya eran del elegido. Vacío si ninguna cambia.
 */
export function avisosCambioDeChofer(
  boletas: readonly Boleta[], elegidoId: string, choferes: readonly ConId[],
): string[] {
  const porChofer = new Map<string, number>()
  for (const { transportista_id } of boletas) {
    if (!transportista_id || String(transportista_id) === String(elegidoId)) continue
    const nombre = nombreDelChofer(transportista_id, choferes)
    porChofer.set(nombre, (porChofer.get(nombre) ?? 0) + 1)
  }
  const elegido = nombreDelChofer(elegidoId, choferes)
  return [...porChofer].map(([nombre, n]) => {
    const de = nombre === 'Otro chofer' ? 'otro chofer' : nombre
    return n === 1 ? `1 boleta era de ${de} y pasa a ${elegido}` : `${n} boletas eran de ${de} y pasan a ${elegido}`
  })
}
