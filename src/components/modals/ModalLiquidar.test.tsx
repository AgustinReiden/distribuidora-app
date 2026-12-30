/**
 * ModalLiquidar (entrega 4 de gastos): liquidar el período pendiente más viejo de un empleado.
 * La vista previa y la mutation se mockean (módulo `usePersonalQuery`); lo que se prueba es qué
 * muestra el modal, cómo se mueve «A pagar» con el sueldo, y qué le manda al server.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RendicionDelDia, VistaPreviaLiquidacion } from '../../types/personal'
import { formatPrecio } from '../../utils/formatters'

/** El DOM normaliza el espacio duro que trae `formatPrecio` después del `$`. */
const plata = (n: number): string => formatPrecio(n).replace(/\s/g, ' ')

const mockLiquidar = vi.fn()
const mockRefetch = vi.fn()
const mockNotify = { success: vi.fn(), error: vi.fn() }
const estado = vi.hoisted(() => ({
  vista: null as VistaPreviaLiquidacion | null,
  isLoading: false,
  isError: false,
  // #1534 y m7: las rendiciones del día que trae el server (undefined: todavía no cargaron).
  delDia: undefined as RendicionDelDia[] | undefined,
}))

vi.mock('../../hooks/queries/usePersonalQuery', () => ({
  useVistaPreviaLiquidacionQuery: () => ({
    data: estado.vista, isLoading: estado.isLoading, isError: estado.isError, refetch: mockRefetch,
  }),
  useLiquidarEmpleadoMutation: () => ({ mutateAsync: mockLiquidar }),
  useRendicionesDelDiaQuery: (fecha: string | null) => ({ data: fecha ? estado.delDia : undefined }),
}))

vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => mockNotify,
}))

import ModalLiquidar, { modalLiquidarSchema } from './ModalLiquidar'

const HOY = '2026-10-30'

const VISTA: VistaPreviaLiquidacion = {
  periodo: { desde: '2026-10-26', hasta: '2026-11-01', frecuencia: 'semanal', mas_vencidos: 0 },
  puede_liquidar: true,
  en_curso: false,
  sueldo: { propuesto: 650000, arreglo_desde: '2026-09-01' },
  comisiones: {
    total: 368600,
    base: 18430000,
    detalle: [
      { pedido_id: 8701, fecha: '2026-10-26', entregado_el: '2026-10-27', cliente: 'Kiosco Luis', base: 10000000, comision: 200000 },
      { pedido_id: 8702, fecha: '2026-10-27', entregado_el: '2026-10-28', cliente: 'Almacén Sur', base: 8430000, comision: 168600 },
    ],
  },
  ajustes: {
    total: -1240,
    detalle: [{ pedido_id: 8655, motivo: 'Cambió la boleta del pedido', base: -62000, comision: -1240 }],
  },
  movimientos: [
    {
      id: 1, fecha: '2026-10-28', tipo: 'mercaderia', monto: -22800, observacion: null, pedido_id: 8701, gasto: null,
      revierte_id: null, por_el_mismo: false, liquidacion: null, rendicion: null,
    },
  ],
  saldo_anterior: 0,
  saldo_actual: -22800,
  a_pagar: 994560,
  avisos: [],
}

const EMPLEADO = { id: 7, nombre: 'Lucía Herrera', puesto: 'preventista', sucursal_id: 1, de_las_dos: false } as const
const TRANSPORTISTAS = [{ id: 'u-9', nombre: 'Martín Sosa' }, { id: 'u-10', nombre: 'Pablo Ríos' }]

function cargar(cambios: Partial<VistaPreviaLiquidacion> = {}) {
  estado.vista = { ...VISTA, ...cambios }
}

function renderModal(empleado: Partial<typeof EMPLEADO> = {}) {
  const onClose = vi.fn()
  render(
    <ModalLiquidar
      empleado={{ ...EMPLEADO, ...empleado }}
      nombreSucursal={id => (id === 1 ? 'Tucumán' : `Sucursal ${id}`)}
      transportistas={TRANSPORTISTAS}
      hoy={HOY}
      onClose={onClose}
    />,
  )
  return { onClose, user: userEvent.setup() }
}

const campoSueldo = () => screen.getByLabelText('Sueldo fijo') as HTMLInputElement
const campoPago = () => screen.getByLabelText('Monto que se le paga') as HTMLInputElement
const aPagarMostrado = () => screen.getByTestId('a-pagar').textContent?.replace(/\s/g, ' ')

describe('ModalLiquidar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.isError = false
    estado.delDia = undefined
    mockLiquidar.mockResolvedValue(31)
    cargar()
  })

  // #1534: de una rendición no sale más efectivo del que le queda por entregar (el tope del server).
  it('con la rendición muestra el efectivo que le queda y no deja pagar un centavo más', async () => {
    estado.delDia = [{ transportista_id: 'u-9', transportista_nombre: 'Martín Sosa', efectivo_a_entregar: 5000, cerrada: false }]
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Con la plata de una rendición' }))
    await user.click(screen.getByRole('combobox', { name: 'Transportista' }))
    await user.click(screen.getByRole('option', { name: 'Martín Sosa' }))
    await user.clear(campoPago())
    await user.type(campoPago(), '5000,01')

    expect(screen.getByTestId('efectivo-rendicion').textContent?.replace(/\s/g, ' '))
      .toBe(`A esa rendición le quedan ${plata(5000)} de efectivo por entregar: el pago lo supera.`)
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(screen.getByRole('alert')).toHaveTextContent('El pago supera el efectivo que le queda por entregar a esa rendición')
    expect(mockLiquidar).not.toHaveBeenCalled()

    await user.clear(campoPago())
    await user.type(campoPago(), '5000')
    expect(screen.getByTestId('efectivo-rendicion').textContent?.replace(/\s/g, ' '))
      .toBe(`A esa rendición le quedan ${plata(5000)} de efectivo por entregar.`)
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ pago: 5000, origen_pago: 'rendicion', rendicion_transportista_id: 'u-9' }),
    })
  })

  it('un chofer sin rendición ese día no tiene efectivo: no deja pagar desde ahí', async () => {
    estado.delDia = []
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Con la plata de una rendición' }))
    await user.click(screen.getByRole('combobox', { name: 'Transportista' }))
    await user.click(screen.getByRole('option', { name: 'Pablo Ríos' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(screen.getByRole('alert')).toHaveTextContent('El pago supera el efectivo que le queda por entregar a esa rendición')
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  // m7 (#1392): un encargado que cobró él mismo tiene rendición, y se elige aunque no sea chofer.
  it('ofrece a quien tiene rendición ese día aunque no sea transportista', async () => {
    estado.delDia = [{ transportista_id: 'u-enc', transportista_nombre: 'Ana Encargada', efectivo_a_entregar: 994560, cerrada: false }]
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Con la plata de una rendición' }))
    await user.click(screen.getByRole('combobox', { name: 'Transportista' }))
    await user.click(screen.getByRole('option', { name: 'Ana Encargada' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ origen_pago: 'rendicion', rendicion_transportista_id: 'u-enc' }),
    })
  })

  it('muestra sueldo, comisiones, ajuste, movimiento, saldo anterior y a pagar', () => {
    renderModal()
    const dialogo = screen.getByRole('dialog', { name: 'Liquidar a Lucía Herrera' })
    expect(within(dialogo).getByText('Preventista · Tucumán · se le paga por semana')).toBeInTheDocument()
    expect(within(dialogo).getByText('Semana 26/10 al 01/11')).toBeInTheDocument()

    expect(campoSueldo().value).toBe('650.000,00')
    expect(within(dialogo).getByText('Arreglo vigente desde el 01/09/2026')).toBeInTheDocument()

    expect(within(dialogo).getByText(
      `2 pedidos entregados sin liquidar · base ${plata(18430000)} ·`,
      { exact: false },
    )).toBeInTheDocument()
    expect(within(dialogo).getByText(`+${plata(368600)}`)).toBeInTheDocument()

    expect(within(dialogo).getByText('Ajuste de comisión')).toBeInTheDocument()
    expect(within(dialogo).getByText('Cambió la boleta del pedido · pedido #8655')).toBeInTheDocument()
    expect(within(dialogo).getByText(`−${plata(1240)}`)).toBeInTheDocument()

    expect(within(dialogo).getByText('Mercadería')).toBeInTheDocument()
    expect(within(dialogo).getByText(`−${plata(22800)}`)).toBeInTheDocument()

    expect(within(dialogo).getByText('Saldo anterior')).toBeInTheDocument()
    expect(within(dialogo).getByText('Sin saldo pendiente')).toBeInTheDocument()

    // 650.000 + 368.600 − 1.240 − 22.800
    expect(aPagarMostrado()).toBe(plata(994560))
    expect(campoPago().value).toBe('994.560,00')
  })

  it('un saldo anterior distinto de cero lo muestra en lugar de "Sin saldo pendiente"', () => {
    cargar({ saldo_anterior: 5000 })
    renderModal()
    expect(screen.queryByText('Sin saldo pendiente')).not.toBeInTheDocument()
    expect(screen.getByText(plata(5000))).toBeInTheDocument()
  })

  it('corregir el sueldo mueve A pagar y el monto, y pide el motivo', async () => {
    const { user } = renderModal()
    expect(screen.queryByLabelText(/Por qué cambia el sueldo/)).not.toBeInTheDocument()

    await user.clear(campoSueldo())
    await user.type(campoSueldo(), '50000')

    // 50.000 + 368.600 − 1.240 − 22.800
    expect(aPagarMostrado()).toBe(plata(394560))
    expect(campoPago().value).toBe('394.560,00')
    expect(screen.getByLabelText(/Por qué cambia el sueldo/)).toBeInTheDocument()
  })

  it('sin motivo no deja; con motivo manda sueldo y motivo_sueldo', async () => {
    const { user } = renderModal()
    await user.clear(campoSueldo())
    await user.type(campoSueldo(), '50000')

    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Escribí por qué cambia el sueldo')
    expect(mockLiquidar).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText(/Por qué cambia el sueldo/), 'Faltó dos días')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ sueldo: 50000, motivo_sueldo: 'Faltó dos días', pago: 394560, a_pagar_esperado: 394560 }),
    })
  })

  it('sin cambios manda motivo_sueldo: null', async () => {
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ sueldo: 650000, motivo_sueldo: null }),
    })
  })

  it("'arreglo_cambia' y 'periodo_parcial' avisan que se revise el sueldo", () => {
    cargar({ avisos: ['arreglo_cambia', 'periodo_parcial'] })
    renderModal()
    expect(screen.getByText('El arreglo cambia en este período: revisá el sueldo.')).toBeInTheDocument()
    expect(screen.getByText('Entró o se fue en este período: revisá el sueldo.')).toBeInTheDocument()
  })

  it("'comisiona_sin_usuario' avisa", () => {
    cargar({ avisos: ['comisiona_sin_usuario'] })
    renderModal()
    expect(screen.getByText('Comisiona, pero no tiene un usuario vinculado: no se le pueden calcular pedidos.')).toBeInTheDocument()
  })

  // COM-1 (T7): la pantalla de liquidar dice con qué % se calculó y quién lo cargó.
  it('muestra cada % de la comisión y quién lo cargó', () => {
    cargar({
      comisiones: {
        ...VISTA.comisiones,
        porcentajes: [
          { pct: 2, regla_id: null, origen: 'por_defecto', rol: 'preventista', cargado_por: 'Agustín', cargado_el: '2026-10-01',
            pedidos: 1, base: 10000000, comision: 200000 },
          { pct: 2, regla_id: 12, origen: 'regla', rol: null, cargado_por: 'Marta', cargado_el: '2026-10-15',
            pedidos: 1, base: 8430000, comision: 168600 },
        ],
      },
    })
    renderModal()
    const lista = screen.getByRole('list', { name: 'Porcentajes de la comisión' })
    expect(within(lista).getAllByRole('listitem').map(li => li.textContent)).toEqual([
      '2 % por defecto de preventista · lo cargó Agustín el 01/10/2026 · 1 pedido',
      '2 % de una regla · lo cargó Marta el 15/10/2026 · 1 pedido',
    ])
  })

  it('un server sin porcentajes no muestra la lista', () => {
    renderModal()
    expect(screen.queryByRole('list', { name: 'Porcentajes de la comisión' })).not.toBeInTheDocument()
  })

  it('ver pedidos despliega la tabla', async () => {
    const { user } = renderModal()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'ver pedidos' }))

    const tabla = screen.getByRole('table')
    expect(within(tabla).getAllByRole('columnheader').map(c => c.textContent))
      .toEqual(['Pedido', 'Entregado', 'Cliente', 'Base', 'Comisión'])
    expect(within(tabla).getByText('#8701')).toBeInTheDocument()
    expect(within(tabla).getByText('Kiosco Luis')).toBeInTheDocument()
    expect(within(tabla).getByText('27/10/2026')).toBeInTheDocument()
    expect(within(tabla).getByText(plata(168600))).toBeInTheDocument()
  })

  it('confirmar manda el período, el pago, la fecha y a_pagar_esperado, avisa y cierra', async () => {
    const { user, onClose } = renderModal()

    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: {
        desde: '2026-10-26',
        hasta: '2026-11-01',
        sueldo: 650000,
        motivo_sueldo: null,
        pago: 994560,
        fecha_pago: HOY,
        a_pagar_esperado: 994560,
        origen_pago: 'oficina',
        rendicion_transportista_id: null,
        rendicion_fecha: null,
      },
    })
    expect(mockNotify.success).toHaveBeenCalledWith('Liquidación registrada')
    expect(onClose).toHaveBeenCalled()
  })

  it('pagar menos manda ese monto', async () => {
    const { user } = renderModal()
    await user.clear(campoPago())
    await user.type(campoPago(), '500000')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ pago: 500000, a_pagar_esperado: 994560 }),
    })
  })

  it('tocar el monto deja de seguir a A pagar', async () => {
    const { user } = renderModal()
    await user.clear(campoPago())
    await user.type(campoPago(), '500000')

    await user.clear(campoSueldo())
    await user.type(campoSueldo(), '0')
    await user.type(screen.getByLabelText(/Por qué cambia el sueldo/), 'No trabajó')

    expect(campoPago().value).toBe('500.000')
    expect(aPagarMostrado()).toBe(plata(344560))
  })

  it('más de lo que toca no deja, con el mensaje del server', async () => {
    const { user } = renderModal()
    await user.clear(campoPago())
    await user.type(campoPago(), '994561')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se le puede pagar más de lo que le toca: si le adelantás plata, cargá un adelanto',
    )
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  // B20 (D17, cambió de regla): «280000» se ve «280.000»; el punto tipeado es la coma decimal.
  it("'280000' se ve '280.000' y se lee 280000, las letras no entran y un monto ilegible avisa", async () => {
    const { user } = renderModal()
    await user.clear(campoPago())
    await user.type(campoPago(), '280000')
    expect(campoPago().value).toBe('280.000')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ pago: 280000 }),
    })

    mockLiquidar.mockClear()
    await user.clear(campoPago())
    await user.type(campoPago(), 'doscientos')
    expect(campoPago().value).toBe('')
    await user.type(campoPago(), '280,000,5') // B20: tres decimales ya no es ilegible (se guarda con aviso); dos comas, sí
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Escribí el monto con números')
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  it('con la rendición pide transportista y día, y manda el origen, el chofer y el día', async () => {
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Con la plata de una rendición' }))

    expect(screen.queryByLabelText('Fecha del pago')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue(HOY)
    expect(screen.getByText(/El encargado y el chofer ven sólo el total pagado al personal/)).toBeInTheDocument()

    // Sin chofer no deja.
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(screen.getByRole('alert'))
      .toHaveTextContent('Elegí de qué rendición sale la plata: el transportista y el día')
    expect(mockLiquidar).not.toHaveBeenCalled()

    await user.click(screen.getByRole('combobox', { name: 'Transportista' }))
    await user.click(screen.getByRole('option', { name: 'Martín Sosa' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({
        origen_pago: 'rendicion',
        rendicion_transportista_id: 'u-9',
        rendicion_fecha: HOY,
        fecha_pago: HOY,
      }),
    })
  })

  it('con la oficina pide la fecha del pago, que no puede ser futura', async () => {
    const { user } = renderModal()
    const fecha = screen.getByLabelText('Fecha del pago') as HTMLInputElement
    expect(fecha.value).toBe(HOY)
    expect(fecha.max).toBe(HOY)

    await user.clear(fecha)
    await user.type(fecha, '2026-10-29')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ fecha_pago: '2026-10-29' }),
    })
  })

  it('con pago 0 no pregunta con qué plata, y manda la oficina', async () => {
    const { user } = renderModal()
    expect(screen.getByText('Con qué plata se paga')).toBeInTheDocument()

    await user.clear(campoPago())
    await user.type(campoPago(), '0')

    expect(screen.queryByText('Con qué plata se paga')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ pago: 0, origen_pago: 'oficina', rendicion_transportista_id: null, rendicion_fecha: null }),
    })
  })

  it("con A pagar negativo dice 'Queda debiendo' y el monto queda en 0", () => {
    cargar({ saldo_actual: -900000, sueldo: { propuesto: 100000, arreglo_desde: '2026-09-01' } })
    renderModal()

    expect(screen.getByText('Queda debiendo')).toBeInTheDocument()
    // 100.000 + 368.600 − 1.240 − 900.000
    expect(aPagarMostrado()).toBe(plata(432640))
    expect(campoPago()).toBeDisabled()
    expect(campoPago().value).toBe('0,00')
  })

  it('con en_curso lo avisa', () => {
    cargar({ en_curso: true })
    renderModal()
    expect(screen.getByText('Este período todavía no terminó: lo que se entregue después entra en el siguiente.'))
      .toBeInTheDocument()
  })

  it('con mas_vencidos lo avisa', () => {
    cargar({ periodo: { ...VISTA.periodo, mas_vencidos: 2 } })
    renderModal()
    expect(screen.getByText('Quedan 2 períodos más sin liquidar.')).toBeInTheDocument()
  })

  it('un movimiento por_el_mismo lleva el badge', () => {
    cargar({
      movimientos: [{ ...VISTA.movimientos[0], por_el_mismo: true }],
    })
    renderModal()
    expect(screen.getByText('Lo cargó su propio usuario')).toBeInTheDocument()
  })

  it('un error del server se muestra, no cierra y vuelve a pedir la vista previa', async () => {
    mockLiquidar.mockRejectedValue({
      message: 'Algo cambió desde que abriste la liquidación: revisá los números antes de confirmar',
    })
    const { user, onClose } = renderModal()

    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Algo cambió desde que abriste la liquidación')
    expect(onClose).not.toHaveBeenCalled()
    expect(mockRefetch).toHaveBeenCalled()
  })

  it('la información de que las comisiones quedan fijas va sólo con pedidos', () => {
    renderModal()
    expect(screen.getByText(/las comisiones de esos 2 pedidos quedan fijas/)).toBeInTheDocument()
  })

  it('con un solo pedido la información va en singular', () => {
    cargar({ comisiones: { total: 200000, base: 10000000, detalle: [VISTA.comisiones.detalle[0]] } })
    renderModal()
    expect(screen.getByText(/la comisión de ese pedido queda fija/)).toBeInTheDocument()
  })

  it('un período mensual suma las fechas, porque su nombre no las trae', () => {
    cargar({ periodo: { desde: '2026-10-01', hasta: '2026-10-31', frecuencia: 'mensual', mas_vencidos: 0 } })
    renderModal()
    expect(screen.getByText('Octubre 2026 · 01/10 al 31/10')).toBeInTheDocument()
  })

  it('sin pedidos no hay fila de comisiones ni información', () => {
    cargar({ comisiones: { total: 0, base: 0, detalle: [] } })
    renderModal()
    expect(screen.queryByText('Comisiones')).not.toBeInTheDocument()
    expect(screen.queryByText(/quedan fijas/)).not.toBeInTheDocument()
  })

  it('null dice "No hay nada para liquidar."', () => {
    estado.vista = null
    renderModal()
    expect(screen.getByText('No hay nada para liquidar.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar y registrar el pago' })).not.toBeInTheDocument()
  })

  it('cargando muestra el estado de carga', () => {
    estado.vista = null
    estado.isLoading = true
    renderModal()
    expect(screen.getByText('Cargando liquidación…')).toBeInTheDocument()
  })

  it('un error de la query muestra el estado de error con Reintentar', async () => {
    estado.vista = null
    estado.isError = true
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(mockRefetch).toHaveBeenCalled()
  })

  it('Cancelar cierra sin liquidar', async () => {
    const { user, onClose } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalled()
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  it('el schema repite las reglas del server', () => {
    const base = {
      sueldo: '650.000,00',
      motivo_sueldo: '',
      pago: '994.560,00',
      fecha_pago: HOY,
      origen_pago: 'oficina' as const,
      rendicion_transportista_id: null,
      rendicion_fecha: null,
      hoy: HOY,
      propuesto: 650000,
      vista: VISTA,
    }
    expect(modalLiquidarSchema.safeParse(base).success).toBe(true)
    expect(modalLiquidarSchema.safeParse({ ...base, sueldo: '-5' }).success).toBe(false)
    expect(modalLiquidarSchema.safeParse({ ...base, sueldo: '' }).success).toBe(false)
    expect(modalLiquidarSchema.safeParse({ ...base, pago: '999.999' }).success).toBe(false)
    expect(modalLiquidarSchema.safeParse({ ...base, fecha_pago: '2026-10-31' }).success).toBe(false)
    // #1534: el tope del efectivo de la rendición.
    const deRendicion = {
      ...base, pago: '5.000,01', origen_pago: 'rendicion' as const, rendicion_transportista_id: 'u-9', rendicion_fecha: HOY,
    }
    expect(modalLiquidarSchema.safeParse({ ...deRendicion, efectivo_rendicion: 5000 }).success).toBe(false)
    expect(modalLiquidarSchema.safeParse({ ...deRendicion, pago: '5.000,00', efectivo_rendicion: 5000 }).success).toBe(true)
    expect(modalLiquidarSchema.safeParse({ ...deRendicion, efectivo_rendicion: null }).success).toBe(true)
  })
})

describe('ModalLiquidar: período, pago y confirmación', () => {
  const SIGUIENTE = { desde: '2026-11-02', hasta: '2026-11-08', frecuencia: 'semanal', mas_vencidos: 0 } as const

  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.isError = false
    estado.delDia = undefined
    mockLiquidar.mockResolvedValue(31)
    cargar()
  })

  it('si el refetch trae otro período tras un rechazo, deshabilita Confirmar, avisa y conserva el error', async () => {
    const rechazo = 'Ese período ya no es el próximo a liquidar: volvé a abrir la liquidación'
    mockLiquidar.mockImplementation(() => {
      // Otro admin liquidó la semana: lo que se vuelve a pedir ya es la siguiente.
      estado.vista = { ...VISTA, periodo: { ...SIGUIENTE } }
      return Promise.reject({ message: rechazo })
    })
    const { user } = renderModal()

    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(await screen.findByText(rechazo)).toBeInTheDocument()
    expect(screen.getByText('El período cambió mientras estaba abierta: cerrá y volvé a abrir la liquidación'))
      .toBeInTheDocument()
    const confirmar = screen.getByRole('button', { name: 'Confirmar y registrar el pago' })
    expect(confirmar).toBeDisabled()

    await user.click(confirmar)
    expect(mockLiquidar).toHaveBeenCalledTimes(1)
  })

  it('con el mismo período no avisa ni deshabilita', () => {
    renderModal()
    expect(screen.queryByText(/El período cambió/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar y registrar el pago' })).toBeEnabled()
  })

  it('un refetch con los mismos números en el mismo período sigue permitiendo reintentar', async () => {
    mockLiquidar.mockRejectedValueOnce({ message: 'Algo cambió desde que abriste la liquidación' })
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    await screen.findByText('Algo cambió desde que abriste la liquidación')

    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledTimes(2)
  })

  it('con pago mayor a 0 y sin fecha no deja', async () => {
    const { user } = renderModal()
    await user.clear(screen.getByLabelText('Fecha del pago'))
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Elegí la fecha del pago')
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  it('con pago 0 manda hoy como fecha, aunque el campo (oculto) haya tenido otra', async () => {
    const { user } = renderModal()
    const fecha = screen.getByLabelText('Fecha del pago')
    await user.clear(fecha)
    await user.type(fecha, '2026-10-20')
    await user.clear(campoPago())
    await user.type(campoPago(), '0')
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ pago: 0, fecha_pago: HOY }),
    })
  })

  it('el monto en blanco no liquida con pago 0 en silencio', async () => {
    const { user } = renderModal()
    await user.clear(campoPago())
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Escribí cuánto le pagás: 0 si no le pagás nada')
    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  it('Enter en un campo no confirma la liquidación', async () => {
    const { user } = renderModal()
    await user.click(campoSueldo())
    await user.keyboard('{Enter}')
    await user.click(campoPago())
    await user.keyboard('{Enter}')
    await user.click(screen.getByLabelText('Fecha del pago'))
    await user.keyboard('{Enter}')

    expect(mockLiquidar).not.toHaveBeenCalled()
  })

  it('Enter en el buscador de transportistas sigue eligiendo la opción', async () => {
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Con la plata de una rendición' }))
    await user.click(screen.getByRole('combobox', { name: 'Transportista' }))
    await user.keyboard('{ArrowDown}{Enter}')

    expect(mockLiquidar).not.toHaveBeenCalled()
    expect(screen.getByRole('combobox', { name: 'Transportista' })).toHaveValue('Martín Sosa')
  })

  it('un pago suelto de una rendición titula la rendición', () => {
    cargar({
      movimientos: [{
        ...VISTA.movimientos[0], id: 2, tipo: 'pago', monto: -50000, pedido_id: null,
        rendicion: { transportista_nombre: 'Martín Sosa', fecha: '2026-10-24' },
      }],
    })
    renderModal()
    expect(screen.getByText('Pago suelto · salió de la rendición de Martín Sosa del 24/10')).toBeInTheDocument()
  })

  it('el pago de una liquidación anulada titula la liquidación anulada', () => {
    cargar({
      movimientos: [{
        ...VISTA.movimientos[0], id: 3, tipo: 'pago', monto: -370000, pedido_id: null,
        liquidacion: { id: 30, desde: '2026-10-19', hasta: '2026-10-25', frecuencia: 'semanal', pedidos: 3, anulada: true },
      }],
    })
    renderModal()
    expect(screen.getByText('Liquidación Semana 19/10 al 25/10, anulada · la pagó la oficina')).toBeInTheDocument()
  })
})

// Decisión del dueño (29/12): el aguinaldo y los premios van en renglón propio, no sumados al sueldo.
describe('ModalLiquidar · aguinaldo y premio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.isError = false
    estado.delDia = undefined
    mockLiquidar.mockResolvedValue(31)
    const base = { ...VISTA.movimientos[0], pedido_id: null, observacion: null }
    cargar({
      sueldo: { propuesto: 1000, arreglo_desde: '2026-09-01' },
      comisiones: { total: 0, base: 0, detalle: [] },
      ajustes: { total: 0, detalle: [] },
      movimientos: [
        { ...base, id: 5, tipo: 'aguinaldo' as never, monto: 500 },
        { ...base, id: 6, tipo: 'premio' as never, monto: 100, observacion: 'Cumplió la meta' },
      ],
      saldo_actual: 600,
      a_pagar: 1600,
    })
  })

  it('van en su renglón, y el sueldo queda como estaba, sin pedir un motivo', async () => {
    const { user } = renderModal()
    expect(screen.getByText('Aguinaldo')).toBeInTheDocument()
    expect(screen.getByText(`+${plata(500)}`)).toBeInTheDocument()
    expect(screen.getByText('Premio')).toBeInTheDocument()
    expect(screen.getByText('Cumplió la meta')).toBeInTheDocument()
    expect(campoSueldo().value).toBe('1.000,00')
    expect(aPagarMostrado()).toBe(plata(1600))
    await user.click(screen.getByRole('button', { name: 'Confirmar y registrar el pago' }))
    expect(mockLiquidar).toHaveBeenCalledWith({
      empleadoId: 7,
      liquidacion: expect.objectContaining({ sueldo: 1000, motivo_sueldo: null, pago: 1600, a_pagar_esperado: 1600 }),
    })
  })

  it('al subir el sueldo a mano avisa que un aguinaldo o un premio va aparte', async () => {
    cargar({
      sueldo: { propuesto: 1000, arreglo_desde: '2026-09-01' }, comisiones: { total: 0, base: 0, detalle: [] },
      ajustes: { total: 0, detalle: [] }, movimientos: [], saldo_actual: 0, a_pagar: 1000,
    })
    const { user } = renderModal()
    expect(campoSueldo().value).toBe('1.000,00')
    expect(screen.queryByText(/aguinaldo o un premio/)).not.toBeInTheDocument()
    await user.clear(campoSueldo())
    await user.type(campoSueldo(), '1500')
    expect(screen.getByText(/aguinaldo o un premio/)).toBeInTheDocument()
  })
})
