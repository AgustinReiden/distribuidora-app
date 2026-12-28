import { describe, it, expect } from 'vitest'
import {
  GRUPOS_GASTO,
  COMPROBANTES_GASTO,
  ALICUOTAS_IVA_GASTO,
  daCreditoFiscal,
  etiquetaComprobante,
  ivaDesdeNeto,
  ivaSugerido,
  costoDeGasto,
  netoDeGasto,
  mesDe,
  sumarMeses,
  etiquetaMes,
  mesSugerido,
  cuotaDeGasto,
  cuotaAlResultado,
  cuotaDelMes,
  montoAlResultado,
  normalizarPatente,
  errorDeDesglose,
  errorDeFechaGasto,
  puedeTocarGasto,
  rangoMesImputado,
  renglonesParaIva,
  topeIvaGastoCentavos,
} from './gastos'
import type { ComprobanteGasto } from '../types/gastos'

describe('constantes', () => {
  it('los grupos van en el orden del spec', () => {
    expect(GRUPOS_GASTO.map(g => g.valor)).toEqual([
      'vehiculos', 'inmueble', 'impuestos', 'administracion', 'bienes_de_uso', 'otros',
    ])
    expect(GRUPOS_GASTO[0].etiqueta).toBe('Vehículos')
    expect(GRUPOS_GASTO[4].etiqueta).toBe('Bienes de uso')
  })

  it('son siete comprobantes, con la M al lado de la A', () => {
    expect(COMPROBANTES_GASTO.map(c => c.etiqueta)).toEqual([
      'Factura A', 'Factura M', 'Factura B', 'Factura C', 'Recibo', 'Ticket', 'Sin comprobante',
    ])
  })

  it('las alícuotas son 21, 10,5 y 27', () => {
    expect([...ALICUOTAS_IVA_GASTO]).toEqual([21, 10.5, 27])
  })
})

describe('etiquetaComprobante', () => {
  it('un código sin rótulo se muestra tal cual, no vacío', () => {
    expect(etiquetaComprobante('factura_a')).toBe('Factura A')
    expect(etiquetaComprobante('nota_nueva' as ComprobanteGasto)).toBe('nota_nueva')
  })
})

describe('daCreditoFiscal', () => {
  it('sólo la factura A y la M dan crédito', () => {
    const todos: ComprobanteGasto[] = ['factura_a', 'factura_m', 'factura_b', 'factura_c', 'recibo', 'ticket', 'ninguno']
    const con = todos.filter(daCreditoFiscal)
    expect(con).toEqual(['factura_a', 'factura_m'])
  })
})

describe('ivaDesdeNeto', () => {
  it('el IVA es lo que queda del total después del neto', () => {
    expect(ivaDesdeNeto(50000, 41322.31, 0, 0)).toBe(8677.69)
  })

  it('las percepciones y los otros impuestos también salen del total', () => {
    expect(ivaDesdeNeto(50000, 38842.98, 1000, 2000)).toBe(8157.02)
  })

  it('con el neto sugerido da el IVA sugerido', () => {
    const neto = 50000 - ivaSugerido(50000, 10.5, 0, 0)
    expect(ivaDesdeNeto(50000, neto, 0, 0)).toBe(ivaSugerido(50000, 10.5, 0, 0))
  })
})

describe('ivaSugerido, costo y neto', () => {
  it('21% sobre 50.000 da 8.677,69 y el costo es 41.322,31', () => {
    expect(ivaSugerido(50000, 21, 0, 0)).toBe(8677.69)
    expect(costoDeGasto({ monto_total: 50000, iva: 8677.69, percepcion_iva: 0, percepcion_iibb: 0 })).toBe(41322.31)
  })

  it('con percepciones y otros impuestos (combustible con ITC)', () => {
    expect(ivaSugerido(50000, 21, 1000, 2000)).toBe(8157.02)
    const g = { monto_total: 50000, iva: 8157.02, percepcion_iva: 1000, percepcion_iibb: 0, otros_impuestos: 2000 }
    expect(costoDeGasto(g)).toBe(40842.98)
    expect(netoDeGasto(g)).toBe(38842.98)
  })

  it('10,5% y 27%', () => {
    expect(ivaSugerido(1000, 10.5, 0, 0)).toBe(95.02)
    expect(ivaSugerido(1000, 27, 0, 0)).toBe(212.6)
  })
})

describe('meses', () => {
  it('mesDe devuelve el primer día del mes', () => {
    expect(mesDe('2026-10-28')).toBe('2026-10-01')
    expect(mesDe('2026-01-01')).toBe('2026-01-01')
  })

  it('sumarMeses cruza de año', () => {
    expect(sumarMeses('2026-11-01', 2)).toBe('2027-01-01')
    expect(sumarMeses('2026-10-01', 11)).toBe('2027-09-01')
    expect(sumarMeses('2026-10-01', -10)).toBe('2025-12-01')
    expect(sumarMeses('2026-10-01', 0)).toBe('2026-10-01')
  })

  it('etiquetaMes', () => {
    expect(etiquetaMes('2027-01-01')).toBe('enero 2027')
    expect(etiquetaMes('2026-10-01')).toBe('octubre 2026')
    expect(etiquetaMes('2026-09-01')).toBe('septiembre 2026')
  })

  it('mesSugerido', () => {
    expect(mesSugerido('2026-10-28', { sugiere_mes_anterior: true })).toBe('2026-09-01')
    expect(mesSugerido('2026-10-28', { sugiere_mes_anterior: false })).toBe('2026-10-01')
    expect(mesSugerido('2026-01-15', { sugiere_mes_anterior: true })).toBe('2025-12-01')
  })
})

describe('cuotas del reparto', () => {
  it('1.320.000 en 12 cuotas son 110.000 cada una', () => {
    for (let k = 1; k <= 12; k++) expect(cuotaDeGasto(1320000, 12, k)).toBe(110000)
  })

  it('100 en 3 cuotas: la última absorbe el redondeo', () => {
    expect(cuotaDeGasto(100, 3, 1)).toBe(33.33)
    expect(cuotaDeGasto(100, 3, 2)).toBe(33.33)
    expect(cuotaDeGasto(100, 3, 3)).toBe(33.34)
  })

  it('se calcula en centavos enteros: 20,15 en 2 cuotas da 10,08 y 10,07 (como _gasto_cuota)', () => {
    expect(cuotaDeGasto(20.15, 2, 1)).toBe(10.08)
    expect(cuotaDeGasto(20.15, 2, 2)).toBe(10.07)
  })

  it('las cuotas suman el costo', () => {
    const n = 7
    let s = 0
    for (let k = 1; k <= n; k++) s += cuotaDeGasto(1000, n, k)
    expect(Math.round(s * 100) / 100).toBe(1000)
  })

  // 1562-b1 (#1562): los casos de scripts/test-gastos-personal-ola2-1603.sql (B1), que corre el server.
  it('montos chicos en muchas cuotas: ninguna negativa (0,60 en 120 da 0,00 × 119 y 0,60)', () => {
    expect(cuotaDeGasto(0.6, 120, 1)).toBe(0)
    expect(cuotaDeGasto(0.6, 120, 119)).toBe(0)
    expect(cuotaDeGasto(0.6, 120, 120)).toBe(0.6)
    // 5,55 en 100 daba 0,06 × 99 y −0,39.
    expect(cuotaDeGasto(5.55, 100, 1)).toBe(0.05)
    expect(cuotaDeGasto(5.55, 100, 100)).toBe(0.6)
  })

  it('para costos chicos y grandes y de 1 a 120 cuotas: suman el costo, ninguna negativa, y lo que no daba negativo no cambia', () => {
    const vieja = (costo: number, n: number, k: number): number => {
      const c = Math.round(costo * 100)
      const b = Math.round(c / n)
      return (k >= n ? c - b * (n - 1) : b) / 100
    }
    for (const costo of [0.01, 0.05, 0.37, 0.59, 0.6, 0.61, 1.19, 1.2, 5.55, 20.15, 99.99, 1000.01, 123456.78]) {
      for (let n = 1; n <= 120; n++) {
        let suma = 0
        const ultimaViejaNegativa = vieja(costo, n, n) < 0
        for (let k = 1; k <= n; k++) {
          const c = cuotaDeGasto(costo, n, k)
          expect(c).toBeGreaterThanOrEqual(0)
          if (!ultimaViejaNegativa) expect(c).toBe(vieja(costo, n, k))
          suma += Math.round(c * 100)
        }
        expect(suma).toBe(Math.round(costo * 100))
      }
    }
  })

  it('cuotaDelMes cruza de año y devuelve null fuera del reparto', () => {
    const g = { costo: 100, mes_imputado: '2026-11-01', repartir_meses: 3 }
    expect(cuotaDelMes(g, '2027-01-01')).toEqual({ k: 3, n: 3, monto: 33.34 })
    expect(cuotaDelMes(g, '2026-11-01')).toEqual({ k: 1, n: 3, monto: 33.33 })
    expect(cuotaDelMes(g, '2027-02-01')).toBeNull()
    expect(cuotaDelMes(g, '2026-10-01')).toBeNull()
  })

  it('un gasto de un mes cae entero en su mes', () => {
    expect(cuotaDelMes({ costo: 8500, mes_imputado: '2026-10-01', repartir_meses: 1 }, '2026-10-01'))
      .toEqual({ k: 1, n: 1, monto: 8500 })
  })
})

describe('lo que un gasto le resta al estado de resultados', () => {
  const nafta = { costo: 100000, iva: 21000, comprobante: 'factura_a' as ComprobanteGasto, mes_imputado: '2026-10-01', repartir_meses: 1 }

  it('con factura A o M suma el IVA; las percepciones no están en el costo ni entran', () => {
    expect(montoAlResultado(nafta)).toBe(121000)
    expect(montoAlResultado({ ...nafta, comprobante: 'factura_m' })).toBe(121000)
    expect(montoAlResultado({ costo: 0.1, iva: 0.2, comprobante: 'factura_a' })).toBe(0.3)
  })

  it('los otros comprobantes restan su costo, sin IVA de más', () => {
    for (const comprobante of ['factura_b', 'factura_c', 'recibo', 'ticket', 'ninguno'] as const) {
      expect(montoAlResultado({ costo: 121000, iva: 0, comprobante })).toBe(121000)
    }
  })

  it('en cuotas el IVA se reparte con el costo y las cuotas suman lo pagado', () => {
    const g = { ...nafta, costo: 826.53, iva: 173.57, repartir_meses: 3 }
    const cuotas = ['2026-10-01', '2026-11-01', '2026-12-01'].map(m => cuotaAlResultado(g, m)!.monto)
    expect(cuotas).toEqual([333.37, 333.37, 333.36])
    expect(cuotaAlResultado(g, '2027-01-01')).toBeNull()
  })

  it('el costo que se guarda y la cuota de los vehículos no cambian', () => {
    expect(costoDeGasto({ monto_total: 121000, iva: 21000, percepcion_iva: 0, percepcion_iibb: 0 })).toBe(100000)
    expect(cuotaDelMes(nafta, '2026-10-01')?.monto).toBe(100000)
  })
})

describe('normalizarPatente', () => {
  it('mayúsculas y sin separadores', () => {
    expect(normalizarPatente(' ac 456-ef ')).toBe('AC456EF')
    expect(normalizarPatente('abc123')).toBe('ABC123')
  })
})

describe('errorDeDesglose', () => {
  const base = { comprobante: 'factura_a' as ComprobanteGasto, monto_total: 50000, iva: 8677.69, percepcion_iva: 0, percepcion_iibb: 0, otros_impuestos: 0 }

  it('importe negativo', () => {
    expect(errorDeDesglose({ ...base, iva: -1 })).toBe('Ningún importe puede ser negativo')
    expect(errorDeDesglose({ ...base, comprobante: 'ticket', iva: 0, otros_impuestos: -5 })).toBe('Ningún importe puede ser negativo')
  })

  it('factura A con neto no positivo', () => {
    expect(errorDeDesglose({ ...base, iva: 50000 })).toBe('Con factura A o M el neto tiene que ser mayor a cero')
    expect(errorDeDesglose({ ...base, comprobante: 'factura_m', iva: 40000, percepcion_iibb: 10000 }))
      .toBe('Con factura A o M el neto tiene que ser mayor a cero')
  })

  it('sin factura A o M no hay IVA ni percepciones', () => {
    expect(errorDeDesglose({ ...base, comprobante: 'factura_b' })).toBe('Sólo la factura A o M lleva IVA y percepciones')
    expect(errorDeDesglose({ ...base, comprobante: 'ticket', iva: 0, percepcion_iibb: 10 })).toBe('Sólo la factura A o M lleva IVA y percepciones')
    expect(errorDeDesglose({ ...base, comprobante: 'recibo', iva: 0, otros_impuestos: 10 })).toBe('Sólo la factura A o M lleva IVA y percepciones')
  })

  // GTO-2 (#1562): espejo de `_guardar_gasto`, los mismos casos que scripts/test-gastos-rendicion-e-iva-1562.sql.
  // Cambió de regla con 1562-c1 (ola 2 de #1603): el tope suma un centavo por renglón, y sin decirlos
  // la factura tiene uno. Lo que antes fallaba por un centavo (257,25; 235,99; 233,87) ahora entra.
  it('el IVA no pasa de (total − percepciones − otros) × 27/127 más un centavo por renglón', () => {
    const tope = 'El IVA no puede pasar del 27 % del neto: revisá el IVA y las percepciones'
    const fa = { ...base, monto_total: 1210 }
    expect(errorDeDesglose({ ...fa, iva: 210 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 257.24 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 257.25 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 257.26 })).toBe(tope)
    expect(errorDeDesglose({ ...fa, iva: 500 })).toBe(tope)
    expect(errorDeDesglose({ ...fa, iva: 999.99 })).toBe(tope)
    expect(errorDeDesglose({ ...fa, iva: 235.98, percepcion_iva: 100 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 235.99, percepcion_iva: 100 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 236, percepcion_iva: 100 })).toBe(tope)
    // base 1.100: tope 233,86 (+ 0,01 de un renglón)
    expect(errorDeDesglose({ ...fa, comprobante: 'factura_m', iva: 233.87, percepcion_iibb: 50, otros_impuestos: 60 }))
      .toBeNull()
    expect(errorDeDesglose({ ...fa, comprobante: 'factura_m', iva: 233.88, percepcion_iibb: 50, otros_impuestos: 60 }))
      .toBe(tope)
  })

  // 1562-c1 (#1562, decisión del dueño 15/11): los casos de scripts/test-gastos-personal-ola2-1603.sql (C1).
  it('un centavo por renglón: la factura de 254,34 al 27 % con el IVA redondeado por renglón', () => {
    const tope = 'El IVA no puede pasar del 27 % del neto: revisá el IVA y las percepciones'
    const fa = { ...base, monto_total: 254.34 }
    // Dos renglones de neto 100,13: 27,04 + 27,04 = 54,08; el 27 % del neto da 54,07.
    expect(topeIvaGastoCentavos(fa)).toBe(5407)
    expect(errorDeDesglose({ ...fa, iva: 54.08 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 54.09 })).toBe(tope)
    expect(errorDeDesglose({ ...fa, iva: 54.09, renglones_factura: 2 })).toBeNull()
    expect(errorDeDesglose({ ...fa, iva: 54.10, renglones_factura: 2 })).toBe(tope)
    const rango = 'Los renglones de la factura van de 1 a 99'
    expect(errorDeDesglose({ ...fa, iva: 54.08, renglones_factura: 0 })).toBe(rango)
    // De 1 a 99 (decisión del dueño, 17/11): con 999, una factura A de $10 entraba con $9,99 de IVA.
    expect(errorDeDesglose({ ...fa, iva: 54.08, renglones_factura: 100 })).toBe(rango)
    expect(errorDeDesglose({ ...fa, iva: 54.08, renglones_factura: 99 })).toBeNull()
    expect(errorDeDesglose({ ...base, monto_total: 10, iva: 9.99, renglones_factura: 99 })).toBe(tope)
    expect(errorDeDesglose({ ...fa, iva: 54.08, renglones_factura: 1.5 })).toBe(rango)
    expect(errorDeDesglose({ ...fa, iva: 54.08, renglones_factura: Number.NaN })).toBe(rango)
    // Sin factura A o M los renglones no cuentan.
    expect(errorDeDesglose({ ...fa, comprobante: 'ticket', iva: 0, renglones_factura: 0 })).toBeNull()
  })

  it('los renglones que necesita un IVA guardado', () => {
    const fa = { monto_total: 254.34, percepcion_iva: 0, percepcion_iibb: 0, otros_impuestos: 0 }
    expect(renglonesParaIva({ ...fa, iva: 50 })).toBe(1)
    expect(renglonesParaIva({ ...fa, iva: 54.07 })).toBe(1)
    expect(renglonesParaIva({ ...fa, iva: 54.08 })).toBe(1)
    expect(renglonesParaIva({ ...fa, iva: 54.09 })).toBe(2)
    expect(renglonesParaIva({ ...fa, iva: 54.12 })).toBe(5)
    expect(renglonesParaIva({ ...fa, iva: 250 })).toBe(99)
  })

  it('el tope en centavos', () => {
    const sin = { percepcion_iva: 0, percepcion_iibb: 0, otros_impuestos: 0 }
    expect(topeIvaGastoCentavos({ ...sin, monto_total: 1210 })).toBe(25724)
    expect(topeIvaGastoCentavos({ ...sin, monto_total: 127 })).toBe(2700)
    expect(topeIvaGastoCentavos({ ...sin, monto_total: 1210, percepcion_iva: 100 })).toBe(23598)
  })

  it('casos válidos', () => {
    expect(errorDeDesglose({ ...base })).toBeNull()
    expect(errorDeDesglose({ comprobante: 'ticket', monto_total: 8500, iva: 0, percepcion_iva: 0, percepcion_iibb: 0, otros_impuestos: 0 })).toBeNull()
  })
})

describe('puedeTocarGasto', () => {
  const ajeno = { compartido: false, creado_por: 'u-otro' }
  const compartidoAjeno = { compartido: true, creado_por: 'u-otro' }
  const base = { usuarioId: 'u-yo', tieneTodasLasSucursales: false }

  it('el admin toca los de su sucursal, y un compartido ajeno sólo con todas las sucursales', () => {
    expect(puedeTocarGasto(ajeno, { ...base, esAdmin: true })).toBe(true)
    expect(puedeTocarGasto(compartidoAjeno, { ...base, esAdmin: true })).toBe(false)
    expect(puedeTocarGasto(compartidoAjeno, { ...base, esAdmin: true, tieneTodasLasSucursales: true })).toBe(true)
    expect(puedeTocarGasto({ compartido: true, creado_por: 'u-yo' }, { ...base, esAdmin: true })).toBe(true)
  })

  it('el encargado toca sólo los suyos y sin compartido', () => {
    const quien = { ...base, esAdmin: false }
    expect(puedeTocarGasto({ compartido: false, creado_por: 'u-yo' }, quien)).toBe(true)
    expect(puedeTocarGasto(ajeno, quien)).toBe(false)
    expect(puedeTocarGasto({ compartido: true, creado_por: 'u-yo' }, quien)).toBe(false)
  })
})

describe('rangoMesImputado', () => {
  it('va de 12 meses antes a 1 después del mes de la fecha, como primer día de mes', () => {
    expect(rangoMesImputado('2026-11-10')).toEqual({ min: '2025-11-01', max: '2026-12-01' })
    expect(rangoMesImputado('2026-12-31')).toEqual({ min: '2025-12-01', max: '2027-01-01' })
    expect(rangoMesImputado('2026-01-15')).toEqual({ min: '2025-01-01', max: '2026-02-01' })
  })
})

describe('errorDeFechaGasto', () => {
  const hoy = '2026-11-10'

  it('la fecha de hoy y la pasada con su mes pasan', () => {
    expect(errorDeFechaGasto('2026-11-10', '2026-11-01', hoy)).toBeNull()
    expect(errorDeFechaGasto('2026-09-11', '2026-09-01', hoy)).toBeNull()
  })

  // GTO-A (#1545): el espejo de `_fecha_carga_validar_piso`, hasta 60 días antes de hoy.
  it('una fecha de más de 60 días atrás no, con el mensaje del server', () => {
    const mensaje = 'La fecha del gasto no puede ser anterior al 11/09/2026 (hasta 60 días antes de hoy)'
    expect(errorDeFechaGasto('2026-09-10', '2026-09-01', hoy)).toBe(mensaje)
    expect(errorDeFechaGasto('2016-11-10', '2016-11-01', hoy)).toBe(mensaje)
  })

  it('la fecha que el gasto ya tenía no tiene piso; cambiársela a otra vieja, sí', () => {
    expect(errorDeFechaGasto('2026-08-01', '2026-08-01', hoy, { fechaGuardada: '2026-08-01' })).toBeNull()
    expect(errorDeFechaGasto('2026-08-02', '2026-08-01', hoy, { fechaGuardada: '2026-08-01' }))
      .toBe('La fecha del gasto no puede ser anterior al 11/09/2026 (hasta 60 días antes de hoy)')
  })

  // GTO-1 (#1562): sólo el de la rendición que se está cerrando, que existe.
  it('el día de la rendición que se cierra no tiene piso', () => {
    expect(errorDeFechaGasto('2026-08-01', '2026-08-01', hoy, { diaDelCierre: '2026-08-01' })).toBeNull()
    expect(errorDeFechaGasto('2026-08-01', '2026-08-01', hoy, { diaDelCierre: '2026-08-05' }))
      .toBe('La fecha del gasto no puede ser anterior al 11/09/2026 (hasta 60 días antes de hoy)')
    expect(errorDeFechaGasto('2026-08-01', '2026-08-01', hoy, { fechaGuardada: null, diaDelCierre: null }))
      .toBe('La fecha del gasto no puede ser anterior al 11/09/2026 (hasta 60 días antes de hoy)')
  })

  it('una fecha futura no', () => {
    expect(errorDeFechaGasto('2026-11-11', '2026-11-01', hoy)).toBe('La fecha del gasto no puede ser futura')
  })

  it('el mes imputado va de 12 meses antes a 1 después del mes de la fecha', () => {
    const mensaje = 'El mes imputado va de 12 meses antes a 1 después del mes de la fecha del gasto'
    expect(errorDeFechaGasto('2026-11-10', '2025-11-01', hoy)).toBeNull()
    expect(errorDeFechaGasto('2026-11-10', '2025-10-01', hoy)).toBe(mensaje)
    expect(errorDeFechaGasto('2026-11-10', '2026-12-01', hoy)).toBeNull()
    expect(errorDeFechaGasto('2026-11-10', '2027-01-01', hoy)).toBe(mensaje)
  })
})
