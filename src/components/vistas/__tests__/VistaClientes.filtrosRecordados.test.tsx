/** 16-2: volver a Clientes y encontrar la búsqueda y los filtros, con una salida a la vista. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import type { ClienteDB } from '../../../types'

const { ZONAS } = vi.hoisted(() => ({ ZONAS: [] as Array<{ id: number; nombre: string }> }))
vi.mock('../../../hooks/queries', () => ({
  useZonasEstandarizadasQuery: () => ({ data: ZONAS }),
  useUsuariosQuery: () => ({ data: [] }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalNombre: 'Centro' }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({}) }))

import VistaClientes from '../VistaClientes'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'

const CLIENTES = [
  { id: '1', nombre_fantasia: 'Autoservicio Uno', rubro: 'Kiosco', zona_id: 5, saldo_cuenta: 100, activo: true },
  { id: '2', nombre_fantasia: 'Despensa Dos', rubro: 'Almacén', zona_id: 5, saldo_cuenta: 0, activo: true },
] as unknown as ClienteDB[]

function montar({ sucursal = 1, verInactivos = false, onVerInactivosChange = vi.fn() } = {}) {
  return render(
    <VistaClientes
      clientes={CLIENTES} loading={false} isAdmin isPreventista={false} isEncargado={false}
      onNuevoCliente={() => {}} onEditarCliente={() => {}} onEliminarCliente={() => {}}
      onDesactivarCliente={() => {}} onReactivarCliente={() => {}} verInactivos={verInactivos}
      onVerInactivosChange={onVerInactivosChange} puedeDesactivar
      ambito={{ usuarioId: 'u1', sucursalId: sucursal }}
    />,
  )
}

const campo = () => screen.getByRole('textbox', { name: /buscar clientes/i })
const saldo = () => screen.getByRole('combobox', { name: /estado de cuenta/i })
const limpiar = () => screen.queryByRole('button', { name: 'Limpiar' })

beforeEach(() => {
  olvidarFiltrosRecordados()
  ZONAS.splice(0, ZONAS.length, { id: 5, nombre: 'Norte' })
})

describe('Clientes › búsqueda y filtros al volver (16-2)', () => {
  it('siguen puestos después de salir de la pantalla', async () => {
    const user = userEvent.setup()
    const primera = montar()
    await user.type(campo(), 'Auto')
    await user.selectOptions(saldo(), 'deben')
    await user.selectOptions(screen.getByRole('combobox', { name: /por zona/i }), '5')
    primera.unmount()

    montar()
    expect(campo()).toHaveValue('Auto')
    expect(saldo()).toHaveValue('deben')
    expect(screen.getByRole('combobox', { name: /por zona/i })).toHaveValue('5')
  })

  it('«Limpiar» está sólo con algo puesto y devuelve todo a fábrica', async () => {
    const user = userEvent.setup()
    montar()
    expect(limpiar()).not.toBeInTheDocument()

    await user.type(campo(), 'Auto')
    await user.selectOptions(saldo(), 'deben')
    await user.click(limpiar()!)

    expect(campo()).toHaveValue('')
    expect(saldo()).toHaveValue('todos')
    expect(limpiar()).not.toBeInTheDocument()
  })

  it('«Limpiar» también saca «Ver clientes inactivos»', async () => {
    const onVerInactivosChange = vi.fn()
    montar({ verInactivos: true, onVerInactivosChange })
    await userEvent.setup().click(limpiar()!)
    expect(onVerInactivosChange).toHaveBeenCalledWith(false)
  })

  it('una zona guardada que ya no existe se suelta en vez de dejar la lista vacía', async () => {
    const user = userEvent.setup()
    const primera = montar()
    await user.selectOptions(screen.getByRole('combobox', { name: /por zona/i }), '5')
    primera.unmount()

    ZONAS.splice(0, ZONAS.length, { id: 6, nombre: 'Sur' })
    montar()
    expect(screen.getByRole('combobox', { name: /por zona/i })).toHaveValue('')
    expect(screen.getByText('Despensa Dos')).toBeInTheDocument()
  })

  it('en otra sucursal arranca limpio', async () => {
    const user = userEvent.setup()
    const primera = montar()
    await user.type(campo(), 'Auto')
    primera.unmount()

    montar({ sucursal: 2 })
    expect(campo()).toHaveValue('')
  })
})

describe('Clientes › llegar desde un aviso', () => {
  let ir: ReturnType<typeof useNavigate>
  const Guia = () => { ir = useNavigate(); return null }
  const conRouter = (onVerInactivosChange = vi.fn(), verInactivos = false) => (
    <MemoryRouter initialEntries={['/clientes']}>
      <Guia />
      <VistaClientes
        clientes={CLIENTES} loading={false} isAdmin isPreventista={false} isEncargado={false}
        onNuevoCliente={() => {}} onEditarCliente={() => {}} onEliminarCliente={() => {}}
        onDesactivarCliente={() => {}} onReactivarCliente={() => {}} verInactivos={verInactivos}
        onVerInactivosChange={onVerInactivosChange} puedeDesactivar
        ambito={{ usuarioId: 'u1', sucursalId: 1 }}
      />
    </MemoryRouter>
  )
  const aviso = () => act(() => { void ir('/clientes', { state: { desdeAviso: true } }) })

  it('el aviso manda sobre lo guardado: ni la zona ni los inactivos esconden al cliente', async () => {
    const user = userEvent.setup()
    const primera = montar()
    await user.type(campo(), 'Auto')
    await user.selectOptions(screen.getByRole('combobox', { name: /por zona/i }), '5')
    primera.unmount()

    const onVerInactivosChange = vi.fn()
    render(conRouter(onVerInactivosChange, true))
    expect(campo()).toHaveValue('Auto')

    aviso()
    expect(campo()).toHaveValue('')
    expect(screen.getByRole('combobox', { name: /por zona/i })).toHaveValue('')
    expect(onVerInactivosChange).toHaveBeenCalledWith(false)
  })

  it('cada aviso limpia una sola vez: lo que se filtra después queda, y «atrás» no lo borra', async () => {
    const user = userEvent.setup()
    render(conRouter())
    aviso()
    await user.type(campo(), 'Auto')
    expect(campo()).toHaveValue('Auto')

    act(() => { void ir('/otra') })
    act(() => { void ir(-1) })
    expect(campo()).toHaveValue('Auto')
  })
})
