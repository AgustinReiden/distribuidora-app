import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '../ui/Button'

/**
 * Qué hace quien no crea productos (el encargado) cuando el de la factura no está: pedírselo a un admin y,
 * sin salir de la carga, volver a traer la lista.
 */
export default function ProductoQueFalta({ onActualizar }: { onActualizar?: () => Promise<void> | void }) {
  const [buscando, setBuscando] = useState(false)
  const actualizar = async () => {
    setBuscando(true)
    try {
      await onActualizar?.()
    } finally {
      setBuscando(false)
    }
  }
  return (
    <div className="space-y-1 text-sm text-gray-600 dark:text-gray-300">
      <p>
        Si el producto no existe, pedile a un admin que lo cargue en Productos. Lo que llevás de esta compra
        queda guardado en este dispositivo: podés cerrarla y seguir después.
      </p>
      {onActualizar && (
        <Button type="button" variant="ghost" size="sm" className="gap-1" disabled={buscando} onClick={() => void actualizar()}>
          <RefreshCw className={`h-4 w-4${buscando ? ' animate-spin' : ''}`} aria-hidden="true" />
          {buscando ? 'Buscando…' : 'Volver a buscar'}
        </Button>
      )}
    </div>
  )
}
