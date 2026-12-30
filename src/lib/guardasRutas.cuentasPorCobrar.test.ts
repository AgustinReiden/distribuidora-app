/** El encargado ve toda la deuda de su sucursal (decisión del dueño, 29/12/2026), sin entrar a los otros reportes. */
import { describe, expect, it } from 'vitest'
import { destinoDeRuta, puedeEntrar, type FlagsRutas, type RutaGuardada } from './guardasRutas'

const NADIE: FlagsRutas = { isAdmin: false, isPreventista: false, isEncargado: false, isDeposito: false, isTransportista: false }
const RUTA = '/cuentas-por-cobrar' as RutaGuardada
const entra = (rol: Partial<FlagsRutas>) => { try { return puedeEntrar(RUTA, { ...NADIE, ...rol }) } catch { return 'la ruta no existe' } }

describe('/cuentas-por-cobrar', () => {
  it('entran el admin y el encargado', () => {
    expect(entra({ isEncargado: true })).toBe(true)
    expect(entra({ isAdmin: true })).toBe(true)
  })
  it.each([['preventista', { isPreventista: true }], ['chofer', { isTransportista: true }], ['depósito', { isDeposito: true }]])(
    '%s no entra', (_rol, flags) => { expect(entra(flags)).toBe(false) })
  it('los otros reportes siguen siendo sólo del admin', () => {
    expect(puedeEntrar('/reportes', { ...NADIE, isEncargado: true })).toBe(false)
    expect(destinoDeRuta('/reportes', { ...NADIE, isEncargado: true })).toBe('/pedidos')
  })
})
