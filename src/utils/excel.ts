/**
 * Utilidades para manejo de archivos Excel con ExcelJS
 *
 * Reemplaza xlsx por exceljs (sin vulnerabilidades conocidas)
 * Provee API simplificada para lectura y escritura de Excel
 */
import ExcelJS from 'exceljs'
import { fechaLocalISO, formatDate } from './formatters'
import { QUE_SE_CUENTA, hayQuePreguntarPorCamiones, tieneQueHaber, vendidoEnDeposito, type PlanillaControlStock } from './controlStockDeposito'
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

/** El rótulo de la celda que lleva el id de la descarga y el número de sucursal. */
const ROTULO_ID_PLANILLA = 'ID de planilla:'
const ROTULO_SUCURSAL_PLANILLA = 'Sucursal:'
/** El día en que se bajó, como se escribe arriba y como se lee al subirla. */
const ROTULO_DIA_PLANILLA = 'Stock del'
const DIA_EN_TEXTO = new RegExp(`^${ROTULO_DIA_PLANILLA} (\\d{2})/(\\d{2})/(\\d{4})`)
const UUID_EN_TEXTO = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * La línea de la planilla que dice si los camiones de hoy ya salieron. Es la que
 * lee quien cuenta y la que se vuelve a leer al subirla (`camionesDeTexto`): si
 * cambia el texto, tiene que seguir diciendo «ya salieron» o «todavía no salieron».
 */
function textoCamiones(camionesSalieron: boolean, hayEnCamiones: boolean): string {
  if (!camionesSalieron) return 'Los camiones de hoy todavía no salieron: contá también lo que ya está cargado en ellos.'
  return hayEnCamiones
    ? 'Los camiones de hoy ya salieron: lo que llevan no se cuenta.'
    : 'Los camiones de hoy ya salieron o no llevan nada de esta planilla.'
}

/** La respuesta que trae un texto de la planilla, o null si no la dice. */
function camionesDeTexto(texto: string): boolean | null {
  if (!/camiones de hoy/i.test(texto)) return null
  if (/todav[ií]a no salieron/i.test(texto)) return false
  return /ya salieron/i.test(texto) ? true : null
}

const COLUMNAS_CONTROL_STOCK = [
  { titulo: 'Código', ancho: 11 },
  { titulo: 'Producto', ancho: 34 },
  { titulo: 'Categoría', ancho: 15 },
  { titulo: 'Stock Sistema', ancho: 9 },
  { titulo: 'Vendido en depósito', ancho: 12 },
  { titulo: 'Tiene que haber', ancho: 9 },
  { titulo: 'Stock Real', ancho: 11 },
  { titulo: 'Diferencia', ancho: 11 },
]
/** Los títulos van en la fila 7; los datos, desde la siguiente. */
const FILA_TITULOS_CONTROL_STOCK = 7

/**
 * Cuántos renglones ocupa un texto en una columna, cortando por palabra. Es una cuenta aproximada
 * (el ancho de una columna se mide en dígitos): Excel no ajusta solo el alto de una fila que ya lo
 * trae, y al que le falta le corta el nombre en la hoja impresa.
 */
function renglonesQueOcupa(texto: string, ancho: number): number {
  const mide = (palabra: string): number =>
    [...palabra].reduce((suma, letra) => suma + (/[A-ZÁÉÍÓÚÑ0-9]/.test(letra) ? 1 : 0.85), 0)
  let renglones = 1
  let usado = 0
  for (const palabra of texto.split(/\s+/).filter(Boolean)) {
    const largo = mide(palabra)
    if (usado > 0 && usado + 0.5 + largo > ancho) {
      renglones += 1
      usado = largo
    } else {
      usado += (usado > 0 ? 0.5 : 0) + largo
    }
  }
  return renglones
}

/**
 * Exporta la planilla para contar el depósito, con lo que contestó
 * `planilla_control_stock()` en ese momento. Se cuenta con la hoja impresa en la
 * mano: arriba dice qué se cuenta, y entra a lo ancho en una A4 vertical.
 *
 * «Diferencia» es lo contado menos «Tiene que haber» (stock + vendido que sigue
 * en el depósito), no menos el stock: lo vendido que todavía no salió se ve en el
 * piso y parecía un sobrante.
 *
 * #1295: cada descarga lleva un id propio arriba ("ID de planilla"), y
 * aplicar_control_stock no aplica dos veces el mismo. El control entra por
 * diferencia contra los números de la descarga: subir otra vez el mismo
 * archivo volvía a restar cada diferencia. Devuelve el id.
 */
export async function exportControlStock(
  planilla: PlanillaControlStock,
  camionesSalieron: boolean,
  filtros: Record<string, unknown> = {}
): Promise<string> {
  const { productos, sucursal, sucursal_id: sucursalId, leida_at: leidaAt } = planilla
  const planillaId = nuevoRequestId()
  void registrarExportacion({
    recurso: 'productos.control_stock',
    formato: 'xlsx',
    filas: productos.length,
    filtros: { ...filtros, planilla_id: planillaId, camiones_salieron: camionesSalieron },
  })
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Distribuidora App'
  workbook.created = new Date()

  const hora = new Date(leidaAt).toLocaleTimeString('es-AR', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires',
  })
  const delDia = `${ROTULO_DIA_PLANILLA} ${formatDate(leidaAt)} a las ${hora}`

  const ws = workbook.addWorksheet('Control de Stock', {
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.3 },
      printTitlesRow: `${FILA_TITULOS_CONTROL_STOCK}:${FILA_TITULOS_CONTROL_STOCK}`,
    },
    // Al pie de cada hoja, de dónde y de cuándo es: el encabezado sale sólo en la primera, y se cuenta
    // con las hojas sueltas. En estos textos un «&» es un comando: el de un nombre va doble.
    headerFooter: { oddFooter: `&L${sucursal.replace(/&/g, '&&')}&CPágina &P de &N&R${delDia}` },
  })
  const ultimaCol = COLUMNAS_CONTROL_STOCK.length

  // Título
  ws.mergeCells('A1:H1')
  const titleCell = ws.getCell('A1')
  titleCell.value = 'Control de Stock'
  titleCell.font = { size: 16, bold: true }
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
  ws.getRow(1).height = 30

  // De dónde es y de cuándo son los números, en hora argentina.
  ws.mergeCells('A2:C2')
  ws.getCell('A2').value = `${ROTULO_SUCURSAL_PLANILLA} ${sucursal}`
  ws.getCell('A2').font = { size: 11, bold: true }
  ws.mergeCells('D2:H2')
  ws.getCell('D2').value = delDia
  ws.getCell('D2').font = { size: 11 }
  ws.getCell('D2').alignment = { horizontal: 'right' }

  // Qué se cuenta. Una celda combinada no ajusta sola su alto: va fijo.
  const instrucciones = [
    { texto: QUE_SE_CUENTA, bold: true },
    { texto: textoCamiones(camionesSalieron, hayQuePreguntarPorCamiones(productos)), bold: true },
    { texto: 'Anotá lo contado en la columna amarilla. Lo que no contaste, dejalo vacío. Subila el mismo día.', bold: false },
  ]
  instrucciones.forEach(({ texto, bold }, i) => {
    const fila = 3 + i
    ws.mergeCells(fila, 1, fila, ultimaCol)
    const cell = ws.getCell(fila, 1)
    cell.value = texto
    cell.font = { size: 11, bold }
    cell.alignment = { vertical: 'middle', wrapText: true }
    ws.getRow(fila).height = 18
  })

  // El id de la descarga: sin él la planilla no se puede cargar.
  ws.mergeCells('A6:H6')
  const idCell = ws.getCell('A6')
  idCell.value = `${ROTULO_ID_PLANILLA} ${planillaId} · Sucursal N° ${sucursalId}`
  idCell.font = { size: 8, color: { argb: 'FF808080' } }

  const headerRow = ws.getRow(FILA_TITULOS_CONTROL_STOCK)
  COLUMNAS_CONTROL_STOCK.forEach(({ titulo, ancho }, i) => {
    ws.getColumn(i + 1).width = ancho
    const cell = headerRow.getCell(i + 1)
    cell.value = titulo
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }
    cell.alignment = { horizontal: i >= 3 ? 'center' : 'left', vertical: 'middle', wrapText: true }
    cell.border = {
      top: { style: 'thin' }, bottom: { style: 'thin' },
      left: { style: 'thin' }, right: { style: 'thin' }
    }
  })
  headerRow.height = 36

  // Datos
  const sortedProducts = [...productos].sort((a, b) => (a.categoria || '').localeCompare(b.categoria || '') || a.nombre.localeCompare(b.nombre))
  const primera = FILA_TITULOS_CONTROL_STOCK + 1

  sortedProducts.forEach((p, idx) => {
    const rowNum = primera + idx
    const row = ws.getRow(rowNum)

    row.getCell(1).value = p.codigo || '-'
    row.getCell(2).value = p.nombre
    row.getCell(3).value = p.categoria || 'Sin categoría'
    row.getCell(4).value = p.stock
    row.getCell(5).value = vendidoEnDeposito(p, camionesSalieron)
    row.getCell(6).value = tieneQueHaber(p, camionesSalieron)
    row.getCell(6).font = { bold: true }
    row.getCell(7).value = null // Stock Real - vacío para llenar
    // Fórmula: Stock Real - Tiene que haber
    row.getCell(8).value = { formula: `G${rowNum}-F${rowNum}` } as ExcelJS.CellValue

    // Estilo de las celdas
    for (let col = 1; col <= ultimaCol; col++) {
      const cell = row.getCell(col)
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        right: { style: 'thin', color: { argb: 'FFD9D9D9' } }
      }
      cell.alignment = col >= 4 ? { horizontal: 'center', vertical: 'middle' } : { vertical: 'middle', wrapText: true }
    }

    // Lugar para escribir a mano, y para un nombre largo que ocupa más de un renglón.
    const renglones = [2, 3].map(col => renglonesQueOcupa(String(row.getCell(col).value), COLUMNAS_CONTROL_STOCK[col - 1].ancho))
    row.height = Math.max(24, 4 + 16 * Math.max(...renglones))

    // Fondo alterno
    if (idx % 2 === 1) {
      for (let col = 1; col <= ultimaCol; col++) {
        row.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
      }
    }

    // Columna Stock Real con fondo amarillo claro para indicar que hay que llenar
    row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }
    row.getCell(7).font = { bold: true }
  })

  // Formato condicional en columna Diferencia: rojo si negativo, verde si positivo. Sin contar,
  // la resta da «falta todo»: se tapa, para que la hoja impresa no salga llena de rojos.
  const lastDataRow = FILA_TITULOS_CONTROL_STOCK + sortedProducts.length
  const BLANCO = { argb: 'FFFFFFFF' }
  ws.addConditionalFormatting({
    ref: `H${primera}:H${lastDataRow}`,
    rules: [
      {
        type: 'expression',
        priority: 1,
        formulae: [`ISBLANK($G${primera})`],
        style: { font: { color: BLANCO }, fill: { type: 'pattern', pattern: 'solid', bgColor: BLANCO } }
      },
      {
        type: 'cellIs',
        operator: 'lessThan',
        priority: 2,
        formulae: ['0'],
        style: { font: { color: { argb: 'FF9C0006' }, bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } }
      },
      {
        type: 'cellIs',
        operator: 'greaterThan',
        priority: 3,
        formulae: ['0'],
        style: { font: { color: { argb: 'FF006100' }, bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFC6EFCE' } } }
      }
    ]
  })

  // Fila de totales. La diferencia suma sólo lo contado.
  const totalRow = ws.getRow(lastDataRow + 2)
  totalRow.getCell(3).value = 'TOTALES:'
  totalRow.getCell(3).font = { bold: true }
  totalRow.getCell(3).alignment = { horizontal: 'right' }
  ;['D', 'E', 'F', 'G', 'H'].forEach((letra) => {
    const rango = (col: string): string => `${col}${primera}:${col}${lastDataRow}`
    const cell = totalRow.getCell(letra)
    cell.value = { formula: letra === 'H' ? `SUMIF(${rango('G')},"<>",${rango('H')})` : `SUM(${rango(letra)})` } as ExcelJS.CellValue
    cell.font = { bold: true }
    cell.alignment = { horizontal: 'center' }
  })

  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, `Control_Stock_${fechaLocalISO(new Date(leidaAt))}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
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
  /** Lo que tenía que haber en el depósito al descargarla (columna "Tiene que haber"). */
  tieneQueHaber: number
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
  /** De qué sucursal se bajó: los códigos se repiten entre sucursales. */
  sucursalId: number
  sucursal: string
  /** El día argentino en que se bajó (YYYY-MM-DD): «los camiones de hoy» son los de ese día. */
  dia: string
  /** Lo que se contestó al bajarla: con `false`, lo de los camiones de hoy se contó. */
  camionesSalieron: boolean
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
 * #1254: cada fila trae también lo que "Tiene que haber" según la descarga,
 * porque el conteo se aplica como diferencia contra ese número y no pisando el
 * stock (lo vendido entre el conteo y la carga reaparecía). Y un conteo que no es
 * un entero ≥ 0 no se redondea: vuelve en `invalidas` para que se corrija.
 *
 * #1295: y el "ID de planilla" de arriba de los encabezados. Sin él no se sabe
 * si la planilla ya se aplicó: se rechaza entera, como sin "Tiene que haber", sin
 * la sucursal, sin el día o sin la línea de los camiones de hoy.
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
  const colIndex: { codigo?: number; nombre?: number; stockReal?: number; stockPlanilla?: number; tieneQueHaber?: number } = {}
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
      else if (t.includes('tiene que haber')) colIndex.tieneQueHaber = col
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

  if (colIndex.tieneQueHaber == null) {
    throw new Error('La planilla no trae la columna "Tiene que haber" (se bajó con una versión anterior): lo vendido que sigue en el depósito parecería un sobrante. Descargá una planilla nueva y contá de nuevo.')
  }

  // Lo que va arriba de los encabezados: el id de la descarga, la sucursal, el día y los camiones de hoy.
  let planillaId: string | null = null
  let sucursalId: number | null = null
  let sucursal = ''
  let dia: string | null = null
  const camiones = new Set<boolean>()
  for (let r = 1; r < headerRowNum; r++) {
    const row = ws.getRow(r)
    for (let c = 1; c <= row.cellCount; c++) {
      const texto = String(cellNumber(row.getCell(c).value) ?? '').trim()
      if (!planillaId && norm(texto).includes('planilla')) {
        planillaId = texto.match(UUID_EN_TEXTO)?.[0].toLowerCase() ?? null
        const numero = texto.match(/sucursal n° (\d+)/i)?.[1]
        if (planillaId && numero) sucursalId = Number(numero)
      }
      if (texto.startsWith(ROTULO_SUCURSAL_PLANILLA)) sucursal = texto.slice(ROTULO_SUCURSAL_PLANILLA.length).trim()
      const fecha = texto.match(DIA_EN_TEXTO)
      if (fecha) dia = `${fecha[3]}-${fecha[2]}-${fecha[1]}`
      const respuesta = camionesDeTexto(texto)
      if (respuesta !== null) camiones.add(respuesta)
    }
  }
  if (!planillaId) {
    throw new Error('La planilla no trae su "ID de planilla" (las descargadas antes de esta versión no lo tienen). Descargá una planilla nueva desde el sistema y volvé a contar.')
  }
  if (sucursalId === null) {
    throw new Error('La planilla no dice de qué sucursal es (está al lado del "ID de planilla"). Descargá una planilla nueva y contá de nuevo.')
  }
  if (camiones.size !== 1) {
    throw new Error('La planilla no dice si los camiones de hoy ya habían salido (la línea de arriba se borró o se cambió). Descargá una planilla nueva y contá de nuevo.')
  }
  if (dia === null) {
    throw new Error('La planilla no dice de qué día es (la línea «Stock del…» de arriba se borró o se cambió). Descargá una planilla nueva y contá de nuevo.')
  }
  const camionesSalieron = camiones.has(true)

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

    const tieneQueHaberPlanilla = enteroDeCelda(cellNumber(row.getCell(colIndex.tieneQueHaber).value))
    if (tieneQueHaberPlanilla === null || tieneQueHaberPlanilla < 0) {
      invalidas.push({ ...ident, motivo: 'falta el "Tiene que haber" de la descarga, o no es un número entero mayor o igual a 0' })
      continue
    }

    filas.push({ codigo: ident.codigo, nombre: ident.nombre, stockReal, stockPlanilla, tieneQueHaber: tieneQueHaberPlanilla })
  }
  return { planillaId, sucursalId, sucursal, dia, camionesSalieron, filas, invalidas }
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
