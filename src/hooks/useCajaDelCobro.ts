/**
 * Cómo está la caja en la que entra un cobro de la oficina: abierta, cerrada (el server rechaza el cobro) o
 * en disconformidad (el cobro entra en la siguiente). Con `undefined` (falta elegir quién cobró) o
 * `activa` en false no pregunta nada.
 *
 * Cerrada no es sólo ese día: el server rechaza todo cobro hasta el último día que se le cerró a esa
 * persona (`guard_pago_fecha_cerrada`), aunque el del cobro haya quedado abierto.
 *
 * Para una entrega se pregunta por la rendición a la que va (la del chofer; la de quien la marca, si es un
 * retiro en depósito) el día de la entrega, y la frena sólo ese día (`controladaEseDia`).
 */
import { useControlRendicionCerradoQuery, useRendicionCerradaQuery } from './queries'
import { useFechaMinimaPago } from './queries/useUltimaFechaCajaCerradaQuery'
import { sumarDiasAFechaISO } from '../utils/formatters'
import type { CajaDelCobro, QuienCobro } from '../utils/quienCobro'

export function useCajaDelCobro(
  cobradoPor: QuienCobro, yoId: string | null | undefined, fecha: string, activa = true,
): CajaDelCobro {
  const quien = cobradoPor === undefined ? null : cobradoPor ?? yoId ?? null
  const preguntar = activa && !!quien && !!fecha
  const { data: cerradaEseDia = false } = useRendicionCerradaQuery(fecha, preguntar, quien)
  // `control_rendicion_cerrado` cuenta además la que quedó en disconformidad.
  const { data: controlada = false } = useControlRendicionCerradoQuery(quien, fecha, preguntar)
  const minima = useFechaMinimaPago(preguntar, quien)
  if (!preguntar) return { estado: 'abierta', cerradaHasta: null, controladaEseDia: false }
  const controladaEseDia = cerradaEseDia || controlada
  if (minima && fecha < minima) return { estado: 'cerrada', cerradaHasta: sumarDiasAFechaISO(minima, -1), controladaEseDia }
  return { estado: cerradaEseDia ? 'cerrada' : controlada ? 'disconformidad' : 'abierta', cerradaHasta: null, controladaEseDia }
}
