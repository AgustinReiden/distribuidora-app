/**
 * Genera PDF de Recibo de Pedido
 * Soporta dos formatos: A4 profesional y Comanda (75mm ticket)
 * Branding: Crecer Distribuciones
 */
import { jsPDF } from 'jspdf'
import type { PedidoDB, PedidoItemDB } from '../../types/hooks'
import type { RolUsuario } from '../../types'
import { puedeVerPreciosLineaPedido } from '../permisos'
import { A4, TICKET, COLORS, FORMAS_PAGO_LABELS, LEYENDA_VALE_BLANCO, FIRMA_VALE_BLANCO } from './constants'
import {
  formatPrecio,
  formatFecha,
  formatFechaHora,
  generateFilename,
  drawDivider,
  setFillColor,
  setTextColor,
  setDrawColor,
  setHeaderStyle,
  setNormalStyle,
  setItalicStyle
} from './utils'
import { lineaItemImpresion, nombreDeLaLinea } from './utils/lineaItem'
import { idsParaAuditoria, registrarExportacion } from '../../utils/registrarExportacion'
import { ventaDePedido } from '../../utils/montoMinimo'
import { bloqueDeudaComanda, deudaSinBoletasDelLote } from '../../utils/deudaCliente'
import { notaCreditoAplicada, saldoAFavorAplicado, textoNotaCreditoAplicada, textoSaldoAFavorAplicado } from '../../utils/saldoAFavor'

// jsPDF expone `internal.getNumberOfPages` en runtime (alias de getNumberOfPages),
// pero el .d.ts de jspdf no lo declara en el tipo de `internal`.
type InternalConPaginas = jsPDF['internal'] & { getNumberOfPages: () => number }

// Colores de marca Crecer Distribuciones
const BRAND = {
  primary: [22, 101, 52],     // Verde oscuro
  primaryLight: [34, 197, 94], // Verde medio
  accent: [240, 253, 244],     // Verde muy claro (fondo)
  dark: [15, 23, 42],          // Casi negro (slate-900)
  warmGray: [245, 245, 244],   // Piedra claro
}

/**
 * Fecha que va impresa en la comanda y el recibo: la de ENTREGA, como la hoja de
 * ruta, no la de carga. Entregado: la real; si no, la programada; sin ninguna de
 * las dos, `pedidos.fecha`.
 */
export function fechaDeEntrega(
  pedido: Pick<PedidoDB, 'estado' | 'fecha' | 'created_at' | 'fecha_entrega' | 'fecha_entrega_programada'>
): string | Date {
  const real = pedido.estado === 'entregado' ? pedido.fecha_entrega : null
  return real || pedido.fecha_entrega_programada || pedido.fecha || pedido.created_at || new Date()
}

/**
 * Agrupa items de bonificacion repetidos por (producto, promocion, descripcion).
 *
 * El RPC `crear_pedido_completo` inserta UNA fila por bloque de promo aplicado:
 * si una promo regala 2 botellas y el cliente compra 3 promos, se generan 3
 * filas en `pedido_items` con cantidad=2 cada una (mismo producto y promo).
 *
 * Para impresion (comanda y recibo A4) queremos verlas sumadas: "6 botellas
 * (REGALO)" en una sola linea, no "3 x 2 botellas" en tres lineas.
 *
 * Los items NO bonificacion se mantienen sin cambios (el reducer del pedido
 * ya garantiza una fila por producto en pedidos cargados desde la app).
 */
function agruparItemsParaImpresion(items: PedidoItemDB[] | undefined): PedidoItemDB[] {
  if (!items || items.length === 0) return []
  const noBonif: PedidoItemDB[] = []
  const bonifMap = new Map<string, PedidoItemDB>()
  items.forEach(item => {
    if (!item.es_bonificacion) {
      noBonif.push(item)
      return
    }
    const key = [
      item.producto_id ?? item.producto?.id ?? 'null',
      item.promocion_id ?? 'null',
      // El nombre que se imprime, no la descripción cruda: la de un regalo
      // sustituido nombra al producto original (ver nombreDeLaLinea).
      nombreDeLaLinea(item),
      // Una línea de combo nunca se suma con una suelta: precios distintos.
      item.combo_id ?? 'null'
    ].join('|')
    const existing = bonifMap.get(key)
    if (existing) {
      existing.cantidad = (existing.cantidad || 0) + (item.cantidad || 0)
      existing.subtotal = (existing.subtotal || 0) + (item.subtotal || 0)
    } else {
      // Copia superficial para no mutar el item original
      bonifMap.set(key, { ...item, cantidad: item.cantidad || 0, subtotal: item.subtotal || 0 })
    }
  })
  return [...noBonif, ...bonifMap.values()]
}

/**
 * Dibuja el pie de pagina del recibo A4 en la pagina actual del documento.
 * Se llama una vez por cada hoja (ver generarReciboA4): sin esto, un recibo
 * de varias paginas solo tenia pie en la ultima.
 */
function dibujarPieReciboA4(doc: jsPDF, pageWidth: number, margin: number, footerY: number): void {
  setDrawColor(doc, COLORS.gray[200])
  doc.setLineWidth(0.3)
  doc.line(margin, footerY, pageWidth - margin, footerY)

  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  setTextColor(doc, COLORS.gray[400])
  doc.text('Crecer Distribuciones', margin, footerY + 5)
  doc.text('Este documento es comprobante valido de la operacion realizada.', pageWidth / 2, footerY + 5, { align: 'center' })

  doc.setFontSize(7)
  doc.setFont('helvetica', 'italic')
  doc.text(`Generado: ${formatFechaHora(new Date())}`, pageWidth - margin, footerY + 5, { align: 'right' })
}

/**
 * Genera recibo en formato A4 profesional
 */
/** Vale blanco: consumo interno a costo, sin pago ni PAGADO/PENDIENTE (N13). */
function esValeBlanco(pedido: PedidoDB): boolean {
  return pedido.tipo_factura === 'VB'
}

/** Opciones del recibo: formato y, para decidir qué precios se imprimen, el rol de quien lo imprime. */
export interface OpcionesRecibo {
  formato?: 'a4' | 'comanda'
  /**
   * Rol PRIMARIO de quien imprime. En un vale blanco el precio por línea es el
   * costo: si el rol no puede verlo (preventista, o sin rol) la línea sale sin
   * precio ni subtotal y queda sólo el total. Ver `puedeVerPreciosLineaPedido`.
   */
  rol?: RolUsuario | null
  /** id de combo → nombre, para rotular las líneas de combo. Sin él sale "(combo)". */
  nombresCombos?: ReadonlyMap<string, string>
}

function generarReciboA4(pedido: PedidoDB, verPrecios = true, nombresCombos?: ReadonlyMap<string, string>): void {
  const esVB = esValeBlanco(pedido)
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const { width: pageWidth, margin, contentWidth } = A4
  const footerY = 270
  let y = margin

  // === HEADER EMPRESA ===
  // Barra superior de color marca
  setFillColor(doc, BRAND.dark)
  doc.rect(0, 0, pageWidth, 42, 'F')

  // Acento verde en la barra
  setFillColor(doc, BRAND.primary)
  doc.rect(0, 38, pageWidth, 4, 'F')

  // Nombre de la empresa
  setTextColor(doc, COLORS.white)
  doc.setFontSize(24)
  doc.setFont('helvetica', 'bold')
  doc.text('CRECER DISTRIBUCIONES', margin, 20)

  // Subtítulo
  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')
  setTextColor(doc, [180, 200, 180])
  doc.text('Distribuidora mayorista', margin, 28)

  // Recibo info (derecha)
  setTextColor(doc, COLORS.white)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'bold')
  doc.text(esVB ? 'VALE BLANCO' : 'RECIBO DE PEDIDO', pageWidth - margin, 14, { align: 'right' })
  doc.setFontSize(18)
  doc.text(`#${pedido.id}`, pageWidth - margin, 24, { align: 'right' })
  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')
  doc.text(formatFecha(fechaDeEntrega(pedido)), pageWidth - margin, 32, { align: 'right' })

  y = 52

  // === BADGE DE ESTADO ===
  setTextColor(doc, COLORS.black)
  // Un vale blanco no se paga ni se debe: en lugar de PAGADO/PENDIENTE va la
  // leyenda del comprobante.
  const estadoPagoLabel = esVB ? LEYENDA_VALE_BLANCO :
    pedido.estado_pago === 'pagado' ? 'PAGADO' :
    pedido.estado_pago === 'parcial' ? 'PARCIAL' : 'PENDIENTE'
  const badgeColor = esVB ? BRAND.dark :
    pedido.estado_pago === 'pagado' ? BRAND.primary :
    pedido.estado_pago === 'parcial' ? COLORS.yellow[700] : COLORS.red[500]
  setFillColor(doc, badgeColor)
  const badgeWidth = doc.getTextWidth(estadoPagoLabel) + 14
  doc.roundedRect(pageWidth - margin - badgeWidth, y - 5, badgeWidth, 10, 2, 2, 'F')
  setTextColor(doc, COLORS.white)
  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.text(estadoPagoLabel, pageWidth - margin - badgeWidth / 2, y + 1, { align: 'center' })

  // === DATOS DEL CLIENTE ===
  setTextColor(doc, BRAND.primary)
  doc.setFontSize(8)
  doc.setFont('helvetica', 'bold')
  doc.text('DATOS DEL CLIENTE', margin, y)
  y += 5

  // Caja del cliente (alto dinamico si hay horarios)
  const boxHeight = pedido.cliente?.horarios_atencion ? 36 : 30
  setFillColor(doc, BRAND.warmGray)
  doc.roundedRect(margin, y - 2, contentWidth, boxHeight, 3, 3, 'F')
  // Borde izquierdo verde
  setFillColor(doc, BRAND.primary)
  doc.rect(margin, y - 2, 3, boxHeight, 'F')

  setTextColor(doc, BRAND.dark)
  doc.setFontSize(14)
  doc.setFont('helvetica', 'bold')
  doc.text(pedido.cliente?.nombre_fantasia || 'Cliente', margin + 8, y + 6)

  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')
  setTextColor(doc, COLORS.gray[600])

  let clienteY = y + 12
  if (pedido.cliente?.razon_social && pedido.cliente.razon_social !== pedido.cliente.nombre_fantasia) {
    doc.text(pedido.cliente.razon_social, margin + 8, clienteY)
    clienteY += 5
  }
  if (pedido.cliente?.direccion) {
    doc.text(pedido.cliente.direccion, margin + 8, clienteY)
    clienteY += 5
  }
  const contacto = [
    pedido.cliente?.telefono ? `Tel: ${pedido.cliente.telefono}` : null,
    pedido.cliente?.cuit ? `CUIT: ${pedido.cliente.cuit}` : null
  ].filter(Boolean).join('  |  ')
  if (contacto) {
    doc.text(contacto, margin + 8, clienteY)
    clienteY += 5
  }
  if (pedido.cliente?.horarios_atencion) {
    const horarioTxt = `Horario: ${pedido.cliente.horarios_atencion}`
    const horLine = doc.splitTextToSize(horarioTxt, contentWidth - 16)[0] || horarioTxt
    doc.text(horLine, margin + 8, clienteY)
  }

  y += boxHeight + 8

  // === TABLA DE PRODUCTOS ===
  setTextColor(doc, BRAND.primary)
  doc.setFontSize(8)
  doc.setFont('helvetica', 'bold')
  doc.text('DETALLE DE PRODUCTOS', margin, y)
  y += 5

  // Header de tabla
  setFillColor(doc, BRAND.dark)
  doc.roundedRect(margin, y, contentWidth, 9, 2, 2, 'F')
  setTextColor(doc, COLORS.white)
  doc.setFontSize(8)
  doc.setFont('helvetica', 'bold')
  y += 6
  doc.text('PRODUCTO', margin + 5, y)
  doc.text('CANT.', margin + 105, y, { align: 'center' })
  // En un vale blanco cada línea va a costo.
  if (verPrecios) {
    doc.text(esVB ? 'COSTO U.' : 'P. UNIT.', margin + 130, y, { align: 'center' })
    doc.text('SUBTOTAL', contentWidth + margin - 5, y, { align: 'right' })
  }
  y += 6

  // Filas de productos (bonificaciones repetidas se agrupan en una sola linea)
  const items = agruparItemsParaImpresion(pedido.items)
  items.forEach((item, index) => {
    // Alternar color de fila
    if (index % 2 === 0) {
      setFillColor(doc, BRAND.accent)
      doc.rect(margin, y - 4, contentWidth, 9, 'F')
    }

    setTextColor(doc, BRAND.dark)
    doc.setFontSize(9)
    doc.setFont('helvetica', 'normal')

    // Nombre completo del producto (sin truncar, con wrap si necesario).
    // La linea la arma lineaItemImpresion (misma unidad que hojaRutaOptimizada
    // y ordenPreparacion): decide nombre, aclaracion de bulto y, para un
    // regalo de fraccion, la unidad en subunidades con el factor CONGELADO al
    // crear la linea (mig 212), no el vivo de la promo (#591/#592). La tabla
    // ya tiene columna CANT. propia, asi que se descarta el prefijo "Nx ".
    const nombreCompleto = lineaItemImpresion(item, { nombresCombos }).replace(/^\d+x\s+/, '')
    const nombreLines = doc.splitTextToSize(nombreCompleto, 90)
    doc.text(nombreLines[0], margin + 5, y)

    doc.text(String(item.cantidad), margin + 105, y, { align: 'center' })
    if (verPrecios) {
      doc.text(formatPrecio(item.precio_unitario), margin + 130, y, { align: 'center' })

      doc.setFont('helvetica', 'bold')
      doc.text(
        formatPrecio(item.subtotal || item.precio_unitario * item.cantidad),
        contentWidth + margin - 5, y, { align: 'right' }
      )
    }

    y += 9

    // Si el nombre tiene más de una línea
    if (nombreLines.length > 1) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8)
      setTextColor(doc, COLORS.gray[500])
      doc.text(nombreLines[1], margin + 5, y - 4)
      y += 4
    }

    // Paginación
    if (y > 255) {
      doc.addPage()
      y = margin
    }
  })

  // Si el bloque que sigue (alto `needed`) no entra antes del pie, salta de
  // pagina. Sin esto, con 13-14 items el bloque de pago se pisaba con el pie
  // (fijo en footerY) y con 15 "Saldo pendiente" caia fuera de la hoja A4.
  const ensureSpace = (needed: number): void => {
    if (y + needed > footerY - 5) {
      doc.addPage()
      y = margin
    }
  }

  // Línea antes del total
  y += 3
  setDrawColor(doc, COLORS.gray[200])
  doc.setLineWidth(0.5)
  doc.line(margin + 80, y, margin + contentWidth, y)
  y += 8

  // === ENVÍO (cargo efectivo: lo que el total suma por encima de los productos) ===
  const cargoEnvio = esVB ? 0 : pedido.total - ventaDePedido(pedido)
  if (cargoEnvio > 0) {
    ensureSpace(28)
    setTextColor(doc, COLORS.black)
    doc.setFontSize(10)
    doc.setFont('helvetica', 'normal')
    doc.text('Envío', margin + 97, y - 1)
    doc.text(formatPrecio(cargoEnvio), contentWidth + margin - 7, y - 1, { align: 'right' })
    y += 7
  }

  // === TOTAL ===
  ensureSpace(20)
  setFillColor(doc, BRAND.dark)
  doc.roundedRect(margin + 90, y - 6, contentWidth - 90, 16, 3, 3, 'F')
  setTextColor(doc, COLORS.white)
  doc.setFontSize(11)
  doc.setFont('helvetica', 'bold')
  doc.text(esVB ? 'TOTAL A COSTO:' : 'TOTAL:', margin + 97, y + 4)
  doc.setFontSize(16)
  doc.text(formatPrecio(pedido.total), contentWidth + margin - 7, y + 4, { align: 'right' })
  setTextColor(doc, COLORS.black)

  y += 20

  if (esVB) {
    // === VALE BLANCO: sin bloque de pago; firma de quien recibe ===
    ensureSpace(30)
    doc.setFontSize(9)
    doc.setFont('helvetica', 'bold')
    setTextColor(doc, BRAND.dark)
    doc.text(LEYENDA_VALE_BLANCO, margin, y)
    doc.setFont('helvetica', 'normal')
    setTextColor(doc, COLORS.gray[600])
    doc.text('Comprobante de consumo interno a costo. No es venta ni genera deuda.', margin, y + 5)
    y += 20
    setDrawColor(doc, COLORS.gray[500])
    doc.setLineWidth(0.3)
    doc.line(margin + 90, y, margin + contentWidth, y)
    doc.setFontSize(8)
    doc.text(FIRMA_VALE_BLANCO, margin + 90 + (contentWidth - 90) / 2, y + 4, { align: 'center' })
    y += 12
  } else {
  // === INFORMACIÓN DE PAGO ===
  // #1469: lo que la boleta absorbió del saldo a favor del cliente, y #1538 (B4) lo
  // que trajo de una nota de crédito, con su rótulo. Los dos ya están en "Monto
  // pagado". Con los dos, la NC va en una fila más y la caja crece.
  const textoSaldoFavor = textoSaldoAFavorAplicado(saldoAFavorAplicado(pedido.pagos))
  const textoNotaCredito = textoNotaCreditoAplicada(notaCreditoAplicada(pedido.pagos))
  const filaExtra = textoSaldoFavor && textoNotaCredito ? 6 : 0
  ensureSpace(30 + filaExtra)
  setFillColor(doc, BRAND.accent)
  doc.roundedRect(margin, y, contentWidth, 22 + filaExtra, 3, 3, 'F')
  // Borde izquierdo verde
  setFillColor(doc, BRAND.primaryLight)
  doc.rect(margin, y, 3, 22 + filaExtra, 'F')

  doc.setFontSize(8)
  doc.setFont('helvetica', 'bold')
  setTextColor(doc, BRAND.primary)
  doc.text('INFORMACION DE PAGO', margin + 8, y + 6)

  doc.setFont('helvetica', 'normal')
  setTextColor(doc, COLORS.gray[700])
  doc.setFontSize(9)

  const formaPagoLabel = FORMAS_PAGO_LABELS[pedido.forma_pago ?? ''] || pedido.forma_pago || 'Efectivo'
  doc.text(`Forma de pago: ${formaPagoLabel}`, margin + 8, y + 13)

  const montoPagado = pedido.monto_pagado ?? (pedido.estado_pago === 'pagado' ? pedido.total : 0)
  doc.text(`Monto pagado: ${formatPrecio(montoPagado)}`, margin + 80, y + 13)

  // En la misma fila que el saldo pendiente.
  if (textoSaldoFavor) {
    doc.setFont('helvetica', 'normal')
    setTextColor(doc, COLORS.gray[700])
    doc.text(textoSaldoFavor, margin + 80, y + 19)
  }
  if (textoNotaCredito) {
    doc.setFont('helvetica', 'normal')
    setTextColor(doc, COLORS.gray[700])
    doc.text(textoNotaCredito, margin + 80, y + 19 + filaExtra)
  }

  if (pedido.estado_pago === 'parcial') {
    const saldo = pedido.total - montoPagado
    doc.setFont('helvetica', 'bold')
    setTextColor(doc, COLORS.red[700])
    doc.text(`Saldo pendiente: ${formatPrecio(saldo)}`, margin + 8, y + 19)
  }

  y += 30 + filaExtra
  }

  // === NOTAS ===
  if (pedido.notas) {
    ensureSpace(24)
    setFillColor(doc, [255, 251, 235])
    doc.roundedRect(margin, y, contentWidth, 18, 3, 3, 'F')
    setFillColor(doc, COLORS.yellow[700])
    doc.rect(margin, y, 3, 18, 'F')

    doc.setFontSize(8)
    doc.setFont('helvetica', 'bold')
    setTextColor(doc, COLORS.yellow[700])
    doc.text('OBSERVACIONES', margin + 8, y + 6)
    doc.setFont('helvetica', 'normal')
    setTextColor(doc, COLORS.gray[600])
    doc.setFontSize(9)
    const notasLines = doc.splitTextToSize(pedido.notas, contentWidth - 15)
    doc.text(notasLines.slice(0, 2), margin + 8, y + 12)
    y += 24
  }

  // === TRANSPORTISTA ===
  // «Repartió», no «Entregado por»: es el chofer asignado. Quién marcó la
  // entrega es otro dato (`pedidos.entregado_por`, #1555) y puede ser otra persona.
  if (pedido.transportista?.nombre) {
    ensureSpace(8)
    doc.setFontSize(9)
    doc.setFont('helvetica', 'normal')
    setTextColor(doc, COLORS.gray[500])
    doc.text(`Repartió: ${pedido.transportista.nombre}`, margin, y)
    y += 8
  }

  // === PIE DE PÁGINA (en cada hoja, no solo la ultima) ===
  const totalPaginas = (doc.internal as InternalConPaginas).getNumberOfPages()
  for (let pagina = 1; pagina <= totalPaginas; pagina++) {
    doc.setPage(pagina)
    dibujarPieReciboA4(doc, pageWidth, margin, footerY)
  }

  doc.save(generateFilename('recibo-pedido', pedido.id?.toString()))
}

/** Papel que queda abajo del pie, para que la cortadora no muerda el texto. */
const MARGEN_INFERIOR_COMANDA = 5
/** Alto minimo del ticket, aunque el pedido sea corto. */
const ALTO_MINIMO_COMANDA = 110
/**
 * Alto maximo de una hoja del ticket. La comandera imprime sobre un papel de hasta
 * 297 mm y corta lo que sobra sin avisar (pedido 16244: 385 mm en una sola pagina,
 * se perdieron 3 productos, el total y la firma). Un pedido mas largo sale en varias
 * hojas y la comandera corta entre una y otra. Queda por debajo de 297 para no
 * depender del margen del driver.
 */
const ALTO_MAXIMO_COMANDA = 290

/**
 * Un tramo del ticket que no se parte entre dos hojas: dibuja desde `y` y devuelve
 * donde quedo (el ultimo texto). Su alto no depende de `y`, asi que se mide
 * dibujandolo en seco: el alto sale del mismo dibujo, no de una estimacion aparte
 * que un cambio pueda desincronizar (#937). Cada tramo fija su propio estilo,
 * porque puede caer despues del encabezado de otra hoja.
 */
type Tramo = (doc: jsPDF, y: number) => number

interface TramoComanda {
  dibujar: Tramo
  /** Un renglon de producto: si pasa a otra hoja, se repite la columna «PRODUCTO». */
  esRenglon?: boolean
}

interface HojaComanda {
  tramos: Tramo[]
  alto: number
}

/**
 * Doc de medicion: una hoja de ticket alta de sobra donde se dibuja la comanda
 * en seco para saber hasta donde llega. Nunca se guarda ni se imprime.
 */
function nuevoMedidorComanda(): jsPDF {
  return new jsPDF({ orientation: 'portrait', unit: 'mm', format: [TICKET.width, 2000] })
}

/** «PRODUCTO    SUBT.», arriba de los renglones de cada hoja que los tenga. */
function columnasComanda(verPrecios: boolean): Tramo {
  const { width: ticketWidth, margin } = TICKET
  return (doc, y) => {
    setHeaderStyle(doc, 9)
    doc.text('PRODUCTO', margin, y)
    if (verPrecios) doc.text('SUBT.', ticketWidth - margin, y, { align: 'right' })
    return y + 4
  }
}

/** Los tramos de la comanda de un pedido, en el orden en que se imprimen. */
function tramosComanda(pedido: PedidoDB, verPrecios: boolean, nombresCombos?: ReadonlyMap<string, string>): TramoComanda[] {
  const { width: ticketWidth, margin, contentWidth } = TICKET
  const esVB = esValeBlanco(pedido)
  const tramos: TramoComanda[] = []

  // === HEADER Y CLIENTE ===
  tramos.push({ dibujar: (doc, y) => {
    doc.setTextColor(0, 0, 0)
    setHeaderStyle(doc, 14)
    doc.text('CRECER', ticketWidth / 2, y + 5, { align: 'center' })
    y += 7
    doc.setFontSize(9)
    doc.setFont('helvetica', 'normal')
    doc.text('DISTRIBUCIONES', ticketWidth / 2, y + 2, { align: 'center' })
    y += 6

    // Número de recibo y fecha
    setHeaderStyle(doc, 11)
    doc.text(`Recibo #${pedido.id}`, ticketWidth / 2, y, { align: 'center' })
    y += 5
    setNormalStyle(doc, 9)
    // Igual que la hoja de ruta: la fecha es la de entrega, no la de carga.
    doc.text(formatFecha(fechaDeEntrega(pedido)), ticketWidth / 2, y, { align: 'center' })
    y += 4
    if (esVB) {
      y += 1
      setHeaderStyle(doc, 10)
      doc.splitTextToSize(LEYENDA_VALE_BLANCO, contentWidth).forEach((line: string) => {
        doc.text(line, ticketWidth / 2, y, { align: 'center' })
        y += 4
      })
      setNormalStyle(doc, 9)
    }

    drawDivider(doc, y, margin, ticketWidth - margin, 0.5)
    y += 5

    // === CLIENTE ===
    setHeaderStyle(doc, 12)
    const nombreLines = doc.splitTextToSize(pedido.cliente?.nombre_fantasia || 'Cliente', contentWidth)
    nombreLines.forEach((line: string) => {
      doc.text(line, margin, y)
      y += 5
    })
    setNormalStyle(doc, 9)
    if (pedido.cliente?.razon_social && pedido.cliente.razon_social !== pedido.cliente.nombre_fantasia) {
      const razonLines = doc.splitTextToSize(pedido.cliente.razon_social, contentWidth)
      razonLines.slice(0, 2).forEach((line: string) => {
        doc.text(line, margin, y)
        y += 4
      })
    }
    if (pedido.cliente?.direccion) {
      const dirLines = doc.splitTextToSize(pedido.cliente.direccion, contentWidth)
      dirLines.slice(0, 2).forEach((line: string) => {
        doc.text(line, margin, y)
        y += 4
      })
    }
    if (pedido.cliente?.telefono) {
      doc.text(`Tel: ${pedido.cliente.telefono}`, margin, y)
      y += 4
    }
    if (pedido.cliente?.horarios_atencion) {
      const horLines = doc.splitTextToSize(`Hor: ${pedido.cliente.horarios_atencion}`, contentWidth)
      horLines.slice(0, 2).forEach((line: string) => {
        doc.text(line, margin, y)
        y += 4
      })
    }
    y += 1

    drawDivider(doc, y, margin, ticketWidth - margin, 0.3)
    y += 4

    // === CAMBIO / DEVOLUCIÓN (parada canal='cambio'): banner + qué retirar/entregar ===
    // Sin el detalle (pedido.cambio) no hay nada que imprimir: sin el embed
    // cambio:recorrido_cambios (ej. la comanda individual desde PedidoCard) el
    // cartel solo, sin qué retirar ni qué entregar, no le sirve al chofer.
    const cambioDetalle = Array.isArray(pedido.cambio) ? pedido.cambio[0] : pedido.cambio
    if (pedido.canal === 'cambio' && cambioDetalle) {
      setHeaderStyle(doc, 11)
      doc.text('CAMBIO / DEVOLUCION', ticketWidth / 2, y, { align: 'center' })
      y += 5
      setNormalStyle(doc, 9)
      doc.splitTextToSize(`Retirar: ${cambioDetalle.cantidad_devuelta ?? '?'}x ${cambioDetalle.producto_devuelto_nombre || 'producto'}`, contentWidth)
        .forEach((line: string) => { doc.text(line, margin, y); y += 4 })
      doc.splitTextToSize(`Entregar: ${cambioDetalle.cantidad_entregada ?? '?'}x ${cambioDetalle.producto_entregado_nombre || 'producto'}`, contentWidth)
        .forEach((line: string) => { doc.text(line, margin, y); y += 4 })
      y += 1
    }
    return y
  } })

  // === PRODUCTOS ===
  // Agrupamos bonificaciones repetidas: 3 filas de 2 unidades de la misma
  // promo -> una sola linea de 6 unidades.
  const items = agruparItemsParaImpresion(pedido.items)
  const columnas = columnasComanda(verPrecios)
  if (items.length === 0) tramos.push({ dibujar: columnas })

  items.forEach((item, i) => {
    const renglon: Tramo = (doc, y) => {
      setNormalStyle(doc, 9)
      const subtotal = item.subtotal || item.precio_unitario * item.cantidad
      const esBonif = !!item.es_bonificacion

      // La linea la arma lineaItemImpresion: mismo criterio que hojaRutaOptimizada
      // y ordenPreparacion, con el factor congelado al crear la linea (mig 212)
      // en vez del vivo de la promo (#591/#592).
      const lineaProducto = lineaItemImpresion(item, { nombresCombos })

      const nombreLines = doc.splitTextToSize(lineaProducto, verPrecios ? contentWidth - 26 : contentWidth)
      nombreLines.forEach((line: string, idx: number) => {
        doc.text(line, margin, y)
        if (idx === 0 && verPrecios) {
          doc.text(formatPrecio(subtotal), ticketWidth - margin, y, { align: 'right' })
        }
        y += 4
      })
      // Detalle: para items comprados muestra "cantidad x precio_unit"; para regalos
      // se omite (no aporta info — precio es 0 y la cantidad ya esta en el header).
      if (!esBonif && verPrecios) {
        doc.setFontSize(7)
        doc.setTextColor(100, 100, 100)
        doc.text(`${item.cantidad} x ${formatPrecio(item.precio_unitario)}`, margin + 3, y)
        doc.setTextColor(0, 0, 0)
        doc.setFontSize(9)
        y += 3.5
      } else if (esBonif || verPrecios) {
        y += 1
      }
      return y
    }
    // La columna va en el mismo tramo que el primer renglon: no queda sola al pie.
    tramos.push({ dibujar: i === 0 ? (doc, y) => renglon(doc, columnas(doc, y)) : renglon, esRenglon: i > 0 })
  })

  // === ENVÍO, TOTAL Y ESTADO DE PAGO ===
  tramos.push({ dibujar: (doc, y) => {
    y += 1
    drawDivider(doc, y, margin, ticketWidth - margin, 0.5)
    y += 5

    // === ENVÍO ===
    const cargoEnvioComanda = esVB ? 0 : pedido.total - ventaDePedido(pedido)
    if (cargoEnvioComanda > 0) {
      setNormalStyle(doc, 10)
      doc.text('Envío', margin, y)
      doc.text(formatPrecio(cargoEnvioComanda), ticketWidth - margin, y, { align: 'right' })
      y += 5
    }

    // === TOTAL ===
    setHeaderStyle(doc, 14)
    doc.text(esVB ? 'A COSTO:' : 'TOTAL:', margin, y)
    doc.text(formatPrecio(pedido.total), ticketWidth - margin, y, { align: 'right' })
    y += 6

    // Estado de pago. Un vale blanco no tiene forma ni estado de pago (N13).
    if (!esVB) {
      setNormalStyle(doc, 10)
      const formaPagoLabel = FORMAS_PAGO_LABELS[pedido.forma_pago ?? ''] || pedido.forma_pago || 'Efectivo'
      doc.text(`${formaPagoLabel}`, margin, y)

      const estadoPagoLabel = pedido.estado_pago === 'pagado' ? 'PAGADO' :
        pedido.estado_pago === 'parcial' ? 'PARCIAL' : 'PENDIENTE'
      setHeaderStyle(doc, 10)
      doc.text(estadoPagoLabel, ticketWidth - margin, y, { align: 'right' })
      y += 4

      if (pedido.estado_pago === 'parcial') {
        setNormalStyle(doc, 9)
        const montoPagado = pedido.monto_pagado || 0
        doc.text(`Pagado: ${formatPrecio(montoPagado)}`, margin, y)
        doc.text(`Saldo: ${formatPrecio(pedido.total - montoPagado)}`, ticketWidth - margin, y, { align: 'right' })
        y += 4
      }

      // #1469: lo que la boleta absorbió del saldo a favor del cliente: el chofer no
      // se lo cobra.
      const textoSaldoFavorTicket = textoSaldoAFavorAplicado(saldoAFavorAplicado(pedido.pagos))
      if (textoSaldoFavorTicket) {
        setNormalStyle(doc, 9)
        doc.text(textoSaldoFavorTicket, margin, y)
        y += 4
      }
      // #1538 (B4): lo que trajo de una nota de crédito, con su rótulo.
      const textoNotaCreditoTicket = textoNotaCreditoAplicada(notaCreditoAplicada(pedido.pagos))
      if (textoNotaCreditoTicket) {
        setNormalStyle(doc, 9)
        doc.text(textoNotaCreditoTicket, margin, y)
        y += 4
      }
    }
    return y
  } })

  // === DEUDA ANTERIOR ===
  // Va despues del total del pedido y antes de las notas: primero lo que se
  // entrega, despues lo que ademas hay que cobrar. El transportista necesita el
  // detalle, no solo el total: con el numero suelto no puede imputar el cobro.
  // Sale en las DOS copias, la del cliente incluida (decision explicita).
  const deuda = bloqueDeudaComanda(pedido.deuda_previa, pedido.deuda_previa_detalle)
  if (deuda) {
    tramos.push({ dibujar: (doc, y) => {
      y += 2
      drawDivider(doc, y, margin, ticketWidth - margin, 0.5)
      y += 5
      setHeaderStyle(doc, 11)
      doc.text('DEUDA ANTERIOR:', margin, y)
      doc.text(formatPrecio(deuda.total), ticketWidth - margin, y, { align: 'right' })
      y += 5
      setNormalStyle(doc, 9)
      deuda.lineas.forEach(linea => {
        doc.text(linea.etiqueta, margin + 3, y)
        doc.text(formatPrecio(linea.monto), ticketWidth - margin, y, { align: 'right' })
        y += 4
      })
      return y
    } })
  }

  // === NOTAS ===
  const notas = pedido.notas
  if (notas) {
    tramos.push({ dibujar: (doc, y) => {
      y += 2
      drawDivider(doc, y, margin, ticketWidth - margin, 0.2)
      y += 3
      setItalicStyle(doc, 9)
      const notasLines = doc.splitTextToSize(notas, contentWidth)
      notasLines.slice(0, 3).forEach((line: string) => {
        doc.text(line, margin, y)
        y += 3.5
      })
      return y
    } })
  }

  // === FIRMA Y PIE ===
  // La firma del cliente va en la comanda y no en la hoja de ruta: es el papel
  // que queda de la entrega. Espacio para firmar arriba de la linea.
  tramos.push({ dibujar: (doc, y) => {
    y += 12
    doc.setDrawColor(0, 0, 0)
    doc.setLineWidth(0.3)
    doc.line(margin + 8, y, ticketWidth - margin - 8, y)
    y += 3.5
    setNormalStyle(doc, 8)
    doc.text(esVB ? FIRMA_VALE_BLANCO : 'Firma y aclaración', ticketWidth / 2, y, { align: 'center' })

    y += 3
    drawDivider(doc, y, margin, ticketWidth - margin, 0.3)
    y += 4
    setItalicStyle(doc, 7)
    doc.text('Crecer Distribuciones', ticketWidth / 2, y, { align: 'center' })
    y += 3
    doc.text('DOCUMENTO NO VALIDO COMO FACTURA', ticketWidth / 2, y, { align: 'center' })
    return y
  } })

  return tramos
}

/** Al pie de una hoja que no es la ultima. */
function avisoSigue(hojaSiguiente: number): Tramo {
  const { width: ticketWidth, margin } = TICKET
  return (doc, y) => {
    y += 1
    drawDivider(doc, y, margin, ticketWidth - margin, 0.3)
    y += 4
    setItalicStyle(doc, 8)
    doc.text(`Sigue en la hoja ${hojaSiguiente}`, ticketWidth / 2, y, { align: 'center' })
    return y
  }
}

/**
 * Arriba de cada hoja que sigue: la comandera la corta aparte, asi que dice de que
 * pedido y cliente es. `total` se lee al dibujar, cuando ya se sabe.
 */
function encabezadoSigue(pedido: PedidoDB, hoja: number, total: { hojas: number }): Tramo {
  const { width: ticketWidth, margin, contentWidth } = TICKET
  return (doc, y) => {
    doc.setTextColor(0, 0, 0)
    setHeaderStyle(doc, 11)
    doc.text(`Recibo #${pedido.id} (cont.)`, ticketWidth / 2, y + 4, { align: 'center' })
    y += 9
    setNormalStyle(doc, 9)
    doc.text(`Hoja ${hoja} de ${total.hojas}`, ticketWidth / 2, y, { align: 'center' })
    y += 5
    if (esValeBlanco(pedido)) {
      setHeaderStyle(doc, 10)
      doc.splitTextToSize(LEYENDA_VALE_BLANCO, contentWidth).forEach((line: string) => {
        doc.text(line, ticketWidth / 2, y, { align: 'center' })
        y += 4
      })
    }
    setHeaderStyle(doc, 12)
    doc.splitTextToSize(pedido.cliente?.nombre_fantasia || 'Cliente', contentWidth).forEach((line: string) => {
      doc.text(line, margin, y)
      y += 5
    })
    drawDivider(doc, y, margin, ticketWidth - margin, 0.5)
    return y + 4
  }
}

/**
 * Reparte la comanda en hojas de hasta ALTO_MAXIMO_COMANDA, midiendo cada tramo en
 * seco en `medidor`. El alto de cada hoja ES el formato de su pagina: lo que quede
 * por debajo no sale impreso.
 */
function repartirComanda(medidor: jsPDF, pedido: PedidoDB, verPrecios = true, nombresCombos?: ReadonlyMap<string, string>): HojaComanda[] {
  const { margin } = TICKET
  const limite = ALTO_MAXIMO_COMANDA - MARGEN_INFERIOR_COMANDA
  const tramos = tramosComanda(pedido, verPrecios, nombresCombos)
  const altoDe = (t: Tramo): number => t(medidor, 0)
  const altos = tramos.map(t => altoDe(t.dibujar))
  const altoAviso = altoDe(avisoSigue(2))
  const total = { hojas: 1 }

  const hojas: { tramos: Tramo[]; y: number }[] = [{ tramos: [], y: margin }]
  const sumar = (t: Tramo, alto: number): void => {
    const hoja = hojas[hojas.length - 1]
    hoja.tramos.push(t)
    hoja.y += alto
  }

  tramos.forEach((t, i) => {
    const hoja = hojas[hojas.length - 1]
    // Si todo lo que queda entra, no hace falta lugar para el aviso.
    const resto = altos.slice(i).reduce((suma, a) => suma + a, 0)
    const noEntra = hoja.y + resto > limite && hoja.y + altos[i] + altoAviso > limite
    if (noEntra && hoja.tramos.length > 0) {
      const siguiente = hojas.length + 1
      sumar(avisoSigue(siguiente), altoAviso)
      hojas.push({ tramos: [], y: margin })
      const encabezado = encabezadoSigue(pedido, siguiente, total)
      sumar(encabezado, altoDe(encabezado))
      if (t.esRenglon) {
        const columnas = columnasComanda(verPrecios)
        sumar(columnas, altoDe(columnas))
      }
    }
    sumar(t.dibujar, altos[i])
  })
  total.hojas = hojas.length

  return hojas.map(h => ({
    tramos: h.tramos,
    alto: Math.max(Math.ceil(h.y + MARGEN_INFERIOR_COMANDA), ALTO_MINIMO_COMANDA),
  }))
}

/** Dibuja una hoja en la pagina actual del documento. */
function dibujarHojaComanda(doc: jsPDF, hoja: HojaComanda): void {
  hoja.tramos.reduce<number>((y, tramo) => tramo(doc, y), TICKET.margin)
}

/**
 * Genera recibo en formato Comanda (75mm ticket) - pedido individual
 */
function generarReciboComanda(pedido: PedidoDB, verPrecios = true, nombresCombos?: ReadonlyMap<string, string>): void {
  const { width: ticketWidth } = TICKET
  const hojas = repartirComanda(nuevoMedidorComanda(), pedido, verPrecios, nombresCombos)

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [ticketWidth, hojas[0].alto] })
  hojas.forEach((hoja, i) => {
    if (i > 0) doc.addPage([ticketWidth, hoja.alto])
    dibujarHojaComanda(doc, hoja)
  })
  doc.save(generateFilename('recibo-comanda', pedido.id?.toString()))
}

/**
 * Genera multiples comandas para impresion en comandera con corte automatico.
 * Cada pedido se imprime por duplicado, cada copia en pagina separada (un pedido
 * largo ocupa varias, ver repartirComanda).
 * La impresora termica corta en cada salto de pagina.
 */
export function generarComandasMultiples(pedidos: PedidoDB[], options: Pick<OpcionesRecibo, 'rol' | 'nombresCombos'> = {}): void {
  if (!pedidos || pedidos.length === 0) return
  // #1802: la impresión queda en la auditoría (sin esperarla: window.open necesita el clic fresco).
  void registrarExportacion({
    recurso: 'pedidos.comandas',
    formato: 'pdf',
    filas: pedidos.length,
    filtros: { pedidos: idsParaAuditoria(pedidos.map(p => p.id)) },
  })

  const { width: ticketWidth } = TICKET
  let doc: jsPDF | null = null
  // Un pedido anterior del mismo cliente impreso en esta misma tanda tiene su
  // propia comanda: no va también en la deuda anterior de otro (#936).
  const idsTanda = new Set(pedidos.map(p => String(p.id)))
  const tanda = pedidos.map(p => deudaSinBoletasDelLote(p, idsTanda))
  // Se mide todo antes de crear el doc de impresion, con un solo medidor.
  const medidor = nuevoMedidorComanda()
  // El precio por línea de un vale blanco se decide por pedido: la tanda puede mezclar VB y ZZ.
  const comandas = tanda.map(p =>
    repartirComanda(medidor, p, puedeVerPreciosLineaPedido(options.rol, p.tipo_factura), options.nombresCombos))

  for (const hojas of comandas) {
    // Cada pedido se imprime 2 veces (duplicado), con sus hojas seguidas.
    for (let copia = 0; copia < 2; copia++) {
      for (const hoja of hojas) {
        if (!doc) {
          doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [ticketWidth, hoja.alto] })
        } else {
          doc.addPage([ticketWidth, hoja.alto])
        }
        dibujarHojaComanda(doc, hoja)
      }
    }
  }

  if (doc) {
    doc.autoPrint()
    // El navegador puede bloquear la ventana: sin esto las comandas no salían y nada lo decía (03-3).
    if (window.open(doc.output('bloburl'), '_blank') === null) {
      doc.save(generateFilename('comandas'))
    }
  }
}

/**
 * Genera PDF de Recibo de Pedido
 * @param pedido - Datos del pedido completo (con items y cliente)
 * @param _empresa - (deprecated) No se usa, branding hardcodeado
 * @param options.formato - Formato de salida (default: 'a4')
 * @param options.rol - Rol de quien imprime: en un vale blanco, sin acceso a costos no se imprimen precios por línea
 * @returns Descarga el PDF
 */
export function generarReciboPedido(pedido: PedidoDB, _empresa: unknown = {}, options: OpcionesRecibo = {}): void {
  const formato = options.formato || 'a4'
  const verPrecios = puedeVerPreciosLineaPedido(options.rol, pedido.tipo_factura)
  // #1802: la descarga queda en la auditoría (sin esperarla).
  void registrarExportacion({
    recurso: 'pedidos.recibo',
    formato: 'pdf',
    filas: 1,
    filtros: { pedido_id: pedido.id ?? null, formato_recibo: formato },
  })
  if (formato === 'comanda') {
    generarReciboComanda(pedido, verPrecios, options.nombresCombos)
  } else {
    generarReciboA4(pedido, verPrecios, options.nombresCombos)
  }
}
