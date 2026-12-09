import { useState, useCallback } from 'react'
import { supabase } from './base'
import { fechaLocalISO } from '../../utils/formatters'
import { redondeoDeRecorrido, type ParadaConPagos } from '../../utils/redondeoCobrado'
import type {
  RecorridoDBExtended,
  RecorridoParada,
  EstadisticasRecorridos,
  EstadisticaTransportista,
  TransportistaBasic,
  UseRecorridosReturnExtended
} from '../../types'

interface RecorridoActual {
  id: string;
}

interface RecorridoRaw {
  id: string;
  transportista_id: string;
  fecha: string;
  pedidos_json?: Array<{ pedido_id: string; orden_entrega: number }>;
  estado?: string;
  total_pedidos?: number;
  pedidos_entregados?: number;
  total_facturado?: number;
  total_cobrado?: number;
  distancia_total?: number;
  duracion_total?: number;
  completed_at?: string | null;
  created_at?: string;
  polylines?: string[] | null;
  transportista?: TransportistaBasic | null;
  recorrido_pedidos?: Array<{
    id: string;
    orden_entrega?: number;
    estado_entrega?: string;
    hora_entrega?: string | null;
    pedido?: Record<string, unknown> | null;
  }>;
}

// SELECT con joins: trae transportista y las paradas (recorrido_pedidos) con
// su pedido y cliente embebidos en UNA sola query. Antes se hacía select('*')
// sin joins (la vista esperaba recorrido.pedidos y nunca llegaba) más un N+1
// de perfiles por recorrido.
const RECORRIDO_SELECT = `*,
  transportista:perfiles!transportista_id(id, nombre),
  recorrido_pedidos(id, orden_entrega, estado_entrega, hora_entrega,
    pedido:pedidos(id, estado, estado_pago, total, monto_pagado, tipo_factura, notas,
      cliente:clientes(nombre_fantasia, direccion, telefono, latitud, longitud),
      items:pedido_items(id),
      pagos(forma_pago, monto, redondeo, de_saldo_a_favor, nota_credito_id)))`

// Mapea la fila cruda al shape que espera VistaRecorridos (recorrido.pedidos)
function mapRecorrido(r: RecorridoRaw): RecorridoDBExtended {
  const pedidos = (r.recorrido_pedidos || [])
    .slice()
    .sort((a, b) => (a.orden_entrega || 999) - (b.orden_entrega || 999))
    .map((rp): RecorridoParada => ({
      pedido_id: rp.pedido ? String((rp.pedido as { id?: unknown }).id ?? '') : undefined,
      orden_entrega: rp.orden_entrega,
      estado_entrega: rp.estado_entrega,
      hora_entrega: rp.hora_entrega,
      pedido: rp.pedido as RecorridoParada['pedido'],
    }))
  const { recorrido_pedidos: _omit, ...rest } = r
  return { ...rest, pedidos } as RecorridoDBExtended
}

export function useRecorridos(): UseRecorridosReturnExtended {
  const [recorridos, setRecorridos] = useState<RecorridoDBExtended[]>([])
  // Lo seteaba sólo crearRecorrido, que se fue con la mig 314 (#1019): la RPC
  // crear_recorrido ya no es ejecutable por authenticated. Queda en null.
  const [recorridoActual] = useState<RecorridoActual | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  // La última carga falló (error del server o timeout). Sin esto la lista quedaba
  // en [] y la pantalla decía «No hay recorridos registrados para esta fecha»
  // como si no hubiera rutas, cuando en realidad no se pudo ver ninguna (#1549).
  const [falloLaCarga, setFalloLaCarga] = useState<boolean>(false)

  // Funcion auxiliar para fetch con timeout
  const fetchConTimeout = async <T>(
    queryPromise: PromiseLike<T>,
    timeoutMs: number = 10000
  ): Promise<T> => {
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Timeout')), timeoutMs)
    )
    return Promise.race([queryPromise, timeoutPromise])
  }

  // Fetch compartido: una sola query con joins (transportista + paradas)
  const fetchRecorridosDeFecha = useCallback(async (fecha: string): Promise<RecorridoDBExtended[]> => {
    setLoading(true)
    setFalloLaCarga(false)
    try {
      const query = supabase
        .from('recorridos')
        .select(RECORRIDO_SELECT)
        .eq('fecha', fecha)
        // Ocultar canceladas: con la edición in-place (mig 088) ya no se generan,
        // pero pueden existir históricas del flujo viejo (cancelar + recrear) y
        // confundían al mostrar dos rutas del mismo transportista el mismo día.
        .neq('estado', 'cancelado')
        .order('created_at', { ascending: false })

      const { data, error } = await fetchConTimeout(query, 8000)

      if (error) {
        setRecorridos([])
        setFalloLaCarga(true)
        return []
      }

      const mapped = ((data || []) as unknown as RecorridoRaw[]).map(mapRecorrido)
      setRecorridos(mapped)
      return mapped
    } catch {
      setRecorridos([])
      setFalloLaCarga(true)
      return []
    } finally {
      setLoading(false)
    }
  }, [])

  // Obtener recorridos del dia
  const fetchRecorridosHoy = useCallback(async (): Promise<RecorridoDBExtended[]> => {
    return fetchRecorridosDeFecha(fechaLocalISO())
  }, [fetchRecorridosDeFecha])

  // Obtener recorridos por fecha
  const fetchRecorridosPorFecha = useCallback(async (fecha: string): Promise<RecorridoDBExtended[]> => {
    return fetchRecorridosDeFecha(fecha)
  }, [fetchRecorridosDeFecha])

  // (`completarRecorrido` se fue, Fr-B13: nadie lo llamaba y escribía `recorridos.estado` por REST.)

  // Obtener resumen de recorridos para estadisticas.
  // useCallback: si no, su referencia cambia en cada render y dispara un loop
  // infinito de fetches en RecorridosContainer (la tenía en las deps de un
  // useEffect vía cargarRecorridos) → ERR_INSUFFICIENT_RESOURCES.
  const getEstadisticasRecorridos = useCallback(async (
    fechaDesde: string,
    fechaHasta: string
  ): Promise<EstadisticasRecorridos> => {
    try {
      const query = supabase
        .from('recorridos')
        .select(`
          *,
          transportista:perfiles!transportista_id(id, nombre),
          recorrido_pedidos(estado_entrega,
            pedido:pedidos(estado, tipo_factura, pagos(redondeo, de_saldo_a_favor, nota_credito_id)))
        `)
        // Los cancelados no cuentan, como en la lista (`fetchRecorridosDeFecha`): dos pantallas
        // con dos números distintos para el mismo rango (Fr-B3).
        .neq('estado', 'cancelado')
        .gte('fecha', fechaDesde)
        .lte('fecha', fechaHasta)

      const { data, error } = await query
      if (error) throw error

      const dataTyped = (data || []) as RecorridoRaw[]

      // Agrupar por transportista
      const porTransportista: Record<string, EstadisticaTransportista> = {}
      dataTyped.forEach(r => {
        const tid = r.transportista_id
        if (!porTransportista[tid]) {
          porTransportista[tid] = {
            transportista: r.transportista || null,
            recorridos: 0,
            pedidosTotales: 0,
            pedidosEntregados: 0,
            totalFacturado: 0,
            totalCobrado: 0,
            totalRedondeo: 0,
            distanciaTotal: 0
          }
        }
        porTransportista[tid].recorridos += 1
        porTransportista[tid].pedidosTotales += r.total_pedidos || 0
        porTransportista[tid].pedidosEntregados += r.pedidos_entregados || 0
        porTransportista[tid].totalFacturado += r.total_facturado || 0
        porTransportista[tid].totalCobrado += r.total_cobrado || 0
        porTransportista[tid].totalRedondeo = (porTransportista[tid].totalRedondeo ?? 0)
          + redondeoDeRecorrido((r.recorrido_pedidos ?? []) as ParadaConPagos[])
        porTransportista[tid].distanciaTotal += r.distancia_total || 0
      })

      return {
        total: dataTyped.length,
        porTransportista: Object.values(porTransportista)
      }
    } catch {
      // Se devuelve vacío como siempre, pero se avisa: `{ total: 0 }` no es «no hubo
      // recorridos» (#1549).
      setFalloLaCarga(true)
      return { total: 0, porTransportista: [] }
    }
  }, [])

  return {
    recorridos,
    recorridoActual,
    loading,
    error: falloLaCarga,
    fetchRecorridosHoy,
    fetchRecorridosPorFecha,
    getEstadisticasRecorridos
  }
}
