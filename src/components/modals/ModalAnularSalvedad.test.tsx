/**
 * `ModalAnularSalvedad` — el aviso de la merma que se anula.
 *
 * `anular_salvedad` anula la merma que dejó la salvedad: dañado/vencido desde
 * la mig 244, y el faltante de stock desde la 297 (#847), salvo en un regalo,
 * que no movió stock y no dejó merma. El aviso tiene que decir lo mismo que
 * hace el RPC.
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ModalAnularSalvedad from './ModalAnularSalvedad'
import type { SalvedadItemDBExtended } from '../../types'

const salvedad = (extra: Partial<SalvedadItemDBExtended>): SalvedadItemDBExtended => ({
  id: '1',
  pedido_id: '10',
  pedido_item_id: '100',
  producto_id: '5',
  cantidad_original: 10,
  cantidad_afectada: 3,
  cantidad_entregada: 7,
  motivo: 'faltante_stock',
  monto_afectado: 300,
  precio_unitario: 100,
  stock_devuelto: false,
  estado_resolucion: 'pendiente',
  es_bonificacion: false,
  ...extra,
} as unknown as SalvedadItemDBExtended)

const renderModal = (s: SalvedadItemDBExtended) =>
  render(<ModalAnularSalvedad salvedad={s} onAnular={vi.fn()} onClose={vi.fn()} />)

describe('ModalAnularSalvedad — aviso de la merma', () => {
  it.each(['producto_danado', 'producto_vencido', 'faltante_stock'] as const)(
    'con motivo %s avisa que anula la merma',
    motivo => {
      renderModal(salvedad({ motivo }))
      expect(screen.getByText(/anular la merma de 3 u\./)).toBeInTheDocument()
    }
  )

  it('un faltante sobre un regalo no dejó merma: no la anuncia', () => {
    renderModal(salvedad({ motivo: 'faltante_stock', es_bonificacion: true }))
    expect(screen.queryByText(/anular la merma/)).not.toBeInTheDocument()
  })

  it.each(['cliente_rechaza', 'error_pedido', 'diferencia_precio', 'otro', 'entregado_otro_cliente'] as const)(
    'con motivo %s no hay merma que anular',
    motivo => {
      renderModal(salvedad({ motivo }))
      expect(screen.queryByText(/anular la merma/)).not.toBeInTheDocument()
    }
  )
})

describe('ModalAnularSalvedad — la línea suma lo suyo (#1140)', () => {
  it('con la línea viva, anuncia que le suma lo afectado (no que vuelve a la cantidad original)', () => {
    renderModal(salvedad({ pedido_item_id: '100', cantidad_original: 10, cantidad_afectada: 3 }))
    expect(screen.getByText(/sumarle 3 u\. a la línea/)).toBeInTheDocument()
    expect(screen.queryByText(/a 10 u\./)).not.toBeInTheDocument()
  })

  it('sin línea (la salvedad la dejó en 0 y se borró), anuncia que devuelve lo suyo al pedido (#1161)', () => {
    renderModal(salvedad({ pedido_item_id: null as unknown as string, cantidad_afectada: 3 }))
    expect(screen.getByText(/devolver 3 u\. al pedido/)).toBeInTheDocument()
    expect(screen.queryByText(/sumarle/)).not.toBeInTheDocument()
  })
})

describe('ModalAnularSalvedad — el cobro que se repone (COB-A, mig 497)', () => {
  it('no dice que el cliente vuelve a pagar: dice que se repone el cobro recortado', () => {
    renderModal(salvedad({ monto_afectado: 300 }))
    expect(screen.queryByText(/el cliente vuelve a pagar/i)).not.toBeInTheDocument()
    expect(screen.getByText(/reponer ese cobro/i)).toBeInTheDocument()
  })

  const anularConRespuesta = async (respuesta: { cobroSinReponer?: number } | void) => {
    const onAnular = vi.fn().mockResolvedValue(respuesta)
    const onClose = vi.fn()
    render(<ModalAnularSalvedad salvedad={salvedad({})} onAnular={onAnular} onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    await waitFor(() => expect(onAnular).toHaveBeenCalledTimes(1))
    return { onClose }
  }

  it('si el server no pudo reponer parte del cobro, lo avisa y no se cierra solo', async () => {
    const { onClose } = await anularConRespuesta({ cobroSinReponer: 1250 })

    const aviso = await screen.findByRole('alert')
    expect(aviso).toHaveTextContent(/quedó anulada, pero parte del cobro no se pudo reponer/i)
    expect(aviso).toHaveTextContent(/1\.250/)
    expect(onClose).not.toHaveBeenCalled()
    // Ya está anulada: no se ofrece anular de nuevo, sólo cerrar.
    expect(screen.queryByRole('button', { name: /^anular salvedad$/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^entendido$/i }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('si volvió todo el cobro, se cierra sin aviso', async () => {
    const { onClose } = await anularConRespuesta({ cobroSinReponer: 0 })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('sin respuesta (el caller no la pasa), se cierra como siempre', async () => {
    const { onClose } = await anularConRespuesta(undefined)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

// T5 (decisión del dueño 28/11): con la boleta entregada en un día con la caja cerrada, el admin elige a
// dónde va la diferencia que recortó la salvedad, y el modal lo pide cuando el server lo avisa.
describe('ModalAnularSalvedad — la caja de ese día está cerrada', () => {
  it('pide elegir y vuelve a anular con lo elegido', async () => {
    const pideDestino = Object.assign(new Error('La caja de ese día está cerrada.'), { pideDestino: true })
    const onAnular = vi.fn()
      .mockRejectedValueOnce(pideDestino)
      .mockResolvedValueOnce({ cobroSinReponer: 0 })
    const onClose = vi.fn()
    render(<ModalAnularSalvedad salvedad={salvedad({ motivo: 'cliente_rechaza' })} onAnular={onAnular} onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    await waitFor(() => expect(onAnular).toHaveBeenCalledTimes(1))
    expect(onAnular).toHaveBeenNthCalledWith(1, 'cargada de más', undefined)

    expect(await screen.findByText(/¿a dónde va la diferencia\?/)).toBeInTheDocument()
    // Sin elegir no vuelve a llamar.
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    expect(await screen.findByText(/Elegí a dónde va la diferencia/)).toBeInTheDocument()
    expect(onAnular).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('radio', { name: /a la caja de quien cobró/i }))
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    await waitFor(() => expect(onAnular).toHaveBeenCalledTimes(2))
    expect(onAnular).toHaveBeenNthCalledWith(2, 'cargada de más', 'cobrador')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

// #1760: el pedido se editó después de la salvedad: sólo se puede anular la marca.
describe('ModalAnularSalvedad — pedido editado después de la salvedad', () => {
  const pedidoEditado = () => Object.assign(new Error('El pedido se editó'), { pedidoEditado: true })

  it('pasa al paso "sólo la marca" y pide el motivo antes de anular', async () => {
    const onAnular = vi.fn().mockRejectedValue(pedidoEditado())
    const onAnularSoloMarca = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<ModalAnularSalvedad salvedad={salvedad({})} onAnular={onAnular} onAnularSoloMarca={onAnularSoloMarca} onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))

    expect(await screen.findByText(/anular de la forma común las sumaría otra vez/i)).toBeInTheDocument()
    expect(screen.queryByText(/anular mueve stock y plata/i)).not.toBeInTheDocument()
    expect(onAnularSoloMarca).not.toHaveBeenCalled()

    // Motivo vacío: no guarda.
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: '' } })
    expect(screen.getByRole('button', { name: /^anular sólo la marca$/i })).toBeDisabled()

    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'la edición ya lo corrigió' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular sólo la marca$/i }))
    await waitFor(() => expect(onAnularSoloMarca).toHaveBeenCalledWith('la edición ya lo corrigió'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onAnular).toHaveBeenCalledTimes(1)
  })

  it('con merma, avisa que la merma se anula y la rotura se compensa (decisión del dueño 07/12)', async () => {
    const onAnular = vi.fn().mockRejectedValue(pedidoEditado())
    render(<ModalAnularSalvedad salvedad={salvedad({ motivo: 'producto_danado' })} onAnular={onAnular} onAnularSoloMarca={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    expect(await screen.findByText(/La merma de 3 u\. que dejó se anula y esas unidades vuelven al\s+stock/)).toBeInTheDocument()
    expect(screen.getByText(/se le compensa/)).toBeInTheDocument()
  })

  it('sin merma (rechazo del cliente), no anuncia la merma', async () => {
    const onAnular = vi.fn().mockRejectedValue(pedidoEditado())
    render(<ModalAnularSalvedad salvedad={salvedad({ motivo: 'cliente_rechaza' })} onAnular={onAnular} onAnularSoloMarca={vi.fn()} onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    await screen.findByText(/anular de la forma común las sumaría otra vez/i)
    expect(screen.queryByText(/vuelven al\s+stock/)).not.toBeInTheDocument()
  })

  it('si el server rechaza la marca (salvedad_de_combo), muestra el error tal cual y no se cierra', async () => {
    const onAnular = vi.fn().mockRejectedValue(pedidoEditado())
    const onAnularSoloMarca = vi.fn().mockRejectedValue(new Error('Esta salvedad es sobre un combo'))
    const onClose = vi.fn()
    render(<ModalAnularSalvedad salvedad={salvedad({})} onAnular={onAnular} onAnularSoloMarca={onAnularSoloMarca} onClose={onClose} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^anular sólo la marca$/i }))
    expect(await screen.findByText('Esta salvedad es sobre un combo')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('sin onAnularSoloMarca, el rechazo se muestra como cualquier error', async () => {
    const onAnular = vi.fn().mockRejectedValue(pedidoEditado())
    render(<ModalAnularSalvedad salvedad={salvedad({})} onAnular={onAnular} onClose={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/se cargó por error/i), { target: { value: 'cargada de más' } })
    fireEvent.click(screen.getByRole('button', { name: /^anular salvedad$/i }))
    expect(await screen.findByText('El pedido se editó')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sólo la marca/i })).not.toBeInTheDocument()
  })
})
