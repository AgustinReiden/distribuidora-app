/**
 * Cómo está la caja en la que entra un cobro de la oficina: abierta, cerrada (el server rechaza el cobro) o
 * en disconformidad (el cobro entra en la siguiente). Con `undefined` (falta elegir quién cobró) o
 * `activa` en false no pregunta nada.
 *
 * Cerrada no es sólo ese día: el server rechaza todo cobro hasta el último día que se le cerró a esa
 * persona (`guard_pago_fecha_cerrada`), aunque el del cobro haya quedado abierto.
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

/**
 * La caja del chofer el día de la entrega. Con ese día ya controlado (`controladaEseDia`) el server rechaza
 * marcarla, se cobre o no. `otraFechaSirve`: hoy —o ayer, si la entrega va con hoy— entra en `rango` y se
 * sabe que está abierto. Sin chofer (retiró en depósito, falta elegirlo) no hay caja que mirar.
 */
export function useCajaDeLaEntrega(
  chofer: string | null, yoId: string | null | undefined, fecha: string, rango: { min: string; max: string }, activa: boolean,
): CajaDelCobro & { otraFechaSirve: boolean } {
  const caja = useCajaDelCobro(chofer ?? undefined, yoId, fecha, activa)
  const otra = fecha === rango.max ? sumarDiasAFechaISO(rango.max, -1) : rango.max
  const mirarOtra = caja.controladaEseDia && otra >= rango.min
  const { data: otraControlada } = useControlRendicionCerradoQuery(chofer, otra, mirarOtra)
  return { ...caja, otraFechaSirve: mirarOtra && otraControlada === false }
}
