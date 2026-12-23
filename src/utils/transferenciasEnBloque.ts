/**
 * Transferencias a verificar como lista de trabajo: buscar, filtrar, elegir varias, que nada se mueva al marcar y deshacer un
 * «Entró» (decisión del dueño del 22/12). Todo puro; las reglas las hace cumplir el server (`marcar_transferencias_entro` y
 * `deshacer_entro_transferencia`).
 */
import { formatPrecio } from './formatters'
import { filtrarOpciones } from './filtrarOpciones'
import { leerNumero } from './normalizarNumero'
import { accionesTransferencia, type TransferenciaAVerificar } from './transferenciasAVerificar'

export interface FiltroTransferencias {
  texto: string
  /** El nombre de quien cobró, o '' para todos. */
  cobro: string
  /** AAAA-MM-DD, o ''. Los dos días entran. */
  desde: string
  hasta: string
}

export const SIN_FILTRO_TRANSFERENCIAS: FiltroTransferencias = { texto: '', cobro: '', desde: '', hasta: '' }

/**
 * Lo buscado, con los montos como los guarda la lista: «$ 1.500,50» es 1500.5. Sólo lo que lleva coma: un «30.000» a secas ya
 * lo encuentra filtrarOpciones por sus dígitos, y así un número de operación con puntos no cambia.
 */
function comoSeGuarda(texto: string): string {
  return texto
    .replace(/\$/g, ' ')
    .split(/\s+/)
    .map(p => (/^[\d.]*\d,\d+$/.test(p) ? String(leerNumero(p) ?? p) : p))
    .join(' ')
}

/** Las que coinciden, en el orden en que estaban (quien mira la lista no la ve reordenarse mientras escribe). */
export function filtrarTransferencias(items: TransferenciaAVerificar[], f: FiltroTransferencias): TransferenciaAVerificar[] {
  const coinciden = new Set(filtrarOpciones(items, comoSeGuarda(f.texto), t => [
    t.clienteNombre, String(t.monto), t.referencia, ...t.pedidos.map(p => `#${p}`),
  ]).map(t => t.id))
  return items.filter(t => coinciden.has(t.id)
    && (!f.cobro || t.cobradoPorNombre === f.cobro)
    && (!f.desde || t.fecha >= f.desde)
    && (!f.hasta || t.fecha <= f.hasta))
}

/** Para el filtro «Quién cobró». El elegido queda aunque ya no tenga ninguna: si no, el filtro seguiría puesto sin verse. */
export function quienesCobraron(items: TransferenciaAVerificar[], elegido: string): string[] {
  const nombres = new Set(items.map(t => t.cobradoPorNombre))
  if (elegido) nombres.add(elegido)
  return [...nombres].sort((a, b) => a.localeCompare(b, 'es'))
}

/**
 * La lista sin que nada cambie de lugar mientras se marca: `orden` es el que había en pantalla al marcar la primera, y `marcadas`
 * son las que se marcaron «Entró» desde entonces (el server ya no las manda, o las manda al final). Si el server manda una, vale
 * lo suyo.
 */
export function enSuLugar(
  items: TransferenciaAVerificar[], orden: number[], marcadas: TransferenciaAVerificar[],
): TransferenciaAVerificar[] {
  if (orden.length === 0 && marcadas.length === 0) return items
  const delServer = new Set(items.map(t => t.id))
  const lugar = new Map(orden.map((id, i) => [id, i]))
  const deId = (id: number): number => lugar.get(id) ?? orden.length
  return [...items, ...marcadas.filter(t => !delServer.has(t.id)).map(t => ({ ...t, estado: 'entro' as const }))]
    .sort((a, b) => deId(a.id) - deId(b.id))
}

/**
 * ¿Lleva tilde? Una a verificar que quien mira puede marcar, y que todavía tiene plata cobrada: con «Ver también las ya marcadas»
 * vienen además las que perdieron su cobro. Una «No entró» se corrige de a una.
 */
export function puedeElegirse(t: TransferenciaAVerificar, esAdmin: boolean): boolean {
  return t.estado === 'a_verificar' && t.montoVivo > 0 && accionesTransferencia(t, esAdmin).entro
}

/** Sólo un admin, y no la que está en «Entró» porque apareció la plata: eso ya devolvió el cobro. */
export function puedeDeshacerEntro(t: Pick<TransferenciaAVerificar, 'estado' | 'decisionRevertida'>, esAdmin: boolean): boolean {
  return esAdmin && t.estado === 'entro' && t.decisionRevertida === null
}

export function textoElegidas(elegidas: TransferenciaAVerificar[], formato: (n: number) => string = formatPrecio): string {
  const centavos = elegidas.reduce((suma, t) => suma + Math.round(t.monto * 100), 0)
  return `${elegidas.length} ${elegidas.length === 1 ? 'elegida' : 'elegidas'} · ${formato(centavos / 100)}`
}

export function textoNoSeVen(cuantas: number): string | null {
  if (cuantas <= 0) return null
  return cuantas === 1 ? '1 no se ve con este filtro' : `${cuantas} no se ven con este filtro`
}

export interface ResultadoEnBloque {
  marcadas: number[]
  /** Otro las marcó antes, o es un reintento de algo que sí había entrado. */
  yaEstaban: number[]
  noMarcadas: Array<{ id: number; motivo: string }>
}

/** La respuesta de `marcar_transferencias_entro()`. */
export function leerResultadoEnBloque(data: unknown): ResultadoEnBloque {
  const d = (data ?? {}) as Record<string, unknown>
  const lista = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  return {
    marcadas: lista(d.marcadas).map(Number),
    yaEstaban: lista(d.ya_estaban).map(Number),
    noMarcadas: (lista(d.no_marcadas) as Array<Record<string, unknown>>).map(n => ({ id: Number(n.id), motivo: String(n.motivo ?? '') })),
  }
}

const transferencias = (n: number): string => (n === 1 ? '1 transferencia' : `${n} transferencias`)

/** Lo que quedó en «Entró», o null si ninguna. */
export function textoMarcadas({ marcadas, yaEstaban }: ResultadoEnBloque): string | null {
  const ya = yaEstaban.length
  if (marcadas.length === 0) return ya === 0 ? null : `${transferencias(ya)} ya ${ya === 1 ? 'estaba' : 'estaban'} en «Entró»`
  return `${transferencias(marcadas.length)} ${marcadas.length === 1 ? 'marcada' : 'marcadas'} «Entró»`
    + (ya === 0 ? '' : ` (${ya} ya ${ya === 1 ? 'estaba' : 'estaban'})`)
}

const NO_MARCADAS_A_LA_VISTA = 4

/** Cuáles no y por qué, o null si se marcaron todas. */
export function textoNoMarcadas(noMarcadas: ResultadoEnBloque['noMarcadas'], nombreDe: (id: number) => string): string | null {
  const n = noMarcadas.length
  if (n === 0) return null
  const dichas = noMarcadas.slice(0, NO_MARCADAS_A_LA_VISTA).map(x => `${nombreDe(x.id)}: ${x.motivo}`)
  if (n > NO_MARCADAS_A_LA_VISTA) dichas.push(`y ${n - NO_MARCADAS_A_LA_VISTA} más`)
  return `${n === 1 ? 'No se marcó 1' : `No se marcaron ${n}`}. ${dichas.join(' · ')}`
}

export function textoEntroDeshecho(t: Pick<TransferenciaAVerificar, 'entroDeshechoMotivo' | 'entroDeshechoPorNombre'>): string | null {
  if (!t.entroDeshechoMotivo) return null
  const quien = t.entroDeshechoPorNombre ? `${t.entroDeshechoPorNombre} deshizo` : 'Se deshizo'
  return `${quien} el «Entró»: ${t.entroDeshechoMotivo}`
}
