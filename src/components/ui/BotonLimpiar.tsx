/** La salida de búsqueda + filtros + fechas a lo de fábrica (16-2). Se dibuja sólo con algo puesto. */
import { RotateCcw } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Button } from './Button'

export default function BotonLimpiar({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onClick}
      title="Limpiar búsqueda y filtros"
      className={cn('min-h-11 sm:min-h-0 flex-shrink-0 gap-1', className)}
    >
      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
      Limpiar
    </Button>
  )
}
