/** «No se pudo entregar» desde la oficina: una sola vez, y el rechazo se lee en la ventana. */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PedidoDB } from '../../../types'

const { rpc, notify } = vi.hoisted(() => ({
  rpc: vi.fn(),
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('../../../hooks/supabase/base', () => ({ supabase: { rpc } }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => notify }))

import NoEntregaDeOficina from '../NoEntregaDeOficina'

const boleta = { id: '42', cliente: { nombre_fantasia: 'Kiosco de prueba con un nombre largo' } } as unknown as PedidoDB

function montar(onCerrar = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NoEntregaDeOficina pedido={boleta} onCerrar={onCerrar} />
    </QueryClientProvider>,
  )
  return onCerrar
}

const elegirCerrado = () => fireEvent.click(screen.getByRole('button', { name: /estaba cerrado/i }))
const confirmar = () => screen.getByRole('button', { name: 'Confirmar' })

beforeEach(() => { vi.clearAllMocks() })

describe('NoEntregaDeOficina', () => {
  it('registra una sola vez y no se deja cerrar mientras guarda', async () => {
    let soltar: (r: unknown) => void = () => {}
    rpc.mockReturnValue(new Promise(resolve => { soltar = resolve }))
    const onCerrar = montar()
    elegirCerrado()
    const boton = confirmar()

    fireEvent.click(boton)
    fireEvent.click(boton)
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(onCerrar).not.toHaveBeenCalled()

    soltar({ error: null })
    await waitFor(() => expect(onCerrar).toHaveBeenCalledTimes(1))
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('marcar_no_entregado', { p_pedido_id: 42, p_motivo: 'cerrado', p_nota: null })
  })

  it('el rechazo del server queda adentro y se puede reintentar', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'No es una parada de ninguna ruta en curso', code: '42501' } })
    rpc.mockResolvedValueOnce({ error: null })
    const onCerrar = montar()
    elegirCerrado()
    fireEvent.click(confirmar())

    expect(await screen.findByRole('alert')).toHaveTextContent('No es una parada de ninguna ruta en curso')
    expect(onCerrar).not.toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(onCerrar).toHaveBeenCalledTimes(1))
  })
})
