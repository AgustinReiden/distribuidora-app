import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import espejo from './diaDeVenta.espejo.json'
import { ACLARACION_FECHA_DE_VENTA, METAS_POR_ENTREGA_DESDE, VENTA_POR_ENTREGA_DESDE } from './diaDeVenta'

describe('el día de venta (#1891)', () => {
  it('los cortes que se dicen en pantalla son los del espejo', () => {
    expect(VENTA_POR_ENTREGA_DESDE).toBe('1/8/2026')
    expect(METAS_POR_ENTREGA_DESDE).toBe('1/1/2027')
    expect(ACLARACION_FECHA_DE_VENTA).toContain('1/8/2026')
  })

  it('el espejo cubre los dos lados de cada corte', () => {
    for (const corte of [espejo.desde, espejo.metas_desde]) {
      const entregados = espejo.casos.filter(c => c.estado === 'entregado')
      expect(entregados.some(c => c.fecha === corte)).toBe(true)
      expect(entregados.some(c => c.fecha < corte)).toBe(true)
    }
  })

  // Lo que suma venta por período pide `dia_venta`: filtrarlo por `fecha` da otro número que los reportes.
  it.each(['src/hooks/queries/useMetricasQuery.ts', 'src/services/analyticsExport.ts'])('%s no corta los pedidos por `fecha`', ruta => {
    const codigo = readFileSync(ruta, 'utf8')
    const consultas = codigo.split(/\.from\(/).slice(1).filter(c => /^\s*'(pedidos|pedido_items)'/.test(c))
    expect(consultas.length).toBeGreaterThan(0)
    for (const c of consultas) {
      const hastaElFin = c.split('etiqueta:')[0]
      // La tasa de entrega va por la fecha del pedido: un cancelado no tiene entrega.
      if (/\.in\('estado', \['cancelado', 'entregado'\]\)/.test(hastaElFin)) continue
      expect(hastaElFin).not.toMatch(/\.(gte|lte|gt|lt)\('(pedido\.)?fecha'/)
    }
  })

  it('`dia_venta` no se escribe: es una columna computada', () => {
    const ts: string[] = []
    const juntar = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) juntar(p)
        else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) ts.push(p)
      }
    }
    juntar('src')
    for (const f of ts) expect(readFileSync(f, 'utf8')).not.toMatch(/\.(insert|update|upsert)\(\{[^}]*dia_venta/)
  })
})
