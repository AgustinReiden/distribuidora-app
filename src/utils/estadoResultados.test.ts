import { describe, expect, it } from 'vitest'
import {
  avisosDeCarga,
  cantidadAviso,
  errorDeAlicuotaIibb,
  loCargado,
  mesesParaElegir,
  notaUltimoRenglon,
  pctDeIngresos,
  primerDiaDelMes,
  renglonesEstadoResultados,
  renglonesQueNoCierran,
  rotuloGrupo,
  rotuloMes,
  rotuloUltimoRenglon,
  type EerrCompartidoItem,
  type EerrGasto,
  type EerrPeriodo,
  type EstadoResultados,
} from './estadoResultados'

/** Un período que cierra: venta 10.000, CMV 6.000, etc. Los subtotales, como los arma el server. */
function periodo(over: Partial<{
  bruta: number; nc: number; sinCosto: number; cmv: number; bonif: number; desc: number
  mermas: number; comision: number; envios: number; iibb: number; personal: number
  gastos: Array<{ grupo: string; total: number }>; parte: number; iva: number; consumo: number
  faltante: number; sobrante: number; sinCostoConteo: number
}> = {}): EerrPeriodo {
  const o = {
    bruta: 10000, nc: 0, sinCosto: 0, cmv: 6000, bonif: 0, desc: 0, mermas: 0, comision: 0,
    envios: 0, iibb: 0, personal: 0, gastos: [] as Array<{ grupo: string; total: number }>, parte: 0,
    iva: undefined as number | undefined, consumo: undefined as number | undefined,
    faltante: undefined as number | undefined, sobrante: 0, sinCostoConteo: 0, ...over,
  }
  const venta = o.bruta - o.nc
  const margen = venta - o.sinCosto - o.cmv - o.bonif + o.desc
  const contrib = margen - o.mermas - o.comision
  const gastos = o.gastos.reduce((s, g) => s + g.total, 0)
  const resultado = contrib + o.envios - o.iibb - gastos - o.personal - (o.iva ?? 0) - (o.consumo ?? 0) - (o.faltante ?? 0)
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
    // Sin el dato, como un server anterior: el campo no viene.
    ...(o.iva === undefined ? {} : { iva_compras: { total: o.iva } }),
    ...(o.consumo === undefined ? {} : { consumo_interno: { total: o.consumo, pedidos: 2 } }),
    ...(o.faltante === undefined ? {} : { faltantes_conteo: { total: o.faltante, sobrante: o.sobrante, sin_costo: o.sinCostoConteo } }),
    resultado_sucursal: resultado,
    compartidos: { total: o.parte * 2, parte: o.parte, items: [] },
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

describe('IVA de las compras y consumo interno', () => {
  it('restan entre la contribución y el resultado, y la tabla cierra en los dos meses', () => {
    const filas = renglonesEstadoResultados(
      periodo({ iva: 210.5, consumo: 700, personal: 100, gastos: [{ grupo: 'otros', total: 50 }] }),
      periodo({ iva: 0, consumo: 0 }),
    )
    const ids = filas.map(f => f.id)
    expect(ids.slice(ids.indexOf('contribucion'), ids.indexOf('resultado_sucursal') + 1)).toEqual([
      'contribucion', 'iva_compras', 'consumo_interno', 'personal', 'grupo:otros', 'resultado_sucursal',
    ])
    expect(filas.find(f => f.id === 'iva_compras')!.actual).toBe(-210.5)
    expect(filas.find(f => f.id === 'consumo_interno')!.actual).toBe(-700)
    expect(filas.find(f => f.id === 'consumo_interno')!.nota).toContain('2 pedidos')
    expect(filas.find(f => f.id === 'contribucion')!.actual).toBe(4000)
    expect(renglonesQueNoCierran(filas, 'actual')).toEqual([])
    expect(renglonesQueNoCierran(filas, 'anterior')).toEqual([])
  })

  it('la nota del IVA avisa que una factura cargada tarde no alcanza a esa venta', () => {
    const filas = renglonesEstadoResultados(periodo({ iva: 10 }), periodo())
    expect(filas.find(f => f.id === 'iva_compras')!.nota).toContain('Una factura cargada después de tomar el pedido no alcanza a esa venta.')
  })

  it('con un server anterior no aparecen y la tabla cierra igual', () => {
    const filas = renglonesEstadoResultados(periodo({ personal: 100 }), periodo())
    expect(filas.some(f => f.id === 'iva_compras' || f.id === 'consumo_interno')).toBe(false)
    expect(renglonesQueNoCierran(filas, 'actual')).toEqual([])
  })
})

describe('lo que faltó y lo que sobró en los conteos', () => {
  const de = (id: string, actual: EerrPeriodo, anterior = periodo()) => {
    const filas = renglonesEstadoResultados(actual, anterior)
    expect(renglonesQueNoCierran(filas, 'actual')).toEqual([])
    expect(renglonesQueNoCierran(filas, 'anterior')).toEqual([])
    return filas.find(f => f.id === id)
  }

  it('el faltante resta después de la contribución, aparte de las mermas', () => {
    const actual = periodo({ mermas: 1000, faltante: 10000 })
    expect(de('faltantes_conteo', actual)?.actual).toBe(-10000)
    expect(de('mermas', actual)?.actual).toBe(-1000)
    const ids = renglonesEstadoResultados(actual, periodo()).map(f => f.id)
    expect(ids.indexOf('faltantes_conteo')).toBeGreaterThan(ids.indexOf('contribucion'))
  })

  // Decisión del dueño del 29/12: lo que sobra de un producto no tapa lo que falta de otro, y se ven los dos.
  it('faltan $ 10.000 de uno y sobran $ 10.000 de otro: se leen los dos y el mes baja $ 10.000', () => {
    const actual = periodo({ faltante: 10000, sobrante: 10000 })
    expect(de('faltantes_conteo', actual)?.actual).toBe(-10000)
    expect(de('sobrante_conteo', actual)).toMatchObject({ actual: 10000, nivel: 'informativo' })
    expect(actual.resultado_sucursal).toBe(periodo().resultado_sucursal - 10000)
  })

  it('si aparece lo que había faltado el mes anterior, suma', () => {
    expect(de('faltantes_conteo', periodo({ faltante: -10000 }), periodo({ faltante: 10000 }))?.actual).toBe(10000)
  })

  it('un producto sin costo se avisa aunque el faltante dé 0', () => {
    expect(de('faltantes_conteo', periodo({ faltante: 0, sinCostoConteo: 1 }))?.nota).toContain('1 producto sin costo')
  })

  it('sin conteos, o con un server anterior, no aparece ninguno de los dos', () => {
    for (const p of [periodo(), periodo({ faltante: 0 })]) {
      expect(de('faltantes_conteo', p, p)).toBeUndefined()
      expect(de('sobrante_conteo', p, p)).toBeUndefined()
    }
  })
})

describe('el último renglón', () => {
  const gasto = { gastos: [{ grupo: 'otros', total: 50 }] }
  const conCompartido = (tipo: EerrCompartidoItem['tipo'], parte: number): EerrPeriodo => {
    const p = periodo({ parte })
    p.compartidos.items = [{ tipo, parte } as EerrCompartidoItem]
    return p
  }

  it('dice «Ganancia» sólo con gastos y sueldos restados', () => {
    expect(rotuloUltimoRenglon(periodo())).toBe('Antes de gastos y sueldos')
    expect(rotuloUltimoRenglon(periodo(gasto))).toBe('Antes de sueldos')
    expect(rotuloUltimoRenglon(periodo({ personal: 100 }))).toBe('Antes de gastos')
    expect(rotuloUltimoRenglon(periodo({ ...gasto, personal: 100 }))).toBe('Ganancia')
  })

  it('el IVA de las compras, el consumo interno e ingresos brutos no son gastos cargados', () => {
    expect(rotuloUltimoRenglon(periodo({ iva: 10, consumo: 10, iibb: 10 }))).toBe('Antes de gastos y sueldos')
  })

  it('lo compartido cuenta por su tipo, y una parte de 0 no cuenta', () => {
    expect(loCargado(conCompartido('gasto', 30))).toEqual({ gastos: true, sueldos: false })
    expect(loCargado(conCompartido('sueldo', 30))).toEqual({ gastos: false, sueldos: true })
    expect(loCargado(conCompartido('gasto', 0))).toEqual({ gastos: false, sueldos: false })
  })

  it('avisa cuando el mes anterior restó otras cosas, en los dos sentidos', () => {
    const completo = periodo({ ...gasto, personal: 100 })
    expect(notaUltimoRenglon(completo, completo)).toBeUndefined()
    expect(notaUltimoRenglon(periodo(), periodo())).toBeUndefined()
    expect(notaUltimoRenglon(completo, periodo())).toMatch(/^En noviembre 2026 es antes de gastos y sueldos:/)
    expect(notaUltimoRenglon(periodo(), completo)).toMatch(/^En noviembre 2026 ya están restados los gastos y sueldos:/)
    expect(notaUltimoRenglon(completo, periodo(gasto))).toMatch(/es antes de sueldos:/)
  })

  // Decisiones del dueño (28/12): en la Red, con una sucursal sin gastos o sin sueldos, el total no es la ganancia.
  describe('en la Red cuentan los de todas las sucursales', () => {
    const TUC = 1
    const TACO = 2
    /** Un mes de la Red: a qué sucursales se les cargó cada cosa, y cómo se repartió lo compartido (% de Taco Pozo). */
    const red = (o: { gastos?: number[]; sueldos?: number[]; gastoCompartido?: number; sueldoCompartido?: number; venden?: number[] } = {}): EerrPeriodo => {
      const { gastos = [], sueldos = [], venden = [TUC, TACO] } = o
      const p = periodo({ gastos: gastos.length ? [{ grupo: 'inmueble', total: 100 * gastos.length }] : [], personal: 100 * sueldos.length })
      if (gastos.length) p.gastos.grupos[0].rubros = [{ rubro_id: 6, rubro: 'Alquiler', total: 100 * gastos.length, gastos: gastos.map(id => ({ sucursal_id: id, monto: 100 }) as EerrGasto) }]
      p.personal.empleados = sueldos.map(id => ({ empleado_id: id, empleado: 'Ana', puesto: null, sucursal_id: id, monto: 100 }))
      p.ingresos_brutos.sucursales = [TUC, TACO].map(id => ({
        sucursal_id: id, sucursal: id === TUC ? 'Tucumán' : 'Taco Pozo', alicuota: 0, base: venden.includes(id) ? 5000 : 0, pago_real_cargado: false, monto: 0,
      }))
      const compartido = (tipo: EerrCompartidoItem['tipo'], pct: number | undefined) => pct === undefined ? [] : [{
        tipo, parte: 100, monto: 100, reparto: [{ sucursal_id: TUC, sucursal: 'Tucumán', porcentaje: 100 - pct, parte: 100 - pct }, { sucursal_id: TACO, sucursal: 'Taco Pozo', porcentaje: pct, parte: pct }],
      } as EerrCompartidoItem]
      p.compartidos.items = [...compartido('gasto', o.gastoCompartido), ...compartido('sueldo', o.sueldoCompartido)]
      return p
    }
    const completo = red({ gastos: [TUC, TACO], sueldos: [TUC, TACO] })
    const NO_COMPARA = ': la variación no compara lo mismo.'

    it.each([
      ['a ninguna le falta nada', completo, 'Ganancia', undefined],
      ['faltan los gastos de una', red({ gastos: [TUC], sueldos: [TUC, TACO] }), 'Antes de gastos', 'Faltan los gastos de Taco Pozo.'],
      ['faltan los sueldos de una', red({ gastos: [TUC, TACO], sueldos: [TUC] }), 'Antes de sueldos', 'Faltan los sueldos de Taco Pozo.'],
      ['faltan las dos cosas de una', red({ gastos: [TUC], sueldos: [TUC] }), 'Antes de gastos y sueldos', 'Faltan los gastos y los sueldos de Taco Pozo.'],
      ['falta una cosa de cada una', red({ gastos: [TACO], sueldos: [TUC] }), 'Antes de gastos y sueldos', 'Faltan los gastos de Tucumán y los sueldos de Taco Pozo.'],
      ['sin gastos de ninguna y con sueldos de una', red({ sueldos: [TUC] }), 'Antes de gastos y sueldos', 'Faltan los gastos de todas las sucursales y los sueldos de Taco Pozo.'],
      ['sin nada de ninguna, alcanza con el rótulo', red(), 'Antes de gastos y sueldos', undefined],
      ['lo compartido cuenta para las dos', red({ gastoCompartido: 40, sueldoCompartido: 40 }), 'Ganancia', undefined],
      ['lo compartido con 0 % no le cuenta', red({ gastoCompartido: 0, sueldoCompartido: 0 }), 'Antes de gastos y sueldos', 'Faltan los gastos y los sueldos de Taco Pozo.'],
      ['la que no vendió en el mes no cuenta', red({ gastos: [TUC], sueldos: [TUC], venden: [TUC] }), 'Ganancia', undefined],
    ])('%s', (_, mes, rotulo, nota) => {
      expect(rotuloUltimoRenglon(mes)).toBe(rotulo)
      expect(notaUltimoRenglon(mes, mes)).toBe(nota)
    })

    it('si el mes anterior tenía otra cosa cargada lo dice, aunque los dos se llamen igual', () => {
      const sinGastosDeTaco = red({ gastos: [TUC], sueldos: [TUC, TACO] })
      const sinSueldosDeTaco = red({ gastos: [TUC, TACO], sueldos: [TUC] })
      expect(notaUltimoRenglon(completo, sinGastosDeTaco)).toBe(`En noviembre 2026 faltan los gastos de Taco Pozo${NO_COMPARA}`)
      expect(notaUltimoRenglon(red({ gastos: [TUC, TACO] }), sinSueldosDeTaco)).toBe(`En noviembre 2026 faltan los sueldos de Taco Pozo${NO_COMPARA}`)
      expect(notaUltimoRenglon(sinSueldosDeTaco, completo))
        .toBe(`Faltan los sueldos de Taco Pozo. En noviembre 2026 ya están restados los gastos y sueldos${NO_COMPARA}`)
      expect(notaUltimoRenglon(sinGastosDeTaco, red({ gastos: [TACO], sueldos: [TUC, TACO] })))
        .toBe(`Faltan los gastos de Taco Pozo. En noviembre 2026 faltan los gastos de Tucumán${NO_COMPARA}`)
      expect(notaUltimoRenglon(sinGastosDeTaco, red({ sueldos: [TUC, TACO] })))
        .toBe(`Faltan los gastos de Taco Pozo. En noviembre 2026 faltan los gastos de todas las sucursales${NO_COMPARA}`)
      expect(notaUltimoRenglon(completo, red())).toBe(`En noviembre 2026 es antes de gastos y sueldos${NO_COMPARA}`)
    })
  })
})

describe('avisosDeCarga', () => {
  const datos = (aviso: Partial<EstadoResultados['aviso']>, parcial = false, actual = periodo()): EstadoResultados => ({
    meta: { sucursal_id: 1, sucursal_nombre: 'Tucumán', sucursales: [1], mes: '2026-11-01', mes_anterior: '2026-10-01', parcial, generado_at: '' },
    actual, anterior: periodo(), aviso: { gastos: [], personal: [], ...aviso },
  })

  it('un mes cerrado: primero los gastos, después los sueldos', () => {
    expect(avisosDeCarga(datos({ sin_gastos: true, empleados: { con_sueldo: 8, sin_liquidar: 8 } }))).toEqual({
      faltantes: ['Ningún gasto cargado en noviembre 2026.', '8 empleados con sueldo sin liquidar en noviembre 2026.'],
      enCurso: null,
    })
    expect(avisosDeCarga(datos({ empleados: { con_sueldo: 8, sin_liquidar: 1 } })).faltantes)
      .toEqual(['1 empleado con sueldo sin liquidar en noviembre 2026.'])
  })

  it('el mes en curso: los sueldos no son un faltante', () => {
    expect(avisosDeCarga(datos({ empleados: { con_sueldo: 8, sin_liquidar: 3 } }, true))).toEqual({
      faltantes: [], enCurso: 'Los sueldos de noviembre entran cuando los liquides: faltan 3 de 8 empleados.',
    })
    expect(avisosDeCarga(datos({ empleados: { con_sueldo: 0, sin_liquidar: 0 } }, true))).toEqual({
      faltantes: [], enCurso: 'No hay empleados cargados con sueldo en noviembre 2026.',
    })
  })

  it('sin empleados con sueldo lo dice, salvo que el mes ya tenga un sueldo restado', () => {
    const aviso = { empleados: { con_sueldo: 0, sin_liquidar: 0 } }
    expect(avisosDeCarga(datos(aviso)).faltantes).toEqual(['No hay empleados cargados con sueldo en noviembre 2026.'])
    expect(avisosDeCarga(datos(aviso, false, periodo({ personal: 100 }))).faltantes).toEqual([])
  })

  it('la Red dice a qué sucursal le falta, y no lo repite si no hay nada en ninguna', () => {
    const sucursales = [
      { sucursal_id: 2, sucursal: 'Taco Pozo', sin_gastos: true, sin_sueldos: true },
      { sucursal_id: 3, sucursal: 'Otra', sin_gastos: false, sin_sueldos: true },
    ]
    const cargado = periodo({ gastos: [{ grupo: 'otros', total: 50 }], personal: 100 })
    expect(avisosDeCarga(datos({ sin_gastos: false, empleados: { con_sueldo: 8, sin_liquidar: 0 }, sucursales }, false, cargado)).faltantes).toEqual([
      'Taco Pozo: ningún gasto cargado en noviembre 2026.',
      'Taco Pozo: no hay empleados cargados con sueldo en noviembre 2026.',
      'Otra: no hay empleados cargados con sueldo en noviembre 2026.',
    ])
    // En el mes en curso los sueldos no son una alarma; que no haya ningún gasto, sí.
    expect(avisosDeCarga(datos({ sin_gastos: false, empleados: { con_sueldo: 8, sin_liquidar: 3 }, sucursales: sucursales.slice(0, 1) }, true, cargado))).toEqual({
      faltantes: ['Taco Pozo: ningún gasto cargado en noviembre 2026.'],
      enCurso: 'Los sueldos de noviembre entran cuando los liquides: faltan 3 de 8 empleados. Taco Pozo: no hay empleados cargados con sueldo en noviembre 2026.',
    })
    expect(avisosDeCarga(datos({ sin_gastos: true, empleados: { con_sueldo: 0, sin_liquidar: 0 }, sucursales })).faltantes)
      .toEqual(['Ningún gasto cargado en noviembre 2026.', 'No hay empleados cargados con sueldo en noviembre 2026.'])
  })

  it('con todo cargado, o con un server anterior, no dice nada', () => {
    const nada = { faltantes: [], enCurso: null }
    expect(avisosDeCarga(datos({ sin_gastos: false, empleados: { con_sueldo: 8, sin_liquidar: 0 } }))).toEqual(nada)
    expect(avisosDeCarga(datos({}))).toEqual(nada)
    expect(avisosDeCarga(datos({}, true))).toEqual(nada)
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

// Decisión del dueño (29/12): el aguinaldo y los premios van en renglón propio, no sumados al sueldo.
describe('aguinaldo y premios', () => {
  /** Un mes con `extras` de aguinaldo y premios ya restados por el server. */
  const con = (extras: number, over: Parameters<typeof periodo>[0] = {}): EerrPeriodo => {
    const p = periodo(over)
    return {
      ...p, aguinaldo_premios: { total: extras, empleados: [] },
      resultado_sucursal: p.resultado_sucursal - extras, ganancia: p.ganancia - extras,
    } as EerrPeriodo
  }
  const gasto = { gastos: [{ grupo: 'otros', total: 50 }] }

  it('van en su renglón, justo después de los sueldos, y la tabla cierra', () => {
    const filas = renglonesEstadoResultados(con(600, { ...gasto, personal: 1000 }), con(0, { ...gasto, personal: 1000 }))
    const ids = filas.map(f => f.id)
    expect(ids.slice(ids.indexOf('personal'), ids.indexOf('resultado_sucursal'))).toEqual(['personal', 'aguinaldo_premios', 'grupo:otros'])
    const fila = filas.find(f => f.id === 'aguinaldo_premios')!
    expect(fila.label).toBe('Aguinaldo y premios')
    expect([fila.actual, fila.anterior]).toEqual([-600, 0])
    expect(filas.find(f => f.id === 'personal')!.actual).toBe(-1000)
    expect(renglonesQueNoCierran(filas, 'actual')).toEqual([])
    expect(renglonesQueNoCierran(filas, 'anterior')).toEqual([])
  })

  it('un mes sin aguinaldo ni premios no muestra el renglón, y con el server de antes tampoco', () => {
    expect(renglonesEstadoResultados(con(0), con(0)).some(f => f.id === 'aguinaldo_premios')).toBe(false)
    expect(renglonesEstadoResultados(periodo(), periodo()).some(f => f.id === 'aguinaldo_premios')).toBe(false)
  })

  it('con el aguinaldo cargado y los sueldos sin liquidar, el último renglón sigue siendo «Antes de sueldos»', () => {
    expect(rotuloUltimoRenglon(con(600, gasto))).toBe('Antes de sueldos')
    const compartido = periodo({ ...gasto, parte: 30 })
    compartido.compartidos.items = [{ tipo: 'aguinaldo', parte: 30 } as unknown as EerrCompartidoItem]
    expect(loCargado(compartido)).toEqual({ gastos: true, sueldos: false })
  })
})
