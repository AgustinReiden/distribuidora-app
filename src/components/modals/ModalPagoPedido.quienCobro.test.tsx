/**
 * T4 (#1710): cada cobro va a la caja de quien lo cobró. En «Entregar y registrar pago» la oficina
 * carga la entrega a nombre del chofer: el cobro es del chofer, y el admin puede elegir otro. En el
 * cobro de una boleta desde la oficina también se propone a su chofer (decisión del dueño, 24/12); sin
 * chofer, es de quien lo carga.
 */
import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'

// La fecha mínima de cada caja: el día siguiente al último que se le cerró.
const minimas = vi.hoisted(() => ({ de: {} as Record<string, string> }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa ? minimas.de[de ?? ''] : undefined),
  useFechasMinimasPorCobrador: () => new Map(),
}))

const caja = vi.hoisted(() => ({ cerrada: false, controlada: false }))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRendicionCerradaQuery: () => ({ data: caja.cerrada }),
  useControlRendicionCerradoQuery: () => ({ data: caja.controlada }),
}))
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))

import ModalPagoPedido, { type ModalPagoPedidoProps } from './ModalPagoPedido'
import type { PedidoDB } from '../../types'
import { fijarUsuarioRequestIds, guardarCobroSinConfirmar } from '../../utils/requestIdPersistente'
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from '../../utils/formatters'

const pedido = { id: '4625', cliente_id: '1', total: 10000, transportista_id: 'chofer-a' } as unknown as PedidoDB
const personas = [
  { id: 'admin-1', nombre: 'Admin' },
  { id: 'chofer-a', nombre: 'Chofer A' },
  { id: 'encargada', nombre: 'Encargada' },
]

function renderModal(extra: Partial<ModalPagoPedidoProps> = {}) {
  return render(
    <ModalPagoPedido
      pedido={pedido}
      pagosPrevios={[]}
      onConfirmar={vi.fn().mockResolvedValue(undefined)}
      onClose={vi.fn()}
      guardando={false}
      {...extra}
    />,
  )
}
const inputMonto = (): HTMLInputElement => screen.getAllByPlaceholderText(/0[.,]00/i)[0] as HTMLInputElement

afterEach(() => { cleanup(); caja.cerrada = false; caja.controlada = false; minimas.de = {}; window.localStorage.clear() })

describe('ModalPagoPedido — quién cobró (T4)', () => {
  it('sin la lista (no es admin) no hay selector ni se manda quién cobró', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    expect(screen.queryByLabelText(/quién cobró/i)).toBeNull()
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).not.toHaveProperty('cobradoPor')
  })

  it('el admin, al entregar con pago, arranca en el chofer de la boleta: $ 10.000 a la caja de Chofer A', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('chofer-a')
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('chofer-a')
  })

  it('el admin elige que lo cobró la encargada', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    fireEvent.change(screen.getByLabelText(/quién cobró/i), { target: { value: 'encargada' } })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('encargada')
  })

  it('en el cobro de una boleta desde la oficina también propone a su chofer, y dice en qué caja entra', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    expect((screen.getByLabelText(/quién cobró/i) as HTMLSelectElement).value).toBe('chofer-a')
    expect(screen.getByText(`Entra en la caja de Chofer A del ${formatDate(fechaLocalISO())}`)).toBeInTheDocument()
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('chofer-a')
  })

  it('el encargado elige entre él y el chofer de la boleta', () => {
    renderModal({ quienesCobran: personas, yoId: 'encargada' })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(Array.from(select.options).map(o => o.value)).toEqual(['', 'chofer-a'])
    fireEvent.change(select, { target: { value: '' } })
    expect(screen.getByText(/^Entra en tu caja del /)).toBeInTheDocument()
  })

  it('con la caja del chofer ya controlada no promete que entra en ésa', () => {
    caja.controlada = true
    renderModal({ isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    expect(screen.getByText(/caja de Chofer A .* ya se controló: este cobro entra en la siguiente/)).toBeInTheDocument()
    expect(screen.queryByText(/^Entra en/)).toBeNull()
  })

  it('un cobro sin confirmar que viajó sin nadie vuelve en «Yo» y con su clave; cambiarle la caja no lo hace otro cobro', async () => {
    fijarUsuarioRequestIds('admin-1')
    guardarCobroSinConfirmar({
      pedidoId: '4625', fechaPago: fechaLocalISO(), observaciones: '', pagos: [{ formaPago: 'efectivo', monto: 10000 }],
      clientRequestId: 'clave-1', pagadoAntes: 0,
    })
    const onConfirmar = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('')
    const cobrar = async (veces: number) => {
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(veces))
      return onConfirmar.mock.calls[veces - 1][0]
    }
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    expect(await cobrar(1)).toMatchObject({ cobradoPor: null, clientRequestIds: ['clave-1'] })
    fireEvent.change(select, { target: { value: 'chofer-a' } })
    // Con la misma clave, si el primero había entrado el server rechaza éste en vez de cobrar dos veces.
    expect(await cobrar(2)).toMatchObject({ cobradoPor: 'chofer-a', clientRequestIds: ['clave-1'] })
  })

  it('un cobro parcial cortado se repite con la misma clave aunque se cambie quién cobró', async () => {
    fijarUsuarioRequestIds('admin-1')
    const onConfirmar = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.change(inputMonto(), { target: { value: '3000' } })
    const cobrar = async (veces: number) => {
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(veces))
      return onConfirmar.mock.calls[veces - 1][0]
    }
    const uno = await cobrar(1)
    fireEvent.change(screen.getByLabelText(/quién cobró/i), { target: { value: '' } })
    const otro = await cobrar(2)
    expect([uno.cobradoPor, otro.cobradoPor]).toEqual(['chofer-a', null])
    expect(otro.clientRequestIds).toEqual(uno.clientRequestIds)
  })

  describe('un adelanto de sueldo no es de ninguna caja', () => {
    const forma = () => screen.getAllByRole('combobox')
      .find(c => (c as HTMLSelectElement).querySelector('option[value="adelanto_sueldo"]')) as HTMLSelectElement
    const conAdelanto = async (extra: Partial<ModalPagoPedidoProps> = {}) => {
      const onConfirmar = vi.fn().mockResolvedValue(undefined)
      renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1', admiteAdelantoSueldo: true, ...extra })
      await waitFor(() => expect(inputMonto().value).toBe('10.000'))
      fireEvent.change(forma(), { target: { value: 'adelanto_sueldo' } })
      return onConfirmar
    }

    it('no se le pone al chofer ni lo frena su caja cerrada: va a nombre de quien lo carga y no se pregunta', async () => {
      minimas.de = { 'chofer-a': '2099-01-02' }
      const onConfirmar = await conAdelanto()
      expect(screen.queryByLabelText(/quién cobró/i)).toBeNull()
      expect(screen.getByText(/no es plata de ninguna caja/)).toBeInTheDocument()
      expect(document.querySelector('input[type="date"][min="2099-01-02"]')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
      expect(onConfirmar.mock.calls[0][0]).toMatchObject({ cobradoPor: null, pagos: [{ formaPago: 'adelanto_sueldo' }] })
    })

    it('partido con efectivo sí es de una caja: vuelve a proponer al chofer', async () => {
      const onConfirmar = await conAdelanto()
      fireEvent.change(inputMonto(), { target: { value: '4000' } })
      fireEvent.click(screen.getByRole('button', { name: /agregar/i }))
      expect((screen.getByLabelText(/quién cobró/i) as HTMLSelectElement).value).toBe('chofer-a')
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
      expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('chofer-a')
    })

    it('uno sin confirmar se repite como viajó', async () => {
      fijarUsuarioRequestIds('admin-1')
      guardarCobroSinConfirmar({
        pedidoId: '4625', fechaPago: fechaLocalISO(), observaciones: '', pagos: [{ formaPago: 'adelanto_sueldo', monto: 10000 }],
        clientRequestId: 'clave-1', pagadoAntes: 0, cobradoPor: 'chofer-a',
      })
      const onConfirmar = await conAdelanto()
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
      expect(onConfirmar.mock.calls[0][0]).toMatchObject({ cobradoPor: 'chofer-a', clientRequestIds: ['clave-1'] })
    })
  })

  it('sin la lista de personas, un cobro sin confirmar no cambia de persona', async () => {
    fijarUsuarioRequestIds('admin-1')
    guardarCobroSinConfirmar({
      pedidoId: '4625', fechaPago: fechaLocalISO(), observaciones: '', pagos: [{ formaPago: 'efectivo', monto: 10000 }],
      clientRequestId: 'clave-1', pagadoAntes: 0, cobradoPor: 'encargada',
    })
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: [], yoId: 'admin-1' })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).toMatchObject({ cobradoPor: 'encargada', clientRequestIds: ['clave-1'] })
  })

  it('una boleta sin chofer, desde la oficina, arranca en «Yo» (null)', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  pedido: { ...pedido, transportista_id: null } as unknown as PedidoDB })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('')
    // «Yo» no se repite en la lista.
    expect(Array.from(select.options).map(o => o.value)).toEqual(['', 'chofer-a', 'encargada'])
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBeNull()
  })
})

describe('ModalPagoPedido — una fecha futura tipeada', () => {
  const manana = sumarDiasAFechaISO(fechaLocalISO(), 1)
  const fecha = (dia: string) => fireEvent.change(screen.getByLabelText('Fecha de pago'), { target: { value: dia } })
  const boton = () => screen.getByRole('button', { name: /registrar pago/i })

  it('va en rojo, no promete ninguna caja y no deja guardar', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fecha(manana)
    expect(screen.getByRole('alert')).toHaveTextContent(`La fecha del pago (${formatDate(manana)}) no puede ser posterior a hoy.`)
    expect(screen.getByLabelText('Fecha de pago')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText(/Entra en/)).toBeNull()
    expect(boton()).toBeDisabled()
    fireEvent.click(boton())
    expect(onConfirmar).not.toHaveBeenCalled()
    fecha(fechaLocalISO())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/Entra en la caja de Chofer A del/)).toBeInTheDocument()
    expect(boton()).toBeEnabled()
  })
})

describe('ModalPagoPedido — el rechazo por caja cerrada', () => {
  const rechazo = 'La caja de la sucursal esta cerrada hasta el 28/12/2026 para quien cobró (su rendicion esta controlada). '
    + 'No se puede registrar/editar un pago con fecha 27/12/2026. Reabri la rendicion de ese dia para hacer cambios.'
  const NOMBRADO = 'La caja de Chofer A está cerrada hasta el 28/12/2026: no se puede cargar un cobro con fecha 27/12/2026.'

  const rechazado = async () => {
    renderModal({ onConfirmar: vi.fn().mockRejectedValue(new Error(rechazo)), isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await screen.findByText(new RegExp(NOMBRADO))
    expect(screen.queryByText(/caja de la sucursal/)).toBeNull()
  }

  it('nombra de quién es la caja, y se borra al cambiar quién cobró', async () => {
    await rechazado()
    fireEvent.change(screen.getByLabelText(/quién cobró/i), { target: { value: '' } })
    expect(screen.queryByText(new RegExp(NOMBRADO))).toBeNull()
  })

  it('se borra al cambiar la fecha', async () => {
    await rechazado()
    fireEvent.change(screen.getByLabelText('Fecha de pago'), { target: { value: '2026-01-05' } })
    expect(screen.queryByText(new RegExp(NOMBRADO))).toBeNull()
  })
})
