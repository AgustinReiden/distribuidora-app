import { afterEach, describe, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'
import { enteroDeCelda, exportControlStock, readControlStockPlanilla } from './excel'
import { armarPreviewControlStock } from './controlStockPreview'
import type { PlanillaControlStock, ProductoPlanillaControlStock } from './controlStockDeposito'

/**
 * #1254 · La planilla de control de stock de punta a punta: la que baja el
 * sistema (exportControlStock), completada a mano, y leída de vuelta. Lo que
 * "Tiene que haber" vuelve con cada fila (sin eso la RPC no puede aplicar la
 * diferencia), arriba viajan la sucursal y si los camiones de hoy ya salieron, y
 * un conteo que no es un entero ≥ 0 no se redondea.
 */

type Prod = { codigo: string | null; nombre: string; stock: number; vendido?: number; camiones?: number }
const deServidor = (p: Prod, i: number): ProductoPlanillaControlStock => ({
  producto_id: i + 1, codigo: p.codigo, nombre: p.nombre, categoria: 'Bebidas', stock: p.stock,
  vendido_en_deposito: p.vendido ?? 0, tiene_que_haber: p.stock + (p.vendido ?? 0), en_camiones_de_hoy: p.camiones ?? 0,
})
const planillaDe = (productos: Prod[], over: Partial<PlanillaControlStock> = {}): PlanillaControlStock => ({
  sucursal_id: 1, sucursal: 'Central', leida_at: '2026-12-22T13:05:00Z', productos: productos.map(deServidor), ...over,
})

/** El id que devolvió la última descarga (#1295). */
let idDescargado = ''

/** Descarga la planilla real capturando el Blob en vez de bajarlo. */
async function planillaDelSistema(productos: Prod[], { salieron = true, ...over }: Partial<PlanillaControlStock> & { salieron?: boolean } = {}) {
  let blob: Blob | null = null
  const crear = vi.fn((b: Blob) => { blob = b; return 'blob:ensayo' })
  Object.assign(URL, { createObjectURL: crear, revokeObjectURL: vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  idDescargado = await exportControlStock(planillaDe(productos, over), salieron)
  // El Blob es el de jsdom: se lee con su FileReader.
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const lector = new FileReader()
    lector.onload = () => resolve(lector.result as ArrayBuffer)
    lector.onerror = () => reject(lector.error)
    lector.readAsArrayBuffer(blob as unknown as Blob)
  })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  return wb
}

/** La fila de los títulos, y el número de cada columna. */
function columnas(ws: ExcelJS.Worksheet): { fila: number; col: Record<string, number> } {
  let fila = 0
  const col: Record<string, number> = {}
  ws.eachRow((row, n) => { if (!fila && row.getCell(1).value === 'Código') fila = n })
  ws.getRow(fila).eachCell((c, i) => { col[String(c.value)] = i })
  return { fila, col }
}

/** Lo que se lee arriba de los títulos. */
function encabezado(ws: ExcelJS.Worksheet): string {
  const textos = new Set<string>()
  for (let r = 1; r < columnas(ws).fila; r++) ws.getRow(r).eachCell(c => { textos.add(String(c.value)) })
  return [...textos].join(' | ')
}

function celdaDe(ws: ExcelJS.Worksheet, nombre: string, titulo: string): ExcelJS.Cell {
  const { col } = columnas(ws)
  let celda: ExcelJS.Cell | null = null
  ws.eachRow(row => { if (row.getCell(2).value === nombre) celda = row.getCell(col[titulo]) })
  if (!celda) throw new Error(`no está ${nombre}`)
  return celda
}

/** Completa la columna "Stock Real" de la fila del producto y devuelve el archivo. */
async function completar(wb: ExcelJS.Workbook, conteos: Record<string, unknown>): Promise<ArrayBuffer> {
  const ws = wb.worksheets[0]
  const { col } = columnas(ws)
  ws.eachRow((row) => {
    const nombre = String(row.getCell(2).value ?? '')
    if (nombre in conteos) row.getCell(col['Stock Real']).value = conteos[nombre] as ExcelJS.CellValue
  })
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer
}

afterEach(() => { vi.restoreAllMocks() })

describe('enteroDeCelda', () => {
  it('acepta enteros y texto con sólo dígitos', () => {
    expect(enteroDeCelda(10)).toBe(10)
    expect(enteroDeCelda(0)).toBe(0)
    expect(enteroDeCelda(' 25 ')).toBe(25)
    expect(enteroDeCelda(-3)).toBe(-3)
  })

  it('no adivina: 2,5, 2.5, "1.000" y basura son null', () => {
    expect(enteroDeCelda(2.5)).toBeNull()
    expect(enteroDeCelda('2,5')).toBeNull()
    expect(enteroDeCelda('1.000')).toBeNull()
    expect(enteroDeCelda('diez')).toBeNull()
    expect(enteroDeCelda(null)).toBeNull()
  })
})

describe('readControlStockPlanilla', () => {
  const productos = [
    { codigo: 'A1', nombre: 'Agua', stock: 12 },
    { codigo: 'B2', nombre: 'Birra', stock: 30 },
    { codigo: null, nombre: 'Cola', stock: 5 },
    { codigo: 'D4', nombre: 'Dulce', stock: 8 },
  ]

  it('devuelve el Stock Sistema y lo que tenía que haber según la descarga, junto con lo contado', async () => {
    const wb = await planillaDelSistema(productos)
    const { filas, invalidas } = await readControlStockPlanilla(await completar(wb, { Agua: 10, Cola: '4' }))
    expect(invalidas).toEqual([])
    expect(filas).toEqual([
      { codigo: 'A1', nombre: 'Agua', stockReal: 10, stockPlanilla: 12, tieneQueHaber: 12 },
      { codigo: null, nombre: 'Cola', stockReal: 4, stockPlanilla: 5, tieneQueHaber: 5 },
    ])
  })

  it('una fila sin conteo no se ajusta (ni a 0): se omite', async () => {
    const wb = await planillaDelSistema(productos)
    const { filas } = await readControlStockPlanilla(await completar(wb, { Birra: 0 }))
    expect(filas.map(f => f.nombre)).toEqual(['Birra'])
    expect(filas[0].stockReal).toBe(0)
  })

  it('un conteo con decimales o negativo no se redondea: vuelve como inválido con su fila', async () => {
    const wb = await planillaDelSistema(productos)
    const { filas, invalidas } = await readControlStockPlanilla(
      await completar(wb, { Agua: 2.5, Birra: '2,5', Cola: -1, Dulce: 7 }),
    )
    expect(filas.map(f => f.nombre)).toEqual(['Dulce'])
    expect(invalidas.map(i => i.nombre)).toEqual(['Agua', 'Birra', 'Cola'])
    expect(invalidas.every(i => i.fila >= 8 && /entero/.test(i.motivo))).toBe(true)
  })

  it('sin el Stock Sistema de una fila no hay contra qué restar: inválida', async () => {
    const wb = await planillaDelSistema(productos)
    celdaDe(wb.worksheets[0], 'Agua', 'Stock Sistema').value = null
    const { filas, invalidas } = await readControlStockPlanilla(await completar(wb, { Agua: 10 }))
    expect(filas).toEqual([])
    expect(invalidas[0]).toMatchObject({ nombre: 'Agua', codigo: 'A1' })
    expect(invalidas[0].motivo).toMatch(/Stock Sistema/)
  })

  // #1295: la diferencia no es idempotente, así que cada descarga tiene su id y
  // la RPC no aplica dos veces el mismo.
  it('el "ID de planilla" de la descarga vuelve al leerla, y cada descarga tiene el suyo', async () => {
    const wb = await planillaDelSistema(productos)
    const primero = idDescargado
    expect(primero).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    const { planillaId } = await readControlStockPlanilla(await completar(wb, { Agua: 10 }))
    expect(planillaId).toBe(primero)

    await planillaDelSistema(productos)
    expect(idDescargado).not.toBe(primero)
  })

  it('una planilla sin "ID de planilla" (bajada antes de #1295) se rechaza entera', async () => {
    const wb = await planillaDelSistema(productos)
    const ws = wb.worksheets[0]
    ws.eachRow(row => { if (String(row.getCell(1).value).startsWith('ID de planilla')) row.getCell(1).value = null })
    await expect(readControlStockPlanilla(await completar(wb, { Agua: 10 }))).rejects.toThrow(/ID de planilla/)
  })

  it('una planilla sin la columna Stock Sistema se rechaza entera', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Control de Stock')
    ws.getRow(4).values = ['Código', 'Producto', 'Stock Real']
    ws.getRow(5).values = ['A1', 'Agua', 10]
    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer
    await expect(readControlStockPlanilla(buffer)).rejects.toThrow(/Stock Sistema/)
  })
})

describe('la planilla dice lo que tiene que haber en el depósito', () => {
  const COLA: Prod = { codigo: 'C1', nombre: 'Cola', stock: 60, vendido: 40 }
  const CON_CAMION: Prod = { codigo: 'C1', nombre: 'Cola', stock: 60, vendido: 10, camiones: 30 }

  it('60 libres y 40 vendidos sin salir: tiene que haber 100, y la diferencia se mide contra eso', async () => {
    const ws = (await planillaDelSistema([COLA])).worksheets[0]
    expect(celdaDe(ws, 'Cola', 'Stock Sistema').value).toBe(60)
    expect(celdaDe(ws, 'Cola', 'Vendido en depósito').value).toBe(40)
    expect(celdaDe(ws, 'Cola', 'Tiene que haber').value).toBe(100)
    const real = celdaDe(ws, 'Cola', 'Stock Real').address
    const debe = celdaDe(ws, 'Cola', 'Tiene que haber').address
    expect(celdaDe(ws, 'Cola', 'Diferencia').value).toEqual({ formula: `${real}-${debe}` })
  })

  it('arriba dice qué se cuenta, la sucursal y la hora argentina, también de noche', async () => {
    const wb = await planillaDelSistema([COLA], { sucursal: 'Taco Pozo', leida_at: '2026-12-23T01:30:00Z' })
    const arriba = encabezado(wb.worksheets[0])
    expect(arriba).toContain('Contá todo lo que ves, también lo vendido que sigue en el depósito.')
    expect(arriba).toContain('Sucursal: Taco Pozo')
    expect(arriba).toContain('22/12/2026 a las 22:30')
  })

  it('entra a lo ancho en una A4 vertical, con los títulos en cada hoja', async () => {
    const ws = (await planillaDelSistema([COLA])).worksheets[0]
    expect(ws.pageSetup).toMatchObject({ paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 })
    const { fila } = columnas(ws)
    expect(ws.pageSetup.printTitlesRow).toBe(`${fila}:${fila}`)
  })

  it('al pie de cada hoja, la sucursal y el día: se cuenta con las hojas sueltas', async () => {
    const ws = (await planillaDelSistema([COLA], { sucursal: 'Norte & Sur' })).worksheets[0]
    expect(ws.headerFooter.oddFooter).toBe('&LNorte && Sur&CPágina &P de &N&RStock del 22/12/2026 a las 10:05')
  })

  it('cada renglón deja lugar para escribir, y uno largo se hace más alto en vez de cortarse', async () => {
    const LARGO = 'AGUA SABORIZADA SIN GAS DOBLE MANZANA 1500 CC X 6 UNIDADES'
    const ws = (await planillaDelSistema([COLA, { ...COLA, codigo: 'L1', nombre: LARGO }])).worksheets[0]
    const alto = (nombre: string): number => Number(ws.getRow(Number(celdaDe(ws, nombre, 'Producto').row)).height)
    expect(alto('Cola')).toBe(24)
    expect(alto(LARGO)).toBe(36)
  })

  it('vuelven la sucursal y la respuesta de los camiones', async () => {
    const wb = await planillaDelSistema([CON_CAMION], { sucursal_id: 7, sucursal: 'Taco Pozo', salieron: false })
    expect(celdaDe(wb.worksheets[0], 'Cola', 'Vendido en depósito').value).toBe(40)
    expect(celdaDe(wb.worksheets[0], 'Cola', 'Tiene que haber').value).toBe(100)
    expect(encabezado(wb.worksheets[0])).toMatch(/Los camiones de hoy todavía no salieron: contá también/)
    expect(await readControlStockPlanilla(await completar(wb, { Cola: 97 }))).toMatchObject({
      sucursalId: 7, sucursal: 'Taco Pozo', dia: '2026-12-22', camionesSalieron: false, filas: [{ stockReal: 97, tieneQueHaber: 100 }],
    })

    const salieron = await planillaDelSistema([CON_CAMION], { salieron: true })
    expect(celdaDe(salieron.worksheets[0], 'Cola', 'Tiene que haber').value).toBe(70)
    expect(encabezado(salieron.worksheets[0])).toMatch(/Los camiones de hoy ya salieron: lo que llevan no se cuenta/)
    expect((await readControlStockPlanilla(await completar(salieron, { Cola: 70 }))).camionesSalieron).toBe(true)
  })

  it('sin nada en los camiones de hoy no afirma que salieron, y se lee como «ya salieron»', async () => {
    const wb = await planillaDelSistema([COLA])
    expect(encabezado(wb.worksheets[0])).toContain('ya salieron o no llevan nada de esta planilla')
    expect((await readControlStockPlanilla(await completar(wb, { Cola: 100 }))).camionesSalieron).toBe(true)
  })

  it.each([true, false])('de punta a punta (camiones salieron: %s): contar lo que tiene que haber no ajusta nada', async (salieron) => {
    const planilla = planillaDe([CON_CAMION])
    const wb = await planillaDelSistema([CON_CAMION], { salieron })
    const { filas, camionesSalieron } = await readControlStockPlanilla(await completar(wb, { Cola: salieron ? 70 : 100 }))
    expect(armarPreviewControlStock(filas, planilla.productos, camionesSalieron)).toMatchObject({ cambios: [], recontar: [], sinCambio: 1 })
  })

  it.each([
    ['la borraron', null],
    ['la cambiaron', 'Los camiones de hoy: no sé'],
  ])('sin poder leer si los camiones salieron (%s), se rechaza y pide una nueva', async (_, texto) => {
    const wb = await planillaDelSistema([CON_CAMION])
    wb.worksheets[0].eachRow(row => { if (/camiones de hoy/.test(String(row.getCell(1).value))) row.getCell(1).value = texto })
    await expect(readControlStockPlanilla(await completar(wb, { Cola: 70 }))).rejects.toThrow(/camiones de hoy.*planilla nueva/)
  })

  it('vuelve el día argentino en que se bajó, también de noche; sin él se rechaza', async () => {
    const wb = await planillaDelSistema([CON_CAMION], { leida_at: '2026-12-23T01:30:00Z', salieron: false })
    expect((await readControlStockPlanilla(await completar(wb, { Cola: 100 }))).dia).toBe('2026-12-22')
    wb.worksheets[0].eachRow(row => row.eachCell(c => { if (/^Stock del/.test(String(c.value))) c.value = 'Stock' }))
    await expect(readControlStockPlanilla(await completar(wb, { Cola: 100 }))).rejects.toThrow(/de qué día es.*planilla nueva/)
  })

  it('una planilla de antes, sin «Tiene que haber», se rechaza y pide una nueva', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Control de Stock')
    ws.getCell('A3').value = 'ID de planilla: 6f1c2a9e-1d2b-4c3d-9e8f-0a1b2c3d4e5f'
    ws.getRow(4).values = ['Código', 'Producto', 'Categoría', 'Stock Sistema', 'Stock Real', 'Diferencia']
    ws.getRow(5).values = ['C1', 'Cola', 'Bebidas', 60, 100]
    await expect(readControlStockPlanilla((await wb.xlsx.writeBuffer()) as ArrayBuffer)).rejects.toThrow(/Tiene que haber.*planilla nueva/)
  })

  it.each([null, 99.5, -1, 'cien'])('un «Tiene que haber» roto (%s) no se adivina: fila inválida', async (valor) => {
    const wb = await planillaDelSistema([COLA])
    celdaDe(wb.worksheets[0], 'Cola', 'Tiene que haber').value = valor
    const { filas, invalidas } = await readControlStockPlanilla(await completar(wb, { Cola: 100 }))
    expect(filas).toEqual([])
    expect(invalidas[0].motivo).toMatch(/Tiene que haber/)
  })
})
