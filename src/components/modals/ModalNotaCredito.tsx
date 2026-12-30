import React, { useState, useMemo } from 'react'
import { X, FileText, AlertTriangle } from 'lucide-react'
import { Button } from '../ui/Button'
import NumberInput from '../ui/NumberInput'
import { fechaLocalISO, formatPrecio } from '../../utils/formatters'
import { motivoFechaNotaCompra } from '../../utils/fechaNotaCompra'
import CampoFechaNotaCompra from '../compras/CampoFechaNotaCompra'
import { parsePrecio } from '../../utils/calculations'
import { motivoPlataTipeada } from '../../utils/normalizarNumero'
import { CampoNumero } from '../ui/CampoNumero'
import { normalizarLetra, tipoParaCosto } from '../../utils/letraComprobante'
import type { CondicionIva, NotaCreditoDB, NotaCreditoFormInput } from '../../types'
import {
  calcularIINotaCredito,
  calcularTotalesNotaCredito,
  costosAcreditablesPorProducto,
  maxEnFactura,
  multiploFactura,
  notasVigentes,
  pluralEtiqueta,
  razonDeRenglon,
  repartirAcreditadoPorLinea,
  rotuloFactura,
  textoEnMedidaFactura,
  restanteAcreditableCompra,
  totalesAjusteNotaCredito,
} from '../../utils/notaCredito'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { useAtrasCierraModal } from '../../hooks/useAtrasCierraModal'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { EnCapa } from '../ui/vidrio'

interface CompraItem {
  /** `compra_items.id`: la clave de la línea. Ver `LineaCompraNC`. */
  id: string
  producto_id: string
  producto?: { id: string; nombre: string } | null
  cantidad: number
  costo_unitario: number
  bonificacion?: number
  /** Snapshots fiscales de la línea original (mig 113/177) */
  porcentaje_iva?: number | null
  condicion_iva?: CondicionIva | null
  /** Neto bonificado de la línea: base del reparto del II (mig 280). */
  subtotal?: number | string | null
  /** Tasa efectiva de II de la línea, en % (mig 280). */
  impuestos_internos?: number | string | null
  /** mig 590 (#1775): lo que dice el papel del renglón. `unidades_factura` de la factura son `unidades_stock` de stock. */
  unidades_factura?: number | null
  unidades_stock?: number | null
  etiqueta_factura?: string | null
}

/** Devolución de mercadería (baja stock) o ajuste sin mercadería (mig 280). */
type ModoNota = 'devolucion' | 'ajuste'

export interface ModalNotaCreditoProps {
  compra: {
    id: string
    items: CompraItem[]
    proveedor_nombre?: string
    proveedor?: { nombre: string } | null
    numero_factura?: string
    /** La nota no puede ser anterior. */
    fecha_compra?: string | null
    /** ZZ: no hay crédito fiscal; un ajuste es sólo un total. */
    tipo_factura?: string | null
    /** mig 293. FC B o C: tampoco hay crédito fiscal, el ajuste es un total como en ZZ. */
    letra_comprobante?: string | null
    /** II que liquidó la factura: se reparte entre lo devuelto. */
    impuestos_internos?: number | string | null
    /** Total de la factura: el tope de un ajuste sin mercadería (#1557). */
    total?: number | string | null
  }
  notasExistentes: NotaCreditoDB[]
  /** Hasta qué día del mes entra una nota del mes anterior, para quien no es admin. Sin valor (admin), sin ese tope. */
  diasMesAnterior?: number | null
  onSave: (data: NotaCreditoFormInput) => Promise<void>
  onClose: () => void
}

export default function ModalNotaCredito({
  compra,
  notasExistentes,
  diasMesAnterior = null,
  onSave,
  onClose,
}: ModalNotaCreditoProps): React.ReactElement {
  // Modal hecho a mano (no pasa por `ui/Dialog`): el «atrás» del teléfono lo cierra (decisión 4 del dueño, #1603).
  useAtrasCierraModal(onClose)
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles()
  const [saving, setSaving] = useState(false)
  const [modo, setModo] = useState<ModoNota>('devolucion')
  const [motivo, setMotivo] = useState('')
  const [numeroNota, setNumeroNota] = useState('')
  // La del papel: el mes en el que resta. Arranca en hoy.
  const [fecha, setFecha] = useState(() => fechaLocalISO())
  const fechaEntra = motivoFechaNotaCompra(fecha, { fechaCompra: compra.fecha_compra, diasMesAnterior }) === null
  // ZZ, B y C (mig 293): lo pagado es el costo y no hay IVA que acreditar, así
  // que el ajuste es un total. La devolución ya sale sin IVA sola: las líneas de
  // una B/C están guardadas con alícuota 0.
  const sinCredito = tipoParaCosto(
    compra.tipo_factura === 'ZZ' ? 'ZZ' : 'FC', normalizarLetra(compra.letra_comprobante),
  ) === 'ZZ'
  const esZZ = compra.tipo_factura === 'ZZ'
  // Ajuste sin mercadería. El IVA no se propone (#1380): el ajuste no tiene
  // líneas de las que sacar una alícuota, y una compra puede ser mixta o exenta.
  // Arranca vacío y hay que cargarlo (0 si la nota no lleva).
  const [ajNeto, setAjNeto] = useState(0)
  const [ajIvaTexto, setAjIvaTexto] = useState('')
  // Cargado y legible (B20): lo que no se entiende no se guarda como un IVA 0.
  const ajIvaCargado = ajIvaTexto.trim() !== '' && motivoPlataTipeada(ajIvaTexto) === null
  const [ajII, setAjII] = useState(0)
  const [ajTotalZZ, setAjTotalZZ] = useState(0)
  // Todo lo que indexa las líneas va por `compra_items.id` y no por
  // `producto_id`: la misma factura puede traer el mismo producto en dos
  // renglones, y con el producto como clave las dos filas compartían cantidad
  // —tipear 3 en una ponía 3 en la otra y la nota acreditaba 6—.
  // En un renglón convertido (#1775, D4) la cantidad va en la medida de la factura («2 cajas»), y
  // el server la pasa a stock con la razón de ESE renglón; en uno 1:1, en unidades de stock.
  const [cantidades, setCantidades] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {}
    for (const item of compra.items) {
      initial[item.id] = 0
    }
    return initial
  })

  // Lo ya acreditado sale de las notas existentes: por producto, y por renglón si la nota lo dice
  // (#1775). Se baja a las líneas en `repartirAcreditadoPorLinea`.
  const { maxCreditable, yaAcreditadoPorLinea } = useMemo(() => {
    const { max, ya } = repartirAcreditadoPorLinea(compra.items, notasExistentes)
    return { maxCreditable: max, yaAcreditadoPorLinea: ya }
  }, [compra.items, notasExistentes])

  // #1471: cada producto se acredita al costo neto (con su bonificación)
  // promedio de sus renglones, que es lo que calcula y guarda la base.
  const costosAcreditables = useMemo(() => costosAcreditablesPorProducto(compra.items), [compra.items])

  // Calculate subtotal from credited items
  const { subtotal, iva, itemsConCantidad } = useMemo(
    () => calcularTotalesNotaCredito(compra.items, cantidades),
    [cantidades, compra.items],
  )

  // II de lo devuelto: vista previa. La base lo recalcula con la misma regla
  // (`ii_nota_credito_compra`, mig 280) y es la que guarda.
  const iiDevolucion = useMemo(() => {
    const porProducto: Record<string, number> = {}
    for (const it of itemsConCantidad) {
      porProducto[it.productoId] = (porProducto[it.productoId] || 0) + it.cantidad
    }
    // Con el tope de lo que le queda del II a la compra (CMP-b4): las devoluciones vigentes.
    return calcularIINotaCredito(compra, porProducto, notasExistentes)
  }, [compra, itemsConCantidad, notasExistentes])

  const ajuste = useMemo(() => totalesAjusteNotaCredito({
    tipoFactura: sinCredito ? 'ZZ' : 'FC',
    neto: ajNeto,
    iva: parsePrecio(ajIvaTexto),
    impuestosInternos: ajII,
    totalZZ: ajTotalZZ,
  }), [sinCredito, ajNeto, ajIvaTexto, ajII, ajTotalZZ])

  // #1557 (CMP-2): un ajuste no pasa lo que le queda a la compra (su total
  // menos las notas que ya tiene). La base tiene el mismo tope y es la que
  // decide; acá se avisa antes de guardar.
  const restanteCompra = useMemo(
    () => restanteAcreditableCompra(compra.total, notasExistentes),
    [compra.total, notasExistentes],
  )
  const ajusteExcede = restanteCompra !== null && ajuste.total > restanteCompra

  const totalDevolucion = subtotal + iva + iiDevolucion
  // #1590-c: la devolución tiene el mismo tope, pero sólo si la compra ya tiene un
  // ajuste (decisión del dueño, #1565): sin ajustes, devolver toda la mercadería
  // entra siempre aunque acredite más que el total. Es la regla de
  // `registrar_nota_credito`, pero acá es sólo un AVISO, no bloquea: el server
  // compara el importe NETO de los descuentos de la compra
  // (`_compra_factor_neto`, mig 523), un factor que el modal no tiene, y con
  // un descuento de cabecera acepta lo que este total bruto parece pasar. Decide
  // el server, y su rechazo ya se muestra.
  // Sólo un ajuste VIGENTE pone tope a la devolución, como en la base (mig 523/526).
  const tieneAjuste = notasVigentes(notasExistentes).some(n => n.tipo === 'ajuste')
  const devolucionExcede = tieneAjuste && restanteCompra !== null && Math.round(totalDevolucion * 100) / 100 > restanteCompra
  const puedeGuardar = fechaEntra && (modo === 'devolucion'
    ? itemsConCantidad.length > 0
    : ajuste.total > 0 && !ajusteExcede && motivo.trim() !== '' && (sinCredito || ajIvaCargado))

  const handleCantidadChange = (lineaId: string, value: string) => {
    const num = parseInt(value, 10)
    if (isNaN(num) || num < 0) {
      setCantidades(prev => ({ ...prev, [lineaId]: 0 }))
    } else {
      // El máximo lo pone el campo en rojo (B23): acá no se recorta.
      setCantidades(prev => ({ ...prev, [lineaId]: num }))
    }
  }

  const handleGuardar = async () => {
    if (!puedeGuardar || ilegibles.hay) return
    setSaving(true)
    try {
      const data: NotaCreditoFormInput = modo === 'devolucion'
        ? {
            compraId: compra.id,
            numeroNota: numeroNota || null,
            motivo: motivo || null,
            subtotal,
            iva,
            total: totalDevolucion,
            impuestosInternos: iiDevolucion,
            fecha,
            items: itemsConCantidad,
          }
        : {
            compraId: compra.id,
            numeroNota: numeroNota || null,
            motivo: motivo.trim(),
            subtotal: ajuste.subtotal,
            iva: ajuste.iva,
            total: ajuste.total,
            impuestosInternos: ajuste.impuestosInternos,
            fecha,
            items: [],
          }
      await onSave(data)
    } finally {
      setSaving(false)
    }
  }

  const referencia = compra.numero_factura
    ? `Factura ${compra.numero_factura}`
    : compra.proveedor?.nombre || compra.proveedor_nombre || `Compra #${compra.id}`

  return (
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-700">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg">
                <FileText className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-800 dark:text-white">
                  Nota de Credito
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {referencia}
                </p>
              </div>
            </div>
            <Button onClick={onClose} variant="ghost" size="iconSm" aria-label="Cerrar">
              <X className="w-5 h-5 text-gray-500" />
            </Button>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div role="group" aria-label="Tipo de nota de crédito" className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={modo === 'devolucion' ? 'primary' : 'secondary'}
                size="md"
                aria-pressed={modo === 'devolucion'}
                onClick={() => setModo('devolucion')}
              >
                Devolución de mercadería
              </Button>
              <Button
                type="button"
                variant={modo === 'ajuste' ? 'primary' : 'secondary'}
                size="md"
                aria-pressed={modo === 'ajuste'}
                onClick={() => setModo('ajuste')}
              >
                Ajuste sin mercadería
              </Button>
            </div>

            {modo === 'ajuste' ? (
              <AjusteSinMercaderia
                esZZ={sinCredito}
                leyenda={esZZ ? 'Compra ZZ: sin IVA ni crédito fiscal.' : `Factura ${normalizarLetra(compra.letra_comprobante)}: el IVA no es crédito fiscal, el ajuste es el total.`}
                neto={ajNeto}
                iva={ajIvaTexto}
                ii={ajII}
                totalZZ={ajTotalZZ}
                onNeto={setAjNeto}
                onIva={setAjIvaTexto}
                onII={setAjII}
                onTotalZZ={setAjTotalZZ}
              />
            ) : (<>
            {/* Warning if all items fully credited */}
            {compra.items.every(item => (maxCreditable[item.id] || 0) <= 0) && (
              <div className="flex items-center gap-2 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-yellow-600 flex-shrink-0" />
                <p className="text-sm text-yellow-700 dark:text-yellow-400">
                  Todos los items de esta compra ya fueron acreditados en su totalidad.
                </p>
              </div>
            )}

            {/* Items table */}
            <div className="bg-gray-50 dark:bg-gray-900 rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-100 dark:bg-gray-800">
                  <tr>
                    <th className="text-left px-4 py-2 text-gray-600 dark:text-gray-400">Producto</th>
                    <th className="text-center px-4 py-2 text-gray-600 dark:text-gray-400">Cant. Original</th>
                    <th className="text-center px-4 py-2 text-gray-600 dark:text-gray-400">Ya Acreditado</th>
                    <th className="text-center px-4 py-2 text-gray-600 dark:text-gray-400">A Acreditar</th>
                    <th className="text-right px-4 py-2 text-gray-600 dark:text-gray-400">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y dark:divide-gray-700">
                  {compra.items.map((item) => {
                    const ya = yaAcreditadoPorLinea[item.id] || 0
                    const max = maxCreditable[item.id] || 0
                    const cant = cantidades[item.id] || 0
                    const razon = razonDeRenglon(item)
                    const nombre = item.producto?.nombre || 'Producto'
                    // Convertido: el tope y lo que se tipea van en la medida de la factura.
                    const maxCampo = razon ? maxEnFactura(max, razon) : max
                    const cantStock = razon ? (cant * razon.unidadesStock) / razon.unidadesFactura : cant
                    const multiplo = razon ? multiploFactura(razon) : 1
                    const costoAcreditable = costosAcreditables[item.producto_id]?.costo ?? 0
                    const itemSubtotal = cantStock * costoAcreditable
                    const unidad = razon ? (razon.etiqueta ? pluralEtiqueta(razon.etiqueta) : 'u. de factura') : 'u'

                    return (
                      <tr key={item.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-gray-800 dark:text-white">
                            {nombre}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {formatPrecio(costoAcreditable)} c/u
                            {Math.abs(costoAcreditable - item.costo_unitario) > 0.005 && (
                              <span className="block" title="Costo neto de la bonificación, promedio de los renglones del producto en la factura">
                                neto de bonif. (factura: {formatPrecio(item.costo_unitario)})
                              </span>
                            )}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-center text-gray-800 dark:text-white">
                          {razon ? textoEnMedidaFactura(item.cantidad, razon) : item.cantidad}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={ya > 0 ? 'text-orange-600 dark:text-orange-400 font-medium' : 'text-gray-400 dark:text-gray-500'}>
                            {razon && ya > 0 ? textoEnMedidaFactura(ya, razon) : ya}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <NumberInput
                            integer
                            min={0}
                            max={maxCampo}
                            motivoMax={razon
                              ? `Quedan ${rotuloFactura(maxCampo, razon.etiqueta)} para devolver`
                              : `Quedan ${max} para devolver`}
                            multiplo={multiplo}
                            motivoMultiplo={razon
                              ? `No da unidades enteras de stock (${textoEnMedidaFactura((multiplo * razon.unidadesStock) / razon.unidadesFactura, razon)}): va de a ${multiplo}`
                              : undefined}
                            emptyValue={0}
                            commitOnChange
                            value={cant}
                            aria-label={razon
                              ? `Cantidad a acreditar de ${nombre} en ${unidad}`
                              : `Cantidad a acreditar de ${nombre}`}
                            onChange={(n) => handleCantidadChange(item.id, String(n))}
                            // H6a de la revisión de C7: con un valor cargado no se deshabilita (si el límite bajó a 0
                            // queda en rojo y hay que poder corregirlo).
                            disabled={maxCampo <= 0 && cant <= 0}
                            className="w-20 px-2 py-1 text-center border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-800 dark:text-white disabled:opacity-50 disabled:cursor-not-allowed focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                          />
                          {razon && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{unidad}</p>}
                          {razon && cant > 0 && (
                            <p className="text-xs text-gray-500 dark:text-gray-400" data-testid={`nc-equivalencia-${item.id}`}>= {cantStock} u</p>
                          )}
                          {maxCampo > 0 && (
                            <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                              max: {razon ? rotuloFactura(maxCampo, razon.etiqueta) : maxCampo}
                            </p>
                          )}
                          {razon && max > 0 && maxCampo <= 0 && (
                            <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">{textoEnMedidaFactura(max, razon)}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-gray-800 dark:text-white">
                          {cant > 0 ? formatPrecio(itemSubtotal) : '-'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            </>)}

            {/* La fecha del papel */}
            <div>
              <CampoFechaNotaCompra
                value={fecha}
                onChange={setFecha}
                fechaCompra={compra.fecha_compra}
                diasMesAnterior={diasMesAnterior}
                labelClassName="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                className={inputClase}
              />
            </div>

            {/* Motivo */}
            <div>
              <label htmlFor="nc-motivo" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {modo === 'ajuste' ? 'Motivo (obligatorio)' : 'Motivo'}
              </label>
              <textarea
                id="nc-motivo"
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder={modo === 'ajuste'
                  ? 'Ej: descuento por volumen, diferencia de precio, impuesto interno mal liquidado'
                  : 'Motivo de la nota de credito...'}
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-800 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
              />
            </div>

            {/* Numero de nota */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Numero de nota (opcional)
              </label>
              <input
                type="text"
                value={numeroNota}
                onChange={(e) => setNumeroNota(e.target.value)}
                placeholder="Ej: NC-0001"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-800 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            {/* Totals */}
            <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-4">
              {modo === 'devolucion' ? (
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600 dark:text-gray-400">Subtotal:</span>
                  <span className="font-medium text-gray-800 dark:text-white">{formatPrecio(subtotal)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  {/* Ya no es un 21% fijo: sale de la alícuota de cada línea. */}
                  <span className="text-gray-600 dark:text-gray-400">IVA:</span>
                  <span className="font-medium text-gray-800 dark:text-white">{formatPrecio(iva)}</span>
                </div>
                {iiDevolucion > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600 dark:text-gray-400">Impuestos internos:</span>
                    <span className="font-medium text-gray-800 dark:text-white" data-testid="nc-ii">{formatPrecio(iiDevolucion)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-bold pt-2 border-t border-blue-200 dark:border-blue-800">
                  <span className="text-gray-800 dark:text-white">Total:</span>
                  <span className="text-blue-600" data-testid="nc-total">{formatPrecio(totalDevolucion)}</span>
                </div>
                {tieneAjuste && restanteCompra !== null && (
                  <p
                    role={devolucionExcede ? 'status' : undefined}
                    data-testid="nc-devolucion-restante"
                    className={`text-xs ${devolucionExcede ? 'text-amber-700 dark:text-amber-400' : 'text-gray-600 dark:text-gray-400'}`}
                  >
                    {devolucionExcede
                      ? `Puede superar lo que le queda a la compra: ${formatPrecio(Math.max(restanteCompra, 0))} (su total menos las notas que ya tiene, contando los ajustes). Al guardar, el sistema lo mide con el importe neto de los descuentos de la factura y avisa si no entra.`
                      : `Le quedan ${formatPrecio(Math.max(restanteCompra, 0))} por acreditar (su total menos las notas que ya tiene, contando los ajustes).`}
                  </p>
                )}
              </div>
              ) : (
              <div className="space-y-2">
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  No mueve stock ni costos: en el reporte gerencial suma a &quot;Descuentos de proveedores&quot; en el mes de la nota.
                </p>
                <div className="flex justify-between text-lg font-bold pt-2 border-t border-blue-200 dark:border-blue-800">
                  <span className="text-gray-800 dark:text-white">Total:</span>
                  <span className="text-blue-600" data-testid="nc-total">{formatPrecio(ajuste.total)}</span>
                </div>
                {restanteCompra !== null && (
                  <p
                    role={ajusteExcede ? 'alert' : undefined}
                    data-testid="nc-ajuste-restante"
                    className={`text-xs ${ajusteExcede ? 'text-red-600 dark:text-red-400' : 'text-gray-600 dark:text-gray-400'}`}
                  >
                    {ajusteExcede
                      ? `Supera lo que le queda a la compra: ${formatPrecio(Math.max(restanteCompra, 0))} (su total menos las notas que ya tiene).`
                      : `Le quedan ${formatPrecio(Math.max(restanteCompra, 0))} por acreditar (su total menos las notas que ya tiene).`}
                  </p>
                )}
              </div>
              )}
            </div>
          </div>

          {/* Footer */}
          {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
          <AvisoCamposEnRojo className="mb-2" />
          <div className="flex gap-3 p-4 border-t dark:border-gray-700">
            <Button variant="secondary" size="md" onClick={onClose} className="flex-1">
              Cancelar
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={handleGuardar}
              disabled={saving || !puedeGuardar || ilegibles.hay}
              className="flex-1"
            >
              {saving ? 'Guardando...' : 'Guardar'}
            </Button>
          </div>
        </div>
      </div>
    </EnCapa.Provider>
    </RegistroIlegiblesContext.Provider>
  )
}

const inputClase = 'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-800 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500'

/**
 * Importes de una nota sin mercadería. FC: neto, IVA (sin valor propuesto: se
 * carga a mano, 0 si no lleva) e II. ZZ: sólo el total, porque lo pagado ya es el costo final
 * y no hay crédito fiscal que acreditar.
 */
function AjusteSinMercaderia({ esZZ, leyenda, neto, iva, ii, totalZZ, onNeto, onIva, onII, onTotalZZ }: {
  esZZ: boolean
  leyenda: string
  neto: number
  iva: string
  ii: number
  totalZZ: number
  onNeto: (n: number) => void
  onIva: (texto: string) => void
  onII: (n: number) => void
  onTotalZZ: (n: number) => void
}): React.ReactElement {
  if (esZZ) {
    return (
      <div>
        <label htmlFor="nc-aj-total" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
          Total que acredita el proveedor
        </label>
        <NumberInput id="nc-aj-total" min={0} emptyValue={0} commitOnChange value={totalZZ} onChange={onTotalZZ} className={inputClase} />
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{leyenda}</p>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label htmlFor="nc-aj-neto" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Neto</label>
        <NumberInput id="nc-aj-neto" min={0} emptyValue={0} commitOnChange value={neto} onChange={onNeto} className={inputClase} />
      </div>
      <div>
        <label htmlFor="nc-aj-iva" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">IVA</label>
        {/* B20 (D17): los miles los pone el campo y el punto tipeado es la coma, como en el Neto. */}
        <CampoNumero
          id="nc-aj-iva"
          required
          placeholder="0 si no lleva"
          value={iva}
          onChange={onIva}
          className={inputClase}
        />
        {!/\d/.test(iva) && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">
            Falta cargar el IVA de la nota (0 si no lleva).
          </p>
        )}
      </div>
      <div>
        <label htmlFor="nc-aj-ii" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Impuestos internos</label>
        <NumberInput id="nc-aj-ii" min={0} emptyValue={0} commitOnChange value={ii} onChange={onII} className={inputClase} />
      </div>
    </div>
  )
}
