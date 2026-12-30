import { useState, type FormEvent, type ReactElement } from 'react'
import { useSucursal } from '../../contexts/SucursalContext'
import { darDeAltaUsuario, useReleerUsuarios } from '../../hooks/queries/useGestionUsuarios'
import { Button } from '../ui/Button'
import { FormField } from '../ui/FormField'
import ClaveParaPasar from './ClaveParaPasar'
import ModalBase from './ModalBase'

const CAMPO = 'w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white'
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Sin administrador (decisión del dueño): se da de alta con otro rol y después se le cambia.
const ROLES = [
  ['preventista', 'Preventista'], ['transportista', 'Transportista'], ['deposito', 'Depósito'], ['encargado', 'Encargado'],
] as const

type Campo = 'nombre' | 'email' | 'rol'

export default function ModalNuevoUsuario({ onClose }: { onClose: () => void }): ReactElement {
  const { sucursales, currentSucursalId, currentSucursalNombre, hasMultipleSucursales } = useSucursal()
  const releerUsuarios = useReleerUsuarios()
  const [nombre, setNombre] = useState('')
  const [email, setEmail] = useState('')
  const [rol, setRol] = useState('')
  const [sucursalId, setSucursalId] = useState(currentSucursalId)
  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({})
  const [error, setError] = useState('')
  const [creando, setCreando] = useState(false)
  const [clave, setClave] = useState<string | null>(null)

  const cambio = (campo: Campo, poner: (v: string) => void) => (v: string) => {
    poner(v)
    setErrores(e => ({ ...e, [campo]: undefined }))
    setError('')
  }

  const crear = async (e: FormEvent) => {
    e.preventDefault()
    if (creando || sucursalId === null) return
    const datos = { nombre: nombre.trim(), email: email.trim().toLowerCase(), rol, sucursal_id: sucursalId }
    const malos: typeof errores = {
      ...(datos.nombre.length < 2 ? { nombre: 'Escribí el nombre.' } : {}),
      ...(!CORREO.test(datos.email) ? { email: 'Ese correo no está bien escrito.' } : {}),
      ...(!rol ? { rol: 'Elegí qué va a hacer en la app.' } : {}),
    }
    setErrores(malos)
    setError('')
    if (Object.keys(malos).length > 0) return
    setCreando(true)
    try {
      setClave(await darDeAltaUsuario(datos))
      releerUsuarios()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setCreando(false)
    }
  }

  return (
    <ModalBase title="Nuevo usuario" onClose={onClose} maxWidth="max-w-md" guardando={creando}
      hayCambios={clave === null && (nombre !== '' || email !== '' || rol !== '')}>
      {clave ? <ClaveParaPasar nombre={nombre.trim()} email={email.trim().toLowerCase()} clave={clave} onListo={onClose} /> : (
        <form onSubmit={e => { void crear(e) }} noValidate className="p-4 space-y-4">
          <FormField label="Nombre" error={errores.nombre} required>
            <input type="text" value={nombre} onChange={e => cambio('nombre', setNombre)(e.target.value)} maxLength={100} autoComplete="off" className={CAMPO} />
          </FormField>
          <FormField label="Correo" error={errores.email} hint="Con este correo entra a la app. No le llega ningún mail." required>
            <input type="email" value={email} onChange={e => cambio('email', setEmail)(e.target.value)} maxLength={254} autoComplete="off" autoCapitalize="none" className={CAMPO} />
          </FormField>
          <FormField label="Rol" error={errores.rol} required>
            <select value={rol} onChange={e => cambio('rol', setRol)(e.target.value)} className={CAMPO}>
              <option value="">Elegí…</option>
              {ROLES.map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}
            </select>
          </FormField>
          {hasMultipleSucursales ? (
            <FormField label="Sucursal" required>
              <select value={sucursalId ?? ''} onChange={e => setSucursalId(sucursales.find(s => String(s.id) === e.target.value)?.id ?? null)} className={CAMPO}>
                {sucursales.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </FormField>
          ) : (
            <p className="text-sm text-gray-700 dark:text-gray-300">Va a trabajar en <span className="font-medium">{currentSucursalNombre}</span>.</p>
          )}
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={creando}>Cancelar</Button>
            <Button type="submit" variant="primary" size="md" loading={creando} disabled={creando}>Dar de alta</Button>
          </div>
        </form>
      )}
    </ModalBase>
  )
}
