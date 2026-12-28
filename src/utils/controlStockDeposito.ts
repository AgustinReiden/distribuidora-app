/**
 * Lo que tiene que haber en el depósito cuando se cuenta.
 *
 * El stock baja cuando se carga el pedido, y la mercadería sale cuando se va el
 * camión: en el medio está vendida y en el piso. Quien cuenta la ve, así que lo
 * contado se compara contra stock + vendido que sigue en el depósito.
 *
 * El sistema no sabe a qué hora sale el camión: lo de las rutas de hoy
 * (`en_camiones_de_hoy`) se cuenta o no según lo que se contestó al bajar la
 * planilla. `aplicar_control_stock` hace la misma cuenta con
 * `p_camiones_salieron`.
 */

/** Un producto como lo da `planilla_control_stock()`. */
export interface ProductoPlanillaControlStock {
  producto_id: string | number
  codigo: string | null
  nombre: string
  categoria: string | null
  /** El stock libre: lo vendido ya está descontado. */
  stock: number
  /** Vendido que sigue en el piso, sin lo de los camiones de hoy. */
  vendido_en_deposito: number
  /** stock + vendido_en_deposito: lo que tiene que haber si los camiones de hoy ya salieron. */
  tiene_que_haber: number
  /** Lo que va en las rutas de hoy sin entregar. */
  en_camiones_de_hoy: number
}

/** Lo que devuelve `planilla_control_stock()`. */
export interface PlanillaControlStock {
  sucursal_id: number
  sucursal: string
  leida_at: string
  productos: ProductoPlanillaControlStock[]
}

/** Qué se cuenta: lo dicen igual la ventana y la planilla. */
export const QUE_SE_CUENTA = 'Contá todo lo que ves, también lo vendido que sigue en el depósito.'

const enElPisoDeLosCamiones = (p: ProductoPlanillaControlStock, camionesSalieron: boolean): number =>
  camionesSalieron ? 0 : p.en_camiones_de_hoy

export function vendidoEnDeposito(p: ProductoPlanillaControlStock, camionesSalieron: boolean): number {
  return p.vendido_en_deposito + enElPisoDeLosCamiones(p, camionesSalieron)
}

export function tieneQueHaber(p: ProductoPlanillaControlStock, camionesSalieron: boolean): number {
  return p.tiene_que_haber + enElPisoDeLosCamiones(p, camionesSalieron)
}

/**
 * Con qué respuesta se mide una planilla el día `hoy` (los dos, YYYY-MM-DD argentinos).
 *
 * «Todavía no» habla de los camiones del día en que se bajó. Al otro día ésos ya salieron y
 * los de hoy son otros: dada por buena, lo que era de la ruta de mañana seguía contando como
 * en el piso, no pedía recontar y lo que se llevó el camión se restaba como un faltante.
 */
export function camionesSalieronAl(hoy: string, planilla: { dia: string; camionesSalieron: boolean }): boolean {
  return planilla.camionesSalieron || planilla.dia !== hoy
}

/** Sin mercadería en los camiones de hoy, la respuesta no cambia nada: no se pregunta. */
export function hayQuePreguntarPorCamiones(productos: ProductoPlanillaControlStock[]): boolean {
  return productos.some(p => p.en_camiones_de_hoy > 0)
}
