import { useState, type ReactElement } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '../ui/Button'

/** La clave recién puesta, para copiarla. No se vuelve a ver: al cerrar no queda en ningún lado. */
export default function ClaveParaPasar({ nombre, email, clave, onListo }: {
  nombre: string; email?: string; clave: string; onListo: () => void
}): ReactElement {
  const [copiada, setCopiada] = useState(false)
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(clave)
      setCopiada(true)
    } catch {
      // Sin permiso para copiar: la clave está a la vista y se puede seleccionar.
    }
  }
  return (
    <div className="p-4 space-y-4">
      <p className="text-sm text-gray-700 dark:text-gray-300">
        Pasásela a {nombre}{email ? <>. Entra con <span className="font-medium break-all">{email}</span></> : null}. Al entrar va a tener que elegir la suya.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg bg-gray-100 px-4 py-4 dark:bg-gray-700">
        <code className="text-2xl font-semibold tracking-wide text-gray-900 select-all dark:text-white">{clave}</code>
        <Button type="button" variant="secondary" size="sm" onClick={() => { void copiar() }}>
          {copiada ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
          {copiada ? 'Copiada' : 'Copiar'}
        </Button>
      </div>
      <p className="text-sm text-amber-700 dark:text-amber-400">No se vuelve a mostrar. Si se pierde, ponele otra.</p>
      <div className="flex justify-end">
        <Button type="button" variant="primary" size="md" onClick={onListo}>Listo, ya la anoté</Button>
      </div>
    </div>
  )
}
