/**
 * ModalVentaDeAMasivo (#1774, D3)
 *
 * "Las aguas se venden de a 6": carga la venta de a N a todos los productos de una categoría de una
 * vez. Escribe vía el RPC `actualizar_venta_de_a_masivo` (mig 588), que valida el rol, acota a la
 * sucursal activa y no aplica nada si el mínimo de algún producto no quedaría múltiplo del paso
 * (D1). Esta pantalla nombra esos productos antes y no deja aplicar.
 */
import { useMemo, useState } from 'react'
import { Layers, AlertTriangle } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import NumberInput from '../ui/NumberInput'
import { useActualizarVentaDeAMasivoMutation } from '../../hooks/queries'
import { useNotification } from '../../contexts/NotificationContext'
import type { CategoriaDB } from '../../hooks/queries/useCategoriasQuery'
import type { ProductoDB } from '../../types'
import { VENTA_DE_A_MAXIMA, chocanConPaso } from '../../utils/ventaDeA'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'

const PREVIEW_LIMIT = 8

export interface ModalVentaDeAMasivoProps {
  productos: ProductoDB[]
  categorias: CategoriaDB[]
  onClose: () => void
}

export default function ModalVentaDeAMasivo({ productos, categorias, onClose }: ModalVentaDeAMasivoProps) {
  const notify = useNotification()
  const mutation = useActualizarVentaDeAMasivoMutation()
  const ilegibles = useRegistroIlegibles()

  const [categoriaId, setCategoriaId] = useState<string>('')
  const [paso, setPaso] = useState<number>(3)

  const categoriasActivas = useMemo(() => categorias.filter(c => c.activa !== false), [categorias])
  const categoriaSeleccionada = useMemo(
    () => categoriasActivas.find(c => c.id === categoriaId) ?? null,
    [categoriasActivas, categoriaId],
  )
  // El RPC actualiza por `categoria_id`, así que el alcance real es ese.
  const afectados = useMemo(
    () => (categoriaId ? productos.filter(p => p.categoria_id === categoriaId) : []),
    [productos, categoriaId],
  )

  // 0 y 1 son «de a una»: quitan el paso.
  const quitaPaso = paso <= 1
  const choques = useMemo(() => chocanConPaso(afectados, quitaPaso ? null : paso), [afectados, paso, quitaPaso])
  const puedeAplicar = Boolean(categoriaId) && afectados.length > 0 && !mutation.isPending && !ilegibles.hay && choques.length === 0

  const handleAplicar = async (): Promise<void> => {
    if (!puedeAplicar || !categoriaSeleccionada) return
    try {
      const res = await mutation.mutateAsync({ categoriaId, paso: quitaPaso ? null : paso })
      const n = res.actualizados
      notify.success(
        quitaPaso
          ? `${n} producto${n === 1 ? '' : 's'} de ${categoriaSeleccionada.nombre} vuelve${n === 1 ? '' : 'n'} a venderse de a una`
          : `${n} producto${n === 1 ? '' : 's'} de ${categoriaSeleccionada.nombre} se vende${n === 1 ? '' : 'n'} de a ${paso}`,
      )
      onClose()
    } catch (e) {
      notify.error((e as Error).message || 'No se pudo aplicar la venta de a N')
    }
  }

  return (
    <RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      <ModalBase
        title="Venta de a N por categoría"
        description="Hace que todos los productos de una categoría se vendan de a N unidades"
        onClose={onClose}
        maxWidth="max-w-lg"
      >
        <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
          <div className="flex items-start gap-3 p-3 rounded-lg bg-stone-50 dark:bg-gray-900/40 border border-stone-200 dark:border-gray-700">
            <Layers className="w-5 h-5 shrink-0 mt-0.5 text-sky-600" aria-hidden="true" />
            <p className="text-xs text-stone-600 dark:text-gray-300">
              Con 3, el pedido lleva 3, 6, 9… de cada producto, y el + y el − del carrito van de a 3.
              El mínimo de venta tiene que ser múltiplo. El vale blanco y el admin no tienen esta regla.
            </p>
          </div>

          <div>
            <label htmlFor="venta-de-a-categoria" className="block text-sm font-medium mb-1">Categoría</label>
            <select
              id="venta-de-a-categoria"
              value={categoriaId}
              onChange={(e) => setCategoriaId(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-600"
            >
              <option value="">Elegí una categoría…</option>
              {categoriasActivas.map(c => (
                <option key={c.id} value={c.id}>{c.nombre}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="venta-de-a-paso" className="block text-sm font-medium mb-1">Se vende de a</label>
            <NumberInput
              id="venta-de-a-paso"
              integer
              min={0}
              max={VENTA_DE_A_MAXIMA}
              motivoMax="La venta de a N va hasta 99.999.999"
              emptyValue={0}
              value={paso}
              onChange={setPaso}
              commitOnChange
              className="w-full px-3 py-2 border rounded-lg dark:bg-gray-800 dark:border-gray-600"
            />
            <p className="text-xs text-gray-500 mt-1">0 o 1 vuelve a «de a una» en toda la categoría.</p>
          </div>

          {categoriaId && (
            <div className="rounded-lg border border-stone-200 dark:border-gray-700 p-3">
              {afectados.length === 0 ? (
                <p className="text-sm text-stone-600 dark:text-gray-300">No hay productos en esta categoría en la sucursal activa.</p>
              ) : (
                <>
                  <p className="text-sm font-medium dark:text-white">
                    {quitaPaso
                      ? `${afectados.length} producto${afectados.length === 1 ? '' : 's'} vuelve${afectados.length === 1 ? '' : 'n'} a venderse de a una`
                      : `${afectados.length} producto${afectados.length === 1 ? '' : 's'} se vende${afectados.length === 1 ? '' : 'n'} de a ${paso}`}
                  </p>
                  <ul className="mt-2 space-y-0.5 text-xs text-stone-600 dark:text-gray-300">
                    {afectados.slice(0, PREVIEW_LIMIT).map(p => (
                      <li key={p.id} className="flex justify-between gap-3">
                        <span className="truncate">{p.nombre}</span>
                        <span className="shrink-0 tabular-nums text-stone-400">
                          {p.venta_de_a ? `de a ${p.venta_de_a}` : 'de a una'}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {afectados.length > PREVIEW_LIMIT && (
                    <p className="text-xs text-stone-400 mt-1">y {afectados.length - PREVIEW_LIMIT} más…</p>
                  )}
                </>
              )}
            </div>
          )}

          {choques.length > 0 && (
            <div role="alert" className="flex items-start gap-3 p-3 rounded-lg border border-red-300 dark:border-red-700/60 bg-red-50 dark:bg-red-900/20">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
              <div className="min-w-0 text-sm text-red-800 dark:text-red-200">
                <p className="font-medium">
                  El mínimo de venta tiene que ser múltiplo de {paso}, y {choques.length} producto{choques.length === 1 ? ' no lo cumple' : 's no lo cumplen'}:
                </p>
                <ul className="list-disc ml-5 mt-1 text-xs">
                  {choques.slice(0, PREVIEW_LIMIT).map(p => (
                    <li key={p.id}>{p.nombre} (mínimo {p.cantidad_minima_venta})</li>
                  ))}
                </ul>
                {choques.length > PREVIEW_LIMIT && <p className="text-xs mt-1">y {choques.length - PREVIEW_LIMIT} más…</p>}
                <p className="text-xs mt-1">Corregí su mínimo antes.</p>
              </div>
            </div>
          )}
        </div>

        <AvisoCamposEnRojo className="mb-2" />
        <div className="flex justify-end gap-2 p-4 border-t dark:border-gray-700">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>Cancelar</Button>
          <Button type="button" variant="primary" size="md" onClick={handleAplicar} disabled={!puedeAplicar}>
            {mutation.isPending ? 'Aplicando…' : quitaPaso ? 'Volver a de a una' : `Aplicar de a ${paso}`}
          </Button>
        </div>
      </ModalBase>
    </RegistroIlegiblesContext.Provider>
  )
}
