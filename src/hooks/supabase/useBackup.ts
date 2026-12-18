import { useState } from 'react'

import { supabase } from './base'
import { fechaLocalISO, getFormaPagoDisplay } from '../../utils/formatters'
import type {
  BackupData,
  FiltrosExportacion,
  UseBackupReturnExtended,
  PedidoDB,
  PerfilDB,
  ClienteDB,
  ProductoDB
} from '../../types'
import { traerTodoVerificado } from '../../utils/paginacion'
import { PRODUCTO_COLUMNAS } from '../../lib/productoColumnas'
import { PEDIDO_ITEM_COLUMNAS } from '../../lib/pedidoItemColumnas'
import { conCostos } from '../queries/costosProductos'
import { fetchCostosPedidoItems } from '../queries/costosPedidoItems'
import { idsParaAuditoria, registrarExportacion } from '../../utils/registrarExportacion'

interface PedidoExportacion {
  id: string;
  cliente_id: string;
  cliente?: ClienteDB | null;
  transportista?: PerfilDB | null;
  usuario?: PerfilDB | null;
  estado: string;
  estado_pago?: string;
  forma_pago?: string;
  total: number;
  notas?: string | null;
  fecha_entrega?: string | null;
  fecha_entrega_programada?: string | null;
  created_at?: string;
  items?: Array<{
    cantidad: number;
    precio_unitario: number;
    subtotal?: number;
    producto?: ProductoDB | null;
  }>;
  pagos?: Array<{ forma_pago: string; monto: number }>;
}

interface InfoFiltro {
  Campo: string;
  Valor: string | number;
}

interface DatoPedido {
  'ID Pedido': string;
  'Fecha': string;
  'Hora': string;
  'Cliente': string;
  'Teléfono': string;
  'Dirección': string;
  'Zona': string;
  'Estado Pedido': string;
  'Estado Pago': string;
  'Forma de Pago': string;
  'Transportista': string;
  'Preventista': string;
  'Productos': string;
  'Cantidad Items': number;
  'Total': number;
  'Notas': string;
  'Fecha Entrega': string;
}

interface DatoItem {
  'ID Pedido': string;
  'Fecha Pedido': string;
  'Cliente': string;
  'Producto': string;
  'Código': string;
  'Categoría': string;
  'Cantidad': number;
  'Precio Unitario': number;
  'Subtotal': number;
}

interface ResumenEstado {
  Estado: string;
  Cantidad: number;
  Total: number;
}

interface ResumenPago {
  'Estado Pago': string;
  Cantidad: number;
  Total: number;
}

type BackupTipo = 'completo' | 'clientes' | 'productos' | 'pedidos';

/**
 * Baja una tabla entera para el backup y VERIFICA que esté completa.
 *
 * Un backup truncado es el peor caso de esta familia de bugs: los demás
 * muestran un número mal en una pantalla y alguien lo nota, éste produce un
 * archivo que parece bien y falla el día que hay que restaurarlo. Antes de esto
 * bajaba 1.000 de 5.555 pedidos sin ninguna señal (#523).
 *
 * El cómo está en `traerTodoVerificado`, que es donde vive la comparación
 * contra el `count` y donde está testeada.
 */
async function bajarTodoVerificado<T>(
  tabla: string,
  hacerQuery: () => { range(d: number, h: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }> },
): Promise<T[]> {
  return traerTodoVerificado<T>(hacerQuery, {
    etiqueta: `el backup de ${tabla}`,
    // El backup baja la tabla entera, así que el conteo no lleva filtros. En un
    // export filtrado el conteo tiene que repetir los mismos filtros.
    // `id` y no `*`: en productos el `*` incluye columnas de costo que
    // authenticated no puede leer (#974), y PostgREST lo expande aunque el
    // HEAD no devuelva filas — el conteo fallaba y no salía ningún backup.
    contar: () => supabase.from(tabla).select('id', { count: 'exact', head: true }),
  })
}

/**
 * Le pega a cada ítem de los pedidos su `costo_unitario_al_crear`, que no se lee
 * por REST (#1003). Lo da `costos_pedido_items()` sólo a admin y encargado: al
 * resto el ítem le queda como vino, sin esa clave (mismo criterio que
 * `conCostos` para productos).
 */
async function conCostosDeItems(pedidos: PedidoDB[]): Promise<PedidoDB[]> {
  const itemsDe = (p: PedidoDB) => (p.items || []) as Array<{ id?: string | number }>
  const ids = pedidos.flatMap(p => itemsDe(p).flatMap(i => (i.id != null ? [i.id] : [])))
  if (ids.length === 0) return pedidos
  const costos = await fetchCostosPedidoItems(ids)
  if (costos.size === 0) return pedidos
  return pedidos.map(p => ({
    ...p,
    items: itemsDe(p).map(i => {
      const costo = i.id != null ? costos.get(String(i.id)) : undefined
      return costo === undefined ? i : { ...i, costo_unitario_al_crear: costo }
    }),
  })) as PedidoDB[]
}

export function useBackup(): UseBackupReturnExtended {
  const [exportando, setExportando] = useState<boolean>(false)

  const exportarDatos = async (tipo: BackupTipo | string = 'completo'): Promise<BackupData> => {
    setExportando(true)
    try {
      const backup: BackupData = { fecha: new Date().toISOString(), tipo }
      if (tipo === 'completo' || tipo === 'clientes') {
        backup.clientes = await bajarTodoVerificado<ClienteDB>(
          'clientes',
          () => supabase.from('clientes').select('*').order('id'),
        )
      }
      if (tipo === 'completo' || tipo === 'productos') {
        // Los costos no se leen por REST (#974): los pega `conCostos`, que sólo
        // los trae para admin y encargado. Al preventista le sale sin costos.
        backup.productos = await conCostos(await bajarTodoVerificado<ProductoDB>(
          'productos',
          () => supabase.from('productos').select(PRODUCTO_COLUMNAS).order('id'),
        ))
      }
      if (tipo === 'completo' || tipo === 'pedidos') {
        // El costo de cada ítem tampoco se lee por REST (#1003): lo pega
        // `conCostosDeItems`, sólo para admin y encargado.
        backup.pedidos = await conCostosDeItems(await bajarTodoVerificado<PedidoDB>(
          'pedidos',
          () => supabase.from('pedidos').select(`*, cliente:clientes(*), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PRODUCTO_COLUMNAS})), pagos(forma_pago, monto)`).order('id'),
        ))
      }
      return backup
    } finally {
      setExportando(false)
    }
  }

  const descargarJSON = async (tipo: BackupTipo | string = 'completo'): Promise<void> => {
    const datos = await exportarDatos(tipo)
    // #1802: el backup es la exportación más grande; queda en audit_logs (sin esperar).
    const filas = Object.values(datos as unknown as Record<string, unknown>)
      .reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 0), 0)
    void registrarExportacion({ recurso: 'backup.json', formato: 'json', filas, filtros: { tipo } })
    const blob = new Blob([JSON.stringify(datos, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `backup_${tipo}_${fechaLocalISO()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const exportarPedidosExcel = async (
    pedidos: PedidoDB[],
    filtrosActivos: FiltrosExportacion = {},
    transportistas: PerfilDB[] = []
  ): Promise<void> => {
    setExportando(true)
    try {
      const estadoLabels: Record<string, string> = {
        pendiente: 'Pendiente',
        en_preparacion: 'En Preparación',
        asignado: 'En Camino',
        entregado: 'Entregado'
      }
      const estadoPagoLabels: Record<string, string> = {
        pendiente: 'Pendiente',
        parcial: 'Parcial',
        pagado: 'Pagado'
      }
      const getTransportistaNombre = (id: string | null | undefined): string | null => {
        if (!id || id === 'todos') return null
        if (id === 'sin_asignar') return 'Sin asignar'
        const t = transportistas.find(tr => tr.id === id)
        return t?.nombre || id
      }

      const infoFiltros: InfoFiltro[] = []
      infoFiltros.push({ 'Campo': 'Fecha de Exportación', 'Valor': new Date().toLocaleString('es-AR') })
      infoFiltros.push({ 'Campo': 'Total de Registros', 'Valor': pedidos.length })
      infoFiltros.push({ 'Campo': '', 'Valor': '' })
      infoFiltros.push({ 'Campo': '--- FILTROS APLICADOS ---', 'Valor': '' })

      if (filtrosActivos.estado && filtrosActivos.estado !== 'todos') {
        infoFiltros.push({ 'Campo': 'Estado del Pedido', 'Valor': estadoLabels[filtrosActivos.estado] || filtrosActivos.estado })
      }
      if (filtrosActivos.estadoPago && filtrosActivos.estadoPago !== 'todos') {
        infoFiltros.push({ 'Campo': 'Estado de Pago', 'Valor': estadoPagoLabels[filtrosActivos.estadoPago] || filtrosActivos.estadoPago })
      }
      if (filtrosActivos.transportistaId && filtrosActivos.transportistaId !== 'todos') {
        infoFiltros.push({ 'Campo': 'Transportista', 'Valor': getTransportistaNombre(filtrosActivos.transportistaId) || '' })
      }
      if (filtrosActivos.fechaDesde) {
        infoFiltros.push({ 'Campo': 'Fecha Desde', 'Valor': filtrosActivos.fechaDesde })
      }
      if (filtrosActivos.fechaHasta) {
        infoFiltros.push({ 'Campo': 'Fecha Hasta', 'Valor': filtrosActivos.fechaHasta })
      }
      if (filtrosActivos.busqueda) {
        infoFiltros.push({ 'Campo': 'Búsqueda', 'Valor': filtrosActivos.busqueda })
      }

      const hayFiltrosActivos = (filtrosActivos.estado && filtrosActivos.estado !== 'todos') ||
        (filtrosActivos.estadoPago && filtrosActivos.estadoPago !== 'todos') ||
        (filtrosActivos.transportistaId && filtrosActivos.transportistaId !== 'todos') ||
        filtrosActivos.fechaDesde || filtrosActivos.fechaHasta || filtrosActivos.busqueda

      if (!hayFiltrosActivos) {
        infoFiltros.push({ 'Campo': '(Sin filtros - Todos los pedidos)', 'Valor': '' })
      }

      const pedidosTyped = pedidos as PedidoExportacion[]

      // La zona sale de `zonas` por `zona_id` (#1336): la columna de texto
      // `clientes.zona` ya no existe. Incluye las inactivas, que un cliente puede
      // seguir teniendo. Si la consulta falla, la columna sale con '-'.
      const { data: zonasData } = await supabase.from('zonas').select('id, nombre')
      const nombreZona = new Map(
        ((zonasData ?? []) as Array<{ id: string | number; nombre: string }>).map(z => [String(z.id), z.nombre])
      )

      const datosPedidos: DatoPedido[] = pedidosTyped.map(p => ({
        'ID Pedido': p.id,
        'Fecha': new Date(p.created_at || '').toLocaleDateString('es-AR'),
        'Hora': new Date(p.created_at || '').toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }),
        'Cliente': p.cliente?.nombre_fantasia || 'Sin cliente',
        'Teléfono': p.cliente?.telefono || '-',
        'Dirección': p.cliente?.direccion || '-',
        'Zona': (p.cliente?.zona_id != null && nombreZona.get(String(p.cliente.zona_id))) || '-',
        'Estado Pedido': estadoLabels[p.estado] || p.estado,
        'Estado Pago': estadoPagoLabels[p.estado_pago || ''] || p.estado_pago || 'Pendiente',
        'Forma de Pago': getFormaPagoDisplay(p),
        'Transportista': p.transportista?.nombre || 'Sin asignar',
        'Preventista': p.usuario?.nombre || '-',
        'Productos': p.items?.map(i => `${i.producto?.nombre || 'Producto'} x${i.cantidad}`).join(', ') || '-',
        'Cantidad Items': p.items?.reduce((sum, i) => sum + i.cantidad, 0) || 0,
        'Total': p.total || 0,
        'Notas': p.notas || '-',
        'Entrega Programada': p.fecha_entrega_programada ? new Date(p.fecha_entrega_programada + 'T12:00:00').toLocaleDateString('es-AR') : '-',
        'Fecha Entrega': p.fecha_entrega ? new Date(p.fecha_entrega).toLocaleDateString('es-AR') : '-'
      }))

      const datosItems: DatoItem[] = []
      pedidosTyped.forEach(p => {
        p.items?.forEach(item => {
          datosItems.push({
            'ID Pedido': p.id,
            'Fecha Pedido': new Date(p.created_at || '').toLocaleDateString('es-AR'),
            'Cliente': p.cliente?.nombre_fantasia || 'Sin cliente',
            'Producto': item.producto?.nombre || 'Producto sin nombre',
            'Código': item.producto?.codigo || '-',
            'Categoría': item.producto?.categoria || '-',
            'Cantidad': item.cantidad,
            'Precio Unitario': item.precio_unitario || 0,
            'Subtotal': item.subtotal || (item.cantidad * item.precio_unitario) || 0
          })
        })
      })

      const resumenEstados: ResumenEstado[] = [
        { 'Estado': 'Pendiente', 'Cantidad': pedidos.filter(p => p.estado === 'pendiente').length, 'Total': pedidos.filter(p => p.estado === 'pendiente').reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado': 'En Preparación', 'Cantidad': pedidos.filter(p => p.estado === 'en_preparacion').length, 'Total': pedidos.filter(p => p.estado === 'en_preparacion').reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado': 'En Camino', 'Cantidad': pedidos.filter(p => p.estado === 'asignado').length, 'Total': pedidos.filter(p => p.estado === 'asignado').reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado': 'Entregado', 'Cantidad': pedidos.filter(p => p.estado === 'entregado').length, 'Total': pedidos.filter(p => p.estado === 'entregado').reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado': 'TOTAL', 'Cantidad': pedidos.length, 'Total': pedidos.reduce((s, p) => s + (p.total || 0), 0) }
      ]

      const resumenPagos: ResumenPago[] = [
        { 'Estado Pago': 'Pendiente', 'Cantidad': pedidos.filter(p => p.estado_pago === 'pendiente' || !p.estado_pago).length, 'Total': pedidos.filter(p => p.estado_pago === 'pendiente' || !p.estado_pago).reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado Pago': 'Parcial', 'Cantidad': pedidos.filter(p => p.estado_pago === 'parcial').length, 'Total': pedidos.filter(p => p.estado_pago === 'parcial').reduce((s, p) => s + (p.total || 0), 0) },
        { 'Estado Pago': 'Pagado', 'Cantidad': pedidos.filter(p => p.estado_pago === 'pagado').length, 'Total': pedidos.filter(p => p.estado_pago === 'pagado').reduce((s, p) => s + (p.total || 0), 0) }
      ]

      const fecha = fechaLocalISO()

      const { createMultiSheetExcel } = await import('../../utils/excel')
      await createMultiSheetExcel([
        {
          name: 'Info Exportación',
          data: infoFiltros as unknown as Record<string, unknown>[],
          columnWidths: [25, 40]
        },
        {
          name: 'Pedidos',
          data: datosPedidos as unknown as Record<string, unknown>[],
          columnWidths: [10, 12, 8, 25, 15, 35, 12, 14, 12, 16, 20, 20, 50, 12, 12, 30, 14]
        },
        {
          name: 'Detalle Items',
          data: datosItems as unknown as Record<string, unknown>[]
        },
        {
          name: 'Resumen Estados',
          data: resumenEstados as unknown as Record<string, unknown>[]
        },
        {
          name: 'Resumen Pagos',
          data: resumenPagos as unknown as Record<string, unknown>[]
        }
      ], `pedidos_${fecha}`, {
        recurso: 'pedidos.excel',
        filtros: {
          estado: filtrosActivos.estado ?? null,
          estado_pago: filtrosActivos.estadoPago ?? null,
          transportista_id: filtrosActivos.transportistaId ?? null,
          fecha_desde: filtrosActivos.fechaDesde ?? null,
          fecha_hasta: filtrosActivos.fechaHasta ?? null,
          con_busqueda: Boolean(filtrosActivos.busqueda),
          pedidos: idsParaAuditoria(pedidos.map(p => p.id)),
        },
      })
    } finally {
      setExportando(false)
    }
  }

  return { exportando, exportarDatos, descargarJSON, exportarPedidosExcel }
}
