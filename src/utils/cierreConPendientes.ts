/**
 * Lo que frena el cierre de una caja y se puede confirmar igual (`confirmar_rendicion`, chofer 5): le falta algo del reparto
 * (se cierra con un motivo), o el chofer pidió corregir plata y nadie lo resolvió (se cierra diciendo cuáles se vieron).
 */
export interface FrenoDelCierre {
  tipo: 'falta' | 'correcciones'
  texto: string
  /** Las correcciones que nombra el aviso: son las que el cierre dice que se vieron. */
  vistas: number[]
}

const ACTUALIZAR = /\s*Si no ves dónde [^.]*, actualizá la app\.?\s*$/

export function frenoDelCierre(error: unknown): FrenoDelCierre | null {
  const { message, hint, details } = (error ?? {}) as { message?: unknown; hint?: unknown; details?: unknown }
  if (typeof message !== 'string') return null
  const texto = message.replace(ACTUALIZAR, '')
  if (hint === 'correcciones_pendientes') {
    try {
      const vistas = (JSON.parse(String(details)) as Array<{ id: unknown }>).map(c => Number(c.id))
      if (vistas.length > 0 && vistas.every(Number.isInteger)) return { tipo: 'correcciones', texto, vistas }
    } catch { /* sin saber cuáles, no se puede confirmar: queda como un error común */ }
    return null
  }
  return message.startsWith('A esta caja le falta:') ? { tipo: 'falta', texto: texto.replace(/ Resolvelo, o escribí por qué la cerrás igual\.?$/, ''), vistas: [] } : null
}
