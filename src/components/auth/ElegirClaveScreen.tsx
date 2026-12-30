import type { ReactElement } from 'react'
import { KeyRound } from 'lucide-react'
import { perfilGuardadoYaEligioClave } from '../../hooks/supabase/useAuth'
import FormularioClave from '../perfil/FormularioClave'
import { Button } from '../ui/Button'

interface ElegirClaveScreenProps {
  usuarioId: string
  email: string | undefined
  onLogout: () => void
}

/**
 * Lo único que ve quien entró con una clave provisoria (`perfiles.clave_provisoria`). No es sólo la
 * pantalla: hasta que la cambie el servidor no le da ni le guarda nada.
 */
export default function ElegirClaveScreen({ usuarioId, email, onLogout }: ElegirClaveScreenProps): ReactElement {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 p-4 transition-colors">
      <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6 sm:p-8">
        <div className="mx-auto w-14 h-14 rounded-full bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center mb-4">
          <KeyRound className="w-7 h-7 text-blue-600 dark:text-blue-300" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-semibold text-center text-gray-900 dark:text-gray-100 mb-2">Elegí tu clave</h1>
        <p className="text-sm text-center text-gray-600 dark:text-gray-400 mb-6">
          Entraste con una clave provisoria. Elegí la tuya para empezar a usar la app.
        </p>
        <FormularioClave
          email={email}
          etiquetaActual="Clave actual (la que te dieron)"
          textoGuardar="Guardar y entrar"
          // De cero: el perfil, las sucursales y lo que se haya pedido antes salieron vacíos.
          onCambiada={() => { perfilGuardadoYaEligioClave(usuarioId); window.location.reload() }}
          otraAccion={<Button type="button" variant="ghost" size="md" onClick={onLogout}>Cerrar sesión</Button>}
        />
      </div>
    </div>
  )
}
