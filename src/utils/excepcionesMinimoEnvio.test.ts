import { describe, it, expect } from 'vitest'
import fixture from './excepcionesMinimoEnvio.espejo.json'
import {
  avisoMarcasDelCliente,
  cargoEnvioConExcepcion,
  excepcionesDelPedido,
  faltaMotivoExcepcion,
  leyendasExcepcionPedido,
  motivoRechazoMinimoConExcepcion,
  payloadExcepcionVenta,
  type ModoMinimoPedido,
} from './montoMinimo'

/**
 * Excepciones a la compra mínima y al cargo de envío (#1656, D4a): por cliente (dos marcas) y
 * por venta (sólo admin, con motivo). Espejo de `crear_pedido_completo` y del bot.
 */

describe('excepcionesDelPedido (tabla de casos)', () => {
  const sinNada = { cliente: null, excepcionVenta: null }

  it('sin marcas ni excepción de venta: nada se exceptúa', () => {
    expect(excepcionesDelPedido({ ...sinNada, esAdmin: true })).toMatchObject({
      sinMinimo: false, sinEnvio: false, origenMinimo: null, origenEnvio: null,
    })
  })

  it('las marcas del cliente rigen para cualquier rol, cada una por separado', () => {
    const soloMinimo = excepcionesDelPedido({ cliente: { sin_compra_minima: true }, esAdmin: false })
    expect(soloMinimo).toMatchObject({ sinMinimo: true, sinEnvio: false, origenMinimo: 'cliente' })
    const soloEnvio = excepcionesDelPedido({ cliente: { sin_cargo_envio: true }, esAdmin: false })
    expect(soloEnvio).toMatchObject({ sinMinimo: false, sinEnvio: true, origenEnvio: 'cliente' })
  })

  it('la venta exceptuada por el admin: del mínimo, del envío o de los dos', () => {
    const min = excepcionesDelPedido({ excepcionVenta: { minimo: true }, esAdmin: true })
    expect(min).toMatchObject({ sinMinimo: true, sinEnvio: false, origenMinimo: 'venta', porVentaMinimo: true })
    const env = excepcionesDelPedido({ excepcionVenta: { envio: true }, esAdmin: true })
    expect(env).toMatchObject({ sinMinimo: false, sinEnvio: true, origenEnvio: 'venta', porVentaEnvio: true })
    const ambas = excepcionesDelPedido({ excepcionVenta: { minimo: true, envio: true }, esAdmin: true })
    expect(ambas).toMatchObject({ sinMinimo: true, sinEnvio: true })
  })

  it('un no admin no exceptúa la venta (el server lo rechazaría)', () => {
    const r = excepcionesDelPedido({ excepcionVenta: { minimo: true, envio: true }, esAdmin: false })
    expect(r).toMatchObject({ sinMinimo: false, sinEnvio: false, porVentaMinimo: false, porVentaEnvio: false })
  })

  it('el cliente prima: lo que ya trae no se anota como excepción de la venta', () => {
    const r = excepcionesDelPedido({
      cliente: { sin_compra_minima: true },
      excepcionVenta: { minimo: true, envio: true },
      esAdmin: true,
    })
    expect(r).toMatchObject({
      origenMinimo: 'cliente', porVentaMinimo: false,
      origenEnvio: 'venta', porVentaEnvio: true,
    })
  })

  it('un vale blanco no tiene mínimo ni envío: no se exceptúa nada', () => {
    const r = excepcionesDelPedido({
      cliente: { sin_compra_minima: true, sin_cargo_envio: true },
      excepcionVenta: { minimo: true, envio: true },
      esAdmin: true,
      esVB: true,
    })
    expect(r).toMatchObject({ sinMinimo: false, sinEnvio: false, porVentaMinimo: false, porVentaEnvio: false })
  })

  it('«sin envío» no saca el mínimo y «sin mínimo» no saca el envío', () => {
    const regla = { modo: 'cargo' as ModoMinimoPedido, montoMinimo: 15000, montoEnvioGratis: 0, cargoEnvio: 500 }
    const sinMin = excepcionesDelPedido({ excepcionVenta: { minimo: true }, esAdmin: true })
    expect(cargoEnvioConExcepcion(3000, regla, sinMin)).toBe(500)
    const bloquear = { ...regla, modo: 'bloquear' as ModoMinimoPedido, montoMinimo: 5000 }
    const sinEnv = excepcionesDelPedido({ excepcionVenta: { envio: true }, esAdmin: true })
    expect(motivoRechazoMinimoConExcepcion(3000, bloquear, sinEnv)).not.toBeNull()
  })

  it('D4d: la venta exceptuada sólo del mínimo paga el envío en escalas; con las dos, no', () => {
    const escalas = { modo: 'escalas' as ModoMinimoPedido, montoMinimo: 10000, montoEnvioGratis: 30000, cargoEnvio: 500 }
    const sinMin = excepcionesDelPedido({ excepcionVenta: { minimo: true }, esAdmin: true })
    expect(motivoRechazoMinimoConExcepcion(4000, escalas, sinMin)).toBeNull()
    expect(cargoEnvioConExcepcion(4000, escalas, sinMin)).toBe(500)
    const ambas = excepcionesDelPedido({ excepcionVenta: { minimo: true, envio: true }, esAdmin: true })
    expect(cargoEnvioConExcepcion(4000, escalas, ambas)).toBe(0)
  })
})

describe('motivo y payload de la excepción de la venta', () => {
  it('con la venta exceptuada el motivo es obligatorio (vacío o en blanco falta)', () => {
    const exc = excepcionesDelPedido({ excepcionVenta: { envio: true }, esAdmin: true })
    expect(faltaMotivoExcepcion(exc, '')).toBe(true)
    expect(faltaMotivoExcepcion(exc, '   ')).toBe(true)
    expect(faltaMotivoExcepcion(exc, undefined)).toBe(true)
    expect(faltaMotivoExcepcion(exc, 'Cliente de la zona norte')).toBe(false)
  })

  it('sin excepción de venta no se pide motivo, ni siquiera con marcas del cliente', () => {
    const exc = excepcionesDelPedido({ cliente: { sin_cargo_envio: true }, excepcionVenta: { envio: true }, esAdmin: true })
    expect(faltaMotivoExcepcion(exc, '')).toBe(false)
    expect(payloadExcepcionVenta(exc, '')).toBeUndefined()
  })

  it('el payload lleva sólo lo que la venta agrega, con el motivo sin espacios de los bordes', () => {
    const exc = excepcionesDelPedido({ cliente: { sin_compra_minima: true }, excepcionVenta: { minimo: true, envio: true }, esAdmin: true })
    expect(payloadExcepcionVenta(exc, '  Promo del dueño ')).toEqual({ minimo: false, envio: true, motivo: 'Promo del dueño' })
  })

  it('un no admin no manda nada', () => {
    const exc = excepcionesDelPedido({ excepcionVenta: { minimo: true, motivo: 'x' }, esAdmin: false })
    expect(payloadExcepcionVenta(exc, 'x')).toBeUndefined()
  })
})

describe('avisos y leyendas', () => {
  it('el aviso de las marcas del cliente', () => {
    expect(avisoMarcasDelCliente({})).toBeNull()
    expect(avisoMarcasDelCliente(null)).toBeNull()
    expect(avisoMarcasDelCliente({ sin_compra_minima: true })).toBe('Este cliente no tiene compra mínima.')
    expect(avisoMarcasDelCliente({ sin_cargo_envio: true })).toBe('Este cliente no paga envío.')
    expect(avisoMarcasDelCliente({ sin_compra_minima: true, sin_cargo_envio: true }))
      .toBe('Este cliente no tiene compra mínima y no paga envío.')
  })

  it('las leyendas del pedido guardado', () => {
    expect(leyendasExcepcionPedido({})).toEqual([])
    expect(leyendasExcepcionPedido({ excepcion_envio: 'cliente' })).toEqual(['Sin envío (cliente)'])
    expect(leyendasExcepcionPedido({ excepcion_minimo: 'venta', excepcion_envio: 'venta', excepcion_motivo: 'Cortesía' })).toEqual([
      'Sin compra mínima: exceptuado por el admin — Cortesía',
      'Sin envío: exceptuado por el admin — Cortesía',
    ])
  })
})

describe('espejo con el bot: excepciones por cliente', () => {
  for (const c of fixture.cliente) {
    it(c.caso, () => {
      const regla = {
        modo: c.regla.modo as ModoMinimoPedido,
        montoMinimo: c.regla.monto_minimo,
        montoEnvioGratis: c.regla.monto_envio_gratis,
        cargoEnvio: c.regla.cargo_envio,
      }
      const exc = excepcionesDelPedido({ cliente: c.cliente, esAdmin: false })
      expect(motivoRechazoMinimoConExcepcion(c.total, regla, exc) !== null).toBe(c.esperado.rechaza)
      expect(cargoEnvioConExcepcion(c.total, regla, exc)).toBe(c.esperado.cargo)
    })
  }
})
