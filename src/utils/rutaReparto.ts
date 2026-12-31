/**
 * La ruta del chofer como se ve en su teléfono: lo que dice la oficina más lo que terminó y todavía no llegó.
 *
 * Lo que está en el teléfono manda hasta que la oficina lo confirma. Una parada que marcó la oficina no se puede terminar de
 * nuevo desde acá.
 */
import type { EnCola } from '../lib/colaReparto'
import { borradorDe, enCorto, esCanje, type Borrador, type CorreccionParada, type EstadoCobro, type ParadaReparto } from './paradaReparto'

export interface RutaDelChofer {
  fecha: string
  margen: number
  paradas: ParadaReparto[]
  /** Cuándo tocó «Preparar salida»; null: todavía no salió con esta ruta. */
  preparadaEn: string | null
  /** Las que dejó para más tarde. */
  tarde: number[]
}
export interface ParadaVista {
  /** El pedido; en las que quedaron de otra ruta, uno propio (negativo): el mismo pedido puede estar en la de hoy. */
  id: number
  sucursal: number
  parada: ParadaReparto
  /** null: está por hacer. */
  quedo: 'terminada' | 'cancelada' | 'oficina' | null
  /** Lo que se cargó, si la terminó él. */
  borrador: Borrador | null
  hora: string | null
  salida: EnCola['estado'] | null
  /** Por qué no la aceptó la oficina. */
  error: string | null
  /** No entró, y la oficina la dio por resuelta: qué dijo. */
  resolucion: string | null
  /** Y había pedido una corrección, que ya no se manda. */
  correccionSinSalir: boolean
  enCola: { id: number; clave: string } | null
  parada_id: number | null
  entrega: ParadaReparto['entrega']
  cobro: EstadoCobro | null
  correccion: (CorreccionParada & { salida: EnCola['estado']; error: string | null; enCola: number | null }) | null
  masTarde: boolean
}

const ultima = <T extends EnCola>(xs: readonly T[]): T | undefined => xs[xs.length - 1]

/** De esa parada de esa hoja: el mismo pedido puede haber salido ayer y volver a salir hoy. */
const esDe = (x: EnCola, p: ParadaReparto, sucursal: number): boolean => x.sucursal === sucursal && x.pedido_id === p.pedido_id && x.parada.recorrido_id === p.recorrido_id

function verParada(p: ParadaReparto, sucursal: number, cola: readonly EnCola[], tarde: readonly number[], hechasAca: ReadonlySet<number>): ParadaVista {
  const suyas = cola.filter(x => esDe(x, p, sucursal))
  const local = ultima(suyas.filter(x => x.tipo === 'parada'))
  const pedido = ultima(suyas.filter(x => x.tipo === 'correccion'))
  const v: ParadaVista = {
    id: p.pedido_id, sucursal, parada: p, quedo: null, borrador: null, hora: null, salida: null, error: null, resolucion: null, correccionSinSalir: false, enCola: null,
    parada_id: p.parada_id, entrega: p.entrega, cobro: p.cobro, correccion: null, masTarde: tarde.includes(p.pedido_id),
  }
  if (local?.tipo === 'parada') {
    Object.assign(v, {
      parada: local.parada, quedo: 'terminada', borrador: borradorDe(local.envio), hora: local.envio.terminada_at, salida: local.estado, error: local.error, resolucion: local.resolucion ?? null, correccionSinSalir: pedido?.estado === 'resuelta',
      enCola: { id: local.id, clave: local.clave }, parada_id: local.respuesta?.parada_id ?? null, entrega: local.respuesta?.entrega ?? null, cobro: local.respuesta?.cobro ?? null,
    } satisfies Partial<ParadaVista>)
  } else if (p.parada_id != null) {
    const c = p.cargado
    Object.assign(v, {
      quedo: 'terminada', salida: 'enviada', hora: p.terminada_at ?? null,
      borrador: borradorDe({ resultado: p.resultado, motivo: c?.motivo ?? null, nota: c?.nota ?? null, no_entregado: c?.no_entregado ?? [], cobro: c?.cobro ?? { tipo: 'nada' } }),
    } satisfies Partial<ParadaVista>)
  } else if (p.sacada || p.estado === 'cancelado') v.quedo = 'cancelada'
  else if (hechasAca.has(p.pedido_id) || p.estado === 'entregado' || (p.estado_entrega != null && p.estado_entrega !== 'pendiente')) v.quedo = 'oficina'
  if (v.quedo !== 'terminada' || v.salida === 'resuelta') return v

  if (pedido?.tipo === 'correccion') {
    const { motivo, nota, propuesta } = pedido.envio
    v.correccion = { estado: 'pendiente', motivo, nota, propuesta, salida: pedido.estado, error: pedido.error, enCola: pedido.id }
  } else if (p.correccion) v.correccion = { ...p.correccion, salida: 'enviada', error: null, enCola: null }
  return v
}

/**
 * La hoja que llegó, con las que la oficina sacó desde la anterior, en su lugar. La base saca de la hoja un pedido que se
 * cancela, vuelve a pendiente o pasa a otra ruta, y el chofer lo lleva arriba del camión: si desapareciera, no se enteraría.
 */
export function conLasSacadas(antes: readonly ParadaReparto[], llegaron: readonly ParadaReparto[]): ParadaReparto[] {
  const hoja = [...llegaron]
  antes.forEach((p, i) => {
    if (hoja.some(x => x.pedido_id === p.pedido_id)) return
    hoja.splice(hoja.findIndex(x => x.pedido_id === antes[i - 1]?.pedido_id) + 1, 0, { ...p, sacada: true, parada_id: null })
  })
  return hoja
}

/** Las paradas de la ruta, en su orden, y las que quedaron sin mandar de otra ruta. */
export function verRuta(ruta: RutaDelChofer | null, cola: readonly EnCola[], sucursal: number, hechasAca: ReadonlySet<number> = new Set()): { deHoy: ParadaVista[]; deAntes: ParadaVista[] } {
  const paradas = ruta?.paradas ?? []
  const deHoy = paradas.map(p => verParada(p, sucursal, cola, ruta!.tarde, hechasAca))
  const deAntes = cola
    .filter(x => x.tipo === 'parada' && x.estado !== 'enviada' && !paradas.some(p => esDe(x, p, sucursal)))
    .map(x => ({ ...verParada(x.parada, x.sucursal, cola, [], new Set()), id: -x.id }))
  return { deHoy, deAntes }
}

/** La que sigue después de esa: las que dejó para más tarde van al final. */
export function siguiente(paradas: readonly ParadaVista[], desde: number | null): ParadaVista | null {
  const i = paradas.findIndex(p => p.id === desde)
  const vuelta = [...paradas.slice(i + 1), ...paradas.slice(0, i + 1)].filter(p => p.quedo === null)
  return vuelta.find(p => !p.masTarde && p.id !== desde) ?? vuelta.find(p => p.id !== desde) ?? vuelta[0] ?? null
}

/** Cómo quedó, en un renglón de la lista. */
export function comoQuedo(v: ParadaVista, margen: number): string {
  if (v.quedo === 'cancelada') return v.parada.sacada ? 'La oficina la sacó de tu ruta' : 'La oficina la canceló'
  if (v.quedo === 'oficina') return esCanje(v.parada) && v.parada.estado_entrega !== 'no_entregado' ? 'Cambio hecho' : v.parada.estado_entrega === 'no_entregado' ? 'La oficina la marcó sin entregar' : 'La oficina la marcó entregada'
  if (v.quedo === 'terminada') {
    if (v.salida === 'rechazada') return 'No entró: tocala para ver por qué'
    if (v.salida === 'resuelta') return 'La resolvió la oficina'
    if (v.entrega === 'sin_aplicar') return 'La tiene que revisar la oficina'
    if (v.cobro?.estado === 'para_revisar') return 'En revisión'
    if (v.correccion?.salida === 'rechazada') return 'Tu corrección no entró'
    if (v.correccion?.estado === 'pendiente') return v.correccion.salida === 'pendiente' ? 'Falta enviar tu corrección' : 'Pediste una corrección'
    return enCorto(v.parada, v.borrador!, margen)
  }
  return v.masTarde ? 'Para más tarde' : v.parada.detalle.direccion ?? 'Sin dirección'
}
export const faltaEnviar = (v: ParadaVista): boolean => v.salida === 'pendiente' || v.correccion?.salida === 'pendiente'
