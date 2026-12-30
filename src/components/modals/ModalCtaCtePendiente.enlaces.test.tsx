/** 16-6: desde «Entregado sin cobrar» se llega a la ficha y al pedido; ir al pedido cierra la ventana. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { asentar, atras, marca } from '../../test/atrasHelpers'
import { reiniciarAtrasModales } from '../../utils/atrasModales'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../hooks/supabase/base', () => ({
  supabase: { rpc },
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

import ModalCtaCtePendiente from './ModalCtaCtePendiente'

const FILA = { pedido_id: 1301, cliente_id: 7, cliente_nombre: 'Kiosco Inventado', total: 100, saldo: 100, dias: 3 }

function Rendiciones() {
  const [abierto, setAbierto] = useState(false)
  return (
    <div>
      <h1>Rendiciones</h1>
      <button onClick={() => setAbierto(true)}>Entregado sin cobrar</button>
      {abierto && <ModalCtaCtePendiente fechaDesde="2026-10-01" fechaHasta="2026-10-07" onClose={() => setAbierto(false)} />}
    </div>
  )
}

beforeEach(() => {
  reiniciarAtrasModales()
  window.history.replaceState(null, '', '/inicio')
  window.history.pushState(null, '', '/rendiciones')
  rpc.mockResolvedValue({ data: [FILA], error: null })
})
afterEach(async () => {
  cleanup()
  await asentar()
  reiniciarAtrasModales()
})

describe('ModalCtaCtePendiente — enlaces (16-6)', () => {
  it('el cliente abre su ficha, y el pedido cierra la ventana y deja un solo «atrás» para volver', async () => {
    const user = userEvent.setup()
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/rendiciones" element={<Rendiciones />} />
          <Route path="/pedidos" element={<h1>Pedidos</h1>} />
          <Route path="/inicio" element={<h1>Inicio</h1>} />
        </Routes>
      </BrowserRouter>,
    )
    await user.click(screen.getByRole('button', { name: 'Entregado sin cobrar' }))
    await asentar()
    expect(await screen.findByRole('button', { name: 'Kiosco Inventado' })).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: '#1301' }))
    await asentar()
    expect(await screen.findByRole('heading', { name: 'Pedidos' })).toBeInTheDocument()
    expect(window.location.search).toBe('?pedido=1301')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(marca()).toBeUndefined()

    await atras()
    expect(window.location.pathname).toBe('/rendiciones')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await atras()
    expect(window.location.pathname).toBe('/inicio')
  })
})
