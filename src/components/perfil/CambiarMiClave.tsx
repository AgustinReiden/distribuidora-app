import type { ReactElement } from 'react'
import { useNotification } from '../../contexts/NotificationContext'
import { useAuth } from '../../hooks/supabase/useAuth'
import ModalBase from '../modals/ModalBase'
import { Button } from '../ui/Button'
import FormularioClave from './FormularioClave'

export default function CambiarMiClave({ onClose }: { onClose: () => void }): ReactElement {
  const notify = useNotification()
  const { user } = useAuth()
  return (
    <ModalBase title="Cambiar mi clave" onClose={onClose} maxWidth="max-w-md">
      <div className="p-4 space-y-4">
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Este teléfono sigue abierto. En los demás donde hayas entrado, la sesión se cierra.
        </p>
        <FormularioClave
          email={user?.email}
          onCambiada={() => { notify.success('Listo: tu clave quedó cambiada.'); onClose() }}
          otraAccion={<Button type="button" variant="ghost" size="md" onClick={onClose}>Cancelar</Button>}
        />
      </div>
    </ModalBase>
  )
}
