import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fixture from './unidadCompra.espejo.json'
import { convertirRenglonFactura } from './unidadCompra'

/**
 * PARIDAD DE LA UNIDAD DE COMPRA (#1775), lado TypeScript.
 *
 * La conversión de un renglón de la factura a unidades de stock está escrita dos veces:
 * `_compra_convertir_renglones` en el server (mig 590, la que vale) y `convertirRenglonFactura`
 * acá. Las dos corren los MISMOS casos de `unidadCompra.espejo.json`: este archivo el TS, y el
 * ensayo `scripts/test-unidad-compra-1775.sql` el SQL (en el job sql-local), con la tabla copiada
 * entre sus marcas. Este test además falla si la copia del ensayo no es la del JSON.
 */
interface CasoEspejo {
  caso: string
  cantidad_factura: number
  precio_factura: number
  unidades_factura: number
  unidades_stock: number
  cantidad: number | null
  costo_unitario: number | null
  motivo?: 'no_entero' | 'costo_cero'
}

const casos = (fixture as { casos: CasoEspejo[] }).casos
const ENSAYO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/test-unidad-compra-1775.sql')

describe('espejo de _compra_convertir_renglones', () => {
  it.each(casos.map(c => [c.caso, c] as const))('%s', (_caso, c) => {
    const r = convertirRenglonFactura({
      cantidadFactura: c.cantidad_factura,
      precioFactura: c.precio_factura,
      unidadesFactura: c.unidades_factura,
      unidadesStock: c.unidades_stock,
    })
    if (c.cantidad == null) {
      expect(r).toEqual({ ok: false, motivo: c.motivo })
      return
    }
    expect(r).toMatchObject({ ok: true, cantidad: c.cantidad, costoUnitario: c.costo_unitario })
  })

  it('el ensayo SQL trae la misma tabla que el JSON', () => {
    const sql = fs.readFileSync(ENSAYO, 'utf8')
    const m = sql.match(/-- espejo:desde\r?\n([\s\S]*?)\r?\n\s*-- espejo:hasta/)
    expect(m, 'faltan las marcas espejo:desde / espejo:hasta en el ensayo').not.toBeNull()
    const filas = [...m![1].matchAll(/\((\d+), ([\d.]+), (\d+), (\d+), (\w+|[\d.]+), (\w+|[\d.]+)\)/g)]
      .map(f => f.slice(1).map(v => (v === 'NULL' ? null : Number(v))))
    expect(filas).toEqual(casos.map(c => [
      c.cantidad_factura, c.precio_factura, c.unidades_factura, c.unidades_stock, c.cantidad, c.costo_unitario,
    ]))
  })

  it('rechaza lo que no es una razón de enteros', () => {
    expect(convertirRenglonFactura({ cantidadFactura: 1, precioFactura: 1, unidadesFactura: 0, unidadesStock: 12 }).ok).toBe(false)
    expect(convertirRenglonFactura({ cantidadFactura: 1.5, precioFactura: 1, unidadesFactura: 1, unidadesStock: 12 }).ok).toBe(false)
    expect(convertirRenglonFactura({ cantidadFactura: 1, precioFactura: -1, unidadesFactura: 1, unidadesStock: 12 }).ok).toBe(false)
    expect(convertirRenglonFactura({ cantidadFactura: 1, precioFactura: 1, unidadesFactura: 1, unidadesStock: 10000 }).ok).toBe(false)
  })
})
