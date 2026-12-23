/**
 * Lo que muestra el modal de armar la ruta mientras guarda, si no pudo y al imprimir las comandas
 * (03-2, 03-3, 03-5 y 03-11 de la auditoría de punta a punta, 22/12).
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import type { PedidoDB, PerfilDB } from '../../../types'

const { SIN_RUTA } = vi.hoisted(() => ({ SIN_RUTA: { data: null, isError: false, refetch: () => {} } }))
vi.mock('../../../hooks/queries', () => ({
  useDepositoCoords: () => ({ lat: -26.8, lng: -65.2 }),
  useDestinoCoords: () => null,
  useSetDepositoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetDestinoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCambiarTransportistaRutaMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRecorridoExistenteQuery: () => SIN_RUTA,
  useRutasEnCursoQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
  useRutasEnCursoMultiQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
}))
vi.mock('../../../hooks/useOptimizarRuta', () => ({ horarioParaRutear: () => null }))

import ModalGestionRutas from '../ModalGestionRutas'
import { fechaHaceDias } from '../../../utils/formatters'

const MANANA = fechaHaceDias(-1)
const CHOFER = { id: 't1', nombre: 'Chofer Uno' } as PerfilDB
const pedido = (id: string, conPunto = true): PedidoDB => ({
  id, estado: 'en_preparacion', total: 100, items: [], fecha: '2026-11-12',
  cliente: { id: `c${id}`, nombre_fantasia: `Cliente ${id}`, ...(conPunto ? { latitud: -26.8 - Number(id), longitud: -65.2 } : {}) },
}) as unknown as PedidoDB

type Props = ComponentProps<typeof ModalGestionRutas>
const PEDIDOS = [pedido('1'), pedido('2')]
const CHOFERES = [CHOFER]
const RESULTADO = {
  duracion_formato: '1h 30m', distancia_formato: '1.5 km',
  orden_optimizado: [{ pedido_id: '2', orden: 1 }, { pedido_id: '1', orden: 2 }],
}

function montar(extra: Partial<Props> = {}) {
  let props: Props = {
    transportistas: CHOFERES, pedidos: PEDIDOS,
    onArmarRuta: vi.fn(), onArmarRutaMulti: vi.fn(), onExportarPDF: vi.fn(),
    onExportarManifiesto: vi.fn(), onExportarHojaRutaYManifiesto: vi.fn(), onImprimirComandas: vi.fn(),
    onGuardarSinOptimizar: vi.fn(), onReintentarGuardado: vi.fn(), onClose: vi.fn(),
    loading: false, guardando: false, rutaOptimizada: null, error: null, ...extra,
  }
  const { rerender } = render(<ModalGestionRutas {...props} />)
  return { props, cambiar: (p: Partial<Props>) => { props = { ...props, ...p }; rerender(<ModalGestionRutas {...props} />) } }
}

async function elegirTodo() {
  const user = userEvent.setup()
  await user.selectOptions(screen.getByRole('combobox'), 't1')
  await user.click(screen.getByRole('checkbox', { name: /#1 - Cliente 1/ }))
  await user.click(screen.getByRole('checkbox', { name: /#2 - Cliente 2/ }))
  return user
}
const boton = (name: string | RegExp) => screen.getByRole('button', { name })
const sinBoton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()

const FALLIDO = { mensaje: 'La ruta no se guardó: motivo.', transportistaId: 't1', fecha: MANANA, pedidoIds: ['2', '1'] }

describe('ModalGestionRutas — guardar la ruta (03-2)', () => {
  it('mientras guarda dice «Guardando la ruta…»', () => {
    montar({ guardando: true })
    expect(boton('Guardando la ruta…')).toBeDisabled()
  })

  it('si falló, el error queda al lado de «Guardar de nuevo» y no hay botones de imprimir', async () => {
    const { props, cambiar } = montar()
    const user = await elegirTodo()
    cambiar({ guardadoFallido: FALLIDO })

    const aviso = screen.getByRole('alert')
    expect(aviso).toHaveTextContent('La ruta no se guardó: motivo.')
    await user.click(within(aviso).getByRole('button', { name: 'Guardar de nuevo' }))
    expect(props.onReintentarGuardado).toHaveBeenCalledTimes(1)
    for (const b of ['Hoja de ruta', 'Manifiesto de carga', 'Hoja de ruta + manifiesto', /Comandas/]) sinBoton(b)
    expect(boton(/Ruta guardada/)).toBeDisabled()
  })

  it('mientras guarda de nuevo el botón se apaga', async () => {
    const { cambiar } = montar()
    await elegirTodo()
    cambiar({ guardadoFallido: FALLIDO, guardando: true })
    expect(boton('Guardar de nuevo')).toBeDisabled()
  })

  it('si cambió la selección ya no ofrece guardar la de antes, y lo dice', async () => {
    const { cambiar } = montar()
    const user = await elegirTodo()
    cambiar({ guardadoFallido: FALLIDO })
    await user.click(screen.getByRole('checkbox', { name: /#2 - Cliente 2/ }))

    expect(screen.getByRole('alert')).toHaveTextContent(/motivo\..*Cambiaste la selección/)
    sinBoton('Guardar de nuevo')
  })
})

describe('ModalGestionRutas — si el optimizador falla (03-5)', () => {
  it('sin error no ofrece guardar sin optimizar', async () => {
    montar()
    await elegirTodo()
    sinBoton(/sin optimizar/)
  })

  it('el error está en el pie, con la salida y el aviso de que va sin horas', async () => {
    const { props, cambiar } = montar()
    const user = await elegirTodo()
    cambiar({ error: 'El servicio de mapas no pudo.' })

    const aviso = screen.getByRole('alert')
    expect(aviso).toHaveTextContent('El servicio de mapas no pudo.')
    expect(aviso).toHaveTextContent(/sin horas estimadas/)
    // Al lado del botón de armar, no abajo de la lista.
    expect(aviso.parentElement).toContainElement(boton(/Armar ruta del día/))
    await user.click(within(aviso).getByRole('button', { name: 'Guardar en este orden, sin optimizar' }))
    expect(props.onGuardarSinOptimizar).toHaveBeenCalledWith('t1', PEDIDOS, MANANA)
    expect(props.onArmarRuta).not.toHaveBeenCalled()
  })

  it('al dividir muestra el error, sin esa salida: hace falta saber de qué chofer es cada parada', async () => {
    const { cambiar } = montar()
    const user = userEvent.setup()
    await user.click(boton(/Dividir entre varios/))
    cambiar({ error: 'El servicio de mapas no pudo.' })
    expect(screen.getByRole('alert')).toHaveTextContent('El servicio de mapas no pudo.')
    sinBoton(/sin optimizar/)
  })

  it('la ruta guardada sin optimizar lo dice en el resultado', async () => {
    const { cambiar } = montar()
    await elegirTodo()
    cambiar({ rutaOptimizada: { orden_optimizado: RESULTADO.orden_optimizado, sin_optimizar: true } })
    expect(screen.getByText(/se guardó sin optimizar/i)).toHaveTextContent(/sin horas estimadas/)
  })
})

describe('ModalGestionRutas — «Comandas» responde al toque (03-3)', () => {
  let terminar: () => void
  const imprimir = vi.fn(() => new Promise<void>(r => { terminar = r }))
  beforeEach(() => { imprimir.mockClear() })

  it('se apaga y lo dice antes de armar el PDF; un segundo toque no arma otro; al terminar vuelve', async () => {
    const { cambiar } = montar({ onImprimirComandas: imprimir })
    const user = await elegirTodo()
    cambiar({ rutaOptimizada: RESULTADO })

    // El PDF traba la pantalla: el cartel tiene que estar dibujado antes de empezar.
    act(() => { boton('Comandas').click() })
    expect(boton('Armando 2 comandas…')).toBeDisabled()
    expect(imprimir).not.toHaveBeenCalled()

    await user.click(boton('Armando 2 comandas…'))
    await waitFor(() => expect(imprimir).toHaveBeenCalledTimes(1))
    expect(boton('Armando 2 comandas…')).toBeDisabled()

    await act(async () => { terminar() })
    await waitFor(() => expect(boton('Comandas')).toBeEnabled())
    expect(imprimir).toHaveBeenCalledTimes(1)
  })

  it('dos toques en el mismo instante arman uno solo', async () => {
    const { cambiar } = montar({ onImprimirComandas: imprimir })
    await elegirTodo()
    cambiar({ rutaOptimizada: RESULTADO })
    const b = boton('Comandas')
    act(() => { b.click(); b.click() })
    await waitFor(() => expect(imprimir).toHaveBeenCalled())
    await act(async () => { terminar() })
    expect(imprimir).toHaveBeenCalledTimes(1)
  })
})

describe('ModalGestionRutas — clientes sin ubicación (03-11)', () => {
  it.each([['un chofer', false], ['dividir', true]])('%s: dice que van en la ruta, dónde y sin hora', async (_caso, dividir) => {
    montar({ pedidos: [pedido('1'), pedido('2', false)] })
    if (dividir) {
      const user = userEvent.setup()
      await user.click(boton(/Dividir entre varios/))
      await user.click(screen.getByRole('checkbox', { name: /Chofer Uno/ }))
    } else await elegirTodo()

    const aviso = await screen.findByText(/no tienen ubicación/)
    expect(aviso).toHaveTextContent(/van igual en la ruta, al final de su franja horaria y sin hora estimada/i)
    expect(screen.queryByText(/no seran incluidos/)).not.toBeInTheDocument()
  })
})
