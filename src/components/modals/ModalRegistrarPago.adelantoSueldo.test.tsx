/**
 * #832 — "Adelanto de sueldo" en ModalRegistrarPago.
 * Se ofrece SOLO cuando el caller es la ficha del cliente (`permitirAdelantoSueldo`);
 * cuenta_corriente sigue sin ofrecerse. El schema acepta adelanto_sueldo.
 *
 * #1721 (decisión del dueño 28/11): un adelanto va contra una boleta concreta y nunca deja
 * saldo a favor. Se ofrece sólo con una boleta elegida (la cobra `registrar_pagos_pedido`,
 * con el tope de lo que falta); a cuenta general (el FIFO de la ficha) no. Al revés de #1293.
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// «Quién cobró» trae el barrel de queries, y con él el cliente real (sin .env: "supabaseUrl is required").
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
}))
// El aviso del adelanto con la caja cerrada (#1853) pregunta por la caja de quien lo carga.
vi.mock('../../hooks/useCajaDelCobro', () => ({ useCajaDelCobro: () => ({ estado: 'abierta', cerradaHasta: null, controladaEseDia: false }) }))

import ModalRegistrarPago, { modalPagoSchema } from './ModalRegistrarPago'
import type { ClienteDB, Pedido } from '../../types'

const cliente = { id: '1', nombre_fantasia: 'Empleado Pérez' } as unknown as ClienteDB

const AVISO_NO_EMPLEADO =
  'Este cliente no es la ficha de un empleado: el adelanto de sueldo no se le puede descontar. Vinculá la ficha desde Personal o elegí otra forma de pago.'
const AVISO_COMPROBANDO = 'Comprobando si es la ficha de un empleado…'

const boleta = { id: '5', cliente_id: '1', estado_pago: 'pendiente', total: 1000, monto_pagado: 0 } as unknown as Pedido

function renderModal(
  permitirAdelantoSueldo?: boolean,
  pedidos: Pedido[] = [],
  onConfirmar: () => Promise<never> = async () => ({}) as never,
  clienteEsEmpleado?: boolean | null,
) {
  return render(
    <ModalRegistrarPago
      cliente={cliente}
      saldoPendiente={1000}
      pedidos={pedidos}
      onClose={() => {}}
      onConfirmar={onConfirmar}
      permitirAdelantoSueldo={permitirAdelantoSueldo}
      clienteEsEmpleado={clienteEsEmpleado}
    />,
  )
}

// El selector de la boleta es el último combobox (en el dividido, antes van las formas).
async function elegirBoleta(user: ReturnType<typeof userEvent.setup>, valor = '5') {
  const selects = screen.getAllByRole('combobox')
  await user.selectOptions(selects[selects.length - 1], valor)
}

describe('ModalRegistrarPago · adelanto de sueldo', () => {
  it('no se ofrece por defecto', async () => {
    const user = userEvent.setup()
    renderModal(false, [boleta])
    await elegirBoleta(user)
    expect(screen.queryByText('Adelanto de sueldo')).toBeNull()
    expect(screen.getByText('Efectivo')).toBeTruthy()
  })

  it('desde la ficha se ofrece sólo con una boleta elegida, y cuenta_corriente no', async () => {
    const user = userEvent.setup()
    renderModal(true, [boleta])
    // A cuenta general (el FIFO) no: un adelanto no deja saldo a favor.
    expect(screen.queryByText('Adelanto de sueldo')).toBeNull()

    await elegirBoleta(user)
    expect(screen.getByText('Adelanto de sueldo')).toBeTruthy()
    expect(screen.queryByText('Cuenta corriente')).toBeNull()

    await elegirBoleta(user, '')
    expect(screen.queryByText('Adelanto de sueldo')).toBeNull()
  })

  it('sin boletas pendientes no se ofrece', () => {
    renderModal(true, [])
    expect(screen.queryByText('Adelanto de sueldo')).toBeNull()
  })

  it('el schema ya no acepta vale_blanco (ahora es un comprobante, no una forma de pago)', () => {
    const r = modalPagoSchema.safeParse({ monto: 500, formaPago: 'vale_blanco' })
    expect(r.success).toBe(false)
  })

  it('si estaba elegido y se vuelve a cuenta general, el pago sale en efectivo', async () => {
    const user = userEvent.setup()
    const onConfirmar = vi.fn(async () => ({ monto: 1000 }) as never)
    renderModal(true, [boleta], onConfirmar, true)

    await elegirBoleta(user)
    await user.click(screen.getByText('Adelanto de sueldo'))
    await elegirBoleta(user, '')
    await user.click(screen.getByRole('button', { name: 'Total' }))
    await user.click(screen.getByRole('button', { name: 'Registrar' }))

    expect(onConfirmar).toHaveBeenCalledTimes(1)
    expect(onConfirmar).toHaveBeenCalledWith(expect.objectContaining({ pedidoId: null, formaPago: 'efectivo' }))
  })

  it('el schema acepta adelanto_sueldo', () => {
    const r = modalPagoSchema.safeParse({ monto: 500, formaPago: 'adelanto_sueldo' })
    expect(r.success).toBe(true)
  })

  it('con la ficha de un empleado y sin boleta elegida, dice que el adelanto va contra una boleta', () => {
    renderModal(true, [boleta], undefined, true)
    expect(screen.getByTestId('aviso-adelanto-con-boleta')).toBeTruthy()
  })

  describe('aviso según si el cliente es la ficha de un empleado', () => {
    const botonRegistrar = () => screen.getByRole('button', { name: 'Registrar' }) as HTMLButtonElement

    it('adelanto con un cliente que no es empleado: avisa y no deja confirmar', async () => {
      const user = userEvent.setup()
      const onConfirmar = vi.fn(async () => ({ monto: 1000 }) as never)
      renderModal(true, [boleta], onConfirmar, false)
      expect(screen.queryByRole('alert')).toBeNull()

      await elegirBoleta(user)
      await user.click(screen.getByText('Adelanto de sueldo'))
      await user.click(screen.getByRole('button', { name: 'Total' }))

      expect(within(screen.getByRole('alert')).getByText(AVISO_NO_EMPLEADO)).toBeTruthy()
      expect(botonRegistrar().disabled).toBe(true)

      // Aunque algo fuerce el submit, handleSubmit corta con el mismo texto.
      fireEvent.submit(botonRegistrar().closest('form') as HTMLFormElement)
      expect(onConfirmar).not.toHaveBeenCalled()
      expect(screen.getAllByText(AVISO_NO_EMPLEADO).length).toBeGreaterThan(0)
    })

    // #1721: el adelanto va en un pago simple contra la boleta; el dividido no lo ofrece (desde
    // la ficha no hay cobro dividido de una boleta).
    it('el dividido no ofrece el adelanto', async () => {
      const user = userEvent.setup()
      renderModal(true, [boleta], undefined, true)

      await elegirBoleta(user)
      expect(screen.getByText('Adelanto de sueldo')).toBeTruthy()
      await user.click(screen.getByLabelText(/Pago dividido/))
      const formas = screen.getAllByRole('combobox').slice(0, -1)
      for (const sel of formas) {
        expect(within(sel).queryByRole('option', { name: 'Adelanto de sueldo' })).toBeNull()
      }
    })

    it('comprobando, no deja confirmar', async () => {
      const user = userEvent.setup()
      renderModal(true, [boleta], undefined, null)
      await elegirBoleta(user)
      await user.click(screen.getByText('Adelanto de sueldo'))
      await user.click(screen.getByRole('button', { name: 'Total' }))
      expect(screen.getByText(AVISO_COMPROBANDO)).toBeTruthy()
      expect(screen.queryByText(AVISO_NO_EMPLEADO)).toBeNull()
      expect(botonRegistrar().disabled).toBe(true)
    })

    it('comprobando (sin dato todavía), tampoco deja confirmar', async () => {
      const user = userEvent.setup()
      renderModal(true, [boleta])
      await elegirBoleta(user)
      await user.click(screen.getByText('Adelanto de sueldo'))
      await user.click(screen.getByRole('button', { name: 'Total' }))
      expect(screen.getByText(AVISO_COMPROBANDO)).toBeTruthy()
      expect(botonRegistrar().disabled).toBe(true)
    })

    it('con un empleado, lo registra contra la boleta elegida', async () => {
      const user = userEvent.setup()
      const onConfirmar = vi.fn(async () => ({ monto: 1000 }) as never)
      renderModal(true, [boleta], onConfirmar, true)

      await elegirBoleta(user)
      await user.click(screen.getByText('Adelanto de sueldo'))
      await user.click(screen.getByRole('button', { name: 'Total' }))

      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByText(AVISO_COMPROBANDO)).toBeNull()
      expect(botonRegistrar().disabled).toBe(false)

      await user.click(botonRegistrar())
      expect(onConfirmar).toHaveBeenCalledTimes(1)
      expect(onConfirmar).toHaveBeenCalledWith(expect.objectContaining({ pedidoId: '5', formaPago: 'adelanto_sueldo', monto: 1000 }))
    })

    it('efectivo no avisa nada', async () => {
      const user = userEvent.setup()
      for (const esEmpleado of [false, null, undefined]) {
        const { unmount } = renderModal(true, [boleta], undefined, esEmpleado)
        await elegirBoleta(user)
        await user.click(screen.getByRole('button', { name: 'Total' }))
        expect(screen.queryByRole('alert')).toBeNull()
        expect(screen.queryByText(AVISO_COMPROBANDO)).toBeNull()
        expect(botonRegistrar().disabled).toBe(false)
        unmount()
      }
    })

    it('si se vuelve a cuenta general, el adelanto vuelve a efectivo y el aviso se va', async () => {
      const user = userEvent.setup()
      renderModal(true, [boleta], undefined, false)
      await elegirBoleta(user)
      await user.click(screen.getByText('Adelanto de sueldo'))
      expect(screen.getByRole('alert')).toBeTruthy()

      await elegirBoleta(user, '')
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })
})
