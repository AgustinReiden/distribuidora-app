/**
 * Lo que muestra el modal de armar la ruta mientras guarda, si no pudo y al imprimir las comandas
 * (03-2, 03-3, 03-5 y 03-11 de la auditoría de punta a punta, 22/12).
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { fechaPropuestaDeRuta } from '../../../utils/fechaRuta'
import { formatFecha } from '../../../utils/formatters'

// La fecha con la que abre el modal: mañana, y el lunes si la prueba corre un sábado.
const PROPUESTA = fechaPropuestaDeRuta()
const CHOFER = { id: 't1', nombre: 'Chofer Uno' } as PerfilDB
const OTRO_CHOFER = { id: 't2', nombre: 'Chofer Dos' } as PerfilDB
const pedido = (id: string, conPunto = true): PedidoDB => ({
  id, estado: 'en_preparacion', total: 100, items: [], fecha: '2026-11-12',
  cliente: { id: `c${id}`, nombre_fantasia: `Cliente ${id}`, ...(conPunto ? { latitud: -26.8 - Number(id), longitud: -65.2 } : {}) },
}) as unknown as PedidoDB

type Props = ComponentProps<typeof ModalGestionRutas>
const PEDIDOS = [pedido('1'), pedido('2')]
const CHOFERES = [CHOFER]
// La ruta guardada trae lo suyo: de quién es, para qué día y sus paradas.
const RESULTADO = {
  transportista_id: 't1', fecha: PROPUESTA, pedidos: PEDIDOS,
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

const FALLIDO = { mensaje: 'La ruta no se guardó: motivo.', transportistaId: 't1', fecha: PROPUESTA, pedidoIds: ['2', '1'], horaInicio: '08:00', horaFin: '18:00' }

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

  it.each([['salida', '08:00'], ['fin', '18:00']])('si cambió la hora de %s, el orden calculado con la vieja no se guarda', async (_cual, hora) => {
    const { cambiar } = montar()
    await elegirTodo()
    cambiar({ guardadoFallido: FALLIDO })
    expect(boton('Guardar de nuevo')).toBeEnabled()
    fireEvent.change(screen.getByDisplayValue(hora), { target: { value: '09:30' } })

    sinBoton('Guardar de nuevo')
    expect(screen.getByRole('alert')).toHaveTextContent(/Cambiaste la selección o el horario/)
  })

  it('la que se guardaba sin optimizar no depende de la hora', async () => {
    const { cambiar } = montar()
    await elegirTodo()
    cambiar({ guardadoFallido: { ...FALLIDO, horaInicio: undefined, horaFin: undefined } })
    fireEvent.change(screen.getByDisplayValue('08:00'), { target: { value: '09:30' } })
    expect(boton('Guardar de nuevo')).toBeEnabled()
  })
})

describe('ModalGestionRutas — lo que se guardó es lo que se ve y se imprime (03-2)', () => {
  it.each([['optimiza', { loading: true }], ['guarda', { guardando: true }]])('mientras %s no se puede cambiar el chofer, la fecha, la selección ni el modo', async (_caso, enCurso) => {
    const { cambiar } = montar({ transportistas: [CHOFER, OTRO_CHOFER] })
    await elegirTodo()
    cambiar(enCurso)

    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(screen.getByDisplayValue(PROPUESTA)).toBeDisabled()
    for (const b of screen.getAllByRole('button', { name: /^(Hoy|Mañana)$/ })) expect(b).toBeDisabled()
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeDisabled()
    expect(boton('Dividir entre varios')).toBeDisabled()
    expect(screen.getByDisplayValue('08:00')).toBeDisabled()
    for (const b of screen.getAllByRole('button', { name: 'Cerrar' })) expect(b).toBeEnabled()

    cambiar({ loading: false, guardando: false })
    expect(screen.getByRole('combobox')).toBeEnabled()
  })

  it('si después se elige otro chofer y otro día, el resultado y lo que se imprime siguen siendo los de la ruta guardada', async () => {
    const { props, cambiar } = montar({ transportistas: [CHOFER, OTRO_CHOFER], pedidos: [...PEDIDOS, pedido('3')] })
    const user = await elegirTodo()
    // Con la ruta guardada, sus paradas ya no están en la lista de pedidos para rutear.
    cambiar({ rutaOptimizada: RESULTADO, pedidos: [pedido('3')] })
    await user.click(boton('Armar ruta'))
    await user.selectOptions(screen.getByRole('combobox'), 't2')
    await user.click(screen.getAllByRole('button', { name: 'Hoy' })[0])
    await user.click(screen.getByRole('checkbox', { name: /#3 - Cliente 3/ }))
    await user.click(boton(/Ruta guardada/))

    expect(screen.getByText('Chofer Uno', { exact: false })).toHaveTextContent(formatFecha(PROPUESTA))
    expect(screen.queryByText(/Chofer Dos/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Cliente 3/)).not.toBeInTheDocument()

    await user.click(boton('Hoja de ruta'))
    await user.click(boton('Manifiesto de carga'))
    await user.click(boton('Hoja de ruta + manifiesto'))
    await user.click(boton('Comandas'))
    const paradas = [expect.objectContaining({ id: '2', orden_optimizado: 1 }), expect.objectContaining({ id: '1', orden_optimizado: 2 })]
    for (const exportar of [props.onExportarPDF, props.onExportarManifiesto, props.onExportarHojaRutaYManifiesto]) {
      expect(exportar).toHaveBeenCalledWith(CHOFER, paradas, expect.objectContaining({ fecha: PROPUESTA }))
    }
    await waitFor(() => expect(props.onImprimirComandas).toHaveBeenCalledWith(paradas))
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
    expect(props.onGuardarSinOptimizar).toHaveBeenCalledWith('t1', PEDIDOS, PROPUESTA)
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
    cambiar({ rutaOptimizada: { ...RESULTADO, duracion_formato: undefined, distancia_formato: undefined, sin_optimizar: true } })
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
