import type { ReactElement } from 'react'
import { Loader2, WifiOff } from 'lucide-react'
import { Button } from './ui/Button'

interface EsperaSucursalScreenProps {
  /** Pasó el tope o la consulta falló: se ofrece salir de la espera. */
  sinRespuesta: boolean
  onReintentar: () => void
  onLogout: () => void
}

/**
 * Mientras no se sabe en qué sucursal está el usuario. Antes las pantallas se montaban igual y
 * cada lista se pedía dos veces: sin sucursal, y otra vez al saberla. No es `SinSucursalScreen`:
 * ésa es para cuando el servidor contestó que no tiene ninguna.
 */
export default function EsperaSucursalScreen({ sinRespuesta, onReintentar, onLogout }: EsperaSucursalScreenProps): ReactElement {
  if (!sinRespuesta) {
    return (
      <div className="min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center transition-colors">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-label="Cargando" />
      </div>
    )
  }
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 p-6 transition-colors">
      <div role="alert" className="max-w-md w-full text-center bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8">
        <div className="mx-auto w-14 h-14 rounded-full bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center mb-4">
          <WifiOff className="w-7 h-7 text-blue-600 dark:text-blue-300" />
        </div>
        <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3">
          No pudimos cargar tu sucursal
        </h1>
        <p className="text-gray-600 dark:text-gray-400 mb-6">
          El sistema todavía no contestó. Revisá la señal y probá de nuevo.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Button type="button" variant="primary" size="md" onClick={onReintentar}>
            Reintentar
          </Button>
          <Button type="button" variant="secondary" size="md" onClick={onLogout}>
            Cerrar sesión
          </Button>
        </div>
      </div>
    </div>
  )
}
