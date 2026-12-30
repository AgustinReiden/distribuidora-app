/**
 * ProductosContainer
 *
 * Container que carga productos bajo demanda usando TanStack Query.
 * Maneja estado de modales y operaciones CRUD.
 */
import React, { Suspense, useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useLocation, useSearchParams, useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import {
  useProductosQuery,
  useCatalogoDepositoQuery,
  useCrearProductoMutation,
  useActualizarProductoMutation,
  useEliminarProductoMutation,
} from '../../hooks/queries'
import { useRegistrarMermaMutation } from '../../hooks/queries'
import { useProveedoresActivosQuery } from '../../hooks/queries'
import { useClientesQuery } from '../../hooks/queries'
import { useRegistrarCambioProductoMutation, type RegistrarCambioInput } from '../../hooks/queries'
import { useCategoriasQuery, useSubcategoriasQuery, useAsegurarCatalogo, type NombresNuevosCatalogo } from '../../hooks/queries'
import { useCrearGrupoPrecioMutation, useGruposPrecioQuery, fetchDatosListaPrecios } from '../../hooks/queries'
import { usePromocionesListQuery } from '../../hooks/queries'
import { promosAfectadasPorDesactivar, avisoDesactivarProducto } from '../../utils/promosAfectadasPorDesactivar'
import { useAccionEnCurso } from '../../hooks/useAccionEnCurso'
import AvisoEspera from '../ui/AvisoEspera'
import { combosAfectadosPorDesactivar, avisoCombosDesactivarProducto } from '../../utils/combosAfectadosPorDesactivar'
import { resumenCondicionesPorProducto } from '../../utils/resumenCondicionesProducto'
import type { TabProductos } from '../productos/ProductosTabs'
import { useAplicarControlStockMutation, type AplicarControlStockInput } from '../../hooks/queries/useControlStockQuery'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { armarListaPrecios } from '../../utils/listaPrecios'
import {
  puedeControlarStock as puedeControlarStockRol,
  puedeCargarControlStock as puedeCargarControlStockRol,
  puedeAccederCondicionesMayoristas,
  puedeCargarRoturaAEmpleado,
  puedeVerCostoProducto,
  puedeVerPrecioVenta,
  puedeDesactivarProducto,
  puedeGenerarListaPrecios,
} from '../../lib/permisos'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import { filtrarProductosOperativos, esProductoOperativo, mensajeErrorAlEliminarProducto } from '../../utils/productosOperativos'
import { formatPrecio, fechaLocalISO } from '../../utils/formatters'
import { getErrorMessage } from '../../utils/errorHandling'
import type { ProductoDB, ProductoFormInput, MermaFormInputExtended, GrupoPrecioFormInput } from '../../types'
import { lazyWithReload, importConRecarga } from '../../utils/lazyWithReload'
import { productosParaReponer } from '../../utils/paraReponer'
import { useReposicionQuery } from '../../hooks/queries/useReposicionQuery'

// Lazy load de componentes
const VistaProductos = lazyWithReload(() => import('../vistas/VistaProductos'))
const ModalProducto = lazyWithReload(() => import('../modals/ModalProducto'))
const ModalMermaStock = lazyWithReload(() => import('../modals/ModalMermaStock'))
const ModalActualizacionMasivaPrecios = lazyWithReload(() => import('../modals/ModalActualizacionMasivaPrecios'))
const ModalMinimoVentaMasivo = lazyWithReload(() => import('../modals/ModalMinimoVentaMasivo'))
const ModalVentaDeAMasivo = lazyWithReload(() => import('../modals/ModalVentaDeAMasivo'))
const ModalGrupoPrecio = lazyWithReload(() => import('../modals/ModalGrupoPrecio'))
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
const ModalCategorias = lazyWithReload(() => import('../modals/ModalCategorias'))
const ModalMarcas = lazyWithReload(() => import('../modals/ModalMarcas'))
const ModalCambioProducto = lazyWithReload(() => import('../modals/ModalCambioProducto'))
const ModalStockBajo = lazyWithReload(() => import('../modals/ModalStockBajo'))
const ModalControlStock = lazyWithReload(() => import('../modals/ModalControlStock'))
const ModalAjustesStockHistorial = lazyWithReload(() => import('../modals/ModalAjustesStockHistorial'))
const CondicionesMayoristasPanel = lazyWithReload(() => import('./CondicionesMayoristasPanel'))

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

interface ConfirmConfig {
  visible: boolean
  tipo?: 'danger' | 'warning' | 'success'
  titulo?: string
  mensaje?: string
  onConfirm?: () => void
}

export default function ProductosContainer(): React.ReactElement {
  const { isAdmin, perfil, user } = useAuthData()
  const puedeCambiarProductos = isAdmin
  // Stock bajo + descargar planilla + ver histórico de ajustes: admin y encargado.
  const puedeControlarStock = puedeControlarStockRol(perfil?.rol)
  // Cargar la planilla (aplicar ajustes que modifican stock): solo admin.
  const puedeCargarControlStock = puedeCargarControlStockRol(perfil?.rol)
  const puedeVerCondiciones = puedeAccederCondicionesMayoristas(perfil?.rol)
  // Costo y margen de cada producto en la lista: solo admin (#776).
  const puedeVerCosto = puedeVerCostoProducto(perfil?.rol)
  // Precio de venta: todos menos depósito (#999).
  const puedeVerPrecio = puedeVerPrecioVenta(perfil?.rol)
  // Baja lógica de un producto: sólo admin (lo hace cumplir un trigger).
  const puedeDesactivar = puedeDesactivarProducto(perfil?.rol)
  // PDF de la lista de precios: admin, encargado y preventista.
  const puedeListaPrecios = puedeGenerarListaPrecios(perfil?.rol)
  const notify = useNotification()
  const { currentSucursalId, currentSucursalNombre } = useSucursal()
  // La sucursal de AHORA, para el handler async de la lista de precios.
  const sucursalActualRef = useRef(currentSucursalId)
  // La ref se pone al día en el commit, no durante el render (react-hooks/refs, #1772): el layout
  // effect corre antes que cualquier efecto y que cualquier handler, que es donde se lee.
  useLayoutEffect(() => {
    sucursalActualRef.current = currentSucursalId
  })

  // La pestaña activa vive en la URL: así /condiciones-mayoristas (la ruta
  // vieja, que ahora redirige) puede apuntar directo a las condiciones sin
  // perder el destino, y el link sigue siendo compartible.
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const vista: TabProductos =
    puedeVerCondiciones && searchParams.get('vista') === 'condiciones' ? 'condiciones' : 'productos'
  const handleVistaChange = useCallback((siguiente: TabProductos) => {
    setSearchParams(prev => {
      const params = new URLSearchParams(prev)
      if (siguiente === 'condiciones') params.set('vista', 'condiciones')
      else params.delete('vista')
      return params
    }, { replace: true })
  }, [setSearchParams])
  // `?filtro=sin-precio`: lo abre el aviso «Producto sin precio» de la campanita.
  const soloSinPrecio = searchParams.get('filtro') === 'sin-precio'
  // Cada aviso que se toca es una llegada distinta, aunque la dirección sea la misma.
  const location = useLocation()
  const llegadaDesdeAviso = (location.state as { desdeAviso?: boolean } | null)?.desdeAviso ? location.key : null
  const handleSoloSinPrecioChange = useCallback((activo: boolean) => {
    setSearchParams(prev => {
      const params = new URLSearchParams(prev)
      if (activo) params.set('filtro', 'sin-precio')
      else params.delete('filtro')
      return params
    }, { replace: true })
  }, [setSearchParams])

  // Queries
  // Depósito no lee productos por REST (la RLS lo excluye, #999): su lista sale
  // de catalogo_deposito(), sin precio ni costos. Sólo una de las dos corre.
  const productosRest = useProductosQuery({ enabled: puedeVerPrecio })
  const catalogoDeposito = useCatalogoDepositoQuery({ enabled: !puedeVerPrecio })
  const { data: productos = [], isLoading, isError, refetch } = puedeVerPrecio ? productosRest : catalogoDeposito
  // Para poder decir QUIÉN registró cada merma: el prop nunca se pasaba y el
  // historial mostraba "Usuario desconocido" en todas las filas.
  const { data: proveedores = [] } = useProveedoresActivosQuery()
  const { data: clientes = [] } = useClientesQuery()
  const { data: categoriasTabla = [] } = useCategoriasQuery()
  const { data: subcategoriasTabla = [] } = useSubcategoriasQuery()
  // Para avisar, antes de desactivar, qué promos activas dependen del producto.
  const { data: promociones = [] } = usePromocionesListQuery()

  // Mutations
  const crearProducto = useCrearProductoMutation()
  const actualizarProducto = useActualizarProductoMutation()
  const eliminarProducto = useEliminarProductoMutation()
  const registrarMerma = useRegistrarMermaMutation()
  const registrarCambioProducto = useRegistrarCambioProductoMutation()
  const aplicarControlStock = useAplicarControlStockMutation()
  const crearGrupoPrecio = useCrearGrupoPrecioMutation()
  const { asegurar: asegurarCatalogo, creando: creandoCatalogo } = useAsegurarCatalogo()

  // Estado de modales
  const [modalProductoOpen, setModalProductoOpen] = useState(false)
  const [modalMermaOpen, setModalMermaOpen] = useState(false)
  const [modalActualizacionMasivaOpen, setModalActualizacionMasivaOpen] = useState(false)
  const [modalMinimoVentaOpen, setModalMinimoVentaOpen] = useState(false)
  const [modalVentaDeAOpen, setModalVentaDeAOpen] = useState(false)
  // Producto para el que se está creando una condición mayorista desde su ficha.
  const [condicionParaProducto, setCondicionParaProducto] = useState<ProductoDB | null>(null)
  const [modalCategoriasOpen, setModalCategoriasOpen] = useState(false)
  const [modalMarcasOpen, setModalMarcasOpen] = useState(false)
  const [modalCambioOpen, setModalCambioOpen] = useState(false)
  const [modalStockBajoOpen, setModalStockBajoOpen] = useState(false)
  const [modalControlStockOpen, setModalControlStockOpen] = useState(false)
  const [modalAjustesStockOpen, setModalAjustesStockOpen] = useState(false)

  // Estado de edición
  const [productoEditando, setProductoEditando] = useState<ProductoDB | null>(null)
  const [productoMerma, setProductoMerma] = useState<ProductoDB | null>(null)

  // Confirm modal state
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ visible: false })

  // Cerrar modales al cambiar de sucursal: los productos viven por sucursal,
  // dejar un modal abierto con un producto de otra sucursal seria misleading.
  useResetOnSucursalChange(() => {
    setModalProductoOpen(false)
    setModalMermaOpen(false)
    setModalActualizacionMasivaOpen(false)
    setModalMinimoVentaOpen(false)
    setCondicionParaProducto(null)
    setModalCategoriasOpen(false)
    setModalMarcasOpen(false)
    setModalCambioOpen(false)
    setModalStockBajoOpen(false)
    setModalControlStockOpen(false)
    setModalAjustesStockOpen(false)
    setProductoEditando(null)
    setProductoMerma(null)
    setConfirmConfig({ visible: false })
    // Las condiciones son por sucursal: quedarse en esa pestaña al cambiar
    // mostraría las de la sucursal anterior hasta que refresque la query. Sólo si está en ellas:
    // reescribir la dirección de más pisaba la pantalla que abre un aviso de otra sucursal.
    if (vista === 'condiciones') handleVistaChange('productos')
  })

  // Categorías para FILTRAR en la actualización masiva de precios: une la tabla
  // `categorias` (solo activas) con las derivadas de productos, para poder
  // encontrar también un producto con un texto que no tiene fila. Para ASIGNAR
  // categoría se usa `categoriasFicha`.
  const categorias = useMemo(() => {
    const set = new Set<string>()
    categoriasTabla.forEach(c => {
      if (c.activa !== false) set.add(c.nombre)
    })
    productos.forEach(p => {
      if (p.categoria) set.add(p.categoria)
    })
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  }, [categoriasTabla, productos])

  // La ficha ofrece SÓLO las filas de `categorias` (#763): un texto suelto de
  // producto no tiene fila, y elegirlo deja al producto sin `categoria_id`, o sea
  // fuera de comisiones, metas y asignaciones masivas. Para una que no está, el
  // "+ Nueva categoría" de la ficha crea la fila.
  const categoriasFicha = useMemo(
    () => Array.from(new Set(
      categoriasTabla.filter(c => c.activa !== false).map(c => c.nombre),
    )).sort((a, b) => a.localeCompare(b)),
    [categoriasTabla],
  )

  // Subrubros (mig 270) con el nombre de su rubro: es lo que usan la ficha y el filtro.
  const subrubros = useMemo(() => {
    const nombrePorId = new Map(categoriasTabla.map(c => [c.id, c.nombre]))
    return subcategoriasTabla
      // Un subrubro desactivado no se ofrece para productos nuevos, pero el que ya lo
      // tiene lo sigue mostrando al editarlo (CAT-11, #1596).
      .filter(s => (s.activa !== false || s.id === productoEditando?.subcategoria_id) && s.parent_id && nombrePorId.has(s.parent_id))
      .map(s => ({ id: s.id, nombre: s.nombre, rubro: nombrePorId.get(s.parent_id!)! }))
  }, [categoriasTabla, subcategoriasTabla, productoEditando?.subcategoria_id])

  // Rubros que son fila de `categorias` (activa): a los otros de la lista, que
  // sólo existen como texto de producto (#763), no se les puede colgar subrubros.
  const rubrosConFila = useMemo(
    () => categoriasTabla.filter(c => c.activa !== false).map(c => c.nombre),
    [categoriasTabla],
  )
  const rubrosDesactivados = useMemo(
    () => categoriasTabla.filter(c => c.activa === false).map(c => c.nombre),
    [categoriasTabla],
  )

  // Handlers
  // Traer los combos antes del aviso de desactivar espera la red: se avisa y no se repite (H5).
  const { enCurso: esperando, correr: correrEspera } = useAccionEnCurso()

  const handleNuevoProducto = useCallback(() => {
    setProductoEditando(null)
    setModalProductoOpen(true)
  }, [])

  const handleEditarProducto = useCallback((producto: ProductoDB) => {
    setProductoEditando(producto)
    setModalProductoOpen(true)
  }, [])

  const handleEliminarProducto = useCallback((productoId: string) => {
    const producto = productos.find(p => p.id === productoId)
    if (!producto) return
    setConfirmConfig({
      visible: true, tipo: 'danger', titulo: 'Eliminar producto',
      mensaje: `¿Eliminar "${producto.nombre}"?`,
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        try {
          await eliminarProducto.mutateAsync(productoId)
          notify.success('Producto eliminado')
        } catch (err) {
          // Un producto con historial, stock, lotes o que es regalo de una promo no se
          // puede borrar (lo rechaza un trigger): la salida es desactivarlo, y el
          // mensaje tiene que decirlo.
          notify.error(mensajeErrorAlEliminarProducto(err))
        }
      },
    })
  }, [productos, eliminarProducto, notify])

  // Desactivar / reactivar. Confirma como el eliminar, pero es reversible.
  // Al desactivar, el aviso también nombra los combos vigentes que lo usan (#1596, 1596-b11):
  // se leen de la base en ese momento (sólo lo necesita quien desactiva, no cada pantalla).
  const handleToggleActivoProducto = useCallback((producto: ProductoDB) => correrEspera(async () => {
    const reactivar = !esProductoOperativo(producto)
    let avisoCombos = ''
    if (!reactivar) {
      try {
        const { fetchCombosAdmin } = await import('../../hooks/queries/useCombosQuery')
        avisoCombos = avisoCombosDesactivarProducto(
          combosAfectadosPorDesactivar(producto.id, await fetchCombosAdmin(), productos, fechaLocalISO()),
        )
      } catch {
        avisoCombos = 'No se pudo verificar si es parte de algún combo: revisalo en Promociones antes de confirmar.'
      }
    }
    setConfirmConfig({
      visible: true,
      tipo: reactivar ? 'success' : 'warning',
      titulo: reactivar ? 'Reactivar producto' : 'Desactivar producto',
      mensaje: reactivar
        ? `¿Reactivar "${producto.nombre}"? Vuelve a ofrecerse para vender.`
        : [
            `¿Desactivar "${producto.nombre}"? Deja de ofrecerse para vender, pero conserva su historial.`,
            avisoDesactivarProducto(promosAfectadasPorDesactivar(producto.id, promociones, fechaLocalISO())),
            avisoCombos,
          ].filter(Boolean).join('\n\n'),
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        try {
          await actualizarProducto.mutateAsync({ id: producto.id, data: { activo: reactivar } })
          notify.success(reactivar ? 'Producto reactivado' : 'Producto desactivado')
        } catch (err) {
          notify.error(getErrorMessage(err))
        }
      },
    })
  }), [actualizarProducto, notify, promociones, productos, correrEspera])

  const handleBajaStock = useCallback((producto: ProductoDB) => {
    setProductoMerma(producto)
    setModalMermaOpen(true)
  }, [])

  // El historial dejó de ser un modal: vive en /reportes -> Mermas, donde se
  // agrega en la base (mig 226). Ahí se puede consolidar la red y los totales
  // ya no dependen de cuántas filas entraron en la página.
  const handleVerHistorialMermas = useCallback(() => {
    navigate('/reportes?tab=mermas')
  }, [navigate])

  const handleAbrirActualizacionMasiva = useCallback(() => {
    setModalActualizacionMasivaOpen(true)
  }, [])

  const handleAbrirMinimoVentaMasivo = useCallback(() => {
    setModalMinimoVentaOpen(true)
  }, [])

  const handleAbrirVentaDeAMasivo = useCallback(() => {
    setModalVentaDeAOpen(true)
  }, [])

  const handleGestionarCategorias = useCallback(() => {
    setModalCategoriasOpen(true)
  }, [])

  const handleGestionarMarcas = useCallback(() => {
    setModalMarcasOpen(true)
  }, [])

  const handleAbrirCambioProducto = useCallback(() => {
    setModalCambioOpen(true)
  }, [])

  const handleAbrirStockBajo = useCallback(() => {
    setModalStockBajoOpen(true)
  }, [])

  // Control de stock: abre el modal de descarga/carga de planilla. La descarga
  // (con filtro por categoría, ambos roles) y la carga (aplicar ajustes, solo
  // admin) viven dentro del modal.
  const handleControlStock = useCallback(() => {
    setModalControlStockOpen(true)
  }, [])

  // Lista de precios en PDF, armada en el momento con los precios vigentes: lee
  // productos y condiciones de la base (no de la caché, que tiene 10 min) y el
  // PDF y el logo se cargan recién acá, como los demás PDFs.
  const [generandoListaPrecios, setGenerandoListaPrecios] = useState(false)
  const handleListaPrecios = useCallback(async () => {
    setGenerandoListaPrecios(true)
    const sucursalPedida = sucursalActualRef.current
    try {
      const [datos, pdf, logo] = await Promise.all([
        fetchDatosListaPrecios(),
        importConRecarga(() => import('../../lib/pdf')),
        importConRecarga(() => import('../../assets/marca/crecer-logo.png?inline')),
      ])
      // Cada consulta va por la sucursal del header de ESE momento: si cambió a
      // mitad de camino, los productos y las condiciones pueden ser de dos
      // sucursales distintas, y la lista saldría sin condiciones sin avisar.
      if (sucursalActualRef.current !== sucursalPedida) {
        throw new Error('Cambiaste de sucursal mientras se armaba la lista. Volvé a generarla.')
      }
      pdf.generarListaPrecios({
        secciones: armarListaPrecios(datos),
        sucursal: currentSucursalNombre ?? '',
        logo: logo.default,
      })
    } catch (err) {
      notify.error(getErrorMessage(err))
    } finally {
      setGenerandoListaPrecios(false)
    }
  }, [currentSucursalNombre, notify])

  // Histórico de ajustes de control de stock (agrupado por carga). Ambos roles.
  const handleVerAjustesStock = useCallback(() => {
    setModalAjustesStockOpen(true)
  }, [])

  // Aplica los ajustes de la planilla via RPC (solo admin; la DB revalida).
  // Devuelve el resumen de la sesión al modal para mostrar el resultado.
  const handleAplicarControlStock = useCallback(
    async (planilla: AplicarControlStockInput) => {
      try {
        const res = await aplicarControlStock.mutateAsync(planilla)
        if (res.total_items > 0) notify.success(`Stock ajustado: ${res.total_items} producto${res.total_items === 1 ? '' : 's'}`)
        else notify.warning('No se ajustó ningún producto')
        return res
      } catch (e) {
        notify.error((e as Error).message || 'Error al aplicar los ajustes de stock')
        throw e
      }
    },
    [aplicarControlStock, notify]
  )

  // Productos con stock bajo: una sola fuente de verdad. El toolbar usa
  // el count y el modal usa la lista. La fórmula respeta exactamente la
  // que estaba en VistaProductos: stockBajo(stock, stock_minimo), más lo que
  // se vende y está en cero (`productosParaReponer`).
  const { data: reposicion } = useReposicionQuery(puedeControlarStock)
  const productosStockBajo = useMemo(
    () => productosParaReponer(filtrarProductosOperativos(productos), reposicion),
    [productos, reposicion],
  )

  // Mismo query key que usa el panel de condiciones (staleTime 10 min), así
  // el chip de la lista no agrega ni una consulta extra.
  const { data: gruposPrecio = [] } = useGruposPrecioQuery({ enabled: puedeVerCondiciones })
  const nombresProductos = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of productos) map.set(String(p.id), p.nombre)
    return map
  }, [productos])
  const resumenCondiciones = useMemo(
    () => (puedeVerCondiciones
      ? resumenCondicionesPorProducto(gruposPrecio, nombresProductos)
      : undefined),
    [gruposPrecio, nombresProductos, puedeVerCondiciones],
  )

  // Handler de "Editar" desde el modal de stock bajo: cierra el modal
  // y abre el modal de edición del producto.
  const handleEditarDesdeStockBajo = useCallback((producto: ProductoDB) => {
    setModalStockBajoOpen(false)
    setProductoEditando(producto)
    setModalProductoOpen(true)
  }, [])

  const handleGuardarCambioProducto = useCallback(async (data: RegistrarCambioInput) => {
    try {
      await registrarCambioProducto.mutateAsync(data)
      const productoDevuelto = productos.find(p => p.id === data.productoDevueltoId)
      const productoEntregado = productos.find(p => p.id === data.productoEntregadoId)
      const diferencia = (productoEntregado?.precio || 0) * data.cantidadEntregada
                       - (productoDevuelto?.precio || 0) * data.cantidadDevuelta
      // #1329: la diferencia es informativa, no toca la cuenta del cliente.
      const detalle = diferencia === 0
        ? 'sin diferencia de precio'
        : `diferencia de ${formatPrecio(diferencia)}, no va a la cuenta del cliente`
      notify.success(`Cambio registrado · ${detalle}`)
      setModalCambioOpen(false)
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : 'Error al registrar el cambio'
      notify.error(mensaje)
      throw err
    }
  }, [registrarCambioProducto, productos, notify])

  const handleGuardarProducto = useCallback(async (
    { categoria_nueva, marca_nueva, subrubro_nuevo, ...ficha }: ProductoFormInput & NombresNuevosCatalogo
  ) => {
    try {
      // La categoría o la marca tipeada con "+ Nueva" se crea antes que el
      // producto: la marca es una FK, y la categoría necesita su fila para que
      // el trigger le ponga el id (mig 146).
      const data = { ...ficha, ...(await asegurarCatalogo({ categoria_nueva, marca_nueva, subrubro_nuevo, rubro: ficha.categoria })) }
      if (productoEditando) {
        await actualizarProducto.mutateAsync({ id: productoEditando.id, data })
        notify.success('Producto actualizado')
      } else {
        await crearProducto.mutateAsync(data)
        notify.success('Producto creado')
      }
      setModalProductoOpen(false)
      setProductoEditando(null)
    } catch (error) {
      // El mensaje real importa: si el compare-and-swap del stock rechazó el
      // guardado, dice cuánto hay ahora y qué hacer. Un "Error al guardar"
      // genérico dejaba al admin sin saber que su ajuste no se aplicó.
      notify.error(error instanceof Error ? error.message : 'Error al guardar producto')
      throw error
    }
  }, [productoEditando, actualizarProducto, crearProducto, notify, asegurarCatalogo])

  // "Crear condición" desde la ficha: se cierra la ficha y se abre el modal de
  // condición mayorista con el producto ya tildado. No se anidan los dos
  // modales a propósito — el de adentro pelearía con el focus trap y el Escape
  // del de afuera. Los cambios sin guardar de la ficha se descartan, así que el
  // botón vive en la sección de solo lectura, lejos de los campos del form.
  const handleCrearCondicionMayorista = useCallback(() => {
    if (!productoEditando) return
    setCondicionParaProducto(productoEditando)
    setModalProductoOpen(false)
    setProductoEditando(null)
  }, [productoEditando])

  const handleGuardarCondicionMayorista = useCallback(async (data: GrupoPrecioFormInput) => {
    try {
      await crearGrupoPrecio.mutateAsync(data)
      notify.success('Condición mayorista creada')
      setCondicionParaProducto(null)
      return { success: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al guardar la condición'
      notify.error(msg)
      return { success: false, error: msg }
    }
  }, [crearGrupoPrecio, notify])

  // El error se RELANZA, como en handleGuardarProducto. Tragarlo y devolver
  // {success:false} hacía que el modal cerrara igual: el usuario veía el toast
  // rojo un segundo, la baja no se había registrado, y la única forma de
  // enterarse era mirar el stock. Y el mensaje es el del servidor —"el stock es
  // 3 y la baja es de 5", "se requiere rol admin"—, no un genérico.
  const handleGuardarMerma = useCallback(async (data: MermaFormInputExtended) => {
    try {
      await registrarMerma.mutateAsync(data)
      notify.success('Merma registrada')
      setModalMermaOpen(false)
      setProductoMerma(null)
    } catch (err) {
      // Ídem el modal: `err instanceof Error` daba false para todo error de
      // supabase-js y el toast tapaba el mensaje real con su propio literal.
      notify.error(getErrorMessage(err))
      throw err
    }
  }, [registrarMerma, notify])

  return (
    <>
      <AvisoEspera visible={esperando} />
      <Suspense fallback={<LoadingState />}>
        <VistaProductos
          productos={productos}
          subrubros={subrubros}
          productosStockBajo={productosStockBajo}
          proveedores={proveedores}
          loading={isLoading}
          error={isError}
          onRetry={refetch}
          isAdmin={isAdmin}
          soloSinPrecio={soloSinPrecio}
          onSoloSinPrecioChange={handleSoloSinPrecioChange}
          llegadaDesdeAviso={llegadaDesdeAviso}
          puedeControlarStock={puedeControlarStock}
          puedeVerCosto={puedeVerCosto}
          puedeVerPrecio={puedeVerPrecio}
          vista={vista}
          onVistaChange={handleVistaChange}
          puedeVerCondiciones={puedeVerCondiciones}
          resumenCondiciones={resumenCondiciones}
          contadorCondiciones={gruposPrecio.filter(g => g.activo !== false).length}
          panelCondiciones={
            <Suspense fallback={<LoadingState />}>
              <CondicionesMayoristasPanel />
            </Suspense>
          }
          onNuevoProducto={handleNuevoProducto}
          onEditarProducto={handleEditarProducto}
          onEliminarProducto={handleEliminarProducto}
          puedeDesactivar={puedeDesactivar}
          onToggleActivoProducto={handleToggleActivoProducto}
          onBajaStock={handleBajaStock}
          onVerHistorialMermas={handleVerHistorialMermas}
          onActualizacionMasivaPrecios={handleAbrirActualizacionMasiva}
          onMinimoVentaMasivo={isAdmin ? handleAbrirMinimoVentaMasivo : undefined}
          onVentaDeAMasivo={isAdmin ? handleAbrirVentaDeAMasivo : undefined}
          onGestionarCategorias={handleGestionarCategorias}
          onGestionarMarcas={handleGestionarMarcas}
          onCambioProducto={puedeCambiarProductos ? handleAbrirCambioProducto : undefined}
          onControlStock={puedeControlarStock ? handleControlStock : undefined}
          onVerAjustesStock={puedeControlarStock ? handleVerAjustesStock : undefined}
          onAbrirStockBajo={puedeControlarStock ? handleAbrirStockBajo : undefined}
          onListaPrecios={puedeListaPrecios ? handleListaPrecios : undefined}
          generandoListaPrecios={generandoListaPrecios}
        />
      </Suspense>

      {/* Modal Producto */}
      {modalProductoOpen && (
        <Suspense fallback={null}>
          <ModalProducto
            producto={productoEditando}
            categorias={categoriasFicha}
            subrubros={subrubros}
            rubrosConFila={rubrosConFila}
            rubrosDesactivados={rubrosDesactivados}
            proveedores={proveedores}
            onSave={handleGuardarProducto as Parameters<typeof ModalProducto>[0]['onSave']}
            onClose={() => {
              setModalProductoOpen(false)
              setProductoEditando(null)
            }}
            guardando={crearProducto.isPending || actualizarProducto.isPending || creandoCatalogo}
            esAdmin={isAdmin}
            onCrearCondicionMayorista={isAdmin ? handleCrearCondicionMayorista : undefined}
          />
        </Suspense>
      )}

      {/* Condición mayorista nueva, con el producto de la ficha preseleccionado */}
      {condicionParaProducto && (
        <Suspense fallback={null}>
          <ModalGrupoPrecio
            grupo={null}
            productos={productos}
            productosPreseleccionados={[condicionParaProducto.id]}
            onSave={handleGuardarCondicionMayorista}
            onClose={() => setCondicionParaProducto(null)}
          />
        </Suspense>
      )}

      {/* Modal Merma */}
      {modalMermaOpen && productoMerma && (
        <Suspense fallback={null}>
          <ModalMermaStock
            producto={productoMerma as unknown as Parameters<typeof ModalMermaStock>[0]['producto']}
            onSave={handleGuardarMerma as unknown as Parameters<typeof ModalMermaStock>[0]['onSave']}
            puedeCargarAEmpleados={puedeCargarRoturaAEmpleado(perfil?.rol)}
            usuarioId={user?.id ?? null}
            onClose={() => {
              setModalMermaOpen(false)
              setProductoMerma(null)
            }}
          />
        </Suspense>
      )}

      {/* Modal Actualización masiva de precios */}
      {modalActualizacionMasivaOpen && (
        <Suspense fallback={null}>
          <ModalActualizacionMasivaPrecios
            productos={productos}
            proveedores={proveedores}
            categorias={categorias}
            onClose={() => setModalActualizacionMasivaOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Mínimo de venta por categoría (mig 147) */}
      {modalMinimoVentaOpen && (
        <Suspense fallback={null}>
          <ModalMinimoVentaMasivo
            productos={productos}
            categorias={categoriasTabla}
            onClose={() => setModalMinimoVentaOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Venta de a N por categoría (#1774) */}
      {modalVentaDeAOpen && (
        <Suspense fallback={null}>
          <ModalVentaDeAMasivo
            productos={productos}
            categorias={categoriasTabla}
            onClose={() => setModalVentaDeAOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Categorías */}
      {modalCategoriasOpen && (
        <Suspense fallback={null}>
          <ModalCategorias
            productos={productos}
            onClose={() => setModalCategoriasOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Marcas (mig 158) */}
      {modalMarcasOpen && (
        <Suspense fallback={null}>
          <ModalMarcas
            productos={productos}
            onClose={() => setModalMarcasOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Cambio de productos */}
      {modalCambioOpen && (
        <Suspense fallback={null}>
          <ModalCambioProducto
            clientes={clientes}
            productos={productos}
            onSave={handleGuardarCambioProducto}
            onClose={() => setModalCambioOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Stock bajo */}
      {modalStockBajoOpen && (
        <Suspense fallback={null}>
          <ModalStockBajo
            productos={productosStockBajo}
            reposicion={reposicion}
            onEditarProducto={isAdmin ? handleEditarDesdeStockBajo : undefined}
            onClose={() => setModalStockBajoOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Control de stock (descargar / cargar planilla) */}
      {modalControlStockOpen && (
        <Suspense fallback={null}>
          <ModalControlStock
            productos={productos}
            puedeCargar={puedeCargarControlStock}
            onAplicar={handleAplicarControlStock}
            aplicando={aplicarControlStock.isPending}
            onClose={() => setModalControlStockOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Histórico de ajustes de stock */}
      {modalAjustesStockOpen && (
        <Suspense fallback={null}>
          <ModalAjustesStockHistorial
            productos={productos}
            onClose={() => setModalAjustesStockOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Confirmación */}
      {confirmConfig.visible && (
        <Suspense fallback={null}>
          <ModalConfirmacion
            config={{
              visible: true,
              tipo: confirmConfig.tipo || 'warning',
              titulo: confirmConfig.titulo || '',
              mensaje: confirmConfig.mensaje || '',
              onConfirm: confirmConfig.onConfirm || (() => {}),
            }}
            onClose={() => setConfirmConfig({ visible: false })}
          />
        </Suspense>
      )}
    </>
  )
}
