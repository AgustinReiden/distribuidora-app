/**
 * Hook para gestión de rendiciones (resumen auto-calculado + control diario)
 * @module hooks/supabase/useRendiciones
 */
import { useState, useCallback, useRef } from 'react'
import { supabase, notifyError, getSucursalHeader } from './base'
import { errorDeSupabase, type ErrorDeSupabase } from '../../utils/errorDeSupabase'
import { fechaLocalISO } from '../../utils/formatters'
import type {
  ResumenRendicionDiaria,
  ControlRendicionInfo,
  UseRendicionesReturn,
  EstadoRendicion,
  CambiosGastosRendicion,
  ConteoGuardado,
  FaltanteDeRendicion,
  GastoDeRendicion,
  ResolucionRendicion
} from '../../types'
import { frenoDelCierre } from '../../utils/cierreConPendientes'
import { claveRendicion } from '../../utils/rendicionGastos'
import { useRequestIdEstable } from '../useRequestIdEstable'

const SIN_CONEXION_CONTROL = 'Sin conexión: no se pudo consultar el control de la rendición. Revisá la señal e intentá de nuevo.'

// #1342: el predicado del server (control_rendicion_cerrado, en la sucursal activa). Desde la
// T5 (D8, decisión del dueño 26/11) una disconformidad también cuenta como cerrada: confirmada,
// resuelta o en disconformidad. consultar_control_rendicion dice si alguien la controló.
function pedirControlCerrado(transportistaId: string, fecha: string) {
  return supabase.rpc('control_rendicion_cerrado', {
    p_transportista_id: transportistaId,
    p_sucursal_id: getSucursalHeader(),
    p_fecha: fecha
  })
}

/**
 * Normaliza el error de supabase-js (#1081), lo avisa por toast y devuelve el Error para lanzarlo.
 * El toast y el throw salen del MISMO objeto: antes el toast leía el `.message` crudo, que en un
 * fallo de red es "TypeError: Failed to fetch", y el throw llevaba el mensaje de "sin conexión".
 * Sin servidor el mensaje "Sin conexión: ..." ya dice todo y un prefijo lo duplicaría; con servidor
 * se conserva el prefijo de la acción.
 */
function errorNotificado(error: unknown, prefijo: string, mensajeSinConexion: string): ErrorDeSupabase {
  const normalizado = errorDeSupabase(error, mensajeSinConexion)
  notifyError(normalizado.sinServidor ? normalizado.message : prefijo + ': ' + normalizado.message)
  return normalizado
}

export function useRendiciones(): UseRendicionesReturn {
  const [resumenes, setResumenes] = useState<ResumenRendicionDiaria[]>([])
  const [loading, setLoading] = useState<boolean>(false)
  // La última carga falló: la lista vacía no significa «no hay rendiciones» (Fr-B4 de #1554).
  const [falloLaCarga, setFalloLaCarga] = useState<boolean>(false)
  // Número de la última carga pedida. Cambiar el rango dos veces seguidas lanza dos cargas y la
  // respuesta de la primera puede llegar después de la segunda: sólo la última pedida pinta.
  const ultimoPedido = useRef(0)
  // T5: el cierre y la resolución llevan una clave estable por contenido (altas_por_clave). Si la
  // respuesta se perdió y se reintenta lo mismo, el server devuelve el control del primer intento
  // en vez de rechazar con «los gastos cambiaron» (sus gastos ya habían entrado).
  const claveCierre = useRequestIdEstable()
  const [ultimoRango, setUltimoRango] = useState<{
    desde: string
    hasta: string
    transportistaId: string | null
  } | null>(null)

  const fetchResumen = useCallback(async (
    fechaDesde: string,
    fechaHasta: string,
    transportistaId?: string | null
  ): Promise<ResumenRendicionDiaria[]> => {
    const pedido = ++ultimoPedido.current
    const esLaUltima = (): boolean => pedido === ultimoPedido.current
    setLoading(true)
    try {
      const rango = {
        p_fecha_desde: fechaDesde,
        p_fecha_hasta: fechaHasta,
        p_transportista_id: transportistaId || null
      }
      const [{ data, error }, { data: dataGastos, error: errorGastos }, { data: dataFaltantes, error: errorFaltantes }] = await Promise.all([
        supabase.rpc('obtener_resumen_rendiciones', rango),
        supabase.rpc('obtener_gastos_rendiciones', rango),
        supabase.rpc('obtener_faltantes_rendiciones', rango)
      ])

      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las rendiciones. Revisá la señal e intentá de nuevo.')
      if (errorGastos) throw errorDeSupabase(errorGastos, 'Sin conexión: no se pudieron cargar los gastos de las rendiciones. Revisá la señal e intentá de nuevo.')
      if (errorFaltantes) throw errorDeSupabase(errorFaltantes, 'Sin conexión: no se pudieron cargar las diferencias de las rendiciones. Revisá la señal e intentá de nuevo.')

      // Cada rendición recibe los gastos de su clave (transportista y día).
      const gastosPorRendicion = new Map<string, GastoDeRendicion[]>()
      for (const g of (dataGastos || []) as GastoDeRendicion[]) {
        if (!g.rendicion_transportista_id || !g.rendicion_fecha) continue
        const clave = claveRendicion(g.rendicion_transportista_id, g.rendicion_fecha)
        gastosPorRendicion.set(clave, [...(gastosPorRendicion.get(clave) ?? []), g])
      }

      // Lo mismo con las líneas vivas de la diferencia imputada al resolver.
      const faltantesPorRendicion = new Map<string, FaltanteDeRendicion[]>()
      for (const f of (dataFaltantes || []) as FaltanteDeRendicion[]) {
        const clave = claveRendicion(f.transportista_id, f.fecha)
        faltantesPorRendicion.set(clave, [...(faltantesPorRendicion.get(clave) ?? []), f])
      }

      const resumen = (data || []).map((r: Record<string, unknown>) => ({
        fecha: r.fecha as string,
        transportista_id: r.transportista_id as string,
        transportista_nombre: (r.transportista_nombre as string) || 'Sin asignar',
        total_efectivo: Number(r.total_efectivo) || 0,
        total_transferencia: Number(r.total_transferencia) || 0,
        total_cheque: Number(r.total_cheque) || 0,
        total_cuenta_corriente: Number(r.total_cuenta_corriente) || 0,
        total_tarjeta: Number(r.total_tarjeta) || 0,
        // El vale blanco dejó de ser forma de pago (pasó a comprobante VB, consumo interno): ya no
        // hay bucket propio. Mientras la RPC siga devolviendo `total_vale_blanco` (hasta que se
        // recree sin la columna) se pliega a "otros" para que el desglose siga cerrando con
        // `total_general`. Si la columna no existe, `?? 0` — funciona con la RPC vieja y la nueva.
        total_otros: (Number(r.total_otros) || 0) + (Number(r.total_vale_blanco ?? 0) || 0),
        total_adelanto_sueldo: Number(r.total_adelanto_sueldo) || 0,
        total_general: Number(r.total_general) || 0,
        total_entregas: Number(r.total_entregas) || 0,
        total_ctascte: Number(r.total_ctascte) || 0,
        cantidad_pedidos: Number(r.cantidad_pedidos) || 0,
        total_entregado: Number(r.total_entregado) || 0,
        total_gastos: Number(r.total_gastos) || 0,
        cantidad_gastos: Number(r.cantidad_gastos) || 0,
        total_pagos_personal: Number(r.total_pagos_personal) || 0,
        total_faltantes_empleados: Number(r.total_faltantes_empleados) || 0,
        // Rend-B7 (T5): opacas; se devuelven tal cual al cerrar o resolver.
        huella_pagos_personal: typeof r.huella_pagos_personal === 'string' ? r.huella_pagos_personal : undefined,
        huella_faltantes: typeof r.huella_faltantes === 'string' ? r.huella_faltantes : undefined,
        // Ola 3 (#1730): lo contado al cerrar; null en un cierre de antes.
        efectivo_contado: r.efectivo_contado === null || r.efectivo_contado === undefined ? null : Number(r.efectivo_contado),
        controlada_por_id: (r.controlada_por_id as string) || null,
        efectivo_contado_original: r.efectivo_contado_original === null || r.efectivo_contado_original === undefined
          ? null : Number(r.efectivo_contado_original),
        contado_corregido_motivo: (r.contado_corregido_motivo as string) || null,
        // #1736: un bundle sin la columna (o un día sin reaperturas) da [].
        reaperturas: Array.isArray(r.reaperturas)
          ? (r.reaperturas as Record<string, unknown>[]).map((x) => ({
              reabierta_at: String(x.reabierta_at ?? ''),
              motivo: String(x.motivo ?? ''),
              estado_anterior: String(x.estado_anterior ?? ''),
              efectivo_contado: x.efectivo_contado === null || x.efectivo_contado === undefined ? null : Number(x.efectivo_contado),
              disconformidad_observaciones: (x.disconformidad_observaciones as string) || null,
              disconformidad_at: (x.disconformidad_at as string) || null,
            }))
          : [],
        // #1699 (P1): un bundle o un server sin la columna da null.
        redondeos: r.redondeos && typeof r.redondeos === 'object'
          ? {
              total: Number((r.redondeos as Record<string, unknown>).total) || 0,
              cobros: (Array.isArray((r.redondeos as Record<string, unknown>).cobros)
                ? ((r.redondeos as Record<string, unknown>).cobros as Record<string, unknown>[])
                : []).map((c) => ({
                  pago_id: String(c.pago_id),
                  pedido_id: c.pedido_id == null ? null : String(c.pedido_id),
                  cliente_id: c.cliente_id == null ? null : String(c.cliente_id),
                  cliente: (c.cliente as string) || null,
                  redondeo: Number(c.redondeo) || 0,
                })),
            }
          : null,
        gastos: gastosPorRendicion.get(claveRendicion(r.transportista_id as string, r.fecha as string)) ?? [],
        faltantes: faltantesPorRendicion.get(claveRendicion(r.transportista_id as string, r.fecha as string)) ?? [],
        estado: ((r.estado as string) || 'pendiente') as EstadoRendicion,
        observaciones: (r.observaciones as string) || null,
        controlada: Boolean(r.controlada),
        controlada_at: (r.controlada_at as string) || null,
        controlada_por_nombre: (r.controlada_por_nombre as string) || null,
        resuelta_at: (r.resuelta_at as string) || null,
        resuelta_por_nombre: (r.resuelta_por_nombre as string) || null
      })) as ResumenRendicionDiaria[]

      // Llegó tarde: ya hay otra carga pedida después, y es la que manda.
      if (!esLaUltima()) return resumen
      setFalloLaCarga(false)
      setResumenes(resumen)
      setUltimoRango({
        desde: fechaDesde,
        hasta: fechaHasta,
        transportistaId: transportistaId || null
      })
      return resumen
    } catch (error) {
      if (!esLaUltima()) return []
      notifyError('Error al cargar rendiciones: ' + (error as Error).message)
      setFalloLaCarga(true)
      setResumenes([])
      return []
    } finally {
      if (esLaUltima()) setLoading(false)
    }
  }, [])

  /** Recarga el último rango (si hay) y devuelve el error tal cual, para que el que llama lo lance. */
  const recargarConFallo = useCallback(async (fallo: ErrorDeSupabase): Promise<ErrorDeSupabase> => {
    if (ultimoRango) await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    return fallo
  }, [ultimoRango, fetchResumen])

  const desmarcarControlada = useCallback(async (
    fecha: string,
    transportistaId: string,
    // Ola 3 (#1730, decisión del dueño 01/12): reabrir lleva el motivo; queda guardado con lo contado.
    motivo: string
  ): Promise<void> => {
    const { error } = await supabase.rpc('desmarcar_rendicion_controlada', {
      p_fecha: fecha,
      p_transportista_id: transportistaId,
      p_motivo: motivo
    })

    if (error) {
      throw await recargarConFallo(errorNotificado(error, 'Error al reabrir el control', 'Sin conexión: no se pudo reabrir el control de la rendición. Revisá su estado antes de reintentar.'))
    }

    if (ultimoRango) {
      await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    }
  }, [ultimoRango, fetchResumen, recargarConFallo])

  const confirmarRendicion = useCallback(async (
    fecha: string,
    transportistaId: string,
    estado: 'confirmada' | 'disconformidad',
    observaciones: string | null,
    gastos: CambiosGastosRendicion
  ): Promise<void> => {
    const huella = JSON.stringify(['cierre', fecha, transportistaId, estado, observaciones, gastos])
    const { error } = await supabase.rpc('confirmar_rendicion', {
      p_fecha: fecha,
      p_transportista_id: transportistaId,
      p_estado: estado,
      p_observaciones: observaciones,
      // `correcciones_vistas` va siempre: es el único lugar que cierra cajas, y sin ella un aviso no se podría confirmar.
      p_gastos_rendicion: { correcciones_vistas: [], ...gastos, clave: gastos.clave ?? claveCierre(huella) }
    })

    if (!error) claveCierre.olvidar([huella])
    if (error) {
      const sinConexion = 'Sin conexión: no se pudo confirmar el cierre de la rendición. Revisá su estado antes de reintentar.'
      // Lo que se puede confirmar igual lo muestra la ventana de cierre, no un aviso que se va.
      const fallo = frenoDelCierre(error) ? errorDeSupabase(error, sinConexion) : errorNotificado(error, 'Error al cerrar rendición', sinConexion)
      // El server contestó con un error: no se escribió nada, así que la clave no nombra ningún cierre
      // (y una clave rechazada, como la de un cierre que se reabrió, no se queda trabada). Sin servidor
      // la llamada pudo haber entrado: la clave se guarda para el reintento.
      if (!fallo.sinServidor) claveCierre.olvidar([huella])
      throw await recargarConFallo(fallo)
    }

    if (ultimoRango) {
      await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    }
  }, [ultimoRango, fetchResumen, recargarConFallo, claveCierre])

  // Guarda lo contado y recién ahí dice cuánto tenía que haber. El fallo lo muestra la ventana de cierre.
  const contarCaja = useCallback(async (
    fecha: string,
    transportistaId: string,
    contado: number,
    motivo?: string
  ): Promise<ConteoGuardado> => {
    const { data, error } = await supabase.rpc('contar_caja', {
      p_fecha: fecha,
      p_transportista_id: transportistaId,
      p_contado: contado,
      p_motivo: motivo ?? null
    })
    // Repetir el mismo número no suma otro conteo: si la respuesta se perdió, se reintenta igual.
    if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo guardar lo que contaste. Revisá la señal y tocá «Ya conté» de nuevo.')
    const raw = (data ?? {}) as Record<string, unknown>
    return { contado: Number(raw.contado), contado_primero: Number(raw.contado_primero), a_entregar: Number(raw.a_entregar) }
  }, [])

  const resolverRendicion = useCallback(async (
    fecha: string,
    transportistaId: string,
    observaciones: string,
    resolucion: ResolucionRendicion
  ): Promise<void> => {
    const huella = JSON.stringify(['resolucion', fecha, transportistaId, observaciones, resolucion])
    const { error } = await supabase.rpc('resolver_rendicion', {
      p_fecha: fecha,
      p_transportista_id: transportistaId,
      p_observaciones: observaciones,
      // Un llamador sin resolución (el bundle viejo) no lleva clave: el server no compara nada.
      p_resolucion: resolucion ? { ...resolucion, clave: resolucion.clave ?? claveCierre(huella) } : resolucion
    })

    if (!error) claveCierre.olvidar([huella])
    if (error) {
      const fallo = errorNotificado(error, 'Error al resolver rendición', 'Sin conexión: no se pudo confirmar la resolución de la rendición. Revisá su estado antes de reintentar.')
      // Como el cierre: con respuesta del server la clave se olvida; sin servidor, se guarda.
      if (!fallo.sinServidor) claveCierre.olvidar([huella])
      // La llamada pudo haber llegado aunque la respuesta se perdió: la tarjeta tiene que mostrar lo que hay.
      throw await recargarConFallo(fallo)
    }

    if (ultimoRango) {
      await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    }
  }, [ultimoRango, fetchResumen, recargarConFallo, claveCierre])

  const deshacerResolucion = useCallback(async (
    fecha: string,
    transportistaId: string,
    motivo: string
  ): Promise<void> => {
    const { error } = await supabase.rpc('deshacer_resolucion_rendicion', {
      p_fecha: fecha,
      p_transportista_id: transportistaId,
      p_motivo: motivo
    })

    if (error) {
      // Ídem resolver: si llegó, la lista tiene que dejar de mostrar la resolución.
      throw await recargarConFallo(errorNotificado(error, 'Error al deshacer la resolución', 'Sin conexión: no se pudo confirmar que se deshizo la resolución. Revisá el estado de la rendición antes de reintentar.'))
    }

    if (ultimoRango) {
      await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    }
  }, [ultimoRango, fetchResumen, recargarConFallo])

  const consultarControl = useCallback(async (
    transportistaId: string,
    fecha: string
  ): Promise<ControlRendicionInfo> => {
    const { data, error } = await supabase.rpc('consultar_control_rendicion', {
      p_transportista_id: transportistaId,
      p_fecha: fecha
    })

    if (error) {
      throw errorNotificado(error, 'Error al consultar control', 'Sin conexión: no se pudo consultar el control de la rendición. Revisá la señal e intentá de nuevo.')
    }

    const row = Array.isArray(data) ? data[0] : data
    return {
      controlada: Boolean(row?.controlada),
      controlada_at: (row?.controlada_at as string) || null,
      controlada_por_nombre: (row?.controlada_por_nombre as string) || null
    }
  }, [])

  // #1342: si el control de ese día y chofer está CERRADO (confirmado o resuelto).
  const controlCerrado = useCallback(async (
    transportistaId: string,
    fecha: string
  ): Promise<boolean> => {
    const { data, error } = await pedirControlCerrado(transportistaId, fecha)

    if (error) {
      throw errorNotificado(error, 'Error al consultar control', SIN_CONEXION_CONTROL)
    }

    return Boolean(data)
  }, [])

  const refetch = useCallback(async () => {
    if (ultimoRango) {
      await fetchResumen(ultimoRango.desde, ultimoRango.hasta, ultimoRango.transportistaId)
    } else {
      const hoy = fechaLocalISO()
      await fetchResumen(hoy, hoy)
    }
  }, [ultimoRango, fetchResumen])

  return {
    resumenes,
    loading,
    error: falloLaCarga,
    fetchResumen,
    desmarcarControlada,
    confirmarRendicion,
    contarCaja,
    resolverRendicion,
    deshacerResolucion,
    consultarControl,
    controlCerrado,
    refetch
  }
}
