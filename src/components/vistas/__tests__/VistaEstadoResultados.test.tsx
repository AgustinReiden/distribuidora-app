/**
 * VistaEstadoResultados: lo que se lee en la pantalla. Las reglas (qué dice el último renglón, qué
 * avisos salen) están en `utils/estadoResultados.test.ts`; acá, que se vean juntas y donde van.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import VistaEstadoResultados from '../VistaEstadoResultados'
import type { EerrGasto, EerrPeriodo, EstadoResultados } from '../../../utils/estadoResultados'

const AVISO = 'Antes de confiar en el número'

/** Vende $ 15.000 que costaron $ 10.000. Con `nuevo`, además $ 2.100 de IVA de compras y $ 2.000 de consumo interno. */
function periodo(mes: string, { gasto = 0, sueldo = 0, nuevo = true } = {}): EerrPeriodo {
  const resultado = 5000 - gasto - sueldo - (nuevo ? 4100 : 0)
  return {
    mes, desde: mes, hasta: mes,
    ingresos: { venta_bruta: 15000, notas_credito: 0, notas_credito_n: 0, venta: 15000, pedidos: 3 },
    margen_bruto: { sin_costo: 0, cmv: 10000, bonificaciones: 0, descuentos_proveedores: 0, total: 5000, categorias: [], bonif_promos: [] },
    contribucion: { mermas: 0, comisiones: 0, total: 5000, mermas_motivo: [], comisiones_por_vendedor: [] },
    envios: 0,
    ingresos_brutos: { total: 0, sucursales: [] },
    gastos: {
      total: gasto,
      grupos: gasto ? [{ grupo: 'inmueble', total: gasto, rubros: [{ rubro_id: 6, rubro: 'Alquiler', total: gasto, gastos: [] }] }] : [],
    },
    personal: { total: sueldo, empleados: [] },
    ...(nuevo ? { iva_compras: { total: 2100 }, consumo_interno: { total: 2000, pedidos: 1 } } : {}),
    resultado_sucursal: resultado,
    compartidos: { total: 0, parte: 0, items: [] },
    ganancia: resultado,
  }
}

function pantalla(actual: EerrPeriodo, anterior: EerrPeriodo, aviso: Partial<EstadoResultados['aviso']> = {}, parcial = false) {
  render(
    <MemoryRouter>
      <VistaEstadoResultados
        datos={{
          meta: { sucursal_id: 1, sucursal_nombre: 'Tucumán', sucursales: [1], mes: actual.mes, mes_anterior: anterior.mes, parcial, generado_at: '' },
          actual, anterior, aviso: { gastos: [], personal: [], ...aviso },
        }}
        cargando={false} error={null} mes={actual.mes} meses={[actual.mes]} onMes={vi.fn()}
        sucursalId={1} opcionesSucursal={[{ id: 1, nombre: 'Tucumán' }]} onSucursal={vi.fn()}
      />
    </MemoryRouter>,
  )
  return userEvent.setup()
}

const NOV = '2026-11-01'
const OCT = '2026-10-01'
const ultima = (): HTMLElement => within(screen.getByRole('table')).getAllByRole('row').slice(-1)[0]

describe('VistaEstadoResultados', () => {
  it('sin gastos ni sueldos: el último renglón lo dice, con el IVA y el consumo interno restados', () => {
    pantalla(periodo(NOV), periodo(OCT))
    expect(ultima()).toHaveTextContent('Antes de gastos y sueldos')
    expect(ultima()).toHaveTextContent(/900/)
    expect(screen.queryByText('Ganancia')).not.toBeInTheDocument()
    expect(screen.getByText('IVA de las compras (estimado)')).toBeInTheDocument()
    expect(screen.getByText('Consumo interno')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('comparado con un mes que sí los tiene, lo dice en ese mismo renglón', () => {
    pantalla(periodo(NOV), periodo(OCT, { gasto: 800, sueldo: 1200 }))
    expect(ultima()).toHaveTextContent('En octubre 2026 ya están restados los gastos y sueldos')
  })

  it('lo que falta y lo que estaba el mes anterior van en un solo cartel, lo que falta primero', () => {
    pantalla(periodo(NOV), periodo(OCT, { gasto: 800 }), {
      sin_gastos: true, empleados: { con_sueldo: 8, sin_liquidar: 8 },
      gastos: [{ rubro_id: 6, rubro: 'Alquiler', grupo: 'inmueble', compartido: false, sucursal_id: 1, sucursal: 'Tucumán', monto_anterior: 800, gastos_anteriores: [1] }],
    })
    const items = within(screen.getByRole('region', { name: AVISO })).getAllByRole('listitem').map(li => li.textContent)
    expect(items).toHaveLength(3)
    expect(items[0]).toMatch(/^Ningún gasto cargado/)
    expect(items[1]).toMatch(/^8 empleados con sueldo sin liquidar/)
    expect(items[2]).toMatch(/^Alquiler/)
  })

  it('en la Red, el cartel dice a qué sucursal no se le cargó nada', () => {
    const red = (mes: string): EerrPeriodo => {
      const p = periodo(mes, { gasto: 800, sueldo: 1200 })
      p.gastos.grupos[0].rubros[0].gastos = [{ gasto_id: 1, sucursal_id: 1, monto: 800 } as EerrGasto]
      p.personal.empleados = [{ empleado_id: 1, empleado: 'Ana', puesto: null, sucursal_id: 1, monto: 1200 }]
      p.ingresos_brutos.sucursales = [[1, 'Tucumán'], [2, 'Taco Pozo']].map(([id, nombre]) => (
        { sucursal_id: Number(id), sucursal: String(nombre), alicuota: 0, base: 7500, pago_real_cargado: false, monto: 0 }))
      return p
    }
    pantalla(red(NOV), red(OCT), {
      sin_gastos: false, empleados: { con_sueldo: 8, sin_liquidar: 0 },
      sucursales: [{ sucursal_id: 2, sucursal: 'Taco Pozo', sin_gastos: true, sin_sueldos: true }],
    })
    const items = within(screen.getByRole('region', { name: AVISO })).getAllByRole('listitem').map(li => li.textContent)
    expect(items).toEqual(['Taco Pozo: ningún gasto cargado en noviembre 2026.', 'Taco Pozo: no hay empleados cargados con sueldo en noviembre 2026.'])
    expect(ultima()).toHaveTextContent('Antes de gastos y sueldosFaltan los gastos y los sueldos de Taco Pozo.')
    expect(screen.queryByText('Ganancia')).not.toBeInTheDocument()
  })

  it('en el mes en curso los sueldos van en la línea de arriba, sin cartel', () => {
    pantalla(periodo(NOV, { gasto: 800 }), periodo(OCT, { gasto: 800 }),
      { sin_gastos: false, empleados: { con_sueldo: 8, sin_liquidar: 8 } }, true)
    expect(screen.getByText(/está en curso/)).toHaveTextContent('Los sueldos de noviembre entran cuando los liquides')
    expect(screen.queryByRole('region', { name: AVISO })).not.toBeInTheDocument()
  })

  it('avisa que los meses anteriores cambiaron, y al abrir un gasto dice que va con el IVA', async () => {
    const user = pantalla(periodo(NOV, { gasto: 800, sueldo: 100 }), periodo(OCT, { gasto: 800, sueldo: 100 }))
    expect(screen.getByText(/los números de los meses anteriores también cambiaron/)).toHaveTextContent('Si corregís una compra, cambia el IVA')
    await user.click(screen.getByRole('button', { name: 'Inmueble' }))
    expect(screen.getByText(/van con su IVA y sin las percepciones/)).toBeInTheDocument()
  })

  it('con el server de antes cierra igual y no habla del IVA ni de lo que no sabe', async () => {
    const viejo = { nuevo: false, gasto: 800, sueldo: 100 }
    const user = pantalla(periodo(NOV, viejo), periodo(OCT, viejo))
    expect(ultima()).toHaveTextContent('Ganancia')
    await user.click(screen.getByRole('button', { name: 'Inmueble' }))
    expect(document.body).not.toHaveTextContent(/IVA|consumo interno|meses anteriores/i)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: AVISO })).not.toBeInTheDocument()
  })

  it('en el desglose, el comprobante y el puesto se leen con su rótulo, no con el código de la base', async () => {
    const actual = periodo(NOV, { gasto: 800, sueldo: 100 })
    const linea = { sucursal_id: 1, fecha: NOV, mes_imputado: NOV, vehiculo: null, cuota: 1, cuotas: 1 }
    actual.gastos.grupos[0].rubros[0].gastos = [
      { ...linea, gasto_id: 1, observacion: 'Local', comprobante: 'factura_a', comprobante_numero: '0001-2', monto: 500 },
      { ...linea, gasto_id: 2, observacion: 'Depósito chico', comprobante: 'nota_nueva', comprobante_numero: null, monto: 300 },
    ]
    actual.personal.empleados = [
      { empleado_id: 1, empleado: 'Ana', puesto: 'ayudante', sucursal_id: 1, monto: 60 },
      { empleado_id: 2, empleado: 'Beto', puesto: 'puesto_nuevo', sucursal_id: 1, monto: 40 },
    ]
    const compartido = {
      rubro_id: null, fecha: null, cuota: null, cuotas: null, monto: 100, parte: 50, reparto: [],
    }
    actual.compartidos = {
      total: 200, parte: 100,
      items: [
        { ...compartido, tipo: 'sueldo', ref_id: 3, grupo: 'personal', concepto: 'Caro', detalle: 'administracion' },
        // El detalle de un gasto es texto libre: aunque coincida con un código de puesto, queda como se escribió.
        { ...compartido, tipo: 'gasto', ref_id: 4, grupo: 'otros', concepto: 'Contador', detalle: 'deposito' },
      ],
    }
    const user = pantalla(actual, periodo(OCT))

    await user.click(screen.getByRole('button', { name: 'Inmueble' }))
    expect(screen.getAllByRole('cell', { name: 'Factura A 0001-2' })).toHaveLength(1)
    expect(screen.getByRole('cell', { name: 'nota_nueva' })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('factura_a')

    await user.click(screen.getByRole('button', { name: 'Personal (sueldos)' }))
    expect(screen.getByRole('cell', { name: 'Ayudante' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'puesto_nuevo' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Gastos compartidos (su parte)' }))
    expect(screen.getByRole('cell', { name: /^Caro · Administración/ })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: /^Contador · deposito/ })).toBeInTheDocument()
  })

  it('en el desglose, el motivo de una merma se lee con su rótulo', async () => {
    const actual = periodo(NOV)
    actual.contribucion.mermas = 100
    actual.contribucion.mermas_motivo = [{ motivo: 'error_inventario', unidades: 2, costo: 100, clasificacion: 'merma' }]
    const user = pantalla(actual, periodo(OCT))
    await user.click(screen.getByRole('button', { name: 'Mermas' }))
    expect(screen.getByRole('cell', { name: 'Error inventario' })).toBeInTheDocument()
  })
})

// Decisión del dueño (29/12): el aguinaldo y los premios van en renglón propio, no sumados al sueldo.
describe('VistaEstadoResultados · aguinaldo y premios', () => {
  it('el renglón se abre y dice de quién es cada uno', async () => {
    const actual = periodo(NOV, { gasto: 800, sueldo: 1000 })
    Object.assign(actual, {
      aguinaldo_premios: {
        total: 600,
        empleados: [{ empleado_id: 1, empleado: 'Ana', puesto: 'ayudante', sucursal_id: 1, aguinaldo: 500, premio: 100, monto: 600 }],
      },
      resultado_sucursal: actual.resultado_sucursal - 600,
      ganancia: actual.ganancia - 600,
    })
    const user = pantalla(actual, periodo(OCT, { gasto: 800, sueldo: 1000 }))
    // Antes de abrir: abierto hay dos tablas, y `ultima` busca la única.
    expect(ultima()).toHaveTextContent('Ganancia')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Aguinaldo y premios' }))
    const fila = screen.getByRole('row', { name: /^Ana/ })
    expect(fila).toHaveTextContent(/500/)
    expect(fila).toHaveTextContent(/100/)
    expect(screen.getByRole('columnheader', { name: 'Aguinaldo' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Premio' })).toBeInTheDocument()
  })
})
