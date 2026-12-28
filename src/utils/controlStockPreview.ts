/**
 * Preview de la carga de una planilla de control de stock (#1254).
 *
 * La diferencia es lo contado menos lo que TENÍA QUE HABER en el depósito
 * (stock + vendido que sigue en el piso, ver `controlStockDeposito`), y se suma
 * al stock de ahora: es lo mismo que hace la RPC `aplicar_control_stock`.
 *
 * Una venta en el medio baja uno y sube el otro: «tiene que haber» no cambia y
 * el conteo sigue valiendo. Si cambió, entró o salió mercadería del piso, y no
 * se sabe si fue antes o después de contar: ese producto no se aplica y se
 * cuenta de nuevo, aunque lo contado coincida con la planilla.
 *
 * `productos` es lo que contesta el servidor al subirla; la RPC lo vuelve a
 * leer bloqueado y es la que decide (`rechazados`).
 */
import type { ControlStockRow } from './excel'
import { claveCodigoProducto } from './codigoProducto'
import { tieneQueHaber, type ProductoPlanillaControlStock } from './controlStockDeposito'

export interface ItemControlStock {
  producto: ProductoPlanillaControlStock
  stockPlanilla: number
  /** Lo que tenía que haber en el depósito, según la planilla. */
  tieneQueHaber: number
  stockReal: number
  /** contado − tiene que haber: lo que se aplica. */
  diferencia: number
  stockActual: number
  stockNuevo: number
  /** Falta más que el stock libre: la RPC no lo aplica. */
  quedaNegativo: boolean
}

export interface ItemARecontar {
  producto: ProductoPlanillaControlStock
  /** Lo que tenía que haber cuando se bajó la planilla. */
  tieneQueHaber: number
  tieneQueHaberAhora: number
}

export interface PreviewControlStock {
  /** Productos con diferencia ≠ 0. */
  cambios: ItemControlStock[]
  /** Productos en los que se movió mercadería desde la descarga: no se aplican. */
  recontar: ItemARecontar[]
  /** Productos contados que coinciden con la planilla: no hay nada que aplicar. */
  sinCambio: number
  sinAsociar: ControlStockRow[]
  /** Un producto en más de una fila: no se sabe cuál vale. Traba toda la planilla. */
  repetidos: { producto: ProductoPlanillaControlStock; filas: number }[]
  /** Filas cuyo código es de un producto con otro nombre. Traba toda la planilla. */
  codigosDeOtro: { fila: ControlStockRow; producto: ProductoPlanillaControlStock }[]
}

const claveNombre = (nombre: string | null | undefined): string =>
  (nombre ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * El producto de una fila: por código, y si no lo trae (o no existe), por nombre.
 * Con el código de un producto y el nombre de otro no se elige: `esDeOtro`. Se
 * corrió una columna, y el conteo iría a parar al producto equivocado.
 */
export function buscarProductoControlStock(
  row: Pick<ControlStockRow, 'codigo' | 'nombre'>,
  productos: ProductoPlanillaControlStock[],
): { producto: ProductoPlanillaControlStock; esDeOtro: boolean } | undefined {
  const codigo = claveCodigoProducto(row.codigo)
  const nombre = claveNombre(row.nombre)
  const porCodigo = codigo && productos.find(p => claveCodigoProducto(p.codigo) === codigo)
  if (porCodigo) return { producto: porCodigo, esDeOtro: nombre !== '' && claveNombre(porCodigo.nombre) !== nombre }
  const porNombre = nombre && productos.find(p => claveNombre(p.nombre) === nombre)
  return porNombre ? { producto: porNombre, esDeOtro: false } : undefined
}

export function armarPreviewControlStock(
  filas: ControlStockRow[],
  productos: ProductoPlanillaControlStock[],
  camionesSalieron: boolean,
): PreviewControlStock {
  const porProducto = new Map<string, { producto: ProductoPlanillaControlStock; filas: ControlStockRow[] }>()
  const r: PreviewControlStock = {
    cambios: [], recontar: [], sinCambio: 0, sinAsociar: [], repetidos: [], codigosDeOtro: [],
  }
  for (const fila of filas) {
    const encontrado = buscarProductoControlStock(fila, productos)
    if (!encontrado) {
      r.sinAsociar.push(fila)
      continue
    }
    const { producto } = encontrado
    if (encontrado.esDeOtro) {
      r.codigosDeOtro.push({ fila, producto })
      continue
    }
    const clave = String(producto.producto_id)
    const grupo = porProducto.get(clave)
    if (grupo) grupo.filas.push(fila)
    else porProducto.set(clave, { producto, filas: [fila] })
  }

  for (const { producto, filas: suyas } of porProducto.values()) {
    if (suyas.length > 1) {
      r.repetidos.push({ producto, filas: suyas.length })
      continue
    }
    const { stockReal, stockPlanilla, tieneQueHaber: debia } = suyas[0]
    const debeAhora = tieneQueHaber(producto, camionesSalieron)
    if (debeAhora !== debia) {
      r.recontar.push({ producto, tieneQueHaber: debia, tieneQueHaberAhora: debeAhora })
      continue
    }
    const diferencia = stockReal - debia
    if (diferencia === 0) {
      r.sinCambio++
      continue
    }
    const stockActual = producto.stock
    const stockNuevo = stockActual + diferencia
    r.cambios.push({
      producto, stockPlanilla, tieneQueHaber: debia, stockReal, diferencia,
      stockActual, stockNuevo, quedaNegativo: stockNuevo < 0,
    })
  }
  return r
}
