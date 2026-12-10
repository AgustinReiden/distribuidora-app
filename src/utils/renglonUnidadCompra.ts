/**
 * El renglón de una compra en la unidad de la factura (#1775, paquete 3).
 *
 * La cuenta es la del espejo (`convertirRenglonFactura`, `unidadCompra.ts`): «F de la factura son
 * S de stock». Acá vive lo que el formulario necesita alrededor de esa cuenta:
 *
 * - de dónde sale la razón de un renglón nuevo: la equivalencia del proveedor para ese producto
 *   (si es una sola), si no la del producto, si no 1:1 (D2 del diseño). Una equivalencia «sin dato»
 *   no opina; una que dice 1:1 (#1786) sí, y pisa la ficha;
 * - cómo se lee un renglón del formulario: con razón, lo tipeado es el PAPEL (`cantidadFactura` y
 *   `precioFactura`), y `cantidad` y `costoUnitario` son los de stock, derivados con el espejo. Así
 *   el motor, los cargos, los vencimientos y el promedio siguen leyendo lo mismo de siempre;
 * - lo que no da entero (decisión 1 del dueño): va en rojo con su motivo y no se guarda. Nunca se
 *   redondea; se parte el renglón a mano;
 * - lo que viaja a la RPC: el papel y la clave `unidades_factura` en TODO renglón (null en un 1:1),
 *   que es lo que la edición (mig 590) mira para saber que el front es nuevo.
 */
import { convertirRenglonFactura, type ConversionRenglon } from './unidadCompra'
import { redondearSQL } from './calculations'

/** «unidadesFactura de la factura son unidadesStock de stock». null en el renglón = 1:1. */
export interface RazonCompra {
  unidadesFactura: number;
  unidadesStock: number;
  /** El rótulo de la unidad de la factura («caja», «unidad»). */
  etiqueta: string | null;
}

export const MAX_RAZON = 9999
export const MAX_ETIQUETA = 30

const esEnteroRazon = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_RAZON

/** La razón, o null si es 1:1 (F = S) o no son dos enteros entre 1 y 9.999. */
export function crearRazon(
  f: number | string | null | undefined,
  s: number | string | null | undefined,
  etiqueta?: string | null,
): RazonCompra | null {
  const nf = f === null || f === undefined || f === '' ? NaN : Number(f)
  const ns = s === null || s === undefined || s === '' ? NaN : Number(s)
  if (!esEnteroRazon(nf) || !esEnteroRazon(ns) || nf === ns) return null
  const et = (etiqueta ?? '').trim()
  return { unidadesFactura: nf, unidadesStock: ns, etiqueta: et ? et.slice(0, MAX_ETIQUETA) : null }
}

/** La misma cuenta (el rótulo no cuenta: no cambia la plata ni el stock). */
export function mismaRazon(a: RazonCompra | null | undefined, b: RazonCompra | null | undefined): boolean {
  if (!a || !b) return !a && !b
  return a.unidadesFactura === b.unidadesFactura && a.unidadesStock === b.unidadesStock
}

/** La razón por defecto del producto (mig 591), o null. */
export function razonDeProducto(p: {
  compra_unidades_factura?: number | null;
  compra_unidades_stock?: number | null;
  compra_etiqueta?: string | null;
} | null | undefined): RazonCompra | null {
  if (!p) return null
  return crearRazon(p.compra_unidades_factura, p.compra_unidades_stock, p.compra_etiqueta)
}

/** Lo mínimo de una equivalencia del proveedor que mira la razón por defecto. */
export interface EquivalenciaConRazon {
  productoId: string;
  /** La razón, o null: 1:1 si `unoAUno`, si no «sin dato». */
  razon: RazonCompra | null;
  /**
   * #1786: el proveedor lo factura 1:1 (en la base, 1 y 1). Sin la marca, una razón null es «sin
   * dato» (NULL en la base: lo que aprende el escaneo sin que nadie confirme la razón), que no opina.
   */
  unoAUno?: boolean;
}

/**
 * Una equivalencia guardada (`unidades_factura`, `unidades_stock`, `etiqueta`) leída: 1 y 1 (o k y k)
 * es 1:1 dicho; null las dos, o lo que no son dos enteros válidos, «sin dato» (#1786).
 */
export function razonDeEquivalencia(
  f: number | string | null | undefined,
  s: number | string | null | undefined,
  etiqueta?: string | null,
): Pick<EquivalenciaConRazon, 'razon' | 'unoAUno'> {
  const nf = f === null || f === undefined || f === '' ? NaN : Number(f)
  const ns = s === null || s === undefined || s === '' ? NaN : Number(s)
  if (esEnteroRazon(nf) && esEnteroRazon(ns) && nf === ns) return { razon: null, unoAUno: true }
  return { razon: crearRazon(f, s, etiqueta) }
}

/**
 * Lo que se le manda al server para guardar la razón de una equivalencia que alguien dijo: la razón,
 * o 1 y 1 para 1:1 (null las dos es «sin dato» en la base, #1786).
 */
export function razonParaEquivalencia(r: RazonCompra | null): {
  unidades_factura: number;
  unidades_stock: number;
  etiqueta: string | null;
} {
  return r
    ? { unidades_factura: r.unidadesFactura, unidades_stock: r.unidadesStock, etiqueta: r.etiqueta }
    : { unidades_factura: 1, unidades_stock: 1, etiqueta: null }
}

/**
 * Las razones distintas con que el proveedor factura ese producto; null es 1:1 dicho (#1786). Una
 * equivalencia «sin dato» no cuenta (H1 de la revisión de #1775): si opinara 1:1, la segunda
 * factura entraba 1:1 sobre una ficha de 1 caja = 12 u.
 */
export function razonesDelProveedor(
  equivalencias: readonly EquivalenciaConRazon[] | null | undefined,
  productoId: string | number,
): Array<RazonCompra | null> {
  const salida: Array<RazonCompra | null> = []
  for (const e of equivalencias ?? []) {
    if (String(e.productoId) !== String(productoId)) continue
    const opina = e.razon ?? (e.unoAUno ? null : undefined)
    if (opina === undefined) continue
    if (!salida.some(r => mismaRazon(r, opina))) salida.push(opina)
  }
  return salida
}

export type OrigenRazon = 'proveedor' | 'producto' | 'ninguna'

/**
 * La razón con que nace un renglón cargado a mano (D2): la equivalencia del proveedor para ese
 * producto, si es una sola (1:1 dicho también, #1786: un proveedor que factura por unidad pisa la
 * ficha de 1 caja = 12 u); si el proveedor tiene más de una, la del producto (el renglón ofrece
 * las otras para elegir); si no hay ninguna, 1:1. Las «sin dato» no cuentan.
 */
export function razonPorDefecto(
  equivalencias: readonly EquivalenciaConRazon[] | null | undefined,
  producto: Parameters<typeof razonDeProducto>[0] & { id: string | number },
): { razon: RazonCompra | null; origen: OrigenRazon } {
  const delProveedor = razonesDelProveedor(equivalencias, producto.id)
  if (delProveedor.length === 1) return { razon: delProveedor[0], origen: 'proveedor' }
  const delProducto = razonDeProducto(producto)
  return { razon: delProducto, origen: delProducto ? 'producto' : 'ninguna' }
}

function mcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b]
  return a
}

/** De a cuánto tiene que ir la cantidad de la factura para dar unidades enteras de stock. */
export function multiploFactura(r: RazonCompra | null | undefined): number {
  if (!r) return 1
  return r.unidadesFactura / mcd(r.unidadesFactura, r.unidadesStock)
}

/** El plural de un rótulo («caja» → «cajas», «unidad» → «unidades»). */
export function plural(etiqueta: string): string {
  if (/[aeiouáéó]$/i.test(etiqueta)) return `${etiqueta}s`
  if (/[kt]$/i.test(etiqueta)) return `${etiqueta}s`
  if (/z$/i.test(etiqueta)) return `${etiqueta.slice(0, -1)}ces`
  return `${etiqueta}es`
}

const num = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 4 })

/** «3 cajas», «1 caja»; sin rótulo, «3 de la factura». */
export function cantidadConRotulo(n: number, r: RazonCompra | null | undefined): string {
  const et = r?.etiqueta
  if (!et) return `${num(n)} de la factura`
  return `${num(n)} ${n === 1 ? et : plural(et)}`
}

/** «1 caja = 12 u de stock», «12 unidades = 1 u de stock». 1:1 → «1:1». */
export function textoRazon(r: RazonCompra | null | undefined): string {
  if (!r) return '1:1'
  return `${cantidadConRotulo(r.unidadesFactura, r)} = ${num(r.unidadesStock)} u de stock`
}

// =============================================================================
// El renglón del formulario
// =============================================================================

/** Lo que este módulo lee y escribe de un renglón de compra del formulario. */
export interface RenglonConPapel {
  cantidad: number;
  costoUnitario: number;
  bonificacion?: number;
  /** La unidad de la factura. Ausente o null: el renglón es 1:1 y se tipea en `cantidad`/`costoUnitario`. */
  razon?: RazonCompra | null;
  /** Con razón: lo que dice el papel. */
  cantidadFactura?: number;
  precioFactura?: number;
}

export function tieneRazon(r: RenglonConPapel): r is RenglonConPapel & { razon: RazonCompra; cantidadFactura: number; precioFactura: number } {
  return !!r.razon
}

/** La conversión del renglón con el espejo, o null si es 1:1. */
export function conversionDelRenglon(r: RenglonConPapel): ConversionRenglon | null {
  if (!tieneRazon(r)) return null
  return convertirRenglonFactura({
    cantidadFactura: r.cantidadFactura,
    precioFactura: r.precioFactura,
    unidadesFactura: r.razon.unidadesFactura,
    unidadesStock: r.razon.unidadesStock,
  })
}

/**
 * Por qué el renglón no se puede guardar en su unidad, o null. Con el dato: «13 unidades no dan
 * unidades enteras de stock (cada 12 unidades son 1 u de stock). Con 12 da 1: partí el renglón y
 * cargá 1 aparte, en su producto suelto».
 */
export function motivoConversion(r: RenglonConPapel): string | null {
  const conv = conversionDelRenglon(r)
  if (!conv || conv.ok || !tieneRazon(r)) return null
  if (conv.motivo === 'costo_cero') {
    return `Cada unidad de stock cuesta menos de $ 0,0001 (${textoRazon(r.razon)}). Cargalo en la unidad de la factura o, si viene sin cargo, con bonificación del 100 %`
  }
  const cf = r.cantidadFactura
  if (!(Number.isInteger(cf) && cf >= 1)) return 'Poné una cantidad entera de la factura'
  const m = multiploFactura(r.razon)
  const entero = cf - (cf % m)
  const resto = cf - entero
  const base = `${cantidadConRotulo(cf, r.razon)} no dan unidades enteras de stock (${textoRazon(r.razon)})`
  if (entero === 0) return `${base}. Va de a ${num(m)}: cargalo en su producto suelto`
  const stock = (entero * r.razon.unidadesStock) / r.razon.unidadesFactura
  return `${base}. Con ${num(entero)} da ${num(stock)} u: partí el renglón y cargá ${cantidadConRotulo(resto, r.razon)} aparte, en su producto suelto`
}

/**
 * El renglón con la cantidad y el costo de stock que da su papel. Si no da entero, la cantidad
 * queda con la fracción (lo dice `motivoConversion` y no se guarda) y el costo, sin redondear al
 * centavo: los totales de la pantalla siguen diciendo la plata del papel.
 */
export function aplicarPapel<T extends RenglonConPapel>(r: T): T {
  if (!tieneRazon(r)) return r
  const conv = conversionDelRenglon(r)
  if (conv?.ok) return { ...r, cantidad: conv.cantidad, costoUnitario: conv.costoUnitario }
  const { unidadesFactura: f, unidadesStock: s } = r.razon
  const cf = Number.isFinite(r.cantidadFactura) ? r.cantidadFactura : 0
  const pf = Number.isFinite(r.precioFactura) ? r.precioFactura : 0
  return { ...r, cantidad: (cf * s) / f, costoUnitario: redondearSQL((pf * f) / s, 6) }
}

/**
 * El renglón con otra razón (el selector del renglón, la equivalencia elegida). Los números que se
 * ven son los del papel y se quedan: de 1:1 a 1:12, los 2 tipeados pasan a ser 2 cajas, y su
 * precio, el de la caja. De vuelta a 1:1, el papel vuelve a ser la cantidad y el costo (al centavo,
 * FRG-1).
 */
export function conRazon<T extends RenglonConPapel>(r: T, razon: RazonCompra | null): T {
  const cantidadPapel = tieneRazon(r) ? r.cantidadFactura : r.cantidad
  const precioPapel = tieneRazon(r) ? r.precioFactura : r.costoUnitario
  if (!razon) {
    const { razon: _r, cantidadFactura: _c, precioFactura: _p, ...resto } = r
    return { ...resto, cantidad: cantidadPapel, costoUnitario: redondearSQL(precioPapel || 0, 2) } as T
  }
  return aplicarPapel({ ...r, razon, cantidadFactura: cantidadPapel, precioFactura: redondearSQL(precioPapel || 0, 4) })
}

/**
 * El precio de la factura que corresponde a un costo por unidad de stock (la precarga del costo
 * de la ficha): costo × S / F, a 4 decimales como lo guarda `precio_factura`.
 */
export function precioFacturaDesdeCostoStock(costoStock: number, razon: RazonCompra): number {
  return redondearSQL(((costoStock || 0) * razon.unidadesStock) / razon.unidadesFactura, 4)
}

/**
 * La plata del renglón, como la mide el server: con razón, la cantidad de la factura por su precio
 * (STK-9 sobre el papel); 1:1, la cantidad por el costo. Con la bonificación.
 */
export function montoRenglon(r: RenglonConPapel): number {
  const bonif = 1 - (r.bonificacion || 0) / 100
  if (tieneRazon(r)) return (r.cantidadFactura || 0) * (r.precioFactura || 0) * bonif
  return (r.cantidad || 0) * (r.costoUnitario || 0) * bonif
}

/** Lo que el renglón le agrega a `p_items`: el papel, y la clave `unidades_factura` siempre. */
export interface PapelRPC {
  cantidad_factura: number | null;
  precio_factura: number | null;
  unidades_factura: number | null;
  unidades_stock: number | null;
  etiqueta_factura: string | null;
}

export function papelParaRPC(r: Pick<RenglonConPapel, 'razon' | 'cantidadFactura' | 'precioFactura'>): PapelRPC {
  if (!r.razon || r.cantidadFactura === undefined || r.precioFactura === undefined) {
    return { cantidad_factura: null, precio_factura: null, unidades_factura: null, unidades_stock: null, etiqueta_factura: null }
  }
  return {
    cantidad_factura: r.cantidadFactura,
    // number y no string: el server mira jsonb_typeof = 'number' para tratarlo como convertido.
    precio_factura: redondearSQL(r.precioFactura || 0, 4),
    unidades_factura: r.razon.unidadesFactura,
    unidades_stock: r.razon.unidadesStock,
    etiqueta_factura: r.razon.etiqueta,
  }
}

/** Los campos del formulario desde una fila guardada de `compra_items` (null las cinco = 1:1). */
export function papelDesdeFila(fila: {
  cantidad_factura?: number | string | null;
  precio_factura?: number | string | null;
  unidades_factura?: number | string | null;
  unidades_stock?: number | string | null;
  etiqueta_factura?: string | null;
}): Pick<RenglonConPapel, 'razon' | 'cantidadFactura' | 'precioFactura'> {
  const razon = crearRazon(
    fila.unidades_factura == null ? null : Number(fila.unidades_factura),
    fila.unidades_stock == null ? null : Number(fila.unidades_stock),
    fila.etiqueta_factura,
  )
  if (!razon || fila.cantidad_factura == null || fila.precio_factura == null) return {}
  const cf = Number(fila.cantidad_factura)
  const pf = Number(fila.precio_factura)
  if (!Number.isFinite(cf) || !Number.isFinite(pf)) return {}
  return { razon, cantidadFactura: cf, precioFactura: pf }
}

/** D3 (#1775): lo que un renglón convertido puede diferir del papel sin aviso. */
export const TOLERANCIA_RENGLON_CONVERTIDO = 0.5

/**
 * La tolerancia del «Control contra factura»: la de siempre (± $ 1, redondeo) más $ 0,50 por cada
 * renglón convertido, que es lo que el proveedor puede haber redondeado al imprimir el precio.
 */
export function toleranciaControl(items: readonly RenglonConPapel[], base = 1): number {
  return base + items.filter(tieneRazon).length * TOLERANCIA_RENGLON_CONVERTIDO
}
