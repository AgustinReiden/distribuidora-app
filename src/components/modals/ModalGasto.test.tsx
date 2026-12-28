/**
 * ModalGasto (entrega 1 de gastos): arranca con lo mínimo y el resto aparece
 * según lo que se elige. Los valores numéricos son los del plan: 50.000 con
 * factura A al 21% dan IVA 8.677,69 y neto 41.322,31.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { asentar, atras } from '../../test/atrasHelpers'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { reiniciarAtrasModales } from '../../utils/atrasModales'
import userEvent from '@testing-library/user-event'
// La lectura de km del gasto vive en `vehiculo_km`: el modal la pide con un hook que acá se
// reemplaza por el valor que se quiera.
const kmDelGasto = vi.hoisted(() => ({ data: null as number | null, isLoading: false, isError: false }))
/** Los ids con que el modal pidió la lectura: `null` es "no consultar" (el hook queda deshabilitado). */
const kmPedidos = vi.hoisted(() => [] as Array<number | null>)
vi.mock('../../hooks/queries/useGastosQuery', () => ({
  useKmDelGastoQuery: (gastoId: number | null) => {
    kmPedidos.push(gastoId)
    return kmDelGasto
  },
}))

// Las fechas de acá son de octubre y un gasto se carga hasta 60 días para atrás: sin el reloj
// fijo, los tests se vencen solos (pasó el 28/12).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-16T15:00:00-03:00'))
})

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  kmPedidos.length = 0
  kmDelGasto.data = null
  kmDelGasto.isLoading = false
  kmDelGasto.isError = false
})

import ModalGasto, { modalGastoSchema, type ModalGastoProps } from './ModalGasto'
import type { GuardarGastoPayload, RubroGasto, Vehiculo } from '../../types/gastos'
import { payloadDeGasto } from '../../utils/rendicionGastos'
import type { EmpleadoParaElegir } from '../../types/personal'

const rubro = (r: Partial<RubroGasto> & Pick<RubroGasto, 'id' | 'nombre' | 'grupo'>): RubroGasto => ({
  palabras_busqueda: null,
  pide_litros_km: false,
  reparto_sugerido_meses: null,
  sugiere_mes_anterior: false,
  activo: true,
  ...r,
})

const RUBROS: RubroGasto[] = [
  rubro({ id: 1, nombre: 'Combustible', grupo: 'vehiculos', pide_litros_km: true, palabras_busqueda: 'nafta gasoil gnc' }),
  rubro({ id: 2, nombre: 'Seguro', grupo: 'vehiculos', reparto_sugerido_meses: 12 }),
  rubro({ id: 3, nombre: 'Librería', grupo: 'administracion', palabras_busqueda: 'papeleria' }),
  rubro({ id: 4, nombre: 'Ingresos brutos', grupo: 'impuestos', sugiere_mes_anterior: true }),
]

const VEHICULOS: Vehiculo[] = [
  { id: 7, sucursal_id: 1, patente: 'AC456EF', descripcion: 'Partner', activo: true },
  { id: 8, sucursal_id: 1, patente: 'AB123CD', descripcion: 'Hilux', activo: true },
]

const TUCUMAN = { id: 1, nombre: 'Tucumán' }
const TACO_POZO = { id: 2, nombre: 'Taco Pozo' }

type OnSave = ModalGastoProps['onSave']

function renderModal(props: Partial<ModalGastoProps> = {}) {
  const onSave: Mock<OnSave> = (props.onSave as Mock<OnSave>) ?? vi.fn<OnSave>(() => Promise.resolve())
  const onClose: Mock<() => void> = vi.fn()
  render(
    <ModalGasto
      rubros={RUBROS}
      vehiculos={VEHICULOS}
      sucursalActual={TUCUMAN}
      sucursalesUsuario={[TUCUMAN]}
      sucursalesActivas={[TUCUMAN, TACO_POZO]}
      esAdmin
      onSave={onSave}
      onClose={onClose}
      {...props}
    />,
  )
  return { onSave, onClose, user: userEvent.setup() }
}

async function elegirRubro(user: ReturnType<typeof userEvent.setup>, nombre: string) {
  await user.click(screen.getByLabelText(/^Rubro/))
  await user.click(screen.getByRole('option', { name: new RegExp(nombre) }))
}

const poner = (etiqueta: RegExp | string, valor: string) =>
  fireEvent.change(screen.getByLabelText(etiqueta), { target: { value: valor } })

describe('ModalGasto — lo mínimo', () => {
  it('arranca con rubro, monto, fecha y la lista de comprobantes', () => {
    renderModal()

    expect(screen.getByText('Registrar gasto')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Rubro/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Monto total/)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Fecha/)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Comprobante/)).toHaveValue('ticket')
    for (const nombre of ['Factura A', 'Factura M', 'Factura B', 'Factura C', 'Recibo', 'Ticket', 'Sin comprobante']) {
      expect(screen.getByRole('option', { name: nombre })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ Agregar observación' })).toBeInTheDocument()

    expect(screen.queryByText(/IVA/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Vehículo/)).not.toBeInTheDocument()
    expect(screen.queryByText(/litros/i)).not.toBeInTheDocument()
  })

  it('Librería no ofrece vehículo ni litros', async () => {
    const { user } = renderModal()
    await elegirRubro(user, 'Librería')

    expect(screen.queryByLabelText(/Vehículo/)).not.toBeInTheDocument()
    expect(screen.queryByText(/litros/i)).not.toBeInTheDocument()
  })

  it('el rubro se busca por las palabras parecidas y sin tildes', async () => {
    const { user } = renderModal()
    await user.click(screen.getByLabelText(/^Rubro/))
    await user.type(screen.getByLabelText(/^Rubro/), 'NAFTA')

    expect(screen.getByRole('option', { name: /Combustible/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Seguro/ })).not.toBeInTheDocument()
  })
})

describe('ModalGasto — factura A', () => {
  it('calcula el IVA y el neto, y ofrece las tres alícuotas', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')

    expect(screen.getByLabelText('IVA')).toHaveValue('8.677,69')
    expect(screen.getByLabelText('Neto')).toHaveValue('41.322,31')
    for (const a of ['21%', '10,5%', '27%']) {
      expect(screen.getByRole('option', { name: a })).toBeInTheDocument()
    }
  })

  it('cambia la alícuota y recalcula', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '1000')
    await user.selectOptions(screen.getByLabelText('Alícuota'), '10,5%')

    expect(screen.getByLabelText('IVA')).toHaveValue('95,02')
  })

  it('el IVA editado a mano no se pisa al cambiar el total', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    poner('IVA', '8000')
    poner(/Monto total/, '60000')

    expect(screen.getByLabelText('IVA')).toHaveValue('8.000')
  })

  it('las percepciones y otros impuestos bajan el IVA sugerido', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    await user.click(screen.getByRole('button', { name: '+ percepciones e impuestos' }))
    poner('Percepción de IVA', '1000')
    poner('Otros impuestos', '2000')

    expect(screen.getByLabelText('IVA')).toHaveValue('8.157,02')
    expect(screen.getByLabelText('Neto')).toHaveValue('38.842,98')
  })

  it('el neto copiado de la factura recalcula el IVA, y el total no se mueve', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    poner('Neto', '41000')

    expect(screen.getByLabelText('IVA')).toHaveValue('9.000')
    // #1562 (GTO-2): con un total que deja el IVA debajo del 27 % del neto, o no se guarda.
    poner(/Monto total/, '52000')
    expect(screen.getByLabelText('Neto')).toHaveValue('41.000')
    expect(screen.getByLabelText('IVA')).toHaveValue('11.000')

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ monto_total: 52000, iva: 11000 })
  })

  it('tocar el IVA recalcula el neto', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    poner('Neto', '41000')
    poner('IVA', '8000')

    expect(screen.getByLabelText('Neto')).toHaveValue('42.000')
  })

  it('avisa que una factura a nombre de otra empresa se carga sin comprobante', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')

    expect(screen.getByText(/cargala como Sin comprobante/)).toBeInTheDocument()
  })

  it('Factura B ofrece el número de comprobante y no el IVA', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura B')

    expect(screen.queryByLabelText('IVA')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ número de comprobante' })).toBeInTheDocument()
  })
})

describe('ModalGasto — lo que va al resultado (decisión del dueño, 24/12)', () => {
  it('con factura A dice que va con el IVA, y la cuota mensual lo lleva', async () => {
    const { user } = renderModal()
    await elegirRubro(user, 'Seguro')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '1452000')

    expect(screen.getByText(/Al resultado va el gasto con su IVA; las percepciones quedan afuera/)).toBeInTheDocument()
    // 1.200.000 + 252.000 de IVA, en 12 meses.
    expect(screen.getByText(/121\.000,00 por mes al resultado/)).toBeInTheDocument()
  })

  it('un compartido no dice que se reparte según las ventas', async () => {
    const { user } = renderModal()
    await user.click(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Se reparte con el porcentaje de abajo')
    expect(document.body).not.toHaveTextContent(/según lo que vendió/)
  })
})

describe('ModalGasto — rubros que cambian el formulario', () => {
  it('Combustible pide vehículo y ofrece litros y km', async () => {
    const { user } = renderModal()
    await elegirRubro(user, 'Combustible')

    expect(screen.getByLabelText(/Vehículo/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '+ litros y km del tablero' }))
    expect(screen.getByLabelText('Litros')).toBeInTheDocument()
    expect(screen.getByLabelText('Km del tablero')).toBeInTheDocument()
  })

  it('Seguro abre el reparto en 12 meses', async () => {
    const { user } = renderModal()
    await elegirRubro(user, 'Seguro')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Recibo')
    poner(/Monto total/, '1320000')
    poner(/^Fecha/, '2026-10-28')

    expect(screen.getByRole('checkbox', { name: 'Repartir en' })).toBeChecked()
    expect(screen.getByLabelText('Meses del reparto')).toHaveValue('12')
    expect(
      screen.getByText(/110\.000,00 por mes al resultado, de octubre 2026 a septiembre 2027/),
    ).toBeInTheDocument()
  })

  // H11 de la segunda lente: «1,5» en los meses quedaba 15 (el lector sacaba la coma). Ahora es rojo
  // y el gasto no se guarda repartido en otra cantidad de meses.
  it('los meses del reparto tipeados «1,5» quedan en rojo y el gasto no se guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Seguro')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Recibo')
    poner(/Monto total/, '1320000')
    poner(/^Fecha/, '2026-10-28')
    const meses = screen.getByLabelText('Meses del reparto')
    await user.clear(meses)
    await user.type(meses, '1,5')
    expect(meses).toHaveAttribute('aria-invalid', 'true')
    const guardar = screen.getByRole('button', { name: 'Guardar gasto' })
    expect(guardar).toBeDisabled()
    await user.click(guardar)
    expect(onSave).not.toHaveBeenCalled()
  })

  // N1 de la segunda pasada: lo que se ve en los meses es lo que se guarda. Antes «1» guardaba 2,
  // «150» guardaba 120, vaciar guardaba 12 y cambiar de rubro pisaba lo tipeado, todo sin rojo.
  async function seguroConMeses(user: ReturnType<typeof userEvent.setup>, tipeado: string) {
    await elegirRubro(user, 'Seguro')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Recibo')
    poner(/Monto total/, '1320000')
    poner(/^Fecha/, '2026-10-28')
    const meses = screen.getByLabelText('Meses del reparto')
    await user.clear(meses)
    if (tipeado) await user.type(meses, tipeado)
    return meses
  }

  it('los meses tipeados «1» se guardan 1 (el schema admite de 1 a 120)', async () => {
    const { user, onSave } = renderModal()
    const meses = await seguroConMeses(user, '1')
    expect(meses).toHaveValue('1')
    expect(meses).not.toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ repartir_meses: 1 })
  })

  it.each([
    ['0', 'El reparto es de 1 a 120 meses'],
    ['150', 'El reparto es de 1 a 120 meses'],
    ['', 'Poné en cuántos meses se reparte (de 1 a 120)'],
  ])('los meses «%s» quedan en rojo con su motivo y el gasto no se guarda', async (tipeado, motivo) => {
    const { user, onSave } = renderModal()
    const meses = await seguroConMeses(user, tipeado)
    expect(meses).toHaveValue(tipeado)
    expect(meses).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(motivo)).toBeInTheDocument()
    const guardar = screen.getByRole('button', { name: 'Guardar gasto' })
    expect(guardar).toBeDisabled()
    await user.click(guardar)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('cambiar a un rubro que sugiere otros meses no pisa los meses tipeados', async () => {
    const rubros = [...RUBROS, rubro({ id: 5, nombre: 'Patente', grupo: 'vehiculos', reparto_sugerido_meses: 3 })]
    const { user, onSave } = renderModal({ rubros })
    const meses = await seguroConMeses(user, '6')
    await elegirRubro(user, 'Patente')
    expect(meses).toHaveValue('6')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ repartir_meses: 6 })
  })

  it('sin tocar los meses, cambiar de rubro trae la sugerencia del nuevo', async () => {
    const rubros = [...RUBROS, rubro({ id: 5, nombre: 'Patente', grupo: 'vehiculos', reparto_sugerido_meses: 3 })]
    const { user } = renderModal({ rubros })
    await elegirRubro(user, 'Seguro')
    expect(screen.getByLabelText('Meses del reparto')).toHaveValue('12')
    await elegirRubro(user, 'Patente')
    expect(screen.getByLabelText('Meses del reparto')).toHaveValue('3')
  })

  it('Ingresos brutos propone el mes anterior', async () => {
    const { user } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Ingresos brutos')

    expect(screen.getByText(/Va al resultado de/)).toHaveTextContent('Va al resultado de septiembre 2026')
    expect(screen.getByText('Este rubro corresponde al mes anterior al del pago.')).toBeInTheDocument()
  })

  it('el mes se cambia con las flechas', async () => {
    const { user } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await user.click(screen.getByRole('button', { name: 'cambiar' }))
    await user.click(screen.getByRole('button', { name: 'Mes siguiente' }))

    expect(screen.getByText(/Va al resultado de/)).toHaveTextContent('noviembre 2026')
  })
})

describe('ModalGasto — sucursal y compartido', () => {
  it('admin de una sola sucursal: casilla de compartido con la otra, y aviso amarillo', async () => {
    const { user } = renderModal()

    await user.click(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' }))

    const aviso = screen.getByRole('alert')
    expect(aviso).toHaveTextContent('Gasto compartido entre Tucumán y Taco Pozo')
    expect(aviso).toHaveTextContent('lo ven los admins de las dos')
  })

  it('compartido con factura A suma el aviso del crédito fiscal', async () => {
    const { user } = renderModal()
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    await user.click(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' }))

    expect(screen.getByRole('alert')).toHaveTextContent(
      'El crédito fiscal queda en Tucumán: cargala desde la sucursal a cuyo nombre está la factura.',
    )
  })

  it('admin de las dos: la lista tiene Tucumán, Taco Pozo y Compartido', async () => {
    const { user } = renderModal({ sucursalesUsuario: [TUCUMAN, TACO_POZO] })

    const lista = screen.getByLabelText(/^Sucursal/)
    for (const n of ['Tucumán', 'Taco Pozo', 'Compartido']) {
      expect(within(lista).getByRole('option', { name: n })).toBeInTheDocument()
    }
    await user.selectOptions(lista, 'Compartido')
    expect(screen.getByRole('alert')).toHaveTextContent('Gasto compartido')
  })

  it('encargado: ni compartido ni crear rubro', async () => {
    const { user } = renderModal({ esAdmin: false })

    expect(screen.queryByText(/compartido/i)).not.toBeInTheDocument()
    expect(screen.getByText('Tucumán')).toBeInTheDocument()
    await user.click(screen.getByLabelText(/^Rubro/))
    await user.type(screen.getByLabelText(/^Rubro/), 'Gomería')
    expect(screen.queryByText(/Crear rubro/)).not.toBeInTheDocument()
  })
})

describe('ModalGasto — crear rubro', () => {
  it('el admin crea el rubro desde el buscador, elige el grupo y lo usa', async () => {
    const nuevo = rubro({ id: 99, nombre: 'Gomería', grupo: 'vehiculos' })
    const onCrearRubro = vi.fn(() => Promise.resolve(nuevo))
    const { user } = renderModal({ onCrearRubro })

    await user.click(screen.getByLabelText(/^Rubro/))
    await user.type(screen.getByLabelText(/^Rubro/), 'Gomería')
    await user.click(screen.getByRole('option', { name: '+ Crear rubro "Gomería"' }))
    await user.click(screen.getByRole('button', { name: 'Vehículos' }))
    await user.click(screen.getByRole('button', { name: 'Agregar y usar' }))

    expect(onCrearRubro).toHaveBeenCalledWith('Gomería', 'vehiculos')
    expect(await screen.findByDisplayValue('Gomería')).toBeInTheDocument()
    // Quedó elegido: el grupo Vehículos ofrece el vehículo.
    expect(screen.getByLabelText(/Vehículo/)).toBeInTheDocument()
  })
})

describe('ModalGasto — fecha y mes imputado (GTO-6)', () => {
  const hoyISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Tucuman' })

  it('el input de fecha no deja pasar de hoy', () => {
    renderModal()
    expect((screen.getByLabelText(/^Fecha/) as HTMLInputElement).max).toBe(hoyISO())
  })

  it('una fecha futura no guarda y muestra el error', async () => {
    const { user, onSave } = renderModal()
    poner(/^Fecha/, '2099-01-15')
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    // Se envía el formulario sin la validación nativa de `max`: lo que se prueba es la regla del modal.
    fireEvent.submit(screen.getByRole('button', { name: 'Guardar gasto' }).closest('form') as HTMLFormElement)

    expect(onSave).not.toHaveBeenCalled()
    expect(await screen.findByText('La fecha del gasto no puede ser futura')).toBeInTheDocument()
  })

  it('los botones de mes se frenan en los bordes de 12 meses antes y 1 después', async () => {
    const { user } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Librería')
    await user.click(screen.getByRole('button', { name: 'cambiar' }))

    const anterior = screen.getByRole('button', { name: 'Mes anterior' })
    const siguiente = screen.getByRole('button', { name: 'Mes siguiente' })
    expect(anterior).toBeEnabled()
    expect(siguiente).toBeEnabled()

    await user.click(siguiente)
    expect(screen.getAllByText('noviembre 2026').length).toBeGreaterThan(0)
    expect(siguiente).toBeDisabled()
    for (let i = 0; i < 13; i++) await user.click(anterior)
    expect(screen.getAllByText('octubre 2025').length).toBeGreaterThan(0)
    expect(anterior).toBeDisabled()
  })
})

describe('ModalGasto — guardar', () => {
  it('manda el payload exacto de un combustible con factura A, vehículo, litros y km', async () => {
    const { user, onSave } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Combustible')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    await user.click(screen.getByLabelText(/Vehículo/))
    await user.click(screen.getByRole('option', { name: /AC456EF/ }))
    await user.click(screen.getByRole('button', { name: '+ litros y km del tablero' }))
    poner('Litros', '38,5')
    poner('Km del tablero', '184230')

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    const esperado: GuardarGastoPayload = {
      fecha: '2026-10-28',
      rubro_id: 1,
      monto_total: 50000,
      comprobante: 'factura_a',
      comprobante_numero: null,
      alicuota_iva: 21,
      iva: 8677.69,
      percepcion_iva: 0,
      percepcion_iibb: 0,
      otros_impuestos: 0,
      sucursal_id: 1,
      compartido: false,
      vehiculo_id: 7,
      litros: 38.5,
      km_tablero: 184230,
      mes_imputado: '2026-10-01',
      repartir_meses: 1,
      origen_pago: 'oficina',
      rendicion_transportista_id: null,
      rendicion_fecha: null,
      empleado_id: null,
      observacion: null,
      // 1562-c1 (ola 2 de #1603): una factura A o M manda sus renglones (uno, si nadie los tocó).
      renglones_factura: 1,
    }
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(esperado)
  })

  // #1560: los litros no llevan miles. «38.512», como lo muestra el surtidor, son 38,51 litros.
  it.each([['38.512', 38.51], ['38,5', 38.5], ['45.5', 45.5]])('los litros %j viajan como %d', async (tipeado, litros) => {
    const { user, onSave } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Combustible')
    poner(/Monto total/, '50000')
    await user.click(screen.getByLabelText(/Vehículo/))
    await user.click(screen.getByRole('option', { name: /AC456EF/ }))
    await user.click(screen.getByRole('button', { name: '+ litros y km del tablero' }))
    poner('Litros', tipeado)
    poner('Km del tablero', '184230')

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toMatchObject({ litros })
  })

  it('un ticket va sin desglose y la letra M viaja como factura_m', async () => {
    const { user, onSave } = renderModal()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      comprobante: 'ticket', alicuota_iva: null, iva: 0, vehiculo_id: null,
    })
    // GAS-1: un rubro que no pide litros ni km no manda esas claves.
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('litros')
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('km_tablero')

    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura M')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[1][0]).toMatchObject({ comprobante: 'factura_m', iva: 1475.21 })
  })

  it('sin rubro o con monto 0 no guarda y dice por qué', async () => {
    const { user, onSave } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Elegí un rubro')).toBeInTheDocument()

    await elegirRubro(user, 'Librería')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('El monto tiene que ser mayor a cero')).toBeInTheDocument()
  })

  it('una factura A con IVA igual al total no guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '1000')
    poner('IVA', '1000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Con factura A o M el neto tiene que ser mayor a cero')).toBeInTheDocument()
  })

  // GTO-2 (#1562): el IVA no pasa del 27 % del neto.
  it('una factura A con IVA de más no guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '1210')
    poner('IVA', '500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('El IVA no puede pasar del 27 % del neto: revisá el IVA y las percepciones')).toBeInTheDocument()
  })

  it('el rechazo del server se muestra y el modal no se cierra', async () => {
    const onSave = vi.fn<OnSave>(() => Promise.reject(new Error('Sólo un admin puede cargar un gasto compartido')))
    const { user, onClose } = renderModal({ onSave })
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(await screen.findByText('Sólo un admin puede cargar un gasto compartido')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('al guardar bien se cierra', async () => {
    const { user, onClose } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    await screen.findByRole('button', { name: 'Guardar gasto' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ModalGasto — edición', () => {
  it('trae los campos cargados, conserva el id y el mes y titula "Editar gasto"', async () => {
    const gasto = {
      id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 3, monto_total: 8500,
      comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
      percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
      mes_imputado: '2026-09-01', repartir_meses: 1, mes_fin: '2026-09-01', origen_pago: 'oficina' as const,
      observacion: 'Resmas', creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null, anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    }
    const { user, onSave } = renderModal({ gasto })

    expect(screen.getByText('Editar gasto')).toBeInTheDocument()
    expect(screen.getByLabelText(/Monto total/)).toHaveValue('8.500')
    expect(screen.getByLabelText(/^Observación/)).toHaveValue('Resmas')
    expect(screen.getByText(/Va al resultado de/)).toHaveTextContent('septiembre 2026')

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      id: 41, rubro_id: 3, monto_total: 8500, mes_imputado: '2026-09-01', observacion: 'Resmas',
    })
  })

  // 1599-b9 (#1599, decisión del dueño 15/11): la edición manda la versión que abrió.
  const libreria = {
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null,
    anulado_at: null, created_at: '2026-10-15T10:00:00Z', updated_at: '2026-10-15T10:00:00.123456+00:00',
  }

  it('manda el updated_at del gasto que abrió como updated_at_esperado', async () => {
    const { user, onSave } = renderModal({ gasto: libreria })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, updated_at_esperado: '2026-10-15T10:00:00.123456+00:00' })
  })

  it('un alta no manda versión', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('updated_at_esperado')
  })

  it('si otro lo cambió, muestra el aviso del server y no se cierra', async () => {
    const onSave = vi.fn<OnSave>(() => Promise.reject(new Error(
      'Este gasto cambió desde que lo abriste (se guardó o se anuló en el medio): cerralo y volvé a abrirlo para ver cómo quedó')))
    const { user, onClose } = renderModal({ gasto: libreria, onSave })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(await screen.findByText(/Este gasto cambió desde que lo abriste/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

// 1562-c1 (#1562, decisión del dueño 15/11): el tope del IVA tolera un centavo por renglón.
describe('ModalGasto — renglones de la factura', () => {
  it('una factura A de 254,34 con IVA 54,08 entra con un renglón y manda renglones_factura 1', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '254,34')
    poner('IVA', '54,08')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ comprobante: 'factura_a', iva: 54.08, renglones_factura: 1 })
  })

  it('con 54,09 pide los renglones: con 1 no guarda, con 2 sí', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '254,34')
    expect(screen.queryByLabelText('Renglones de la factura')).not.toBeInTheDocument()
    poner('IVA', '54,09')
    expect(screen.getByLabelText('Renglones de la factura')).toHaveValue('1')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('El IVA no puede pasar del 27 % del neto: revisá el IVA y las percepciones')).toBeInTheDocument()

    poner('Renglones de la factura', '2')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ iva: 54.09, renglones_factura: 2 })
  })

  it('renglones fuera de rango no guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '254,34')
    poner('IVA', '54,09')
    poner('Renglones de la factura', '0')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Los renglones de la factura van de 1 a 99')).toBeInTheDocument()
  })

  // B20: «abc» lo marca el campo (y frena el guardado); vacío y 100 los rechaza el formulario.
  it('renglones «abc»: el campo lo marca en rojo con el motivo y no guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '254,34')
    poner('IVA', '54,09')
    poner('Renglones de la factura', 'abc')
    expect(screen.getByLabelText('Renglones de la factura')).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/No se entiende el número/)).toBeInTheDocument()
  })

  it.each(['', '100'])('renglones «%s» no guarda y avisa en castellano', async (texto) => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '254,34')
    poner('IVA', '54,09')
    poner('Renglones de la factura', texto)
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Los renglones de la factura van de 1 a 99')).toBeInTheDocument()
  })

  it('editar un gasto guardado con 2 renglones (la lista no los trae) no lo frena ni pisa los guardados', async () => {
    const gasto = {
      id: 42, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 3, monto_total: 254.34,
      comprobante: 'factura_a' as const, comprobante_numero: null, alicuota_iva: 27, iva: 54.09, percepcion_iva: 0,
      percepcion_iibb: 0, otros_impuestos: 0, neto: 200.25, costo: 200.25, vehiculo_id: null, litros: null,
      mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
      observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null,
      anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    }
    const { user, onSave } = renderModal({ gasto })
    expect(screen.getByLabelText('Renglones de la factura')).toHaveValue('2')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 42, iva: 54.09 })
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('renglones_factura')
  })
})

describe('ModalGasto — km del tablero al editar', () => {
  const combustible = {
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 1, monto_total: 50000,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 50000, costo: 50000, vehiculo_id: 7, litros: 38.5,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null, anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const },
    vehiculo: { id: 7, patente: 'AC456EF', descripcion: 'Partner' },
  }

  it('precarga la lectura de km y la manda en el payload', async () => {
    kmDelGasto.data = 184230
    kmDelGasto.isLoading = false
    const { user, onSave } = renderModal({ gasto: combustible })

    expect(screen.getByLabelText('Km del tablero')).toHaveValue('184.230')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, litros: 38.5, km_tablero: 184230 })
  })

  it('vaciar el campo manda el payload sin km', async () => {
    kmDelGasto.data = 184230
    kmDelGasto.isLoading = false
    const { user, onSave } = renderModal({ gasto: combustible })
    await user.clear(screen.getByLabelText('Km del tablero'))
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, km_tablero: null })
  })

  it('mientras la lectura carga no deja guardar', () => {
    kmDelGasto.data = null
    kmDelGasto.isLoading = true
    renderModal({ gasto: combustible })

    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
    kmDelGasto.isLoading = false
  })

  it('un gasto sin lectura de km no inventa uno', async () => {
    kmDelGasto.data = null
    kmDelGasto.isLoading = false
    const { user, onSave } = renderModal({ gasto: combustible })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ km_tablero: null })
  })
})

describe('ModalGasto — revisión del front', () => {
  const base = {
    id: 41, sucursal_id: 1, compartido: true, fecha: '2026-10-15', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null, anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    rubro: { id: 3, nombre: 'Librería', grupo: 'administracion' as const }, vehiculo: null,
  }
  const AMBAS = [TUCUMAN, TACO_POZO]

  it('1. editar un compartido de la sucursal 1 parado en la 2 manda sucursal_id 1, sin lista', async () => {
    const { user, onSave } = renderModal({
      gasto: base, sucursalActual: TACO_POZO, sucursalesUsuario: AMBAS,
    })

    expect(screen.queryByLabelText(/^Sucursal/)).not.toBeInTheDocument()
    expect(screen.getAllByText('Tucumán').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, sucursal_id: 1, compartido: true })
  })

  it('1. en el alta, la sucursal actual sigue valiendo para el compartido', async () => {
    const { user, onSave } = renderModal({ sucursalActual: TACO_POZO, sucursalesUsuario: AMBAS })
    poner(/Monto total/, '8500')
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Sucursal/), 'Compartido')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ sucursal_id: 2, compartido: true })
  })

  async function guardarCombustibleConKm(km: string) {
    const ctx = renderModal()
    await elegirRubro(ctx.user, 'Combustible')
    poner(/Monto total/, '50000')
    await ctx.user.click(screen.getByRole('button', { name: '+ litros y km del tablero' }))
    poner('Km del tablero', km)
    await ctx.user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    return ctx
  }

  it('2. 184.230 manda 184230', async () => {
    const { onSave } = await guardarCombustibleConKm('184.230')
    expect(onSave.mock.calls[0][0]).toMatchObject({ km_tablero: 184230 })
  })

  it('2. 150.000 manda 150000, no 150', async () => {
    const { onSave } = await guardarCombustibleConKm('150.000')
    expect(onSave.mock.calls[0][0]).toMatchObject({ km_tablero: 150000 })
  })

  it('2. los km con coma no se mandan', async () => {
    const { onSave } = await guardarCombustibleConKm('150000,5')
    expect(onSave).not.toHaveBeenCalled()
    // B20: el campo lo dice con el mismo lector que el rojo, y el registro frena el guardado.
    expect(screen.getByText(/Van sin coma: para mil escribí 1000/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
  })

  // H1 de la segunda lente: «185.000» TIPEADO (la tecla del punto) se ve «185,000», en rojo, y no se
  // guarda. Antes el lector propio (`replace(/\./g, '')`) lo leía 185.
  it('2. los km tipeados con el punto de miles no se mandan', async () => {
    const ctx = renderModal()
    await elegirRubro(ctx.user, 'Combustible')
    poner(/Monto total/, '50000')
    await ctx.user.click(screen.getByRole('button', { name: '+ litros y km del tablero' }))
    await ctx.user.type(screen.getByLabelText('Km del tablero'), '185.000')
    expect(screen.getByLabelText('Km del tablero')).toHaveValue('185,000')
    expect(screen.getByLabelText('Km del tablero')).toHaveAttribute('aria-invalid', 'true')
    await ctx.user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(ctx.onSave).not.toHaveBeenCalled()
  })

  it('3. si falla la lectura del km no deja guardar y avisa', () => {
    kmDelGasto.isError = true
    const comb = {
      ...base, rubro_id: 1, compartido: false, vehiculo_id: 7, litros: 38.5,
      rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const },
      vehiculo: { id: 7, patente: 'AC456EF', descripcion: 'Partner' },
    }
    const { onSave } = renderModal({ gasto: comb })

    expect(screen.getByText('No se pudo leer el km del tablero. Cerrá y volvé a abrir el gasto.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('4. al elegir otra sucursal el vehículo se limpia y el buscador queda deshabilitado con el aviso', async () => {
    const { user, onSave } = renderModal({ sucursalesUsuario: AMBAS })
    await elegirRubro(user, 'Combustible')
    await user.click(screen.getByLabelText(/Vehículo/))
    await user.click(screen.getByRole('option', { name: /AC456EF/ }))
    expect(screen.getByLabelText(/Vehículo/)).toHaveValue('AC456EF · Partner')

    await user.selectOptions(screen.getByLabelText(/^Sucursal/), 'Taco Pozo')

    expect(screen.getByLabelText(/Vehículo/)).toBeDisabled()
    expect(screen.getByLabelText(/Vehículo/)).toHaveValue('')
    expect(screen.getByText(
      'Los vehículos son de Tucumán. Para cargar un gasto de un vehículo de Taco Pozo, cambiá de sucursal.',
    )).toBeInTheDocument()

    poner(/Monto total/, '50000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ sucursal_id: 2, vehiculo_id: null })
  })

  it('4. editar un gasto de otra sucursal conserva su vehículo y no deja cambiarlo', async () => {
    const comb = {
      ...base, rubro_id: 1, compartido: false, sucursal_id: 2, vehiculo_id: 9,
      rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const },
      vehiculo: { id: 9, patente: 'ZZ999ZZ', descripcion: 'Camión' },
    }
    const { user, onSave } = renderModal({ gasto: comb, sucursalesUsuario: AMBAS })

    expect(screen.getByLabelText(/Vehículo/)).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ sucursal_id: 2, vehiculo_id: 9 })
  })

  it('5. un vehículo dado de baja se sigue viendo elegido al editar', () => {
    const comb = {
      ...base, rubro_id: 1, compartido: false, vehiculo_id: 9,
      rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const },
      vehiculo: { id: 9, patente: 'ZZ999ZZ', descripcion: 'Camión viejo' },
    }
    renderModal({ gasto: comb })

    expect(screen.getByLabelText(/Vehículo/)).toHaveValue('ZZ999ZZ · Camión viejo')
  })

  it('6. el número de comprobante no viaja si el tipo elegido no tiene el campo', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura B')
    await user.click(screen.getByRole('button', { name: '+ número de comprobante' }))
    fireEvent.change(screen.getByLabelText('Número de comprobante'), { target: { value: '0001-00001234' } })

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ comprobante: 'factura_b', comprobante_numero: '0001-00001234' })

    // Se arrepiente y elige Ticket: el campo desaparece y el número que quedó escrito no viaja.
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Ticket')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[1][0]).toMatchObject({ comprobante: 'ticket', comprobante_numero: null })
  })
})

describe('ModalGasto — compartir al editar y vehículo oculto por RLS', () => {
  const ajeno = {
    id: 50, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    observacion: null, creado_por: 'u-otro', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null, anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    rubro: { id: 3, nombre: 'Librería', grupo: 'administracion' as const }, vehiculo: null,
  }

  it('8. un gasto que cargó otro no se puede pasar a compartido', () => {
    renderModal({ gasto: ajeno, usuarioId: 'u-yo' })
    expect(screen.queryByRole('checkbox', { name: /compartido/i })).not.toBeInTheDocument()
  })

  it('8. sí si lo cargó el usuario', () => {
    renderModal({ gasto: { ...ajeno, creado_por: 'u-yo' }, usuarioId: 'u-yo' })
    expect(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' })).toBeInTheDocument()
  })

  it('8. ya compartido: se puede desmarcar aunque lo haya cargado otro', () => {
    renderModal({ gasto: { ...ajeno, compartido: true }, usuarioId: 'u-yo' })
    expect(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' })).toBeChecked()
  })

  it('8. con todas las sucursales se puede pasar a compartido un gasto ajeno', () => {
    renderModal({
      gasto: ajeno, usuarioId: 'u-yo', tieneTodasLasSucursales: true, sucursalesUsuario: [TUCUMAN, TACO_POZO],
    })
    expect(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' })).toBeInTheDocument()
  })

  it('9. si el embed del vehículo llega vacío por RLS, muestra el vehículo de la sucursal y conserva el id', async () => {
    const comb = {
      ...ajeno, rubro_id: 1, compartido: true, sucursal_id: 1, vehiculo_id: 9, vehiculo: null,
      rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const },
    }
    const { user, onSave } = renderModal({ gasto: comb, sucursalActual: TACO_POZO, sucursalesUsuario: [TUCUMAN, TACO_POZO] })

    expect(screen.getByLabelText(/Vehículo/)).toHaveValue('Vehículo de Tucumán')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ sucursal_id: 1, vehiculo_id: 9 })
  })
})

describe('ModalGasto — Escape', () => {
  it('con el buscador abierto cierra la lista y no el modal', async () => {
    const { user, onClose } = renderModal()
    await user.click(screen.getByLabelText(/^Rubro/))
    expect(screen.getByRole('listbox')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // Sin lista abierta, Escape cierra como siempre.
    screen.getByLabelText(/Monto total/).focus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('modalGastoSchema', () => {
  const base = {
    fecha: '2026-10-28', rubro_id: 3, monto_total: 8500, comprobante: 'ticket', comprobante_numero: null,
    alicuota_iva: null, iva: 0, percepcion_iva: 0, percepcion_iibb: 0, otros_impuestos: 0, sucursal_id: 1,
    compartido: false, vehiculo_id: null, litros: null, km_tablero: null, mes_imputado: '2026-10-01',
    repartir_meses: 1, origen_pago: 'oficina', observacion: null,
  }
  const mensajes = (datos: unknown): string[] => {
    const r = modalGastoSchema.safeParse(datos)
    return r.success ? [] : r.error.issues.map(i => i.message)
  }

  it('acepta un gasto mínimo y ids que llegan como string', () => {
    expect(modalGastoSchema.safeParse(base).success).toBe(true)
    expect(modalGastoSchema.safeParse({ ...base, rubro_id: '3', sucursal_id: '1' }).success).toBe(true)
  })

  it('un monto de 0 da el mensaje de monto', () => {
    expect(mensajes({ ...base, monto_total: 0 })).toContain('El monto tiene que ser mayor a cero')
  })

  it('una factura A con neto no positivo da el mensaje del desglose', () => {
    expect(mensajes({ ...base, comprobante: 'factura_a', alicuota_iva: 21, iva: 8500 }))
      .toContain('Con factura A o M el neto tiene que ser mayor a cero')
  })

  it('el reparto va de 1 a 120 meses y el mes es el primero del mes', () => {
    expect(modalGastoSchema.safeParse({ ...base, repartir_meses: 121 }).success).toBe(false)
    expect(modalGastoSchema.safeParse({ ...base, repartir_meses: 0 }).success).toBe(false)
    expect(modalGastoSchema.safeParse({ ...base, mes_imputado: '2026-10-15' }).success).toBe(false)
  })

  it('una rendición pide transportista y día', () => {
    expect(mensajes({ ...base, origen_pago: 'rendicion' }))
      .toContain('Elegí de qué rendición salió la plata: el transportista y el día')
    expect(mensajes({ ...base, origen_pago: 'rendicion', rendicion_transportista_id: 'tr-1', rendicion_fecha: null }))
      .toContain('Elegí de qué rendición salió la plata: el transportista y el día')
    expect(modalGastoSchema.safeParse({
      ...base, origen_pago: 'rendicion', rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-10-28',
    }).success).toBe(true)
  })

  it('el pago de un empleado pide qué empleado', () => {
    expect(mensajes({ ...base, origen_pago: 'empleado' })).toContain('Elegí qué empleado pagó el gasto')
    expect(mensajes({ ...base, origen_pago: 'empleado', empleado_id: null })).toContain('Elegí qué empleado pagó el gasto')
    expect(modalGastoSchema.safeParse({ ...base, origen_pago: 'empleado', empleado_id: 4 }).success).toBe(true)
    expect(modalGastoSchema.safeParse({ ...base, origen_pago: 'empleado', empleado_id: '4' }).success).toBe(true)
  })
})

describe('ModalGasto — con qué plata se pagó', () => {
  const TRANSPORTISTAS = [
    { id: 'tr-1', nombre: 'Tito Transportista' },
    { id: 'tr-2', nombre: 'Martín Sosa' },
  ]
  const guardar = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
  const cargarLibreria = async (user: ReturnType<typeof userEvent.setup>) => {
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
  }
  const delGasto = (extra: Record<string, unknown>) => ({
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-28', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'rendicion' as const,
    rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-10-27', empleado_id: null,
    observacion: null, creado_por: 'u-1', anulado_at: null, created_at: '2026-10-28T10:00:00Z',
    ...extra,
  })

  it('la plata arranca en la oficina', async () => {
    const { user, onSave } = renderModal({ transportistas: TRANSPORTISTAS })
    expect(screen.getByText(/Con qué plata se pagó/)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Con qué plata/)).toHaveValue('oficina')
    await cargarLibreria(user)
    await guardar(user)

    expect(onSave.mock.calls[0][0]).toMatchObject({
      origen_pago: 'oficina', rendicion_transportista_id: null, rendicion_fecha: null,
    })
  })

  it('una rendición pide transportista y día', async () => {
    const { user, onSave } = renderModal({ transportistas: TRANSPORTISTAS })
    await cargarLibreria(user)
    poner(/^Fecha/, '2026-10-28')
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Una rendición')
    await guardar(user)

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Elegí de qué rendición salió la plata: el transportista y el día')).toBeInTheDocument()

    await user.click(screen.getByPlaceholderText('Transportista'))
    await user.click(screen.getByRole('option', { name: 'Tito Transportista' }))
    await guardar(user)

    expect(onSave.mock.calls[0][0]).toMatchObject({
      origen_pago: 'rendicion', rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-10-28',
    })
  })

  // GTO-1 (#1562): desde Gastos el día de la rendición sigue a la fecha, así que eximirlo del piso
  // dejaba pasar cualquier año. El front exime sólo el día de la rendición que se está cerrando.
  it('una fecha de hace años con «Una rendición» desde Gastos no guarda: tiene piso', async () => {
    const { user, onSave } = renderModal({ transportistas: TRANSPORTISTAS })
    await cargarLibreria(user)
    poner(/^Fecha/, '2016-11-12')
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Una rendición')
    await user.click(screen.getByPlaceholderText('Transportista'))
    await user.click(screen.getByRole('option', { name: 'Tito Transportista' }))
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue('2016-11-12')
    // Sin la validación nativa de `min`: lo que se prueba es la regla del modal.
    fireEvent.submit(screen.getByRole('button', { name: 'Guardar gasto' }).closest('form') as HTMLFormElement)

    expect(onSave).not.toHaveBeenCalled()
    expect(await screen.findByText(/^La fecha del gasto no puede ser anterior al .* \(hasta 60 días antes de hoy\)$/))
      .toBeInTheDocument()
  })

  it('el día sigue a la fecha hasta que se lo cambia a mano', async () => {
    const { user } = renderModal({ transportistas: TRANSPORTISTAS })
    poner(/^Fecha/, '2026-10-28')
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Una rendición')
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue('2026-10-28')

    poner(/^Fecha/, '2026-10-27')
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue('2026-10-27')

    poner('Día de la rendición', '2026-10-20')
    poner(/^Fecha/, '2026-10-25')
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue('2026-10-20')
  })

  it('sin transportistas no hay bloque de plata', () => {
    renderModal()
    expect(screen.queryByText(/Con qué plata se pagó/)).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Una rendición' })).not.toBeInTheDocument()
  })

  it('editar un gasto de rendición desde Gastos arranca en "Una rendición" con su transportista', async () => {
    const { user, onSave } = renderModal({ gasto: delGasto({}), transportistas: TRANSPORTISTAS })

    expect(screen.getByLabelText(/^Con qué plata/)).toHaveValue('rendicion')
    expect(screen.getByPlaceholderText('Transportista')).toHaveValue('Tito Transportista')
    expect(screen.getByLabelText('Día de la rendición')).toHaveValue('2026-10-27')
    await guardar(user)
    expect(onSave.mock.calls[0][0]).toMatchObject({
      id: 41, origen_pago: 'rendicion', rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-10-27',
    })
  })

  it('un transportista que no está en la lista se muestra como "Otro usuario"', () => {
    renderModal({ gasto: delGasto({ rendicion_transportista_id: 'tr-baja' }), transportistas: TRANSPORTISTAS })
    expect(screen.getByPlaceholderText('Transportista')).toHaveValue('Otro usuario')
  })
})

describe('ModalGasto — abierto desde el cierre de una rendición', () => {
  const CIERRE = { transportistaId: 'tr-2', transportistaNombre: 'Martín Sosa', fecha: '2026-10-28' }
  const TRANSPORTISTAS = [{ id: 'tr-2', nombre: 'Martín Sosa' }]

  it('el aviso de cuándo se guarda se puede cambiar (Resolver), y por defecto es el del cierre', () => {
    renderModal({ desdeCierre: CIERRE, transportistas: TRANSPORTISTAS, avisoDeGuardado: 'Se guarda cuando marques la rendición como resuelta.' })

    expect(screen.getByText('Se guarda cuando marques la rendición como resuelta.')).toBeInTheDocument()
    expect(screen.queryByText('Se guarda cuando confirmes el cierre.')).not.toBeInTheDocument()
  })

  it('la plata es fija: sin el bloque, con la línea de la rendición y el botón de agregar', async () => {
    const { user, onSave } = renderModal({ desdeCierre: CIERRE, transportistas: TRANSPORTISTAS })

    expect(screen.queryByText(/Con qué plata se pagó/)).not.toBeInTheDocument()
    const linea = screen.getByText((_, el) =>
      el?.tagName === 'P' && Boolean(el.textContent?.includes('Con la plata de la rendición de Martín Sosa del 28/10')))
    expect(linea).toHaveTextContent('Se descuenta del efectivo que entrega.')
    expect(screen.getByText('Se guarda cuando confirmes el cierre.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Fecha/)).toHaveValue('2026-10-28')

    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Agregar a la rendición' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({
      fecha: '2026-10-28', origen_pago: 'rendicion', rendicion_transportista_id: 'tr-2', rendicion_fecha: '2026-10-28',
    })
  })

  // GTO-1 (#1562): la rendición que se cierra existe, y su día no se tipea: no tiene piso.
  it('el día de una rendición vieja que se cierra no tiene piso', async () => {
    const viejo = { ...CIERRE, fecha: '2016-11-12' }
    const { user, onSave } = renderModal({ desdeCierre: viejo, transportistas: TRANSPORTISTAS })
    expect(screen.getByLabelText(/^Fecha/)).toHaveValue('2016-11-12')

    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Agregar a la rendición' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({
      fecha: '2016-11-12', origen_pago: 'rendicion', rendicion_transportista_id: 'tr-2', rendicion_fecha: '2016-11-12',
    })
  })

  it('con borrador: precarga el monto, el rubro y los km sin pedir la lectura al server', async () => {
    const borrador: GuardarGastoPayload = {
      id: 7, fecha: '2026-10-28', rubro_id: 1, monto_total: 50000, comprobante: 'ticket', sucursal_id: 1,
      compartido: false, vehiculo_id: 7, litros: 38.5, km_tablero: 184230, mes_imputado: '2026-10-01',
      repartir_meses: 1, origen_pago: 'rendicion', rendicion_transportista_id: 'tr-2', rendicion_fecha: '2026-10-28',
      observacion: null,
    }
    const gasto = {
      id: 7, sucursal_id: 1, compartido: false, fecha: '2026-10-28', rubro_id: 1, monto_total: 50000,
      comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
      percepcion_iibb: 0, otros_impuestos: 0, neto: 50000, costo: 50000, vehiculo_id: 7, litros: 38.5,
      mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'rendicion' as const,
      rendicion_transportista_id: 'tr-2', rendicion_fecha: '2026-10-28', empleado_id: null, observacion: null, creado_por: 'u-1',
      anulado_at: null, created_at: '2026-10-28T10:00:00Z',
    }
    const { user, onSave } = renderModal({ desdeCierre: CIERRE, gasto, borrador: { ...borrador, monto_total: 52000 } })

    expect(screen.getByLabelText(/Monto total/)).toHaveValue('52.000')
    expect(screen.getByLabelText(/^Rubro/)).toHaveValue('Combustible')
    expect(screen.getByLabelText('Km del tablero')).toHaveValue('184.230')
    // El hook se llama siempre, pero con null: queda deshabilitado y no va a `vehiculo_km`.
    expect(kmPedidos.every(id => id === null)).toBe(true)
    expect(screen.getByText('Editar gasto')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Aplicar cambios' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 7, km_tablero: 184230, monto_total: 52000 })
  })
})

describe('ModalGasto — un empleado pagó con su plata', () => {
  const TRANSPORTISTAS = [{ id: 'tr-1', nombre: 'Tito Transportista' }]
  const EMPLEADOS: EmpleadoParaElegir[] = [
    { id: 4, nombre: 'Martín Sosa', usuario_id: 'u-mar', vehiculo_id: null, activo: true },
    { id: 5, nombre: 'Laura Paz', usuario_id: 'u-1', vehiculo_id: null, activo: true },
    { id: 6, nombre: 'Pablo Baja', usuario_id: null, vehiculo_id: null, activo: false },
  ]
  const guardar = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
  const cargarLibreria = async (user: ReturnType<typeof userEvent.setup>) => {
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
  }
  const delGasto = (extra: Record<string, unknown>) => ({
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-28', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'empleado' as const,
    rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: 4,
    observacion: null, creado_por: 'u-1', anulado_at: null, created_at: '2026-10-28T10:00:00Z',
    ...extra,
  })

  it('Un empleado pide el empleado, y con Martín el payload lleva su id', async () => {
    const { user, onSave } = renderModal({ transportistas: TRANSPORTISTAS, empleados: EMPLEADOS, usuarioId: 'u-1' })
    await cargarLibreria(user)
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Un empleado')
    await guardar(user)

    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Elegí qué empleado pagó el gasto')).toBeInTheDocument()
    expect(screen.getByText('Queda a su favor en su cuenta y se le devuelve con el sueldo.')).toBeInTheDocument()

    await user.click(screen.getByPlaceholderText('Empleado'))
    await user.click(screen.getByRole('option', { name: 'Martín Sosa' }))
    await guardar(user)

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toMatchObject({
      origen_pago: 'empleado', empleado_id: 4, rendicion_transportista_id: null, rendicion_fecha: null,
    })
  })

  it('con transportistas y empleados la lista ofrece las tres, y el empleado no pide transportista ni día', async () => {
    const { user } = renderModal({ transportistas: TRANSPORTISTAS, empleados: EMPLEADOS })
    expect(within(screen.getByLabelText(/^Con qué plata/)).getAllByRole('option')).toHaveLength(3)
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Un empleado')

    expect(screen.queryByPlaceholderText('Transportista')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Día de la rendición')).not.toBeInTheDocument()
  })

  it('no se ofrece el empleado propio ni los dados de baja', async () => {
    const { user } = renderModal({ transportistas: TRANSPORTISTAS, empleados: EMPLEADOS, usuarioId: 'u-1' })
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'Un empleado')
    await user.click(screen.getByPlaceholderText('Empleado'))

    expect(screen.getByRole('option', { name: 'Martín Sosa' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Laura Paz' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Pablo Baja' })).not.toBeInTheDocument()
  })

  it('al editar, el empleado actual se ve aunque esté de baja, y se conserva', async () => {
    const { user, onSave } = renderModal({
      gasto: delGasto({ empleado_id: 6 }), transportistas: TRANSPORTISTAS, empleados: EMPLEADOS, usuarioId: 'u-1',
    })

    expect(screen.getByLabelText(/^Con qué plata/)).toHaveValue('empleado')
    expect(screen.getByPlaceholderText('Empleado')).toHaveValue('Pablo Baja')
    await guardar(user)
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, origen_pago: 'empleado', empleado_id: 6 })
  })

  it('un empleado que no está en la lista se muestra como "Otro empleado"', () => {
    renderModal({ gasto: delGasto({ empleado_id: 99 }), transportistas: TRANSPORTISTAS, empleados: EMPLEADOS })
    expect(screen.getByPlaceholderText('Empleado')).toHaveValue('Otro empleado')
  })

  it('volver a la oficina manda empleado_id null', async () => {
    const { user, onSave } = renderModal({
      gasto: delGasto({}), transportistas: TRANSPORTISTAS, empleados: EMPLEADOS,
    })
    await user.selectOptions(screen.getByLabelText(/^Con qué plata/), 'La oficina')
    await guardar(user)

    expect(onSave.mock.calls[0][0]).toMatchObject({
      origen_pago: 'oficina', empleado_id: null, rendicion_transportista_id: null, rendicion_fecha: null,
    })
  })

  it('sin `empleados` no está "Un empleado"', () => {
    renderModal({ transportistas: TRANSPORTISTAS })
    expect(screen.queryByRole('option', { name: 'Un empleado' })).not.toBeInTheDocument()
  })

  it('desde el cierre tampoco está, aunque lleguen los empleados', () => {
    renderModal({
      desdeCierre: { transportistaId: 'tr-1', transportistaNombre: 'Tito Transportista', fecha: '2026-10-28' },
      transportistas: TRANSPORTISTAS,
      empleados: EMPLEADOS,
    })
    expect(screen.queryByRole('option', { name: 'Un empleado' })).not.toBeInTheDocument()
  })
})

describe('ModalGasto — GAS-1: litros y km al editar', () => {
  const delGasto = (extra: Record<string, unknown>) => ({
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 1, monto_total: 50000,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 50000, costo: 50000, vehiculo_id: 7, litros: 38.5,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null,
    observacion: null, creado_por: 'u-1', anulado_at: null, created_at: '2026-10-15T10:00:00Z',
    rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const, pide_litros_km: true },
    vehiculo: { id: 7, patente: 'AC456EF', descripcion: 'Partner' },
    ...extra,
  })
  // El rubro dado de baja no viene en la lista de activos: sólo en el embed del gasto.
  const SIN_COMBUSTIBLE = RUBROS.filter(r => r.id !== 1)

  it('editar una carga de un rubro dado de baja que pide litros manda sus litros y su km_tablero', async () => {
    kmDelGasto.data = 184230
    const { user, onSave } = renderModal({ gasto: delGasto({}), rubros: SIN_COMBUSTIBLE })

    expect(screen.getByLabelText('Litros')).toHaveValue('38,50')
    expect(screen.getByLabelText('Km del tablero')).toHaveValue('184.230')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, litros: 38.5, km_tablero: 184230 })
  })

  // "Editar cierre": el gasto viene de `obtener_gastos_rendiciones`, cuyo rubro no trae el flag.
  const SIN_FLAG = { id: 1, nombre: 'Combustible', grupo: 'vehiculos' as const }

  it('un rubro que no dice si pide litros manda los litros y el km guardados: nada se borra', async () => {
    kmDelGasto.data = 184230
    const { user, onSave } = renderModal({ gasto: delGasto({ rubro: SIN_FLAG }), rubros: SIN_COMBUSTIBLE })

    // Lo guardado sigue a la vista, no se esconde por no saber.
    expect(screen.getByLabelText('Litros')).toHaveValue('38,50')
    expect(screen.getByLabelText('Km del tablero')).toHaveValue('184.230')
    poner(/Monto total/, '60000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    // `_guardar_gasto` lee la clave ausente como NULL y borra la lectura: viajan los valores actuales.
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, rubro_id: 1, monto_total: 60000, litros: 38.5, km_tablero: 184230 })
  })

  it('"Editar cierre": el borrador que trae litros y km los conserva al editar sólo el monto', async () => {
    const original = delGasto({ rubro: SIN_FLAG, origen_pago: 'rendicion' as const, rendicion_transportista_id: 't-1', rendicion_fecha: '2026-10-15' })
    const borrador = payloadDeGasto({ ...original, km_tablero: 184230 })
    const { user, onSave } = renderModal({
      gasto: original, borrador, rubros: SIN_COMBUSTIBLE,
      desdeCierre: { transportistaId: 't-1', transportistaNombre: 'Luis', fecha: '2026-10-15' },
    })

    expect(screen.getByLabelText('Litros')).toHaveValue('38,50')
    expect(screen.getByLabelText('Km del tablero')).toHaveValue('184.230')
    poner(/Monto total/, '70000')
    await user.click(screen.getByRole('button', { name: 'Aplicar cambios' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, monto_total: 70000, litros: 38.5, km_tablero: 184230 })
  })

  it('un rubro sin flag cuyo gasto tiene litros pero no es de vehículos también los conserva', async () => {
    kmDelGasto.data = null
    const raro = delGasto({
      rubro_id: 3, vehiculo_id: null, vehiculo: null, litros: 20,
      rubro: { id: 3, nombre: 'Librería', grupo: 'administracion' as const },
    })
    const { user, onSave } = renderModal({ gasto: raro, rubros: RUBROS.filter(r => r.id !== 3) })
    poner(/Monto total/, '60000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, litros: 20, km_tablero: null })
  })

  it('un rubro sin flag y un gasto sin litros ni km (nada que borrar) no manda esas claves', async () => {
    kmDelGasto.data = null
    const { user, onSave } = renderModal({ gasto: delGasto({ rubro: SIN_FLAG, litros: null }), rubros: SIN_COMBUSTIBLE })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    const payload = onSave.mock.calls[0][0]
    expect(payload).not.toHaveProperty('litros')
    expect(payload).not.toHaveProperty('km_tablero')
  })

  it('un rubro sin flag sí manda los litros si el usuario los corrige', async () => {
    kmDelGasto.data = 184230
    const { user, onSave } = renderModal({ gasto: delGasto({ rubro: SIN_FLAG }), rubros: SIN_COMBUSTIBLE })
    await user.clear(screen.getByLabelText('Litros'))
    await user.type(screen.getByLabelText('Litros'), '40')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, litros: 40, km_tablero: 184230 })
  })

  it('un rubro que no los pide no manda esas claves', async () => {
    const libreria = delGasto({
      rubro_id: 3, vehiculo_id: null, vehiculo: null, litros: null,
      rubro: { id: 3, nombre: 'Librería', grupo: 'administracion' as const, pide_litros_km: false },
    })
    const { user, onSave } = renderModal({ gasto: libreria, rubros: RUBROS.filter(r => r.id !== 3) })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    const payload = onSave.mock.calls[0][0]
    expect(payload).toMatchObject({ id: 41, rubro_id: 3 })
    expect(payload).not.toHaveProperty('litros')
    expect(payload).not.toHaveProperty('km_tablero')
  })

  it('cambiar de Combustible a un rubro que no los pide borra litros y km de forma explícita', async () => {
    kmDelGasto.data = 10000
    const { user, onSave } = renderModal({ gasto: delGasto({ litros: 40 }) })
    await elegirRubro(user, 'Librería')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 41, rubro_id: 3, litros: null, km_tablero: null })
  })

  it('cambiar de rubro con litros pero sin lectura de km también borra los dos', async () => {
    kmDelGasto.data = null
    const { user, onSave } = renderModal({ gasto: delGasto({ litros: 40 }) })
    await elegirRubro(user, 'Librería')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ litros: null, km_tablero: null })
  })

  it('una edición que nunca tuvo litros ni km no manda esas claves aunque cambie de rubro', async () => {
    kmDelGasto.data = null
    const { user, onSave } = renderModal({ gasto: delGasto({ litros: null, vehiculo_id: null, vehiculo: null }) })
    await elegirRubro(user, 'Librería')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    const payload = onSave.mock.calls[0][0]
    expect(payload).not.toHaveProperty('litros')
    expect(payload).not.toHaveProperty('km_tablero')
  })

  it('un alta de un rubro que no los pide no manda esas claves', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    const payload = onSave.mock.calls[0][0]
    expect(payload).not.toHaveProperty('litros')
    expect(payload).not.toHaveProperty('km_tablero')
  })

  it('vaciar los litros y el km de un rubro que los pide manda null explícito', async () => {
    kmDelGasto.data = 184230
    const { user, onSave } = renderModal({ gasto: delGasto({}), rubros: SIN_COMBUSTIBLE })
    await user.clear(screen.getByLabelText('Litros'))
    await user.clear(screen.getByLabelText('Km del tablero'))
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ litros: null, km_tablero: null })
  })

  it('con `rubrosCargando` no deja guardar', () => {
    renderModal({ rubrosCargando: true })
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
  })

  it('sin `rubrosCargando` el botón está habilitado', () => {
    renderModal({ rubrosCargando: false })
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeEnabled()
  })
})

describe('ModalGasto — el vehículo habitual precargado', () => {
  const PARTNER = { id: 3, sucursal_id: 1, patente: 'AC456EF', descripcion: 'Partner', activo: true }

  it('con `vehiculoInicialId` y un rubro de Vehículos, el payload lleva vehiculo_id 3', async () => {
    const { user, onSave } = renderModal({ vehiculos: [PARTNER], vehiculoInicialId: 3 })
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Seguro')
    poner(/Monto total/, '50000')

    expect(screen.getByLabelText(/Vehículo/)).toHaveValue('AC456EF · Partner')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ vehiculo_id: 3 })
  })

  it('con Librería, no lleva el vehículo', async () => {
    const { user, onSave } = renderModal({ vehiculos: [PARTNER], vehiculoInicialId: 3 })
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '8500')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(screen.queryByLabelText(/Vehículo/)).not.toBeInTheDocument()
    expect(onSave.mock.calls[0][0]).toMatchObject({ vehiculo_id: null })
  })

  it('si el vehículo habitual no está en la lista, arranca sin vehículo', async () => {
    const { user, onSave } = renderModal({ vehiculoInicialId: 99 })
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Seguro')
    poner(/Monto total/, '50000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ vehiculo_id: null })
  })

  it('el borrador manda sobre el vehículo habitual', async () => {
    const borrador: GuardarGastoPayload = {
      id: 7, fecha: '2026-10-28', rubro_id: 2, monto_total: 50000, comprobante: 'ticket', sucursal_id: 1,
      compartido: false, vehiculo_id: 8, mes_imputado: '2026-10-01', repartir_meses: 1,
      origen_pago: 'oficina', observacion: null,
    }
    const { user, onSave } = renderModal({ vehiculoInicialId: 7, borrador })
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ vehiculo_id: 8 })
  })
})

describe('ModalGasto — importes tipeados con puntos de miles', () => {
  const MENSAJE = 'Escribí el monto con números, por ejemplo 280000 (se ve 280.000) o 280000,50'

  it('280.000 en el monto es doscientos ochenta mil, no 280', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '280.000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ monto_total: 280000 })
  })

  it('280.000,50 en el monto es 280000,50', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '280.000,50')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave.mock.calls[0][0]).toMatchObject({ monto_total: 280000.5 })
  })

  // B20 (decisión del dueño, 17/11): «280,000» ya no es ilegible: se guarda 280 con el aviso amarillo.
  it('un monto con tres decimales se guarda al centavo', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '280,000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ monto_total: 280 })
  })

  it('un monto que no se entiende no se guarda y dice cómo escribirlo', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '1,234,567')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave).not.toHaveBeenCalled()
    expect(await screen.findByText(MENSAJE)).toBeInTheDocument()
  })

  it('una percepción que no se entiende no se guarda', async () => {
    const { user, onSave } = renderModal()
    await elegirRubro(user, 'Librería')
    await user.selectOptions(screen.getByLabelText(/^Comprobante/), 'Factura A')
    poner(/Monto total/, '50000')
    await user.click(screen.getByRole('button', { name: '+ percepciones e impuestos' }))
    poner('Percepción de IVA', '1,2,3')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))

    expect(onSave).not.toHaveBeenCalled()
    expect(await screen.findByText(MENSAJE)).toBeInTheDocument()
  })
})

// Decisión 4 del dueño (#1603): la X, Escape y el «atrás» del teléfono preguntan «Salir sin guardar» si el
// formulario cambió respecto de como abrió; sin tocar, cierran de una.
describe('ModalGasto — salir sin guardar', () => {
  const GASTO_PARA_EDITAR = {
    id: 41, sucursal_id: 1, compartido: false, fecha: '2026-10-15', rubro_id: 3, monto_total: 8500,
    comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
    percepcion_iibb: 0, otros_impuestos: 0, neto: 8500, costo: 8500, vehiculo_id: null, litros: null,
    mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
    observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null,
    anulado_at: null, created_at: '2026-10-15T10:00:00Z', updated_at: '2026-10-15T10:00:00.123456+00:00',
  }
  const botonX = () => screen.getByRole('button', { name: /cerrar/i })

  beforeEach(async () => {
    reiniciarAtrasModales()
    window.history.replaceState(null, '', '/')
  })

  it('sin tocar nada, la X, Escape y el «atrás» cierran de una', async () => {
    const { onClose, user } = renderModal()
    await asentar()
    await user.click(botonX())
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
    await atras()
    expect(onClose).toHaveBeenCalledTimes(3)
    expect(screen.queryByText('Salir sin guardar')).not.toBeInTheDocument()
  })

  it.each([
    ['la X', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(botonX()) }],
    ['Escape', async (user: ReturnType<typeof userEvent.setup>) => { await user.keyboard('{Escape}') }],
    ['el «atrás» del teléfono', async () => { await atras() }],
  ])('con un monto tipeado, %s pregunta; «Seguir editando» conserva el monto y «Salir igual» cierra', async (_camino, accion) => {
    const { onClose, user } = renderModal()
    await asentar()
    poner(/Monto total/, '50000')
    await asentar()

    await accion(user)
    expect(await screen.findByText('Salir sin guardar')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Seguir editando' }))
    await asentar()
    expect((screen.getByLabelText(/Monto total/) as HTMLInputElement).value).not.toBe('')
    expect(onClose).not.toHaveBeenCalled()

    await accion(user)
    await user.click(await screen.findByRole('button', { name: 'Salir igual' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('una edición sin tocar no pregunta', async () => {
    const { onClose, user } = renderModal({ gasto: GASTO_PARA_EDITAR as never })
    await asentar()
    await user.click(botonX())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// #1269 (decisión del dueño, 10/12): el % de cada sucursal de un gasto compartido se fija al cargar.
describe('ModalGasto — reparto de un gasto compartido', () => {
  async function cargarCompartido(user: ReturnType<typeof userEvent.setup>) {
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '1000')
    await user.click(screen.getByRole('checkbox', { name: 'Es compartido con Taco Pozo' }))
  }

  it('el admin de una sola sucursal ve el reparto y no lo cambia: no viaja (el server lo deja en iguales)', async () => {
    const { user, onSave } = renderModal()
    await cargarCompartido(user)
    expect(screen.getByText('Reparto entre sucursales')).toBeInTheDocument()
    expect(screen.queryByLabelText('Porcentaje de Tucumán')).not.toBeInTheDocument()
    expect(screen.getByText(/Lo cambia sólo un admin de todas las sucursales/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ compartido: true })
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('reparto')
  })

  it('sin compartir no hay reparto y no viaja', async () => {
    const { user, onSave } = renderModal({ tieneTodasLasSucursales: true })
    expect(screen.queryByText('Reparto entre sucursales')).not.toBeInTheDocument()
    poner(/^Fecha/, '2026-10-28')
    await elegirRubro(user, 'Librería')
    poner(/Monto total/, '1000')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('reparto')
  })

  it('compartido: aparece 50/50 con lo que le toca a cada una, y viaja', async () => {
    const { user, onSave } = renderModal({ tieneTodasLasSucursales: true })
    await cargarCompartido(user)

    expect(screen.getByText('Reparto entre sucursales')).toBeInTheDocument()
    expect(screen.getByLabelText('Porcentaje de Tucumán')).toHaveValue('50')
    expect(screen.getByLabelText('Porcentaje de Taco Pozo')).toHaveValue('50')
    expect(screen.getAllByText(/500,00/).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Se guarda con el gasto y no cambia con las ventas.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      compartido: true,
      reparto: [{ sucursal_id: 1, porcentaje: 50 }, { sucursal_id: 2, porcentaje: 50 }],
    })
  })

  it('cambiar a 60/40 viaja en el JSON', async () => {
    const { user, onSave } = renderModal({ tieneTodasLasSucursales: true })
    await cargarCompartido(user)
    poner('Porcentaje de Tucumán', '60')
    poner('Porcentaje de Taco Pozo', '40')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      reparto: [{ sucursal_id: 1, porcentaje: 60 }, { sucursal_id: 2, porcentaje: 40 }],
    })
  })

  it('una suma de 90 queda en rojo, dice cuánto suma y no guarda', async () => {
    const { user, onSave } = renderModal({ tieneTodasLasSucursales: true })
    await cargarCompartido(user)
    poner('Porcentaje de Tucumán', '50')
    poner('Porcentaje de Taco Pozo', '40')

    expect(screen.getByText('Los porcentajes suman 90 y tienen que sumar 100')).toBeInTheDocument()
    const guardar = screen.getByRole('button', { name: 'Guardar gasto' })
    expect(guardar).toBeDisabled()
    fireEvent.submit(guardar.closest('form') as HTMLFormElement)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('un porcentaje que no se entiende queda en rojo y no guarda', async () => {
    const { user, onSave } = renderModal({ tieneTodasLasSucursales: true })
    await cargarCompartido(user)
    poner('Porcentaje de Tucumán', '5a')
    expect(screen.getByRole('button', { name: 'Guardar gasto' })).toBeDisabled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('al editar precarga el reparto guardado y manda la versión', async () => {
    const gasto = {
      id: 41, sucursal_id: 1, compartido: true, fecha: '2026-10-15', rubro_id: 3, monto_total: 1000,
      comprobante: 'ticket' as const, comprobante_numero: null, alicuota_iva: null, iva: 0, percepcion_iva: 0,
      percepcion_iibb: 0, otros_impuestos: 0, neto: 1000, costo: 1000, vehiculo_id: null, litros: null,
      mes_imputado: '2026-10-01', repartir_meses: 1, mes_fin: '2026-10-01', origen_pago: 'oficina' as const,
      observacion: null, creado_por: 'u-1', rendicion_transportista_id: null, rendicion_fecha: null, empleado_id: null,
      anulado_at: null, created_at: '2026-10-15T10:00:00Z', updated_at: '2026-10-15T10:00:00Z',
      reparto: [{ sucursal_id: 1, porcentaje: 70 }, { sucursal_id: 2, porcentaje: 30 }],
    }
    const { user, onSave } = renderModal({ gasto, tieneTodasLasSucursales: true })
    expect(screen.getByLabelText('Porcentaje de Tucumán')).toHaveValue('70')
    expect(screen.getByLabelText('Porcentaje de Taco Pozo')).toHaveValue('30')
    await user.click(screen.getByRole('button', { name: 'Guardar gasto' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({
      updated_at_esperado: '2026-10-15T10:00:00Z',
      reparto: [{ sucursal_id: 1, porcentaje: 70 }, { sucursal_id: 2, porcentaje: 30 }],
    })
  })
})
