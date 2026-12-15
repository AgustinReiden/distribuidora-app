/**
 * ModalPromocion
 *
 * Modal para crear/editar una promocion de bonificacion.
 * Incluye: nombre, fechas, selector de productos, reglas (cantidad_compra, cantidad_bonificacion).
 */
import { useState, useMemo } from 'react'
import { X, Search, Gift, ChevronDown, ChevronRight, Layers, Ban, Package, Droplet, AlertTriangle } from 'lucide-react'
import { Button } from '../ui/Button'
import { fechaLocalISO } from '../../utils/formatters'
import type { ProductoDB } from '../../types'
import type { PromocionConDetalles, PromocionFormInput } from '../../hooks/queries/usePromocionesQuery'
import { usePreviewCambioFactorQuery, usePromoPedidosAbiertosQuery } from '../../hooks/queries/usePromocionesQuery'
import { stockPorBloqueDelFormulario } from '../../utils/promocionFormulario'
import { CampoNumero } from '../ui/CampoNumero'
import { leerEntero } from '../../utils/normalizarNumero'
import { nuevoRequestId } from '../../utils/idempotencia'
import { EnCapa } from '../ui/vidrio'

/**
 * Un entero tipeado, o NaN (B20, D17): los miles los pone el campo («1.500» son 1500) y una coma
 * no es una cantidad. Era `parseInt`/`Number` sobre un `type="number"`.
 */
const entero = (texto: string): number => leerEntero(texto) ?? NaN

export interface ModalPromocionProps {
  promocion: PromocionConDetalles | null
  productos: ProductoDB[]
  onSave: (data: PromocionFormInput) => Promise<{ success: boolean; error?: string }>
  onClose: () => void
}

export default function ModalPromocion({
  promocion,
  productos,
  onSave,
  onClose,
}: ModalPromocionProps) {
  const isEditing = !!promocion
  // La clave del alta (C4b de #1603): una por vez que se abre el formulario. Si la respuesta se
  // pierde y se vuelve a guardar, el server reconoce el reintento y no crea otra promo.
  const [clave] = useState(nuevoRequestId)

  const [nombre, setNombre] = useState(promocion?.nombre || '')
  const [fechaInicio, setFechaInicio] = useState(promocion?.fecha_inicio || fechaLocalISO())
  const [fechaFin, setFechaFin] = useState(promocion?.fecha_fin || '')
  const [productoIds, setProductoIds] = useState<Set<string>>(
    new Set(promocion?.productos.map(p => String(p.producto_id)) || [])
  )
  const [cantidadCompra, setCantidadCompra] = useState(
    () => {
      const regla = promocion?.reglas.find(r => r.clave === 'cantidad_compra')
      return regla ? String(Number(regla.valor)) : ''
    }
  )
  const [cantidadBonificacion, setCantidadBonificacion] = useState(
    () => {
      const regla = promocion?.reglas.find(r => r.clave === 'cantidad_bonificacion')
      return regla ? String(Number(regla.valor)) : ''
    }
  )
  const [productoRegaloId, setProductoRegaloId] = useState<string>(
    promocion?.producto_regalo_id ? String(promocion.producto_regalo_id) : ''
  )
  const [limiteUsos, setLimiteUsos] = useState<string>(
    promocion?.limite_usos ? String(promocion.limite_usos) : ''
  )
  const [prioridad, setPrioridad] = useState<string>(
    promocion?.prioridad != null ? String(promocion.prioridad) : '0'
  )
  const [modoExclusion, setModoExclusion] = useState<'acumulable' | 'excluyente'>(
    (promocion?.modo_exclusion as 'acumulable' | 'excluyente') ?? 'acumulable'
  )
  const [ajusteProductoId, setAjusteProductoId] = useState<string>(
    promocion?.ajuste_producto_id ? String(promocion.ajuste_producto_id) : ''
  )
  const [unidadesPorBloque, setUnidadesPorBloque] = useState<string>(
    promocion?.unidades_por_bloque ? String(promocion.unidades_por_bloque) : ''
  )
  const [descripcionRegalo, setDescripcionRegalo] = useState<string>(
    promocion?.descripcion_regalo ?? ''
  )
  // Derivar tipo al abrir en modo edicion: promos con ajuste_automatico o
  // descripcion_regalo cargada se tratan como fracción. Las nuevas arrancan
  // como unidad entera (el modo clásico).
  const [tipoRegalo, setTipoRegalo] = useState<'unidad_entera' | 'fraccion'>(
    (promocion?.ajuste_automatico || (promocion?.descripcion_regalo ?? '').length > 0)
      ? 'fraccion'
      : 'unidad_entera'
  )
  const [busquedaAjusteProd, setBusquedaAjusteProd] = useState('')
  const [mostrarAvanzadas, setMostrarAvanzadas] = useState(false)
  const [busqueda, setBusqueda] = useState('')
  const [busquedaRegalo, setBusquedaRegalo] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmandoFactor, setConfirmandoFactor] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const productosFiltrados = useMemo(() => {
    if (!busqueda.trim()) return productos
    const q = busqueda.toLowerCase()
    return productos.filter(p =>
      p.nombre.toLowerCase().includes(q) ||
      p.codigo?.toLowerCase().includes(q)
    )
  }, [productos, busqueda])

  const productosRegaloFiltrados = useMemo(() => {
    if (!busquedaRegalo.trim()) return productos
    const q = busquedaRegalo.toLowerCase()
    return productos.filter(p =>
      p.nombre.toLowerCase().includes(q) ||
      p.codigo?.toLowerCase().includes(q)
    )
  }, [productos, busquedaRegalo])

  const productosAjusteFiltrados = useMemo(() => {
    if (!busquedaAjusteProd.trim()) return productos
    const q = busquedaAjusteProd.toLowerCase()
    return productos.filter(p =>
      p.nombre.toLowerCase().includes(q) ||
      p.codigo?.toLowerCase().includes(q)
    )
  }, [productos, busquedaAjusteProd])

  // Salvaguarda: cuando se edita una promo en modo fracción y se cambia el
  // producto contenedor, alertar si descripcion_regalo (que es lo que imprimen
  // hoja de ruta y comandas) ya no menciona el producto seleccionado.
  const productoAjusteSeleccionado = useMemo(
    () => productos.find(p => String(p.id) === ajusteProductoId),
    [productos, ajusteProductoId]
  )
  const descripcionMencionaProducto = useMemo(() => {
    if (tipoRegalo !== 'fraccion') return true
    if (!productoAjusteSeleccionado || !descripcionRegalo.trim()) return true
    const stoplist = new Set([
      'manaos', 'botella', 'botellas', 'fardo', 'fardos', 'unidad', 'unidades',
      'pack', 'packs', 'cajon', 'cajones', 'litro', 'litros', 'lata', 'latas',
    ])
    const tokens = productoAjusteSeleccionado.nombre
      .toLowerCase()
      .split(/[^a-záéíóúñ]+/i)
      .filter(t => t.length > 3 && !stoplist.has(t))
    if (tokens.length === 0) return true
    const desc = descripcionRegalo.toLowerCase()
    return tokens.some(t => desc.includes(t))
  }, [tipoRegalo, productoAjusteSeleccionado, descripcionRegalo])

  const handleToggleProducto = (id: string) => {
    setProductoIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Cambiar el factor de una promo con barras abiertas cierra bloques y mueve
  // stock en la misma transacción del guardado (trigger de renormalización,
  // issue #535). El preview es read-only y comparte la aritmética con ese
  // trigger, así que lo que se muestra acá es lo que va a pasar.
  // #1324 (decisión del dueño, 2026-10-29): se puede cambiar con pedidos abiertos,
  // avisando. Esos pedidos leen su foto (pedido_promo_reglas) y no cambian. Salvo de
  // fracción a unidad entera con bloques ya cerrados en la barra: eso lo rechaza el server
  // (PRM-1, tanda 6 de #1603, trg_promo_tipo_con_bloques_vivos).
  const tipoCambia = isEditing && (tipoRegalo === 'unidad_entera') !== Boolean(promocion?.regalo_mueve_stock)
  const { data: pedidosAbiertos = 0 } = usePromoPedidosAbiertosQuery(promocion?.id ?? null, tipoCambia)

  // No es un campo visible: la promo conserva el que tiene, y una nueva nace con 1.
  const stockBloque = stockPorBloqueDelFormulario(promocion?.stock_por_bloque)
  const factorNuevo = entero(unidadesPorBloque)
  // Al pasar a fracción la barra arranca en 0 (trg_promo_tipo_reinicia_barra): no
  // hay bloques que cerrar, y el contador de unidad entera no es una barra.
  const factorCambia = isEditing
    && !tipoCambia
    && tipoRegalo === 'fraccion'
    && Number.isFinite(factorNuevo)
    && factorNuevo > 0
    && factorNuevo !== (promocion?.unidades_por_bloque ?? null)
  const { data: preview, isLoading: cargandoPreview } = usePreviewCambioFactorQuery(
    promocion?.id ?? null,
    Number.isFinite(factorNuevo) ? factorNuevo : null,
    stockBloque,
    factorCambia
  )
  const barrasQueCierran = (preview ?? []).filter(b => b.bloques_a_cerrar > 0)
  const fardosAMover = barrasQueCierran.reduce((acc, b) => acc + b.unidades_de_stock, 0)

  const handleSubmit = async () => {
    setError(null)

    if (!nombre.trim()) {
      setError('Ingresa un nombre para la promocion')
      return
    }
    if (!fechaInicio) {
      setError('Selecciona una fecha de inicio')
      return
    }
    // #1515 (PRM-4): el server lo rechaza (promociones_fechas_en_orden); acá se dice antes, con
    // palabras. Las dos son 'YYYY-MM-DD', que se comparan como texto.
    if (fechaFin && fechaFin < fechaInicio) {
      setError('La fecha de fin no puede ser anterior a la de inicio')
      return
    }
    if (productoIds.size === 0) {
      setError('Selecciona al menos un producto')
      return
    }
    // #1515 (PRM-4): enteros. entero('2.5') daba 2 sin avisar, y el server ya no acepta
    // fracciones (promocion_reglas_valor_entero).
    const compra = entero(cantidadCompra)
    const bonif = entero(cantidadBonificacion)
    if (!Number.isInteger(compra) || compra <= 0) {
      setError('Ingresa la cantidad de compra (un número entero mayor a 0)')
      return
    }
    if (!Number.isInteger(bonif) || bonif <= 0) {
      setError('Ingresa la cantidad de bonificacion (un número entero mayor a 0)')
      return
    }
    // H3 de la segunda lente: un límite o una prioridad que no es un entero no se guarda como «sin
    // límite» ni como 0: se dice por qué.
    if (limiteUsos.trim() !== '') {
      const limite = entero(limiteUsos)
      if (!Number.isInteger(limite) || limite <= 0) {
        setError('El límite de usos es un número entero mayor a 0 (vacío es sin límite)')
        return
      }
    }
    if (prioridad.trim() !== '' && !Number.isInteger(entero(prioridad))) {
      setError('La prioridad es un número entero')
      return
    }

    if (tipoRegalo === 'fraccion') {
      if (!descripcionRegalo.trim()) {
        setError('Escribí una descripción del regalo (ej: "1 botella Manaos Naranja 600cc")')
        return
      }
      if (!ajusteProductoId) {
        setError('Seleccioná el producto del que se descuenta el stock (ej: el fardo contenedor)')
        return
      }
      const unidBloque = entero(unidadesPorBloque)
      if (!unidBloque || unidBloque <= 0) {
        setError('Ingresá cuántas subunidades forman una unidad del producto contenedor (ej: 6 botellas = 1 fardo)')
        return
      }
    }

    // Sin esto, `guardar()` manda `productoRegaloId || null` y la columna cae
    // en su default de "primer producto del pedido" (baseline:4044): la promo
    // guarda y regala cualquier cosa, no lo que el admin eligió.
    if (tipoRegalo === 'unidad_entera' && !productoRegaloId) {
      setError('Seleccioná el producto de regalo')
      return
    }

    // El factor cambió: no se guarda sin que el admin vea qué le pasa a las
    // barras abiertas. La confirmación se renderiza DENTRO del modal, no como
    // hermano en el container, o queda atrás del overlay.
    if (factorCambia) {
      setConfirmandoFactor(true)
      return
    }

    await guardar()
  }

  const guardar = async () => {
    const compra = entero(cantidadCompra)
    const bonif = entero(cantidadBonificacion)
    // Derivados segun tipo de regalo.
    // - Fraccion: ajuste_automatico=true (descuenta fardo al cerrar bloque),
    //   regalo_mueve_stock=false (no descuenta al entregar la botella suelta).
    // - Unidad entera: ajuste_automatico=false, regalo_mueve_stock=true
    //   (el stock se descuenta al entregar cada unidad completa).
    const esFraccion = tipoRegalo === 'fraccion'
    const finalAjusteAutomatico = esFraccion
    const finalRegaloMueveStock = !esFraccion

    setConfirmandoFactor(false)
    setSaving(true)
    const limite = limiteUsos ? entero(limiteUsos) : null
    const prio = entero(prioridad)
    const unidBloque = entero(unidadesPorBloque)
    // stock_por_bloque (stockBloque, arriba) no es un campo visible: va el que la
    // promo ya tiene, o 1. El backend lo usa al cerrar un bloque.
    // En fracción el "producto de regalo" canónico es el fardo contenedor:
    // de él se descuenta stock por bloques y es lo que el chofer carga.
    // La UI sólo muestra el campo en unidad_entera; en fracción derivamos.
    const finalProductoRegaloId = esFraccion
      ? (ajusteProductoId || null)
      : (productoRegaloId || null)
    const result = await onSave({
      ...(isEditing ? {} : { clave }),
      nombre: nombre.trim(),
      tipo: 'bonificacion',
      fechaInicio,
      fechaFin: fechaFin || null,
      limiteUsos: limite && limite > 0 ? limite : null,
      productoIds: Array.from(productoIds),
      productoRegaloId: finalProductoRegaloId,
      reglas: [
        { clave: 'cantidad_compra', valor: compra },
        { clave: 'cantidad_bonificacion', valor: bonif },
      ],
      prioridad: Number.isFinite(prio) ? prio : 0,
      regaloMueveStock: finalRegaloMueveStock,
      modoExclusion,
      ajusteAutomatico: finalAjusteAutomatico,
      ajusteProductoId: finalAjusteAutomatico ? (ajusteProductoId || null) : null,
      unidadesPorBloque: finalAjusteAutomatico && Number.isFinite(unidBloque) && unidBloque > 0 ? unidBloque : null,
      stockPorBloque: finalAjusteAutomatico && Number.isFinite(stockBloque) && stockBloque > 0 ? stockBloque : null,
      descripcionRegalo: esFraccion ? descripcionRegalo.trim() : null,
    })
    setSaving(false)

    if (!result.success && result.error) {
      setError(result.error)
    }
  }

  return (
    <EnCapa.Provider value>
      <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
        <div className="relative bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4 border-b dark:border-gray-700">
            <h2 className="text-lg font-semibold dark:text-white">
              {isEditing ? 'Editar Promocion' : 'Nueva Promocion'}
            </h2>
            <Button onClick={onClose} variant="ghost" size="iconSm" aria-label="Cerrar">
              <X className="w-5 h-5 text-gray-500" />
            </Button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {/* Nombre */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Nombre</label>
              <input
                type="text"
                value={nombre}
                onChange={e => setNombre(e.target.value)}
                placeholder="Ej: Promo Manaos 12+2"
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
              />
            </div>

            {/* Fechas */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Fecha inicio</label>
                <input
                  type="date"
                  value={fechaInicio}
                  onChange={e => setFechaInicio(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Fecha fin (opcional)</label>
                <input
                  type="date"
                  value={fechaFin}
                  onChange={e => setFechaFin(e.target.value)}
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Limite de usos: unidades de regalo, se hace cumplir al vender (#1261) */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Límite de usos: unidades de regalo (opcional)
              </label>
              <CampoNumero
                entero
                value={limiteUsos}
                onChange={setLimiteUsos}
                placeholder="Sin limite"
                className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none text-sm"
              />
              <p data-testid="limite-usos-ayuda" className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {tipoRegalo === 'fraccion'
                  ? <>Cuenta subunidades regaladas (ej: botellas sueltas), no unidades del producto contenedor:{' '}
                      {entero(unidadesPorBloque) > 0
                        ? `con ${entero(unidadesPorBloque)} por unidad, un límite de ${entero(unidadesPorBloque) * 10} son 10 unidades del contenedor.`
                        : 'con 6 botellas por fardo, un límite de 60 son 10 fardos.'}</>
                  : 'Cuenta las unidades de regalo de los pedidos no cancelados (ej: 1 fardo regalado = 1).'}
                {' '}Un pedido que lo pase no se puede guardar, ni siquiera como admin, y al llegar al límite la promo se desactiva.
                Si se cancela un pedido, sus unidades vuelven al cupo, pero la promo no se reactiva sola.
                Dejar vacío para sin límite.
              </p>
            </div>

            {/* Modo de exclusion: acumulable vs excluyente */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                ¿Cómo convive con otras promos?
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setModoExclusion('acumulable')}
                  className={`flex items-start gap-2 p-3 rounded-lg border text-left transition ${
                    modoExclusion === 'acumulable'
                      ? 'bg-purple-50 dark:bg-purple-900/30 border-purple-400 dark:border-purple-600 ring-2 ring-purple-200 dark:ring-purple-800'
                      : 'bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                  }`}
                >
                  <Layers className={`w-4 h-4 mt-0.5 flex-shrink-0 ${modoExclusion === 'acumulable' ? 'text-purple-600 dark:text-purple-400' : 'text-gray-400'}`} />
                  <div className="flex-1">
                    <p className={`text-sm font-medium ${modoExclusion === 'acumulable' ? 'text-purple-700 dark:text-purple-300' : 'text-gray-700 dark:text-gray-300'}`}>
                      Acumulable
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Se aplica junto con otras promos del pedido.
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setModoExclusion('excluyente')}
                  className={`flex items-start gap-2 p-3 rounded-lg border text-left transition ${
                    modoExclusion === 'excluyente'
                      ? 'bg-purple-50 dark:bg-purple-900/30 border-purple-400 dark:border-purple-600 ring-2 ring-purple-200 dark:ring-purple-800'
                      : 'bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                  }`}
                >
                  <Ban className={`w-4 h-4 mt-0.5 flex-shrink-0 ${modoExclusion === 'excluyente' ? 'text-purple-600 dark:text-purple-400' : 'text-gray-400'}`} />
                  <div className="flex-1">
                    <p className={`text-sm font-medium ${modoExclusion === 'excluyente' ? 'text-purple-700 dark:text-purple-300' : 'text-gray-700 dark:text-gray-300'}`}>
                      Excluyente
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Si choca con otra excluyente, gana la de mayor cantidad.
                    </p>
                  </div>
                </button>
              </div>
              {modoExclusion === 'excluyente' && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                  Ejemplo: si tenés una promo "2+2 botellas" y otra "3+1 fardo" excluyentes sobre el mismo producto, al pedir 3 fardos gana la 3+1 (tier más alto). Con sólo 2 fardos, aplica la 2+2.
                </p>
              )}
            </div>

            {/* Tipo de regalo: unidad entera vs fracción */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                ¿Qué se regala?
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTipoRegalo('unidad_entera')}
                  className={`flex items-start gap-2 p-3 rounded-lg border text-left transition ${
                    tipoRegalo === 'unidad_entera'
                      ? 'bg-emerald-50 dark:bg-emerald-900/30 border-emerald-400 dark:border-emerald-600 ring-2 ring-emerald-200 dark:ring-emerald-800'
                      : 'bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                  }`}
                >
                  <Package className={`w-4 h-4 mt-0.5 flex-shrink-0 ${tipoRegalo === 'unidad_entera' ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-400'}`} />
                  <div className="flex-1">
                    <p className={`text-sm font-medium ${tipoRegalo === 'unidad_entera' ? 'text-emerald-700 dark:text-emerald-300' : 'text-gray-700 dark:text-gray-300'}`}>
                      Unidad entera
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Se regala el producto tal como figura en el stock (ej: 1 fardo).
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setTipoRegalo('fraccion')}
                  className={`flex items-start gap-2 p-3 rounded-lg border text-left transition ${
                    tipoRegalo === 'fraccion'
                      ? 'bg-emerald-50 dark:bg-emerald-900/30 border-emerald-400 dark:border-emerald-600 ring-2 ring-emerald-200 dark:ring-emerald-800'
                      : 'bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                  }`}
                >
                  <Droplet className={`w-4 h-4 mt-0.5 flex-shrink-0 ${tipoRegalo === 'fraccion' ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-400'}`} />
                  <div className="flex-1">
                    <p className={`text-sm font-medium ${tipoRegalo === 'fraccion' ? 'text-emerald-700 dark:text-emerald-300' : 'text-gray-700 dark:text-gray-300'}`}>
                      Fracción de unidad
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Se regala una parte del producto (ej: 1 botella de un fardo x12). El stock se descuenta por bloques completos.
                    </p>
                  </div>
                </button>
              </div>
              {tipoCambia && pedidosAbiertos > 0 && (
                <p
                  role="status"
                  data-testid="aviso-tipo-regalo"
                  className="flex items-start gap-2 mt-2 p-2 text-xs rounded-lg bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  {/* PRM-1 (tanda 6 de #1603, decisión del dueño del 24/11): de fracción a unidad
                      entera, si la barra ya cerró bloques con esos pedidos, el server rechaza el
                      cambio con el motivo y cuáles son; al revés, esos pedidos siguen con su foto. */}
                  {tipoRegalo === 'unidad_entera' ? (
                    <span>
                      Esta promo tiene {pedidosAbiertos} {pedidosAbiertos === 1 ? 'pedido abierto' : 'pedidos abiertos'}.
                      Si su barra ya cerró algún bloque del contenedor, no se puede pasar a unidad entera hasta
                      que esos pedidos se entreguen o se cancelen: al guardar te decimos cuáles.
                    </span>
                  ) : (
                    <span>
                      Esta promo tiene {pedidosAbiertos} {pedidosAbiertos === 1 ? 'pedido abierto' : 'pedidos abiertos'}.
                      Siguen con el tipo de regalo con el que se armaron: el cambio vale para los pedidos nuevos.
                    </span>
                  )}
                </p>
              )}
            </div>

            {/* Descripción manual del regalo (solo fracción) */}
            {tipoRegalo === 'fraccion' && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Descripción del regalo <span className="text-red-500">*</span>
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                  Texto que aparece en la tarjeta del pedido. Ej: "1 botella Manaos Naranja 600cc".
                </p>
                <input
                  type="text"
                  value={descripcionRegalo}
                  onChange={e => setDescripcionRegalo(e.target.value)}
                  placeholder='Ej: 1 botella Manaos Naranja 600cc'
                  className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
                {!descripcionMencionaProducto && productoAjusteSeleccionado && (
                  <div className="mt-2 p-2.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 rounded-lg text-xs text-amber-800 dark:text-amber-200">
                    <p>
                      ⚠ La descripción no menciona <strong>{productoAjusteSeleccionado.nombre}</strong>. Este texto es el que se imprime en hoja de ruta y comandas — si cambiaste el producto, actualizá la descripción para que coincida.
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Regla de bonificación — layout fracción (incluye producto contenedor, bloque y cantidades) */}
            {tipoRegalo === 'fraccion' && (
              <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800 space-y-3">
                <div>
                  <p className="text-sm font-medium text-blue-800 dark:text-blue-200">
                    Regla de bonificación
                  </p>
                  <p className="text-xs text-blue-700 dark:text-blue-300 mt-1">
                    Al acumularse las unidades sueltas hasta formar un bloque exacto (ej: 12 botellas = 1 fardo), el sistema descuenta el stock del producto contenedor y registra la merma automáticamente.
                  </p>
                </div>

                <div className="space-y-3 pt-2 border-t border-blue-200 dark:border-blue-800">
                    {/* Producto a descontar */}
                    <div>
                      <label className="block text-xs font-medium text-blue-700 dark:text-blue-300 mb-1">
                        Producto del que se descuenta el stock
                      </label>
                      {ajusteProductoId && (
                        <div className="flex items-center gap-2 mb-2 px-3 py-2 bg-white dark:bg-gray-700 border border-blue-200 dark:border-blue-700 rounded-lg">
                          <span className="text-sm text-gray-700 dark:text-gray-200 flex-1 truncate">
                            {productos.find(p => String(p.id) === ajusteProductoId)?.nombre || `Producto #${ajusteProductoId}`}
                          </span>
                          <button
                            onClick={() => setAjusteProductoId('')}
                            className="text-blue-600 hover:text-blue-800 text-xs underline"
                          >
                            Cambiar
                          </button>
                        </div>
                      )}
                      {!ajusteProductoId && (
                        <>
                          <div className="relative mb-1">
                            <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                            <input
                              type="text"
                              value={busquedaAjusteProd}
                              onChange={e => setBusquedaAjusteProd(e.target.value)}
                              placeholder="Buscar producto (ej: fardo)..."
                              className="w-full pl-9 pr-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none text-sm"
                            />
                          </div>
                          {busquedaAjusteProd.trim() && (
                            <div className="max-h-32 overflow-y-auto border dark:border-gray-600 rounded-lg divide-y dark:divide-gray-700 bg-white dark:bg-gray-700">
                              {productosAjusteFiltrados.map(prod => (
                                <button
                                  key={prod.id}
                                  onClick={() => { setAjusteProductoId(String(prod.id)); setBusquedaAjusteProd('') }}
                                  className="w-full text-left flex items-center gap-2 px-3 py-2 hover:bg-blue-50 dark:hover:bg-blue-900/20 text-sm"
                                >
                                  <span className="dark:text-white truncate">{prod.nombre}</span>
                                  {prod.codigo && (
                                    <span className="text-xs text-gray-400 ml-auto shrink-0">{prod.codigo}</span>
                                  )}
                                </button>
                              ))}
                              {productosAjusteFiltrados.length === 0 && (
                                <p className="text-sm text-gray-400 px-3 py-4 text-center">Sin resultados</p>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {/* Unidades regaladas por promocion + Subunidades por unidad + Cantidad compra */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-blue-700 dark:text-blue-300 mb-1">
                          Unidades regaladas por promoción
                        </label>
                        <CampoNumero
                          entero
                          value={cantidadBonificacion}
                          onChange={setCantidadBonificacion}
                          placeholder="Ej: 2"
                          className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none text-sm"
                        />
                        <p className="text-[11px] text-blue-600 dark:text-blue-400 mt-1">
                          Ej: 2 botellas por cada aplicación.
                        </p>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-blue-700 dark:text-blue-300 mb-1">
                          Subunidades por unidad
                        </label>
                        <CampoNumero
                          entero
                          value={unidadesPorBloque}
                          onChange={setUnidadesPorBloque}
                          placeholder="Ej: 6"
                          className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none text-sm"
                        />
                        <p className="text-[11px] text-blue-600 dark:text-blue-400 mt-1">
                          Ej: 6 botellas = 1 fardo.
                        </p>
                        {/* #950: el N de cada barra sale del contenedor cuando lo tiene;
                            este campo queda de respaldo. */}
                        <p className="text-[11px] text-blue-600 dark:text-blue-400 mt-1">
                          Si el contenedor tiene «unidades por bulto» cargado en su ficha, se usa ese valor.
                        </p>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-blue-700 dark:text-blue-300 mb-1">
                          Cantidad compra
                        </label>
                        <CampoNumero
                          entero
                          value={cantidadCompra}
                          onChange={setCantidadCompra}
                          placeholder="Ej: 5"
                          className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-blue-500 focus:outline-none text-sm"
                        />
                        <p className="text-[11px] text-blue-600 dark:text-blue-400 mt-1">
                          Del producto disparador.
                        </p>
                      </div>
                    </div>

                    {cantidadCompra && cantidadBonificacion && unidadesPorBloque
                      && entero(cantidadCompra) > 0 && entero(cantidadBonificacion) > 0
                      && entero(unidadesPorBloque) > 0 && (
                      <p className="text-xs text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 rounded px-2 py-1.5">
                        Resumen: cada {cantidadCompra} unidades compradas → {cantidadBonificacion} {descripcionRegalo.trim() || 'subunidad(es)'} gratis. Cada {unidadesPorBloque} subunidades regaladas se descuenta 1 del stock del producto contenedor.
                      </p>
                    )}
                </div>
              </div>
            )}

            {/* Regla de bonificacion — layout unidad entera */}
            {tipoRegalo === 'unidad_entera' && (
              <div className="p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg border border-purple-200 dark:border-purple-800">
                <p className="text-sm font-medium text-purple-700 dark:text-purple-300 mb-2">Regla de bonificación</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-purple-600 dark:text-purple-400 mb-1">Cantidad compra</label>
                    <CampoNumero
                      entero
                      value={cantidadCompra}
                      onChange={setCantidadCompra}
                      placeholder="Ej: 12"
                      className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-purple-600 dark:text-purple-400 mb-1">Cantidad gratis</label>
                    <CampoNumero
                      entero
                      value={cantidadBonificacion}
                      onChange={setCantidadBonificacion}
                      placeholder="Ej: 2"
                      className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none text-sm"
                    />
                  </div>
                </div>
                {cantidadCompra && cantidadBonificacion && entero(cantidadCompra) > 0 && entero(cantidadBonificacion) > 0 && (
                  <p className="text-xs text-purple-600 mt-2">
                    Cada {cantidadCompra} unidades compradas → {cantidadBonificacion} gratis (acumulable)
                  </p>
                )}
              </div>
            )}

            {/* Producto regalo (solo unidad entera) */}
            {tipoRegalo === 'unidad_entera' && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Producto de regalo
              </label>
              <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
                El producto que se entrega gratis al cumplir la condicion
              </p>
              {productoRegaloId && (
                <div className="flex items-center gap-2 mb-2 px-3 py-2 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
                  <Gift className="w-4 h-4 text-green-600 flex-shrink-0" />
                  <span className="text-sm text-green-700 dark:text-green-300 font-medium flex-1">
                    {productos.find(p => String(p.id) === productoRegaloId)?.nombre || `Producto #${productoRegaloId}`}
                  </span>
                  <button
                    onClick={() => setProductoRegaloId('')}
                    className="text-green-600 hover:text-green-800 text-xs underline"
                  >
                    Quitar
                  </button>
                </div>
              )}
              <div className="relative mb-2">
                <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                <input
                  type="text"
                  value={busquedaRegalo}
                  onChange={e => setBusquedaRegalo(e.target.value)}
                  placeholder="Buscar producto de regalo..."
                  className="w-full pl-9 pr-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-green-500 focus:outline-none text-sm"
                />
              </div>
              {busquedaRegalo.trim() && (
                <div className="max-h-32 overflow-y-auto border dark:border-gray-600 rounded-lg divide-y dark:divide-gray-700">
                  {productosRegaloFiltrados.map(prod => (
                    <button
                      key={prod.id}
                      onClick={() => { setProductoRegaloId(String(prod.id)); setBusquedaRegalo('') }}
                      className={`w-full text-left flex items-center gap-2 px-3 py-2 hover:bg-green-50 dark:hover:bg-green-900/20 text-sm ${
                        String(prod.id) === productoRegaloId ? 'bg-green-50 dark:bg-green-900/20' : ''
                      }`}
                    >
                      <Gift className="w-3.5 h-3.5 text-green-500 flex-shrink-0" />
                      <span className="dark:text-white truncate">{prod.nombre}</span>
                    </button>
                  ))}
                  {productosRegaloFiltrados.length === 0 && (
                    <p className="text-sm text-gray-400 px-3 py-4 text-center">Sin resultados</p>
                  )}
                </div>
              )}
            </div>
            )}

            {/* Selector de productos (que activan la promo) */}
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Productos que activan la promo ({productoIds.size} seleccionados)
              </label>
              <div className="relative mb-2">
                <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
                <input
                  type="text"
                  value={busqueda}
                  onChange={e => setBusqueda(e.target.value)}
                  placeholder="Buscar producto..."
                  className="w-full pl-9 pr-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none text-sm"
                />
              </div>
              <div className="max-h-48 overflow-y-auto border dark:border-gray-600 rounded-lg divide-y dark:divide-gray-700">
                {productosFiltrados.map(prod => {
                  const selected = productoIds.has(String(prod.id))
                  return (
                    <label
                      key={prod.id}
                      className={`flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 ${
                        selected ? 'bg-purple-50 dark:bg-purple-900/20' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => handleToggleProducto(String(prod.id))}
                        className="rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                      />
                      <span className="text-sm dark:text-white truncate">{prod.nombre}</span>
                      {prod.codigo && (
                        <span className="text-xs text-gray-400 ml-auto shrink-0">{prod.codigo}</span>
                      )}
                    </label>
                  )
                })}
                {productosFiltrados.length === 0 && (
                  <p className="text-sm text-gray-400 px-3 py-4 text-center">Sin resultados</p>
                )}
              </div>
            </div>

            {/* Opciones avanzadas (collapsible) */}
            <div className="border-t dark:border-gray-700 pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setMostrarAvanzadas(v => !v)}
                className="text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
              >
                {mostrarAvanzadas ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                <span>Opciones avanzadas</span>
              </Button>
              {mostrarAvanzadas && (
                <div className="mt-3 pl-1">
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Prioridad (desempate entre excluyentes)
                  </label>
                  <CampoNumero
                    entero
                    negativo
                    value={prioridad}
                    onChange={setPrioridad}
                    placeholder="0"
                    className="w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white focus:ring-2 focus:ring-purple-500 focus:outline-none text-sm"
                  />
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Sólo se usa entre promos <strong>excluyentes</strong> con igual cantidad de compra. Gana la de mayor prioridad. Casi nunca hace falta tocarlo.
                  </p>
                </div>
              )}
            </div>

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 text-sm rounded-lg">
                {error}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex justify-end gap-2 px-5 py-4 border-t dark:border-gray-700">
            <Button onClick={onClose} variant="ghost" size="md">
              Cancelar
            </Button>
            <Button onClick={handleSubmit} variant="primary" size="md" disabled={saving}>
              {saving ? 'Guardando...' : isEditing ? 'Actualizar' : 'Crear Promocion'}
            </Button>
          </div>

          {/* Confirmación del cambio de factor. Va DENTRO del modal: como hermano
              en el container quedaría detrás de este overlay y fallaría en silencio. */}
          {confirmandoFactor && (
            <div className="absolute inset-0 bg-black/50 rounded-xl flex items-center justify-center p-4">
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-md p-5">
                <div className="flex items-start gap-3 mb-3">
                  <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-base font-semibold dark:text-white">
                      Cambiás el factor de {promocion?.unidades_por_bloque ?? '?'} a {factorNuevo}
                    </h3>
                    <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                      Las unidades ya regaladas que todavía no cerraron un bloque se
                      saldan con el factor nuevo, ahora.
                    </p>
                  </div>
                </div>

                {cargandoPreview ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400 py-3">Calculando…</p>
                ) : barrasQueCierran.length === 0 ? (
                  <p className="text-sm text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-900/20 rounded-lg px-3 py-2">
                    No se mueve stock: ninguna barra abierta llega a cerrar un bloque
                    con el factor nuevo.
                  </p>
                ) : (
                  <div className="text-sm bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2 space-y-1">
                    <p className="text-amber-800 dark:text-amber-200 font-medium">
                      Se descuentan {fardosAMover} {fardosAMover === 1 ? 'unidad' : 'unidades'} de stock:
                    </p>
                    <ul className="text-amber-700 dark:text-amber-300 space-y-0.5">
                      {barrasQueCierran.map((b, i) => (
                        <li key={`${b.producto_regalo_id ?? 'x'}-${i}`}>
                          {/* resto_* son `numeric` en la RPC y PostgREST los puede
                              mandar como string ("4.00"); Number() normaliza. */}
                          {b.producto_regalo ?? 'Regalo'}: {Number(b.resto_actual)} pendientes →
                          cierra {b.bloques_a_cerrar} {b.bloques_a_cerrar === 1 ? 'bloque' : 'bloques'},
                          descuenta {b.unidades_de_stock} de {b.contenedor ?? 'sin contenedor'},
                          queda en {Number(b.resto_final)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex justify-end gap-2 mt-4">
                  <Button onClick={() => setConfirmandoFactor(false)} variant="ghost" size="md">
                    Volver
                  </Button>
                  <Button onClick={guardar} variant="primary" size="md" disabled={saving || cargandoPreview}>
                    Guardar igual
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </EnCapa.Provider>
  )
}
