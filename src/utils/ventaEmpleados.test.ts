import { describe, it, expect } from 'vitest'
import {
  FILTRO_EMPLEADOS_DEFAULT,
  filasPreventistasSegunEmpleados,
  filtroEmpleadosDe,
  sacaEmpleados,
  textoVentaEmpleadosMetas,
  vendedoresGerencialSegunEmpleados,
} from './ventaEmpleados'

describe('ventaEmpleados (#1727)', () => {
  it('por defecto la venta a empleados se cuenta (decisión del dueño)', () => {
    expect(FILTRO_EMPLEADOS_DEFAULT).toBe('incluir')
    expect(sacaEmpleados(FILTRO_EMPLEADOS_DEFAULT)).toBe(false)
    expect(sacaEmpleados(undefined)).toBe(false)
  })

  it('el texto de la línea sale de la configuración; null es «según cada sucursal»', () => {
    expect(textoVentaEmpleadosMetas(false)).toBe('no cuenta para metas')
    expect(textoVentaEmpleadosMetas(true)).toBe('cuenta para metas, salvo lo pagado con adelanto')
    expect(textoVentaEmpleadosMetas(null)).toBe('según la configuración de cada sucursal')
    expect(textoVentaEmpleadosMetas(undefined)).toBe('no cuenta para metas')
  })

  it('filtroEmpleadosDe: sólo «sacar» saca; lo demás es el default', () => {
    expect(filtroEmpleadosDe('sacar')).toBe('sacar')
    expect(filtroEmpleadosDe('incluir')).toBe('incluir')
    expect(filtroEmpleadosDe('otra cosa')).toBe('incluir')
    expect(filtroEmpleadosDe(null)).toBe('incluir')
  })

  describe('Por Preventista', () => {
    // $ 100.000 a clientes y $ 10.000 a un empleado (2 boletas); P2 sólo le vendió a empleados.
    const filas = [
      { id: 'p1', totalVentas: 110000, cantidadPedidos: 5, totalPagado: 90000, totalPendiente: 20000, ventasEmpleados: 10000, pedidosEmpleados: 2 },
      { id: 'p2', totalVentas: 2000, cantidadPedidos: 1, totalPagado: 2000, totalPendiente: 0, ventasEmpleados: 2000, pedidosEmpleados: 1 },
      { id: 'p3', totalVentas: 500.3, cantidadPedidos: 1, totalPagado: 0, totalPendiente: 500.3 },
    ]

    it('por defecto devuelve las mismas filas', () => {
      expect(filasPreventistasSegunEmpleados(filas, 'incluir')).toBe(filas)
    })

    it('sacándola quita la venta y las boletas a empleados, no toca Pagado ni Pendiente, y saca a quien sólo vendió a empleados', () => {
      const r = filasPreventistasSegunEmpleados(filas, 'sacar')
      expect(r.map((f) => [f.id, f.totalVentas, f.cantidadPedidos, f.totalPagado, f.totalPendiente])).toEqual([
        ['p1', 100000, 3, 90000, 20000],
        ['p3', 500.3, 1, 0, 500.3],
      ])
    })
  })

  describe('el gerencial', () => {
    // El ejemplo del dueño: $ 110.000 de venta con $ 10.000 a un empleado; $ 30.000 de margen, $ 2.000 de esa venta.
    const v = [{
      id: 'p1', venta: 110000, pedidos: 5, margen_comercial: 30000, bonif: 500, venta_real: 100000, margen_real: 25000,
      venta_sin_costo: 1000,
      venta_empleados: 10000, pedidos_empleados: 1, margen_comercial_empleados: 2000, bonif_empleados: 100,
      venta_real_empleados: 9000, margen_real_empleados: 1500, venta_sin_costo_empleados: 0,
    }]

    it('por defecto devuelve los mismos vendedores', () => {
      expect(vendedoresGerencialSegunEmpleados(v, 'incluir')).toBe(v)
    })

    it('sacándola bajan juntos la venta, los pedidos, el margen y la bonificación', () => {
      const [r] = vendedoresGerencialSegunEmpleados(v, 'sacar')
      expect(r).toMatchObject({
        venta: 100000, pedidos: 4, margen_comercial: 28000, bonif: 400, venta_real: 91000, margen_real: 23500, venta_sin_costo: 1000,
      })
    })

    it('quien sólo le vendió a empleados queda en 0 (la fila sigue: su comisión no cambia); una respuesta sin los campos nuevos no cambia', () => {
      const soloEmpleados = [{ venta: 2000, pedidos: 1, margen_comercial: 800, bonif: 0, venta_empleados: 2000, pedidos_empleados: 1, margen_comercial_empleados: 800 }]
      expect(vendedoresGerencialSegunEmpleados(soloEmpleados, 'sacar')).toEqual([
        { venta: 0, pedidos: 0, margen_comercial: 0, bonif: 0, venta_empleados: 2000, pedidos_empleados: 1, margen_comercial_empleados: 800 },
      ])
      const viejo = [{ venta: 2000, pedidos: 1, margen_comercial: 800, bonif: 0 }]
      expect(vendedoresGerencialSegunEmpleados(viejo, 'sacar')).toEqual(viejo)
    })
  })
})
