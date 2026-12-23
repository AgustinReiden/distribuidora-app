import { describe, expect, it } from 'vitest'
import { leerListaTransferencias, type TransferenciaAVerificar } from './transferenciasAVerificar'
import {
  enSuLugar,
  filtrarTransferencias,
  leerResultadoEnBloque,
  puedeDeshacerEntro,
  puedeElegirse,
  quienesCobraron,
  SIN_FILTRO_TRANSFERENCIAS,
  textoElegidas,
  textoEntroDeshecho,
  textoMarcadas,
  textoNoMarcadas,
  textoNoSeVen,
} from './transferenciasEnBloque'

const plata = (n: number) => `$ ${n}`

function t(id: number, extra: Record<string, unknown> = {}): TransferenciaAVerificar {
  return leerListaTransferencias({
    items: [{ id, fecha: '2026-12-10', monto: 1500, monto_vivo: 1500, pedidos: [100 + id], estado: 'a_verificar', cliente_nombre: `Cliente ${id}`,
      cobrado_por_nombre: 'Chofer Uno', ...extra }],
  }).items[0]
}
const ids = (ts: TransferenciaAVerificar[]) => ts.map(x => x.id)
const buscar = (ts: TransferenciaAVerificar[], texto: string) => ids(filtrarTransferencias(ts, { ...SIN_FILTRO_TRANSFERENCIAS, texto }))

describe('filtrarTransferencias', () => {
  const lista = [t(1, { monto: 30000 }), t(2, { monto: 1500.5, cobrado_por_nombre: 'Chofer Dos' }), t(3, { cliente_nombre: 'Almacén 30', fecha: '2026-12-12' })]

  it('sin filtro, todas y en su orden', () => {
    expect(ids(filtrarTransferencias(lista, SIN_FILTRO_TRANSFERENCIAS))).toEqual([1, 2, 3])
  })

  it('el monto se encuentra como se ve en el banco', () => {
    for (const texto of ['30000', '30.000', '$30.000', '$ 30.000,00', '30000,00']) expect(buscar(lista, texto)).toEqual([1])
    for (const texto of ['1500,50', '1.500,5', '1.500,50']) expect(buscar(lista, texto)).toEqual([2])
  })

  it('un monto con ceros de más no trae otro', () => {
    expect(buscar([t(1, { monto: 1500 })], '150000')).toEqual([])
  })

  it('el número de boleta anda con o sin #', () => {
    expect(buscar(lista, '#102')).toEqual([2])
    expect(buscar(lista, '102')).toEqual([2])
  })

  it('no cambia el orden aunque otra coincida mejor', () => {
    expect(buscar([t(1, { cliente_nombre: 'La Norte' }), t(2, { cliente_nombre: 'Norte' })], 'norte')).toEqual([1, 2])
  })

  it('quién cobró y las fechas se suman a la búsqueda', () => {
    expect(ids(filtrarTransferencias(lista, { texto: '', cobro: 'Chofer Uno', desde: '2026-12-11', hasta: '' }))).toEqual([3])
  })
})

describe('quienesCobraron', () => {
  it('cada uno una vez, por nombre, y el elegido aunque ya no tenga ninguna', () => {
    expect(quienesCobraron([t(1, { cobrado_por_nombre: 'Zoe' }), t(2, { cobrado_por_nombre: 'Ana' }), t(3, { cobrado_por_nombre: 'Zoe' })], '')).toEqual(['Ana', 'Zoe'])
    expect(quienesCobraron([t(1, { cobrado_por_nombre: 'Zoe' })], 'Ana')).toEqual(['Ana', 'Zoe'])
  })
})

describe('puedeElegirse: con plata viva', () => {
  it('no se elige la que ya no tiene cobro (el pago se anuló): «Elegir todas» la sumaba y la marcaba', () => {
    expect(puedeElegirse(t(1), true)).toBe(true)
    expect(puedeElegirse(t(1, { monto_vivo: 0 }), true)).toBe(false)
    expect(puedeElegirse(t(1, { monto_vivo: 0 }), false)).toBe(false)
    // Lo que queda de una recortada, sí.
    expect(puedeElegirse(t(1, { monto_vivo: 200 }), true)).toBe(true)
  })
})

describe('enSuLugar', () => {
  it('sin nada marcado, la lista como vino', () => {
    expect(ids(enSuLugar([t(2), t(1)], [], []))).toEqual([2, 1])
  })

  it('la marcada que el servidor ya no manda sigue en su lugar, dicha «Entró»', () => {
    const filas = enSuLugar([t(1), t(3)], [1, 2, 3], [t(2)])
    expect(ids(filas)).toEqual([1, 2, 3])
    expect(filas[1].estado).toBe('entro')
  })

  it('si el servidor la manda, vale lo del servidor (la deshicieron)', () => {
    expect(enSuLugar([t(2)], [2], [t(2)])[0].estado).toBe('a_verificar')
  })

  it('las nuevas van al final, en el orden del servidor', () => {
    expect(ids(enSuLugar([t(9), t(8), t(1)], [1], []))).toEqual([1, 9, 8])
  })
})

describe('qué se puede', () => {
  it('se elige sólo una a verificar que quien mira puede marcar', () => {
    expect(puedeElegirse(t(1), false)).toBe(true)
    expect(puedeElegirse(t(1, { cobrado_por_mi: true }), false)).toBe(false)
    expect(puedeElegirse(t(1, { cobrado_por_mi: true }), true)).toBe(true)
    expect(puedeElegirse(t(1, { estado: 'no_entro' }), true)).toBe(false)
    expect(puedeElegirse(t(1, { estado: 'entro' }), true)).toBe(false)
  })

  it('un «Entró» lo deshace el admin, salvo que venga de «Apareció la plata»', () => {
    expect(puedeDeshacerEntro(t(1, { estado: 'entro' }), true)).toBe(true)
    expect(puedeDeshacerEntro(t(1, { estado: 'entro' }), false)).toBe(false)
    expect(puedeDeshacerEntro(t(1), true)).toBe(false)
    expect(puedeDeshacerEntro(t(1, { estado: 'entro', decision_revertida: 'chofer' }), true)).toBe(false)
  })
})

describe('textos', () => {
  it('cuántas elegidas y cuánto suman', () => {
    expect(textoElegidas([t(1)], plata)).toBe('1 elegida · $ 1500')
    expect(textoElegidas([t(1), t(2, { monto: 0.1 }), t(3, { monto: 0.2 })], plata)).toBe('3 elegidas · $ 1500.3')
  })

  it('las elegidas que el filtro esconde', () => {
    expect(textoNoSeVen(0)).toBeNull()
    expect(textoNoSeVen(1)).toBe('1 no se ve con este filtro')
    expect(textoNoSeVen(4)).toBe('4 no se ven con este filtro')
  })

  it('lo que se marcó', () => {
    expect(textoMarcadas({ marcadas: [1], yaEstaban: [], noMarcadas: [] })).toBe('1 transferencia marcada «Entró»')
    expect(textoMarcadas({ marcadas: [1, 2], yaEstaban: [3], noMarcadas: [] })).toBe('2 transferencias marcadas «Entró» (1 ya estaba)')
    expect(textoMarcadas({ marcadas: [], yaEstaban: [3, 4], noMarcadas: [] })).toBe('2 transferencias ya estaban en «Entró»')
    expect(textoMarcadas({ marcadas: [], yaEstaban: [], noMarcadas: [{ id: 1, motivo: 'x' }] })).toBeNull()
  })

  it('lo que no se marcó, con el cliente y el motivo; si son muchas, las primeras y cuántas más', () => {
    const no = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, motivo: 'La cobraste vos' }))
    const nombre = (id: number) => `Cliente ${id}`
    expect(textoNoMarcadas([], nombre)).toBeNull()
    expect(textoNoMarcadas(no(1), nombre)).toBe('No se marcó 1. Cliente 1: La cobraste vos')
    expect(textoNoMarcadas(no(2), nombre)).toBe('No se marcaron 2. Cliente 1: La cobraste vos · Cliente 2: La cobraste vos')
    expect(textoNoMarcadas(no(7), nombre)).toMatch(/^No se marcaron 7\. .*Cliente 4: La cobraste vos · y 3 más$/)
  })

  it('quién deshizo el «Entró» y por qué', () => {
    expect(textoEntroDeshecho(t(1))).toBeNull()
    expect(textoEntroDeshecho(t(1, { entro_deshecho_motivo: 'era de otro', entro_deshecho_por_nombre: 'Ana' }))).toBe('Ana deshizo el «Entró»: era de otro')
    expect(textoEntroDeshecho(t(1, { entro_deshecho_motivo: 'era de otro' }))).toBe('Se deshizo el «Entró»: era de otro')
  })
})

describe('leerResultadoEnBloque', () => {
  it('lee la respuesta del server', () => {
    expect(leerResultadoEnBloque({ marcadas: [1, '2'], ya_estaban: [3], no_marcadas: [{ id: 4, motivo: 'La cobraste vos' }] }))
      .toEqual({ marcadas: [1, 2], yaEstaban: [3], noMarcadas: [{ id: 4, motivo: 'La cobraste vos' }] })
  })
  it('sin datos, nada marcado', () => {
    expect(leerResultadoEnBloque(null)).toEqual({ marcadas: [], yaEstaban: [], noMarcadas: [] })
  })
})
