/** 16-6: el nombre del cliente abre su ficha y el número de pedido lleva a ese pedido. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { ReactElement } from 'react'

const { pedidoBuscado } = vi.hoisted(() => ({ pedidoBuscado: vi.fn() }))

vi.mock('../../hooks/supabase/base', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: (_c: string, id: unknown) => ({ single: () => pedidoBuscado(id) }) }) }),
  },
}))
vi.mock('../../hooks/queries/useClientesQuery', () => ({
  useClienteQuery: (id: string) => ({
    data: id ? { id: Number(id), nombre_fantasia: `Cliente ${id}` } : undefined,
    isError: false,
  }),
}))
vi.mock('../modals/ModalFichaCliente', () => ({
  default: ({ cliente, onClose }: { cliente: { nombre_fantasia: string }; onClose: () => void }) => (
    <div role="dialog" aria-label="Ficha cliente">
      <p>Ficha de {cliente.nombre_fantasia}</p>
      <button onClick={onClose}>Cerrar ficha</button>
    </div>
  ),
}))

import EnlaceCliente from './EnlaceCliente'
import EnlacePedido from './EnlacePedido'

const conQueries = (ui: ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

const Donde = () => <p data-testid="donde">{useLocation().pathname + useLocation().search}</p>

// Los `lazy` de la ficha, ya cargados: en frío y con la máquina cargada no entran en la espera de `findBy*`.
beforeAll(async () => {
  await import('./FichaPorId')
  await import('../modals/ModalFichaCliente')
}, 60_000)

beforeEach(() => {
  pedidoBuscado.mockReset()
  pedidoBuscado.mockResolvedValue({ data: { cliente_id: 41 }, error: null })
})
afterEach(cleanup)

describe('EnlacePedido', () => {
  it('lleva a /pedidos?pedido=N sin disparar la fila que lo contiene', async () => {
    const user = userEvent.setup()
    const fila = vi.fn()
    render(
      <MemoryRouter initialEntries={['/recorridos']}>
        <div onClick={fila}><EnlacePedido pedidoId={1301}>#1301</EnlacePedido></div>
        <Routes><Route path="*" element={<Donde />} /></Routes>
      </MemoryRouter>,
    )
    const enlace = screen.getByRole('link', { name: '#1301' })
    expect(enlace).toHaveClass('min-h-11', 'sm:min-h-0')
    await user.click(enlace)
    expect(screen.getByTestId('donde')).toHaveTextContent('/pedidos?pedido=1301')
    expect(fila).not.toHaveBeenCalled()
  })
})

describe('EnlaceCliente', () => {
  it('abre la ficha por id sin disparar la fila, tampoco con lo que se toca adentro de la ficha', async () => {
    const user = userEvent.setup()
    const fila = vi.fn()
    conQueries(<div onClick={fila}><EnlaceCliente clienteId={7} nombre="Kiosco Inventado" /></div>)
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    expect(await screen.findByText('Ficha de Cliente 7')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cerrar ficha' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fila).not.toHaveBeenCalled()
    expect(pedidoBuscado).not.toHaveBeenCalled()
  })

  it('con el pedido solo, busca de quién es recién al tocar', async () => {
    const user = userEvent.setup()
    conQueries(<EnlaceCliente pedidoId={1301} nombre="Kiosco Inventado" />)
    expect(pedidoBuscado).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    expect(await screen.findByText('Ficha de Cliente 41')).toBeInTheDocument()
    expect(pedidoBuscado).toHaveBeenCalledWith(1301)
  })

  it('un doble clic o un segundo toque no cancelan la apertura', async () => {
    const user = userEvent.setup()
    conQueries(<EnlaceCliente clienteId={7} nombre="Kiosco Inventado" />)
    await user.dblClick(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    expect(await screen.findByText('Ficha de Cliente 7')).toBeInTheDocument()
  })

  it('mientras busca lo dice, y otro toque no lo cancela', async () => {
    let contestar: (v: unknown) => void = () => {}
    pedidoBuscado.mockReturnValue(new Promise(r => { contestar = r }))
    const user = userEvent.setup()
    conQueries(<EnlaceCliente pedidoId={1301} nombre="Kiosco Inventado" />)
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Abriendo')
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    contestar({ data: { cliente_id: 41 }, error: null })
    expect(await screen.findByText('Ficha de Cliente 41')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('después de un error se puede reintentar, sin disparar la fila', async () => {
    pedidoBuscado.mockResolvedValueOnce({ data: null, error: { message: 'sin señal' } })
    const user = userEvent.setup()
    const fila = vi.fn()
    conQueries(<div onClick={fila}><EnlaceCliente pedidoId={1301} nombre="Kiosco Inventado" /></div>)
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    await user.click(await screen.findByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Ficha de Cliente 41')).toBeInTheDocument()
    expect(fila).not.toHaveBeenCalled()
  })

  it('si no se puede buscar, lo dice', async () => {
    pedidoBuscado.mockResolvedValue({ data: null, error: { message: 'sin señal' } })
    const user = userEvent.setup()
    conQueries(<EnlaceCliente pedidoId={1301} nombre="Kiosco Inventado" />)
    await user.click(screen.getByRole('button', { name: 'Kiosco Inventado' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo abrir la ficha')
  })

  it('para quien no puede entrar a la ficha, es texto', () => {
    render(<EnlaceCliente puede={false} clienteId={7} nombre="Kiosco Inventado" />)
    expect(screen.getByText('Kiosco Inventado')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
