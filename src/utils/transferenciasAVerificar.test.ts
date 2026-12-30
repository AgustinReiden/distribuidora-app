import { describe, expect, it } from 'vitest'
import {
  accionesTransferencia,
  errorDeDiasAvisoTransferencia,
  explicacionQuienDebe,
  leerListaTransferencias,
  textoAvisoTransferencias,
  textoCargoSinAjustar,
  textoDias,
  textoEstadoTransferencia,
  textoNoEntroCliente,
  textoRedondeoAnulado,
  estaPendiente,
  seDevolvioTodo,
} from './transferenciasAVerificar'

const plata = (n: number) => `$ ${n}`

describe('leerListaTransferencias', () => {
  it('lee la respuesta del server con sus tipos', () => {
    const l = leerListaTransferencias({
      dias_aviso: 3,
      vencidas: 1,
      items: [{
        id: 7, fecha: '2026-11-28', dias: 3, vencida: true, monto: '20000.00', monto_vivo: '20000.00',
        pedidos: [11, 12], referencia: '', estado: 'a_verificar', decision: null, observacion: null,
        cliente_nombre: 'Almacén', cobrado_por_nombre: 'Chofer', marcada_por_nombre: null,
      }],
    })
    expect(l.diasAviso).toBe(3)
    expect(l.vencidas).toBe(1)
    expect(l.items[0]).toMatchObject({ id: 7, monto: 20000, montoVivo: 20000, pedidos: [11, 12], referencia: null, vencida: true })
  })

  it('sin datos: lista vacía y X por defecto', () => {
    expect(leerListaTransferencias(null)).toEqual({ diasAviso: 3, vencidas: 0, items: [] })
  })

  it('un estado o una decisión desconocidos no se inventan', () => {
    const l = leerListaTransferencias({ items: [{ id: 1, estado: 'raro', decision: 'otro' }] })
    expect(l.items[0].estado).toBe('a_verificar')
    expect(l.items[0].decision).toBeNull()
  })
})

describe('textos', () => {
  it('los días', () => {
    expect(textoDias(0)).toBe('Hoy')
    expect(textoDias(1)).toBe('Ayer')
    expect(textoDias(4)).toBe('Hace 4 días')
  })

  it('el aviso sale sólo con alguna vencida', () => {
    expect(textoAvisoTransferencias(0, 3)).toBeNull()
    expect(textoAvisoTransferencias(1, 3)).toBe('Hay 1 transferencia con 3 días o más sin verificar. Fijate en el banco si entraron.')
    expect(textoAvisoTransferencias(2, 1)).toBe('Hay 2 transferencias con 1 día o más sin verificar. Fijate en el banco si entraron.')
  })

  it('el estado en palabras', () => {
    expect(textoEstadoTransferencia({ estado: 'a_verificar', decision: null })).toBe('A verificar')
    expect(textoEstadoTransferencia({ estado: 'entro', decision: null })).toBe('Entró')
    expect(textoEstadoTransferencia({ estado: 'entro', decision: null, decisionRevertida: 'chofer' })).toBe('Entró (apareció la plata después del «No entró»)')
    expect(textoEstadoTransferencia({ estado: 'no_entro', decision: null })).toBe('No entró · falta que decida un admin')
    expect(textoEstadoTransferencia({ estado: 'no_entro', decision: 'cliente' })).toBe('No entró · la debe el cliente')
    expect(textoEstadoTransferencia({ estado: 'no_entro', decision: 'chofer' })).toBe('No entró · la debe quien cobró')
  })

  it('qué pasa con cada elección (ejemplo del dueño: $ 20.000)', () => {
    expect(explicacionQuienDebe('cliente', 20000, 'Juan', plata)).toBe('Se anula el cobro de $ 20000 y la boleta vuelve a deber ese monto.')
    expect(explicacionQuienDebe('chofer', 20000, 'Juan', plata)).toContain('Se le carga $ 20000 a Juan')
  })
})

// #1750 (decisión del dueño 02/12): si la debe el cliente, se anula también el redondeo del mismo cobro.
describe('el redondeo del cobro de una transferencia que no entró (#1750)', () => {
  it('lee el redondeo del cobro y el anulado (sin dato, 0)', () => {
    const l = leerListaTransferencias({ items: [{ id: 1, redondeo_cobro: '-21.00', redondeo_anulado: '9.00' }, { id: 2 }] })
    expect(l.items[0]).toMatchObject({ redondeoCobro: -21, redondeoAnulado: 9 })
    expect(l.items[1]).toMatchObject({ redondeoCobro: 0, redondeoAnulado: 0 })
  })

  it('−21: debe $ 3.571, $ 2.000 por transferencia y $ 1.550 en efectivo: vuelve a deber $ 2.021', () => {
    expect(explicacionQuienDebe('cliente', 2000, 'Juan', plata, -21))
      .toBe('Se anula el cobro de $ 2000 y también el redondeo de $ 21 de ese cobro: la boleta vuelve a deber $ 2021.')
  })

  it('+9: los $ 9 de más pagan lo que debe, empezando por la boleta más vieja (sin prometer cuánto queda)', () => {
    const texto = explicacionQuienDebe('cliente', 2000, 'Juan', plata, 9)
    expect(texto).toBe('Se anula el cobro de $ 2000. Los $ 9 que el cliente dio de más en efectivo dejan de ser redondeo y pagan lo que debe, empezando por la boleta más vieja.')
    expect(texto).not.toContain('1991')
  })

  it('sin redondeo, y si la debe quien cobró, como siempre', () => {
    expect(explicacionQuienDebe('cliente', 2000, 'Juan', plata, 0)).toBe('Se anula el cobro de $ 2000 y la boleta vuelve a deber ese monto.')
    expect(explicacionQuienDebe('chofer', 2000, 'Juan', plata, -21)).toContain('Se le carga $ 2000 a Juan')
  })

  it('el aviso después de marcar y lo que dice la lista', () => {
    expect(textoNoEntroCliente(-21, plata)).toBe('Se anuló el cobro y el redondeo de $ 21: la boleta vuelve a deber la transferencia más lo redondeado')
    expect(textoNoEntroCliente(9, plata)).toBe('Se anuló el cobro. Los $ 9 de más en efectivo pagan lo que debe el cliente, empezando por la boleta más vieja')
    expect(textoNoEntroCliente(0, plata)).toBe('Se anuló el cobro: la boleta vuelve a deber')
    expect(textoRedondeoAnulado(-21, plata)).toBe('También se anuló el redondeo de $ 21.')
    expect(textoRedondeoAnulado(9, plata)).toBe('Los $ 9 de más en efectivo pasaron a pagar lo que debe el cliente, empezando por la boleta más vieja.')
    expect(textoRedondeoAnulado(0, plata)).toBeNull()
  })
})

describe('textoCargoSinAjustar (R14)', () => {
  it('sólo con una diferencia', () => {
    expect(textoCargoSinAjustar(null, plata)).toBeNull()
    expect(textoCargoSinAjustar(0, plata)).toBeNull()
    expect(textoCargoSinAjustar(-300, plata)).toBe('No se ajustó el cargo: quien la debe está dado de baja (lo cobrado cambió en $ -300).')
  })
})

describe('accionesTransferencia', () => {
  const base = { puedeDeberQuienCobro: true, deshacer: false }

  it('a verificar: la oficina marca Entró o No entró; sólo el admin elige quién la debe', () => {
    expect(accionesTransferencia({ estado: 'a_verificar', decision: null }, false)).toEqual({ ...base, entro: true, noEntro: true, eligeQuienDebe: false })
    expect(accionesTransferencia({ estado: 'a_verificar', decision: null }, true)).toEqual({ ...base, entro: true, noEntro: true, eligeQuienDebe: true })
  })

  it('No entró sin decidir: el encargado ya no puede nada; el admin decide (o la corrige a Entró)', () => {
    expect(accionesTransferencia({ estado: 'no_entro', decision: null }, false)).toEqual({ ...base, entro: false, noEntro: false, eligeQuienDebe: false })
    expect(accionesTransferencia({ estado: 'no_entro', decision: null }, true)).toEqual({ ...base, entro: true, noEntro: true, eligeQuienDebe: true })
  })

  it('lo que entró no tiene botones; un «No entró» decidido lo deshace sólo el admin (R7)', () => {
    expect(accionesTransferencia({ estado: 'entro', decision: null }, true)).toEqual({ ...base, entro: false, noEntro: false, eligeQuienDebe: false })
    expect(accionesTransferencia({ estado: 'no_entro', decision: 'cliente' }, true)).toEqual({ ...base, entro: false, noEntro: false, eligeQuienDebe: false, deshacer: true })
    expect(accionesTransferencia({ estado: 'no_entro', decision: 'chofer' }, false).deshacer).toBe(false)
  })

  it('R9: el encargado no marca lo que cobró él; el admin sí', () => {
    const propia = { estado: 'a_verificar', decision: null, cobradoPorMi: true } as const
    expect(accionesTransferencia(propia, false)).toMatchObject({ entro: false, noEntro: false })
    expect(accionesTransferencia(propia, true)).toMatchObject({ entro: true, noEntro: true })
  })

  it('R8: lo que registró un admin no lo puede deber quien cobró', () => {
    expect(accionesTransferencia({ estado: 'a_verificar', decision: null, cobradoPorAdmin: true }, true).puedeDeberQuienCobro).toBe(false)
  })
})

describe('errorDeDiasAvisoTransferencia', () => {
  it('de 1 a 60 días enteros', () => {
    expect(errorDeDiasAvisoTransferencia(3)).toBeNull()
    expect(errorDeDiasAvisoTransferencia(1)).toBeNull()
    expect(errorDeDiasAvisoTransferencia(60)).toBeNull()
    expect(errorDeDiasAvisoTransferencia(0)).toBe('El mínimo es 1')
    expect(errorDeDiasAvisoTransferencia(61)).toBe('El máximo es 60')
    expect(errorDeDiasAvisoTransferencia(2.5)).toBe('Va en días enteros')
    expect(errorDeDiasAvisoTransferencia(null)).toBe('Escribí cuántos días')
  })
})

describe('se devolvió todo antes de verificarla (#1826)', () => {
  const [t] = leerListaTransferencias({ items: [{ id: 1, estado: 'no_entro', monto: 5000, monto_vivo: 0, monto_devuelto: 5000 }] }).items

  it('si no entró, nadie la debe: no hay nada que decidir ni queda pendiente', () => {
    expect(seDevolvioTodo(t)).toBe(true)
    expect(estaPendiente(t)).toBe(false)
    expect(textoEstadoTransferencia(t)).toBe('No entró · ya se había devuelto todo: nadie la debe')
    expect(accionesTransferencia(t, true)).toMatchObject({ entro: true, noEntro: false, eligeQuienDebe: false })
  })

  it('sin verificar sigue pendiente, y el admin la marca sin elegir quién la debe', () => {
    const sin = { ...t, estado: 'a_verificar' as const }
    expect(estaPendiente(sin)).toBe(true)
    expect(accionesTransferencia(sin, true)).toMatchObject({ entro: true, noEntro: true, eligeQuienDebe: false })
  })

  it('con algo todavía cobrado, se decide como siempre', () => {
    const parcial = { ...t, montoVivo: 4000, montoDevuelto: 1000 }
    expect(estaPendiente(parcial)).toBe(true)
    expect(accionesTransferencia(parcial, true).eligeQuienDebe).toBe(true)
  })
})
