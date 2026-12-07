import { describe, it, expect } from 'vitest'
import {
  calcularEstadisticasSalvedades, esSalvedadAnulada, salvedadesVigentes, totalRecargoCombos,
  mensajeEntregaConSalvedades, MENSAJE_ENTREGA_CON_SALVEDADES, MENSAJE_ENTREGA_CON_SALVEDADES_RESUELTAS,
  avisoSalvedadesVigentes,
} from './salvedades'
import type { SalvedadItemDBExtended } from '../types'

function salvedad(overrides: Partial<SalvedadItemDBExtended> = {}): SalvedadItemDBExtended {
  return {
    id: '1',
    pedido_id: '1',
    pedido_item_id: '1',
    producto_id: '1',
    cantidad_original: 1,
    cantidad_afectada: 1,
    cantidad_entregada: 0,
    motivo: 'otro',
    estado_resolucion: 'pendiente',
    monto_afectado: 100,
    stock_devuelto: false,
    reportado_por: '1',
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as SalvedadItemDBExtended
}

describe('calcularEstadisticasSalvedades', () => {
  it('cuenta total, pendientes, resueltas y anuladas por separado', () => {
    const stats = calcularEstadisticasSalvedades([
      salvedad({ id: '1', estado_resolucion: 'pendiente' }),
      salvedad({ id: '2', estado_resolucion: 'reprogramada' }),
      salvedad({ id: '3', estado_resolucion: 'anulada' }),
    ])

    expect(stats.total).toBe(3)
    expect(stats.pendientes).toBe(1)
    expect(stats.resueltas).toBe(1)
    expect(stats.anuladas).toBe(1)
  })

  it('suma el monto afectado total y el pendiente por separado', () => {
    const stats = calcularEstadisticasSalvedades([
      salvedad({ id: '1', estado_resolucion: 'pendiente', monto_afectado: 100 }),
      salvedad({ id: '2', estado_resolucion: 'reprogramada', monto_afectado: 50 }),
    ])

    expect(stats.monto_total_afectado).toBe(150)
    expect(stats.monto_pendiente).toBe(100)
  })

  it('cambia según la lista recibida: refleja el filtro aplicado por el caller', () => {
    const todas = [
      salvedad({ id: '1', estado_resolucion: 'pendiente', monto_afectado: 100 }),
      salvedad({ id: '2', estado_resolucion: 'pendiente', monto_afectado: 200 }),
    ]
    const filtradas = todas.slice(0, 1)

    expect(calcularEstadisticasSalvedades(todas).total).toBe(2)
    expect(calcularEstadisticasSalvedades(filtradas).total).toBe(1)
    expect(calcularEstadisticasSalvedades(filtradas).monto_total_afectado).toBe(100)
  })

  it('devuelve ceros para una lista vacía', () => {
    const stats = calcularEstadisticasSalvedades([])
    expect(stats).toEqual({
      total: 0,
      pendientes: 0,
      resueltas: 0,
      anuladas: 0,
      monto_total_afectado: 0,
      monto_pendiente: 0,
    })
  })
})

describe('esSalvedadAnulada / salvedadesVigentes (#1180)', () => {
  it('esSalvedadAnulada es true sólo para anulada', () => {
    expect(esSalvedadAnulada({ estado_resolucion: 'anulada' })).toBe(true)
    expect(esSalvedadAnulada({ estado_resolucion: 'pendiente' })).toBe(false)
    expect(esSalvedadAnulada({ estado_resolucion: 'nota_credito' })).toBe(false)
    expect(esSalvedadAnulada({})).toBe(false)
  })

  it('salvedadesVigentes saca las anuladas y conserva el orden', () => {
    const lista = [
      { id: 'a', estado_resolucion: 'pendiente' },
      { id: 'b', estado_resolucion: 'anulada' },
      { id: 'c', estado_resolucion: 'nota_credito' },
    ]
    expect(salvedadesVigentes(lista).map(s => s.id)).toEqual(['a', 'c'])
  })

  it('con undefined, null o [] devuelve []', () => {
    expect(salvedadesVigentes(undefined)).toEqual([])
    expect(salvedadesVigentes(null)).toEqual([])
    expect(salvedadesVigentes([])).toEqual([])
  })
})

describe('totalRecargoCombos (#1192)', () => {
  it('suma el recargo por combo roto de la lista, en centavos, y las sin combo cuentan 0', () => {
    expect(totalRecargoCombos([
      { recargo_combo: 2160 },
      { recargo_combo: null },
      {},
      { recargo_combo: -540.1 },
    ])).toBe(1619.9)
  })

  it('con undefined, null o [] es 0', () => {
    expect(totalRecargoCombos(undefined)).toBe(0)
    expect(totalRecargoCombos(null)).toBe(0)
    expect(totalRecargoCombos([])).toBe(0)
  })
})

describe('mensajeEntregaConSalvedades (#1700)', () => {
  it('si todas las que entraron nacieron resueltas (las cargó la oficina), lo dice', () => {
    expect(mensajeEntregaConSalvedades([
      { success: true, estado_resolucion: 'resuelto_otro' },
      { success: true, estado_resolucion: 'resuelto_otro' },
    ])).toBe(MENSAJE_ENTREGA_CON_SALVEDADES_RESUELTAS)
    expect(MENSAJE_ENTREGA_CON_SALVEDADES_RESUELTAS).toMatch(/resueltas por la oficina/)
  })

  it('una que falló no cuenta: el aviso es de las que entraron', () => {
    expect(mensajeEntregaConSalvedades([
      { success: true, estado_resolucion: 'resuelto_otro' },
      { success: false },
    ])).toBe(MENSAJE_ENTREGA_CON_SALVEDADES_RESUELTAS)
  })

  it('si alguna quedó pendiente (la cargó el chofer), el aviso de siempre', () => {
    expect(mensajeEntregaConSalvedades([
      { success: true, estado_resolucion: 'resuelto_otro' },
      { success: true, estado_resolucion: 'pendiente' },
    ])).toBe(MENSAJE_ENTREGA_CON_SALVEDADES)
  })

  it('sin el dato (un server anterior a #1700), sin resultados o sin ninguna que entrara, el aviso de siempre', () => {
    expect(mensajeEntregaConSalvedades([{ success: true }])).toBe(MENSAJE_ENTREGA_CON_SALVEDADES)
    expect(mensajeEntregaConSalvedades([])).toBe(MENSAJE_ENTREGA_CON_SALVEDADES)
    expect(mensajeEntregaConSalvedades(undefined)).toBe(MENSAJE_ENTREGA_CON_SALVEDADES)
    expect(mensajeEntregaConSalvedades([{ success: false, estado_resolucion: 'resuelto_otro' }]))
      .toBe(MENSAJE_ENTREGA_CON_SALVEDADES)
    expect(MENSAJE_ENTREGA_CON_SALVEDADES).toBe('Pedido entregado con salvedades registradas')
  })
})

describe('avisoSalvedadesVigentes (#1760)', () => {
  it('sin salvedades o sólo anuladas: null', () => {
    expect(avisoSalvedadesVigentes(undefined)).toBeNull()
    expect(avisoSalvedadesVigentes([])).toBeNull()
    expect(avisoSalvedadesVigentes([{ estado_resolucion: 'anulada' }])).toBeNull()
  })

  it('una vigente: singular', () => {
    expect(avisoSalvedadesVigentes([{ estado_resolucion: 'pendiente' }, { estado_resolucion: 'anulada' }])).toBe(
      'Este pedido tiene 1 salvedad vigente: anulala primero desde el detalle del pedido o desde Salvedades.',
    )
  })

  it('varias vigentes: plural, resueltas incluidas', () => {
    expect(avisoSalvedadesVigentes([{ estado_resolucion: 'pendiente' }, { estado_resolucion: 'nota_credito' }])).toBe(
      'Este pedido tiene 2 salvedades vigentes: anulalas primero desde el detalle del pedido o desde Salvedades.',
    )
  })
})
