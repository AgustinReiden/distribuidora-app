/**
 * Cómo está ese día la caja en la que entra un cobro de la oficina: abierta, cerrada (el server rechaza
 * el cobro) o en disconformidad (el cobro entra en la siguiente). Con `undefined` (falta elegir quién
 * cobró) o `activa` en false no pregunta nada.
 */
import { useControlRendicionCerradoQuery, useRendicionCerradaQuery } from './queries'
import type { EstadoDeLaCaja, QuienCobro } from '../utils/quienCobro'

export function useCajaDelCobro(
  cobradoPor: QuienCobro, yoId: string | null | undefined, fecha: string, activa = true,
): EstadoDeLaCaja {
  const quien = cobradoPor === undefined ? null : cobradoPor ?? yoId ?? null
  const preguntar = activa && !!quien && !!fecha
  const { data: cerrada = false } = useRendicionCerradaQuery(fecha, preguntar, quien)
  // `control_rendicion_cerrado` cuenta además la que quedó en disconformidad.
  const { data: controlada = false } = useControlRendicionCerradoQuery(quien, fecha, preguntar)
  if (!preguntar) return 'abierta'
  return cerrada ? 'cerrada' : controlada ? 'disconformidad' : 'abierta'
}
