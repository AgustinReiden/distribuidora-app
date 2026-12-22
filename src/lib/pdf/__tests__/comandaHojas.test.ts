/**
 * La comanda de un pedido largo sale en varias hojas (pedido 16244, 27 renglones).
 *
 * Los drivers de la comandera imprimen sobre un papel de hasta 297 mm y cortan lo
 * que sobra: el ticket de una sola página medía 385 mm y se perdían los últimos
 * productos, el total y la firma, sin ningún aviso.
 *
 * Usa el jsPDF de verdad (el ancho del texto decide cuántas líneas ocupa cada
 * renglón): sólo se lo envuelve para anotar en qué página y a qué altura cae
 * cada texto.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { itemVenta, pedido } from './fixtures'

type Texto = { t: string; y: number; pag: number }
type DocEspiado = { textos: Texto[]; doc: import('jspdf').jsPDF }

const creados = vi.hoisted(() => ({ lista: [] as unknown[] }))

vi.mock('jspdf', async () => {
  const real = await vi.importActual<typeof import('jspdf')>('jspdf')
  return {
    jsPDF: function (opts: unknown) {
      const doc = new real.jsPDF(opts as never)
      const textos: Texto[] = []
      const orig = doc.text.bind(doc)
      doc.text = ((t: string, x: number, y: number, o?: unknown) => {
        textos.push({ t: String(t), y, pag: doc.getCurrentPageInfo().pageNumber })
        return orig(t, x, y, o as never)
      }) as never
      doc.save = (() => doc) as never
      doc.output = (() => 'blob:comanda') as never
      creados.lista.push({ doc, textos })
      return doc
    },
  }
})
vi.mock('../../../utils/registrarExportacion', () => ({
  registrarExportacion: vi.fn(),
  idsParaAuditoria: () => [],
}))

const { generarReciboPedido, generarComandasMultiples } = await import('../reciboPedido')

/** El papel de la comandera: lo que pasa de acá no sale. */
const PAPEL_MM = 297

const renglones = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    itemVenta({
      producto_id: 100 + i,
      producto: { id: 100 + i, nombre: `PRODUCTO LARGO NUMERO ${i + 1} x 500 GRS` },
      cantidad: 12,
      precio_unitario: 1000,
      subtotal: 12000,
    }),
  )

const largo = (n: number, over: Record<string, unknown> = {}) =>
  pedido(renglones(n), {
    id: 16244,
    total: 512300,
    estado_pago: 'pendiente',
    forma_pago: 'efectivo',
    cliente: { nombre_fantasia: 'Kiosco Testigo', direccion: 'Calle de Prueba 100, San Miguel de Tucumán' },
    ...over,
  })

/** El doc que se imprime es el último: los anteriores son el de medir en seco. */
const impreso = () => creados.lista[creados.lista.length - 1] as DocEspiado

const altos = (d: DocEspiado) =>
  Array.from({ length: d.doc.getNumberOfPages() }, (_, i) => {
    d.doc.setPage(i + 1)
    return d.doc.internal.pageSize.getHeight()
  })

const deHoja = (d: DocEspiado, n: number) => d.textos.filter((x) => x.pag === n).map((x) => x.t)

const comanda = (p: ReturnType<typeof largo>) => generarReciboPedido(p, {}, { formato: 'comanda', rol: 'admin' })

beforeEach(() => {
  creados.lista.length = 0
})

describe('comanda de un pedido largo: se parte en hojas que entran en el papel', () => {
  it('ninguna hoja pasa los 297 mm de la comandera', () => {
    comanda(largo(27))

    const d = impreso()
    expect(d.doc.getNumberOfPages()).toBe(2)
    for (const alto of altos(d)) expect(alto).toBeLessThanOrEqual(PAPEL_MM)
  })

  it('todo lo que se dibuja cae dentro de su hoja: no se pierde ni un renglón', () => {
    comanda(largo(27))

    const d = impreso()
    const alturas = altos(d)
    for (const x of d.textos) expect(x.y).toBeLessThanOrEqual(alturas[x.pag - 1])
    const todo = d.textos.map((x) => x.t).join(' ')
    for (let i = 1; i <= 27; i++) expect(todo).toContain(`NUMERO ${i}`)
    expect(todo).toContain('512.300')
    expect(todo).toContain('Firma y aclaración')
    expect(todo).toContain('DOCUMENTO NO VALIDO COMO FACTURA')
  })

  it('la primera hoja avisa que sigue y la segunda dice de qué pedido y cliente es', () => {
    comanda(largo(27))

    const d = impreso()
    expect(deHoja(d, 1)).toContain('Sigue en la hoja 2')
    const segunda = deHoja(d, 2)
    expect(segunda.join(' ')).toContain('Recibo #16244')
    expect(segunda.join(' ')).toContain('Hoja 2 de 2')
    expect(segunda).toContain('Kiosco Testigo')
    // La columna de los renglones se repite en la hoja que sigue.
    expect(segunda).toContain('PRODUCTO')
    // El total y la firma van al final, en la última hoja.
    expect(deHoja(d, 1)).not.toContain('TOTAL:')
    expect(segunda).toContain('TOTAL:')
  })

  it('el renglón y su "cantidad x precio" no quedan en hojas distintas', () => {
    comanda(largo(27))

    const d = impreso()
    for (const n of [1, 2]) {
      const textos = deHoja(d, n)
      const nombres = textos.filter((t) => /^12x /.test(t)).length
      const detalles = textos.filter((t) => /^12 x /.test(t)).length
      expect(detalles).toBe(nombres)
    }
  })

  it('un pedido muy largo usa las hojas que haga falta, numeradas', () => {
    comanda(largo(90))

    const d = impreso()
    const n = d.doc.getNumberOfPages()
    expect(n).toBeGreaterThan(2)
    for (const alto of altos(d)) expect(alto).toBeLessThanOrEqual(PAPEL_MM)
    expect(deHoja(d, n).join(' ')).toContain(`Hoja ${n} de ${n}`)
    const todo = d.textos.map((x) => x.t).join(' ')
    for (let i = 1; i <= 90; i++) expect(todo).toContain(`NUMERO ${i} `)
  })

  it('un pedido corto sale en una sola hoja, sin avisos de hojas', () => {
    comanda(largo(5))

    const d = impreso()
    expect(d.doc.getNumberOfPages()).toBe(1)
    expect(d.textos.map((x) => x.t).join(' ')).not.toMatch(/hoja/i)
  })

  it('una deuda anterior con muchas boletas y notas largas tampoco se corta', () => {
    comanda(largo(18, {
      notas: 'Dejar en la puerta de atrás, preguntar por el encargado del local '.repeat(3),
      estado_pago: 'parcial',
      monto_pagado: 1000,
      deuda_previa: 100000,
      deuda_previa_detalle: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, fecha: '2026-09-01', monto: 8333.33 })),
    }))

    const d = impreso()
    const alturas = altos(d)
    for (const alto of alturas) expect(alto).toBeLessThanOrEqual(PAPEL_MM)
    for (const x of d.textos) expect(x.y).toBeLessThanOrEqual(alturas[x.pag - 1])
    expect(d.textos.map((x) => x.t).join(' ')).toContain('DEUDA ANTERIOR:')
  })

  it('en la tanda, cada copia sale entera y seguida: hojas 1, 2, 1, 2', () => {
    vi.stubGlobal('open', vi.fn())

    generarComandasMultiples([largo(27), pedido([itemVenta()], { id: 7 })], { rol: 'admin' })

    const d = impreso()
    expect(d.doc.getNumberOfPages()).toBe(6)
    for (const alto of altos(d)) expect(alto).toBeLessThanOrEqual(PAPEL_MM)
    for (const n of [1, 3]) expect(deHoja(d, n)).toContain('Sigue en la hoja 2')
    for (const n of [2, 4]) expect(deHoja(d, n)).toContain('TOTAL:')
    for (const n of [5, 6]) expect(deHoja(d, n).join(' ')).toContain('Recibo #7')
    vi.unstubAllGlobals()
  })
})
