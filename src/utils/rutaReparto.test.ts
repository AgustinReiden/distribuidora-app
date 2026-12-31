/** Las cuentas de la parada y de la ruta del chofer, sin pantalla. */
import { describe, expect, it } from 'vitest'
import type { EnCola } from '../lib/colaReparto'
import { borradorDe, borradorVacio, cuentaDe, envioDe, hora, lineasDe, motivoDeCorreccion, plata, propuestaDe, regalosPerdidos, repartoDe, vuelveAlDeposito, type Borrador, type ParadaReparto, type RenglonParada } from './paradaReparto'
import { comoQuedo, siguiente, verRuta, type RutaDelChofer } from './rutaReparto'

const r = (id: number, cantidad: number, precio: number, mas: Partial<RenglonParada> = {}): RenglonParada => ({ id, producto: `P${id}`, cantidad, precio, regalo: false, con_promo: false, ...mas })
function parada(id: number, mas: Partial<ParadaReparto> = {}, detalle: Partial<ParadaReparto['detalle']> = {}): ParadaReparto {
  const renglones = detalle.renglones ?? [r(id * 10, 10, 1000)]
  const total = renglones.reduce((s, x) => s + x.cantidad * x.precio, 0)
  return {
    pedido_id: id, recorrido_id: 7, orden: id, estado_entrega: 'pendiente', cliente_id: id, cliente_nombre: `C${id}`, estado: 'asignado', cobrables: [],
    visto: { boletas: [{ pedido_id: id, total, renglones: [] }], pagos: [] },
    detalle: { direccion: 'Calle 1', aclaracion: null, telefono: null, latitud: null, longitud: null, horario: null, nota: null, canal: 'app', tipo_factura: 'ZZ', total, pagado: 0, canje: null, ...detalle, renglones },
    parada_id: null, resultado: null, entrega: null, cobro: null, cargado: null, correccion: null, ...mas,
  }
}
const d = (mas: Partial<Borrador>): Borrador => ({ ...borradorVacio(), ...mas })

it('qué dice la corrección que estuvo mal: lo que cambió, y de un «no se entregó» nunca que fue la plata', () => {
  const p = parada(1)
  const todo = propuestaDe(p, d({ efectivo: 10000 }))
  const cerrado = propuestaDe(p, d({ motivo: 'cerrado' }))
  expect(motivoDeCorreccion(todo, propuestaDe(p, d({ efectivo: 9000, resto: 'debe' })))).toBe('plata')
  expect(motivoDeCorreccion(todo, propuestaDe(p, d({ efectivo: 9000, rechazo: { 10: 1 } })))).toBe('mercaderia')
  expect(motivoDeCorreccion(todo, cerrado)).toBe('no_se_entrego')
  expect(motivoDeCorreccion(cerrado, todo)).toBe('si_se_entrego')
  expect(motivoDeCorreccion(cerrado, propuestaDe(p, d({ motivo: 'ausente' })))).toBe('no_se_entrego')
})

describe('los regalos que se pierden, con la regla de la promoción', () => {
  const regalo = { regalo: true, con_promo: true }
  const promo = (compra: number, bonif: number, ventas: number[], regalos: number[]) => ({ compra, bonif, ventas, regalos })
  const con = (renglones: RenglonParada[], promos: ReturnType<typeof promo>[]): ParadaReparto => parada(1, {}, { renglones, promos })

  it.each<[string, number, number]>([['deja 9 de 10: pierde el único', 1, 1], ['no rechaza nada: se lo queda', 0, 0]])('%s', (_, rechaza, pierde) => {
    const p = con([r(1, 10, 9000, { con_promo: true }), r(2, 1, 0, regalo)], [promo(10, 1, [1], [2])])
    expect(regalosPerdidos(p, d({ rechazo: { 1: rechaza } }))[2] ?? 0).toBe(pierde)
  })
  it('25 con 1 cada 10 lleva 2; si deja 21 los conserva y si deja 19 pierde uno', () => {
    const p = con([r(1, 25, 100, { con_promo: true }), r(2, 2, 0, regalo)], [promo(10, 1, [1], [2])])
    expect(regalosPerdidos(p, d({ rechazo: { 1: 4 } }))).toEqual({})
    expect(regalosPerdidos(p, d({ falto: { 1: 6 } }))).toEqual({ 2: 1 })
  })
  it('suma los productos de la promoción, y si le habían dado de menos no saca de más', () => {
    const p = con([r(1, 6, 100, { con_promo: true }), r(3, 4, 100, { con_promo: true }), r(2, 1, 0, regalo)], [promo(5, 1, [1, 3], [2])])
    // Le tocaban 2 y tiene 1: con 5 le sigue tocando 1.
    expect(regalosPerdidos(p, d({ rechazo: { 1: 5 } }))).toEqual({})
    expect(regalosPerdidos(p, d({ rechazo: { 1: 6 } }))).toEqual({ 2: 1 })
  })
})

describe('cuánto es', () => {
  it('una boleta con un pago de antes cobra lo que falta, y si pagó de más lo dice', () => {
    const p = parada(1, {}, { pagado: 9500 })
    expect(cuentaDe(p)).toMatchObject({ total: 10000, falta: 500, pagoDeMas: 0 })
    expect(cuentaDe(p, d({ rechazo: { 10: 1 } }))).toMatchObject({ total: 9000, falta: 0, pagoDeMas: 500 })
  })
  it('una terminada se cuenta con lo que llevaba y lo que tenía pago antes, con el envío', () => {
    const p = parada(1, { parada_id: 5, resultado: 'entregado', cobro: { estado: 'cobrado', monto: 8300 } }, { total: 8300, pagado: 8300, pagado_antes: 0, cargo_envio: 300 })
    expect(cuentaDe(p, d({ rechazo: { 10: 2 } }))).toMatchObject({ total: 8300, falta: 8300, deja: 8, lleva: 10 })
  })
  it('al centavo, sin arrastrar decimales', () => {
    const p = parada(1, {}, { renglones: [r(1, 3, 33.33), r(2, 1, 0.1)] })
    expect(cuentaDe(p, d({ rechazo: { 1: 1 } })).falta).toBe(66.76)
    expect(plata(66.76)).toMatch(/66,76/)
  })
  it('lo de más paga lo viejo, el redondeo va último y lo demás queda a favor', () => {
    const p = parada(1, { cobrables: [{ pedido_id: 9, fecha: '2026-12-01', debe: 2000 }, { pedido_id: 1, fecha: '2027-01-04', debe: 10000 }] })
    expect(repartoDe(p, d({ efectivo: 11000 }), 70)).toEqual({ debe: 0, redondeo: 0, aLoViejo: 1000, aFavor: 0 })
    expect(repartoDe(p, d({ efectivo: 12050 }), 70)).toEqual({ debe: 0, redondeo: 50, aLoViejo: 2000, aFavor: 0 })
    expect(repartoDe(p, d({ efectivo: 13000 }), 70)).toEqual({ debe: 0, redondeo: 0, aLoViejo: 2000, aFavor: 1000 })
    expect(repartoDe(p, d({ efectivo: 9950 }), 70)).toEqual({ debe: 0, redondeo: -50, aLoViejo: 0, aFavor: 0 })
    expect(repartoDe(p, d({ otro: 9950, resto: 'transferencia' }), 70)).toMatchObject({ debe: 50, redondeo: 0 })
  })
})

describe('lo que se manda', () => {
  it('lo roto, lo vencido y lo que faltó van con su motivo, y el resto debe', () => {
    const p = parada(1, {}, { renglones: [r(1, 5, 100), r(2, 5, 100), r(3, 5, 100)] })
    const x = d({ rechazo: { 1: 1, 2: 2 }, falto: { 2: 1, 3: 1 }, como: { 1: 'roto', 2: 'vencido' }, resto: 'debe' })
    expect(propuestaDe(p, x)).toMatchObject({ resultado: 'entregado', cobro: { tipo: 'queda_debiendo' }, no_entregado: [
      { pedido_item_id: 1, cantidad: 1, motivo: 'roto' }, { pedido_item_id: 2, cantidad: 2, motivo: 'vencido' }, { pedido_item_id: 2, cantidad: 1, motivo: 'falto' }, { pedido_item_id: 3, cantidad: 1, motivo: 'falto' },
    ] })
  })
  it('si no se entregó no lleva ni renglones ni plata, aunque antes los hubiera marcado', () => {
    expect(propuestaDe(parada(1), d({ motivo: 'cerrado', rechazo: { 10: 3 }, efectivo: 500 }))).toMatchObject({ resultado: 'no_entregado', no_entregado: [], cobro: { tipo: 'nada' } })
  })
  it('lo cargado vuelve a ser el mismo borrador, y el mismo envío', () => {
    const p = parada(1)
    for (const x of [d({ rechazo: { 10: 2 }, como: { 10: 'roto' }, efectivo: 5000, otro: 1000, resto: 'cheque', tocado: true }), d({ hoja: true, tocado: true }), d({ resto: 'debe', tocado: true })]) {
      const envio = envioDe(p, x, new Date('2027-01-04T13:00:00Z'))
      expect(propuestaDe(p, borradorDe(envio))).toEqual(propuestaDe(p, x))
    }
  })
})

describe('qué vuelve al depósito', () => {
  it('lo que rechazó, los regalos que perdió y lo que no se entregó; lo que faltó no', () => {
    const p = parada(1, {}, { renglones: [r(1, 10, 100, { producto: 'Cola', con_promo: true }), r(2, 1, 0, { producto: 'Cola', regalo: true, con_promo: true }), r(3, 4, 50, { producto: 'Agua' })] })
    const otra = parada(2, {}, { renglones: [r(4, 3, 50, { producto: 'Agua' })] })
    expect(vuelveAlDeposito([{ parada: p, borrador: d({ rechazo: { 1: 2 }, falto: { 3: 1 } }) }, { parada: otra, borrador: d({ motivo: 'cerrado' }) }]))
      .toEqual([{ producto: 'Cola', cantidad: 3 }, { producto: 'Agua', cantidad: 3 }])
  })
  it('lo roto va aparte, y de un cambio vuelve lo que se retiró', () => {
    const canje = parada(3, {}, { canal: 'cambio', renglones: [], canje: { retira: 'Naranja', retira_cantidad: 2, deja: 'Naranja', deja_cantidad: 2, observaciones: null } })
    expect(vuelveAlDeposito([{ parada: parada(1), borrador: d({ rechazo: { 10: 1 }, como: { 10: 'roto' } }) }, { parada: canje, borrador: d({}) }]))
      .toEqual([{ producto: 'P10 (roto)', cantidad: 1 }, { producto: 'Naranja (del cambio)', cantidad: 2 }])
  })
})

describe('la ruta', () => {
  const ruta = (paradas: ParadaReparto[], tarde: number[] = []): RutaDelChofer => ({ fecha: '2027-01-04', margen: 70, paradas, preparadaEn: null, tarde })
  const enCola = (id: number, mas: Partial<EnCola> = {}): EnCola => ({
    id: id * 100, clave: `k${id}`, usuario: 'u', sucursal: 1, tipo: 'parada', pedido_id: id, parada: parada(id), envio: envioDe(parada(id), d({ efectivo: 10000 }), new Date('2027-01-04T13:00:00Z')),
    estado: 'pendiente', error: null, respuesta: null, ...mas,
  } as EnCola)

  it('lo terminado en el teléfono manda sobre lo que dice la oficina', () => {
    const { deHoy } = verRuta(ruta([parada(1), parada(2)]), [enCola(1)], 1)
    expect(deHoy.map(x => [x.quedo, x.salida])).toEqual([['terminada', 'pendiente'], [null, null]])
    expect(comoQuedo(deHoy[0], 70)).toMatch(/10\.000 en efectivo/)
  })
  it('lo de otra sucursal o de otro día se ve aparte mientras no haya salido', () => {
    const deAyer = { ...parada(1), recorrido_id: 6 }
    const { deHoy, deAntes } = verRuta(ruta([parada(1)]), [enCola(1, { sucursal: 2 }), enCola(1, { id: 5, parada: deAyer, estado: 'rechazada' }), enCola(8), enCola(9, { estado: 'enviada' })], 1)
    expect(deHoy[0].quedo).toBeNull()
    expect(deAntes.map(x => [x.id, x.sucursal, x.parada.pedido_id])).toEqual([[-100, 2, 1], [-5, 1, 1], [-800, 1, 8]])
  })
  it('una que resolvió la oficina no tiene corrección que mostrar, y si había pedido una dice que no salió', () => {
    const resuelta = enCola(1, { estado: 'resuelta', resolucion: 'La cargué a mano' })
    const correccion = { ...enCola(1, { id: 101, clave: 'c1', estado: 'resuelta' }), tipo: 'correccion', de: resuelta.clave, envio: { parada_id: null, motivo: 'no_era_esta', nota: null, propuesta: null } } as EnCola
    const [sola] = verRuta(ruta([parada(1)]), [resuelta], 1).deHoy
    const [con] = verRuta(ruta([parada(1)]), [resuelta, correccion], 1).deHoy
    expect([sola.correccion, sola.correccionSinSalir, con.correccion, con.correccionSinSalir]).toEqual([null, false, null, true])
  })
  it('la que sigue: la próxima de la ruta, después las que saltó y al final las de más tarde', () => {
    const { deHoy } = verRuta(ruta([1, 2, 3, 4].map(i => parada(i)), [2]), [enCola(3)], 1)
    expect(siguiente(deHoy, null)?.id).toBe(1)
    expect(siguiente(deHoy, 3)?.id).toBe(4)
    expect(siguiente(deHoy, 4)?.id).toBe(1)
    const casi = verRuta(ruta([1, 2, 3].map(i => parada(i)), [2]), [enCola(1), enCola(3)], 1).deHoy
    expect(siguiente(casi, 3)?.id).toBe(2)
    expect(siguiente(casi, 2)?.id).toBe(2)
    expect(siguiente(verRuta(ruta([parada(1)]), [enCola(1)], 1).deHoy, 1)).toBeNull()
  })
  it('en «Vas a anotar» nunca dice cobrado, ni aunque pague de más', () => {
    const p = parada(1, { cobrables: [{ pedido_id: 9, fecha: '2026-12-01', debe: 2000 }] })
    expect(JSON.stringify(lineasDe(p, d({ efectivo: 13000 }), 70))).not.toMatch(/cobrad/i)
  })
})

it('la hora se dice como en la hoja, con el día argentino', () => {
  expect(['2027-01-04T13:05:00Z', '2027-01-04T20:20:00Z', '2027-01-04T03:00:00Z'].map(hora)).toEqual(['10:05', '17:20', '00:00'])
})
