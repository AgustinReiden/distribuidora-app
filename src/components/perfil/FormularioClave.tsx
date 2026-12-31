import { useState, type FormEvent, type ReactElement, type ReactNode } from 'react'
import { supabase } from '../../hooks/supabase/base'
import { errorAlCambiarClave, erroresDeClave, LARGO_MINIMO_CLAVE, type ErroresClave, type FormularioClave as Datos } from '../../utils/claveNueva'
import { Button } from '../ui/Button'
import { FormField } from '../ui/FormField'

interface FormularioClaveProps {
  /** El correo de quien tiene la sesión: la clave de hoy se comprueba entrando con ella. */
  email: string | undefined
  onCambiada: () => void
  etiquetaActual?: string
  textoGuardar?: string
  /** Lo que va al lado del botón de guardar (Cancelar, Cerrar sesión). */
  otraAccion?: ReactNode
}

const CAMPO = 'w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white'

/**
 * Cambiar la clave propia, desde el menú y al entrar con una provisoria. La de hoy se comprueba antes: el
 * servidor sólo la pide si está prendido en el panel, y sin eso un teléfono prestado alcanzaba para cambiarla.
 */
export default function FormularioClave({
  email, onCambiada, etiquetaActual = 'Clave actual', textoGuardar = 'Guardar clave', otraAccion,
}: FormularioClaveProps): ReactElement {
  const [datos, setDatos] = useState<Datos>({ actual: '', nueva: '', repetida: '' })
  const [errores, setErrores] = useState<ErroresClave>({})
  const [errorGeneral, setErrorGeneral] = useState('')
  const [aLaVista, setALaVista] = useState(false)
  const [guardando, setGuardando] = useState(false)

  const poner = (campo: keyof Datos, valor: string) => {
    setDatos(d => ({ ...d, [campo]: valor }))
    setErrores(e => ({ ...e, [campo]: undefined, ...(campo === 'nueva' ? { repetida: undefined } : {}) }))
    setErrorGeneral('')
  }

  const guardar = async (e: FormEvent) => {
    e.preventDefault()
    if (guardando) return
    const malos = erroresDeClave(datos)
    setErrores(malos)
    setErrorGeneral('')
    if (Object.values(malos).some(Boolean)) return
    setGuardando(true)
    const mostrar = (motivo: unknown) => {
      const { campo, mensaje } = errorAlCambiarClave(motivo)
      if (campo) setErrores({ [campo]: mensaje })
      else setErrorGeneral(mensaje)
    }
    try {
      const { error: noEntra } = await supabase.auth.signInWithPassword({ email: email ?? '', password: datos.actual })
      if (noEntra) return mostrar(noEntra)
      const { error: noCambia } = await supabase.auth.updateUser({ password: datos.nueva, current_password: datos.actual })
      if (noCambia) return mostrar(noCambia)
      onCambiada()
    } catch (err) {
      mostrar(err)
    } finally {
      setGuardando(false)
    }
  }

  const campo = (nombre: keyof Datos, label: string, autoComplete: string, hint?: string) => (
    <FormField label={label} error={errores[nombre]} hint={hint} required>
      <input
        type={aLaVista ? 'text' : 'password'}
        value={datos[nombre]}
        onChange={e => poner(nombre, e.target.value)}
        autoComplete={autoComplete}
        autoCapitalize="none"
        spellCheck={false}
        className={CAMPO}
      />
    </FormField>
  )

  return (
    <form onSubmit={e => { void guardar(e) }} noValidate className="space-y-4">
      {/* Para que el teléfono guarde la clave nueva con este correo, y no con otro. */}
      <input type="email" value={email ?? ''} autoComplete="username" readOnly hidden />
      {campo('actual', etiquetaActual, 'current-password')}
      {campo('nueva', 'Clave nueva', 'new-password', `${LARGO_MINIMO_CLAVE} caracteres o más.`)}
      {campo('repetida', 'Repetí la nueva', 'new-password')}
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
        <input type="checkbox" checked={aLaVista} onChange={e => setALaVista(e.target.checked)} className="w-4 h-4" />
        Mostrar lo que escribo
      </label>
      {errorGeneral && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{errorGeneral}</p>
      )}
      <div className="flex flex-wrap justify-end gap-3">
        {otraAccion}
        <Button type="submit" variant="primary" size="md" loading={guardando} disabled={guardando}>{textoGuardar}</Button>
      </div>
    </form>
  )
}
