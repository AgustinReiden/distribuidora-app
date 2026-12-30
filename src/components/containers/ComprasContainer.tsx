/**
 * ComprasContainer
 *
 * Container que carga compras y proveedores bajo demanda usando TanStack Query.
 */
import React, { Suspense, useState, useCallback } from 'react'
import { Loader2 } from 'lucide-react'
import { onlineManager } from '@tanstack/react-query'
import {
  useComprasQuery,
  useComprasTransferenciasQuery,
  useCompraQuery,
  useTraerCompraFresca,
  useProveedoresQuery,
  useRegistrarCompraMutation,
  useActualizarCompraMutation,
  useAnularCompraMutation,
  useCambiarProveedorCompraMutation,
  useProductosQuery,
  useCrearProductoMutation,
  useCrearProveedorMutation,
  useNotasCreditoByCompraQuery,
  useNotasCreditoResumenQuery,
  useRegistrarNotaCreditoMutation,
  useAnularNotaCreditoCompraMutation,
  useCategoriasQuery,
  useMarcasQuery,
  useAsegurarCatalogo,
  usePoliticasComercialesQuery,
} from '../../hooks/queries'
import type { ActualizarCompraItemsInput } from '../../hooks/queries'
import type { CambiarProveedorPayload } from '../modals/ModalCambiarProveedor'
import type { ProductoRapidoInput } from '../modals/ModalCompra'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useLotesCompraQuery } from '../../hooks/queries/useLotesQuery'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import { useSucursal } from '../../contexts/SucursalContext'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { PRECIO_PENDIENTE } from '../../utils/precioVenta'
import type { CompraDBExtended, CompraFormInputExtended, ProveedorFormInputExtended, NotaCreditoFormInput } from '../../types'

// Lazy load de componentes.
// lazyWithReload y no lazy pelado (igual que App y PedidosContainer): el SW usa
// skipWaiting + clientsClaim, así que tras un deploy una pestaña abierta sigue
// pidiendo chunks con el hash viejo. Cada modal es su propio chunk, de modo que
// se puede quedar con uno viejo (ej. el de editar) mientras otro ya es nuevo.
const VistaCompras = lazyWithReload(() => import('../vistas/VistaCompras'))
const ModalCompra = lazyWithReload(() => import('../modals/ModalCompra'))
const ModalNotaCredito = lazyWithReload(() => import('../modals/ModalNotaCredito'))
const ModalCambiarProveedor = lazyWithReload(() => import('../modals/ModalCambiarProveedor'))
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
// Lazy: arrastra el cliente de queries completo, y sólo hace falta si una edición dejó lotes sin sincronizar.

/**
 * Muestra los avisos blandos que devuelven las RPCs de compra.
 *
 * La RPC no puede saber cuál de los dos números que el usuario tipeó está bien
 * —el total del papel o la suma de las líneas, el II de cabecera o su apertura
 * por alícuota— así que no pisa ninguno, deja los dos como llegaron y avisa.
 * El texto sube tal cual: reescribirlo acá haría que la app y la base cuenten
 * la misma diferencia con dos números distintos.
 *
 * `persist` porque son la clase de aviso que se lee después: el toast dura 4
 * segundos y un descuadre de factura se revisa contra el papel, no al vuelo.
 */
function avisosDeLaBase(
  notify: { warning: (message: string, options?: { persist?: boolean }) => void },
  ...mensajes: Array<string | null | undefined>
): void {
  for (const mensaje of mensajes) {
    if (mensaje) notify.warning(mensaje, { persist: true })
  }
}

/**
 * Los ids de producto de un aviso de la base, en nombres legibles.
 *
 * La RPC devuelve ids porque no tiene por qué saber cómo se llaman las cosas en
 * la pantalla; el fallback a `#id` es para el producto que se acaba de crear y
 * todavía no está en la caché.
 */
function nombresDeProductos(
  ids: Array<number | string>,
  productos: Array<{ id: number | string; nombre: string }>,
): string {
  return ids
    .map(id => productos.find(p => String(p.id) === String(id))?.nombre ?? `#${id}`)
    .join(', ')
}

/**
 * Los costos que anular o editar una compra no pudo devolver (mig 407): el
 * promedio de una compra anterior a la mig 236, que no guardó el previo, o la
 * reposición que fijaba la compra cuando no queda otra que la fije. Las dos
 * cosas se corrigen a mano desde la ficha, y por eso se avisan.
 */
function avisosDeCostoCompra(
  notify: { warning: (message: string, options?: { persist?: boolean }) => void },
  warnings: Array<{ producto_id: number; motivo?: string }>,
  productos: Array<{ id: number | string; nombre: string }>,
): void {
  const sinBase = warnings.filter(w => w.motivo === 'sin_cpp_previo')
  const sinReferencia = warnings.filter(w => w.motivo !== 'sin_cpp_previo')
  if (sinBase.length > 0) {
    notify.warning(
      `El costo promedio de ${nombresDeProductos(sinBase.map(w => w.producto_id), productos)} ` +
      'no se revirtió: la compra es anterior a que se guardara el promedio previo. ' +
      'Si hace falta, corregilo desde la ficha del producto.',
      { persist: true }
    )
  }
  if (sinReferencia.length > 0) {
    notify.warning(
      `El costo de reposición de ${nombresDeProductos(sinReferencia.map(w => w.producto_id), productos)} ` +
      'quedó como estaba: no hay otra compra de esos productos que lo fije.',
      { persist: true }
    )
  }
}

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

export default function ComprasContainer(): React.ReactElement {
  const { isAdmin, isEncargado, user } = useAuthData()
  const { currentSucursalId } = useSucursal()
  const notify = useNotification()

  // 1557-b9: el INSERT de `productos` es sólo de admin (`mt_productos_insert`).
  // Al encargado el botón le daba un 42501 crudo: sin permiso, no se le ofrece.
  const puedeCrearProductoRapido = isAdmin

  // Queries
  const { data: compras = [], isLoading, isError, refetch } = useComprasQuery()
  // Neto de transferencias entre sucursales (mig YYY). Si falla, la vista no lo muestra.
  const { data: transferenciasNetas } = useComprasTransferenciasQuery()
  const { data: proveedores = [] } = useProveedoresQuery()
  const { data: productos = [], refetch: refrescarProductos } = useProductosQuery()
  const { politicas } = usePoliticasComercialesQuery()
  // Para clasificar el producto que se crea desde la factura.
  const { data: categorias = [] } = useCategoriasQuery()
  const { data: marcas = [] } = useMarcasQuery()
  const { asegurar: asegurarCatalogo } = useAsegurarCatalogo()

  // Mutations
  const registrarCompra = useRegistrarCompraMutation()
  const actualizarCompra = useActualizarCompraMutation()
  const traerCompraFresca = useTraerCompraFresca()
  const anularCompra = useAnularCompraMutation()
  const crearProducto = useCrearProductoMutation()
  const crearProveedor = useCrearProveedorMutation()
  const registrarNC = useRegistrarNotaCreditoMutation()
  const anularNC = useAnularNotaCreditoCompraMutation()
  const cambiarProveedorMut = useCambiarProveedorCompraMutation()

  // Estado de modales
  const [modalCompraOpen, setModalCompraOpen] = useState(false)
  const [modalDetalleOpen, setModalDetalleOpen] = useState(false)
  const [modalNotaCreditoOpen, setModalNotaCreditoOpen] = useState(false)
  const [modalEditarOpen, setModalEditarOpen] = useState(false)
  const [modalCambiarProveedorOpen, setModalCambiarProveedorOpen] = useState(false)

  // Estado de detalle
  const [compraDetalle, setCompraDetalle] = useState<CompraDBExtended | null>(null)
  const [compraParaNC, setCompraParaNC] = useState<CompraDBExtended | null>(null)
  const [compraParaEditar, setCompraParaEditar] = useState<CompraDBExtended | null>(null)
  // Cuándo se abrió la edición: los lotes que recibe el modal tienen que haberse leído después (FRT-1).
  const [aperturaEdicion, setAperturaEdicion] = useState(0)
  const [compraParaCambiarProveedor, setCompraParaCambiarProveedor] = useState<CompraDBExtended | null>(null)
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ visible: false })

  // Cerrar modales al cambiar de sucursal: las compras son por sucursal.
  useResetOnSucursalChange(() => {
    setModalCompraOpen(false)
    setModalDetalleOpen(false)
    setModalNotaCreditoOpen(false)
    setModalEditarOpen(false)
    setModalCambiarProveedorOpen(false)
    setCompraDetalle(null)
    setCompraParaNC(null)
    setCompraParaEditar(null)
    setCompraParaCambiarProveedor(null)
    setConfirmConfig({ visible: false })
  })

  // NC resumen for badges in list
  const ncResumenQuery = useNotasCreditoResumenQuery()
  const ncResumen = ncResumenQuery.data ?? []
  // 1544-b4: mientras la consulta carga o si falló sin haber traído nada, `ncResumen`
  // queda vacío y «Editar» aparecía en una compra que sí tiene notas (el server la
  // rechaza igual, pero con un error al final de la edición). Sin saber qué notas hay
  // no se ofrece editar; si un refetch falla con datos buenos ya cargados, se siguen usando.
  const puedeOfrecerEditar = ncResumenQuery.data !== undefined

  // La compra abierta en 'ver', fresca: la de la lista sirve mientras llega
  // (trae el mismo select), y después de anular el detalle se invalida y la
  // pantalla pasa a mostrarla cancelada sin cerrarse.
  const { data: compraDetalleFresca } = useCompraQuery(modalDetalleOpen && compraDetalle ? compraDetalle.id : '')
  const compraVer = compraDetalleFresca && compraDetalle && String(compraDetalleFresca.id) === String(compraDetalle.id)
    ? compraDetalleFresca
    : compraDetalle

  // Query notas de credito for selected compra (detail or NC modal)
  const compraConNCId = compraParaNC?.id || compraDetalle?.id
  const notasCreditoQuery = useNotasCreditoByCompraQuery(compraConNCId, !!compraConNCId)

  // Los lotes de la compra abierta (migs 223/224). Se piden aca y no adentro de
  // los modales porque esos se testean renderizandolos pelados, sin providers.
  const { data: lotesDetalle } = useLotesCompraQuery(compraDetalle?.id ?? null, !!compraDetalle)
  // FRT-1 (#1517): el modal de edición precarga los lotes una sola vez y guarda
  // la foto completa, así que sólo recibe una lectura que terminó bien con la
  // edición ya abierta, no la del caché (la de antes de un guardado anterior).
  // Mientras no llega, `undefined`: el modal espera y no deja guardar. Un
  // refresco posterior que falle no la saca: `dataUpdatedAt` es la última que
  // salió bien.
  const lotesEdicionQuery = useLotesCompraQuery(compraParaEditar?.id ?? null, !!compraParaEditar, { paraEditar: true })
  const lotesEdicion = aperturaEdicion > 0 && lotesEdicionQuery.dataUpdatedAt >= aperturaEdicion
    ? lotesEdicionQuery.data
    : undefined

  // Handlers
  // El encargado no crea productos: cuando un admin lo cargó, trae el catálogo sin salir de la carga.
  const handleActualizarProductos = useCallback(async () => {
    // Sin señal react-query deja el pedido en pausa y no contesta hasta que vuelve: el botón quedaba en «Buscando…».
    const sinSenal = !onlineManager.isOnline() || navigator.onLine === false
    if (sinSenal || (await refrescarProductos()).isError) notify.error('No se pudo actualizar la lista de productos. Revisá la conexión y probá de nuevo.')
  }, [refrescarProductos, notify])

  const handleNuevaCompra = useCallback(() => {
    setModalCompraOpen(true)
  }, [])

  const handleVerDetalle = useCallback((compra: CompraDBExtended) => {
    setCompraDetalle(compra)
    setModalDetalleOpen(true)
  }, [])

  const ejecutarAnulacion = useCallback(async (compraId: string) => {
    try {
      const res = await anularCompra.mutateAsync(compraId)
      notify.success('Compra anulada')
      avisosDeCostoCompra(notify, res?.warnings ?? [], productos)
    } catch (err) {
      // #1095: el server rechaza con un motivo (p. ej. la compra tiene notas de
      // crédito); tragárselo dejaba al usuario sin saber por qué.
      notify.error(err instanceof Error && err.message ? err.message : 'Error al anular compra')
    }
  }, [anularCompra, notify, productos])

  // Desde la LISTA. La confirmación del modal 'ver' la muestra el propio
  // modal, adentro de su Dialog (ver ModalCompra).
  const handleAnularCompra = useCallback((compraId: string) => {
    setConfirmConfig({
      visible: true, tipo: 'danger', titulo: 'Anular compra',
      mensaje: '¿Anular esta compra? Se revertirá el stock de los productos.',
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        await ejecutarAnulacion(compraId)
      },
    })
  }, [ejecutarAnulacion])

  const cerrarDetalle = useCallback(() => {
    setModalDetalleOpen(false)
    setCompraDetalle(null)
  }, [])

  const handleGuardarCompra = useCallback(async (data: CompraFormInputExtended) => {
    try {
      const res = await registrarCompra.mutateAsync({ ...data, usuarioId: user?.id ?? null })
      // 07-4: el reintento de una que ya había entrado no carga otra. Los avisos del primer intento
      // (descuadre, costo de reposición) se perdieron con la respuesta: que mire el detalle.
      notify.success(res.replay
        ? 'La compra ya estaba guardada: no se cargó de nuevo. Revisá el detalle en Compras.'
        : 'Compra registrada')
      // Los avisos de la RPC, que hasta acá se descartaban. Son blandos: la
      // compra YA está registrada, por eso van como warning y no como error, y
      // persisten en el centro de notificaciones — el toast del éxito los tapa
      // en la pantalla y el descuadre de una factura es justo lo que hay que
      // poder releer después.
      avisosDeLaBase(notify, res.warningDescuadre, res.warningIiDeclarado, res.warningLotes, res.warningConceptos, res.warningMedidas, res.warningEquivalencias)
      // mig 236: una factura traspapelada suma el stock y pesa en el promedio,
      // pero NO vuelve el costo de reposición a su fecha. De ese costo salen
      // los precios de venta, así que el silencio era lo peligroso.
      const reposicion = res.warningCostoReposicion ?? []
      if (reposicion.length > 0) {
        notify.warning(
          `El costo de reposición de ${nombresDeProductos(reposicion.map(w => w.producto_id), productos)} ` +
          'no se actualizó: hay una compra más nueva de esos productos. El stock y el costo promedio sí se sumaron.',
          { persist: true }
        )
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al registrar compra'
      notify.error(msg)
      throw err
    }
  }, [registrarCompra, notify, user, productos])

  // Crear un producto sin salir de la factura. El catch no es decorativo: el
  // modal deja el formulario como estaba y sigue, así que si el error no se
  // muestra acá no se muestra en ningún lado. Pasó en prod (Tucumán, 10/09):
  // el alta chocaba contra el código duplicado del producto que la usuaria
  // acababa de crear, el botón no hacía nada visible y lo apretó diez veces.
  const handleCrearProductoRapido = useCallback(async (data: ProductoRapidoInput) => {
    try {
      // La categoría o la marca nueva se crea antes que el producto, igual que
      // desde la ficha (ver useAsegurarCatalogo). Si eso falla, el producto no
      // se crea y el aviso es el mismo de abajo.
      const catalogo = await asegurarCatalogo({
        categoria_nueva: data.categoriaNueva,
        marca_nueva: data.marcaNueva,
      })
      const producto = await crearProducto.mutateAsync({
        nombre: data.nombre,
        codigo: data.codigo || undefined,
        // Nace SIN precio de venta: lo decide el admin en Productos. Antes se
        // precargaba con el costo con IVA (costo × 1,21), que para el sistema
        // era un precio válido, y el preventista lo vendía al costo.
        precio: PRECIO_PENDIENTE,
        stock: 0,
        costo_sin_iva: data.costoSinIva,
        categoria: data.categoria || undefined,
        marca_id: data.marcaId || null,
        // Arranca en el de la factura; el alta deja cambiarlo.
        proveedor_id: data.proveedorId || null,
        // Encuadre de impuestos internos (mig 277): la base deriva la tasa de
        // acá. Sin esto el producto nacía sin impuesto interno en el costo.
        ii_encuadre_id: data.iiEncuadreId || null,
        ...catalogo,
      })
      notify.success(`Producto "${data.nombre}" creado sin precio de venta: cargale el precio en Productos para poder venderlo`)
      return producto
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo crear el producto')
      // Sigue viajando: el que llama distingue "creado" de "no creado" por el
      // rechazo, y sobre eso decide si agrega la línea o deja el pendiente.
      throw err
    }
  }, [crearProducto, notify, asegurarCatalogo])

  const handleNotaCredito = useCallback((compra: CompraDBExtended) => {
    setCompraParaNC(compra)
    setModalNotaCreditoOpen(true)
  }, [])

  // FRG-4 (#1557): la edición parte de la compra recién leída, no de la de la
  // lista (caché de 5 minutos). Y guarda con sus renglones como versión: si
  // alguien la edita en el medio, la RPC rechaza en vez de pisarlo.
  const handleEditarCompra = useCallback(async (compra: CompraDBExtended) => {
    let fresca: CompraDBExtended | null
    try {
      fresca = await traerCompraFresca(compra.id)
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo cargar la compra')
      return
    }
    if (!fresca) {
      notify.error('La compra ya no existe. Recargá la lista.')
      return
    }
    setAperturaEdicion(Date.now())
    setCompraParaEditar(fresca)
    setModalEditarOpen(true)
  }, [traerCompraFresca, notify])

  const handleGuardarEdicionCompra = useCallback(async (input: ActualizarCompraItemsInput) => {
    try {
      const res = await actualizarCompra.mutateAsync(input)
      notify.success('Compra actualizada')
      // Editar los items puede dejar el II declarado sin cuadrar (una línea que
      // se fue se lleva su alícuota). La RPC avisa; acá se muestra.
      // El descuadre del total (`warning_descuadre`, tarjeta A de la tanda 6) se lee como opcional:
      // el hook que lo sube es de otra rama y, sin él, el campo no existe y no hay aviso.
      const warningDescuadre = (res as { warningDescuadre?: string | null }).warningDescuadre ?? null
      avisosDeLaBase(notify, warningDescuadre, res.warningIiDeclarado, res.warningLotes, res.warningConceptos, res.warningMedidas, res.warningEquivalencias)
      // Dos avisos de costo que se dicen distinto (mig 236). Van en dos y no en
      // uno porque el motivo no es el mismo, y "no es la última" mandado sobre
      // una compra que SÍ es la última manda a buscar donde no hay nada. Desde
      // la mig 407 el promedio se recalcula aunque no sea la última: lo que no
      // cambia es la reposición, que es de la compra más nueva.
      const sinBase = res.warningCostoPromedio.filter(w => w.motivo === 'sin_cpp_previo')
      const noEsLaUltima = res.warningCostoPromedio.filter(w => w.motivo !== 'sin_cpp_previo')
      if (noEsLaUltima.length > 0) {
        notify.warning(
          `El costo de reposición de ${nombresDeProductos(noEsLaUltima.map(w => w.producto_id), productos)} ` +
          'sigue siendo el de su compra más nueva: la editada no es la última. El costo promedio sí se recalculó.'
        )
      }
      avisosDeCostoCompra(notify, res.warningCostoCompra ?? [], productos)
      if (sinBase.length > 0) {
        notify.warning(
          `El costo promedio de ${nombresDeProductos(sinBase.map(w => w.producto_id), productos)} ` +
          'no se recalculó: esta compra es anterior a que se guardara el promedio previo, ' +
          'así que no hay de dónde arrancar. El costo de reposición sí se actualizó.'
        )
      }
      setModalEditarOpen(false)
      setCompraParaEditar(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al actualizar compra'
      notify.error(msg)
      throw err
    }
  }, [actualizarCompra, notify, productos])

  // Abrir el cambio de proveedor desde "Editar compra": cierra el modal de
  // edición y abre el de cambio (un solo modal a la vez).
  const handleAbrirCambioProveedor = useCallback(() => {
    if (!compraParaEditar) return
    setCompraParaCambiarProveedor(compraParaEditar)
    setModalEditarOpen(false)
    setCompraParaEditar(null)
    setModalCambiarProveedorOpen(true)
  }, [compraParaEditar])

  // Cambiar proveedor: anula la compra vieja y crea una nueva idéntica con el
  // proveedor correcto (RPC atómico, no mueve stock/costos). Ver mig 125.
  const handleCambiarProveedorCompra = useCallback(async (payload: CambiarProveedorPayload) => {
    if (!compraParaCambiarProveedor) return
    try {
      const { nuevaCompraId } = await cambiarProveedorMut.mutateAsync({
        compraId: compraParaCambiarProveedor.id,
        nuevoProveedorId: payload.nuevoProveedorId,
        nuevoProveedorNombre: payload.nuevoProveedorNombre,
        usuarioId: user?.id ?? null,
        motivo: payload.motivo,
      })
      notify.success(`Proveedor cambiado: se creó la compra #${nuevaCompraId} y se anuló la anterior`)
      setModalCambiarProveedorOpen(false)
      setCompraParaCambiarProveedor(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al cambiar el proveedor'
      notify.error(msg)
      throw err
    }
  }, [cambiarProveedorMut, compraParaCambiarProveedor, notify, user])

  const handleGuardarNC = useCallback(async (data: NotaCreditoFormInput) => {
    try {
      await registrarNC.mutateAsync({ ...data, usuarioId: user?.id ?? null })
      notify.success('Nota de credito registrada')
      setModalNotaCreditoOpen(false)
      setCompraParaNC(null)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al registrar nota de credito'
      notify.error(msg)
      throw err
    }
  }, [registrarNC, notify, user])

  // B18 (#1603): el error lo muestra el detalle de la compra, adentro, con el motivo del server.
  const handleAnularNC = useCallback(async (notaId: string, motivo: string) => {
    const avisos = await anularNC.mutateAsync({ notaId, motivo })
    notify.success('Nota de crédito anulada')
    for (const aviso of avisos) notify.warning(aviso, { persist: true })
  }, [anularNC, notify])

  const handleCrearProveedorDesdeCompra = useCallback(async (data: ProveedorFormInputExtended) => {
    const proveedor = await crearProveedor.mutateAsync(data)
    notify.success(`Proveedor "${data.nombre}" creado`)
    return proveedor
  }, [crearProveedor, notify])

  return (
    <>
      <Suspense fallback={<LoadingState />}>
        <VistaCompras
          compras={compras as any}
          proveedores={proveedores as any}
          loading={isLoading}
          error={isError}
          onRetry={refetch}
          isAdmin={isAdmin}
          isEncargado={isEncargado}
          onNuevaCompra={handleNuevaCompra}
          onVerDetalle={handleVerDetalle}
          onAnularCompra={handleAnularCompra}
          onNotaCredito={handleNotaCredito}
          onEditarCompra={puedeOfrecerEditar ? handleEditarCompra : undefined}
          ncResumen={ncResumen}
          transferenciasNetas={transferenciasNetas ?? null}
          ambito={{ usuarioId: user?.id, sucursalId: currentSucursalId }}
        />
      </Suspense>

      {/* Modal Nueva Compra */}
      {modalCompraOpen && (
        <Suspense fallback={null}>
          <ModalCompra
            productos={productos}
            proveedores={proveedores as Parameters<typeof ModalCompra>[0]['proveedores']}
            categorias={categorias}
            marcas={marcas}
            onSave={handleGuardarCompra as unknown as Parameters<typeof ModalCompra>[0]['onSave']}
            onClose={() => setModalCompraOpen(false)}
            onCrearProductoRapido={puedeCrearProductoRapido ? handleCrearProductoRapido : undefined}
            onActualizarProductos={handleActualizarProductos}
            onCrearProveedor={handleCrearProveedorDesdeCompra as unknown as Parameters<typeof ModalCompra>[0]['onCrearProveedor']}
            // El borrador local es por sucursal y usuario (useBorradorCompra).
            sucursalId={currentSucursalId}
            usuarioId={user?.id ?? null}
          />
        </Suspense>
      )}

      {/* Ver compra: el mismo modal de carga, en sólo lectura. */}
      {modalDetalleOpen && compraVer && (
        <Suspense fallback={null}>
          <ModalCompra
            modo="ver"
            compra={compraVer}
            productos={productos}
            proveedores={proveedores as Parameters<typeof ModalCompra>[0]['proveedores']}
            onClose={cerrarDetalle}
            onAnular={ejecutarAnulacion}
            // La nota de crédito es un modal hecho a mano: abierto con éste
            // (un Dialog de Radix) quedaría detrás de su overlay. Se cierra
            // este primero, un modal a la vez.
            onNotaCredito={(c) => {
              cerrarDetalle()
              handleNotaCredito(c)
            }}
            notasCredito={notasCreditoQuery.data as Parameters<typeof ModalCompra>[0]['notasCredito']}
            // Los mismos que la registran (la RPC lo vuelve a validar).
            onAnularNotaCredito={isAdmin || isEncargado ? handleAnularNC : undefined}
            lotes={lotesDetalle}
          />
        </Suspense>
      )}

      {/* Editar compra (admin, 7 días): el mismo modal de carga, arrancando
          desde la compra guardada. La compra es la recién leída al abrir
          (FRG-4, #1557), con el mismo select que la lista (items, cargos y
          repartos). */}
      {modalEditarOpen && compraParaEditar && (
        <Suspense fallback={null}>
          <ModalCompra
            modo="editar"
            compra={compraParaEditar}
            productos={productos}
            proveedores={proveedores as Parameters<typeof ModalCompra>[0]['proveedores']}
            categorias={categorias}
            marcas={marcas}
            usuarioId={user?.id ?? null}
            onGuardarEdicion={handleGuardarEdicionCompra}
            onClose={() => {
              setModalEditarOpen(false)
              setCompraParaEditar(null)
            }}
            onCrearProductoRapido={puedeCrearProductoRapido ? handleCrearProductoRapido : undefined}
            canCambiarProveedor={isAdmin}
            onCambiarProveedor={handleAbrirCambioProveedor}
            // undefined mientras carga: la precarga espera a que lleguen.
            lotes={lotesEdicion}
          />
        </Suspense>
      )}

      {/* Modal Cambiar Proveedor (admin): anula + recrea la compra con otro proveedor */}
      {modalCambiarProveedorOpen && compraParaCambiarProveedor && (
        <Suspense fallback={null}>
          <ModalCambiarProveedor
            compra={compraParaCambiarProveedor}
            proveedores={proveedores}
            onConfirmar={handleCambiarProveedorCompra}
            onClose={() => {
              setModalCambiarProveedorOpen(false)
              setCompraParaCambiarProveedor(null)
            }}
            guardando={cambiarProveedorMut.isPending}
            onCrearProveedor={handleCrearProveedorDesdeCompra}
          />
        </Suspense>
      )}

      {/* Modal Nota de Credito */}
      {modalNotaCreditoOpen && compraParaNC && (
        <Suspense fallback={null}>
          <ModalNotaCredito
            compra={compraParaNC as Parameters<typeof ModalNotaCredito>[0]['compra']}
            notasExistentes={notasCreditoQuery.data || []}
            // El admin no tiene ese tope.
            diasMesAnterior={isAdmin ? null : politicas.diasNotaCompraMesAnterior}
            onSave={handleGuardarNC}
            onClose={() => {
              setModalNotaCreditoOpen(false)
              setCompraParaNC(null)
            }}
          />
        </Suspense>
      )}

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
