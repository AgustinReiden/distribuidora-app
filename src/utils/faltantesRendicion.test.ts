import { describe, expect, it } from 'vitest'
import {
  ETIQUETA_CAUSAL,
  MENSAJE_SIN_EMPLEADOS,
  MENSAJE_SUPERA,
  empleadoSugerido,
  empleadosParaFaltante,
  gastosDeResolucion,
  motivoRepartoInexacto,
  quedaAEntregar,
  textoFaltante,
  totalImputado,
} from './faltantesRendicion'
import { formatPrecio } from './formatters'
import type { FaltanteDeRendicion } from '../types/gastos'
import type { EmpleadoParaElegir } from '../types/personal'

const emp = (o: Partial<EmpleadoParaElegir> = {}): EmpleadoParaElegir => ({
  id: 1,
  nombre: 'Marcos Delgado',
  usuario_id: null,
  vehiculo_id: null,
  activo: true,
  ...o,
})

const faltante = (o: Partial<FaltanteDeRendicion> = {}): FaltanteDeRendicion => ({
  id: 1,
  transportista_id: 'u-tr',
  fecha: '2026-06-11',
  causal: 'empleado',
  monto: 2000,
  observacion: null,
  empleado: { id: 1, nombre: 'Marcos Delgado' },
  gasto_id: null,
  rubro_nombre: null,
  creado_por_nombre: 'Agustín',
  created_at: '2026-11-03T12:00:00Z',
  ...o,
})

describe('textos', () => {
  it('las causales y los avisos son los del plan', () => {
    expect(ETIQUETA_CAUSAL).toEqual({
      empleado: 'A cargo del empleado',
      robo_perdida: 'Robo o pérdida',
      gasto_no_cargado: 'Gasto que no se cargó',
      sobrante: 'Sobrante de caja',
    })
    expect(MENSAJE_SIN_EMPLEADOS).toBe('Para cargársela a alguien, primero dalo de alta en Personal')
    expect(MENSAJE_SUPERA).toBe('Lo imputado supera lo que había para entregar')
  })
})

describe('totalImputado y quedaAEntregar', () => {
  it('suma y redondea a dos decimales', () => {
    expect(totalImputado([{ monto: 1000.005 }, { monto: 2000 }])).toBe(3000.01)
    expect(totalImputado([])).toBe(0)
  })

  it('lo que queda es lo que había menos lo imputado', () => {
    expect(quedaAEntregar(800000, [{ monto: 3000 }, { monto: 2000 }])).toBe(795000)
    expect(quedaAEntregar(1000, [{ monto: 1500 }])).toBe(-500)
  })
})

describe('empleadosParaFaltante', () => {
  it('saca los inactivos y al propio usuario, y ordena por nombre', () => {
    const lista = [
      emp({ id: 1, nombre: 'Zulema Paz' }),
      emp({ id: 2, nombre: 'Ana Gómez', activo: false }),
      emp({ id: 3, nombre: 'Pablo Ríos', usuario_id: 'u-admin' }),
      emp({ id: 4, nombre: 'Beto Sosa' }),
    ]
    expect(empleadosParaFaltante(lista, 'u-admin').map(e => e.id)).toEqual([4, 1])
  })

  it('sin usuario no saca a nadie por eso', () => {
    expect(empleadosParaFaltante([emp({ usuario_id: 'u-x' })], null)).toHaveLength(1)
  })

  it('con todos inactivos da vacío', () => {
    expect(empleadosParaFaltante([emp({ activo: false }), emp({ id: 2, activo: false })], 'u')).toEqual([])
  })
})

describe('empleadoSugerido', () => {
  it('es el activo vinculado al transportista', () => {
    const lista = [emp({ id: 1 }), emp({ id: 2, usuario_id: 'u-tr' })]
    expect(empleadoSugerido(lista, 'u-tr')).toBe(2)
  })

  it('sin vinculado, o con el vinculado inactivo, no sugiere a nadie', () => {
    expect(empleadoSugerido([emp({ id: 1 })], 'u-tr')).toBeNull()
    expect(empleadoSugerido([emp({ id: 2, usuario_id: 'u-tr', activo: false })], 'u-tr')).toBeNull()
  })
})

describe('gastosDeResolucion', () => {
  it('son los gasto_id no nulos', () => {
    const lista = [
      faltante({ id: 1 }),
      faltante({ id: 2, causal: 'robo_perdida', empleado: null, gasto_id: 40 }),
      faltante({ id: 3, causal: 'gasto_no_cargado', empleado: null, gasto_id: 41 }),
    ]
    expect(gastosDeResolucion(lista)).toEqual(new Set([40, 41]))
    expect(gastosDeResolucion([])).toEqual(new Set())
  })
})

describe('textoFaltante', () => {
  it('a cargo de un empleado', () => {
    expect(textoFaltante(faltante())).toBe('A cargo de Marcos Delgado · ' + formatPrecio(2000))
  })

  // SEG-2 (T5, decisión del dueño 28/11): el chofer ve que hubo un faltante y el monto que se le cobró a
  // otra persona, sin el nombre (el server no se lo manda).
  it('a cargo de otra persona: el monto, sin el nombre', () => {
    expect(textoFaltante(faltante({ monto: 4000, empleado: null, a_cargo: 'otro' })))
      .toBe('Faltante ' + formatPrecio(4000) + ' · a cargo de otra persona')
  })

  it('robo o pérdida', () => {
    expect(textoFaltante(faltante({ causal: 'robo_perdida', monto: 1000, empleado: null, gasto_id: 40 })))
      .toBe('Robo o pérdida · ' + formatPrecio(1000))
  })

  it('gasto que no se cargó, con su rubro', () => {
    expect(textoFaltante(faltante({
      causal: 'gasto_no_cargado', monto: 500, empleado: null, gasto_id: 41, rubro_nombre: 'Peajes y estacionamiento',
    }))).toBe('Gasto que no se cargó: Peajes y estacionamiento · ' + formatPrecio(500))
  })

  it('suma la observación si la hay', () => {
    expect(textoFaltante(faltante({ observacion: 'Faltó en la caja' })))
      .toBe('A cargo de Marcos Delgado · ' + formatPrecio(2000) + ' · Faltó en la caja')
    expect(textoFaltante(faltante({ causal: 'robo_perdida', monto: 1000, empleado: null, observacion: 'Se lo robaron' })))
      .toBe('Robo o pérdida · ' + formatPrecio(1000) + ' · Se lo robaron')
  })

  it('ignora una observación en blanco', () => {
    expect(textoFaltante(faltante({ observacion: '   ' }))).toBe('A cargo de Marcos Delgado · ' + formatPrecio(2000))
  })
})

// Ola 3 (#1730, punto 5 del dueño): lo que se reparte suma exactamente la diferencia.
describe('motivoRepartoInexacto', () => {
  const normal = (s: string | null): string | null => (s === null ? null : s.replace(/\s/g, ' '))

  it('exacto no tiene motivo, con faltante o con sobrante', () => {
    expect(motivoRepartoInexacto(5000, [{ monto: 3000 }, { monto: 2000 }])).toBeNull()
    expect(motivoRepartoInexacto(-500, [{ monto: 500 }])).toBeNull()
    expect(motivoRepartoInexacto(0, [])).toBeNull()
  })

  it('de más o de menos dice cuánto hay que repartir y cuánto suma', () => {
    expect(normal(motivoRepartoInexacto(5000, [{ monto: 8000 }])))
      .toBe('Hay que repartir exactamente $ 5.000,00 y lo cargado suma $ 8.000,00.')
    expect(normal(motivoRepartoInexacto(100, [{ monto: 99.99 }])))
      .toBe('Hay que repartir exactamente $ 100,00 y lo cargado suma $ 99,99.')
    expect(motivoRepartoInexacto(100, [{ monto: 100.01 }])).not.toBeNull()
  })

  it('el sobrante se lee como texto', () => {
    expect(textoFaltante({
      id: 1, transportista_id: 't', fecha: '2026-12-01', causal: 'sobrante', monto: 500, observacion: 'vuelto',
      empleado: null, gasto_id: null, rubro_nombre: null, creado_por_nombre: null, created_at: '2026-12-01T10:00:00Z',
    }).replace(/\s/g, ' ')).toBe('Sobrante de caja · $ 500,00 · vuelto')
  })
})
