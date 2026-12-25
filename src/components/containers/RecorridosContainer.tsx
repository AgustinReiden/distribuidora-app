import React, { Suspense, useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { fechaLocalISO } from '../../utils/formatters'
import { useRecorridos } from '../../hooks/supabase'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { supabase } from '../../lib/supabase'
import type { EstadisticasRecorridos } from '../../types'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useFiltrosRecordados } from '../../hooks/useFiltrosRecordados'
import RutasAbiertasEnRecorridos from '../recorridos/RutasAbiertasEnRecorridos'

const VistaRecorridos = lazyWithReload(() => import('../vistas/VistaRecorridos'))

function LoadingState(): React.ReactElement {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

function getToday(): string {
  return fechaLocalISO()
}

const diaDeFabrica = () => ({ fecha: getToday() })

export default function RecorridosContainer(): React.ReactElement {
  const { isAdmin, isEncargado, user, currentSucursalId } = useAuthData()
  const ambito = { usuarioId: user?.id, sucursalId: currentSucursalId }
  const notify = useNotification()
  const {
    recorridos,
    loading,
    error,
    fetchRecorridosHoy,
    fetchRecorridosPorFecha,
    getEstadisticasRecorridos
  } = useRecorridos()

  // El día elegido sobrevive a salir de la pantalla (16-2).
  const { filtros: { fecha: fechaSeleccionada }, cambiar: cambiarDia } =
    useFiltrosRecordados('recorridos', ambito, diaDeFabrica)
  const [estadisticas, setEstadisticas] = useState<EstadisticasRecorridos | null>(null)
  const [loadingStats, setLoadingStats] = useState(false)

  const cargarRecorridos = useCallback(async (fecha: string) => {
    const hoy = getToday()
    setLoadingStats(true)

    try {
      if (fecha === hoy) {
        await fetchRecorridosHoy()
      } else {
        await fetchRecorridosPorFecha(fecha)
      }

      const nextStats = await getEstadisticasRecorridos(fecha, fecha)
      setEstadisticas(nextStats)
    } finally {
      setLoadingStats(false)
    }
  }, [fetchRecorridosHoy, fetchRecorridosPorFecha, getEstadisticasRecorridos])

  useEffect(() => {
    void cargarRecorridos(fechaSeleccionada)
  }, [cargarRecorridos, fechaSeleccionada])

  const handleRefresh = useCallback(async () => {
    await cargarRecorridos(fechaSeleccionada)
  }, [cargarRecorridos, fechaSeleccionada])

  const handleFechaChange = useCallback(async (fecha: string) => {
    cambiarDia({ fecha })
  }, [cambiarDia])

  // Reparar una ruta vieja. Hasta la mig 234 el trigger de entrega no miraba
  // `pedidos.total`, asi que toda ruta con una salvedad quedo con
  // `total_facturado` inflado y "Pendiente" mintiendo. El RPC recalcula los
  // cuatro contadores desde las paradas y es idempotente.
  const handleRecalcular = useCallback(async (recorridoId: string) => {
    const { data, error } = await supabase.rpc('recalcular_recorrido', {
      p_recorrido_id: parseInt(recorridoId, 10),
    })

    if (error) {
      const err = errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el recorrido se recalculó. Revisá antes de reintentar.')
      // Un error del servidor sin mensaje conserva el literal de siempre en vez
      // del "Error del servidor" genérico de errorDeSupabase.
      notify.error(err.sinServidor || error.message?.trim() ? err.message : 'No se pudo recalcular el recorrido')
      return
    }
    if (!(data as { success?: boolean } | null)?.success) {
      notify.error('No se pudo recalcular el recorrido')
      return
    }

    notify.success('Totales del recorrido recalculados')
    await cargarRecorridos(fechaSeleccionada)
  }, [cargarRecorridos, fechaSeleccionada, notify])

  return (
    <>
      <RutasAbiertasEnRecorridos enabled={isAdmin || isEncargado} onCerrar={() => { void handleRefresh() }} />
      <Suspense fallback={<LoadingState />}>
        <VistaRecorridos
          recorridos={recorridos}
          loading={loading || loadingStats}
          error={error}
          fechaSeleccionada={fechaSeleccionada}
          estadisticas={estadisticas}
          onRefresh={handleRefresh}
          onFechaChange={handleFechaChange}
          onRecalcular={isAdmin ? handleRecalcular : undefined}
          ambito={ambito}
        />
      </Suspense>
    </>
  )
}
