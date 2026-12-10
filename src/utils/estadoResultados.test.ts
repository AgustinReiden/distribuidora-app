import { describe, expect, it } from 'vitest'
import {
  cantidadAviso,
  errorDeAlicuotaIibb,
  mesesParaElegir,
  pctDeIngresos,
  primerDiaDelMes,
  renglonesEstadoResultados,
  renglonesQueNoCierran,
  rotuloGrupo,
  rotuloMes,
  type EerrPeriodo,
} from './estadoResultados'

/** Un período que cierra: venta 10.000, CMV 6.000, etc. Los subtotales, como los arma el server. */
function periodo(over: Partial<{
  bruta: number; nc: number; sinCosto: number; cmv: number; bonif: number; desc: number
  mermas: number; comision: number; envios: number; iibb: number; personal: number
  gastos: Array<{ grupo: string; total: number }>; parte: number
}> = {}): EerrPeriodo {
  const o = {
    bruta: 10000, nc: 0, sinCosto: 0, cmv: 6000, bonif: 0, desc: 0, mermas: 0, comision: 0,
    envios: 0, iibb: 0, personal: 0, gastos: [] as Array<{ grupo: string; total: number }>, parte: 0, ...over,
  }
  const venta = o.bruta - o.nc
  const margen = venta - o.sinCosto - o.cmv - o.bonif + o.desc
  const contrib = margen - o.mermas - o.comision
  const gastos = o.gastos.reduce((s, g) => s + g.total, 0)
  const resultado = contrib + o.envios - o.iibb - gastos - o.personal
  return {
    mes: '2026-11-01', desde: '2026-11-01', hasta: '2026-11-30',
    ingresos: { venta_bruta: o.bruta, notas_credito: o.nc, notas_credito_n: o.nc ? 1 : 0, venta, pedidos: 3 },
    margen_bruto: {
      sin_costo: o.sinCosto, cmv: o.cmv, bonificaciones: o.bonif, descuentos_proveedores: o.desc,
      total: margen, categorias: [], bonif_promos: [],
    },
    contribucion: { mermas: o.mermas, comisiones: o.comision, total: contrib, mermas_motivo: [], comisiones_por_vendedor: [] },
    envios: o.envios,
    ingresos_brutos: { total: o.iibb, sucursales: [] },
    gastos: { total: gastos, grupos: o.gastos.map(g => ({ ...g, rubros: [] })) },
    personal: { total: o.personal, empleados: [] },
    resultado_sucursal: resultado,
    compartidos: { total: o.parte * 2, parte: o.parte, pesos: [], items: [] },
    ganancia: resultado - o.parte,
  }
}

describe('renglonesEstadoResultados', () => {
  it('ordena como el issue y resta con signo', () => {
    const a = periodo({
      nc: 500, cmv: 5000, mermas: 100, comision: 300, envios: 200, iibb: 332.5, personal: 1500,
      gastos: [{ grupo: 'otros', total: 50 }, { grupo: 'vehiculos', total: 400 }], parte: 250,
    })
    const filas = renglonesEstadoResultados(a, periodo())
    expect(filas.map(f => f.id)).toEqual([
      'venta_bruta', 'notas_credito', 'ingresos', 'cmv', 'margen_bruto', 'mermas', 'comisiones',
      'contribucion', 'envios', 'ingresos_brutos', 'personal', 'grupo:vehiculos', 'grupo:otros',
      'resultado_sucursal', 'compartidos', 'ganancia',
    ])
    const por = Object.fromEntries(filas.map(f => [f.id, f]))
    expect(por.notas_credito.actual).toBe(-500)
    expect(por.ingresos.actual).toBe(9500)
    expect(por.cmv.actual).toBe(-5000)
    expect(por.envios.actual).toBe(200)
    expect(por['grupo:vehiculos'].actual).toBe(-400)
    expect(por.compartidos.actual).toBe(-250)
    expect(por.ganancia.nivel).toBe('total')
  })

  it('el % va sobre los ingresos de su mes, y sin ingresos no hay %', () => {
    const filas = renglonesEstadoResultados(periodo({ cmv: 2500 }), periodo({ bruta: 0, cmv: 0 }))
    const cmv = filas.find(f => f.id === 'cmv')!
    expect(cmv.pctActual).toBeCloseTo(-0.25)
    expect(cmv.pctAnterior).toBeNull()
    expect(cmv.variacion).toBe(-2500)
  })

  it('no muestra una línea en 0 en los dos meses, pero sí los subtotales', () => {
    const filas = renglonesEstadoResultados(periodo(), periodo())
    expect(filas.some(f => f.id === 'mermas')).toBe(false)
    expect(filas.some(f => f.id === 'envios')).toBe(false)
    expect(filas.some(f => f.id === 'contribucion')).toBe(true)
    expect(filas.some(f => f.id === 'venta_bruta')).toBe(true)
  })

  it('un grupo que sólo tuvo gastos el mes anterior aparece, en 0 este mes', () => {
    const filas = renglonesEstadoResultados(periodo(), periodo({ gastos: [{ grupo: 'inmueble', total: 800 }] }))
    const inm = filas.find(f => f.id === 'grupo:inmueble')!
    expect(inm.actual).toBe(0)
    expect(inm.anterior).toBe(-800)
    expect(inm.variacion).toBe(800)
  })

  it('un grupo desconocido va al final de los gastos con su clave', () => {
    const filas = renglonesEstadoResultados(periodo({ gastos: [{ grupo: 'nuevo', total: 1 }, { grupo: 'impuestos', total: 2 }] }), periodo())
    const ids = filas.map(f => f.id)
    expect(ids.indexOf('grupo:impuestos')).toBeLessThan(ids.indexOf('grupo:nuevo'))
    expect(filas.find(f => f.id === 'grupo:nuevo')!.label).toBe('nuevo')
  })
})

describe('renglonesQueNoCierran', () => {
  it('un período armado como el server cierra en todos sus subtotales', () => {
    const a = periodo({
      nc: 500, sinCosto: 120, bonif: 80, desc: 30, mermas: 100, comision: 300, envios: 200,
      iibb: 300, personal: 1500, gastos: [{ grupo: 'otros', total: 50 }], parte: 250,
    })
    const filas = renglonesEstadoResultados(a, periodo())
    expect(renglonesQueNoCierran(filas, 'actual')).toEqual([])
    expect(renglonesQueNoCierran(filas, 'anterior')).toEqual([])
  })

  it('marca el subtotal que no es la suma de sus líneas', () => {
    const a = periodo({ comision: 300 })
    a.contribucion.total += 1 // un server que no resta lo mismo
    const filas = renglonesEstadoResultados(a, periodo())
    expect(renglonesQueNoCierran(filas, 'actual')[0]).toBe('Contribución')
  })
})

describe('auxiliares', () => {
  it('pctDeIngresos', () => {
    expect(pctDeIngresos(50, 200)).toBe(0.25)
    expect(pctDeIngresos(50, 0)).toBeNull()
    expect(pctDeIngresos(50, -10)).toBeNull()
  })

  it('rotuloGrupo', () => {
    expect(rotuloGrupo('vehiculos')).toBe('Vehículos')
    expect(rotuloGrupo('administracion')).toBe('Administración')
    expect(rotuloGrupo('personal')).toBe('Personal')
  })

  it('cantidadAviso', () => {
    expect(cantidadAviso(null)).toBe(0)
    expect(cantidadAviso({ gastos: [{} as never, {} as never], personal: [{} as never] })).toBe(3)
  })

  it('rotuloMes y primerDiaDelMes', () => {
    expect(rotuloMes('2026-12-01')).toBe('diciembre 2026')
    expect(rotuloMes('basura')).toBe('basura')
    expect(primerDiaDelMes('2026-03-17')).toBe('2026-03-01')
  })

  it('mesesParaElegir cruza el año hacia atrás', () => {
    expect(mesesParaElegir('2026-02-10', 4)).toEqual(['2026-02-01', '2026-01-01', '2025-12-01', '2025-11-01'])
    expect(mesesParaElegir('2026-12-31')).toHaveLength(13)
  })

  it('errorDeAlicuotaIibb', () => {
    expect(errorDeAlicuotaIibb(3.5)).toBeNull()
    expect(errorDeAlicuotaIibb(0)).toBeNull()
    expect(errorDeAlicuotaIibb(100)).toBeNull()
    expect(errorDeAlicuotaIibb(null)).toMatch(/Escribí/)
    expect(errorDeAlicuotaIibb(-1)).toMatch(/negativa/)
    expect(errorDeAlicuotaIibb(100.01)).toMatch(/100/)
    expect(errorDeAlicuotaIibb(Number.NaN)).toMatch(/Escribí/)
  })
})
