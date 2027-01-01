/**
 * Analytics Export Service
 *
 * Genera datasets denormalizados listos para Power BI.
 * Cada función fetch retorna un array de objetos planos (una fila = un record).
 */
import { supabase } from '../lib/supabase'
import type { SheetConfig } from '../utils/excel'
import { calculateMarketBasket } from '../utils/marketBasket'
import { costoCanonicoUnitario } from '../utils/costoCanonico'
import type { ProductoCosto } from '../utils/costoCanonico'
import { traerTodo } from '../utils/paginacion'
import { ventaDePedido } from '../utils/montoMinimo'
import { VENTA_POR_ENTREGA_DESDE } from '../utils/diaDeVenta'
import { PRODUCTO_COLUMNAS } from '../lib/productoColumnas'
import { conCostos, fetchCostosProductos } from '../hooks/queries/costosProductos'
import { fetchCostosPedidoItems } from '../hooks/queries/costosPedidoItems'
import { stockBajo, stockMinimoEfectivo } from '../utils/stockMinimo'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Filas del export a BI. Este repo no tiene tipos generados de la base, así que
 * se declaran acá las columnas que el export efectivamente usa.
 */
// La zona de un cliente sale de `zonas` por `zona_id` (el embed `zona_ref`),
// no de la columna de texto `clientes.zona`, que no sigue al nombre de la zona
// y se va a borrar (#1314).
function nombreZona(cliente: Record<string, unknown> | null | undefined): unknown {
  const ref = cliente?.zona_ref as { nombre?: unknown } | null | undefined
  return ref?.nombre
}

interface ClienteBI {
  id: string
  [k: string]: unknown
}

interface ProductoBI {
  id: string
  nombre?: string | null
  codigo?: string | null
  categoria?: string | null
  precio?: number | null
  stock?: number | null
  stock_minimo?: number | null
  costo_sin_iva?: number | null
  costo_con_iva?: number | null
  costo_real?: number | null
  costo_promedio?: number | null
  impuestos_internos?: number | null
  activo?: boolean | null
}

interface ItemBI {
  producto_id: string
  cantidad?: number | null
  precio_unitario?: number | null
  subtotal?: number | null
  es_bonificacion?: boolean | null
  pedido?: unknown
}

/**
 * 'YYYY-MM-DD' (columnas `fecha`/`fecha_compra`, ambas DATE) parseado a
 * mediodía local en vez de medianoche UTC: si no, en cualquier zona UTC- este
 * mismo archivo movería la fila un día para atrás al leer año/mes/día de la
 * semana, el mismo bug de fondo que documenta `parseDateSafe` en formatters.ts.
 */
function parseFechaSegura(fecha: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(fecha) ? `${fecha}T12:00:00` : fecha)
}

function formatDate(iso: string) {
  const d = parseFechaSegura(iso)
  return {
    fecha: d.toLocaleDateString('es-AR'),
    año: d.getFullYear(),
    mes: d.getMonth() + 1,
    mes_nombre: d.toLocaleDateString('es-AR', { month: 'long' }),
    dia_semana: d.toLocaleDateString('es-AR', { weekday: 'long' }),
  }
}

/**
 * Vale blanco (VB): consumo interno a costo hacia una empresa propia. NO es venta, así que
 * los datasets que agregan "ventas" (clientes, productos, canasta) lo dejan afuera. Sólo
 * Ventas_Detallado lo conserva —con la columna `tipo_factura` para poder distinguirlo
 * en BI—. `tipo_factura` es nullable (default 'ZZ'): sólo 'VB' exacto se excluye.
 */
function esValeBlanco(p: { tipo_factura?: unknown } | null | undefined): boolean {
  return p?.tipo_factura === 'VB'
}

/**
 * La venta de CLAUDE.md (migs 241 y 318): entregado, sin canjes (`canal <>
 * 'cambio'`, comanda de total 0) y sin vales blancos, por `dia_venta` (#1891), con
 * el monto de `ventaDePedido` (sin el envío). La atribución a `usuario_id` no
 * entra: Clientes, Productos y Canasta agregan por cliente y por producto, no
 * por vendedor. Las consultas ya filtran estado y canal server-side; esto queda
 * como defensa.
 */
function esVenta(p: { estado?: unknown; canal?: unknown; tipo_factura?: unknown } | null | undefined): boolean {
  return p?.estado === 'entregado' && p.canal !== 'cambio' && !esValeBlanco(p)
}

function safe(val: unknown, fallback: string | number = ''): string | number {
  return val == null ? fallback : (val as string | number)
}

/**
 * `select` de pedidos para Ventas_Detallado. El embed de `productos` trae sólo
 * `impuestos_internos` de lo que usa la cascada: los costos no se leen por REST
 * (#974) y se cruzan después con `costos_productos()` (ver
 * `fetchVentasDetallado`). El ítem tampoco trae `costo_unitario_al_crear`
 * (#1003): el snapshot de la venta sale de `costos_pedido_items()`.
 *
 * El parser de tipos de supabase-js no puede resolver un embed anidado
 * (`productos(...)`) armado con interpolación: con el string inline tira
 * `ParserError`, y hasta ensanchado a `string` cae al tipo `GenericStringError`
 * — ninguno de los dos es un `Record<string, unknown>`. Por eso el `.select()`
 * de abajo castea el resultado: la fila real la sigue determinando esta
 * columna, el cast es sólo para que tsc no pelee con un `select` dinámico que
 * supabase-js no soporta tipar.
 */
const SELECT_VENTAS: string = `
  id,
  fecha,
  dia_venta,
  estado,
  estado_pago,
  forma_pago,
  tipo_factura,
  total,
  usuario_id,
  transportista_id,
  cliente:clientes(id, nombre_fantasia, razon_social, zona_ref:zonas(nombre), cuit),
  items:pedido_items(
    id,
    cantidad,
    precio_unitario,
    subtotal,
    producto:productos(id, nombre, codigo, categoria, impuestos_internos)
  )
`

// ---------------------------------------------------------------------------
// Dataset 1: Ventas Detallado (fact table)
// ---------------------------------------------------------------------------

export async function fetchVentasDetallado(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  const pedidos = await traerTodo<Record<string, unknown>>(
    () => (supabase
      .from('pedidos')
      .select(SELECT_VENTAS)
      // `dia_venta` lo calcula la base: la entrega o, sin entregar, la fecha del
      // pedido (#1891). created_at es sólo de auditoría (mig 029).
      .gte('dia_venta', desde)
      .lte('dia_venta', hasta)
      .order('dia_venta', { ascending: false })
      .order('id')) as any,
    // Un mes típico ya son ~1.064 pedidos: sin paginar el export a BI salía
    // truncado y con forma de archivo oficial.
    { etiqueta: 'ventas' },
  )

  // Los costos vivos del producto, que el embed ya no trae (#974). Export de
  // admin: se piden los de los productos que aparecen en las ventas.
  const idsVendidos: Array<string | number> = []
  for (const p of pedidos || []) {
    for (const item of (p.items || []) as Array<Record<string, unknown>>) {
      const prod = item.producto as { id?: string | number } | null
      if (prod?.id != null) idsVendidos.push(prod.id)
    }
  }
  const costos = await fetchCostosProductos(idsVendidos)

  // El snapshot de costo de cada línea vendida (#1003): tampoco viene en el
  // embed. Sin fila (ítem sin snapshot) cae a la cascada del producto.
  const idsItems: Array<string | number> = []
  for (const p of pedidos || []) {
    for (const item of (p.items || []) as Array<Record<string, unknown>>) {
      if (item.id != null) idsItems.push(item.id as string | number)
    }
  }
  const costosItems = await fetchCostosPedidoItems(idsItems)

  // Fetch perfiles separately (FK join pedidos->perfiles doesn't work reliably)
  const perfilIds = new Set<string>()
  for (const p of pedidos || []) {
    if (p.usuario_id) perfilIds.add(p.usuario_id as string)
    if (p.transportista_id) perfilIds.add(p.transportista_id as string)
  }

  let perfilesMap: Record<string, string> = {}
  if (perfilIds.size > 0) {
    const { data: perfiles } = await supabase
      .from('perfiles')
      .select('id, nombre')
      .in('id', Array.from(perfilIds))
    if (perfiles) {
      perfilesMap = Object.fromEntries(perfiles.map(p => [p.id, p.nombre]))
    }
  }

  const rows: Record<string, unknown>[] = []

  for (const p of pedidos || []) {
    const cliente = p.cliente as unknown as Record<string, unknown> | null
    const items = (p.items || []) as Array<Record<string, unknown>>

    for (const item of items) {
      const embed = item.producto as Record<string, unknown> | null
      const producto: Record<string, unknown> | null =
        embed ? { ...embed, ...costos.get(String(embed.id)) } : null
      // Costo canónico (mig 130): el mismo COALESCE que el reporte gerencial.
      // Antes se salteaba costo_promedio y caía a costo_con_iva, que es el
      // costo FINANCIERO (IVA adentro): inflaba el costo y hundía el margen.
      const costoUnitario = costoCanonicoUnitario(
        costosItems.get(String(item.id)) ?? null,
        producto as ProductoCosto | null
      )
      const precioUnitario = Number(item.precio_unitario || 0)
      const cantidad = Number(item.cantidad || 0)
      const subtotal = Number(item.subtotal || precioUnitario * cantidad)
      const costoTotal = costoUnitario * cantidad
      const margenTotal = subtotal - costoTotal

      const dt = formatDate(String(p.dia_venta))

      rows.push({
        pedido_id: p.id,
        fecha: dt.fecha,
        año: dt.año,
        mes: dt.mes,
        mes_nombre: dt.mes_nombre,
        dia_semana: dt.dia_semana,
        fecha_pedido: formatDate(String(p.fecha)).fecha,
        cliente_id: safe(cliente?.id),
        cliente_nombre: safe(cliente?.nombre_fantasia),
        cliente_zona: safe(nombreZona(cliente)),
        cliente_cuit: safe(cliente?.cuit),
        producto_id: safe(producto?.id),
        producto_nombre: safe(producto?.nombre),
        producto_codigo: safe(producto?.codigo),
        producto_categoria: safe(producto?.categoria),
        cantidad,
        precio_unitario: precioUnitario,
        subtotal,
        costo_unitario: costoUnitario,
        costo_total: costoTotal,
        margen_unitario: precioUnitario - costoUnitario,
        margen_total: margenTotal,
        margen_porcentaje: subtotal > 0 ? Number(((margenTotal / subtotal) * 100).toFixed(2)) : 0,
        estado_pedido: p.estado,
        estado_pago: safe(p.estado_pago),
        forma_pago: safe(p.forma_pago),
        // ZZ / FC / VB. VB = consumo interno a costo (no es venta): quien arma la
        // métrica de ventas en BI lo filtra por acá.
        tipo_factura: safe(p.tipo_factura, 'ZZ'),
        preventista: perfilesMap[p.usuario_id as string] || 'N/A',
        transportista: perfilesMap[p.transportista_id as string] || 'Sin asignar',
      })
    }
  }

  return rows
}

// ---------------------------------------------------------------------------
// Dataset 2: Clientes (dimension)
// ---------------------------------------------------------------------------

export async function fetchClientesDimension(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  type PedidoVentaBI = {
    cliente_id: string
    total: number
    fecha: string
    tipo_factura?: string | null
    cargo_envio?: number | null
    estado?: string | null
    canal?: string | null
  }
  const [clientes, pedidosPeriodo, ventasHistoricas] = await Promise.all([
    traerTodo<ClienteBI>(
      () => supabase.from('clientes').select('*, zona_ref:zonas(nombre)').order('id'),
      { etiqueta: 'clientes' },
    ),
    traerTodo<PedidoVentaBI>(
      () => supabase
        .from('pedidos')
        // El mismo día de venta que los reportes (#1891).
        .select('id, cliente_id, total, cargo_envio, fecha, tipo_factura, estado, canal')
        .eq('estado', 'entregado')
        .neq('canal', 'cambio')
        .gte('dia_venta', desde)
        .lte('dia_venta', hasta)
        .order('id'),
      { etiqueta: 'pedidos por cliente' },
    ),
    // La última compra se mide contra TODA la historia, no contra el período
    // (#1263): con la ventana, un export de un mes marcaba "Nuevo" a todo
    // cliente que no compró ese mes, o sea a casi toda la cartera. Cada cuánto
    // compra va por la fecha del pedido, como en la ficha.
    traerTodo<Omit<PedidoVentaBI, 'total' | 'cargo_envio'>>(
      () => supabase
        .from('pedidos')
        .select('id, cliente_id, fecha, tipo_factura, estado, canal')
        .eq('estado', 'entregado')
        .neq('canal', 'cambio')
        .order('id'),
      { etiqueta: 'historial de ventas' },
    ),
  ])

  // Sólo ventas (#1263): antes contaba cancelados, pendientes y canjes; sólo
  // sacaba los VB (consumo interno: no es compra del cliente).
  const pedidosPorCliente = new Map<string, Array<{ total: number; fecha: string }>>()
  for (const p of pedidosPeriodo) {
    if (!esVenta(p)) continue
    const arr = pedidosPorCliente.get(String(p.cliente_id)) || []
    arr.push({ total: ventaDePedido(p), fecha: p.fecha })
    pedidosPorCliente.set(String(p.cliente_id), arr)
  }

  const ultimaVenta = new Map<string, number>()
  for (const p of ventasHistoricas) {
    if (!esVenta(p) || !p.fecha) continue
    const t = parseFechaSegura(p.fecha).getTime()
    const clave = String(p.cliente_id)
    if (t > (ultimaVenta.get(clave) ?? -Infinity)) ultimaVenta.set(clave, t)
  }

  const now = Date.now()

  return clientes.map(c => {
    const pedidos = pedidosPorCliente.get(String(c.id)) || []
    const totalCompras = pedidos.reduce((s, p) => s + (p.total || 0), 0)
    const cantidadPedidos = pedidos.length

    const ultimo = ultimaVenta.get(String(c.id))
    const diasDesdeUltimo: number | null = ultimo === undefined ? null : Math.floor((now - ultimo) / 86400000)

    const segmento = totalCompras > 100000 ? 'Alto' : totalCompras > 50000 ? 'Medio' : 'Bajo'
    const actividad = diasDesdeUltimo === null
      ? 'Nuevo'
      : diasDesdeUltimo > 90
        ? 'Inactivo'
        : diasDesdeUltimo > 30
          ? 'En riesgo'
          : 'Activo'

    return {
      id: c.id,
      nombre_fantasia: safe(c.nombre_fantasia),
      razon_social: safe(c.razon_social),
      cuit: safe(c.cuit),
      direccion: safe(c.direccion),
      telefono: safe(c.telefono),
      email: safe(c.email),
      zona: safe(nombreZona(c)),
      latitud: c.latitud ?? '',
      longitud: c.longitud ?? '',
      limite_credito: c.limite_credito ?? 0,
      saldo_cuenta: c.saldo_cuenta ?? 0,
      activo: c.activo !== false ? 'Si' : 'No',
      total_compras: totalCompras,
      cantidad_pedidos: cantidadPedidos,
      ticket_promedio: cantidadPedidos > 0 ? Number((totalCompras / cantidadPedidos).toFixed(2)) : 0,
      dias_desde_ultimo_pedido: diasDesdeUltimo ?? 'N/A',
      segmento_valor: segmento,
      estado_actividad: actividad,
    }
  })
}

// ---------------------------------------------------------------------------
// Dataset 3: Productos (dimension)
// ---------------------------------------------------------------------------

export async function fetchProductosDimension(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  // `pedido_items` son ~18.800 filas y un mes son varios miles: era el que más
  // truncaba de todo el export.
  const [productosSinCosto, items] = await Promise.all([
    traerTodo<ProductoBI>(
      () => supabase.from('productos').select(PRODUCTO_COLUMNAS).order('id'),
      { etiqueta: 'productos' },
    ),
    traerTodo<ItemBI>(
      () => supabase
        .from('pedido_items')
        .select('producto_id, cantidad, precio_unitario, subtotal, es_bonificacion, pedido:pedidos!inner(dia_venta, estado, canal, tipo_factura)')
        .gte('pedido.dia_venta', desde)
        .lte('pedido.dia_venta', hasta)
        // Sólo ventas: entregado y sin canjes. cancelar_pedido (mig 175) deja
        // los items intactos, y lo pendiente o un canje inflaban unidades,
        // ingresos y días con venta, o sea la rotación.
        .eq('pedido.estado', 'entregado')
        .neq('pedido.canal', 'cambio')
        // Regalo de promoción: no es venta y además viene en otra unidad
        // (fracción vs. fardo) — metricasDashboard.ts hace lo mismo para el
        // dashboard. `is.null` cubre los items de antes de que existiera la
        // columna: `.eq('es_bonificacion', false)` los hubiese excluido también.
        .or('es_bonificacion.is.null,es_bonificacion.eq.false')
        .order('id'),
      { etiqueta: 'ítems vendidos' },
    ),
  ])

  // Los costos no se leen por REST (#974): los pega la RPC (admin y encargado).
  const productos = await conCostos(productosSinCosto)

  const ventasPorProducto = new Map<string, { cantidad: number; ingresos: number; dias: Set<string> }>()
  for (const item of items) {
    // La query ya filtra estado, canal y bonificaciones server-side (arriba);
    // el filtro queda acá como defensa, igual que metricasDashboard.ts.
    const pedido = item.pedido as unknown as Record<string, unknown> | null
    if (!esVenta(pedido)) continue // también saca el VB: consumo interno, no venta del producto
    if (item.es_bonificacion) continue

    const existing = ventasPorProducto.get(item.producto_id) || { cantidad: 0, ingresos: 0, dias: new Set<string>() }
    existing.cantidad += item.cantidad || 0
    existing.ingresos += item.subtotal || (item.precio_unitario || 0) * (item.cantidad || 0)
    if (pedido?.dia_venta) {
      existing.dias.add(String(pedido.dia_venta))
    }
    ventasPorProducto.set(item.producto_id, existing)
  }

  return productos.map(p => {
    const ventas = ventasPorProducto.get(p.id) || { cantidad: 0, ingresos: 0, dias: new Set() }
    // Costo canónico (mig 130) SIN snapshot: esta hoja agrega por producto
    // sobre todo el período, así que no hay un `costo_unitario_al_crear` único
    // que congelar. El margen de acá vale el costo de HOY: para recomputarlo
    // línea por línea con el costo congelado está la hoja Ventas_Detallado, y
    // por eso se exporta también costo_promedio.
    const costoUnitario = costoCanonicoUnitario(null, p as ProductoCosto)
    const costoTotal = costoUnitario * ventas.cantidad
    const margenTotal = ventas.ingresos - costoTotal

    const diasConVentas = ventas.dias.size
    const rotacion = diasConVentas > 0 ? ventas.cantidad / diasConVentas : 0
    const stockDias = rotacion > 0 ? (p.stock || 0) / rotacion : 999

    return {
      id: p.id,
      codigo: safe(p.codigo),
      nombre: p.nombre,
      categoria: safe(p.categoria),
      precio: p.precio,
      stock: p.stock ?? 0,
      stock_minimo: stockMinimoEfectivo(p.stock_minimo),
      costo_sin_iva: p.costo_sin_iva ?? 0,
      costo_con_iva: p.costo_con_iva ?? 0,
      costo_real: p.costo_real ?? 0,
      costo_promedio: p.costo_promedio ?? 0,
      costo_unitario_usado: costoUnitario,
      activo: p.activo !== false ? 'Si' : 'No',
      total_vendido: ventas.cantidad,
      total_ingresos: Number(ventas.ingresos.toFixed(2)),
      margen_total: Number(margenTotal.toFixed(2)),
      margen_porcentaje: ventas.ingresos > 0 ? Number(((margenTotal / ventas.ingresos) * 100).toFixed(2)) : 0,
      rotacion_diaria: Number(rotacion.toFixed(2)),
      stock_dias: stockDias >= 999 ? 'N/A' : Number(stockDias.toFixed(1)),
      estado_stock: stockBajo(p.stock, p.stock_minimo) ? 'Bajo' : 'OK',
      velocidad_venta: rotacion > 10 ? 'Rapida' : rotacion > 3 ? 'Media' : 'Lenta',
    }
  })
}

// ---------------------------------------------------------------------------
// Dataset 4: Compras (fact)
// ---------------------------------------------------------------------------

export async function fetchComprasFact(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  // Paginado como los otros datasets del export. Hoy son 158 compras en toda
  // la vida del proyecto, muy lejos del tope: se pagina igual porque un export
  // a BI que trunca no avisa, y las tres consultas de este archivo tienen que
  // dar la misma garantia. El desempate por `id` va porque `fecha_compra` no
  // es unica.
  const data = await traerTodo<Record<string, unknown> & { fecha_compra: string }>(
    () => supabase
    .from('compras')
    .select(`
      id,
      fecha_compra,
      total,
      estado,
      tipo_factura,
      letra_comprobante,
      subtotal,
      iva,
      impuestos_internos,
      percepcion_iva,
      percepcion_iibb,
      no_gravado,
      bonificaciones,
      proveedor:proveedores(nombre, cuit),
      items:compra_items(
        cantidad,
        costo_unitario,
        bonificacion,
        subtotal,
        porcentaje_iva,
        condicion_iva,
        costo_neto_unitario,
        costo_real_unitario,
        producto:productos(nombre, codigo, categoria)
      )
    `)
    // compras.fecha_compra es la fecha de la compra (mig 029 la usa el bot);
    // created_at es sólo de auditoría y no es la que ve el resto de la app.
    .gte('fecha_compra', desde)
    .lte('fecha_compra', hasta)
    .order('fecha_compra', { ascending: false })
    .order('id'),
    { etiqueta: 'compras' },
  )

  const rows: Record<string, unknown>[] = []

  for (const compra of data || []) {
    const proveedor = compra.proveedor as unknown as Record<string, unknown> | null
    const items = (compra.items || []) as Array<Record<string, unknown>>

    for (const item of items) {
      const producto = item.producto as Record<string, unknown> | null
      rows.push({
        compra_id: compra.id,
        fecha: parseFechaSegura(compra.fecha_compra).toLocaleDateString('es-AR'),
        proveedor_nombre: safe(proveedor?.nombre),
        proveedor_cuit: safe(proveedor?.cuit),
        producto_nombre: safe(producto?.nombre),
        producto_codigo: safe(producto?.codigo),
        producto_categoria: safe(producto?.categoria),
        cantidad: item.cantidad,
        costo_unitario: item.costo_unitario,
        bonificacion: item.bonificacion ?? 0,
        // Único lugar fuera del modal donde se ve el detalle fiscal por línea:
        // con facturas mixtas hace falta para poder armar el libro IVA a mano.
        condicion_iva: safe(item.condicion_iva) || 'gravado',
        porcentaje_iva: item.porcentaje_iva ?? '',
        costo_neto_unitario: item.costo_neto_unitario ?? '',
        costo_real_unitario: item.costo_real_unitario ?? '',
        subtotal: item.subtotal,
        estado: safe(compra.estado),
        tipo_factura: safe(compra.tipo_factura),
        // mig 293. Para el libro IVA: sólo A y M dan crédito fiscal.
        letra_comprobante: safe(compra.letra_comprobante),
        compra_subtotal: compra.subtotal ?? 0,
        compra_iva: compra.iva ?? 0,
        compra_impuestos_internos: compra.impuestos_internos ?? 0,
        compra_percepcion_iva: compra.percepcion_iva ?? 0,
        compra_percepcion_iibb: compra.percepcion_iibb ?? 0,
        compra_no_gravado: compra.no_gravado ?? 0,
        // mig 195. Sin esta columna el total exportado no se puede reconstruir
        // desde el desglose: la bonificación general no es un renglón.
        compra_bonificaciones: compra.bonificaciones ?? 0,
      })
    }
  }

  return rows
}

// ---------------------------------------------------------------------------
// Dataset 5: Cobranzas (fact)
// ---------------------------------------------------------------------------

export async function fetchCobranzasFact(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  // ~1.208 pagos en un solo mes: también pasaba el tope.
  // `fecha` (DATE, en hora argentina — migs 230/231) es la fecha del pago;
  // `created_at` es cuándo se cargó, que es otra cosa (mismo criterio que las
  // otras hojas: ver el comentario de parseFechaSegura más arriba).
  const data = await traerTodo<Record<string, unknown>>(
    () => supabase
      .from('pagos')
      .select(`
        id,
        fecha,
        monto,
        forma_pago,
        referencia,
        notas,
        cliente:clientes(id, nombre_fantasia, zona_ref:zonas(nombre)),
        pedido_id
      `)
      .gte('fecha', desde)
      .lte('fecha', hasta)
      .order('fecha', { ascending: false })
      .order('id'),
    { etiqueta: 'cobranzas' },
  )

  return data.map(pago => {
    const cliente = pago.cliente as unknown as Record<string, unknown> | null
    return {
      pago_id: pago.id,
      fecha: parseFechaSegura(String(pago.fecha)).toLocaleDateString('es-AR'),
      cliente_id: safe(cliente?.id),
      cliente_nombre: safe(cliente?.nombre_fantasia),
      cliente_zona: safe(nombreZona(cliente)),
      monto: pago.monto,
      forma_pago: safe(pago.forma_pago),
      referencia: safe(pago.referencia),
      notas: safe(pago.notas),
      pedido_asociado: safe(pago.pedido_id, 'N/A'),
    }
  })
}

// ---------------------------------------------------------------------------
// Dataset 6: Canasta de Productos (market basket)
// ---------------------------------------------------------------------------

export async function fetchCanastaProductos(
  desde: string,
  hasta: string
): Promise<Record<string, unknown>[]> {
  // Fetch pedidos and all productos in parallel
  const [pedidosCanasta, productosCanasta] = await Promise.all([
    traerTodo<{ id: string; tipo_factura?: string | null; estado?: string | null; canal?: string | null; items: { producto_id: string }[] }>(
      () => supabase
        .from('pedidos')
        .select('id, tipo_factura, estado, canal, items:pedido_items(producto_id)')
        // Sólo ventas (#1263): `cancelar_pedido` deja los ítems (mig 175), así
        // que sin esto un cancelado seguía armando canastas.
        .eq('estado', 'entregado')
        .neq('canal', 'cambio')
        .gte('dia_venta', desde)
        .lte('dia_venta', hasta)
        .order('id'),
      { etiqueta: 'pedidos para canasta' },
    ),
    traerTodo<{ id: string; nombre: string; codigo: string }>(
      () => supabase.from('productos').select('id, nombre, codigo').order('id'),
      { etiqueta: 'productos' },
    ),
  ])

  // Un vale blanco, un canje o un pedido no entregado no es una compra: no arma canastas.
  const pedidosVenta = pedidosCanasta.filter(esVenta)
  if (pedidosVenta.length === 0) return []

  const pairs = calculateMarketBasket(
    pedidosVenta.map(p => ({ items: (p.items || []) as Array<{ producto_id: string }> })),
    2
  )

  if (pairs.length === 0) return []

  // Build name lookup from all productos
  const names = new Map(productosCanasta.map(p => [p.id, p]))

  return pairs.map(pair => ({
    producto_a_id: pair.producto_a,
    producto_a_nombre: names.get(pair.producto_a)?.nombre || pair.producto_a,
    producto_a_codigo: names.get(pair.producto_a)?.codigo || '',
    producto_b_id: pair.producto_b,
    producto_b_nombre: names.get(pair.producto_b)?.nombre || pair.producto_b,
    producto_b_codigo: names.get(pair.producto_b)?.codigo || '',
    veces_comprados_juntos: pair.frecuencia,
    confianza_porcentaje: Number(pair.confianza.toFixed(1)),
    lift: Number(pair.lift.toFixed(2)),
    recomendacion: pair.lift > 1.5 ? 'Fuerte' : pair.lift > 1 ? 'Moderada' : 'Debil',
  }))
}

// ---------------------------------------------------------------------------
// Orchestrator: exportarBI
// ---------------------------------------------------------------------------

export async function exportarBI(desde: string, hasta: string): Promise<void> {
  const [ventas, clientes, productos, compras, cobranzas, canasta] = await Promise.all([
    fetchVentasDetallado(desde, hasta),
    fetchClientesDimension(desde, hasta),
    fetchProductosDimension(desde, hasta),
    fetchComprasFact(desde, hasta),
    fetchCobranzasFact(desde, hasta),
    fetchCanastaProductos(desde, hasta),
  ])

  const info: Record<string, unknown>[] = [
    { Campo: 'Fecha de exportacion', Valor: new Date().toLocaleString('es-AR') },
    { Campo: 'Periodo desde', Valor: desde },
    { Campo: 'Periodo hasta', Valor: hasta },
    {
      Campo: 'Criterio de fecha',
      Valor: 'Ventas/Clientes/Productos/Canasta van por la fecha de entrega; lo que falta entregar y los '
        + `pedidos anteriores al ${VENTA_POR_ENTREGA_DESDE}, por la del pedido (columna fecha_pedido). Compras va por `
        + 'compras.fecha_compra y Cobranzas por pagos.fecha',
    },
    {
      Campo: 'Criterio de venta',
      Valor: 'Clientes, Productos y Canasta cuentan sólo ventas: pedidos entregados, sin canjes ni vales '
        + 'blancos. Clientes mide el monto sin el envío y Productos deja afuera los regalos de promoción. '
        + 'En Clientes, estado_actividad y dias_desde_ultimo_pedido miran la '
        + 'última venta de toda la historia, no sólo la del período, en la fecha en que se pidió. Ventas_Detallado trae todos los '
        + 'estados (filtrar por estado_pedido)',
    },
    { Campo: 'Filas en Ventas_Detallado', Valor: ventas.length },
    { Campo: 'Total Clientes', Valor: clientes.length },
    { Campo: 'Total Productos', Valor: productos.length },
    { Campo: 'Filas en Compras', Valor: compras.length },
    { Campo: 'Filas en Cobranzas', Valor: cobranzas.length },
    { Campo: 'Pares en Canasta', Valor: canasta.length },
    { Campo: '', Valor: '' },
    { Campo: 'Power BI - Paso 1', Valor: 'Obtener datos > Excel > seleccionar este archivo' },
    { Campo: 'Power BI - Paso 2', Valor: 'Importar todas las hojas excepto Info_Exportacion' },
    { Campo: 'Power BI - Paso 3', Valor: 'Crear relacion: Ventas_Detallado.cliente_id -> Clientes.id' },
    { Campo: 'Power BI - Paso 4', Valor: 'Crear relacion: Ventas_Detallado.producto_id -> Productos.id' },
    { Campo: 'Power BI - Paso 5', Valor: 'Usar Clientes.latitud/longitud para mapa de calor' },
  ]

  const sheets: SheetConfig[] = [
    { name: 'Info_Exportacion', data: info, columnWidths: [30, 70] },
    { name: 'Ventas_Detallado', data: ventas },
    { name: 'Clientes', data: clientes },
    { name: 'Productos', data: productos },
    { name: 'Compras', data: compras },
    { name: 'Cobranzas', data: cobranzas },
    { name: 'Canasta_Productos', data: canasta },
  ]

  const filename = `BI_Export_${desde}_${hasta}`
  const { createMultiSheetExcel } = await import('../utils/excel')
  await createMultiSheetExcel(sheets, filename, { recurso: 'reporte.analytics', filtros: { reporte: 'bi', desde, hasta } })
}
