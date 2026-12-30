import { describe, it, expect } from 'vitest'
import { errorDeCopia, finDeMesISO, moverMes, nombreMes, prepararCopiaMetas, separarMetasDeLaCopia, type DatosCopia, type MetaOrigen } from './copiaMetas'

const meta = (id: number, extra: Partial<MetaOrigen> = {}): MetaOrigen => ({
  id, preventista_id: 'ana', periodo: '2026-12-01', periodo_fin: '2026-12-31', tipo_meta: 'facturacion',
  marca_id: null, categoria_id: null, producto_ids: null, valor_objetivo: 100, ...extra,
})

const datos = (extra: Partial<DatosCopia>): DatosCopia => ({
  origen: [],
  destino: [],
  personas: [{ id: 'ana', nombre: 'Ana', rol: 'preventista', activo: true, enSucursal: true }],
  marcas: [],
  categorias: [],
  productos: [
    { id: 1, nombre: 'Agua', activo: true },
    { id: 2, nombre: 'Jugo', activo: false },
    { id: 3, nombre: 'Soda', activo: false },
  ],
  ...extra,
})

const motivos = (d: DatosCopia) => prepararCopiaMetas(d, '2027-01-01').noSeCopian.map(m => m.motivo)

describe('meses', () => {
  it('pasa de año en los dos sentidos y da el último día, también en febrero', () => {
    expect(moverMes('2027-01-01', -1)).toBe('2026-12-01')
    expect(moverMes('2026-12-01', 1)).toBe('2027-01-01')
    expect(finDeMesISO('2027-02-01')).toBe('2027-02-28')
    expect(finDeMesISO('2028-02-01')).toBe('2028-02-29')
    expect(nombreMes('2027-01-01')).toBe('enero')
  })
})

describe('errorDeCopia', () => {
  it('si la base abortó la copia por cruzarse con otra escritura, dice que no se guardó nada y que se reintente', () => {
    for (const code of ['40P01', '40001', '55P03']) {
      const e = errorDeCopia({ code, message: 'deadlock detected' })
      expect(e.message).toBe('No se guardó nada: se cruzó con otra carga de objetivos. Volvé a tocar Guardar.')
      expect(e.code).toBe(code)
    }
  })

  it('el motivo del server llega como está, y un corte sin código se lee como falta de señal', () => {
    expect(errorDeCopia({ code: 'P0001', message: 'No se guardó nada: Ana no está en esta sucursal' }).message)
      .toBe('No se guardó nada: Ana no está en esta sucursal')
    expect(errorDeCopia({ message: 'TypeError: Failed to fetch' }).message).toMatch(/^Sin conexión/)
  })
})

describe('separarMetasDeLaCopia', () => {
  it('parte por mes y junta sin repetir lo que hay que ir a leer, sólo de las de origen', () => {
    const r = separarMetasDeLaCopia([
      meta(1, { marca_id: 'm1', producto_ids: [1, 2] }),
      meta(2, { categoria_id: 'c1', producto_ids: [2, 3] }),
      meta(3, { preventista_id: 'beto', periodo: '2027-01-01', periodo_fin: '2027-01-31', marca_id: 'm9' }),
    ], '2027-01-01')
    expect(r.origen.map(m => m.id)).toEqual([1, 2])
    expect(r.destino.map(m => m.id)).toEqual([3])
    expect(r.personaIds).toEqual(['ana'])
    expect(r.marcaIds).toEqual(['m1'])
    expect(r.categoriaIds).toEqual(['c1'])
    expect(r.productoIds).toEqual([1, 2, 3])
  })
})

describe('prepararCopiaMetas', () => {
  it('una meta ya cargada en el destino no se ofrece; una quincena en el destino no cuenta como cargada', () => {
    const enero = { periodo: '2027-01-01', periodo_fin: '2027-01-31' }
    expect(motivos(datos({ origen: [meta(1)], destino: [meta(9, enero)] }))).toEqual(['Ya está en enero'])
    const quincena = { periodo: '2027-01-01', periodo_fin: '2027-01-15' }
    expect(prepararCopiaMetas(datos({ origen: [meta(1)], destino: [meta(9, quincena)] }), '2027-01-01').aCopiar).toHaveLength(1)
  })

  it('la que ya es admin o preventista se copia; con otro rol no', () => {
    const persona = (rol: string) => [{ id: 'ana', nombre: 'Ana', rol, activo: true, enSucursal: true }]
    expect(motivos(datos({ origen: [meta(1)], personas: persona('admin') }))).toEqual([])
    expect(motivos(datos({ origen: [meta(1)], personas: persona('encargado') }))).toEqual(['ya no es preventista'])
    expect(motivos(datos({ origen: [meta(1)], personas: [] }))).toEqual(['no está en esta sucursal'])
  })

  it('productos: avisa cuántos quedan desactivados y no copia si son todos', () => {
    const r = prepararCopiaMetas(datos({
      origen: [
        meta(1, { tipo_meta: 'unidades', producto_ids: [1, 2, 3] }),
        meta(2, { tipo_meta: 'unidades', producto_ids: [2, 3] }),
      ],
    }), '2027-01-01')
    expect(r.aCopiar.map(m => m.aviso)).toEqual(['2 de 3 productos están desactivados'])
    expect(r.noSeCopian.map(m => m.motivo)).toEqual(['los productos están desactivados'])
  })

  it('las ordena por persona y después por objetivo', () => {
    const r = prepararCopiaMetas(datos({
      personas: [
        { id: 'pablo', nombre: 'Pablo', rol: 'preventista', activo: true, enSucursal: true },
        { id: 'ana', nombre: 'Ana', rol: 'preventista', activo: true, enSucursal: true },
      ],
      origen: [meta(1, { preventista_id: 'pablo' }), meta(2, { tipo_meta: 'cobertura' }), meta(3)],
    }), '2027-01-01')
    expect(r.aCopiar.map(m => `${m.persona} · ${m.etiqueta}`)).toEqual([
      'Ana · Clientes visitados', 'Ana · Facturación', 'Pablo · Facturación',
    ])
  })
})

describe('prepararCopiaMetas · lo que la base rechazaría', () => {
  it('una meta con un producto que ya no existe no se ofrece: trabaría la copia entera', () => {
    const d = datos({
      origen: [meta(1, { tipo_meta: 'unidades', producto_ids: [1, 99] })],
      productos: [{ id: 1, nombre: 'Agua', activo: true }],
    })
    expect(prepararCopiaMetas(d, '2027-01-01').aCopiar).toEqual([])
    expect(motivos(d)).toEqual(['tiene un producto que ya no existe'])
  })

  it('cada meta a copiar lleva la versión con que se la leyó', () => {
    const d = datos({ origen: [meta(1, { updated_at: '2026-12-02T10:00:00.123456+00:00' })] })
    expect(prepararCopiaMetas(d, '2027-01-01').aCopiar[0].version).toBe('2026-12-02T10:00:00.123456+00:00')
  })
})
