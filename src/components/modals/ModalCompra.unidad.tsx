/**
 * La unidad de la factura de un renglón de compra (#1775, paquete 3): el pie del renglón con la
 * conversión a stock («= 24 u a $ 83,333333»), el motivo en rojo de lo que no da entero
 * (decisión 1), el selector de la unidad para esta compra y la casilla «Recordar para este
 * proveedor» (decisión 3, sin marcar).
 */
import { useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button } from '../ui/Button'
import { NumberInput } from '../ui/NumberInput'
import { RegistroPropio } from '../ui/RegistroPropio'
import { useAnotarIlegible } from '../../hooks/useRegistroIlegibles'
import { formatPrecio } from '../../utils/formatters'
import {
  MAX_ETIQUETA, MAX_RAZON, crearRazon, mismaRazon, motivoConversion, textoRazon, tieneRazon,
} from '../../utils/renglonUnidadCompra'
import type { RazonCompra } from '../../utils/renglonUnidadCompra'
import type { CompraItemForm } from './ModalCompra.reducer'
import { useUnidadCompra } from './ModalCompra.unidadContexto'

const numero = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 3 })

/** «$ 83,333333»: el costo por unidad de stock de un renglón convertido tiene 6 decimales. */
function costoStock(n: number): string {
  if (Math.abs(n * 100 - Math.round(n * 100)) < 1e-6) return formatPrecio(n)
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 6 }).format(n)
}

/** Dos enteros y un rótulo: «[1] [caja] = [12] u de stock». */
export function EditorRazon({ inicial, onAplicar, onCancelar, idBase }: {
  inicial: RazonCompra | null;
  onAplicar: (razon: RazonCompra | null) => void;
  onCancelar: () => void;
  idBase: string;
}): ReactElement {
  const [f, setF] = useState<number>(inicial?.unidadesFactura ?? 1)
  const [s, setS] = useState<number>(inicial?.unidadesStock ?? 1)
  const [etiqueta, setEtiqueta] = useState(inicial?.etiqueta ?? '')
  return (
    <RegistroPropio>
      {({ hay, aviso }) => (
        <div className="mt-1 flex flex-wrap items-center gap-1 rounded border border-blue-200 bg-blue-50 p-2 text-xs dark:border-blue-800 dark:bg-blue-900/20">
          <NumberInput
            id={`${idBase}-f`}
            aria-label="Cuántos de la factura"
            integer
            min={1}
            max={MAX_RAZON}
            motivoMin="Al menos 1"
            motivoMax={`Hasta ${MAX_RAZON.toLocaleString('es-AR')}`}
            value={f}
            onChange={setF}
            commitOnChange
            className="w-14 rounded border px-1 py-0.5 text-right dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          />
          <input
            type="text"
            aria-label="Unidad de la factura (caja, pack, unidad)"
            placeholder="caja"
            maxLength={MAX_ETIQUETA}
            value={etiqueta}
            onChange={e => setEtiqueta(e.target.value)}
            className="w-20 rounded border px-1 py-0.5 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          />
          <span>de la factura =</span>
          <NumberInput
            id={`${idBase}-s`}
            aria-label="Cuántas unidades de stock"
            integer
            min={1}
            max={MAX_RAZON}
            motivoMin="Al menos 1"
            motivoMax={`Hasta ${MAX_RAZON.toLocaleString('es-AR')}`}
            value={s}
            onChange={setS}
            commitOnChange
            className="w-14 rounded border px-1 py-0.5 text-right dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          />
          <span>u de stock</span>
          <Button
            type="button"
            size="sm"
            disabled={hay}
            onClick={() => { if (!hay) onAplicar(crearRazon(f, s, etiqueta)) }}
          >
            Usar
          </Button>
          <button type="button" onClick={onCancelar} className="px-1 text-gray-600 underline dark:text-gray-300">
            Cancelar
          </button>
          {aviso}
        </div>
      )}
    </RegistroPropio>
  )
}

/** El motivo de lo que no da entero, en rojo y anotado en el registro: frena el Guardar. */
function MotivoNoCierra({ motivo }: { motivo: string | null }): ReactElement | null {
  const ref = useRef<HTMLParagraphElement>(null)
  useAnotarIlegible(motivo, ref)
  if (!motivo) return null
  return (
    <p ref={ref} tabIndex={-1} role="alert" className="mt-1 text-xs font-medium text-red-600 dark:text-red-400">
      {motivo}
    </p>
  )
}

const OTRA = '__otra__'

/**
 * El pie del renglón: la unidad de la factura y lo que da en stock. En 'ver' (sin contexto) es
 * sólo texto, y sólo si el renglón vino en otra unidad.
 */
export function PieUnidadRenglon({ item, index }: { item: CompraItemForm; index: number }): ReactElement | null {
  const ctx = useUnidadCompra()
  const [editando, setEditando] = useState(false)
  const id = useId()
  const motivo = motivoConversion(item)
  const conversion = tieneRazon(item) && !motivo
    ? `= ${numero(item.cantidad)} u de stock a ${costoStock(item.costoUnitario)} c/u`
    : null

  if (!ctx) {
    if (!tieneRazon(item)) return null
    return (
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
        En la factura: {textoRazon(item.razon)} {conversion && `· ${conversion}`}
      </p>
    )
  }

  const productoId = String(item.productoId)
  const actual = item.razon ?? null
  // Las opciones: 1:1, la de la ficha, las del proveedor y la que tiene el renglón, sin repetir.
  const opciones: Array<{ razon: RazonCompra | null; origen: string }> = []
  const sumar = (razon: RazonCompra | null, origen: string) => {
    if (!opciones.some(o => mismaRazon(o.razon, razon))) opciones.push({ razon, origen })
  }
  for (const r of ctx.delProveedor(productoId)) sumar(r, 'como factura este proveedor')
  const deFicha = ctx.delProducto(productoId)
  if (deFicha) sumar(deFicha, 'de la ficha')
  sumar(null, '')
  sumar(actual, 'de esta compra')
  const elegida = opciones.findIndex(o => mismaRazon(o.razon, actual))

  return (
    <div className="mt-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="flex items-center gap-1 text-gray-600 dark:text-gray-300">
          <span>Unidad de la factura:</span>
          <select
            aria-label={`Unidad de la factura de ${item.productoNombre}`}
            value={editando ? OTRA : String(elegida)}
            onChange={e => {
              if (e.target.value === OTRA) { setEditando(true); return }
              setEditando(false)
              // El valor es el índice de la opción, no un número tipeado.
              ctx.onRazon(index, opciones.find((_, k) => String(k) === e.target.value)?.razon ?? null)
            }}
            className="rounded border px-1 py-0.5 dark:border-gray-600 dark:bg-gray-700 dark:text-white"
          >
            {opciones.map((o, k) => (
              <option key={k} value={String(k)}>
                {o.razon ? textoRazon(o.razon) : '1:1 (igual que el stock)'}{o.origen ? ` · ${o.origen}` : ''}
              </option>
            ))}
            <option value={OTRA}>Otra…</option>
          </select>
        </label>
        {conversion && <span className="text-gray-600 dark:text-gray-300">{conversion}</span>}
        {/* Un renglón escaneado aprende su unidad con la equivalencia de su línea (SET_RAZON_ITEM). */}
        {ctx.onRecordar && !(item.origenesEscaneo?.length) && (
          <label className="flex items-center gap-1 text-gray-600 dark:text-gray-300">
            <input
              type="checkbox"
              checked={!!item.recordarRazon}
              onChange={e => ctx.onRecordar?.(index, e.target.checked)}
              aria-label={`Recordar la unidad de ${item.productoNombre} para este proveedor`}
            />
            Recordar para este proveedor
          </label>
        )}
      </div>
      {editando && (
        <EditorRazon
          idBase={id}
          inicial={actual}
          onAplicar={r => { setEditando(false); ctx.onRazon(index, r) }}
          onCancelar={() => setEditando(false)}
        />
      )}
      <MotivoNoCierra motivo={motivo} />
    </div>
  )
}
