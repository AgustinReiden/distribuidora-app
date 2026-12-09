/**
 * Totales de una nota de crédito de compra.
 *
 * Vive fuera del modal por dos razones: es lógica pura y testeable, y
 * exportarla desde el componente rompe el fast refresh.
 */
import type { CondicionIva } from './calculations';

const num = (x: unknown): number => {
  const v = Number(x);
  return Number.isFinite(v) ? v : 0;
};

const redondear = (x: number): number => Math.round(x * 100) / 100;

/** Línea de la factura original, con lo mínimo para liquidar el IVA de la NC. */
export interface LineaCompraNC {
  /**
   * `compra_items.id`. Es la clave de la línea, y NO `producto_id`: la misma
   * factura puede traer el mismo producto en dos renglones (el import de Excel y
   * el escaneo los apilaban), y con el producto como clave las dos filas leían la
   * misma cantidad — la nota acreditaba el doble, con su IVA al doble, y guardaba
   * dos items.
   */
  id: string;
  producto_id: string;
  cantidad: number;
  costo_unitario: number;
  /** `compra_items.bonificacion`, en %. Sin dato es 0, como en la base. */
  bonificacion?: number | string | null;
  /** Snapshots fiscales de la línea original (mig 113/177) */
  porcentaje_iva?: number | null;
  condicion_iva?: CondicionIva | null;
  /** mig 590 (#1775): la razón del renglón, «unidades_factura de la factura son unidades_stock de stock». NULL = 1:1. */
  unidades_factura?: number | null;
  unidades_stock?: number | null;
  /** mig 590: el rótulo de la unidad del papel («caja»). */
  etiqueta_factura?: string | null;
}

/** La razón de un renglón convertido: la nota se carga en la medida de la factura (#1775, D4). */
export interface RazonRenglonNC {
  unidadesFactura: number;
  unidadesStock: number;
  etiqueta: string;
}

/**
 * La razón del renglón, o `null` si es 1:1 (sin papel, o con las dos iguales). Se lee de la fila de
 * la compra, no del producto de hoy: es la que usa `registrar_nota_credito`.
 */
export function razonDeRenglon(item: LineaCompraNC): RazonRenglonNC | null {
  const f = Number(item.unidades_factura);
  const st = Number(item.unidades_stock);
  if (!Number.isInteger(f) || !Number.isInteger(st) || f < 1 || st < 1 || f === st) return null;
  return { unidadesFactura: f, unidadesStock: st, etiqueta: (item.etiqueta_factura ?? '').trim() };
}

const mcd = (a: number, b: number): number => (b === 0 ? a : mcd(b, a % b));

/** Cuántas unidades de la factura dan unidades enteras de stock: F / mcd(F, S). */
export function multiploFactura(r: RazonRenglonNC): number {
  return r.unidadesFactura / mcd(r.unidadesFactura, r.unidadesStock);
}

/** La cantidad de la factura pasada a stock, o `null` si no da entera (nunca se redondea). */
export function facturaAStock(cantidadFactura: number, r: RazonRenglonNC): number | null {
  const x = cantidadFactura * r.unidadesStock;
  return Number.isInteger(cantidadFactura) && x % r.unidadesFactura === 0 ? x / r.unidadesFactura : null;
}

/** Lo más que se puede cargar en la medida de la factura con `stockRestante` unidades de stock: entero y de unidades enteras. */
export function maxEnFactura(stockRestante: number, r: RazonRenglonNC): number {
  const g = mcd(r.unidadesFactura, r.unidadesStock);
  const k = Math.floor(Math.max(stockRestante, 0) / (r.unidadesStock / g));
  return k * (r.unidadesFactura / g);
}

/** «caja» → «cajas»; lo que ya termina en s queda igual. */
export function pluralEtiqueta(etiqueta: string): string {
  return /s$/i.test(etiqueta) ? etiqueta : `${etiqueta}s`;
}

/** El rótulo de una cantidad de la factura: «2 cajas», «1 caja», «5 u. de factura» sin rótulo. */
export function rotuloFactura(n: number, etiqueta: string): string {
  if (!etiqueta) return `${n} u. de factura`;
  return `${n} ${n === 1 ? etiqueta : pluralEtiqueta(etiqueta)}`;
}

/** «2 cajas = 24 u», o «5 u (no dan cajas enteras)» si el stock no da en la medida de la factura. */
export function textoEnMedidaFactura(stock: number, r: RazonRenglonNC): string {
  const x = stock * r.unidadesFactura;
  if (x % r.unidadesStock !== 0) return `${stock} u (no dan ${r.etiqueta ? pluralEtiqueta(r.etiqueta) : 'unidades de factura'} enteras)`;
  return `${rotuloFactura(x / r.unidadesStock, r.etiqueta)} = ${stock} u`;
}

/**
 * La razón con la que la compra trajo un producto, si TODOS sus renglones la comparten; `null` si
 * alguno es 1:1 o vienen en medidas distintas: un lote no dice de qué renglón salió. La usa la
 * devolución desde un lote (#1775, decisión 4), que sigue en unidades de stock y sólo la muestra.
 */
export function razonComunDeRenglones(
  renglones: ReadonlyArray<Pick<LineaCompraNC, 'unidades_factura' | 'unidades_stock' | 'etiqueta_factura'>>,
): RazonRenglonNC | null {
  const razones = renglones.map(r => razonDeRenglon(r as LineaCompraNC));
  const primera = razones[0];
  if (!primera) return null;
  const igual = (r: RazonRenglonNC | null): boolean =>
    r !== null && r.unidadesFactura === primera.unidadesFactura
    && r.unidadesStock === primera.unidadesStock && r.etiqueta === primera.etiqueta;
  return razones.every(igual) ? primera : null;
}

export interface TotalesNotaCredito {
  subtotal: number;
  iva: number;
  total: number;
  /**
   * Una entrada por PRODUCTO (#1471): la base acredita cada producto al costo
   * neto promedio de sus renglones y guarda un item por producto. Las cantidades
   * se cargan por línea —el tope es por línea en la pantalla— y acá se suman.
   */
  itemsConCantidad: Array<{
    productoId: string;
    cantidad: number;
    costoUnitario: number;
    subtotal: number;
    /** #1775 (D4): sólo en un renglón en la medida de la factura. */
    compraItemId?: string;
    cantidadFactura?: number;
  }>;
}

/** A cuánto se acredita una unidad del producto, y con qué alícuota. */
export interface CostoAcreditable {
  /** Costo neto promedio: Σ cantidad·costo·(1 − bonif/100) / Σ cantidad. */
  costo: number;
  /** Alícuota de IVA ponderada por el neto de cada renglón, en %. */
  tasaIva: number;
}

/**
 * El costo al que se acredita cada producto de la factura (#1471, decisión del
 * dueño del 05/11). Es el NETO de la bonificación —un regalo al 100 % no se
 * acredita— y es el PROMEDIO de los renglones del producto: la base no sabe de
 * qué renglón sale cada unidad devuelta, y el promedio nunca acredita más de lo
 * que se pagó, aunque haya varias notas. Espejo de `registrar_nota_credito` y
 * `registrar_nota_credito_lote`: la base lo recalcula y rechaza lo que no cierra.
 */
export function costosAcreditablesPorProducto(items: LineaCompraNC[]): Record<string, CostoAcreditable> {
  const acum: Record<string, { cantidad: number; neto: number; baseIva: number }> = {};
  for (const item of items) {
    const cantidad = num(item.cantidad);
    const neto = cantidad * num(item.costo_unitario) * (1 - num(item.bonificacion) / 100);
    const tasa = (item.condicion_iva ?? 'gravado') === 'gravado' ? (item.porcentaje_iva ?? 21) : 0;
    const a = acum[item.producto_id] ?? (acum[item.producto_id] = { cantidad: 0, neto: 0, baseIva: 0 });
    a.cantidad += cantidad;
    a.neto += neto;
    a.baseIva += neto * num(tasa);
  }
  const out: Record<string, CostoAcreditable> = {};
  for (const [productoId, a] of Object.entries(acum)) {
    out[productoId] = {
      costo: a.cantidad > 0 ? a.neto / a.cantidad : 0,
      tasaIva: a.neto !== 0 ? a.baseIva / a.neto : 0,
    };
  }
  return out;
}

/**
 * Subtotal, IVA y total de una devolución.
 *
 * El IVA sale de la alícuota que tenía CADA línea en la factura original, no de
 * un 21% fijo (como hasta la mig 177): contra una factura mixta, acreditar 21%
 * sobre una línea exenta inventa crédito fiscal que el proveedor nunca facturó.
 *
 * Por producto, con la misma cuenta y el mismo redondeo que la base (#1471):
 *   importe = round(devuelto · Σneto / Σcantidad, 2)
 *   IVA     = round(importe · alícuota ponderada / 100, 2)
 *
 * @param cantidades - `compra_items.id` → unidades a acreditar de ESA línea.
 */
export function calcularTotalesNotaCredito(
  items: LineaCompraNC[],
  cantidades: Record<string, number>,
): TotalesNotaCredito {
  // `cantidades` va en la medida de cada línea: la de la factura en un renglón convertido (#1775,
  // D4) y la de stock en uno 1:1. Acá se pasa todo a stock; lo que no da entero cuenta 0 (el campo
  // lo marca en rojo y la nota no se guarda).
  const stockDe = (item: LineaCompraNC): number => {
    const cant = cantidades[item.id] || 0;
    if (cant <= 0) return 0;
    const r = razonDeRenglon(item);
    return r ? (facturaAStock(cant, r) ?? 0) : cant;
  };
  const devuelto: Record<string, number> = {};
  const orden: string[] = [];
  for (const item of items) {
    const cant = stockDe(item);
    if (cant <= 0) continue;
    if (!(item.producto_id in devuelto)) {
      devuelto[item.producto_id] = 0;
      orden.push(item.producto_id);
    }
    devuelto[item.producto_id] += cant;
  }

  const comprado: Record<string, { cantidad: number; neto: number }> = {};
  for (const item of items) {
    const cantidad = num(item.cantidad);
    const c = comprado[item.producto_id] ?? (comprado[item.producto_id] = { cantidad: 0, neto: 0 });
    c.cantidad += cantidad;
    c.neto += cantidad * num(item.costo_unitario) * (1 - num(item.bonificacion) / 100);
  }
  const costos = costosAcreditablesPorProducto(items);

  let subtotal = 0;
  let iva = 0;
  const itemsConCantidad: TotalesNotaCredito['itemsConCantidad'] = [];
  for (const productoId of orden) {
    const cant = devuelto[productoId];
    const c = comprado[productoId];
    const itemSub = c.cantidad > 0 ? redondear((cant * c.neto) / c.cantidad) : 0;
    subtotal += itemSub;
    iva += redondear((itemSub * costos[productoId].tasaIva) / 100);
    const lineas = items.filter(i => i.producto_id === productoId && stockDe(i) > 0);
    if (!lineas.some(i => razonDeRenglon(i))) {
      itemsConCantidad.push({
        productoId,
        cantidad: cant,
        costoUnitario: costos[productoId].costo,
        subtotal: itemSub,
      });
      continue;
    }
    // Con un renglón convertido, un item por línea: el server convierte con la razón de cada
    // renglón. El subtotal del producto se reparte por unidades, y la última se lleva el resto
    // para que la suma sea la del producto.
    let repartido = 0;
    lineas.forEach((linea, i) => {
      const stock = stockDe(linea);
      const parte = i === lineas.length - 1 ? redondear(itemSub - repartido) : redondear((itemSub * stock) / cant);
      repartido = redondear(repartido + parte);
      itemsConCantidad.push({
        productoId,
        cantidad: stock,
        costoUnitario: costos[productoId].costo,
        subtotal: parte,
        ...(razonDeRenglon(linea) ? { compraItemId: linea.id, cantidadFactura: cantidades[linea.id] } : {}),
      });
    });
  }

  subtotal = redondear(subtotal);
  iva = redondear(iva);
  return { subtotal, iva, total: redondear(subtotal + iva), itemsConCantidad };
}

/**
 * Cuánto queda por acreditar en CADA línea (en unidades de stock) y cuánto de lo ya acreditado le
 * toca a cada una. Lo acreditado viene por producto y se baja a las líneas: primero lo que una
 * nota dice de ese renglón (`compra_item_id`, #1775), y lo demás se consume en el orden de la
 * factura. Así la suma de los máximos sigue siendo lo comprado menos lo acreditado.
 */
export function repartirAcreditadoPorLinea(
  items: ReadonlyArray<{ id: string; producto_id: string; cantidad: number }>,
  notas: ReadonlyArray<{ anulada?: boolean | null; items?: ReadonlyArray<{ producto_id: unknown; cantidad: unknown; compra_item_id?: unknown }> | null }>,
): { max: Record<string, number>; ya: Record<string, number> } {
  const porProducto: Record<string, number> = {};
  const porRenglon: Record<string, number> = {};
  const idsDeLaCompra = new Set(items.map(i => String(i.id)));
  for (const nota of notasVigentes(notas)) {
    for (const it of nota.items || []) {
      const cant = num(it.cantidad);
      const pid = String(it.producto_id);
      porProducto[pid] = (porProducto[pid] || 0) + cant;
      const ci = it.compra_item_id == null ? null : String(it.compra_item_id);
      if (ci !== null && idsDeLaCompra.has(ci)) porRenglon[ci] = (porRenglon[ci] || 0) + cant;
    }
  }
  const pendiente: Record<string, number> = { ...porProducto };
  const max: Record<string, number> = {};
  const ya: Record<string, number> = {};
  // 1) lo que una nota dice de ese renglón
  for (const item of items) {
    const propio = Math.min(porRenglon[item.id] || 0, item.cantidad);
    pendiente[item.producto_id] = (pendiente[item.producto_id] || 0) - propio;
    ya[item.id] = propio;
  }
  // 2) lo que no dice (notas por producto) llena las líneas en orden
  for (const item of items) {
    const consumido = Math.max(0, Math.min(pendiente[item.producto_id] || 0, item.cantidad - ya[item.id]));
    pendiente[item.producto_id] = (pendiente[item.producto_id] || 0) - consumido;
    ya[item.id] += consumido;
    max[item.id] = item.cantidad - ya[item.id];
  }
  return { max, ya };
}

// ---------------------------------------------------------------------------
// Impuesto interno de la nota (mig 280, #867)
// ---------------------------------------------------------------------------

/** Lo mínimo de la compra para repartir su II entre lo devuelto. */
export interface CompraParaIINC {
  /** `compras.impuestos_internos`: lo que la factura liquidó de II. */
  impuestos_internos?: number | string | null;
  items: Array<{
    producto_id: string | number;
    cantidad: number | string;
    /** `compra_items.subtotal`: neto bonificado de la línea. */
    subtotal?: number | string | null;
    /** `compra_items.impuestos_internos`: TASA efectiva de la línea, en %. */
    impuestos_internos?: number | string | null;
  }>;
}

/**
 * II que acredita una devolución. Espejo de `ii_nota_credito_compra` (mig 280):
 * lo que se guarda lo calcula la base; esto es sólo la vista previa del modal.
 *
 * No multiplica la tasa por su cuenta: reparte la CABECERA de la compra en
 * proporción al II teórico (neto × tasa) de lo devuelto. Así se respeta el
 * factor del motor (cabecera ÷ Σ teórico, por el II declarado o el redondeo de
 * cada renglón), y devolver todo devuelve la cabecera exacta. Si ninguna línea
 * tiene tasa pero la cabecera tiene II (compras viejas), reparte por neto.
 *
 * Con tope en lo que le queda del II a la compra: su cabecera menos lo que ya
 * acreditaron sus devoluciones vigentes, con piso 0 (CMP-b4, tanda 6 de #1603).
 * Cada nota redondea por su cuenta: II 200 sobre 3 u. y tres notas de 1 daban
 * 66,67 × 3 = 200,01; la tercera acredita 66,66. Los ajustes no cuentan (su II
 * lo declara quien los carga), y una nota anulada tampoco.
 *
 * @param devueltoPorProducto - `producto_id` → unidades devueltas.
 * @param notas - las notas de la compra (con `tipo`, `impuestos_internos` y
 *   `anulada`); sin ellas no hay tope, como antes.
 */
export function calcularIINotaCredito(
  compra: CompraParaIINC,
  devueltoPorProducto: Record<string, number>,
  notas: ReadonlyArray<{ tipo?: string | null; impuestos_internos?: unknown; anulada?: boolean | null }> = [],
): number {
  const cabecera = num(compra.impuestos_internos);
  if (cabecera <= 0) return 0;
  const queda = Math.max(0, redondear(cabecera - notasVigentes(notas)
    .filter(n => n.tipo === 'devolucion')
    .reduce((s, n) => s + num(n.impuestos_internos), 0)));
  return Math.min(iiProporcional(compra, cabecera, devueltoPorProducto), queda);
}

/** El II proporcional de lo devuelto, sin el tope (la cuenta de la mig 280). */
function iiProporcional(
  compra: CompraParaIINC,
  cabecera: number,
  devueltoPorProducto: Record<string, number>,
): number {

  const porProducto = new Map<string, { comprado: number; teorico: number; neto: number }>();
  for (const it of compra.items) {
    const clave = String(it.producto_id);
    const acc = porProducto.get(clave) ?? { comprado: 0, teorico: 0, neto: 0 };
    const neto = num(it.subtotal);
    acc.comprado += num(it.cantidad);
    acc.teorico += neto * num(it.impuestos_internos) / 100;
    acc.neto += neto;
    porProducto.set(clave, acc);
  }

  let totTeorico = 0;
  let totNeto = 0;
  for (const p of porProducto.values()) {
    totTeorico += p.teorico;
    totNeto += p.neto;
  }

  let propTeorico = 0;
  let propNeto = 0;
  for (const [clave, cant] of Object.entries(devueltoPorProducto)) {
    const p = porProducto.get(clave);
    if (!p || p.comprado <= 0 || !(cant > 0)) continue;
    const fraccion = Math.min(cant, p.comprado) / p.comprado;
    propTeorico += fraccion * p.teorico;
    propNeto += fraccion * p.neto;
  }

  if (totTeorico > 0) return redondear(cabecera * propTeorico / totTeorico);
  if (totNeto > 0) return redondear(cabecera * propNeto / totNeto);
  return 0;
}

/**
 * Una nota de crédito de compra anulada (`anular_nota_credito_compra`, mig 523)
 * sigue en el historial de la compra, pero no cuenta para nada: ni lo acreditado,
 * ni lo que le queda a la compra, ni el costo efectivo, ni el resumen de la lista.
 * Es la misma regla que aplica la base (`NOT anulada`). Sin el dato (una
 * respuesta anterior a la 523) la nota está vigente.
 */
export function esNotaVigente(nota: { anulada?: boolean | null }): boolean {
  return nota.anulada !== true;
}

/**
 * Desde cuándo una DEVOLUCIÓN se puede anular: la aplicación de la migración 483
 * (10/11/2026 19:21:45 UTC), que empezó a devolver a su lote y a corregir el promedio.
 * Espejo de la constante de `anular_nota_credito_compra` (migs 523 y 526), que rechaza
 * una devolución anterior: deshacerla desharía movimientos que no existieron. Un
 * ajuste se anula de cualquier fecha.
 */
export const DESDE_DEVOLUCION_ANULABLE = '2026-11-10T19:21:45Z';

/**
 * Por qué una nota no se puede anular desde el sistema, o `null` si se puede ofrecer.
 * Es la misma regla de fecha que `anular_nota_credito_compra` (sin `created_at`, la
 * base usa la fecha de la nota a medianoche UTC). Si el server rechaza por otro
 * motivo, la pantalla muestra su mensaje igual.
 */
export function motivoNotaNoAnulable(nota: {
  tipo?: 'devolucion' | 'ajuste' | null;
  created_at?: string | null;
  fecha?: string | null;
  anulada?: boolean | null;
}): string | null {
  if (!esNotaVigente(nota) || nota.tipo !== 'devolucion') return null;
  const alta = nota.created_at ?? (nota.fecha ? `${nota.fecha}T00:00:00Z` : null);
  if (!alta) return null;
  const t = new Date(alta).getTime();
  if (!Number.isFinite(t) || t >= new Date(DESDE_DEVOLUCION_ANULABLE).getTime()) return null;
  return 'Esta devolución es anterior al 10/11/2026, cuando el sistema todavía no guardaba los lotes que tomó: no se puede anular desde el sistema.';
}

/** Las notas vigentes de una lista, en el mismo orden. */
export function notasVigentes<T extends { anulada?: boolean | null }>(notas: ReadonlyArray<T>): T[] {
  return notas.filter(esNotaVigente);
}

/** Cuántas notas vigentes tiene una compra y cuánto acreditan: el badge de la lista. */
export interface ResumenNotasCompra {
  compra_id: string;
  cantidad: number;
  total: number;
}

/** Agrupa por compra las notas VIGENTES (una anulada no aparece en el badge). */
export function resumirNotasCreditoPorCompra(
  filas: ReadonlyArray<{ compra_id: unknown; total: unknown; anulada?: boolean | null }>,
): ResumenNotasCompra[] {
  const porCompra = new Map<string, ResumenNotasCompra>();
  for (const fila of notasVigentes(filas)) {
    const clave = String(fila.compra_id);
    const actual = porCompra.get(clave) ?? { compra_id: clave, cantidad: 0, total: 0 };
    actual.cantidad += 1;
    actual.total += num(fila.total);
    porCompra.set(clave, actual);
  }
  return Array.from(porCompra.values());
}

/**
 * Lo que avisa la anulación de una nota (`warnings` de `anular_nota_credito_compra`),
 * en castellano llano y sin repetir: el código que manda la base no se le muestra a
 * nadie.
 */
export function avisosAnulacionNotaCredito(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  const textos = new Set<string>();
  for (const w of warnings) {
    const codigo = String((w as { warning?: unknown } | null)?.warning ?? '');
    if (codigo.startsWith('costo_promedio_no_corregido')) {
      textos.add('El costo promedio no se corrigió: la compra es anterior a que se guardara el promedio previo. Revisalo en la ficha del producto.');
    } else if (codigo.startsWith('costo_no_restaurado')) {
      textos.add('El costo de reposición quedó como estaba: no hay otra compra del producto de referencia. Revisalo en la ficha del producto.');
    } else {
      textos.add('Revisá el costo del producto en su ficha.');
    }
  }
  return Array.from(textos);
}

/** Una nota de crédito tal como la lista la compra en modo 'ver'. */
export interface NotaCreditoParaCosto {
  total: number | string;
  /** 'ajuste' = sin mercadería. Ausente en respuestas anteriores a la mig 280. */
  tipo?: 'devolucion' | 'ajuste' | null;
  /** mig 523: anulada no cuenta. */
  anulada?: boolean | null;
}

/**
 * Costo efectivo de la compra después de los ajustes sin mercadería: el total de
 * la factura menos el total de cada nota de tipo 'ajuste' vigente. Las devoluciones
 * no entran: lo devuelto deja de ser de esta compra, no abarata lo que quedó.
 */
export function costoEfectivoCompra(totalCompra: number | string, notas: NotaCreditoParaCosto[]): number {
  const ajustes = notasVigentes(notas)
    .filter(n => n.tipo === 'ajuste')
    .reduce((acc, n) => acc + num(n.total), 0);
  return redondear(num(totalCompra) - ajustes);
}

/** Importes de un ajuste sin mercadería, como los carga el modal. */
export interface AjusteNotaCreditoInput {
  tipoFactura: 'FC' | 'ZZ';
  /** FC: neto del ajuste. */
  neto: number;
  /** FC: IVA del ajuste. */
  iva: number;
  /** FC: II que acredita. */
  impuestosInternos: number;
  /** ZZ: el total que acredita el proveedor. */
  totalZZ: number;
}

/**
 * Subtotal / IVA / II / total de un ajuste. En ZZ lo pagado ya es el costo final
 * y no hay crédito fiscal: el ajuste es un total, y se guarda con subtotal =
 * total e IVA e II en 0.
 */
export function totalesAjusteNotaCredito(a: AjusteNotaCreditoInput): {
  subtotal: number; iva: number; impuestosInternos: number; total: number;
} {
  if (a.tipoFactura === 'ZZ') {
    const total = redondear(num(a.totalZZ));
    return { subtotal: total, iva: 0, impuestosInternos: 0, total };
  }
  const subtotal = redondear(num(a.neto));
  const iva = redondear(num(a.iva));
  const impuestosInternos = redondear(num(a.impuestosInternos));
  return { subtotal, iva, impuestosInternos, total: redondear(subtotal + iva + impuestosInternos) };
}

/**
 * Cuánto le queda por acreditar a una compra: su total menos sus notas de crédito
 * vigentes, de devolución y de ajuste (una anulada no cuenta, mig 523). Es el tope
 * de un ajuste sin mercadería, y espeja el de la rama `ajuste` de
 * `registrar_nota_credito` (#1557, CMP-2): sobre una compra de 1.210 entraba un
 * ajuste de 50.000. `null` si no se conoce el total de la compra.
 */
export function restanteAcreditableCompra(
  totalCompra: unknown,
  notas: ReadonlyArray<{ total?: unknown; anulada?: boolean | null }>,
): number | null {
  if (totalCompra === null || totalCompra === undefined || totalCompra === '') return null;
  const total = Number(totalCompra);
  if (!Number.isFinite(total)) return null;
  return redondear(total - notasVigentes(notas).reduce((s, n) => s + num(n.total), 0));
}

/**
 * El tope de una DEVOLUCIÓN: lo que le queda a la compra (`restanteAcreditableCompra`),
 * pero sólo si la compra tiene un ajuste vigente, que es cuando rige (decisión del
 * dueño, #1565; `registrar_nota_credito` y `registrar_nota_credito_lote`): sin
 * ajustes, devolver toda la mercadería entra siempre. `null` = sin tope (o sin el
 * total de la compra). No baja de 0. Lo usa la devolución por lote (1590-c).
 */
export function restanteDevolucionCompra(
  totalCompra: unknown,
  notas: ReadonlyArray<{ total?: unknown; tipo?: string | null; anulada?: boolean | null }>,
): number | null {
  if (!notasVigentes(notas).some(n => n.tipo === 'ajuste')) return null;
  const restante = restanteAcreditableCompra(totalCompra, notas);
  return restante === null ? null : Math.max(restante, 0);
}
