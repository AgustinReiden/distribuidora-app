/**
 * Excepciones por cliente a la compra mínima y al envío (#1656, D4a): dos marcas por separado,
 * «Sin compra mínima» y «Sin cargo de envío». Sólo un admin las edita (y el server lo exige con
 * `trg_clientes_excepciones_solo_admin`); quien no es admin las ve de sólo lectura.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ModalCliente from './ModalCliente'
import type { ClienteDB } from '../../types'

vi.mock('../../hooks/queries', () => ({
  usePreventistasQuery: () => ({ data: [] }),
  useZonasEstandarizadasQuery: () => ({ data: [] }),
  useCategoriasQuery: () => ({ data: [] }),
  useProductosQuery: () => ({ data: [] }),
  useClientesQuery: () => ({ data: [] }),
  usePreventistaZonasQuery: () => ({ data: [] }),
  useDueniosZonasQuery: () => ({ data: new Map() }),
}))

vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ perfil: { rol: 'admin' }, user: { id: 'u-admin' } }),
}))

vi.mock('../AddressAutocomplete', () => ({
  AddressAutocomplete: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input data-testid="direccion" value={value} onChange={e => onChange(e.target.value)} />
  ),
}))

const onSave = vi.fn()
const onVerificarDuplicado = vi.fn()

function renderModal(props: { isAdmin: boolean; cliente?: ClienteDB | null }) {
  return render(
    <ModalCliente
      cliente={props.cliente ?? null}
      onSave={onSave}
      onVerificarDuplicado={onVerificarDuplicado}
      onClose={vi.fn()}
      guardando={false}
      isAdmin={props.isAdmin}
    />
  )
}

const clienteBase = {
  id: 440,
  razon_social: 'Comercial TP',
  nombre_fantasia: 'Comercial TP',
  direccion: 'Berutti 399',
  limite_credito: 0,
  dias_credito: 30,
  descuento_porcentaje: 0,
} as unknown as ClienteDB

beforeEach(() => {
  vi.clearAllMocks()
  onVerificarDuplicado.mockResolvedValue({
    bloquea: false, avisa: false, motivo: null, distancia_m: null, cliente_visible: null,
  })
})

describe('ModalCliente — sin compra mínima y sin cargo de envío (#1656)', () => {
  it('el admin ve las dos casillas, destildadas en un cliente común', () => {
    renderModal({ isAdmin: true, cliente: clienteBase })
    expect(screen.getByRole('checkbox', { name: /Sin compra mínima/ })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Sin cargo de envío/ })).not.toBeChecked()
  })

  it('quien no es admin no ve las casillas', () => {
    renderModal({ isAdmin: false, cliente: clienteBase })
    expect(screen.queryByRole('checkbox', { name: /Sin compra mínima/ })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /Sin cargo de envío/ })).toBeNull()
    expect(screen.queryByTestId('marcas-cliente-solo-lectura')).toBeNull()
  })

  it('quien no es admin ve de sólo lectura lo que el cliente tiene marcado', () => {
    renderModal({
      isAdmin: false,
      cliente: { ...clienteBase, sin_cargo_envio: true } as unknown as ClienteDB,
    })
    expect(screen.queryByRole('checkbox', { name: /Sin cargo de envío/ })).toBeNull()
    expect(screen.getByTestId('marcas-cliente-solo-lectura')).toHaveTextContent('Este cliente no paga envío.')
  })

  it('las dos marcas son independientes y viajan al guardar', async () => {
    renderModal({ isAdmin: true, cliente: clienteBase })
    fireEvent.click(screen.getByRole('checkbox', { name: /Sin cargo de envío/ }))
    expect(screen.getByRole('checkbox', { name: /Sin compra mínima/ })).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: /^guardar$/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalled(), { timeout: 5000 })
    expect(onSave.mock.calls[0][0]).toMatchObject({ sinCompraMinima: false, sinCargoEnvio: true })
  })

  it('un cliente que ya trae las marcas abre con ellas tildadas', () => {
    renderModal({
      isAdmin: true,
      cliente: { ...clienteBase, sin_compra_minima: true, sin_cargo_envio: true } as unknown as ClienteDB,
    })
    expect(screen.getByRole('checkbox', { name: /Sin compra mínima/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Sin cargo de envío/ })).toBeChecked()
  })
})
