/** Lo que el reparto dejó para que decida la oficina (`vuelta_del_reparto_pendientes`), y cómo se dice. */
import { LABEL_MOTIVO } from '../constants/motivosNoEntrega'
import type { CobroEnvio, EstadoCobro, MotivoCorreccion, MotivoRenglon, NoEntregado, Propuesta } from './paradaReparto'
import { NOMBRE_FORMA, plata } from './paradaReparto'

interface DeParada { parada_id: number; pedido_id: number; chofer_id: string; chofer_nombre: string | null; cliente_nombre: string | null; fecha: string }
export interface CobroParaRevisar {
  id: number; parada_id: number; cobrado_por: string; cobrado_por_nombre: string | null; cliente_nombre: string | null; pedido_ids: number[]
  monto: number; metodos: CobroEnvio['metodos']; referencia: string | null; fecha: string; motivos: string[]; ya_cargado: number; diferencia_caja: number | null; huella: string
}
export interface CorreccionParaResolver extends DeParada {
  id: number; motivo: MotivoCorreccion; nota: string | null
  antes: Pick<Propuesta, 'resultado' | 'motivo' | 'no_entregado' | 'cobro'>
  /** null: no era esa parada, se deshace entera. */
  despues: Pick<Propuesta, 'resultado' | 'motivo' | 'no_entregado' | 'cobro'> | null
  efectivo_antes: number; efectivo_despues: number; mueve_plata: boolean; cargado_despues: number; huella: string
}
export interface EntregaSinAplicar extends DeParada { resultado: 'entregado' | 'no_entregado'; motivo: string | null; detalle: string | null; no_entregado?: NoEntregado[]; cobro: EstadoCobro | null }
export interface CobroEnHoja extends DeParada { nota: string | null }
/** La que el sistema no aceptó. resultado y cobro null: lo que mandó no se entiende. */
export interface ParadaRechazada extends Omit<DeParada, 'parada_id' | 'pedido_id'> {
  id: number; pedido_id: number | null; error: string; nota: string | null
  resultado: 'entregado' | 'no_entregado' | null; motivo: Propuesta['motivo']; no_entregado: NoEntregado[]; cobro: CobroEnvio | null
  /** Cómo está hoy, para saber si alguien ya la cargó a mano. null: no está. */
  boleta: { estado: string; total: number; debe: number } | null
}
export interface TelefonoDelReparto { chofer_id: string; chofer_nombre: string | null; ultimo_contacto: string | null; sin_mandar: number; sin_marcar: number }
export interface VueltaDelReparto {
  cobros_para_revisar: CobroParaRevisar[]; correcciones: CorreccionParaResolver[]; entregas_sin_aplicar: EntregaSinAplicar[]; cobros_en_hoja: CobroEnHoja[]; telefonos: TelefonoDelReparto[]
  paradas_rechazadas?: ParadaRechazada[]
  /** El nombre de cada renglón de las correcciones y de las entregas sin marcar. */
  productos?: Record<string, string>
}

export const PORQUE_PARA_REVISAR: Record<string, string> = {
  ya_cobrado: 'Ya había un pago cargado de este cliente', cambio_total: 'El total de la boleta cambió mientras estaba en la calle', cancelado: 'La boleta se canceló',
  otro_chofer: 'La boleta la lleva otro', caja_cerrada: 'La caja de ese día ya estaba cerrada', parada_vieja: 'Es de hace más de una semana', entrega_sin_aplicar: 'La entrega no se pudo marcar',
}
export const PORQUE_SIN_APLICAR: Record<string, string> = {
  cancelado: 'El pedido está cancelado', borrado: 'El pedido se eliminó', vale_blanco: 'Es un vale blanco', otro_chofer: 'El pedido ya no es de ese chofer', otra_hoja: 'Se marcó en otra hoja de ruta',
  ya_entregado: 'Ya figura entregado', renglones: 'Los renglones del pedido cambiaron después de que salió', caja_cerrada: 'La caja de ese día ya estaba cerrada',
}
export const QUE_CORRIGE: Record<MotivoCorreccion, string> = {
  plata: 'Puso mal la plata', mercaderia: 'Puso mal lo que rechazó o faltó', no_se_entrego: 'No se entregó', si_se_entrego: 'Sí se entregó', no_era_esta: 'No era esta parada', otra: 'Otra cosa',
}

const enLista = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}` : xs[0] ?? '')
export const metodosEnTexto = (metodos: CobroEnvio['metodos']): string => enLista((metodos ?? []).map(m => `${plata(m.monto)} en ${NOMBRE_FORMA[m.forma_pago].toLowerCase()}`))

const POR_QUE_NO: Record<MotivoRenglon, string> = { rechazo: 'no lo quiso', roto: 'roto', vencido: 'vencido', falto: 'faltó' }
/** «2 de Cola 2,25 L (roto) y 1 de Agua 1,5 L (faltó)»; vacío si dejó todo. */
export const noDejado = (no: readonly NoEntregado[] | undefined, productos: VueltaDelReparto['productos']): string =>
  enLista((no ?? []).map(x => `${x.cantidad} de ${productos?.[x.pedido_item_id] ?? 'un producto'} (${POR_QUE_NO[x.motivo]})`))

/** Cómo fue una parada, en un renglón. */
export function paradaEnTexto(q: CorreccionParaResolver['antes'], productos?: VueltaDelReparto['productos']): string {
  if (q.resultado === 'no_entregado') return `No se entregó (${(LABEL_MOTIVO[q.motivo ?? ''] ?? 'sin motivo').toLowerCase()})`
  const menos = noDejado(q.no_entregado, productos)
  const cobro = { pago: metodosEnTexto(q.cobro.metodos), queda_debiendo: 'queda debiendo', en_hoja: 'el cobro está en la hoja', nada: 'sin cobro' }[q.cobro.tipo]
  return `Se entregó${menos && `, menos ${menos}`}: ${cobro}`
}

/** «entregada y paga», «sin entregar y debe $ 54.000». */
export function boletaHoy(b: NonNullable<ParadaRechazada['boleta']>): string {
  const estado = b.estado === 'entregado' ? 'entregada' : b.estado === 'cancelado' ? 'cancelada' : 'sin entregar'
  return b.estado === 'cancelado' ? estado : `${estado} y ${b.debe > 0 ? `debe ${plata(b.debe)}` : 'paga'}`
}

/** Los teléfonos que dieron señales: de quien sigue con la pantalla de antes no hay nada para decir. */
export const telefonosConNoticias = (v: VueltaDelReparto): TelefonoDelReparto[] => v.telefonos.filter(t => t.ultimo_contacto != null)
export const cuantosParaDecidir = (v: VueltaDelReparto): number => v.cobros_para_revisar.length + v.correcciones.length + v.entregas_sin_aplicar.length + v.cobros_en_hoja.length + (v.paradas_rechazadas?.length ?? 0)
