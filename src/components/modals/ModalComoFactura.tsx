/**
 * «Cómo factura» (#1775, paquete 4): las equivalencias de un proveedor — lo que imprime en su
 * factura (código y descripción), nuestro producto y la razón de la unidad («1 caja = 12 de stock»).
 * Alta, corrección y baja por `guardar_equivalencia_proveedor` y `eliminar_equivalencia_proveedor`.
 * Sólo admin y encargado: lo hace cumplir la base; la pantalla además no ofrece el botón al resto.
 */
import { useMemo, useState, type ChangeEvent } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { CampoNumero } from '../ui/CampoNumero'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { useNotification } from '../../contexts/NotificationContext'
import { useProductosQuery } from '../../hooks/queries'
import {
  useEquivalenciasProveedorQuery,
  useGuardarEquivalenciaMutation,
  useEliminarEquivalenciaMutation,
  type EquivalenciaProveedorFila,
} from '../../hooks/queries/useEquivalenciasProveedorQuery'
import {
  ETIQUETA_COMPRA_MAXIMA,
  describirRazonEquivalencia,
  erroresRazon,
  hayErroresRazon,
  leerRazon,
  razonATexto,
  type RazonTipeada,
} from '../../utils/razonCompra'

export interface ModalComoFacturaProps {
  proveedor: { id: string | number; nombre: string }
  onClose: () => void
}

interface Borrador {
  id: string | null
  productoId: string
  filtro: string
  codigo: string
  descripcion: string
  razon: RazonTipeada
}

const BORRADOR_VACIO: Borrador = {
  id: null,
  productoId: '',
  filtro: '',
  codigo: '',
  descripcion: '',
  razon: { unidadesFactura: '', unidadesStock: '', etiqueta: '' },
}

const MAX_OPCIONES = 100

export default function ModalComoFactura({ proveedor, onClose }: ModalComoFacturaProps) {
  const proveedorId = String(proveedor.id)
  const notify = useNotification()
  const ilegibles = useRegistroIlegibles()
  const { data: productos = [] } = useProductosQuery()
  const { data: filas = [], isLoading, isError, refetch } = useEquivalenciasProveedorQuery(proveedorId)
  const guardar = useGuardarEquivalenciaMutation(proveedorId)
  const eliminar = useEliminarEquivalenciaMutation(proveedorId)

  const [borrador, setBorrador] = useState<Borrador | null>(null)
  const [borrando, setBorrando] = useState<string | null>(null)

  const nombreDe = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of productos) m.set(String(p.id), p.codigo ? `${p.nombre} (${p.codigo})` : p.nombre)
    return m
  }, [productos])

  const filtroActual = borrador?.filtro ?? ''
  const productoElegido = borrador?.productoId ?? ''
  const opciones = useMemo(() => {
    const q = filtroActual.trim().toLowerCase()
    const lista = q
      ? productos.filter(p => p.nombre.toLowerCase().includes(q) || (p.codigo ?? '').toLowerCase().includes(q))
      : productos
    const recortada = lista.slice(0, MAX_OPCIONES)
    // El elegido siempre está en la lista, aunque el filtro lo deje afuera.
    if (productoElegido && !recortada.some(p => String(p.id) === productoElegido)) {
      const elegido = productos.find(p => String(p.id) === productoElegido)
      if (elegido) recortada.unshift(elegido)
    }
    return recortada
  }, [productos, filtroActual, productoElegido])

  const errores = borrador ? erroresRazon(borrador.razon, { unoAUnoVale: true }) : {}
  const faltaProducto = !!borrador && borrador.productoId === ''
  const faltaDescripcion = !!borrador && borrador.descripcion.trim() === ''
  const hayErrores = hayErroresRazon(errores)

  const editar = (f: EquivalenciaProveedorFila): void => {
    setBorrando(null)
    setBorrador({
      id: f.id,
      productoId: f.producto_id,
      filtro: '',
      codigo: f.codigo_proveedor ?? '',
      descripcion: f.descripcion,
      razon: razonATexto(f.unidades_factura, f.unidades_stock, f.etiqueta),
    })
  }

  const guardarBorrador = async (): Promise<void> => {
    if (!borrador || ilegibles.hay || hayErrores || faltaProducto || faltaDescripcion) return
    const razon = leerRazon(borrador.razon)
    try {
      await guardar.mutateAsync({
        id: borrador.id,
        proveedorId,
        productoId: borrador.productoId,
        codigo: borrador.codigo.trim() || null,
        descripcion: borrador.descripcion.trim(),
        unidadesFactura: razon.unidadesFactura,
        unidadesStock: razon.unidadesStock,
        etiqueta: razon.etiqueta,
      })
      notify.success(borrador.id ? 'Equivalencia corregida' : 'Equivalencia agregada')
      setBorrador(null)
    } catch (err) {
      notify.error(err instanceof Error && err.message ? err.message : 'No se pudo guardar la equivalencia')
    }
  }

  const borrar = async (id: string): Promise<void> => {
    try {
      await eliminar.mutateAsync(id)
      notify.success('Equivalencia borrada')
      setBorrando(null)
    } catch (err) {
      notify.error(err instanceof Error && err.message ? err.message : 'No se pudo borrar la equivalencia')
    }
  }

  const cambiar = (parcial: Partial<Borrador>): void => setBorrador(b => (b ? { ...b, ...parcial } : b))
  const claseCampo = (rojo: boolean): string => `w-full px-3 py-2 border rounded-lg ${rojo ? 'border-red-500 bg-red-50' : ''}`

  return (
    <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      <ModalBase title={`Cómo factura ${proveedor.nombre}`} onClose={onClose} maxWidth="max-w-3xl">
        <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Cada código o descripción que imprime el proveedor, con nuestro producto y la unidad en que factura.
            Sin dato, la compra usa la unidad de la ficha del producto; 1 a 1 dice que este proveedor factura de a
            uno aunque la ficha diga otra cosa. Se aprenden solas al escanear una factura; acá se corrigen o se cargan a mano.
          </p>

          {isLoading && <p className="text-sm text-gray-500">Cargando…</p>}
          {isError && (
            <p className="text-sm text-red-600">
              No se pudieron cargar las equivalencias.{' '}
              <button type="button" className="underline" onClick={() => { void refetch() }}>Reintentar</button>
            </p>
          )}

          {!isLoading && !isError && filas.length === 0 && (
            <p className="text-sm text-gray-500">Este proveedor todavía no tiene equivalencias.</p>
          )}

          {filas.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-gray-500">
                    <th className="py-1 pr-2">Producto</th>
                    <th className="py-1 pr-2">Código</th>
                    <th className="py-1 pr-2">Descripción</th>
                    <th className="py-1 pr-2">Razón</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody>
                  {filas.map(f => (
                    <tr key={f.id} className="border-t align-top">
                      <td className="py-2 pr-2">{nombreDe.get(f.producto_id) ?? `Producto ${f.producto_id}`}</td>
                      <td className="py-2 pr-2">{f.codigo_proveedor ?? '—'}</td>
                      <td className="py-2 pr-2">{f.descripcion}</td>
                      <td className="py-2 pr-2">{describirRazonEquivalencia(f.unidades_factura, f.unidades_stock, f.etiqueta)}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {borrando === f.id ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-xs">¿Borrar?</span>
                            <Button size="sm" variant="danger" onClick={() => { void borrar(f.id) }} disabled={eliminar.isPending}>Sí</Button>
                            <Button size="sm" variant="ghost" onClick={() => setBorrando(null)}>No</Button>
                          </span>
                        ) : (
                          <>
                            <Button variant="ghost" size="iconSm" title="Corregir" aria-label={`Corregir ${f.descripcion}`} onClick={() => editar(f)}>
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="iconSm" title="Borrar" aria-label={`Borrar ${f.descripcion}`} onClick={() => setBorrando(f.id)}>
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!borrador && (
            <Button variant="secondary" size="sm" onClick={() => { setBorrando(null); setBorrador(BORRADOR_VACIO) }}>
              <Plus className="w-4 h-4 mr-1" /> Agregar equivalencia
            </Button>
          )}

          {borrador && (
            <fieldset className="border rounded-lg p-3 space-y-3" aria-label={borrador.id ? 'Corregir equivalencia' : 'Nueva equivalencia'}>
              <legend className="px-1 text-sm font-medium">{borrador.id ? 'Corregir equivalencia' : 'Nueva equivalencia'}</legend>
              <div>
                <label htmlFor="eq-producto-filtro" className="block text-xs font-medium mb-1">Producto nuestro</label>
                <input
                  id="eq-producto-filtro"
                  type="text"
                  value={borrador.filtro}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => cambiar({ filtro: e.target.value })}
                  placeholder="Buscar por nombre o código"
                  className="w-full px-3 py-2 border rounded-lg mb-1"
                />
                <select
                  id="eq-producto"
                  aria-label="Producto"
                  value={borrador.productoId}
                  onChange={(e: ChangeEvent<HTMLSelectElement>) => cambiar({ productoId: e.target.value })}
                  className={claseCampo(false)}
                >
                  <option value="">Elegí un producto…</option>
                  {opciones.map(p => (
                    <option key={String(p.id)} value={String(p.id)}>{p.codigo ? `${p.nombre} (${p.codigo})` : p.nombre}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="eq-codigo" className="block text-xs font-medium mb-1">Código del proveedor (opcional)</label>
                  <input
                    id="eq-codigo"
                    type="text"
                    value={borrador.codigo}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => cambiar({ codigo: e.target.value })}
                    className={claseCampo(false)}
                  />
                </div>
                <div>
                  <label htmlFor="eq-descripcion" className="block text-xs font-medium mb-1">Descripción en la factura</label>
                  <input
                    id="eq-descripcion"
                    type="text"
                    value={borrador.descripcion}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => cambiar({ descripcion: e.target.value })}
                    className={claseCampo(false)}
                  />
                </div>
              </div>
              <div>
                <span className="block text-xs font-medium mb-1">Razón de la unidad</span>
                <div className="flex flex-wrap items-start gap-2 text-sm">
                  <div className="w-24">
                    <CampoNumero
                      aria-label="Unidades de la factura"
                      entero
                      value={borrador.razon.unidadesFactura}
                      onChange={(t) => cambiar({ razon: { ...borrador.razon, unidadesFactura: t } })}
                      motivo={errores.unidadesFactura ?? null}
                      className={claseCampo(false)}
                      placeholder="1"
                    />
                  </div>
                  <span className="pt-2">de la factura son</span>
                  <div className="w-24">
                    <CampoNumero
                      aria-label="Unidades de stock"
                      entero
                      value={borrador.razon.unidadesStock}
                      onChange={(t) => cambiar({ razon: { ...borrador.razon, unidadesStock: t } })}
                      motivo={errores.unidadesStock ?? null}
                      className={claseCampo(false)}
                      placeholder="12"
                    />
                  </div>
                  <span className="pt-2">de stock</span>
                </div>
                <label htmlFor="eq-etiqueta" className="block text-xs font-medium mt-2 mb-1">Rótulo de la unidad de la factura (opcional)</label>
                <input
                  id="eq-etiqueta"
                  type="text"
                  value={borrador.razon.etiqueta}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => cambiar({ razon: { ...borrador.razon, etiqueta: e.target.value } })}
                  className={claseCampo(!!errores.etiqueta)}
                  placeholder="caja"
                  maxLength={ETIQUETA_COMPRA_MAXIMA + 10}
                />
                {errores.etiqueta && <p className="text-red-500 text-xs mt-1">{errores.etiqueta}</p>}
                <p className="text-xs text-gray-500 mt-1">
                  Vacío = sin dato: usa la de la ficha del producto. Si este proveedor factura de a uno, poné 1 y 1.
                </p>
              </div>
              {(faltaProducto || faltaDescripcion) && (
                <p className="text-xs text-gray-500">
                  {faltaProducto ? 'Elegí el producto.' : 'Falta la descripción con que el proveedor factura el producto.'}
                </p>
              )}
              <AvisoCamposEnRojo />
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setBorrador(null)}>Cancelar</Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => { void guardarBorrador() }}
                  disabled={guardar.isPending || ilegibles.hay || hayErrores || faltaProducto || faltaDescripcion}
                  loading={guardar.isPending}
                >
                  Guardar
                </Button>
              </div>
            </fieldset>
          )}
        </div>
      </ModalBase>
    </RegistroIlegiblesContext.Provider>
  )
}
