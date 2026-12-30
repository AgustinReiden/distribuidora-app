/**
 * Los pedidos que quedaron en un teléfono, sin mandar o rechazados, con lo que hace falta para volver a
 * cargarlos si ese teléfono no vuelve. Lo ve la oficina de la sucursal; los productos se ven sólo acá, no en
 * la campanita (decisión del dueño).
 */
import { useState } from 'react'
import { Smartphone, ChevronDown, ChevronUp } from 'lucide-react'
import { NOTA_TELEFONOS, textoPedido, textoProducto, textoTelefono, type TelefonoSinEnviar } from '../../utils/telefonosSinEnviar'

const VISIBLES_POR_DEFECTO = 3

export default function PanelPedidosEnTelefonos({ telefonos }: { telefonos: TelefonoSinEnviar[] }) {
  if (telefonos.length === 0) return null

  return (
    <div className="rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-900/20 p-3">
      <div className="flex items-start gap-3">
        <Smartphone className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-3">
          {telefonos.map(t => <Telefono key={t.id} telefono={t} />)}
          <p className="text-xs text-amber-700 dark:text-amber-300">{NOTA_TELEFONOS}</p>
        </div>
      </div>
    </div>
  )
}

function Telefono({ telefono }: { telefono: TelefonoSinEnviar }) {
  const [expandido, setExpandido] = useState(false)
  const { pedidos } = telefono
  const mostrados = expandido ? pedidos : pedidos.slice(0, VISIBLES_POR_DEFECTO)
  const ocultos = pedidos.length - mostrados.length

  return (
    <div>
      <p className="text-sm font-semibold text-amber-800 dark:text-amber-200 break-words">
        {textoTelefono(telefono, new Date())}
      </p>
      <ul className="mt-1 space-y-1.5">
        {mostrados.map((p, i) => (
          <li key={`${p.creado}-${i}`} className="text-xs text-amber-900 dark:text-amber-100 break-words">
            {textoPedido(p)}
            {p.productos.length > 0 && (
              <ul className="pl-3 text-amber-700 dark:text-amber-300">
                {p.productos.map((prod, j) => <li key={j}>{textoProducto(prod)}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {(ocultos > 0 || expandido) && (
        <button
          type="button"
          onClick={() => setExpandido(!expandido)}
          aria-expanded={expandido}
          className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-amber-800 dark:text-amber-200 hover:underline"
        >
          {expandido ? (
            <>Ver menos <ChevronUp className="w-3 h-3" aria-hidden="true" /></>
          ) : (
            <>Ver {ocultos} más <ChevronDown className="w-3 h-3" aria-hidden="true" /></>
          )}
        </button>
      )}
    </div>
  )
}
