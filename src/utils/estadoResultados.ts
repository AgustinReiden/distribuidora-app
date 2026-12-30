/**
 * Estado de resultados mensual (#1269, opción A del dueño del 28/10).
 *
 * La RPC `estado_resultados(sucursal, mes)` devuelve el mes y el anterior con sus piezas; acá se
 * arman los renglones de la tabla, con su signo, su % de los ingresos y la variación contra el mes
 * anterior. No se recalcula nada del server: los subtotales (margen bruto, contribución, resultado,
 * ganancia) son los que vienen, y `renglonesEstadoResultados` sólo los ordena.
 *
 * Los ingresos son la venta de productos neta de notas de crédito (la «venta» del gerencial): es
 * la base del %. Los envíos cobrados van DESPUÉS de la contribución porque el gerencial los deja
 * afuera de ella, y la contribución de acá tiene que ser la misma que la de Reportes Gerenciales.
 *
 * Por el mismo motivo van después el IVA de las compras y el consumo interno (decisión del dueño del
 * 24/12): se restan SÓLO en esta pantalla. El costo de los productos, el gerencial y la posición
 * fiscal siguen sin ellos.
 *
 * Y lo que faltó en los conteos de stock, aparte de las mermas. Lo que sobró se muestra al lado y no suma
 * (decisión del dueño del 29/12): lo que sobra de un producto no tapa lo que falta de otro.
 */

export interface EerrGasto {
  gasto_id: number
  sucursal_id: number
  fecha: string
  mes_imputado: string
  observacion: string | null
  comprobante: string
  comprobante_numero: string | null
  vehiculo: string | null
  cuota: number
  cuotas: number
  monto: number
}

export interface EerrRubro {
  rubro_id: number
  rubro: string
  total: number
  gastos: EerrGasto[]
}

export interface EerrGrupo {
  grupo: string
  total: number
  rubros: EerrRubro[]
}

export interface EerrEmpleado {
  empleado_id: number
  empleado: string
  puesto: string | null
  sucursal_id: number
  monto: number
}

/** Lo cargado a un empleado en el mes; `monto` es la suma de los dos. */
export interface EerrAguinaldoPremio extends EerrEmpleado {
  aguinaldo: number
  premio: number
}

export interface EerrIibbSucursal {
  sucursal_id: number
  sucursal: string
  alicuota: number
  base: number
  pago_real_cargado: boolean
  monto: number
}

/** Lo que le toca a una sucursal de un renglón compartido, con el % guardado (decisión del dueño del 10/12). */
export interface EerrRepartoParte {
  sucursal_id: number
  sucursal: string | null
  porcentaje: number
  parte: number
}

export interface EerrCompartidoItem {
  tipo: 'gasto' | 'sueldo' | 'aguinaldo' | 'premio'
  /** null: el sueldo, el aguinaldo o el premio de un empleado de las dos, para quien no ve su ficha (no está en todas las sucursales). */
  ref_id: number | null
  grupo: string
  rubro_id: number | null
  concepto: string
  detalle: string | null
  fecha: string | null
  cuota: number | null
  cuotas: number | null
  monto: number
  /** La parte de este alcance (la sucursal, o las de la Red). */
  parte: number
  /** El % guardado de cada sucursal y lo que le toca, al centavo: las partes suman el monto. */
  reparto: EerrRepartoParte[]
}

export interface EerrPeriodo {
  mes: string
  desde: string
  hasta: string
  ingresos: {
    venta_bruta: number
    notas_credito: number
    notas_credito_n: number
    venta: number
    pedidos: number
  }
  margen_bruto: {
    sin_costo: number
    cmv: number
    bonificaciones: number
    descuentos_proveedores: number
    total: number
    categorias: Array<{ categoria: string; venta: number; margen_comercial: number; bonif: number; venta_sin_costo?: number }>
    bonif_promos: Array<{ promocion: string; producto: string; unidades: number; costo: number }>
  }
  contribucion: {
    mermas: number
    comisiones: number
    total: number
    mermas_motivo: Array<{ motivo: string; unidades: number; costo: number; clasificacion: string }>
    comisiones_por_vendedor: Array<{ id: string | null; nombre: string; base: number; comision: number }>
  }
  envios: number
  ingresos_brutos: { total: number; sucursales: EerrIibbSucursal[] }
  gastos: { total: number; grupos: EerrGrupo[] }
  personal: { total: number; empleados: EerrEmpleado[] }
  /** Aparte del sueldo y enteros en el mes de su fecha, en positivo. Falta con un server anterior. */
  aguinaldo_premios?: { total: number; empleados: EerrAguinaldoPremio[] }
  /** El IVA pagado por la mercadería que salió en el mes, en positivo. Falta con un server anterior. */
  iva_compras?: { total: number }
  /** Los vales blancos del mes, a costo, en positivo. Falta con un server anterior. */
  consumo_interno?: { total: number; pedidos: number }
  /**
   * Lo que faltó en los conteos del mes, a costo; negativo si apareció más de lo que faltó. `sobrante` es
   * informativo y no está en el resultado. Falta con un server anterior.
   */
  faltantes_conteo?: { total: number; sobrante?: number; sin_costo: number }
  resultado_sucursal: number
  compartidos: { total: number; parte: number; items: EerrCompartidoItem[] }
  ganancia: number
}

export interface EerrAvisoGasto {
  rubro_id: number
  rubro: string
  grupo: string
  compartido: boolean
  sucursal_id: number | null
  sucursal: string | null
  monto_anterior: number
  gastos_anteriores: number[]
}

export interface EerrAvisoPersonal {
  empleado_id: number
  empleado: string
  compartido: boolean
  sucursal_id: number | null
  sucursal: string | null
  monto_anterior: number
}

export interface EstadoResultados {
  meta: {
    sucursal_id: number | null
    sucursal_nombre: string
    sucursales: number[]
    mes: string
    mes_anterior: string
    parcial: boolean
    generado_at: string
  }
  actual: EerrPeriodo
  anterior: EerrPeriodo
  aviso: {
    gastos: EerrAvisoGasto[]
    personal: EerrAvisoPersonal[]
    /** Ni propios ni compartidos en el mes. Falta con un server anterior. */
    sin_gastos?: boolean
    /** Los que tienen sueldo vigente en el mes, y cuántos de ellos no tienen ninguna liquidación de sueldo. */
    empleados?: { con_sueldo: number; sin_liquidar: number }
    /** En la Red, a qué sucursal no se le cargó ningún gasto o ningún sueldo. Vacía si no falta en ninguna o es una sola. */
    sucursales?: Array<{ sucursal_id: number; sucursal: string; sin_gastos: boolean; sin_sueldos: boolean }>
  }
}

/** Qué apertura muestra un renglón al abrirse. */
export type AperturaEerr =
  | { tipo: 'ingresos' }
  | { tipo: 'margen' }
  | { tipo: 'bonificaciones' }
  | { tipo: 'mermas' }
  | { tipo: 'comisiones' }
  | { tipo: 'ingresos_brutos' }
  | { tipo: 'grupo'; grupo: string }
  | { tipo: 'personal' }
  | { tipo: 'aguinaldo_premios' }
  | { tipo: 'compartidos' }

export interface RenglonEerr {
  id: string
  label: string
  /** `subtotal` y `total` van resaltados; `linea` suma o resta; `informativo` se muestra y no suma. */
  nivel: 'linea' | 'subtotal' | 'total' | 'informativo'
  /** Con su signo: lo que resta va negativo. */
  actual: number
  anterior: number
  /** Sobre los ingresos del mismo mes; null si no hubo ingresos (un % sin base no dice nada). */
  pctActual: number | null
  pctAnterior: number | null
  /** actual − anterior. */
  variacion: number
  apertura?: AperturaEerr
  nota?: string
}

/** El rótulo de cada grupo de gastos (`gasto_rubros.grupo`). */
export const GRUPOS_GASTO: Record<string, string> = {
  vehiculos: 'Vehículos',
  inmueble: 'Inmueble',
  impuestos: 'Impuestos',
  administracion: 'Administración',
  bienes_de_uso: 'Bienes de uso',
  otros: 'Otros',
  personal: 'Personal',
}

/** El orden del issue: Personal, Vehículos, Inmueble, Impuestos, Administración y otros. */
const ORDEN_GRUPOS = ['vehiculos', 'inmueble', 'impuestos', 'administracion', 'bienes_de_uso', 'otros']

export function rotuloGrupo(grupo: string): string {
  return GRUPOS_GASTO[grupo] ?? grupo
}

const num = (x: unknown): number => {
  const n = Number(x)
  return Number.isFinite(n) ? n : 0
}

/** % de `parte` sobre los ingresos del mes, o null si no hubo ingresos. */
export function pctDeIngresos(parte: number, ingresos: number): number | null {
  return Number.isFinite(ingresos) && ingresos > 0 ? parte / ingresos : null
}

function totalGrupo(p: EerrPeriodo, grupo: string): number {
  return num(p.gastos.grupos.find(g => g.grupo === grupo)?.total)
}

/** Qué tiene restado un mes. Lo compartido cuenta por su tipo: el sueldo de uno de las dos es sueldo. */
export function loCargado(p: EerrPeriodo): { gastos: boolean; sueldos: boolean } {
  const comparte = (tipo: EerrCompartidoItem['tipo']): boolean =>
    p.compartidos.items.some(i => i.tipo === tipo && num(i.parte) !== 0)
  return {
    gastos: num(p.gastos.total) !== 0 || comparte('gasto'),
    sueldos: num(p.personal.total) !== 0 || comparte('sueldo'),
  }
}

const TODAS = 'todas las sucursales'

/** De qué sucursales falta restar cada cosa: vacío si no falta, `TODAS` si no se cargó en ninguna. */
interface Falta { gastos: string; sueldos: string }

/**
 * En la Red tienen que estar los de cada sucursal, con la misma cuenta que al mirarla sola: con los de una,
 * el total parece más de lo que es (decisiones del dueño, 28/12). La que no vendió en el mes no cuenta.
 */
function loQueFalta(p: EerrPeriodo): Falta {
  const hay = loCargado(p)
  const comparte = (tipo: EerrCompartidoItem['tipo'], id: number): boolean =>
    p.compartidos.items.some(i => i.tipo === tipo && i.reparto.some(r => r.sucursal_id === id && num(r.parte) !== 0))
  const gastosDe = new Set(p.gastos.grupos.flatMap(g => g.rubros.flatMap(r => r.gastos.map(x => x.sucursal_id))))
  const sueldosDe = new Set(p.personal.empleados.map(e => e.sucursal_id))
  const venden = p.ingresos_brutos.sucursales.filter(s => num(s.base) !== 0)
  const sin = (de: Set<number>, tipo: EerrCompartidoItem['tipo']): string =>
    venden.filter(s => !de.has(s.sucursal_id) && !comparte(tipo, s.sucursal_id)).map(s => s.sucursal).join(' y ')
  return {
    gastos: hay.gastos ? sin(gastosDe, 'gasto') : TODAS,
    sueldos: hay.sueldos ? sin(sueldosDe, 'sueldo') : TODAS,
  }
}

/** Le falta a alguna y a otra no: el rótulo solo no alcanza para saber a cuál. */
const faltaEnAlguna = (f: Falta): boolean => [f.gastos, f.sueldos].some(de => de !== '' && de !== TODAS)

function fraseDeLoQueFalta(f: Falta): string {
  if (f.gastos === f.sueldos) return `los gastos y los sueldos de ${f.gastos}`
  return [f.gastos && `los gastos de ${f.gastos}`, f.sueldos && `los sueldos de ${f.sueldos}`].filter(Boolean).join(' y ')
}

/** Cómo se llama el último renglón: «Ganancia» sólo si ya se restaron gastos y sueldos. */
export function rotuloUltimoRenglon(p: EerrPeriodo): string {
  const falta = loQueFalta(p)
  if (!falta.gastos && !falta.sueldos) return 'Ganancia'
  if (!falta.gastos) return 'Antes de sueldos'
  return falta.sueldos ? 'Antes de gastos y sueldos' : 'Antes de gastos'
}

/**
 * El rótulo es el del mes elegido: si la otra columna restó otras cosas, hay que decirlo. En la Red dice
 * además a qué sucursal le falta.
 */
export function notaUltimoRenglon(actual: EerrPeriodo, anterior: EerrPeriodo): string | undefined {
  const falta = loQueFalta(actual)
  const faltaba = loQueFalta(anterior)
  const partes = faltaEnAlguna(falta) ? [`Faltan ${fraseDeLoQueFalta(falta)}.`] : []
  if (falta.gastos !== faltaba.gastos || falta.sueldos !== faltaba.sueldos) {
    const rotulo = rotuloUltimoRenglon(anterior)
    let tiene = `es ${rotulo.toLowerCase()}`
    if (rotulo === 'Ganancia') tiene = 'ya están restados los gastos y sueldos'
    else if (faltaEnAlguna(falta) || faltaEnAlguna(faltaba)) tiene = `faltan ${fraseDeLoQueFalta(faltaba)}`
    partes.push(`En ${rotuloMes(anterior.mes)} ${tiene}: la variación no compara lo mismo.`)
  }
  return partes.join(' ') || undefined
}

function notaConsumoInterno(p: EerrPeriodo): string {
  const n = num(p.consumo_interno?.pedidos)
  const retirado = 'Lo que se retiró con vale blanco, a costo'
  return n > 0 ? `${retirado}: ${n} ${n === 1 ? 'pedido' : 'pedidos'} en el mes.` : `${retirado}.`
}

function notaFaltantesConteo(p: EerrPeriodo): string {
  const n = num(p.faltantes_conteo?.sin_costo)
  const base = 'Lo que faltó al contar el stock, a costo, menos lo que apareció después.'
  return n > 0 ? `${base} ${n} ${n === 1 ? 'producto sin costo no está' : 'productos sin costo no están'} en la cuenta.` : base
}

/**
 * Los renglones del estado de resultados, en el orden del issue. Un renglón que da 0 en los dos
 * meses y no es un subtotal (la venta sin costo, los envíos, un grupo sin gastos) no se muestra.
 */
export function renglonesEstadoResultados(actual: EerrPeriodo, anterior: EerrPeriodo): RenglonEerr[] {
  const ingA = num(actual.ingresos.venta)
  const ingB = num(anterior.ingresos.venta)
  const filas: RenglonEerr[] = []

  const agregar = (
    id: string, label: string, nivel: RenglonEerr['nivel'],
    de: (p: EerrPeriodo) => number,
    extra: { apertura?: AperturaEerr; nota?: string; siempre?: boolean } = {},
  ): void => {
    const a = de(actual) + 0 // sin -0
    const b = de(anterior) + 0
    if ((nivel === 'linea' || nivel === 'informativo') && !extra.siempre && a === 0 && b === 0) return
    filas.push({
      id, label, nivel, actual: a, anterior: b,
      pctActual: pctDeIngresos(a, ingA), pctAnterior: pctDeIngresos(b, ingB),
      variacion: a - b, apertura: extra.apertura, nota: extra.nota,
    })
  }

  // Ingresos
  agregar('venta_bruta', 'Venta de productos', 'linea', p => num(p.ingresos.venta_bruta), { apertura: { tipo: 'ingresos' }, siempre: true })
  agregar('notas_credito', 'Notas de crédito de venta', 'linea', p => -num(p.ingresos.notas_credito), { apertura: { tipo: 'ingresos' } })
  agregar('ingresos', 'Ingresos', 'subtotal', p => num(p.ingresos.venta))

  // Margen bruto
  agregar('sin_costo', 'Venta sin costo cargado', 'linea', p => -num(p.margen_bruto.sin_costo),
    { apertura: { tipo: 'margen' }, nota: 'Queda fuera del margen hasta que el producto tenga costo, como en Reportes Gerenciales.' })
  agregar('cmv', 'Costo de la mercadería vendida', 'linea', p => -num(p.margen_bruto.cmv), { apertura: { tipo: 'margen' }, siempre: true })
  agregar('bonificaciones', 'Bonificaciones (a costo)', 'linea', p => -num(p.margen_bruto.bonificaciones), { apertura: { tipo: 'bonificaciones' } })
  agregar('descuentos_proveedores', 'Descuentos de proveedores', 'linea', p => num(p.margen_bruto.descuentos_proveedores))
  agregar('margen_bruto', 'Margen bruto', 'subtotal', p => num(p.margen_bruto.total))

  // Contribución
  agregar('mermas', 'Mermas', 'linea', p => -num(p.contribucion.mermas), { apertura: { tipo: 'mermas' } })
  agregar('comisiones', 'Comisiones', 'linea', p => -num(p.contribucion.comisiones),
    { apertura: { tipo: 'comisiones' }, nota: 'Según las reglas vigentes, como /comisiones y Reportes Gerenciales.' })
  agregar('contribucion', 'Contribución', 'subtotal', p => num(p.contribucion.total),
    { nota: 'La misma de Reportes Gerenciales.' })

  // Después de la contribución: primero lo que es mercadería
  agregar('iva_compras', 'IVA de las compras (estimado)', 'linea', p => -num(p.iva_compras?.total),
    { nota: 'El que se pagó por la mercadería que salió en el mes: vendida, regalada, rota, consumida o que faltó al contar. Un producto sin compras cargadas suma 0. Una factura cargada después de tomar el pedido no alcanza a esa venta.' })
  agregar('consumo_interno', 'Consumo interno', 'linea', p => -num(p.consumo_interno?.total),
    { nota: notaConsumoInterno(actual) })
  agregar('faltantes_conteo', 'Faltante de los conteos', 'linea', p => -num(p.faltantes_conteo?.total),
    // Con todo lo que faltó sin costo da 0, y hay que saberlo.
    { nota: notaFaltantesConteo(actual), siempre: num(actual.faltantes_conteo?.sin_costo) > 0 })
  agregar('sobrante_conteo', 'Sobrante de los conteos (no suma)', 'informativo', p => num(p.faltantes_conteo?.sobrante),
    { nota: 'Lo que sobró al contar y no había faltado antes, a costo, menos lo que después se corrigió. Se muestra y no cambia el resultado.' })
  agregar('envios', 'Envíos cobrados', 'linea', p => num(p.envios),
    { nota: 'El cargo de envío no es venta: el gerencial lo deja fuera de la contribución.' })
  agregar('ingresos_brutos', 'Ingresos brutos (estimado)', 'linea',
    p => -num(p.ingresos_brutos.total),
    { apertura: { tipo: 'ingresos_brutos' }, nota: 'Alícuota × ingresos, hasta que se carga el pago real del mes (que va en Impuestos).' })

  agregar('personal', 'Personal (sueldos)', 'linea', p => -num(p.personal.total),
    { apertura: { tipo: 'personal' }, nota: 'Sólo el sueldo devengado: la comisión ya está restada arriba.' })
  // No es sueldo: con sólo esto cargado, el último renglón sigue siendo «Antes de sueldos» (loCargado).
  agregar('aguinaldo_premios', 'Aguinaldo y premios', 'linea', p => -num(p.aguinaldo_premios?.total),
    { apertura: { tipo: 'aguinaldo_premios' }, nota: 'Enteros en el mes de su fecha, aparte del sueldo.' })
  const grupos = new Set<string>([
    ...actual.gastos.grupos.map(g => g.grupo),
    ...anterior.gastos.grupos.map(g => g.grupo),
  ])
  const ordenados = [
    ...ORDEN_GRUPOS.filter(g => grupos.has(g)),
    ...[...grupos].filter(g => !ORDEN_GRUPOS.includes(g)).sort(),
  ]
  for (const g of ordenados) {
    agregar(`grupo:${g}`, rotuloGrupo(g), 'linea', p => -totalGrupo(p, g), { apertura: { tipo: 'grupo', grupo: g } })
  }
  agregar('resultado_sucursal', 'Resultado de la sucursal', 'subtotal', p => num(p.resultado_sucursal))

  agregar('compartidos', 'Gastos compartidos (su parte)', 'linea', p => -num(p.compartidos.parte),
    { apertura: { tipo: 'compartidos' }, nota: 'Con el porcentaje guardado al cargar el gasto, o el de la ficha del empleado. No cambia con las ventas.' })
  agregar('ganancia', rotuloUltimoRenglon(actual), 'total', p => num(p.ganancia), { nota: notaUltimoRenglon(actual, anterior) })

  return filas
}

/**
 * Lo que la tabla tiene que cerrar: cada subtotal es la suma de las líneas desde el anterior. Si
 * no cierra (un server distinto de este front), se avisa en vez de mostrar números que no suman.
 */
export function renglonesQueNoCierran(filas: RenglonEerr[], mes: 'actual' | 'anterior'): string[] {
  const malos: string[] = []
  let acumulado = 0
  for (const f of filas) {
    if (f.nivel === 'informativo') continue
    if (f.nivel === 'linea') {
      acumulado += f[mes]
    } else {
      // El primer subtotal (Ingresos) es la suma de sus líneas; los siguientes arrastran el anterior.
      if (Math.abs(acumulado - f[mes]) > 0.005) malos.push(f.label)
      acumulado = f[mes]
    }
  }
  return malos
}

/** El server ya resta el IVA de compras y gastos y el consumo interno. */
export function restaIvaYConsumo(datos: EstadoResultados): boolean {
  return datos.actual.iva_compras !== undefined
}

/**
 * Lo que falta cargar en el mes, de lo más importante a lo menos. `faltantes` va en «Antes de confiar
 * en el número»; `enCurso`, en la línea que dice que el mes no terminó: los sueldos se liquidan al
 * cerrar, así que ahí no son una alarma. En la Red dice a qué sucursal le falta: el total no lo deja
 * ver. Con un server anterior, que no manda los campos, no dice nada.
 */
export function avisosDeCarga(datos: EstadoResultados): { faltantes: string[]; enCurso: string | null } {
  const { aviso, meta, actual } = datos
  const mes = rotuloMes(meta.mes)
  const sucursales = aviso.sucursales ?? []
  const gastos = aviso.sin_gastos
    ? [`Ningún gasto cargado en ${mes}.`]
    : sucursales.filter(s => s.sin_gastos).map(s => `${s.sucursal}: ningún gasto cargado en ${mes}.`)
  if (!aviso.empleados) return { faltantes: gastos, enCurso: null }

  const { con_sueldo: total, sin_liquidar: faltan } = aviso.empleados
  const sueldos: string[] = []
  if (total === 0 && !loCargado(actual).sueldos) {
    sueldos.push(`No hay empleados cargados con sueldo en ${mes}.`)
  } else {
    if (faltan > 0) {
      sueldos.push(meta.parcial
        ? `Los sueldos de ${mes.split(' ')[0]} entran cuando los liquides: ${faltan === 1 ? 'falta' : 'faltan'} ${faltan} de ${total} empleados.`
        : `${faltan} ${faltan === 1 ? 'empleado' : 'empleados'} con sueldo sin liquidar en ${mes}.`)
    }
    sueldos.push(...sucursales.filter(s => s.sin_sueldos).map(s => `${s.sucursal}: no hay empleados cargados con sueldo en ${mes}.`))
  }
  return meta.parcial
    ? { faltantes: gastos, enCurso: sueldos.join(' ') || null }
    : { faltantes: [...gastos, ...sueldos], enCurso: null }
}

/** Cuántas cosas del mes anterior no están en éste (la lista del aviso «Antes de confiar en el número»). */
export function cantidadAviso(aviso: EstadoResultados['aviso'] | undefined | null): number {
  return (aviso?.gastos.length ?? 0) + (aviso?.personal.length ?? 0)
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** «diciembre 2026» para un 'YYYY-MM-DD'. */
export function rotuloMes(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number)
  if (!y || !m || m < 1 || m > 12) return ymd
  return `${MESES[m - 1]} ${y}`
}

/** El primer día del mes de `ymd` ('YYYY-MM-01'). */
export function primerDiaDelMes(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`
}

/** Los `n` meses para elegir, del de `hoy` (el día argentino, 'YYYY-MM-DD') hacia atrás. */
export function mesesParaElegir(hoy: string, n = 13): string[] {
  const [y0, m0] = hoy.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const total = y0 * 12 + (m0 - 1) - i
    const y = Math.floor(total / 12)
    const m = (total % 12) + 1
    out.push(`${y}-${String(m).padStart(2, '0')}-01`)
  }
  return out
}

/** La alícuota de ingresos brutos que se tipea en /configuracion: de 0 a 100, o el motivo del rojo. */
export function errorDeAlicuotaIibb(alicuota: number | null): string | null {
  if (alicuota === null || !Number.isFinite(alicuota)) return 'Escribí la alícuota (0 si no se estima)'
  if (alicuota < 0) return 'No puede ser negativa'
  if (alicuota > 100) return 'No puede pasar de 100 %'
  return null
}
