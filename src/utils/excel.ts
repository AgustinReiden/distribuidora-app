/**
 * Utilidades para manejo de archivos Excel con ExcelJS
 *
 * Reemplaza xlsx por exceljs (sin vulnerabilidades conocidas)
 * Provee API simplificada para lectura y escritura de Excel
 */
import ExcelJS from 'exceljs'
import { fechaLocalISO } from './formatters'
import { nuevoRequestId } from './idempotencia'
import { registrarExportacion, type Exportacion } from './registrarExportacion'

export type { Exportacion } from './registrarExportacion'

export interface ExcelOptions {
  columnWidth?: number;
}

export interface ReportConfig {
  titulo?: string;
  datos: Record<string, unknown>[];
  columnas: { header: string; key: string; width?: number }[];
  filename: string;
  /** Qué se exporta, para la auditoría (#1802). */
  auditoria: Exportacion;
}

/** Formato numérico de una celda de Excel. */
export type FormatoExcel = 'moneda' | 'porcentaje' | 'entero' | 'fecha'

/** `numFmt` de cada formato. El porcentaje espera una fracción 0..1. */
export const NUM_FMT_EXCEL: Record<FormatoExcel, string> = {
  moneda: '#,##0.00',
  porcentaje: '0.0%',
  entero: '#,##0',
  fecha: 'dd/mm/yyyy'
}

export interface SheetConfig {
  name: string;
  data: Record<string, unknown>[];
  columnWidths?: number[];
  /** Formato por nombre de columna (la clave del objeto). */
  formatos?: Record<string, FormatoExcel>;
  /**
   * Formato celda por celda, para las hojas que mezclan monto, conteo y % en
   * una misma columna (Indicador/Valor). Si devuelve algo, pisa a `formatos`.
   */
  formatoCelda?: (fila: Record<string, unknown>, columna: string) => FormatoExcel | undefined
}

/**
 * Aplica los formatos a las celdas de datos ya cargadas (la fila 1 es el
 * encabezado). Sólo toca un número (o un Date para 'fecha'): un texto queda como está.
 */
function aplicarFormatos(worksheet: ExcelJS.Worksheet, headers: string[], data: Record<string, unknown>[], sheet: SheetConfig): void {
  const { formatos, formatoCelda } = sheet
  if (!formatos && !formatoCelda) return
  data.forEach((fila, i) => {
    headers.forEach((columna, j) => {
      const valor = fila[columna]
      const formato = formatoCelda?.(fila, columna) ?? formatos?.[columna]
      if (!formato) return
      const aplica = formato === 'fecha' ? valor instanceof Date : typeof valor === 'number'
      if (!aplica) return
      worksheet.getCell(i + 2, j + 1).numFmt = NUM_FMT_EXCEL[formato]
    })
  })
}

/**
 * Lee un archivo Excel y retorna los datos como array de objetos
 */
export async function readExcelFile(file: File | ArrayBuffer): Promise<Record<string, unknown>[]> {
  const workbook = new ExcelJS.Workbook()

  // Si es un File, convertir a ArrayBuffer
  let arrayBuffer: ArrayBuffer
  if (file instanceof File) {
    arrayBuffer = await file.arrayBuffer()
  } else {
    arrayBuffer = file
  }

  await workbook.xlsx.load(arrayBuffer)

  const worksheet = workbook.worksheets[0]
  if (!worksheet) {
    throw new Error('El archivo no contiene hojas de cálculo')
  }

  const jsonData: Record<string, unknown>[] = []
  const headers: string[] = []

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      // Primera fila son los headers
      row.eachCell((cell, colNumber) => {
        headers[colNumber] = cell.value?.toString() || `Column${colNumber}`
      })
    } else {
      // Filas de datos
      const rowData: Record<string, unknown> = {}
      row.eachCell((cell, colNumber) => {
        const header = headers[colNumber]
        if (header) {
          // Manejar diferentes tipos de valores de celda
          let value: unknown = cell.value
          if (value && typeof value === 'object') {
            // ExcelJS puede retornar objetos para fórmulas, fechas, etc.
            const cellValue = value as { result?: unknown; text?: string }
            if (cellValue.result !== undefined) {
              value = cellValue.result // Resultado de fórmula
            } else if (cellValue.text !== undefined) {
              value = cellValue.text // Rich text
            } else if (value instanceof Date) {
              value = value.toISOString()
            }
          }
          rowData[header] = value
        }
      })
      // Solo agregar filas que tengan al menos un valor
      if (Object.keys(rowData).length > 0) {
        jsonData.push(rowData)
      }
    }
  })

  return jsonData
}

/**
 * Helper para descargar un buffer como archivo
 */
function downloadBuffer(buffer: ArrayBuffer, filename: string, mimeType: string): void {
  const blob = new Blob([buffer], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * Crea un archivo Excel a partir de datos y lo descarga. `auditoria` dice qué se exporta: la
 * descarga queda registrada (#1802) antes de armar el archivo, sin esperarla.
 */
export async function createAndDownloadExcel(
  data: Record<string, unknown>[],
  filename: string,
  auditoria: Exportacion,
  sheetName = 'Datos',
  options: ExcelOptions = {}
): Promise<void> {
  if (data.length > 0) void registrarExportacion({ ...auditoria, formato: 'xlsx', filas: data.length })
  await armarYDescargarHoja(data, filename, sheetName, options)
}

/** Una hoja con los datos, descargada. Sin auditoría: la pone quien la llama. */
async function armarYDescargarHoja(
  data: Record<string, unknown>[],
  filename: string,
  sheetName: string,
  options: ExcelOptions
): Promise<void> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Distribuidora App'
  workbook.created = new Date()

  const worksheet = workbook.addWorksheet(sheetName)

  if (data.length === 0) {
    throw new Error('No hay datos para exportar')
  }

  // Obtener headers de las keys del primer objeto
  const headers = Object.keys(data[0])

  // Configurar columnas
  worksheet.columns = headers.map(header => ({
    header: header,
    key: header,
    width: options.columnWidth || 15
  }))

  // Agregar datos
  data.forEach(row => {
    worksheet.addRow(row)
  })

  // Estilizar header
  const headerRow = worksheet.getRow(1)
  headerRow.font = { bold: true }
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE0E0E0' }
  }

  // Generar buffer y descargar
  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, `${filename}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

/**
 * Crea una plantilla Excel con estructura predefinida. No se audita: lleva filas de ejemplo
 * escritas en el código, no datos de la base.
 */
export async function createTemplate(
  templateData: Record<string, unknown>[],
  filename: string,
  sheetName = 'Plantilla'
): Promise<void> {
  await armarYDescargarHoja(templateData, filename, sheetName, { columnWidth: 20 })
}

/**
 * Exporta datos a Excel con formato de reporte
 */
export async function exportReport(config: ReportConfig): Promise<void> {
  const { titulo, datos, columnas, filename, auditoria } = config
  void registrarExportacion({ ...auditoria, formato: 'xlsx', filas: datos.length })

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Distribuidora App'
  workbook.created = new Date()

  const worksheet = workbook.addWorksheet(titulo || 'Reporte')

  // Título del reporte
  if (titulo) {
    worksheet.mergeCells(1, 1, 1, columnas.length)
    const titleCell = worksheet.getCell(1, 1)
    titleCell.value = titulo
    titleCell.font = { size: 14, bold: true }
    titleCell.alignment = { horizontal: 'center' }
  }

  // Fecha de generación
  const startRow = titulo ? 2 : 1
  worksheet.mergeCells(startRow, 1, startRow, columnas.length)
  const dateCell = worksheet.getCell(startRow, 1)
  dateCell.value = `Generado: ${new Date().toLocaleString('es-AR')}`
  dateCell.font = { size: 10, italic: true }
  dateCell.alignment = { horizontal: 'right' }

  // Configurar columnas
  const dataStartRow = startRow + 2
  worksheet.columns = columnas.map(col => ({
    header: col.header,
    key: col.key,
    width: col.width || 15
  }))

  // Headers en la fila correcta
  const headerRow = worksheet.getRow(dataStartRow)
  columnas.forEach((col, idx) => {
    headerRow.getCell(idx + 1).value = col.header
  })
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF4472C4' }
  }
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } }

  // Agregar datos
  datos.forEach((row, idx) => {
    const dataRow = worksheet.getRow(dataStartRow + 1 + idx)
    columnas.forEach((col, colIdx) => {
      dataRow.getCell(colIdx + 1).value = row[col.key] as ExcelJS.CellValue
    })
  })

  // Generar y descargar
  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, `${filename}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

/**
 * Arma el workbook de varias hojas, sin descargarlo.
 */
export function armarWorkbookMultiHoja(sheets: SheetConfig[]): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Distribuidora App'
  workbook.created = new Date()

  for (const sheet of sheets) {
    const { name, data, columnWidths } = sheet

    if (!data || data.length === 0) {
      // Crear hoja vacía
      workbook.addWorksheet(name)
      continue
    }

    const worksheet = workbook.addWorksheet(name)
    const headers = Object.keys(data[0])

    // Configurar columnas con anchos personalizados
    worksheet.columns = headers.map((header, idx) => ({
      header: header,
      key: header,
      width: columnWidths?.[idx] || 15
    }))

    // Agregar datos
    data.forEach(row => {
      worksheet.addRow(row)
    })
    aplicarFormatos(worksheet, headers, data, sheet)

    // Estilizar header
    const headerRow = worksheet.getRow(1)
    headerRow.font = { bold: true }
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE0E0E0' }
    }
  }

  return workbook
}

/**
 * Crea un archivo Excel con múltiples hojas. `auditoria` dice qué se exporta: la descarga
 * queda registrada (#1802) antes de armar el archivo, sin esperarla. Las filas son las de
 * todas las hojas.
 */
export async function createMultiSheetExcel(sheets: SheetConfig[], filename: string, auditoria: Exportacion): Promise<void> {
  const filas = sheets.reduce((total, hoja) => total + (hoja.data?.length ?? 0), 0)
  void registrarExportacion({ ...auditoria, formato: 'xlsx', filas })
  const workbook = armarWorkbookMultiHoja(sheets)

  // Generar buffer y descargar
  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, `${filename}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

/** El rótulo de la celda que lleva el id de la descarga (fila 3). */
const ROTULO_ID_PLANILLA = 'ID de planilla:'
const UUID_EN_TEXTO = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * Exporta planilla de control de stock para inventario físico
 * Incluye fórmula de diferencia y formato condicional
 *
 * #1295: cada descarga lleva un id propio en la fila 3 ("ID de planilla"), y
 * aplicar_control_stock no aplica dos veces el mismo. El control entra por
 * diferencia contra el "Stock Sistema" de la descarga: subir otra vez el mismo
 * archivo volvía a restar cada diferencia. Devuelve el id.
 */
export async function exportControlStock(
  productos: { codigo?: string | null; nombre: string; categoria?: string | null; stock: number }[],
  filtros: Record<string, unknown> = {}
): Promise<string> {
  const planillaId = nuevoRequestId()
  void registrarExportacion({
    recurso: 'productos.control_stock',
    formato: 'xlsx',
    filas: productos.length,
    filtros: { ...filtros, planilla_id: planillaId },
  })
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Distribuidora App'
  workbook.created = new Date()

  const ws = workbook.addWorksheet('Control de Stock')

  // Título
  ws.mergeCells('A1:F1')
  const titleCell = ws.getCell('A1')
  titleCell.value = 'Control de Stock'
  titleCell.font = { size: 16, bold: true }
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
  ws.getRow(1).height = 30

  // Fecha de generación
  ws.mergeCells('A2:F2')
  const dateCell = ws.getCell('A2')
  dateCell.value = `Fecha: ${new Date().toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}`
  dateCell.font = { size: 10, italic: true }
  dateCell.alignment = { horizontal: 'right' }

  // El id de la descarga: sin él la planilla no se puede cargar.
  ws.mergeCells('A3:F3')
  const idCell = ws.getCell('A3')
  idCell.value = `${ROTULO_ID_PLANILLA} ${planillaId}`
  idCell.font = { size: 8, color: { argb: 'FF808080' } }

  // Headers en fila 4
  const headerRow = ws.getRow(4)
  const headers = ['Código', 'Producto', 'Categoría', 'Stock Sistema', 'Stock Real', 'Diferencia']
  headers.forEach((h, i) => {
    const cell = headerRow.getCell(i + 1)
    cell.value = h
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }
    cell.alignment = { horizontal: i >= 3 ? 'center' : 'left', vertical: 'middle' }
    cell.border = {
      top: { style: 'thin' }, bottom: { style: 'thin' },
      left: { style: 'thin' }, right: { style: 'thin' }
    }
  })
  headerRow.height = 22

  // Anchos de columna
  ws.getColumn(1).width = 12  // Código
  ws.getColumn(2).width = 35  // Producto
  ws.getColumn(3).width = 18  // Categoría
  ws.getColumn(4).width = 15  // Stock Sistema
  ws.getColumn(5).width = 15  // Stock Real
  ws.getColumn(6).width = 15  // Diferencia

  // Datos
  const sortedProducts = [...productos].sort((a, b) => (a.categoria || '').localeCompare(b.categoria || '') || a.nombre.localeCompare(b.nombre))

  sortedProducts.forEach((p, idx) => {
    const rowNum = 5 + idx
    const row = ws.getRow(rowNum)

    row.getCell(1).value = p.codigo || '-'
    row.getCell(2).value = p.nombre
    row.getCell(3).value = p.categoria || 'Sin categoría'
    row.getCell(4).value = p.stock
    row.getCell(5).value = null // Stock Real - vacío para llenar
    // Fórmula: Stock Real - Stock Sistema
    row.getCell(6).value = { formula: `E${rowNum}-D${rowNum}` } as ExcelJS.CellValue

    // Estilo de las celdas
    for (let col = 1; col <= 6; col++) {
      const cell = row.getCell(col)
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        right: { style: 'thin', color: { argb: 'FFD9D9D9' } }
      }
      if (col >= 4) cell.alignment = { horizontal: 'center' }
    }

    // Fondo alterno
    if (idx % 2 === 1) {
      for (let col = 1; col <= 6; col++) {
        row.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
      }
    }

    // Columna Stock Real con fondo amarillo claro para indicar que hay que llenar
    row.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF9E6' } }
    row.getCell(5).font = { bold: true }
  })

  // Formato condicional en columna Diferencia: rojo si negativo, verde si positivo
  const lastDataRow = 4 + sortedProducts.length
  ws.addConditionalFormatting({
    ref: `F5:F${lastDataRow}`,
    rules: [
      {
        type: 'cellIs',
        operator: 'lessThan',
        priority: 1,
        formulae: ['0'],
        style: { font: { color: { argb: 'FF9C0006' }, bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } }
      },
      {
        type: 'cellIs',
        operator: 'greaterThan',
        priority: 2,
        formulae: ['0'],
        style: { font: { color: { argb: 'FF006100' }, bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } } }
      }
    ]
  })

  // Proteger columnas de datos (A-D) pero dejar E editable
  ws.getColumn(4).eachCell({ includeEmpty: false }, (cell, rowNumber) => {
    if (rowNumber >= 5) {
      cell.protection = { locked: true }
    }
  })

  // Fila de totales
  const totalRow = ws.getRow(lastDataRow + 2)
  totalRow.getCell(3).value = 'TOTALES:'
  totalRow.getCell(3).font = { bold: true }
  totalRow.getCell(3).alignment = { horizontal: 'right' }
  totalRow.getCell(4).value = { formula: `SUM(D5:D${lastDataRow})` } as ExcelJS.CellValue
  totalRow.getCell(4).font = { bold: true }
  totalRow.getCell(4).alignment = { horizontal: 'center' }
  totalRow.getCell(5).value = { formula: `SUM(E5:E${lastDataRow})` } as ExcelJS.CellValue
  totalRow.getCell(5).font = { bold: true }
  totalRow.getCell(5).alignment = { horizontal: 'center' }
  totalRow.getCell(6).value = { formula: `SUM(F5:F${lastDataRow})` } as ExcelJS.CellValue
  totalRow.getCell(6).font = { bold: true }
  totalRow.getCell(6).alignment = { horizontal: 'center' }

  const fecha = fechaLocalISO()
  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, `Control_Stock_${fecha}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  return planillaId
}

/** Fila parseada de una planilla de control de stock completada. */
export interface ControlStockRow {
  codigo: string | null
  nombre: string | null
  /** Lo contado (columna "Stock Real"). */
  stockReal: number
  /** El stock del sistema cuando se descargó la planilla (columna "Stock Sistema"). */
  stockPlanilla: number
}

/** Una fila contada con un valor que no se puede aplicar tal cual. */
export interface ControlStockFilaInvalida {
  /** Número de fila en la planilla, como lo muestra Excel. */
  fila: number
  codigo: string | null
  nombre: string | null
  motivo: string
}

export interface ControlStockPlanilla {
  /** El id de la descarga ("ID de planilla"): una planilla se aplica una vez (#1295). */
  planillaId: string
  filas: ControlStockRow[]
  invalidas: ControlStockFilaInvalida[]
}

/**
 * Un entero tal como vino en la celda, o null. Un número tiene que ser entero;
 * un texto, sólo dígitos: "2,5" o "1.000" son ambiguos (¿2 y medio? ¿mil?) y
 * no se adivinan (#1254).
 */
export function enteroDeCelda(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null
  if (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)) return Number(v)
  return null
}

/**
 * Lee una planilla de control de stock COMPLETADA (la que genera
 * exportControlStock). A diferencia de readExcelFile, esta tolera el layout
 * real: encabezados en una fila intermedia (busca la que tiene "Stock Real") y
 * datos debajo.
 *
 * REGLA DE SEGURIDAD: solo devuelve filas con "Stock Real" no vacío. Una celda
 * vacía = ítem no contado = se OMITE (no se ajusta a 0). Así un ítem que no se
 * controló nunca se pisa.
 *
 * #1254: cada fila trae también el "Stock Sistema" de la descarga, porque el
 * conteo se aplica como diferencia contra ese número y no pisando el stock (lo
 * vendido entre el conteo y la carga reaparecía). Y un conteo que no es un
 * entero ≥ 0 no se redondea: vuelve en `invalidas` para que se corrija.
 *
 * #1295: y el "ID de planilla" de arriba de los encabezados. Sin él no se sabe
 * si la planilla ya se aplicó: se rechaza entera, como sin "Stock Sistema".
 */
export async function readControlStockPlanilla(file: File | ArrayBuffer): Promise<ControlStockPlanilla> {
  const workbook = new ExcelJS.Workbook()
  const arrayBuffer = file instanceof File ? await file.arrayBuffer() : file
  await workbook.xlsx.load(arrayBuffer)

  const ws = workbook.worksheets[0]
  if (!ws) throw new Error('El archivo no contiene hojas de cálculo')

  const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase()
  const cellNumber = (v: unknown): unknown => {
    if (v && typeof v === 'object') {
      const cv = v as { result?: unknown; text?: string }
      return cv.result ?? cv.text ?? null
    }
    return v
  }

  // 1. Localizar la fila de encabezados (la que contiene "Stock Real").
  let headerRowNum = -1
  const colIndex: { codigo?: number; nombre?: number; stockReal?: number; stockPlanilla?: number } = {}
  const maxScan = Math.min(ws.rowCount || 0, 20)
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r)
    let tieneStockReal = false
    row.eachCell((cell) => { if (norm(cell.value).includes('stock real')) tieneStockReal = true })
    if (!tieneStockReal) continue
    headerRowNum = r
    row.eachCell((cell, col) => {
      const t = norm(cell.value)
      if (t.includes('stock real') || t === 'real') colIndex.stockReal = col
      else if (t.includes('stock sistema') || t === 'sistema') colIndex.stockPlanilla = col
      else if (t.includes('cód') || t.includes('cod')) colIndex.codigo = col
      else if (t.includes('producto') || t === 'nombre') colIndex.nombre = col
    })
    break
  }
  if (headerRowNum < 0 || colIndex.stockReal == null) {
    throw new Error('No se encontró la columna "Stock Real". Usá la planilla descargada desde el sistema.')
  }
  if (colIndex.stockPlanilla == null) {
    throw new Error('No se encontró la columna "Stock Sistema": sin ella no se sabe cuánto se movió el stock desde la descarga. Usá la planilla descargada desde el sistema.')
  }

  // El id de la descarga, en una celda arriba de los encabezados.
  let planillaId: string | null = null
  for (let r = 1; r < headerRowNum && !planillaId; r++) {
    const row = ws.getRow(r)
    for (let c = 1; c <= row.cellCount && !planillaId; c++) {
      const texto = String(cellNumber(row.getCell(c).value) ?? '')
      if (norm(texto).includes('planilla')) planillaId = texto.match(UUID_EN_TEXTO)?.[0].toLowerCase() ?? null
    }
  }
  if (!planillaId) {
    throw new Error('La planilla no trae su "ID de planilla" (las descargadas antes de esta versión no lo tienen). Descargá una planilla nueva desde el sistema y volvé a contar.')
  }

  // 2. Leer filas de datos.
  const filas: ControlStockRow[] = []
  const invalidas: ControlStockFilaInvalida[] = []
  for (let r = headerRowNum + 1; r <= (ws.rowCount || 0); r++) {
    const row = ws.getRow(r)
    const realRaw = cellNumber(row.getCell(colIndex.stockReal).value)
    if (realRaw === null || realRaw === undefined || String(realRaw).trim() === '') continue

    const codigoRaw = colIndex.codigo ? cellNumber(row.getCell(colIndex.codigo).value) : null
    const nombreRaw = colIndex.nombre ? cellNumber(row.getCell(colIndex.nombre).value) : null
    const codigo = codigoRaw != null ? String(codigoRaw).trim() : null
    const nombre = nombreRaw != null ? String(nombreRaw).trim() : null
    // Saltar la fila de TOTALES (sin código ni producto).
    if (!codigo && !nombre) continue

    const ident = { fila: r, codigo: codigo && codigo !== '-' ? codigo : null, nombre: nombre || null }
    const stockReal = enteroDeCelda(realRaw)
    if (stockReal === null || stockReal < 0) {
      invalidas.push({ ...ident, motivo: `el stock contado (${String(realRaw).trim()}) tiene que ser un número entero mayor o igual a 0` })
      continue
    }
    const stockPlanilla = enteroDeCelda(cellNumber(row.getCell(colIndex.stockPlanilla).value))
    if (stockPlanilla === null) {
      invalidas.push({ ...ident, motivo: 'falta el "Stock Sistema" de la descarga, o no es un número entero' })
      continue
    }

    filas.push({ codigo: ident.codigo, nombre: ident.nombre, stockReal, stockPlanilla })
  }
  return { planillaId, filas, invalidas }
}

export default {
  readExcelFile,
  createAndDownloadExcel,
  createTemplate,
  exportReport,
  createMultiSheetExcel,
  exportControlStock,
  readControlStockPlanilla
}
