/**
 * ModalCliente:
 *  - 15-5: con algo cargado, la X y Escape preguntan «Salir sin guardar» (decisión 4 del dueño).
 *    Sin tocar nada no pregunta, aunque la zona se haya completado sola. «Cancelar» no pregunta.
 *  - 11-6: el preventista con zonas no guarda un alta sin zona, y un guardado rechazado no queda suelto.
 */
import process from 'node:process'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ModalCliente from './ModalCliente'
import type { ClienteDB } from '../../types'

const m = vi.hoisted(() => ({
  auth: { perfil: { rol: 'admin' }, user: { id: 'u-admin' } } as { perfil: { rol: string }; user: { id: string } },
  zonasPropias: [] as string[],
}))

vi.mock('../../hooks/queries', () => ({
  usePreventistasQuery: () => ({ data: [] }),
  useZonasEstandarizadasQuery: () => ({ data: [{ id: '10', nombre: 'Zona Centro' }, { id: '11', nombre: 'Zona Norte' }] }),
  useCategoriasQuery: () => ({ data: [] }),
  useProductosQuery: () => ({ data: [] }),
  useClientesQuery: () => ({ data: [] }),
  usePreventistaZonasQuery: (id?: string) => ({ data: id ? m.zonasPropias : [] }),
  useDueniosZonasQuery: () => ({ data: new Map() }),
}))
vi.mock('../../contexts/AuthDataContext', () => ({ useAuthData: () => m.auth }))
vi.mock('../AddressAutocomplete', () => ({
  AddressAutocomplete: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input data-testid="direccion" value={value} onChange={e => onChange(e.target.value)} />
  ),
}))

const onSave = vi.fn()
const onClose = vi.fn()

function montar(props: { cliente?: ClienteDB | null; isAdmin?: boolean } = {}) {
  const user = userEvent.setup()
  const utils = render(
    <ModalCliente
      cliente={props.cliente ?? null}
      onSave={onSave}
      onClose={onClose}
      guardando={false}
      isAdmin={props.isAdmin ?? false}
    />,
  )
  return { user, ...utils }
}

const comoPreventista = (zonas: string[]) => {
  m.auth = { perfil: { rol: 'preventista' }, user: { id: 'p-1' } }
  m.zonasPropias = zonas
}
/** La foto de «cómo abrió» se saca en un `setTimeout 0`: dejarlo correr. */
const asentar = () => act(async () => { await new Promise(r => setTimeout(r, 5)) })
const pregunta = () => screen.queryByRole('button', { name: 'Salir igual' })
const x = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Cerrar' }))
const zona = () => screen.getByRole('combobox', { name: 'Zona' }) as HTMLSelectElement
const guardar = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: /^guardar$/i }))

const EXISTENTE = {
  id: 7, razon_social: 'Kiosco', nombre_fantasia: 'Kiosco', direccion: 'Calle Inventada 1',
  horarios_atencion: '08:00-12:00', preventista_ids: [],
} as unknown as ClienteDB

async function llenarAlta(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Raz[oó]n Social/i), 'Persona de Prueba')
  await user.type(screen.getByLabelText(/Nombre.*Fantas/i), 'Despensa Nueva')
  await user.type(screen.getByTestId('direccion'), 'Calle Inventada 1')
}

beforeEach(() => {
  m.auth = { perfil: { rol: 'admin' }, user: { id: 'u-admin' } }
  m.zonasPropias = []
  vi.clearAllMocks()
  onSave.mockResolvedValue(undefined)
})

describe('15-5: «¿Salir sin guardar?»', () => {
  it.each([
    ['el nombre', async (user: ReturnType<typeof userEvent.setup>) => { await user.type(screen.getByLabelText(/Nombre.*Fantas/i), 'Despensa') }],
    ['un día de atención', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'Lunes' })) }],
    ['un horario', async (user: ReturnType<typeof userEvent.setup>) => { await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de apertura' }), '08:00') }],
  ])('tras cargar %s, la X pregunta y no cierra', async (_que, accion) => {
    const { user } = montar()
    await asentar()
    await accion(user)
    await x(user)

    expect(pregunta()).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape también pregunta, y «Salir igual» cierra', async () => {
    const { user } = montar()
    await asentar()
    await user.type(screen.getByLabelText(/Nombre.*Fantas/i), 'Despensa')
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Salir igual' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('«Cancelar» cierra sin preguntar', async () => {
    const { user } = montar()
    await asentar()
    await user.type(screen.getByLabelText(/Nombre.*Fantas/i), 'Despensa')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(pregunta()).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['un alta sin tocar', () => montar()],
    ['una edición sin tocar', () => montar({ cliente: EXISTENTE, isAdmin: true })],
    ['un alta de preventista con la zona puesta sola', () => { comoPreventista(['10']); return montar() }],
  ])('%s cierra de una', async (_caso, abrir) => {
    const { user } = abrir()
    await asentar()
    await x(user)

    expect(pregunta()).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('las zonas que llegan después de abrir no cuentan como cambio', async () => {
    comoPreventista([])
    const { user, rerender } = montar()
    await asentar()
    m.zonasPropias = ['10']
    rerender(<ModalCliente cliente={null} onSave={onSave} onClose={onClose} guardando={false} />)
    expect(zona().value).toBe('10')
    await x(user)

    expect(pregunta()).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('elegir la zona a mano sí es un cambio', async () => {
    comoPreventista(['10', '11'])
    const { user } = montar()
    await asentar()
    await user.selectOptions(zona(), '11')
    await x(user)

    expect(pregunta()).toBeInTheDocument()
  })

  it('con el guardado en vuelo, la X no cierra ni pregunta «no se guardó»', async () => {
    const user = userEvent.setup()
    render(<ModalCliente cliente={EXISTENTE} onSave={onSave} onClose={onClose} guardando isAdmin />)
    await asentar()
    await x(user)

    expect(pregunta()).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('11-6: el preventista con zonas y el alta', () => {
  it('sin zona elegida no guarda y el campo queda en rojo con su motivo', async () => {
    comoPreventista(['10', '11'])
    const { user } = montar()
    await llenarAlta(user)
    await guardar(user)

    expect(onSave).not.toHaveBeenCalled()
    expect(zona()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Elegí una de tus zonas: el cliente nuevo tiene que quedar en una.')).toBeInTheDocument()

    await user.selectOptions(zona(), '11')
    expect(screen.queryByText(/tiene que quedar en una/)).not.toBeInTheDocument()
    await guardar(user)
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0].zona_id).toBe('11')
  })

  it('en la edición no se exige', async () => {
    comoPreventista(['10', '11'])
    const { user } = montar({ cliente: EXISTENTE })
    await guardar(user)

    await waitFor(() => expect(onSave).toHaveBeenCalled())
  })

  it('a quien no tiene zonas no se le exige', async () => {
    comoPreventista([])
    const { user } = montar()
    await llenarAlta(user)
    await guardar(user)

    await waitFor(() => expect(onSave).toHaveBeenCalled())
  })

  it('un guardado rechazado no queda como error sin atrapar y el formulario sigue abierto', async () => {
    // Sin `vi.fn` en el camino: vitest le engancha un `then` a lo que devuelve el mock y el rechazo
    // quedaría «atendido» aunque el formulario no lo espere.
    let llamado = false
    const rechazos: unknown[] = []
    const anotar = (razon: unknown) => { rechazos.push(razon) }
    const previos = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', anotar)
    try {
      const user = userEvent.setup()
      render(
        <ModalCliente
          cliente={EXISTENTE}
          onSave={() => { llamado = true; return Promise.reject(new Error('La base lo rechazó')) }}
          onClose={onClose}
          guardando={false}
          isAdmin
        />,
      )
      await guardar(user)
      await waitFor(() => expect(llamado).toBe(true))
      await asentar()

      expect(rechazos).toEqual([])
      expect(screen.getByRole('button', { name: /^guardar$/i })).toBeEnabled()
    } finally {
      process.removeAllListeners('unhandledRejection')
      for (const l of previos) process.on('unhandledRejection', l)
    }
  })
})
