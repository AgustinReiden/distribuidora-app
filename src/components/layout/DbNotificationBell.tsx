/**
 * Campanita de notificaciones persistentes (DB), por polling.
 *
 * Reemplaza la campanita local (localStorage) en la barra superior: estas
 * notificaciones cruzan usuarios y dispositivos (ej: a la sucursal destino le
 * llega un movimiento pendiente). Los toasts transitorios siguen funcionando
 * aparte (NotificationProvider).
 */
import { memo, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Bell, Check, Loader2, CheckCheck } from 'lucide-react'
import { formatDateTime } from '../../utils/formatters'
import { Button } from '../ui/Button'
import QueryErrorState from './QueryErrorState'
import { useSucursal } from '../../contexts/SucursalContext'
import {
  useNotificacionesQuery,
  useMarcarNotificacionLeidaMutation,
  useMarcarTodasNotificacionesLeidasMutation,
  type NotificacionDB,
} from '../../hooks/queries/useNotificacionesQuery'

function rutaDeNotificacion(n: NotificacionDB): string | null {
  if (n.entidad_tipo === 'movimiento_sucursal') return '/transferencias'
  // Alta duplicada bloqueada (mig 217): el admin tiene que ir a ver el cliente
  // que chocó y decidir si se lo asigna al preventista que lo intentó.
  if (n.entidad_tipo === 'cliente') return '/clientes'
  // El de un producto y el que agrupa varios llevan al mismo lugar: los que siguen sin precio.
  if (n.tipo === 'producto_sin_precio') return '/productos?filtro=sin-precio'
  // Las dos pantallas muestran arriba lo que hay que resolver.
  if (n.tipo === 'ruta_abierta') return '/recorridos'
  if (n.tipo === 'telefono_sin_enviar') return '/pedidos'
  if (n.entidad_tipo === 'pedido' && n.entidad_id != null) return `/pedidos?pedido=${n.entidad_id}`
  return null
}

const DbNotificationBell = memo(function DbNotificationBell() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  // El aviso cuya sucursal se está abriendo: el cambio tarda (refresca todo) y sin esto el
  // toque no se notaba.
  const [cambiandoPor, setCambiandoPor] = useState<number | null>(null)
  // Si mientras tanto cierra el panel o cambia de pantalla ya está en otra cosa (un pedido a medio
  // cargar): abrirle la del aviso la sacaría. Sólo la ruta: al cambiar de sucursal la pantalla de
  // atrás puede reescribir sus filtros en la dirección.
  const sigueEsperando = useRef(false)
  useEffect(() => () => { sigueEsperando.current = false }, [open, pathname])
  const { sucursales, currentSucursalId, hasMultipleSucursales, switchSucursal } = useSucursal()
  const { data: notificaciones = [], isLoading, isError, refetch } = useNotificacionesQuery()
  const marcarLeida = useMarcarNotificacionLeidaMutation()
  const marcarTodas = useMarcarTodasNotificacionesLeidasMutation()

  const noLeidas = notificaciones.filter(n => !n.leida).length

  const nombreSucursal = (id: number | null): string | null =>
    (hasMultipleSucursales && id != null && sucursales.find(s => s.id === id)?.nombre) || null

  const handleClick = async (n: NotificacionDB) => {
    if (!n.leida) marcarLeida.mutate(n.id)
    const ruta = rutaDeNotificacion(n)
    // La pantalla muestra la sucursal activa: el aviso de otra abriría los productos o el
    // pedido equivocados. Si no se pudo cambiar no se navega; el motivo lo dice SucursalContext.
    if (ruta && n.sucursal_id != null && n.sucursal_id !== currentSucursalId) {
      setCambiandoPor(n.id)
      sigueEsperando.current = true
      const resultado = await switchSucursal(n.sucursal_id)
      setCambiandoPor(null)
      if (resultado !== 'ok' || !sigueEsperando.current) return
    }
    setOpen(false)
    // `desdeAviso`: Productos suelta la búsqueda y los demás filtros al llegar así.
    if (ruta) navigate(ruta, { state: { desdeAviso: true } })
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="icon"
        onClick={() => setOpen(o => !o)}
        className="relative text-brand-100 hover:bg-white/10 hover:text-white dark:text-gray-300 dark:hover:bg-gray-700 dark:hover:text-gray-300"
        aria-label="Notificaciones"
        title="Notificaciones"
      >
        <Bell className="w-5 h-5" />
        {noLeidas > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">
            {noLeidas > 9 ? '9+' : noLeidas}
          </span>
        )}
      </Button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden />
          {/* En el celular la campanita no está en el borde: colgado de ella, el panel salía por la
              izquierda. Va fijo y a lo ancho; el header no tiene backdrop-filter abajo de `lg`, así
              que `fixed` sigue siendo contra la pantalla. */}
          <div className="fixed inset-x-2 top-[calc(var(--header-h)+0.25rem)] sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mt-2 sm:w-80 sm:max-w-[90vw] bg-white dark:bg-gray-800 rounded-xl shadow-lg border dark:border-gray-700 z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2 border-b dark:border-gray-700">
              <span className="font-semibold text-gray-900 dark:text-white">Notificaciones</span>
              {noLeidas > 0 && (
                <button
                  onClick={() => marcarTodas.mutate()}
                  className="text-xs text-blue-600 hover:underline flex items-center gap-1"
                >
                  <CheckCheck className="w-3.5 h-3.5" /> Marcar todas
                </button>
              )}
            </div>
            <div className="max-h-96 overflow-y-auto divide-y dark:divide-gray-700">
              {isLoading ? (
                <div className="flex items-center justify-center py-6 text-gray-500">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>
              ) : isError ? (
                <QueryErrorState onRetry={() => refetch()} />
              ) : notificaciones.length === 0 ? (
                <div className="text-center py-8 text-sm text-gray-500">Sin notificaciones</div>
              ) : (
                notificaciones.map(n => {
                  const sucursal = nombreSucursal(n.sucursal_id)
                  return (
                    <button
                      key={n.id}
                      onClick={() => { void handleClick(n) }}
                      disabled={cambiandoPor !== null}
                      className={`w-full text-left px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors ${
                        n.leida ? '' : 'bg-blue-50/50 dark:bg-blue-900/10'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        {!n.leida && <span className="w-2 h-2 rounded-full bg-blue-500 mt-1.5 flex-shrink-0" />}
                        <div className={`min-w-0 ${n.leida ? 'pl-4' : ''}`}>
                          <p className="text-sm font-medium text-gray-900 dark:text-white">{n.titulo}</p>
                          {n.mensaje && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{n.mensaje}</p>}
                          <p className="text-[11px] text-gray-400 mt-0.5">
                            {sucursal && <span className="font-medium text-gray-600 dark:text-gray-300">{sucursal} · </span>}
                            {cambiandoPor === n.id ? 'Cambiando de sucursal…' : n.created_at && formatDateTime(n.created_at)}
                          </p>
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
})

export default DbNotificationBell
