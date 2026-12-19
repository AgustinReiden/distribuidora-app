import { describe, it, expect, beforeEach } from 'vitest'
import { claveBorradorCompra, olvidarBorradoresDeOtrosUsuarios } from './borradorCompraClaves'

describe('olvidarBorradoresDeOtrosUsuarios', () => {
  beforeEach(() => localStorage.clear())

  it('borra los borradores de compra de otros usuarios y conserva los del que entra', () => {
    localStorage.setItem(claveBorradorCompra(1, 'user-A'), 'a1')
    localStorage.setItem(claveBorradorCompra(2, 'user-A'), 'a2')
    localStorage.setItem(claveBorradorCompra(1, 'user-B'), 'b1')
    localStorage.setItem(claveBorradorCompra(1, 'xuser-A'), 'x1')

    olvidarBorradoresDeOtrosUsuarios('user-A')

    // Los de A se conservan (no se borran al cerrar sesión), en todas sus sucursales.
    expect(localStorage.getItem(claveBorradorCompra(1, 'user-A'))).toBe('a1')
    expect(localStorage.getItem(claveBorradorCompra(2, 'user-A'))).toBe('a2')
    expect(localStorage.getItem(claveBorradorCompra(1, 'user-B'))).toBeNull()
    expect(localStorage.getItem(claveBorradorCompra(1, 'xuser-A'))).toBeNull()
  })

  it('no toca otras claves', () => {
    localStorage.setItem('distribuidora_sucursal_activa', '3')
    localStorage.setItem(claveBorradorCompra(1, 'user-B'), 'b1')

    olvidarBorradoresDeOtrosUsuarios('user-A')

    expect(localStorage.getItem('distribuidora_sucursal_activa')).toBe('3')
  })
})
