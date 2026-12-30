import { fechaLocalISO } from './formatters'
import { MESES } from './periodo'

/**
 * Qué fecha puede llevar una nota de crédito de compra: la del papel del proveedor, que es el mes en el que
 * resta. Decisión del dueño (29/12): nunca futura ni anterior a la compra. Quien no es admin carga las del mes
 * en curso, y las del mes anterior mientras hoy no pase del día `politicas_comerciales.dias_nota_compra_mes_anterior`
 * (3 por defecto: hasta el 3/12, las de noviembre). Espejo de `_fecha_nota_compra_fuera_de_rango`, que decide.
 */
export const DIAS_NOTA_COMPRA_MES_ANTERIOR_POR_DEFECTO = 3

/** Mismo rango que el CHECK de la columna y la RPC del admin. */
export const DIAS_NOTA_COMPRA_MES_ANTERIOR_MAXIMO = 30

/** 'YYYY-MM-DD' → 'DD/MM/YYYY'. */
const ddmmyyyy = (iso: string): string => iso.slice(0, 10).split('-').reverse().join('/')

/** La fecha más vieja que carga quien no es admin: el 1 de este mes, o el 1 del anterior si todavía se puede. */
export function pisoFechaNotaCompra(dias: number, hoy = fechaLocalISO()): string {
  const [anio, mes, dia] = hoy.split('-').map(Number)
  return new Date(Date.UTC(anio, mes - 1 - (dia <= dias ? 1 : 0), 1)).toISOString().slice(0, 10)
}

export interface ReglaFechaNotaCompra {
  /** La fecha de la compra. Sin ella (todavía no se leyó) no se compara acá: lo hace el server. */
  fechaCompra?: string | null
  /** Hasta qué día del mes entra una del mes anterior. `null` = admin, sin ese tope. */
  diasMesAnterior?: number | null
}

/** Por qué esa fecha no entra, o `null` si entra. La de hoy entra siempre. */
export function motivoFechaNotaCompra(
  fecha: string,
  { fechaCompra, diasMesAnterior }: ReglaFechaNotaCompra,
  hoy = fechaLocalISO(),
): string | null {
  if (!fecha) return 'Cargá la fecha de la nota de crédito.'
  if (fecha === hoy) return null
  if (fecha > hoy) return 'La fecha de la nota no puede ser posterior a hoy.'
  const compra = fechaCompra?.slice(0, 10)
  if (compra && fecha < compra) return `La fecha de la nota no puede ser anterior a la de la compra (${ddmmyyyy(compra)}).`
  if (diasMesAnterior == null) return null
  const piso = pisoFechaNotaCompra(diasMesAnterior, hoy)
  if (fecha >= piso) return null
  return diasMesAnterior === 0
    ? `La fecha de la nota no puede ser anterior al ${ddmmyyyy(piso)}: sólo se cargan las de este mes. Si es de antes, la carga un admin.`
    : `La fecha de la nota no puede ser anterior al ${ddmmyyyy(piso)}: las de un mes se cargan hasta el día ${diasMesAnterior} del mes siguiente. Si es de antes, la carga un admin.`
}

/** «Esta nota resta en noviembre…» si la fecha es de otro mes que el de hoy; con el año si es otro. */
export function avisoMesDeLaNota(fecha: string, hoy = fechaLocalISO()): string | null {
  if (!fecha || fecha.slice(0, 7) === hoy.slice(0, 7)) return null
  const [anio, mes] = fecha.split('-').map(Number)
  const nombre = MESES[mes - 1]?.toLowerCase()
  if (!nombre) return null
  return `Esta nota resta en ${nombre}${fecha.slice(0, 4) === hoy.slice(0, 4) ? '' : ` de ${anio}`}, no en este mes.`
}
