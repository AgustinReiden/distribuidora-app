import { describe, it, expect } from 'vitest'
import {
  argQuienCobro, cobradorDeLaEntrega, faltantesParaMostrar, pendienteDelFaltante, personasDeLaSucursal, puedeCorregirCobro,
  quienCobroDe, quienesCobranDe, textoDeLaCaja,
} from './quienCobro'

describe('cobradorDeLaEntrega (T4, #1710)', () => {
  it('sin elegir, el cobro de la entrega es del chofer de la boleta', () => {
    expect(cobradorDeLaEntrega(undefined, undefined, 'chofer-a')).toBe('chofer-a')
  })
  it('sin elegir, el chofer elegido en «Quién repartió» gana al de la boleta', () => {
    expect(cobradorDeLaEntrega(undefined, { tipo: 'chofer', transportistaId: 'chofer-b' }, null)).toBe('chofer-b')
  })
  it('un retiro en depósito es de quien lo carga', () => {
    expect(cobradorDeLaEntrega(undefined, { tipo: 'retiro' }, null)).toBeNull()
  })
  it('lo que eligió el admin manda, también «yo» (null)', () => {
    expect(cobradorDeLaEntrega('encargada', undefined, 'chofer-a')).toBe('encargada')
    expect(cobradorDeLaEntrega(null, undefined, 'chofer-a')).toBeNull()
  })
})

describe('puedeCorregirCobro', () => {
  it('el admin corrige en una abierta o en disconformidad, no en una cerrada', () => {
    expect(puedeCorregirCobro({ esAdmin: true, esEncargado: false, estado: 'pendiente', esDeEncargado: false })).toBe(true)
    expect(puedeCorregirCobro({ esAdmin: true, esEncargado: false, estado: 'disconformidad', esDeEncargado: true })).toBe(true)
    expect(puedeCorregirCobro({ esAdmin: true, esEncargado: false, estado: 'confirmada', esDeEncargado: false })).toBe(false)
    expect(puedeCorregirCobro({ esAdmin: true, esEncargado: false, estado: 'resuelta', esDeEncargado: false })).toBe(false)
  })
  it('el encargado sólo en una abierta de un chofer', () => {
    expect(puedeCorregirCobro({ esAdmin: false, esEncargado: true, estado: 'pendiente', esDeEncargado: false })).toBe(true)
    expect(puedeCorregirCobro({ esAdmin: false, esEncargado: true, estado: 'pendiente', esDeEncargado: true })).toBe(false)
    expect(puedeCorregirCobro({ esAdmin: false, esEncargado: true, estado: 'disconformidad', esDeEncargado: false })).toBe(false)
  })
  it('el chofer no corrige', () => {
    expect(puedeCorregirCobro({ esAdmin: false, esEncargado: false, estado: 'pendiente', esDeEncargado: false })).toBe(false)
  })
})

describe('pendienteDelFaltante', () => {
  it('faltante de $ 5.000 con $ 2.000 pagados por el cliente: quedan $ 3.000', () => {
    expect(pendienteDelFaltante({ causal: 'empleado', monto: 5000, recuperado: 2000 })).toBe(3000)
  })
  it('sin nada pagado, todo; pagado entero, 0', () => {
    expect(pendienteDelFaltante({ causal: 'empleado', monto: 5000 })).toBe(5000)
    expect(pendienteDelFaltante({ causal: 'empleado', monto: 5000, recuperado: 5000 })).toBe(0)
  })
  it('un robo o un gasto no se cobra contra el cliente', () => {
    expect(pendienteDelFaltante({ causal: 'robo_perdida', monto: 5000 })).toBe(0)
  })
})

describe('faltantesParaMostrar', () => {
  it('positivo: faltantes cargados; negativo: lo cobrado contra faltantes de otros', () => {
    expect(faltantesParaMostrar(5000)).toEqual({ cargados: 5000, cobradosContraFaltantes: 0 })
    expect(faltantesParaMostrar(-5000)).toEqual({ cargados: 0, cobradosContraFaltantes: 5000 })
  })
})

describe('argQuienCobro', () => {
  it('sólo manda p_cobrado_por si se eligió', () => {
    expect(argQuienCobro(undefined)).toEqual({})
    expect(argQuienCobro(null)).toEqual({})
    expect(argQuienCobro('u-1')).toEqual({ p_cobrado_por: 'u-1' })
  })
})

describe('personasDeLaSucursal y quienesCobranDe', () => {
  const usuarios = [
    { id: 'raul', nombre: 'Raúl', rol: 'transportista', activo: true },
    { id: 'dario', nombre: 'Darío', rol: 'deposito', activo: true },
    { id: 'baja', nombre: 'Baja', rol: 'transportista', activo: false },
  ]
  it('los dados de baja no van; el depósito va marcado, y no en la lista para corregir un cobro', () => {
    expect(personasDeLaSucursal(usuarios)).toEqual([{ id: 'raul', nombre: 'Raúl' }, { id: 'dario', nombre: 'Darío', deposito: true }])
    expect(quienesCobranDe(usuarios)).toEqual([{ id: 'raul', nombre: 'Raúl' }])
  })
})

describe('quienCobroDe: a quién se propone y a quién se puede poner', () => {
  const personas = [
    { id: 'yo', nombre: 'Ana' }, { id: 'raul', nombre: 'Raúl' }, { id: 'beto', nombre: 'Beto' },
    { id: 'dario', nombre: 'Darío', deposito: true },
  ]
  const de = (choferes: Array<string | null>, extra: Partial<Parameters<typeof quienCobroDe>[0]> = {}) =>
    quienCobroDe({ choferes, personas, yoId: 'yo', esAdmin: true, elegido: undefined, ...extra })
  const ids = (r: ReturnType<typeof quienCobroDe>) => r.opciones.map(p => p.id)

  it('todas de un chofer: se lo propone', () => {
    expect(de(['raul', 'raul'])).toMatchObject({ cobradoPor: 'raul', faltaElegir: null })
  })

  it('sin chofer, dado de baja, de quien carga o sin boletas: «Yo»', () => {
    for (const choferes of [[], [null], ['ya-no-esta'], ['yo'], [null, 'yo', 'ya-no-esta']]) {
      expect(de(choferes).cobradoPor).toBeNull()
    }
  })

  it('de dos choferes, o unas con chofer y otras sin: hay que elegir', () => {
    for (const choferes of [['raul', 'beto'], ['raul', null], ['raul', 'yo']]) {
      const r = de(choferes)
      expect(r.cobradoPor).toBeUndefined()
      expect(r.faltaElegir).toMatch(/elegí quién cobró/i)
    }
  })

  it('el chofer que entrega otras en la misma operación también cuenta', () => {
    expect(de(['raul'], { entrega: 'raul' }).cobradoPor).toBe('raul')
    expect(de(['raul'], { entrega: 'beto' }).cobradoPor).toBeUndefined()
    // Sin boletas a cobrar aparte no hay nada que elegir.
    expect(de([], { entrega: 'beto' }).cobradoPor).toBeNull()
  })

  it('lo elegido a mano no se pisa, tampoco «Yo»', () => {
    expect(de(['raul'], { elegido: null }).cobradoPor).toBeNull()
    expect(de(['raul', 'beto'], { elegido: 'beto' })).toMatchObject({ cobradoPor: 'beto', faltaElegir: null })
  })

  it('el admin pone a cualquiera; el depósito, sólo si repartió', () => {
    expect(ids(de(['raul']))).toEqual(['raul', 'beto'])
    expect(de(['dario']).cobradoPor).toBe('dario')
    expect(ids(de(['dario']))).toContain('dario')
  })

  it('el encargado: él o el chofer de TODAS; con mezcla, sólo él y a propósito', () => {
    expect(ids(de(['raul', 'raul'], { esAdmin: false }))).toEqual(['raul'])
    const mezcla = de(['raul', 'beto'], { esAdmin: false })
    expect(mezcla.opciones).toEqual([])
    expect(mezcla.cobradoPor).toBeUndefined()
    expect(mezcla.faltaElegir).toMatch(/cobrá las suyas aparte/)
    expect(de(['raul', 'beto'], { esAdmin: false, elegido: null }).cobradoPor).toBeNull()
  })

  it('lo elegido que deja de ser una opción vuelve a la propuesta (el server lo rechazaría)', () => {
    expect(de(['beto'], { esAdmin: false, elegido: 'raul' }).cobradoPor).toBe('beto')
  })

  it('si la lista de personas no cargó, un cobro de un chofer no pasa callado a «Yo»', () => {
    expect(de(['raul'], { personas: [] })).toMatchObject({ cobradoPor: 'raul', opciones: [{ id: 'raul', nombre: 'quien repartió' }] })
    expect(de(['raul', 'beto'], { personas: [] })).toMatchObject({ cobradoPor: undefined, opciones: [] })
    expect(de([null], { personas: [] }).cobradoPor).toBeNull()
  })

  it('sin la lista, lo ya elegido (un cobro sin confirmar) no cambia de persona', () => {
    expect(de(['raul'], { personas: [], elegido: 'beto' })).toMatchObject({ cobradoPor: 'beto', faltaElegir: null })
    expect(ids(de([null], { personas: [], elegido: 'beto' }))).toEqual(['beto'])
    // Al encargado el server sólo le acepta al chofer de la boleta.
    expect(de(['raul'], { personas: [], elegido: 'beto', esAdmin: false }).cobradoPor).toBe('raul')
  })
})

describe('textoDeLaCaja', () => {
  const base = { personas: [{ id: 'raul', nombre: 'Raúl' }], yoId: 'yo', fecha: '2027-01-04' }
  it('dice en qué caja entra, con el año', () => {
    expect(textoDeLaCaja({ ...base, cobradoPor: 'raul' })).toBe('Entra en la caja de Raúl del 04/01/2027')
    expect(textoDeLaCaja({ ...base, cobradoPor: null })).toBe('Entra en tu caja del 04/01/2027')
    expect(textoDeLaCaja({ ...base, cobradoPor: 'yo' })).toBe('Entra en tu caja del 04/01/2027')
  })
  it('con la caja controlada no promete que entra en ésa', () => {
    expect(textoDeLaCaja({ ...base, cobradoPor: 'raul', caja: { estado: 'disconformidad', cerradaHasta: null } }))
      .toBe('La caja de Raúl del 04/01/2027 ya se controló: este cobro entra en la siguiente')
    expect(textoDeLaCaja({ ...base, cobradoPor: 'raul', caja: { estado: 'cerrada', cerradaHasta: null } })).toMatch(/ya está cerrada.*se va a rechazar/)
    expect(textoDeLaCaja({ ...base, cobradoPor: null, caja: { estado: 'cerrada', cerradaHasta: '2027-01-06' } }))
      .toBe('Tu caja está cerrada hasta el 06/01/2027: este cobro se va a rechazar')
  })
})
