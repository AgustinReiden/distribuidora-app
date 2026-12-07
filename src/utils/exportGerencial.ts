/**
 * Armado de las hojas de Excel del dashboard gerencial.
 *
 * FRACCIONADO A PROPÓSITO
 * -----------------------
 * Cada bloque se baja por separado —un botón por sección— en vez de un único
 * archivo monolítico: el dashboard tiene diez bloques y casi nunca se necesitan
 * todos juntos. `hojasTodo` existe igual para el caso en que sí.
 *
 * POR ESO LA HOJA DE METADATOS ES OBLIGATORIA EN CADA ARCHIVO
 * ----------------------------------------------------------
 * El mismo reporte puede ser de UNA sucursal o de la red consolidada, con un
 * rango custom y con el toggle "Entregadas/Todos" en cualquiera de sus dos
 * posiciones. Un Excel que no dice cuál de todas esas cosas es, es un archivo
 * que nadie puede interpretar tres semanas después — y con el export
 * fraccionado quedan varios archivos sueltos en la misma carpeta, así que pesa
 * el doble. El RPC ya devuelve `meta` con todo eso.
 *
 * ESTO SE ROMPE SI CAMBIA EL PAYLOAD DEL RPC
 * ------------------------------------------
 * Las claves de cada fila salen directo de los campos de `reporte_gerencial`.
 * Una tarea que le cambie la forma al RPC —renombrar un campo, sacar uno— deja
 * columnas vacías acá y NO lo detecta ni `tsc` (varios campos son opcionales
 * por compat) ni el build. Si tocás el RPC, mirá este archivo.
 *
 * SÓLO DATOS, NO IMÁGENES. Los gráficos son chart.js: meterlos en el Excel
 * obliga a pasar por `canvas.toDataURL`, que es bastante más caro. Se exportan
 * los datos con los que están hechos.
 */
import type { SheetConfig, FormatoExcel } from './excel'
import { nombresTop } from './topGerencial'
import type {
  ReporteGerencial,
  ReporteKpis,
  BonifPromo,
} from '../hooks/queries/useReporteGerencialQuery'

type Fila = Record<string, unknown>

const n = (v: unknown): number => {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

/** Excel no admite nombres de hoja de más de 31 caracteres. */
const hoja = (
  name: string,
  data: Fila[],
  columnWidths?: number[],
  formato?: Pick<SheetConfig, 'formatos' | 'formatoCelda'>,
): SheetConfig =>
  ({ name: name.slice(0, 31), data, columnWidths, ...formato } as SheetConfig)

const M: FormatoExcel = 'moneda'
const E: FormatoExcel = 'entero'
const P: FormatoExcel = 'porcentaje'

/**
 * Formato por fila de las hojas Indicador/Valor: la columna mezcla montos,
 * conteos y porcentajes. Todo indicador es moneda salvo los de estas listas
 * (los porcentajes van en fracción 0..1).
 */
const formatoPorIndicador = (enteros: readonly string[], porcentajes: readonly string[] = []) =>
  (fila: Fila, columna: string): FormatoExcel | undefined => {
    if (columna !== 'Valor') return undefined
    const ind = String(fila.Indicador ?? '')
    if (porcentajes.includes(ind)) return P
    if (enteros.includes(ind)) return E
    return M
  }

const INDICADORES_ENTEROS = [
  'Pedidos', 'Clientes', 'Clientes nuevos', 'Unidades', 'Unidades bonificadas',
  'Notas de crédito de venta (cantidad)', 'Consumo interno (cantidad de vales)',
  'Pedidos FC', 'Pedidos ZZ',
] as const

// ---------------------------------------------------------------------------
// Metadatos
// ---------------------------------------------------------------------------

export function hojaMetadatos(r: ReporteGerencial): SheetConfig {
  const esRed = r.meta.sucursal_id === null
  return hoja('Info', [
    { Campo: 'Sucursal', Valor: esRed ? 'Red (consolidado)' : r.meta.sucursal_nombre },
    { Campo: 'Desde', Valor: r.meta.desde },
    { Campo: 'Hasta', Valor: r.meta.hasta },
    {
      Campo: 'Criterio de venta',
      Valor: r.meta.incluye_no_entregados
        ? 'Incluye todos los pedidos no cancelados (entregados y no entregados)'
        : 'Sólo pedidos entregados',
    },
    { Campo: 'Generado', Valor: r.meta.generado_at },
    {
      Campo: 'Nota',
      Valor: 'Los gráficos del dashboard salen de estas mismas tablas. '
           + 'Este archivo es un bloque del reporte: puede haber otros del mismo período.',
    },
  ], [22, 62])
}

// ---------------------------------------------------------------------------
// Resumen (KPIs)
// ---------------------------------------------------------------------------

/**
 * Los KPIs son un objeto de ~30 escalares: van TRANSPUESTOS a filas
 * indicador/valor. Como una sola fila de 30 columnas el archivo es ilegible.
 *
 * Los `??` replican exactamente los que usa la pantalla: varios campos son
 * opcionales por compatibilidad con respuestas cacheadas de versiones viejas
 * del RPC, y sin fallback se escribiría `undefined` en la celda.
 */
function filasKpis(k: ReporteKpis): Fila[] {
  const ventaReal = k.venta_real ?? k.venta
  const margenReal = k.margen_real ?? k.margen_comercial
  // Con el server nuevo la venta ya es neta de las notas de crédito y manda `venta_bruta` (REP-D, #1545):
  // se abre en bruta, menos las notas, y la venta como RESULTADO, para que nadie vuelva a restar las
  // notas de una cifra que ya las restó. Sin `venta_bruta` (server anterior o respuesta cacheada) queda
  // la fila de siempre, con las notas aparte.
  const ventaBruta = k.venta_bruta
  const conBruta = ventaBruta != null
  const filasVenta: Fila[] = conBruta
    ? [
        { Indicador: 'Venta bruta (antes de notas de crédito)', Valor: n(ventaBruta) },
        { Indicador: '− Notas de crédito de venta', Valor: n(k.notas_credito_venta ?? 0) },
        { Indicador: 'Venta (neta de notas de crédito) = bruta − notas', Valor: n(k.venta) },
      ]
    : [{ Indicador: 'Venta', Valor: n(k.venta) }]
  return [
    ...filasVenta,
    { Indicador: 'Venta real', Valor: n(ventaReal) },
    { Indicador: 'Venta neta (venta − IVA débito)', Valor: n(k.venta_neta ?? 0) },
    { Indicador: 'IVA débito', Valor: n(k.iva_debito ?? 0) },
    { Indicador: 'Pedidos', Valor: n(k.pedidos) },
    { Indicador: 'Clientes', Valor: n(k.clientes) },
    { Indicador: 'Clientes nuevos', Valor: n(k.clientes_nuevos) },
    { Indicador: 'Ticket promedio', Valor: n(k.ticket) },
    { Indicador: 'Unidades', Valor: n(k.unidades) },
    { Indicador: 'Unidades bonificadas', Valor: n(k.unidades_bonif) },
    { Indicador: 'CMV', Valor: n(k.cmv) },
    // mig 280: ya sumados en los márgenes de abajo (restan del lado del costo).
    { Indicador: 'Descuentos de proveedores', Valor: n(k.descuentos_proveedores ?? 0) },
    { Indicador: 'Margen real', Valor: n(margenReal) },
    { Indicador: 'Margen comercial', Valor: n(k.margen_comercial) },
    { Indicador: 'Margen neto', Valor: n(k.margen_neto) },
    { Indicador: 'Bonificaciones', Valor: n(k.bonif) },
    { Indicador: 'Mermas (total)', Valor: n(k.mermas) },
    { Indicador: 'Mermas — pérdida', Valor: n(k.mermas_perdida ?? 0) },
    { Indicador: 'Mermas — ajustes', Valor: n(k.mermas_ajuste ?? 0) },
    { Indicador: 'Mermas — muestras', Valor: n(k.mermas_muestra ?? 0) },
    // mig 289 (#845): no tocan los márgenes; la contribución las resta. Con `venta_bruta` ya van
    // arriba (bruta − notas = venta) y esta fila repetiría el mismo número: sólo queda la cantidad.
    ...(conBruta ? [] : [{ Indicador: 'Notas de crédito de venta', Valor: n(k.notas_credito_venta ?? 0) }]),
    { Indicador: 'Notas de crédito de venta (cantidad)', Valor: n(k.notas_credito_venta_n ?? 0) },
    // Vales blancos: consumo interno a costo, FUERA de la venta (0 si la respuesta es vieja).
    { Indicador: 'Consumo interno (vales blancos, a costo)', Valor: n(k.consumo_interno?.monto ?? 0) },
    { Indicador: 'Consumo interno (cantidad de vales)', Valor: n(k.consumo_interno?.pedidos ?? 0) },
    { Indicador: 'Compras', Valor: n(k.compras) },
    { Indicador: 'Base de comisión', Valor: n(k.base_comision) },
    { Indicador: 'Ingreso sin costo cargado', Valor: n(k.ingreso_sin_costo) },
    { Indicador: 'Venta FC', Valor: n(k.fc_venta ?? 0) },
    { Indicador: 'Pedidos FC', Valor: n(k.fc_pedidos ?? 0) },
    { Indicador: 'Venta ZZ', Valor: n(k.zz_venta ?? 0) },
    { Indicador: 'Pedidos ZZ', Valor: n(k.zz_pedidos ?? 0) },
  ]
}

/**
 * Cargo de envío (mig cargo_5). Sin `envios` (null: la sucursal no cobra envío en
 * el período; o una respuesta vieja) no hay hoja: la palabra no aparece.
 */
function hojaEnvios(r: ReporteGerencial): SheetConfig[] {
  const e = r.envios
  if (e == null) return []
  return [hoja('Envíos', [
    { Indicador: 'Facturado por envíos', Valor: n(e.recaudado) },
    { Indicador: 'Pedidos que pagaron envío', Valor: n(e.cobrados) },
    { Indicador: 'Pedidos con envío gratis', Valor: n(e.gratis) },
    { Indicador: 'Pedidos con envío bonificado', Valor: n(e.bonificados) },
    { Indicador: '% que pagó', Valor: n(e.pct_cobrado) },
    { Indicador: 'Venta de productos', Valor: n(e.venta_productos) },
    { Indicador: 'Venta + envíos', Valor: n(e.venta_total) },
  ], [30, 18], {
    formatoCelda: formatoPorIndicador(
      ['Pedidos que pagaron envío', 'Pedidos con envío gratis', 'Pedidos con envío bonificado'],
      ['% que pagó'],
    ),
  })]
}

export function hojasResumen(r: ReporteGerencial): SheetConfig[] {
  const hojas = [
    hojaMetadatos(r),
    hoja('Resumen', filasKpis(r.kpis), [30, 18], { formatoCelda: formatoPorIndicador(INDICADORES_ENTEROS) }),
    ...hojaEnvios(r),
  ]
  if (r.comparativo) {
    hojas.push(hoja('Período anterior', [
      { Indicador: 'Desde', Valor: r.comparativo.desde },
      { Indicador: 'Hasta', Valor: r.comparativo.hasta },
      ...filasKpis(r.comparativo),
    ], [30, 18], {
      // Desde/Hasta son texto: el formato sólo toca números.
      formatoCelda: formatoPorIndicador(INDICADORES_ENTEROS),
    }))
  }
  return hojas
}

// ---------------------------------------------------------------------------
// Evolución mensual + serie diaria
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD` a Date en UTC (Excel guarda el día sin hora); otra cosa: null. */
function fechaIsoADate(dia: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia)
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null
}

export function hojasEvolucion(r: ReporteGerencial): SheetConfig[] {
  const mensual = (r.mensual ?? []).map(m => ({
    Mes: m.mes,
    Pedidos: n(m.pedidos),
    Venta: n(m.venta),
    Clientes: n(m.clientes),
    'Ticket promedio': n(m.ticket),
    CMV: n(m.cmv),
    Bonificaciones: n(m.bonif),
    'Descuentos de proveedores': n(m.descuentos_proveedores ?? 0),
    Mermas: n(m.mermas),
    'Notas de crédito de venta': n(m.notas_credito_venta ?? 0),
    Compras: n(m.compras),
  }))

  // `serie_diaria` viene como TUPLAS [fecha, venta][], no como objetos. Los
  // headers del Excel salen de Object.keys(data[0]): pasarle las tuplas crudas
  // produce dos columnas llamadas '0' y '1'.
  // REP-10: el día viene ISO (YYYY-MM-DD) y va como fecha real de Excel; un
  // formato viejo (DD/MM de un caché) queda como texto.
  const serie = (r.serie_diaria ?? []).map(([fecha, venta]) => ({
    Fecha: fechaIsoADate(fecha) ?? fecha,
    Venta: n(venta),
  }))

  return [
    hoja('Evolución mensual', mensual, [10, 10, 16, 10, 16, 16, 16, 14, 16], {
      formatos: {
        Pedidos: E, Venta: M, Clientes: E, 'Ticket promedio': M, CMV: M, Bonificaciones: M,
        'Descuentos de proveedores': M, Mermas: M, 'Notas de crédito de venta': M, Compras: M,
      },
    }),
    hoja('Serie diaria', serie, [13, 16], { formatos: { Fecha: 'fecha', Venta: M } }),
  ]
}

// ---------------------------------------------------------------------------
// Tablas simples
// ---------------------------------------------------------------------------

const ROLES: Record<string, string> = {
  preventista: 'Preventista',
  encargado: 'Encargado',
  admin: 'Admin',
}

export function hojasVendedores(r: ReporteGerencial): SheetConfig[] {
  return [hoja('Vendedores', (r.vendedores ?? []).map(v => ({
    Vendedor: v.nombre,
    Rol: v.rol ? ROLES[v.rol] ?? v.rol : '',
    Pedidos: n(v.pedidos),
    Venta: n(v.venta),
    'Margen comercial': n(v.margen_comercial),
    Bonificaciones: n(v.bonif),
    'Base para comisión': n(v.base_nc),
  })), [26, 14, 10, 16, 18, 16, 18], {
    formatos: { Pedidos: E, Venta: M, 'Margen comercial': M, Bonificaciones: M, 'Base para comisión': M },
  })]
}

export function hojasCategorias(r: ReporteGerencial): SheetConfig[] {
  return [hoja('Categorías', (r.categorias ?? []).map(c => ({
    Categoría: c.categoria,
    Venta: n(c.venta),
    'Margen comercial': n(c.margen_comercial),
    Bonificaciones: n(c.bonif),
    // Se exporta como texto y no como booleano: en Excel un FALSE en una
    // columna de datos se lee peor que un "No".
    'Sin costo': c.sin_costo ? 'Sí' : 'No',
  })), [28, 16, 18, 16, 11], { formatos: { Venta: M, 'Margen comercial': M, Bonificaciones: M } })]
}

export function hojasTopProductos(r: ReporteGerencial): SheetConfig[] {
  const filas = r.top_productos ?? []
  // #1472: un nombre repetido (el mismo artículo en dos sucursales) lleva su sucursal.
  const nombres = nombresTop(filas.map(p => ({ id: p.producto_id ?? null, nombre: p.nombre, detalle: p.sucursal })))
  return [hoja('Top productos', filas.map((p, i) => ({
    '#': i + 1,
    Producto: nombres[i],
    Unidades: n(p.unidades),
    Venta: n(p.venta),
    Margen: n(p.margen),
  })), [5, 40, 12, 16, 16], { formatos: { '#': E, Unidades: E, Venta: M, Margen: M } })]
}

export function hojasTopClientes(r: ReporteGerencial): SheetConfig[] {
  const filas = r.top_clientes ?? []
  // #1472: dos clientes que se llaman igual se distinguen por la razón social (o el id).
  const nombres = nombresTop(filas.map(c => ({ id: c.cliente_id ?? null, nombre: c.cliente, detalle: c.razon_social })))
  return [hoja('Top clientes', filas.map((c, i) => ({
    '#': i + 1,
    Cliente: nombres[i],
    Pedidos: n(c.pedidos),
    Venta: n(c.venta),
  })), [5, 38, 10, 16], { formatos: { '#': E, Pedidos: E, Venta: M } })]
}

export function hojasCobranza(r: ReporteGerencial): SheetConfig[] {
  // mig 289 (#845): cada forma dice si es plata. NC y adelanto de sueldo
  // cancelan deuda pero no son dinero.
  const formas: Fila[] = (r.cobranza?.formas ?? []).map(f => ({
    'Forma de pago': f.forma_pago === 'redondeo' ? 'Redondeo' : f.forma_pago,
    Monto: n(f.monto),
    'No dineraria': f.no_dineraria ? 'Sí' : 'No',
  }))
  // Los totales van en el mismo archivo: si no, hay que sumarlos a mano para
  // confirmar que es el mismo reporte que la pantalla. COBRADO es sólo plata;
  // COBRADO − REDONDEO + CRÉDITO APLICADO + PENDIENTE = lo que había que cobrar en el período, o sea el
  // total de los pedidos CON el envío adentro, no la venta de productos (#1562, 1562-b10).
  const cobrado = n(r.cobranza?.cobrado)
  const creditoAplicado = n(r.cobranza?.credito_aplicado ?? 0)
  const pendiente = n(r.cobranza?.pendiente)
  // #1747: COBRADO es la plata que entró; el redondeo (signo de pagos.redondeo: + entró de más,
  // − entró de menos) se resta para cerrar con el total. Una respuesta anterior no lo manda: 0.
  const redondeo = n(r.cobranza?.redondeo ?? 0)
  formas.push(
    { 'Forma de pago': 'COBRADO (plata)', Monto: cobrado, 'No dineraria': '' },
    ...(redondeo !== 0 ? [{ 'Forma de pago': 'REDONDEO (entró de más +, de menos −)', Monto: redondeo, 'No dineraria': '' }] : []),
    { 'Forma de pago': 'CRÉDITO APLICADO (NC y adelantos)', Monto: creditoAplicado, 'No dineraria': '' },
    { 'Forma de pago': 'PENDIENTE', Monto: pendiente, 'No dineraria': '' },
    { 'Forma de pago': 'TOTAL A COBRAR', Monto: cobrado - redondeo + creditoAplicado + pendiente, 'No dineraria': '' },
  )
  return [hoja('Cobranza', formas, [34, 18, 14], { formatos: { Monto: M } })]
}

export function hojasMermas(r: ReporteGerencial): SheetConfig[] {
  const filas = (r.mermas_motivo ?? []).map(m => ({
    Motivo: m.motivo,
    Unidades: n(m.unidades),
    Costo: n(m.costo),
    Clasificación: m.clasificacion,
  }))
  if (filas.length === 0) return []
  return [hoja('Mermas por motivo', filas, [22, 12, 16, 16], { formatos: { Unidades: E, Costo: M } })]
}

/**
 * Compras del período, mes a mes. Es el desembolso, NO el costo de lo vendido
 * (eso es el CMV, que va en Resumen y en Evolución).
 */
export function hojasCompras(r: ReporteGerencial): SheetConfig[] {
  const mensual = r.mensual ?? []
  if (mensual.length === 0) return []
  // Con el server nuevo cada mes manda sus notas de crédito de compra (`compras_notas_credito`, 1557-b3)
  // y `compras` ya viene NETO de ellas: se abre en columnas para que cierre (Facturas + Notas +
  // Transferencias = Compras) y un SUMA de «Compras» no las reste dos veces. Las notas van en negativo
  // en su propia columna, nunca en la de los meses. Sin la clave (server anterior) queda Mes + Compras.
  const conNotas = mensual.some(m => m.compras_notas_credito != null)
  if (!conNotas) {
    const filas = mensual.map(m => ({ Mes: m.mes, Compras: n(m.compras) }))
    return [hoja('Compras', filas, [12, 18], { formatos: { Compras: M } })]
  }
  const filas = mensual.map(m => {
    const notas = Math.abs(n(m.compras_notas_credito ?? 0))
    const transferencias = n(m.compras_transferencias ?? 0)
    return {
      Mes: m.mes,
      Facturas: n(m.compras) - transferencias + notas,
      'Notas de crédito': notas ? -notas : 0,
      Transferencias: transferencias,
      Compras: n(m.compras),
    }
  })
  return [hoja('Compras', filas, [12, 16, 18, 16, 18], {
    formatos: { Facturas: M, 'Notas de crédito': M, Transferencias: M, Compras: M },
  })]
}

// ---------------------------------------------------------------------------
// Bonificaciones
// ---------------------------------------------------------------------------

interface GrupoBonif {
  promocion: string
  costo: number
  valor_venta: number
  items: BonifPromo[]
}

/** Mismo agrupado que muestra la pantalla: subtotal por promo + detalle. */
function agruparBonif(promos: readonly BonifPromo[]): GrupoBonif[] {
  const grupos = new Map<string, GrupoBonif>()
  for (const b of promos) {
    const g = grupos.get(b.promocion) ?? { promocion: b.promocion, costo: 0, valor_venta: 0, items: [] }
    g.costo += n(b.costo)
    g.valor_venta += n(b.valor_venta)
    g.items.push(b)
    grupos.set(b.promocion, g)
  }
  return [...grupos.values()]
    .map(g => ({ ...g, items: [...g.items].sort((a, b) => n(b.valor_venta) - n(a.valor_venta)) }))
    .sort((a, b) => b.valor_venta - a.valor_venta)
}

export function hojasBonificaciones(r: ReporteGerencial): SheetConfig[] {
  const promos = r.bonif_promos ?? []
  if (promos.length === 0) return []

  const grupos = agruparBonif(promos)

  const porPromo = grupos.map(g => ({
    Promoción: g.promocion,
    Productos: g.items.length,
    Costo: g.costo,
    'Valor de venta': g.valor_venta,
  }))

  const detalle = grupos.flatMap(g => g.items.map(i => ({
    Promoción: g.promocion,
    Producto: i.producto,
    Unidades: n(i.unidades),
    // La promo fraccionada regala BOTELLAS, no fardos: sin esta columna los
    // números de dos filas parecen comparables y no lo son.
    Unidad: i.es_fraccion ? 'botellas' : 'fardos',
    Costo: n(i.costo),
    'Valor de venta': n(i.valor_venta),
  })))

  return [
    hoja('Bonif por promo', porPromo, [34, 11, 16, 18], { formatos: { Productos: E, Costo: M, 'Valor de venta': M } }),
    hoja('Bonif detalle', detalle, [30, 32, 12, 12, 16, 18], { formatos: { Unidades: E, Costo: M, 'Valor de venta': M } }),
  ]
}

// ---------------------------------------------------------------------------
// Combos (#1193, mig 387)
// ---------------------------------------------------------------------------

/**
 * El descuento es informativo: ya está adentro de la venta y no se resta de
 * ningún margen. La hoja lo dice, para que nadie lo reste a mano.
 */
export function hojasCombos(r: ReporteGerencial): SheetConfig[] {
  return [...hojasCombosVenta(r), ...hojasCombosRotacion(r)]
}

function hojasCombosRotacion(r: ReporteGerencial): SheetConfig[] {
  const rot = r.combosRotacion
  if (!rot) return []
  const hojas: SheetConfig[] = []
  const filas = rot.combos.flatMap(c => c.productos.map(p => ({
    Combo: c.nombre,
    Componente: p.producto,
    'A mover': p.es_a_mover ? 'Sí' : 'No',
    'Unidades por semana (antes)': n(p.por_semana_antes),
    'Unidades por semana (durante)': n(p.por_semana_durante),
    'Pedidos con el combo': n(c.pedidos_con_combo),
    'Pedidos con algún producto': n(c.pedidos_con_producto),
    Conversión: n(c.pedidos_con_producto) > 0 ? n(c.pedidos_con_combo) / n(c.pedidos_con_producto) : 0,
  })))
  if (filas.length > 0) hojas.push(hoja('Combos rotación', filas, [30, 32, 9, 24, 26, 20, 24, 12], {
    formatos: {
      'Unidades por semana (antes)': M, 'Unidades por semana (durante)': M,
      'Pedidos con el combo': E, 'Pedidos con algún producto': E, Conversión: P,
    },
  }))
  if (rot.rotos.combos_rotos > 0) {
    hojas.push(hoja('Combos rotos', rot.rotos.por_combo.map(x => ({
      Combo: x.nombre,
      Armados: n(x.armados),
      Rotos: n(x.rotos),
      Pedidos: n(x.pedidos),
      'Recargo recuperado': n(x.recargo),
    })), [34, 10, 10, 10, 20], { formatos: { Armados: E, Rotos: E, Pedidos: E, 'Recargo recuperado': M } }))
  }
  return hojas
}

function hojasCombosVenta(r: ReporteGerencial): SheetConfig[] {
  const c = r.combos
  if (!c || c.combos.length === 0) return []

  const porCombo = c.combos.map(x => ({
    Combo: x.nombre,
    'Combos vendidos': n(x.combos_vendidos),
    Venta: n(x.venta),
    'Descuento (informativo)': n(x.descuento),
    Costo: n(x.costo),
    'Margen real': n(x.margen),
    'Margen real %': n(x.ingreso_real) > 0 ? n(x.margen) / n(x.ingreso_real) : 0,
  }))

  const porProducto = c.combos.flatMap(x => x.productos.map(p => ({
    Combo: x.nombre,
    Producto: p.producto,
    Unidades: n(p.unidades),
    'Venta prorrateada': n(p.venta),
    'Descuento (informativo)': n(p.descuento),
    Costo: n(p.costo),
    'Margen real': n(p.margen),
  })))

  const mensual = c.mensual.map(m => ({
    Mes: m.mes,
    Combo: c.combos.find(x => x.combo_id === m.combo_id)?.nombre ?? String(m.combo_id),
    'Combos vendidos': n(m.combos),
    Venta: n(m.venta),
    'Descuento (informativo)': n(m.descuento),
    'Margen real': n(m.margen),
  }))

  const semanal = c.semanal.map(m => ({
    'Semana del': m.semana,
    Combo: c.combos.find(x => x.combo_id === m.combo_id)?.nombre ?? String(m.combo_id),
    'Combos vendidos': n(m.combos),
    Venta: n(m.venta),
    'Descuento (informativo)': n(m.descuento),
    'Margen real': n(m.margen),
  }))

  return [
    hoja('Combos', porCombo, [34, 15, 16, 22, 16, 16, 15], {
      formatos: { 'Combos vendidos': E, Venta: M, 'Descuento (informativo)': M, Costo: M, 'Margen real': M, 'Margen real %': P },
    }),
    hoja('Combos por producto', porProducto, [30, 32, 11, 18, 22, 16, 16], {
      formatos: { Unidades: E, 'Venta prorrateada': M, 'Descuento (informativo)': M, Costo: M, 'Margen real': M },
    }),
    hoja('Combos por mes', mensual, [10, 30, 15, 16, 22, 16], {
      formatos: { 'Combos vendidos': E, Venta: M, 'Descuento (informativo)': M, 'Margen real': M },
    }),
    hoja('Combos por semana', semanal, [12, 30, 15, 16, 22, 16], {
      formatos: { 'Combos vendidos': E, Venta: M, 'Descuento (informativo)': M, 'Margen real': M },
    }),
  ]
}

// ---------------------------------------------------------------------------
// Alertas
// ---------------------------------------------------------------------------

/** Alertas cuyo `valor` es una cantidad (clientes, categorías), no un monto: las demás son plata. */
const ALERTAS_CON_CONTEO: readonly string[] = ['clientes_inactivos', 'margen_categoria_negativo']

export function hojasAlertas(r: ReporteGerencial): SheetConfig[] {
  const filas = (r.alertas ?? []).map(a => ({
    Severidad: a.severidad,
    Código: a.codigo,
    Título: a.titulo,
    Detalle: a.detalle,
    Valor: n(a.valor),
    Sección: a.seccion,
  }))
  if (filas.length === 0) return []
  // `Valor` mezcla plata y conteos según la alerta: un conteo no lleva formato de moneda (#1544, 1544-b7).
  return [hoja('Alertas', filas, [12, 24, 30, 50, 16, 18], {
    formatoCelda: (fila, columna) => {
      if (columna !== 'Valor') return undefined
      return ALERTAS_CON_CONTEO.includes(String(fila['Código'])) ? E : M
    },
  })]
}

// ---------------------------------------------------------------------------
// Los bloques que ofrece la pantalla
// ---------------------------------------------------------------------------

export interface BloqueGerencial {
  /** Va en el nombre del archivo. */
  id: string
  label: string
  hojas: (r: ReporteGerencial) => SheetConfig[]
}

/**
 * Un bloque por sección del dashboard. `hojas` NO incluye los metadatos: los
 * agrega `hojasDeBloque`, para que ningún bloque se olvide de ponerlos.
 */
export const BLOQUES_GERENCIAL: BloqueGerencial[] = [
  { id: 'resumen', label: 'Resumen y KPIs', hojas: r => hojasResumen(r).slice(1) },
  { id: 'evolucion', label: 'Evolución', hojas: hojasEvolucion },
  { id: 'vendedores', label: 'Vendedores', hojas: hojasVendedores },
  { id: 'categorias', label: 'Categorías', hojas: hojasCategorias },
  { id: 'top-productos', label: 'Top productos', hojas: hojasTopProductos },
  { id: 'top-clientes', label: 'Top clientes', hojas: hojasTopClientes },
  { id: 'cobranza', label: 'Cobranza', hojas: hojasCobranza },
  { id: 'mermas', label: 'Mermas', hojas: hojasMermas },
  { id: 'compras', label: 'Compras', hojas: hojasCompras },
  { id: 'bonificaciones', label: 'Bonificaciones', hojas: hojasBonificaciones },
  { id: 'combos', label: 'Combos', hojas: hojasCombos },
  { id: 'alertas', label: 'Alertas', hojas: hojasAlertas },
]

/** Las hojas de un bloque, siempre con los metadatos adelante. */
export function hojasDeBloque(r: ReporteGerencial, bloque: BloqueGerencial): SheetConfig[] {
  return [hojaMetadatos(r), ...bloque.hojas(r)]
}

/** Todo junto en un archivo, con una sola hoja de metadatos. */
export function hojasTodo(r: ReporteGerencial): SheetConfig[] {
  return [hojaMetadatos(r), ...BLOQUES_GERENCIAL.flatMap(b => b.hojas(r))]
}

/**
 * `gerencial-<bloque>-<sucursal>-<desde>_<hasta>`, sin espacios y sin
 * extensión (la agrega el helper de Excel).
 */
export function nombreArchivo(r: ReporteGerencial, bloqueId: string): string {
  const sucursal = r.meta.sucursal_id === null ? 'Red' : r.meta.sucursal_nombre
  return `gerencial-${bloqueId}-${sucursal}-${r.meta.desde}_${r.meta.hasta}`.replace(/\s+/g, '_')
}
