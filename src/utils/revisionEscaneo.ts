/**
 * Escáner de facturas, Entrega C: la pantalla de revisión rápida.
 *
 * Lógica pura de la tabla de revisión: qué líneas bloquean el guardado, cuál es
 * la próxima a resolver, qué líneas se van a sumar en un mismo producto, la
 * conversión bulto → unidad que se muestra, y las reglas para pre-llenar el pie
 * de la factura sin pisar lo que la persona tipeó.
 *
 * No sabe de React ni del reducer: el reducer (ModalCompra.reducer.ts) guarda
 * una `RevisionEscaneo` y la tabla (ModalCompra.revision.tsx) la dibuja.
 */
import type { EstadoMatch } from './matchEscaneo'
import { normalizarDescripcion } from './matchEscaneo'
import { redondearSQL } from './calculations'
import { mismoCostoYBonificacion } from './renglonCompra'
import { cantidadConRotulo, crearRazon, mismaRazon } from './renglonUnidadCompra'
import type { EquivalenciaConRazon, RazonCompra } from './renglonUnidadCompra'

// =============================================================================
// Tipos
// =============================================================================

/** Lo que la factura imprime en el renglón (lo mapeado por `mapearFacturaV2`). */
export interface LineaImpresa {
  codigo: string | null;
  descripcion: string;
  cantidad: number;
  /** Precio unitario neto, antes de la bonificación. */
  costoUnitario: number;
  /** % de la línea. */
  bonificacion: number;
  /** null = la factura no discrimina la alícuota. */
  iva: number | null;
  /** 'bulto' si la cantidad está en cajas/packs/fardos; null = no se sabe. */
  unidad?: 'bulto' | 'unidad' | null;
  /** Lo que la factura dice que trae el bulto ("x12"). Se OFRECE, no se aplica solo. */
  unidadesPorBulto?: number | null;
  importeNeto?: number | null;
  legible?: boolean;
}

/** Qué decidió la persona (o el matcher, si vinculó solo) para la línea. */
export type ResolucionLinea =
  | { tipo: 'pendiente' }
  | {
      tipo: 'producto';
      productoId: string;
      productoNombre: string;
      /** equivalencia/código (solo) · sugerencia aceptada · elegido a mano · creado acá. */
      via: 'automatico' | 'sugerencia' | 'manual' | 'creado';
      /** #1775: la unidad de la factura de la línea («F de la factura son S de stock»). null = 1:1. */
      razon: RazonCompra | null;
      /** La persona tocó la razón en la tabla: se manda a la equivalencia. */
      conversionConfirmada: boolean;
    }
  | { tipo: 'omitida' }

export interface LineaRevision {
  impresa: LineaImpresa;
  /** Lo que propuso el matcher, tal cual (para el chip y para "Enter acepta"). */
  match: {
    estado: EstadoMatch;
    productoId?: string;
    confianza: number;
    motivo: string;
    /** Ids de las alternativas, en orden. */
    alternativas: string[];
    /**
     * La razón de la equivalencia aprendida (null = la equivalencia dice 1:1). Ausente: no vino de
     * una equivalencia, y vale la del producto.
     */
    razon?: RazonCompra | null;
  };
  resolucion: ResolucionLinea;
  /** Advertencias de la extracción que apuntan a esta línea. */
  advertencias: string[];
}

export interface RevisionEscaneo {
  lineas: LineaRevision[];
  /** Objeto del bucket `facturas` (para ver la factura al lado). null = no hay. */
  rutaArchivo: string | null;
  /** Advertencias de la factura entera (sin línea). */
  advertenciasGenerales: string[];
  /** El renglón de bonificación del pie, si la factura lo trae (#908). */
  bonificacionPie: { descripcion: string; monto: number } | null;
  /**
   * #1786: las equivalencias del proveedor de la factura. Una línea que cae en una fila «sin
   * dato», o que se resuelve a mano, toma la razón por defecto con todas ellas (un 1:1 dicho en
   * otra fila del mismo producto pisa la ficha), igual que un renglón cargado a mano.
   */
  equivalencias?: readonly EquivalenciaConRazon[];
}

/** El umbral del botón "Aceptar todas las sugeridas ≥ 85%". */
export const UMBRAL_ACEPTAR_TODAS = 0.85

// =============================================================================
// Armado y estado
// =============================================================================

/** Lo mínimo del resultado del matcher que necesita la revisión. */
export interface MatchParaRevision {
  estado: EstadoMatch;
  productoId?: string;
  confianza: number;
  motivo: string;
  alternativas: Array<{ productoId: string }>;
  razon?: RazonCompra | null;
}

/**
 * Las líneas de la revisión, recién salidas del matcher. Sólo `vinculado`
 * (equivalencia aprendida o nuestro código, único) nace resuelta; lo sugerido
 * y lo que no se encontró esperan a la persona. `nombreDe` da el nombre del
 * producto vinculado (si no está en el catálogo, la línea queda pendiente).
 * `razonDelProducto` da la unidad por defecto del producto (#1775: la de la
 * ficha; #1786: con las equivalencias del proveedor, `razonPorDefecto`), que vale si la
 * equivalencia encontrada no trae la suya.
 */
export function construirLineasRevision(
  impresas: LineaImpresa[],
  matches: MatchParaRevision[],
  advertencias: Array<{ mensaje: string; linea?: number }>,
  nombreDe: (productoId: string) => string | undefined,
  razonDelProducto: (productoId: string) => RazonCompra | null = () => null,
): LineaRevision[] {
  return impresas.map((impresa, i) => {
    const m = matches[i]
    const nombre = m?.productoId ? nombreDe(m.productoId) : undefined
    const resolucion: ResolucionLinea = m?.estado === 'vinculado' && m.productoId && nombre !== undefined
      ? {
          tipo: 'producto', productoId: m.productoId, productoNombre: nombre, via: 'automatico',
          razon: m.razon !== undefined ? m.razon : razonDelProducto(m.productoId),
          conversionConfirmada: false,
        }
      : { tipo: 'pendiente' }
    return {
      impresa,
      match: {
        estado: m?.estado ?? 'sin_match',
        productoId: m?.productoId,
        confianza: m?.confianza ?? 0,
        motivo: m?.motivo ?? '',
        alternativas: (m?.alternativas ?? []).map(a => a.productoId),
        ...(m?.razon !== undefined ? { razon: m.razon } : {}),
      },
      resolucion,
      advertencias: advertencias.filter(a => a.linea === i + 1).map(a => a.mensaje),
    }
  })
}

export interface EstadoDeRevision {
  /** Índices de las líneas que bloquean el guardado. */
  pendientes: number[];
  resueltas: number;
  omitidas: number;
  /** Pendientes con sugerencia de confianza ≥ 85%: lo que acepta el botón. */
  aceptablesEnLote: number[];
  bloqueaGuardado: boolean;
}

/** Una línea pendiente con un producto sugerido para aceptar con Enter. */
export function tieneSugerencia(linea: LineaRevision): boolean {
  return linea.resolucion.tipo === 'pendiente' && !!linea.match.productoId
}

/** Qué líneas bloquean el guardado. "Omitir" cuenta como resuelta. */
export function estadoDeRevision(lineas: LineaRevision[], umbral = UMBRAL_ACEPTAR_TODAS): EstadoDeRevision {
  const pendientes: number[] = []
  const aceptablesEnLote: number[] = []
  let resueltas = 0, omitidas = 0
  lineas.forEach((l, i) => {
    if (l.resolucion.tipo === 'producto') resueltas++
    else if (l.resolucion.tipo === 'omitida') omitidas++
    else {
      pendientes.push(i)
      if (tieneSugerencia(l) && l.match.estado === 'sugerido' && l.match.confianza >= umbral) aceptablesEnLote.push(i)
    }
  })
  return { pendientes, resueltas, omitidas, aceptablesEnLote, bloqueaGuardado: pendientes.length > 0 }
}

/**
 * La próxima línea pendiente DESPUÉS de `desde` en el orden de la tabla, dando
 * la vuelta. null = no queda ninguna (excluyendo `desde`).
 */
export function siguientePendiente(lineas: LineaRevision[], orden: number[], desde: number): number | null {
  const pos = orden.indexOf(desde)
  for (let k = 1; k <= orden.length; k++) {
    const i = orden[(pos + k + orden.length) % orden.length]
    if (i !== desde && lineas[i]?.resolucion.tipo === 'pendiente') return i
  }
  return null
}

// =============================================================================
// Duplicados: dos renglones del mismo producto se suman si traen igual costo y bonificación
// =============================================================================

/** productoId → líneas (en orden de la factura) que resolvieron a él, si son 2 o más. */
export function duplicadosPorProducto(lineas: LineaRevision[]): Map<string, number[]> {
  const porProducto = new Map<string, number[]>()
  lineas.forEach((l, i) => {
    if (l.resolucion.tipo !== 'producto') return
    porProducto.set(l.resolucion.productoId, [...(porProducto.get(l.resolucion.productoId) ?? []), i])
  })
  return new Map([...porProducto].filter(([, idx]) => idx.length > 1))
}

/**
 * Si dos líneas de la revisión (del mismo producto) terminan sumadas en un solo
 * renglón de la compra: la misma unidad de la factura (#1775), el mismo precio
 * impreso y la misma bonificación. Si no, quedan como dos líneas (FRG2-1). Es la
 * misma regla que aplica el reducer sobre los items ya armados
 * (`mismoRenglonCompra`).
 */
export function seSumanEnUnRenglon(a: LineaRevision, b: LineaRevision): boolean {
  const ra = razonDeLinea(a), rb = razonDeLinea(b)
  if (!mismaRazon(ra, rb)) return false
  if (ra) {
    return redondearSQL(a.impresa.costoUnitario || 0, 4) === redondearSQL(b.impresa.costoUnitario || 0, 4)
      && redondearSQL(a.impresa.bonificacion || 0, 4) === redondearSQL(b.impresa.bonificacion || 0, 4)
  }
  return mismoCostoYBonificacion(
    { costoUnitario: a.impresa.costoUnitario, bonificacion: a.impresa.bonificacion },
    { costoUnitario: b.impresa.costoUnitario, bonificacion: b.impresa.bonificacion },
  )
}

/**
 * El orden en que se muestran las líneas: el de la factura, salvo que las que
 * se van a sumar en un mismo producto van juntas, debajo de la primera.
 */
export function ordenRevision(lineas: LineaRevision[]): number[] {
  const duplicados = duplicadosPorProducto(lineas)
  const grupoDe = new Map<number, number[]>()
  for (const idx of duplicados.values()) for (const i of idx) grupoDe.set(i, idx)
  const orden: number[] = []
  const puestos = new Set<number>()
  lineas.forEach((_, i) => {
    if (puestos.has(i)) return
    for (const j of grupoDe.get(i) ?? [i]) {
      orden.push(j)
      puestos.add(j)
    }
  })
  return orden
}

/**
 * El orden de la tabla: arriba lo que falta resolver, en el orden de la factura,
 * y debajo lo ya agregado a la compra u omitido (con sus duplicados juntos, como
 * en `ordenRevision`). Con una factura larga, lo agregado arriba tapaba lo que
 * faltaba (lo reportó el dueño desde el teléfono, con diez renglones agregados).
 */
export function ordenConPendientesPrimero(lineas: LineaRevision[]): number[] {
  const orden = ordenRevision(lineas)
  const pendiente = (i: number) => lineas[i].resolucion.tipo === 'pendiente'
  return [...orden.filter(pendiente), ...orden.filter(i => !pendiente(i))]
}

// =============================================================================
// La unidad de la factura (#1775)
// =============================================================================

/** La razón de la línea resuelta (null = 1:1). */
export function razonDeLinea(linea: LineaRevision): RazonCompra | null {
  return linea.resolucion.tipo === 'producto' ? linea.resolucion.razon : null
}

/** Unidades de stock que da la línea (la cantidad impresa convertida; puede no ser entera). */
export function unidadesStockDeLinea(linea: LineaRevision): number {
  const r = razonDeLinea(linea)
  const cantidad = linea.impresa.cantidad || 0
  return r ? (cantidad * r.unidadesStock) / r.unidadesFactura : cantidad
}

const numero = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 3 })

/**
 * «2 cajas = 24 u» si hay razón; si no, la cantidad con la unidad impresa
 * («10 bultos», «3 u»; sin unidad, el número solo).
 */
export function textoCantidad(linea: LineaRevision): string {
  const { cantidad, unidad } = linea.impresa
  const r = razonDeLinea(linea)
  if (r) {
    const papel = r.etiqueta ? cantidadConRotulo(cantidad, r) : `${numero(cantidad)} ${cantidad === 1 ? 'bulto' : 'bultos'}`
    return `${papel} = ${numero(redondearSQL(unidadesStockDeLinea(linea), 3))} u`
  }
  if (unidad === 'bulto') return `${numero(cantidad)} ${cantidad === 1 ? 'bulto' : 'bultos'}`
  if (unidad === 'unidad') return `${numero(cantidad)} u`
  return numero(cantidad)
}

/**
 * La razón que la factura SUGIERE y no está aplicada: la cantidad viene en
 * bultos, dice cuántas unidades trae, y la línea está 1:1 (1 bulto = N u). Se
 * ofrece con un clic porque en este catálogo el producto suele SER el bulto
 * (mig 292).
 */
export function conversionOfrecida(linea: LineaRevision): RazonCompra | null {
  if (linea.resolucion.tipo !== 'producto' || razonDeLinea(linea) !== null) return null
  const n = linea.impresa.unidadesPorBulto
  return linea.impresa.unidad === 'bulto' && n && Number.isInteger(n) && n > 1 ? crearRazon(1, n, 'bulto') : null
}

/**
 * D3 (#1775): el importe impreso del renglón contra la cantidad por el precio
 * impresos. Hasta ± $ 0,50 es el redondeo del precio que imprimió el proveedor y
 * no se avisa. Devuelve la diferencia (impreso − calculado) si pasa de eso, o null.
 */
export function difImporteLinea(impresa: LineaImpresa): number | null {
  if (impresa.importeNeto == null || !Number.isFinite(impresa.importeNeto)) return null
  const calculado = (impresa.cantidad || 0) * (impresa.costoUnitario || 0) * (1 - (impresa.bonificacion || 0) / 100)
  const dif = redondearSQL(impresa.importeNeto - calculado, 2)
  return Math.abs(dif) > 0.5 ? dif : null
}

// =============================================================================
// Pre-llenado desde el pie de la factura
// =============================================================================

/**
 * Pre-llena campos numéricos con lo que la factura leyó SIN pisar lo tipeado.
 *
 * Un campo se pisa sólo si está vacío (0) o si lo había escrito un escaneo
 * anterior (`delEscaneo`, la lista que guarda el estado y que se vacía campo
 * por campo cuando la persona lo toca). Lo que la factura no leyó (null o
 * ausente) no se toca nunca. Devuelve los valores nuevos y la lista nueva.
 */
export function prellenarCampos(
  actual: Record<string, number>,
  leido: Record<string, number | null | undefined>,
  delEscaneo: readonly string[],
): { valores: Record<string, number>; delEscaneo: string[] } {
  const valores = { ...actual }
  const marcas = new Set(delEscaneo)
  for (const [clave, valor] of Object.entries(leido)) {
    if (valor === null || valor === undefined || !Number.isFinite(valor)) continue
    const vacio = !valores[clave]
    if (vacio || marcas.has(clave)) {
      valores[clave] = valor
      marcas.add(clave)
    }
  }
  return { valores, delEscaneo: [...marcas] }
}

/** Saca de la lista de "escrito por el escaneo" los campos que la persona tocó. */
export function soltarDelEscaneo(delEscaneo: readonly string[] | undefined, claves: string[]): string[] {
  const lista = delEscaneo ?? []
  return lista.some(c => claves.includes(c)) ? lista.filter(c => !claves.includes(c)) : (lista as string[])
}

const tasaII = (t: number) => redondearSQL(t, 4)

/**
 * El impuesto interno del pie, alícuota por alícuota, contra las tasas que
 * tienen las líneas (la clave de `iiDeclarado`). La factura imprime la tasa
 * redondeada ("8,70") y la ficha la guarda con cuatro decimales (8,6957): se
 * asigna a la tasa de línea más cercana dentro de 0,05 puntos. Sin tasa
 * impresa, sólo si hay una única tasa con II en las líneas y un único renglón.
 * Lo que no se puede asignar se deja afuera: queda en el total de control.
 */
export function iiDelPiePorTasa(
  pie: Array<{ tasa: number | null; monto: number }>,
  tasasDeLineas: number[],
): Record<number, number> {
  const tasas = [...new Set(tasasDeLineas.filter(t => t > 0).map(tasaII))]
  const salida: Record<number, number> = {}
  for (const renglon of pie) {
    if (!(renglon.monto > 0)) continue
    let tasa: number | undefined
    if (renglon.tasa != null) {
      const cercanas = tasas
        .map(t => ({ t, d: Math.abs(t - renglon.tasa!) }))
        .filter(x => x.d <= 0.05)
        .sort((a, b) => a.d - b.d)
      tasa = cercanas[0]?.t
    } else if (tasas.length === 1 && pie.length === 1) {
      tasa = tasas[0]
    }
    if (tasa === undefined) continue
    salida[tasa] = redondearSQL((salida[tasa] ?? 0) + renglon.monto, 2)
  }
  return salida
}

/**
 * El renglón del pie que es una bonificación de promoción ("Bonif. promo",
 * "Dto. promoción"): la suma de los que lo parecen, o null. Un descuento
 * genérico sin esas palabras no se toma: podría ser un pronto pago que ya
 * bajó la base.
 */
export function bonificacionDelPie(
  descuentos: Array<{ descripcion: string; monto: number }> | null | undefined,
): { descripcion: string; monto: number } | null {
  const promo = (descuentos ?? []).filter(d => /\b(bonif|promo|dto|descuento)/.test(normalizarDescripcion(d.descripcion)) && d.monto !== 0)
  if (promo.length === 0) return null
  return {
    descripcion: promo.map(d => d.descripcion.trim()).join(' + '),
    monto: redondearSQL(promo.reduce((acc, d) => acc + Math.abs(d.monto), 0), 2),
  }
}

/**
 * El control que alimenta la detección de #908 cuando la factura trae una
 * bonificación en el pie pero NO se leyó ni el gravado ni el total: el gravado
 * del papel es lo de las líneas menos esa bonificación. Con gravado o total
 * del papel, el control queda como estaba (manda el papel). Sin bonificación
 * en el pie, también.
 *
 * `netoLineas` es el neto gravado de las LÍNEAS solas, sin cargos: así, una vez
 * aceptada la bonificación (un cargo de −monto), el calculado baja lo mismo y
 * la sugerencia se apaga sola.
 */
export function controlConBonificacionDelPie<C extends { gravadoImpreso: number; totalImpreso: number }>(
  control: C,
  bonificacion: { monto: number } | null,
  netoLineas: number,
): C {
  if (!bonificacion || control.gravadoImpreso > 0 || control.totalImpreso > 0 || !(netoLineas > 0)) return control
  return { ...control, gravadoImpreso: redondearSQL(netoLineas - bonificacion.monto, 2) }
}

/** ¿La sugerencia de #908 es el renglón de bonificación del pie? (mismo monto, al peso) */
export function sugerenciaEsLaDelPie(monto: number, bonificacion: { monto: number } | null): boolean {
  return !!bonificacion && Math.abs(monto - bonificacion.monto) <= Math.max(1, bonificacion.monto * 0.001)
}
