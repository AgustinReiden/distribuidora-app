/** Cómo se lee en Pedidos lo que los teléfonos informaron que tienen sin cargar (`pedidos_en_telefonos()`). */
import type { PedidoSinEnviar, ProductoSinEnviar } from './colaDelTelefono'
import { formatPrecio } from './formatters'

/** Lo que devuelve el servidor: una cantidad ilegible viene en `null`. */
export interface PedidoEnTelefono extends Omit<PedidoSinEnviar, 'productos'> {
  productos: Array<Omit<ProductoSinEnviar, 'cantidad'> & { cantidad: number | null }>
}

export interface TelefonoSinEnviar {
  id: number
  nombre: string
  sin_mandar: number
  rechazados: number
  pedidos: PedidoEnTelefono[]
  informado_at: string
}

export const NOTA_TELEFONOS = 'Un teléfono sin señal no puede avisar: aparece acá cuando vuelve a conectarse.'

const MINUTO = 60_000
const cuantos = (n: number, uno: string, varios: string): string => `${n} ${n === 1 ? uno : varios}`

function haceCuanto(desde: string, ahora: Date): string {
  const minutos = Math.max(0, Math.floor((ahora.getTime() - new Date(desde).getTime()) / MINUTO))
  if (minutos < 1) return 'recién'
  if (minutos < 60) return `hace ${cuantos(minutos, 'minuto', 'minutos')}`
  const horas = Math.floor(minutos / 60)
  if (horas < 24) return `hace ${cuantos(horas, 'hora', 'horas')}`
  return `hace ${cuantos(Math.floor(horas / 24), 'día', 'días')}`
}

/** «29/12 a las 10:15», en hora argentina aunque la computadora esté en otra. */
function diaYHora(iso: string): string {
  const partes = new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Tucuman', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const de = (tipo: string): string => partes.find(p => p.type === tipo)?.value ?? ''
  return `${de('day')}/${de('month')} a las ${de('hour')}:${de('minute')}`
}

export function textoTelefono(
  { nombre, sin_mandar, rechazados, informado_at }: Omit<TelefonoSinEnviar, 'id' | 'pedidos'>,
  ahora: Date,
): string {
  const partes = [
    rechazados > 0 && cuantos(rechazados, 'rechazado', 'rechazados'),
    sin_mandar > 0 && `${sin_mandar} esperando`,
  ].filter(Boolean)
  return `${nombre}: ${partes.join(' y ')}. El teléfono avisó ${haceCuanto(informado_at, ahora)}.`
}

export function textoPedido({ cliente, total, creado, rechazado, motivo }: PedidoEnTelefono): string {
  return [
    cliente,
    total == null ? 'sin importe' : formatPrecio(total).replace(/,00$/, ''),
    diaYHora(creado),
    rechazado ? `Rechazado${motivo ? `: ${motivo}` : ''}` : 'Esperando para mandarse',
  ].join(' · ')
}

export function textoProducto({ nombre, cantidad, regalo }: PedidoEnTelefono['productos'][number]): string {
  return `${cantidad ?? '¿?'} × ${nombre}${regalo ? ' (regalo)' : ''}`
}
