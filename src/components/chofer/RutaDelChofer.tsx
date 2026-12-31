/**
 * La ruta de quien reparte: la pantalla nueva para los choferes a los que un administrador se la encendió, y la de hoy
 * (`children`) para los demás. Lo que quedó sin mandar sale igual, se vea la que se vea.
 */
import type { ReactElement, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useSucursal } from '../../contexts/SucursalContext'
import { useReparto } from '../../hooks/useReparto'
import PantallaDelChofer from './PantallaDelChofer'

interface Props { usuario: string; onVolver?: () => void; children: ReactNode }

function ConSucursal({ usuario, sucursal, onVolver, children }: Props & { sucursal: number }): ReactElement {
  const reparto = useReparto(usuario, sucursal)
  if (reparto.pantallaNueva === null) {
    return (
      <div role="status" className="flex items-center justify-center gap-3 py-20 text-stone-600 dark:text-stone-300">
        <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />Cargando tu ruta…
      </div>
    )
  }
  return reparto.pantallaNueva ? <PantallaDelChofer reparto={reparto} usuario={usuario} sucursal={sucursal} onVolver={onVolver} /> : <>{children}</>
}

export default function RutaDelChofer({ usuario, onVolver, children }: Props): ReactElement {
  const { currentSucursalId } = useSucursal()
  if (!usuario || currentSucursalId == null) return <>{children}</>
  return <ConSucursal key={`${usuario}:${currentSucursalId}`} usuario={usuario} sucursal={currentSucursalId} onVolver={onVolver}>{children}</ConSucursal>
}
