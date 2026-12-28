/**
 * Reglas puras de gastos: desglose de la factura A, cuotas del reparto y mes
 * sugerido. El server no las recalcula, sólo valida sumas y coherencia.
 *
 * `cuotaDeGasto` replica `_gasto_cuota` de la migración `gastos_1` (los mismos
 * ejemplos están en su ensayo; no hay gate de paridad).
 */
import type { ComprobanteGasto, Gasto, GrupoGasto, RubroGasto } from '../types/gastos'
import { errorDeFechaVieja } from './personal'

export const GRUPOS_GASTO: ReadonlyArray<{ valor: GrupoGasto; etiqueta: string }> = [
  { valor: 'vehiculos', etiqueta: 'Vehículos' },
  { valor: 'inmueble', etiqueta: 'Inmueble' },
  { valor: 'impuestos', etiqueta: 'Impuestos' },
  { valor: 'administracion', etiqueta: 'Administración' },
  { valor: 'bienes_de_uso', etiqueta: 'Bienes de uso' },
  { valor: 'otros', etiqueta: 'Otros' },
]

/** Los seis botones. La letra M se elige aparte, dentro del bloque de la A. */
/** La lista de comprobantes del modal, con la M al lado de la A. */
export const COMPROBANTES_GASTO: ReadonlyArray<{
  valor: ComprobanteGasto
  etiqueta: string
}> = [
  { valor: 'factura_a', etiqueta: 'Factura A' },
  { valor: 'factura_m', etiqueta: 'Factura M' },
  { valor: 'factura_b', etiqueta: 'Factura B' },
  { valor: 'factura_c', etiqueta: 'Factura C' },
  { valor: 'recibo', etiqueta: 'Recibo' },
  { valor: 'ticket', etiqueta: 'Ticket' },
  { valor: 'ninguno', etiqueta: 'Sin comprobante' },
]

export const ALICUOTAS_IVA_GASTO = [21, 10.5, 27] as const

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100

const ETIQUETAS_COMPROBANTE: Record<ComprobanteGasto, string> = {
  factura_a: 'Factura A',
  factura_m: 'Factura M',
  factura_b: 'Factura B',
  factura_c: 'Factura C',
  recibo: 'Recibo',
  ticket: 'Ticket',
  ninguno: 'Sin comprobante',
}

export function etiquetaComprobante(c: ComprobanteGasto): string {
  return ETIQUETAS_COMPROBANTE[c] ?? c
}

export function etiquetaGrupo(grupo: GrupoGasto): string {
  return GRUPOS_GASTO.find(g => g.valor === grupo)?.etiqueta ?? grupo
}

export function daCreditoFiscal(c: ComprobanteGasto): boolean {
  return c === 'factura_a' || c === 'factura_m'
}

/** IVA contenido en lo que queda del total después de percepciones y otros impuestos. */
export function ivaSugerido(total: number, alicuota: number, percepciones: number, otros: number): number {
  return round2(((total - percepciones - otros) * alicuota) / (100 + alicuota))
}

/**
 * El IVA cuando el neto se copió de la factura: el total es lo que se pagó y no se mueve, así que
 * el IVA es lo que queda después del neto, las percepciones y los otros impuestos.
 */
export function ivaDesdeNeto(total: number, neto: number, percepciones: number, otros: number): number {
  return round2(total - percepciones - otros - neto)
}

/** El costo que se guarda (columna `costo`): sin el IVA ni las percepciones, que son crédito. */
export function costoDeGasto(g: {
  monto_total: number
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
}): number {
  return round2(g.monto_total - g.iva - g.percepcion_iva - g.percepcion_iibb)
}

/**
 * Lo que el gasto le resta al estado de resultados: el costo más el IVA de la factura A o M (decisión
 * del dueño del 24/12). Las percepciones quedan afuera. No es lo que se guarda en `costo`.
 */
export function montoAlResultado(g: Pick<Gasto, 'costo' | 'iva' | 'comprobante'>): number {
  return daCreditoFiscal(g.comprobante) ? round2(g.costo + g.iva) : g.costo
}

export function netoDeGasto(g: {
  monto_total: number
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
}): number {
  return round2(costoDeGasto(g) - g.otros_impuestos)
}

/** Primer día del mes de una fecha ISO (`YYYY-MM-DD`). */
export function mesDe(fechaISO: string): string {
  return `${fechaISO.slice(0, 7)}-01`
}

export function sumarMeses(mesISO: string, n: number): string {
  const anio = Number(mesISO.slice(0, 4))
  const mes = Number(mesISO.slice(5, 7)) - 1
  const total = anio * 12 + mes + n
  const a = Math.floor(total / 12)
  const m = total - a * 12 + 1
  return `${String(a).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`
}

/**
 * Los meses a los que se puede imputar un gasto de esa fecha: de 12 meses antes (el impuesto del
 * mes anterior, una factura atrasada) a 1 después (el alquiler adelantado), como primer día de mes.
 * Es el rango que valida `_guardar_gasto` (GTO-6, #1521).
 */
export function rangoMesImputado(fechaISO: string): { min: string; max: string } {
  const mes = mesDe(fechaISO)
  return { min: sumarMeses(mes, -12), max: sumarMeses(mes, 1) }
}

/**
 * La fecha de un gasto y su mes imputado, con los mismos mensajes que el server.
 *
 * El piso (GTO-A, #1545) rige para la fecha que se tipea: no para la que el gasto ya tenía
 * (`fechaGuardada`: un gasto viejo se corrige sin tocarla) ni para la de un gasto del cierre de una
 * rendición fechado en el día de esa rendición (`diaDelCierre`). El server exime el día de una
 * rendición sólo si la rendición existe, con cobros o entregas (GTO-1, #1562). El front no lo puede
 * saber, así que exime sólo la que se está cerrando, que es la que alguien tiene delante; si no
 * existe, el server la frena con su mensaje. Un gasto de una rendición cargado desde Gastos tiene piso.
 */
export function errorDeFechaGasto(
  fecha: string,
  mesImputado: string,
  hoy: string,
  exentas: { fechaGuardada?: string | null; diaDelCierre?: string | null } = {},
): string | null {
  if (fecha > hoy) return 'La fecha del gasto no puede ser futura'
  if (fecha !== exentas.fechaGuardada && fecha !== exentas.diaDelCierre) {
    const vieja = errorDeFechaVieja(fecha, hoy, 'del gasto')
    if (vieja) return vieja
  }
  const { min, max } = rangoMesImputado(fecha)
  const mes = mesDe(mesImputado)
  if (mes < min || mes > max) {
    return 'El mes imputado va de 12 meses antes a 1 después del mes de la fecha del gasto'
  }
  return null
}

export function etiquetaMes(mesISO: string): string {
  return `${MESES[Number(mesISO.slice(5, 7)) - 1]} ${mesISO.slice(0, 4)}`
}

export function mesSugerido(fechaISO: string, rubro: Pick<RubroGasto, 'sugiere_mes_anterior'>): string {
  const mes = mesDe(fechaISO)
  return rubro.sugiere_mes_anterior ? sumarMeses(mes, -1) : mes
}

/**
 * Cuota k de n: las primeras n−1 valen costo/n redondeado al centavo y la última
 * absorbe el redondeo. Se calcula en centavos enteros para dar el mismo centavo que
 * `_gasto_cuota` en el server: en punto flotante, 20,15 en 2 cuotas daba 10,07 + 10,08
 * y el server 10,08 + 10,07.
 *
 * 1562-b1 (#1562): si las n−1 primeras redondeadas pasan el costo (0,60 en 120: 119 × 0,01), la
 * última quedaría negativa (−0,59); ahí van truncadas al centavo y la última se lleva el resto
 * (0,00 × 119 y 0,60). Lo que no daba una última negativa queda igual.
 */
export function cuotaDeGasto(costo: number, n: number, k: number): number {
  const centavos = Math.round(costo * 100)
  let base = Math.round(centavos / n)
  if (Math.abs(base) * (n - 1) > Math.abs(centavos)) base = Math.trunc(centavos / n)
  return (k >= n ? centavos - base * (n - 1) : base) / 100
}

export function cuotaDelMes(
  g: Pick<Gasto, 'costo' | 'mes_imputado' | 'repartir_meses'>,
  mesISO: string,
): { k: number; n: number; monto: number } | null {
  const diff = (Number(mesISO.slice(0, 4)) - Number(g.mes_imputado.slice(0, 4))) * 12
    + (Number(mesISO.slice(5, 7)) - Number(g.mes_imputado.slice(5, 7)))
  const k = diff + 1
  if (k < 1 || k > g.repartir_meses) return null
  return { k, n: g.repartir_meses, monto: cuotaDeGasto(g.costo, g.repartir_meses, k) }
}

/** La cuota del mes de lo que va al resultado: el IVA se reparte junto con el costo. */
export function cuotaAlResultado(
  g: Pick<Gasto, 'costo' | 'iva' | 'comprobante' | 'mes_imputado' | 'repartir_meses'>,
  mesISO: string,
): { k: number; n: number; monto: number } | null {
  return cuotaDelMes({ ...g, costo: montoAlResultado(g) }, mesISO)
}

export function normalizarPatente(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/**
 * El IVA más alto que admite un gasto con factura A o M, en centavos: el de la alícuota más alta
 * sobre el total menos las percepciones y los otros impuestos, `base × 27/127` (el 27 % del neto),
 * al centavo (GTO-2, #1562). Una factura con dos alícuotas es legal, así que no se fija el IVA
 * exacto. Espejo de `_guardar_gasto`; 127 es impar, así que la cuenta nunca cae en un medio centavo.
 *
 * 1562-c1 (decisión del dueño, 15/11): más un centavo por renglón de la factura, que redondea el IVA
 * de cada uno. Dos renglones de neto 100,13 al 27 % son 27,04 + 27,04 = 54,08 sobre 254,34, y el
 * 27 % del neto da 54,07. Sin `renglones`, el 27 % pelado: `errorDeDesglose` le pasa los del gasto.
 */
export function topeIvaGastoCentavos(g: {
  monto_total: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
}, renglones = 0): number {
  const base = Math.round((g.monto_total - g.percepcion_iva - g.percepcion_iibb - g.otros_impuestos) * 100)
  return Math.round((base * 27) / 127) + renglones
}

export const RENGLONES_FACTURA_MAXIMO = 99

/**
 * Los renglones que necesita un IVA para entrar en el tope: uno por cada centavo que pasa del 27 %
 * del neto, y nunca menos de uno. El modal arranca la edición de un gasto con esto cuando no sabe
 * cuántos tiene guardados (la lista no los trae): lo que el server ya aceptó vuelve a entrar.
 */
export function renglonesParaIva(g: {
  monto_total: number
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
}): number {
  const exceso = Math.round(g.iva * 100) - topeIvaGastoCentavos(g)
  return Math.min(RENGLONES_FACTURA_MAXIMO, Math.max(1, exceso))
}

/** Mensaje de error del desglose o `null` si es coherente. Mismos textos que el server. */
export function errorDeDesglose(g: {
  comprobante: ComprobanteGasto
  monto_total: number
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
  /** Los renglones de la factura A o M (1562-c1). Sin el dato, uno. */
  renglones_factura?: number
}): string | null {
  const importes = [g.monto_total, g.iva, g.percepcion_iva, g.percepcion_iibb, g.otros_impuestos]
  if (importes.some(i => i < 0)) return 'Ningún importe puede ser negativo'
  if (daCreditoFiscal(g.comprobante)) {
    const renglones = g.renglones_factura ?? 1
    if (!Number.isInteger(renglones) || renglones < 1 || renglones > RENGLONES_FACTURA_MAXIMO) {
      return 'Los renglones de la factura van de 1 a 99'
    }
    if (netoDeGasto(g) <= 0) return 'Con factura A o M el neto tiene que ser mayor a cero'
    if (Math.round(g.iva * 100) > topeIvaGastoCentavos(g, renglones)) {
      return 'El IVA no puede pasar del 27 % del neto: revisá el IVA y las percepciones'
    }
    return null
  }
  if (g.iva > 0 || g.percepcion_iva > 0 || g.percepcion_iibb > 0 || g.otros_impuestos > 0) {
    return 'Sólo la factura A o M lleva IVA y percepciones'
  }
  return null
}

/**
 * Quién puede cambiar o anular un gasto. El server lo valida; esto sólo decide qué se ofrece.
 * El admin toca los de su sucursal (un compartido ajeno, sólo si ve todas); el encargado, los
 * suyos y sin compartido.
 */
export function puedeTocarGasto(
  g: Pick<Gasto, 'compartido' | 'creado_por'>,
  quien: { esAdmin: boolean; usuarioId: string; tieneTodasLasSucursales: boolean },
): boolean {
  return quien.esAdmin
    ? !g.compartido || g.creado_por === quien.usuarioId || quien.tieneTodasLasSucursales
    : g.creado_por === quien.usuarioId && !g.compartido
}
