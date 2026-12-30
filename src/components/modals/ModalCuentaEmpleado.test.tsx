/**
 * ModalCuentaEmpleado (entrega 3 de gastos): la cuenta corriente del empleado. Las queries y
 * mutations se mockean (módulo `usePersonalQuery`) y los dos modales anidados se reemplazan por
 * stubs: lo que se prueba es qué muestra la cuenta y qué le manda a cada uno.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  CuentaEmpleado,
  DetalleLiquidacion,
  Empleado,
  LiquidacionResumen,
  MovimientoEmpleado,
  VistaPreviaLiquidacion,
} from '../../types/personal'
import { formatPrecio } from '../../utils/formatters'

/** El DOM normaliza el espacio duro que trae `formatPrecio` después del `$`. */
const plata = (n: number): string => formatPrecio(n).replace(/\s/g, ' ')

const mockRevertir = vi.fn()
const mockRegistrar = vi.fn()
const mockGuardarArreglo = vi.fn()
const mockAnular = vi.fn()
const mockLiquidacionQuery = vi.fn()
const mockReintentarDetalle = vi.fn()
const propsLiquidar = vi.hoisted(() => ({ current: null as unknown }))
const mockReleer = vi.fn()
const mockNotify = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
const estado = vi.hoisted(() => ({
  cuenta: null as unknown as CuentaEmpleado,
  isLoading: false,
  error: null as Error | null,
  vista: null as VistaPreviaLiquidacion | null,
  detalle: undefined as DetalleLiquidacion | undefined,
  detalleConError: false,
}))

vi.mock('../../hooks/queries/usePersonalQuery', () => ({
  useCuentaEmpleadoQuery: () => ({
    data: estado.cuenta, isLoading: estado.isLoading, error: estado.error, refetch: mockReleer,
  }),
  useGuardarArregloMutation: () => ({ mutateAsync: mockGuardarArreglo }),
  useRegistrarMovimientoEmpleadoMutation: () => ({ mutateAsync: mockRegistrar }),
  useRevertirMovimientoEmpleadoMutation: () => ({ mutateAsync: mockRevertir }),
  useVistaPreviaLiquidacionQuery: () => ({ data: estado.vista }),
  useAnularLiquidacionMutation: () => ({ mutateAsync: mockAnular }),
  useLiquidacionQuery: (id: number | null) => {
    mockLiquidacionQuery(id)
    return {
      data: id === null ? undefined : estado.detalle,
      isLoading: false,
      isError: id !== null && estado.detalleConError,
      refetch: mockReintentarDetalle,
    }
  },
}))

vi.mock('../../hooks/queries/useUsuariosQuery', () => ({
  useTransportistasQuery: () => ({ data: [{ id: 'u-9', nombre: 'Pablo Ríos', rol: 'transportista' }] }),
}))

vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => mockNotify,
}))

// Los stubs exponen un botón que llama al `onSave` recibido con un payload de ejemplo.
const MOVIMIENTO_EJEMPLO = { tipo: 'adelanto', monto: 20000, fecha: '2026-10-29', observacion: null } as const
const ARREGLO_EJEMPLO = { vigente_desde: '2026-10-26', sueldo: 300000, frecuencia: 'semanal', comisiona: true } as const

vi.mock('./ModalMovimientoEmpleado', () => ({
  default: ({ onSave, saldo }: { onSave: (m: typeof MOVIMIENTO_EJEMPLO) => Promise<void>; saldo?: number }) => (
    <div data-testid="stub-movimiento" data-saldo={saldo}>
      modal movimiento
      <button type="button" onClick={() => { void onSave(MOVIMIENTO_EJEMPLO) }}>guardar movimiento</button>
    </div>
  ),
}))
vi.mock('./ModalArregloEmpleado', () => ({
  default: ({ onSave, anterior }: { onSave: (a: typeof ARREGLO_EJEMPLO) => Promise<void>; anterior?: { id: number } | null }) => (
    <div data-testid="stub-arreglo" data-anterior={anterior?.id ?? ''}>
      modal arreglo
      <button type="button" onClick={() => { void onSave(ARREGLO_EJEMPLO) }}>guardar arreglo</button>
    </div>
  ),
}))

vi.mock('./ModalLiquidar', () => ({
  default: (props: { onClose: () => void }) => {
    propsLiquidar.current = props
    return <div data-testid="stub-liquidar">modal liquidar</div>
  },
}))

import ModalCuentaEmpleado from './ModalCuentaEmpleado'

const ANTERIOR = { id: 4, vigente_desde: '2025-02-03', vigente_hasta: '2026-09-30', sueldo: 250000, frecuencia: 'semanal', comisiona: false } as const
const VIGENTE = { id: 5, vigente_desde: '2026-10-01', vigente_hasta: null, sueldo: 280000, frecuencia: 'semanal', comisiona: false } as const

const EMPLEADO: Empleado = {
  id: 42, nombre: 'Martín Sosa', puesto: 'transportista', sucursal_id: 1, de_las_dos: false,
  cuil: '20301234567', fecha_ingreso: '2025-02-03', telefono: null, activo: true, fecha_baja: null,
  usuario: { id: 'u-2', nombre: 'msosa' },
  cliente: { id: 10, nombre_fantasia: 'Martín Sosa (empleado)', activo: true },
  vehiculo: { id: 7, patente: 'AC456EF', descripcion: 'Partner' },
  arreglo: { ...VIGENTE }, arranque: '2025-02-03', saldo: 13500, es_propio: false, periodo: null,
}

const mov = (p: Partial<MovimientoEmpleado>): MovimientoEmpleado => ({
  id: 1, fecha: '2026-10-27', tipo: 'adelanto', monto: 20000, saldo: 0, observacion: null,
  pago_id: null, pedido_id: null, merma_id: null, salvedad_id: null, gasto: null, revierte_id: null, revertido: false,
  creado_por_nombre: null, created_at: '2026-10-27T12:00:00Z', liquidacion: null, rendicion: null, ...p,
})

const MERCADERIA = mov({ id: 10, fecha: '2026-10-27', tipo: 'mercaderia', monto: -10000, saldo: -15000, pedido_id: 8840, pago_id: 99 })
const ADELANTO = mov({ id: 11, fecha: '2026-10-26', tipo: 'adelanto', monto: -20000, saldo: -5000, observacion: 'Para el alquiler' })
const REVERTIDO = mov({ id: 12, fecha: '2026-10-20', tipo: 'ajuste', monto: 4000, saldo: 15000, revertido: true, observacion: 'Error de carga' })

function cargar(empleado: Partial<Empleado> = {}, movimientos: MovimientoEmpleado[] = [MERCADERIA, ADELANTO, REVERTIDO]) {
  estado.cuenta = {
    empleado: { ...EMPLEADO, ...empleado },
    arreglos: [{ ...ANTERIOR }, { ...VIGENTE }],
    movimientos,
    liquidaciones: [],
  }
}

function renderCuenta(onEditar = vi.fn()) {
  const onClose = vi.fn()
  render(
    <ModalCuentaEmpleado
      empleadoId={42}
      nombreSucursal={id => (id === 1 ? 'Tucumán' : `Sucursal ${id}`)}
      hoy="2026-10-29"
      onEditar={onEditar}
      onClose={onClose}
    />,
  )
  return { onEditar, onClose, user: userEvent.setup() }
}

describe('ModalCuentaEmpleado', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.error = null
    mockRevertir.mockResolvedValue(undefined)
    mockRegistrar.mockResolvedValue(undefined)
    mockGuardarArreglo.mockResolvedValue(undefined)
    estado.vista = null
    estado.detalle = undefined
    cargar()
  })

  it('el encabezado muestra nombre, puesto, sucursal, CUIL, ingreso y vínculos', async () => {
    const { onEditar, user } = renderCuenta()
    const dialogo = screen.getByRole('dialog', { name: 'Cuenta del empleado' })
    expect(within(dialogo).getByText('Martín Sosa', { selector: 'h3, h2' })).toBeInTheDocument()
    expect(within(dialogo).getByText('Transportista')).toBeInTheDocument()
    expect(within(dialogo).getByText('Tucumán')).toBeInTheDocument()
    expect(within(dialogo).getByText('CUIL 20-30123456-7 · ingresó el 03/02/2025')).toBeInTheDocument()
    expect(within(dialogo).getByText('Usuario msosa')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Editar vínculos' }))
    expect(onEditar).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }))
  })

  it('el CUIL y el ingreso salen sólo si hay dato', () => {
    cargar({ cuil: null, fecha_ingreso: '2025-02-03' })
    renderCuenta()
    expect(screen.getByText('Ingresó el 03/02/2025')).toBeInTheDocument()
    expect(screen.queryByText(/CUIL/)).not.toBeInTheDocument()
  })

  it('saldo a favor: con 13500 dice "A su favor: la empresa le debe"', () => {
    cargar({ saldo: 13500 }, [])
    renderCuenta()
    expect(screen.getByText('Saldo de la cuenta')).toBeInTheDocument()
    expect(screen.getByText('A su favor: la empresa le debe')).toBeInTheDocument()
    expect(screen.getByText(plata(13500))).toBeInTheDocument()
  })

  it('saldo en contra y al día', () => {
    cargar({ saldo: -15000 }, [])
    renderCuenta()
    expect(screen.getByText('Debe: le debe a la empresa')).toBeInTheDocument()
    expect(screen.getByText(plata(15000))).toBeInTheDocument()
  })

  it('saldo cero dice "Al día"', () => {
    cargar({ saldo: 0 }, [])
    renderCuenta()
    expect(screen.getByText('Al día')).toBeInTheDocument()
  })

  it('el arreglo vigente y el anterior', () => {
    renderCuenta()
    expect(screen.getByText('Arreglo vigente')).toBeInTheDocument()
    expect(screen.getByText('por semana')).toBeInTheDocument()
    expect(screen.getByText('No comisiona · desde el 01/10/2026')).toBeInTheDocument()
    expect(screen.getByText(/^Antes: .* por semana, del 03\/02\/2025 al 30\/09\/2026$/)).toBeInTheDocument()
  })

  it('los movimientos muestran concepto, importe y saldo', () => {
    renderCuenta()
    const fila = screen.getByText('Mercadería').closest('tr') as HTMLElement
    expect(within(fila).getByText('Pedido #8840 · pagado con adelanto de sueldo')).toBeInTheDocument()
    expect(within(fila).getByText(`−${plata(10000)}`)).toBeInTheDocument()
    expect(within(fila).getByText(plata(-15000))).toBeInTheDocument()
    expect(within(fila).getByText('27/10/2026')).toBeInTheDocument()
  })

  it('sin movimientos dice "Sin movimientos todavía."', () => {
    cargar({}, [])
    renderCuenta()
    expect(screen.getByText('Sin movimientos todavía.')).toBeInTheDocument()
  })

  it('un movimiento revertido lleva el badge "Revertido" y no se puede revertir', () => {
    renderCuenta()
    const fila = screen.getByText('Ajuste a favor').closest('tr') as HTMLElement
    expect(within(fila).getByText('Revertido')).toBeInTheDocument()
    expect(within(fila).queryByRole('button', { name: /^Revertir/ })).not.toBeInTheDocument()
  })

  it('una mercadería no tiene "Revertir"; un adelanto sí', () => {
    renderCuenta()
    const filaMercaderia = screen.getByText('Mercadería').closest('tr') as HTMLElement
    expect(within(filaMercaderia).queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revertir Adelanto en efectivo del 26/10' })).toBeInTheDocument()
  })

  it('un faltante de rendición dice que se deshace desde la rendición, sin Revertir', () => {
    cargar({}, [mov({
      id: 30, tipo: 'faltante', monto: -3000, saldo: -3000, observacion: 'Faltó en la caja',
      rendicion: { transportista_nombre: 'Tito Transportista', fecha: '2026-06-11' },
    })])
    renderCuenta()

    const fila = screen.getByText('Faltante de rendición del 11/06 (Tito Transportista)').closest('tr') as HTMLElement
    expect(within(fila).getByText('Faltó en la caja')).toBeInTheDocument()
    expect(within(fila).getByText('Se deshace desde la rendición')).toBeInTheDocument()
    expect(within(fila).queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
  })

  it('un faltante ya compensado no repite el aviso, ni su compensación', () => {
    cargar({}, [
      mov({ id: 30, tipo: 'faltante', monto: -3000, saldo: -3000, revertido: true, rendicion: { transportista_nombre: 'Tito Transportista', fecha: '2026-06-11' } }),
      mov({ id: 31, tipo: 'faltante', monto: 3000, saldo: 0, revierte_id: 30 }),
    ])
    renderCuenta()

    expect(screen.getByText('Se deshizo un faltante de rendición')).toBeInTheDocument()
    expect(screen.queryByText('Se deshace desde la rendición')).not.toBeInTheDocument()
  })

  it('en la cuenta propia el faltante no trae el aviso de acciones', () => {
    cargar({ es_propio: true }, [mov({ id: 30, tipo: 'faltante', monto: -3000, saldo: -3000 })])
    renderCuenta()
    expect(screen.queryByText('Se deshace desde la rendición')).not.toBeInTheDocument()
  })

  describe('el pago de una liquidación', () => {
    const LIQUIDACION = { id: 3, desde: '2026-10-19', hasta: '2026-10-25', frecuencia: 'semanal', pedidos: 0 } as const

    it('de una liquidación anulada se revierte como un pago suelto (#1521)', () => {
      cargar({}, [mov({
        id: 50, tipo: 'pago', monto: -5000, saldo: -5000, pago_id: 77,
        liquidacion: { ...LIQUIDACION, anulada: true },
      })])
      renderCuenta()
      const fila = screen.getByText('Pago').closest('tr') as HTMLElement
      expect(within(fila).getByRole('button', { name: /^Revertir Pago/ })).toBeInTheDocument()
    })

    it('de una liquidación viva no se revierte: se anula la liquidación', () => {
      cargar({}, [mov({
        id: 51, tipo: 'pago', monto: -5000, saldo: -5000, pago_id: 78,
        liquidacion: { ...LIQUIDACION, anulada: false },
      })])
      renderCuenta()
      expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
    })
  })

  // m2 (#1392): la misma regla que el server (revertir_movimiento_empleado lo rechaza).
  describe('el pago que salió de una rendición', () => {
    const RENDICION = { transportista_nombre: 'Tito Transportista', fecha: '2026-10-24' }

    it('de una rendición cerrada no ofrece Revertir y dice por qué', () => {
      cargar({}, [mov({ id: 60, tipo: 'pago', monto: -3000, saldo: -3000, rendicion: { ...RENDICION, cerrada: true } })])
      renderCuenta()
      expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
      expect(screen.getByText('Salió de una rendición ya cerrada: corregilo con un ajuste')).toBeInTheDocument()
    })

    it('de una rendición de otra sucursal lo dice, en lugar de «ya cerrada»', () => {
      cargar({}, [mov({ id: 62, tipo: 'pago', monto: -3000, saldo: -3000, rendicion: { ...RENDICION, cerrada: true, de_otra_sucursal: true } })])
      renderCuenta()
      expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
      expect(screen.getByText('Salió de una rendición de otra sucursal: lo revierte un admin de esa sucursal')).toBeInTheDocument()
    })

    it('de una rendición abierta se revierte', () => {
      cargar({}, [mov({ id: 61, tipo: 'pago', monto: -3000, saldo: -3000, rendicion: { ...RENDICION, cerrada: false } })])
      renderCuenta()
      expect(screen.getByRole('button', { name: /^Revertir Pago/ })).toBeInTheDocument()
      expect(screen.queryByText('Salió de una rendición ya cerrada: corregilo con un ajuste')).not.toBeInTheDocument()
    })
  })

  it('una rotura de una baja de stock se puede revertir', () => {
    cargar({}, [mov({ id: 40, tipo: 'rotura', monto: -700, saldo: -700, merma_id: 926, observacion: 'Rotura: 7 u. de Aceite' })])
    renderCuenta()

    const fila = screen.getByText('Rotura a su cargo').closest('tr') as HTMLElement
    expect(within(fila).getByText('Rotura: 7 u. de Aceite')).toBeInTheDocument()
    expect(within(fila).getByRole('button', { name: /^Revertir Rotura a su cargo/ })).toBeInTheDocument()
    expect(within(fila).queryByText(/anulando la salvedad/i)).not.toBeInTheDocument()
  })

  it('una rotura de una salvedad no se revierte suelta: dice que se deshace anulando la salvedad', () => {
    cargar({}, [mov({ id: 41, tipo: 'rotura', monto: -700, saldo: -700, salvedad_id: 55 })])
    renderCuenta()

    const fila = screen.getByText('Rotura a su cargo').closest('tr') as HTMLElement
    expect(within(fila).getByText('Se deshace anulando la salvedad')).toBeInTheDocument()
    expect(within(fila).queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
  })

  it('una rotura ya revertida, su compensación o la cuenta propia no traen acciones', () => {
    cargar({}, [
      mov({ id: 40, tipo: 'rotura', monto: -700, saldo: -700, merma_id: 926, revertido: true }),
      mov({ id: 42, tipo: 'rotura', monto: 700, saldo: 0, merma_id: 926, revierte_id: 40 }),
      mov({ id: 43, tipo: 'rotura', monto: -300, saldo: -300, salvedad_id: 55, revertido: true }),
    ])
    renderCuenta()

    expect(screen.getByText('Revierte una rotura')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/anulando la salvedad/i)).not.toBeInTheDocument()
  })

  it('en la cuenta propia una rotura no trae acciones', () => {
    cargar({ es_propio: true }, [
      mov({ id: 40, tipo: 'rotura', monto: -700, saldo: -700, merma_id: 926 }),
      mov({ id: 41, tipo: 'rotura', monto: -700, saldo: -1400, salvedad_id: 55 }),
    ])
    renderCuenta()

    expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/anulando la salvedad/i)).not.toBeInTheDocument()
  })

  it('una reversión no se puede volver a revertir', () => {
    cargar({}, [mov({ id: 20, tipo: 'adelanto', monto: 20000, revierte_id: 11, observacion: 'Se cargó de más' })])
    renderCuenta()
    expect(screen.getByText('Revierte un adelanto en efectivo')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Revertir/ })).not.toBeInTheDocument()
  })

  it('revertir pide motivo y llama la mutation con { movimientoId, motivo }', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Revertir Adelanto en efectivo del 26/10' }))

    // Sin motivo no manda.
    await user.click(screen.getByRole('button', { name: 'Revertir' }))
    expect(mockRevertir).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText(/^Por qué se revierte/), '  Se cargó dos veces  ')
    await user.click(screen.getByRole('button', { name: 'Revertir' }))

    expect(mockRevertir).toHaveBeenCalledWith({ movimientoId: 11, motivo: 'Se cargó dos veces' })
    expect(mockNotify.success).toHaveBeenCalled()
  })

  it('Cancelar cierra el motivo sin revertir', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Revertir Adelanto en efectivo del 26/10' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByLabelText(/^Por qué se revierte/)).not.toBeInTheDocument()
    expect(mockRevertir).not.toHaveBeenCalled()
  })

  it('si revertir falla muestra el error en la fila', async () => {
    mockRevertir.mockRejectedValue(new Error('Ya estaba revertido'))
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Revertir Adelanto en efectivo del 26/10' }))
    await user.type(screen.getByLabelText(/^Por qué se revierte/), 'Error')
    await user.click(screen.getByRole('button', { name: 'Revertir' }))
    expect(await screen.findByText('Ya estaba revertido')).toBeInTheDocument()
  })

  it('la cuenta propia no tiene Movimiento, Cambiar arreglo ni Revertir', () => {
    cargar({ es_propio: true })
    renderCuenta()
    expect(screen.getByText('Es tu cuenta: los movimientos y el arreglo los carga otro admin.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Movimiento' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cambiar arreglo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Revertir/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Editar vínculos' })).toBeInTheDocument()
  })

  it('un empleado inactivo no tiene Cambiar arreglo', () => {
    cargar({ activo: false })
    renderCuenta()
    expect(screen.queryByRole('button', { name: 'Cambiar arreglo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Movimiento' })).toBeInTheDocument()
  })

  it('Movimiento abre el modal anidado dentro del diálogo', async () => {
    const { user } = renderCuenta()
    expect(screen.queryByTestId('stub-movimiento')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Movimiento' }))
    const dialogo = screen.getByRole('dialog', { name: 'Cuenta del empleado' })
    expect(within(dialogo).getByTestId('stub-movimiento')).toBeInTheDocument()
  })

  it('el modal de movimiento recibe el saldo y el de arreglo, el arreglo previo al vigente', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Movimiento' }))
    expect(screen.getByTestId('stub-movimiento')).toHaveAttribute('data-saldo', '13500')
    await user.click(screen.getByRole('button', { name: 'guardar movimiento' }))

    await user.click(screen.getByRole('button', { name: 'Cambiar arreglo' }))
    expect(screen.getByTestId('stub-arreglo')).toHaveAttribute('data-anterior', String(ANTERIOR.id))
  })

  it('Cambiar arreglo abre el modal anidado dentro del diálogo', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Cambiar arreglo' }))
    const dialogo = screen.getByRole('dialog', { name: 'Cuenta del empleado' })
    expect(within(dialogo).getByTestId('stub-arreglo')).toBeInTheDocument()
  })

  it('lo que guarda el modal de movimiento llega a la mutation con { empleadoId, movimiento }', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Movimiento' }))
    await user.click(screen.getByRole('button', { name: 'guardar movimiento' }))
    expect(mockRegistrar).toHaveBeenCalledWith({ empleadoId: 42, movimiento: MOVIMIENTO_EJEMPLO })
    expect(mockNotify.success).toHaveBeenCalledWith('Movimiento registrado')
  })

  it('lo que guarda el modal de arreglo llega a la mutation con { empleadoId, arreglo }', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Cambiar arreglo' }))
    await user.click(screen.getByRole('button', { name: 'guardar arreglo' }))
    expect(mockGuardarArreglo).toHaveBeenCalledWith({ empleadoId: 42, arreglo: ARREGLO_EJEMPLO })
    expect(mockNotify.success).toHaveBeenCalledWith('Arreglo guardado')
  })

  it("la pestaña Arreglos muestra 'hasta el 30/09/2026' y 'vigente'", async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Arreglos' }))
    expect(screen.getByText('hasta el 30/09/2026')).toBeInTheDocument()
    expect(screen.getByText('vigente')).toBeInTheDocument()
    expect(screen.getByText(/^\$\s?250\.000,00 por semana · no comisiona · desde el 03\/02\/2025$/)).toBeInTheDocument()
  })

  it("un arreglo futuro dice 'empieza el ...' y 'vigente' es sólo el del empleado", async () => {
    const FUTURO = { id: 6, vigente_desde: '2026-11-02', vigente_hasta: null, sueldo: 320000, frecuencia: 'semanal', comisiona: false } as const
    estado.cuenta = {
      empleado: { ...EMPLEADO },
      arreglos: [{ ...ANTERIOR }, { ...VIGENTE, vigente_hasta: null }, { ...FUTURO }],
      movimientos: [],
      liquidaciones: [],
    }
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Arreglos' }))
    expect(screen.getAllByText('vigente')).toHaveLength(1)
    expect(screen.getByText('empieza el 02/11/2026')).toBeInTheDocument()
    expect(screen.getByText('hasta el 30/09/2026')).toBeInTheDocument()
  })

  it('un refetch en segundo plano que falla no reemplaza la cuenta que ya se ve', () => {
    estado.error = new Error('Sin conexión')
    renderCuenta()
    expect(screen.getByText('Saldo de la cuenta')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /reintentar/i })).not.toBeInTheDocument()
  })

  it('sin cuenta y con error muestra el estado de error', () => {
    estado.error = new Error('Sin conexión')
    estado.cuenta = undefined as unknown as CuentaEmpleado
    renderCuenta()
    expect(screen.queryByText('Saldo de la cuenta')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /reintentar/i })).toBeInTheDocument()
  })

  it('el pie explica el signo del saldo', () => {
    renderCuenta()
    expect(screen.getByText(/^Saldo positivo: la empresa le debe\. Negativo: él le debe a la empresa\./)).toBeInTheDocument()
  })

  it('mientras carga muestra el estado de carga', () => {
    estado.isLoading = true
    estado.cuenta = undefined as unknown as CuentaEmpleado
    renderCuenta()
    expect(screen.getByText('Cargando cuenta…')).toBeInTheDocument()
  })
})


const VISTA: VistaPreviaLiquidacion = {
  periodo: { desde: '2026-10-26', hasta: '2026-11-01', frecuencia: 'semanal', mas_vencidos: 0 },
  puede_liquidar: true,
  en_curso: true,
  sueldo: { propuesto: 280000, arreglo_desde: '2026-10-01' },
  comisiones: { total: 0, base: 0, detalle: [] },
  ajustes: { total: 0, detalle: [] },
  movimientos: [],
  saldo_anterior: 13500,
  saldo_actual: 13500,
  a_pagar: 293500,
  avisos: [],
}

const liquidacion = (o: Partial<LiquidacionResumen> = {}): LiquidacionResumen => ({
  id: 31,
  desde: '2026-10-19',
  hasta: '2026-10-25',
  frecuencia: 'semanal',
  sueldo: 280000,
  comision: 90000,
  ajuste: 0,
  a_pagar: 370000,
  pagado: 370000,
  fecha_pago: '2026-10-24',
  rendicion: null,
  anulada_at: null,
  motivo_anulacion: null,
  creado_por_nombre: 'Agustín',
  es_la_ultima: true,
  ...o,
})

describe('ModalCuentaEmpleado: liquidaciones', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.error = null
    estado.vista = { ...VISTA }
    estado.detalle = undefined
    estado.detalleConError = false
    mockAnular.mockResolvedValue(undefined)
    mockReleer.mockImplementation(() => Promise.resolve({ data: estado.cuenta, isSuccess: true }))
    cargar()
  })

  it('muestra la próxima liquidación y el estimado', () => {
    renderCuenta()
    expect(screen.getByText(
      `Próxima liquidación: Semana 26/10 al 01/11. A pagar, estimado: ${plata(293500)}.`,
    )).toBeInTheDocument()
  })

  it('un estimado negativo dice que queda debiendo', () => {
    estado.vista = { ...VISTA, a_pagar: -5000 }
    renderCuenta()
    expect(screen.getByText(
      `Próxima liquidación: Semana 26/10 al 01/11. Queda debiendo, estimado: ${plata(5000)}.`,
    )).toBeInTheDocument()
  })

  it("'Liquidar semana' abre el modal anidado dentro del diálogo", async () => {
    const { user } = renderCuenta()
    expect(screen.queryByTestId('stub-liquidar')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Liquidar semana' }))
    const dialogo = screen.getByRole('dialog', { name: 'Cuenta del empleado' })
    expect(within(dialogo).getByTestId('stub-liquidar')).toBeInTheDocument()
  })

  it('el modal de liquidar recibe el empleado, las sucursales y los choferes', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('button', { name: 'Liquidar semana' }))
    expect(propsLiquidar.current).toMatchObject({
      empleado: { id: 42, nombre: 'Martín Sosa', puesto: 'transportista', sucursal_id: 1, de_las_dos: false },
      hoy: '2026-10-29',
      transportistas: [{ id: 'u-9', nombre: 'Pablo Ríos' }],
    })
  })

  it("una mensual dice 'Liquidar mes'", () => {
    estado.vista = { ...VISTA, periodo: { ...VISTA.periodo, desde: '2026-10-01', hasta: '2026-10-31', frecuencia: 'mensual' } }
    renderCuenta()
    expect(screen.getByRole('button', { name: 'Liquidar mes' })).toBeInTheDocument()
    expect(screen.getByText(/^Próxima liquidación: Octubre 2026\./)).toBeInTheDocument()
  })

  it('sin puede_liquidar no hay botón, y sí el texto', () => {
    estado.vista = { ...VISTA, puede_liquidar: false }
    renderCuenta()
    expect(screen.queryByRole('button', { name: /^Liquidar/ })).not.toBeInTheDocument()
    expect(screen.getByText(/^Próxima liquidación:/)).toBeInTheDocument()
  })

  it('sin vista previa (nada para liquidar) no hay texto ni botón', () => {
    estado.vista = null
    renderCuenta()
    expect(screen.queryByText(/^Próxima liquidación:/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Liquidar/ })).not.toBeInTheDocument()
  })

  it('la cuenta propia no tiene Liquidar ni Anular', async () => {
    cargar({ es_propio: true })
    estado.cuenta.liquidaciones = [liquidacion()]
    estado.vista = { ...VISTA, puede_liquidar: false }
    const { user } = renderCuenta()
    expect(screen.queryByRole('button', { name: /^Liquidar/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.queryByRole('button', { name: /^Anular/ })).not.toBeInTheDocument()
  })

  it('las pestañas van Movimientos, Liquidaciones y Arreglos', () => {
    renderCuenta()
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Movimientos', 'Liquidaciones', 'Arreglos'])
  })

  it('la pestaña Liquidaciones muestra período, pagado y sueldo', async () => {
    estado.cuenta.liquidaciones = [liquidacion()]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))

    expect(screen.getByText('Semana 19/10 al 25/10')).toBeInTheDocument()
    expect(screen.getByText(`Pagado ${plata(370000)} el 24/10/2026`)).toBeInTheDocument()
    expect(screen.getByText(`Sueldo ${plata(280000)} · Comisión ${plata(90000)}`)).toBeInTheDocument()
  })

  it('con ajuste lo suma a la línea del sueldo', async () => {
    estado.cuenta.liquidaciones = [liquidacion({ ajuste: -1240 })]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getByText(`Sueldo ${plata(280000)} · Comisión ${plata(90000)} · Ajuste ${plata(-1240)}`)).toBeInTheDocument()
  })

  it("pagó menos: 'de {a_pagar}'", async () => {
    estado.cuenta.liquidaciones = [liquidacion({ pagado: 200000 })]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getByText(`Pagado ${plata(200000)} el 24/10/2026 de ${plata(370000)}`)).toBeInTheDocument()
  })

  it('pagada con una rendición lo dice', async () => {
    estado.cuenta.liquidaciones = [liquidacion({ rendicion: { transportista_nombre: 'Martín Sosa', fecha: '2026-10-24' } })]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getByText(
      `Pagado ${plata(370000)} el 24/10/2026 · de la rendición de Martín Sosa del 24/10`,
    )).toBeInTheDocument()
  })

  it('sin liquidaciones dice que todavía no se le liquidó nada', async () => {
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getByText('Todavía no se le liquidó nada.')).toBeInTheDocument()
  })

  it("'Anular' sólo en la última, pide motivo y llama la mutation", async () => {
    estado.cuenta.liquidaciones = [
      liquidacion({ id: 32, desde: '2026-10-26', hasta: '2026-11-01', es_la_ultima: true }),
      liquidacion({ id: 31, es_la_ultima: false }),
    ]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getAllByRole('button', { name: /^Anular/ })).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: /^Anular/ }))
    expect(screen.getByText(
      'Se revierten el sueldo, la comisión y los ajustes, y sus pedidos vuelven a quedar sin liquidar.',
    )).toBeInTheDocument()

    // Sin motivo no manda.
    await user.click(screen.getByRole('button', { name: 'Anular liquidación' }))
    expect(mockAnular).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Escribí por qué se anula')

    await user.type(screen.getByLabelText(/^Por qué se anula/), '  Faltó una boleta  ')
    await user.click(screen.getByRole('button', { name: 'Anular liquidación' }))

    expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 32, motivo: 'Faltó una boleta', conservarPago: true })
    expect(mockNotify.success).toHaveBeenCalledWith('Liquidación anulada')
  })

  // Decisión del dueño (29/12/2026): al anular una liquidación pagada, la pantalla pregunta si la plata ya
  // se entregó, con el «sí» marcado. Con el sí el pago queda y la próxima liquidación lo descuenta.
  describe('anular una liquidación pagada: ¿la plata ya se entregó?', () => {
    const PREGUNTA = '¿La plata ya se entregó?'

    /** Una liquidación con su pago de $ 370.000 del 24/10, que salió de donde diga `rendicion`. */
    async function abrirAnulacion(rendicion: MovimientoEmpleado['rendicion'] = null, pagado = 370000) {
      cargar({}, pagado === 0 ? [] : [
        mov({
          id: 41, tipo: 'pago', monto: -pagado, fecha: '2026-10-24', rendicion,
          liquidacion: { id: 31, desde: '2026-10-19', hasta: '2026-10-25', frecuencia: 'semanal', pedidos: 3, anulada: false },
        }),
      ])
      estado.cuenta.liquidaciones = [liquidacion({ pagado, rendicion })]
      const { user } = renderCuenta()
      await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
      await user.click(screen.getByRole('button', { name: /^Anular/ }))
      return user
    }

    async function confirmar(user: ReturnType<typeof userEvent.setup>) {
      await user.type(screen.getByLabelText(/^Por qué se anula/), 'Faltó una boleta')
      await user.click(screen.getByRole('button', { name: 'Anular liquidación' }))
    }

    it('dice cuánto y cuándo se pagó, con el «sí» marcado, y conserva el pago', async () => {
      const user = await abrirAnulacion()
      const pregunta = screen.getByRole('radiogroup', { name: PREGUNTA })
      expect(within(pregunta).getByRole('radio', { name: /^Sí/ })).toBeChecked()
      expect(within(pregunta).getByRole('radio', { name: /^No/ })).not.toBeChecked()
      expect(screen.getByText(`Se le pagaron ${plata(370000)} el 24/10/2026.`)).toBeInTheDocument()

      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: true })
    })

    it('si la plata volvió, el pago también se revierte', async () => {
      const user = await abrirAnulacion()
      await user.click(screen.getByRole('radio', { name: /^No/ }))
      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: false })
    })

    it('si salió de una rendición todavía abierta, pregunta igual', async () => {
      const user = await abrirAnulacion({ transportista_nombre: 'Pablo Ríos', fecha: '2026-10-24', cerrada: false })
      expect(screen.getByRole('radiogroup', { name: PREGUNTA })).toBeInTheDocument()
      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: true })
    })

    it('si salió de una rendición cerrada no pregunta: dice que ese pago queda', async () => {
      const user = await abrirAnulacion({ transportista_nombre: 'Pablo Ríos', fecha: '2026-10-24', cerrada: true })
      expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
      expect(screen.getByText(/salió de una rendición ya cerrada.*ese pago queda/)).toBeInTheDocument()
      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: null })
    })

    it('con otro pago en la cuenta, de una anulada y con la rendición cerrada, mira el de esta liquidación', async () => {
      const periodo = { desde: '2026-10-19', hasta: '2026-10-25', frecuencia: 'semanal', pedidos: 3 } as const
      cargar({}, [
        mov({
          id: 40, tipo: 'pago', monto: -50000, fecha: '2026-10-23', liquidacion: { id: 30, ...periodo, anulada: true },
          rendicion: { transportista_nombre: 'Pablo Ríos', fecha: '2026-10-23', cerrada: true },
        }),
        mov({ id: 41, tipo: 'pago', monto: -370000, fecha: '2026-10-24', liquidacion: { id: 31, ...periodo, anulada: false } }),
      ])
      estado.cuenta.liquidaciones = [liquidacion()]
      const { user } = renderCuenta()
      await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
      await user.click(screen.getByRole('button', { name: /^Anular/ }))
      expect(screen.getByRole('radiogroup', { name: PREGUNTA })).toBeInTheDocument()
      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: true })
    })

    it('una liquidación sin pago no pregunta nada', async () => {
      const user = await abrirAnulacion(null, 0)
      expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
      expect(screen.queryByText(/ese pago queda/)).not.toBeInTheDocument()
      await confirmar(user)
      expect(mockAnular).toHaveBeenCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: null })
    })

    it('si anular falla, la respuesta elegida queda y el reintento la manda igual', async () => {
      const user = await abrirAnulacion()
      await user.click(screen.getByRole('radio', { name: /^No/ }))
      mockAnular.mockRejectedValueOnce(new Error('Sin conexión'))
      await confirmar(user)
      expect(await screen.findByText('Sin conexión')).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: /^No/ })).toBeChecked()

      await user.click(screen.getByRole('button', { name: 'Anular liquidación' }))
      expect(mockAnular).toHaveBeenCalledTimes(2)
      expect(mockAnular).toHaveBeenLastCalledWith({ liquidacionId: 31, motivo: 'Faltó una boleta', conservarPago: false })
    })

    // La rendición se puede cerrar con esta ventana abierta: el server deja el pago aunque se haya dicho que
    // volvió (es la regla), y la pantalla no puede decir «Liquidación anulada» como si se hubiera revertido.
    describe('se dijo que la plata volvió: se relee la cuenta', () => {
      const ABIERTA = { transportista_nombre: 'Pablo Ríos', fecha: '2026-10-24', cerrada: false }

      /** Lo que da la cuenta al releerla: la liquidación anulada y su pago como haya quedado. */
      const trasAnular = (pago: Partial<MovimientoEmpleado>) => ({
        ...estado.cuenta,
        movimientos: estado.cuenta.movimientos.map(m => ({ ...m, liquidacion: m.liquidacion && { ...m.liquidacion, anulada: true }, ...pago })),
      })

      async function anularDiciendoQueVolvio() {
        const user = await abrirAnulacion(ABIERTA)
        await user.click(screen.getByRole('radio', { name: /^No/ }))
        return user
      }

      it('si la rendición se cerró mientras tanto, dice que el pago quedó y por qué', async () => {
        const user = await anularDiciendoQueVolvio()
        mockReleer.mockResolvedValue({ data: trasAnular({ rendicion: { ...ABIERTA, cerrada: true } }), isSuccess: true })
        await confirmar(user)
        expect(mockNotify.warning).toHaveBeenCalledWith(
          'Liquidación anulada, pero el pago quedó: su rendición se cerró mientras tenías la cuenta abierta. La próxima liquidación lo descuenta.',
          { persist: true },
        )
        expect(mockNotify.success).not.toHaveBeenCalled()
        expect(screen.queryByLabelText(/^Por qué se anula/)).not.toBeInTheDocument()
      })

      it('si el pago se revirtió, sólo dice que se anuló', async () => {
        const user = await anularDiciendoQueVolvio()
        mockReleer.mockResolvedValue({ data: trasAnular({ revertido: true }), isSuccess: true })
        await confirmar(user)
        expect(mockNotify.success).toHaveBeenCalledWith('Liquidación anulada')
        expect(mockNotify.warning).not.toHaveBeenCalled()
      })

      it('si no se pudo releer, no afirma qué pasó con el pago: pide mirarlo', async () => {
        const user = await anularDiciendoQueVolvio()
        mockReleer.mockResolvedValue({ data: estado.cuenta, isSuccess: false })
        await confirmar(user)
        expect(mockNotify.warning).toHaveBeenCalledWith(
          'Liquidación anulada. No se pudo volver a leer la cuenta: fijate en «Movimientos» si el pago se revirtió.',
          { persist: true },
        )
        expect(mockNotify.success).not.toHaveBeenCalled()
      })

      it('con el «sí» no hay nada que comprobar', async () => {
        const user = await abrirAnulacion(ABIERTA)
        await confirmar(user)
        expect(mockNotify.success).toHaveBeenCalledWith('Liquidación anulada')
        expect(mockReleer).not.toHaveBeenCalled()
      })
    })

    it('cancelar y volver a abrir arranca otra vez con el «sí»', async () => {
      const user = await abrirAnulacion()
      await user.click(screen.getByRole('radio', { name: /^No/ }))
      await user.click(screen.getByRole('button', { name: 'Cancelar' }))
      await user.click(screen.getByRole('button', { name: /^Anular/ }))
      expect(screen.getByRole('radio', { name: /^Sí/ })).toBeChecked()
    })
  })

  it('si anular falla muestra el error y deja el motivo abierto', async () => {
    mockAnular.mockRejectedValue(new Error('Esa liquidación ya está anulada'))
    estado.cuenta.liquidaciones = [liquidacion()]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    await user.click(screen.getByRole('button', { name: /^Anular/ }))
    await user.type(screen.getByLabelText(/^Por qué se anula/), 'Error')
    await user.click(screen.getByRole('button', { name: 'Anular liquidación' }))
    expect(await screen.findByText('Esa liquidación ya está anulada')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Por qué se anula/)).toBeInTheDocument()
  })

  it('Cancelar cierra el motivo sin anular', async () => {
    estado.cuenta.liquidaciones = [liquidacion()]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    await user.click(screen.getByRole('button', { name: /^Anular/ }))
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByLabelText(/^Por qué se anula/)).not.toBeInTheDocument()
    expect(mockAnular).not.toHaveBeenCalled()
  })

  it("una anulada dice 'Anulada' y su motivo, sin 'Anular'", async () => {
    estado.cuenta.liquidaciones = [
      liquidacion({ anulada_at: '2026-10-26T10:00:00Z', motivo_anulacion: 'Faltó una boleta', es_la_ultima: false }),
    ]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(screen.getByText('Anulada')).toBeInTheDocument()
    expect(screen.getByText('Faltó una boleta')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Anular/ })).not.toBeInTheDocument()
  })

  it("'Ver detalle' pide useLiquidacionQuery con su id y muestra sueldo, pedidos y ajustes", async () => {
    estado.cuenta.liquidaciones = [liquidacion()]
    estado.detalle = {
      ...liquidacion(),
      sueldo_propuesto: 300000,
      motivo_sueldo: 'Faltó un día',
      pedidos: [{ pedido_id: 8701, fecha: '2026-10-20', entregado_el: '2026-10-21', cliente: 'Kiosco Luis', base: 4500000, comision: 90000 }],
      ajustes: [{ pedido_id: 8655, motivo: 'Cambió la boleta del pedido', base: -62000, comision: -1240 }],
    }
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    expect(mockLiquidacionQuery).toHaveBeenLastCalledWith(null)

    await user.click(screen.getByRole('button', { name: 'Ver detalle' }))

    expect(mockLiquidacionQuery).toHaveBeenLastCalledWith(31)
    expect(screen.getByText(`Sueldo ${plata(280000)} (el arreglo daba ${plata(300000)}): Faltó un día`)).toBeInTheDocument()
    expect(screen.getByText('#8701')).toBeInTheDocument()
    expect(screen.getByText('Kiosco Luis')).toBeInTheDocument()
    expect(screen.getByText('Cambió la boleta del pedido · pedido #8655')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ocultar detalle' }))
    expect(screen.queryByText('#8701')).not.toBeInTheDocument()
  })

  it("'Ver detalle' con la query en error ofrece reintentar, no 'Cargando detalle…' para siempre", async () => {
    estado.cuenta.liquidaciones = [liquidacion()]
    estado.detalleConError = true
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    await user.click(screen.getByRole('button', { name: 'Ver detalle' }))

    expect(screen.queryByText('Cargando detalle…')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(mockReintentarDetalle).toHaveBeenCalled()
  })

  it('un pago suelto tiene Revertir, y uno de una liquidación no', () => {
    cargar({}, [
      mov({ id: 40, tipo: 'pago', monto: -50000, fecha: '2026-10-27' }),
      mov({
        id: 41, tipo: 'pago', monto: -370000, fecha: '2026-10-24',
        liquidacion: { id: 31, desde: '2026-10-19', hasta: '2026-10-25', frecuencia: 'semanal', pedidos: 3, anulada: false },
      }),
    ])
    renderCuenta()
    expect(screen.getAllByRole('button', { name: /^Revertir/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Revertir Pago del 27/10' })).toBeInTheDocument()
  })

  it('el pie dice que el sueldo y las comisiones entran al liquidar', () => {
    renderCuenta()
    expect(screen.getByText(/ El sueldo y las comisiones entran al liquidar\.$/)).toBeInTheDocument()
  })
})

// Decisión del dueño (29/12): el aguinaldo y los premios van en renglón propio, no sumados al sueldo.
describe('ModalCuentaEmpleado · aguinaldo y premio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    estado.isLoading = false
    estado.error = null
    estado.vista = null
    estado.detalle = undefined
    cargar({}, [
      mov({ id: 60, tipo: 'aguinaldo' as never, monto: 500, fecha: '2026-10-27' }),
      mov({ id: 61, tipo: 'premio' as never, monto: 100, fecha: '2026-10-26', observacion: 'Cumplió la meta' }),
    ])
  })

  it('se ven con su nombre y se pueden revertir', () => {
    renderCuenta()
    expect(screen.getByRole('button', { name: 'Revertir Aguinaldo del 27/10' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revertir Premio del 26/10' })).toBeInTheDocument()
    expect(screen.getByText('Cumplió la meta')).toBeInTheDocument()
  })

  it('al anular la liquidación dice que quedan en la cuenta', async () => {
    estado.cuenta.liquidaciones = [liquidacion()]
    const { user } = renderCuenta()
    await user.click(screen.getByRole('tab', { name: 'Liquidaciones' }))
    await user.click(screen.getByRole('button', { name: /^Anular/ }))
    expect(screen.getByText(/El aguinaldo y los premios quedan en la cuenta/)).toBeInTheDocument()
  })
})
