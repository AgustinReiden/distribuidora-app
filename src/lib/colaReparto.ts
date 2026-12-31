/**
 * Lo que el chofer terminó, guardado en su teléfono hasta que la oficina lo tenga.
 *
 * Base propia, aparte de la cola de pedidos (`offlineDb`): lo de acá es una entrega y un cobro. Una parada sin mandar
 * no se descarta nunca y sale con la clave con que se guardó, salvo que el sistema no la haya aceptado y la oficina la dé
 * por resuelta; de las correcciones vale la última que pidió. Cerrar sesión no la borra: queda oculta hasta que vuelva a entrar el
 * mismo usuario, que es quien la puede mandar.
 *
 * Lo enviado se queda un rato más: hasta que llega una hoja de ruta pedida después de mandarlo, es lo único que dice que esa
 * parada ya está hecha.
 */
import Dexie, { type Table } from 'dexie'
import type { EnvioParada, EstadoCobro, MotivoCorreccion, ParadaReparto, Propuesta } from '../utils/paradaReparto'

export interface EnvioCorreccion { parada_id: number | null; motivo: MotivoCorreccion; nota: string | null; propuesta: Propuesta | null }
/** Lo que contestó `terminar_parada`. */
export interface RespuestaParada { parada_id: number; entrega?: ParadaReparto['entrega']; cobro?: EstadoCobro | null }
interface Comun {
  /** La clave del envío: la misma en todos los intentos. */
  clave: string
  usuario: string
  sucursal: number
  pedido_id: number
  /** La parada como estaba al terminarla, para mostrarla aunque ya no sea de la ruta de hoy. */
  parada: ParadaReparto
}
export type NuevaEnCola = Comun & ({ tipo: 'parada'; envio: EnvioParada } | { tipo: 'correccion'; envio: EnvioCorreccion; /** La clave de su parada, si todavía no tiene número. */ de?: string })
export type EnCola = NuevaEnCola & {
  /** El orden en que se cargaron. */
  id: number
  /** resuelta: no entró, y la oficina se ocupó. No se manda más. */
  estado: 'pendiente' | 'rechazada' | 'resuelta' | 'enviada'
  /** Por qué no la aceptó la oficina. */
  error: string | null
  /** Lo que dijo la oficina al darla por resuelta. */
  resolucion?: string
  respuesta: RespuestaParada | null
}
type Cambio = Partial<Pick<EnCola, 'estado' | 'error' | 'resolucion' | 'respuesta'>> & { envio?: EnCola['envio'] }

class BaseDelReparto extends Dexie {
  cola!: Table<EnCola, number>
  constructor() {
    super('DistribuidoraReparto')
    this.version(1).stores({ cola: '++id, usuario' })
  }
}
const base = new BaseDelReparto()

/**
 * Lo que este teléfono no pudo escribir (sin lugar, o en una ventana privada) y ya se mandó: vale mientras la app siga
 * abierta. Lo que no se pudo guardar NI mandar no entra acá: eso se le dice al chofer.
 */
const sinGuardar: EnCola[] = []
const cambiosSinGuardar = new Map<number, Cambio>()

/** Guarda en el teléfono y devuelve lo guardado. Si no puede, falla: el que llama no puede decir «listo». */
export async function agregar(x: NuevaEnCola): Promise<EnCola> {
  const guardada = { ...x, estado: 'pendiente', error: null, respuesta: null } as EnCola
  return { ...guardada, id: await base.cola.add(guardada) }
}

/** Para lo que se mandó derecho porque el teléfono no lo podía guardar. */
export function recordar(x: NuevaEnCola, estado: 'enviada' | 'rechazada', mas: Cambio): void {
  sinGuardar.push({ ...x, estado, error: null, respuesta: null, ...mas, id: Number.MAX_SAFE_INTEGER - 1000 + sinGuardar.length } as EnCola)
}

/** Todo lo de ese usuario, en el orden en que se cargó. */
export async function leerCola(usuario: string): Promise<EnCola[]> {
  let guardado: EnCola[] = []
  try {
    guardado = await base.cola.where('usuario').equals(usuario).sortBy('id')
  } catch { /* sin base local no hay nada guardado */ }
  return [...guardado.map(x => ({ ...x, ...cambiosSinGuardar.get(x.id) }) as EnCola), ...sinGuardar.filter(x => x.usuario === usuario)]
}

export async function cambiar(id: number, cambio: Cambio): Promise<void> {
  const enMemoria = sinGuardar.find(x => x.id === id)
  if (enMemoria) { Object.assign(enMemoria, cambio); return }
  try {
    await base.cola.update(id, cambio as Partial<EnCola>)
    cambiosSinGuardar.delete(id)
  } catch {
    // Ya la tiene la oficina y el teléfono no lo pudo anotar: si se cierra la app sale de nuevo, con la misma clave.
    cambiosSinGuardar.set(id, { ...cambiosSinGuardar.get(id), ...cambio })
  }
}

export async function borrar(ids: readonly number[]): Promise<void> {
  for (let i = sinGuardar.length - 1; i >= 0; i--) if (ids.includes(sinGuardar[i].id)) sinGuardar.splice(i, 1)
  try { await base.cola.bulkDelete([...ids]) } catch { /* queda para la próxima */ }
}
