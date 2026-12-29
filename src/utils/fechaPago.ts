import { fechaLocalISO, formatDate } from './formatters'

/**
 * El server no acepta un cobro con fecha futura, y el `max` del campo no frena una fecha tipeada.
 * `null`: la fecha no es futura (una vacía no se juzga).
 */
export function errorDeFechaDePago(fecha: string, hoy: string = fechaLocalISO()): string | null {
  return fecha > hoy ? `La fecha del pago (${formatDate(fecha)}) no puede ser posterior a hoy.` : null
}
