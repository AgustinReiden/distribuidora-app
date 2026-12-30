import { useState, type ReactElement } from 'react'
import { ponerClaveProvisoria, useReleerUsuarios } from '../../hooks/queries/useGestionUsuarios'
import type { PerfilDB } from '../../types'
import { Button } from '../ui/Button'
import ClaveParaPasar from './ClaveParaPasar'
import ModalBase from './ModalBase'

export default function ModalClaveProvisoria({ usuario, onClose }: { usuario: PerfilDB; onClose: () => void }): ReactElement {
  const releerUsuarios = useReleerUsuarios()
  const [clave, setClave] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [poniendo, setPoniendo] = useState(false)

  const poner = async () => {
    setPoniendo(true)
    setError('')
    try {
      setClave(await ponerClaveProvisoria(usuario.id))
      releerUsuarios()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPoniendo(false)
    }
  }

  return (
    <ModalBase title="Clave provisoria" onClose={onClose} maxWidth="max-w-md" guardando={poniendo}>
      {clave ? <ClaveParaPasar nombre={usuario.nombre} email={usuario.email} clave={clave} onListo={onClose} /> : (
        <div className="p-4 space-y-4">
          <p className="text-sm text-gray-700 dark:text-gray-300">
            La clave de hoy de {usuario.nombre} deja de servir y se le cierra la sesión en todos lados. Entra con la nueva y elige la suya.
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Lo que haya cargado sin señal sigue en su teléfono y se manda cuando vuelva a entrar.
          </p>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={poniendo}>Cancelar</Button>
            <Button type="button" variant="primary" size="md" onClick={() => { void poner() }} loading={poniendo} disabled={poniendo}>Poner clave</Button>
          </div>
        </div>
      )}
    </ModalBase>
  )
}
