/**
 * Permisos centralizados por rol.
 *
 * Reglas de negocio puras: dado un rol devuelve si la accion esta permitida.
 * No usar hooks ni contexto: se consumen desde containers que ya tienen el rol.
 *
 * INVARIANTE (mig 155): estas funciones se evaluan SIEMPRE contra el rol
 * PRIMARIO (`perfil.rol`), nunca contra los roles efectivos/extra de
 * `useAuthData().rolesEfectivos`. Los roles extra son capacidades operativas
 * (llevar la ruta, entregar, cobrar la parada) y solo gatean NAVEGACION.
 *
 * El caso que lo obliga: `puedeRegistrarPagoCliente` es el espejo en la UI del
 * gate de los RPC `registrar_pago_cliente_fifo` / `..._combinado_...`, que leen
 * `perfiles.rol` crudo y exigen admin|encargado. Si a estas funciones se les
 * pasara un rol efectivo, la UI mostraria un boton que el servidor rechaza.
 */

import type { RolUsuario } from '@/types'

export function puedeEditarProductos(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede DESACTIVAR / reactivar un producto (baja lógica). Solo admin:
 * espejo del trigger de la base que rechaza el cambio de `productos.activo` a
 * cualquier otro rol.
 */
export function puedeDesactivarProducto(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede controlar el stock: ver el panel de productos con stock bajo
 * y descargar la planilla de control de stock (Excel). Operacion de solo
 * lectura, no implica editar productos. Admin y encargado.
 */
export function puedeControlarStock(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol puede CARGAR la planilla de control de stock (aplicar ajustes que
 * modifican el stock). Solo admin: si el encargado pudiera cargarla, sería una
 * vía para editar stock sin permisos. Descargar y ver histórico sí los puede
 * (ver puedeControlarStock). El RPC aplicar_control_stock revalida es_admin().
 */
export function puedeCargarControlStock(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeEditarPreciosPedido(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeCancelarPedido(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAnularPago(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede imputar A MANO un saldo a favor a una boleta elegida (#1728, decisión del
 * dueño 28/11). Lo normal es que se impute solo (FIFO); a mano es del admin, para un caso
 * puntual. Espejo de `imputar_credito_a_pedido_impl`, que pide es_admin().
 */
export function puedeImputarCreditoAMano(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede ANULAR una salvedad (mig 244, #621). Anular no es resolver:
 * restituye la linea del pedido, recalcula los totales --el cliente vuelve a
 * pagar lo que la salvedad le habia sacado-- y revierte la merma.
 *
 * Espejo exacto de `es_admin()`, que desde la mig 252 es el gate del RPC
 * `anular_salvedad`. La vista de salvedades la ven admin Y encargado (App.tsx),
 * asi que sin este permiso el encargado veria un boton que el servidor rechaza
 * con "Solo admin".
 */
export function puedeAnularSalvedad(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede cargarle una rotura (mercadería perdida) a un empleado: en la baja de stock y
 * al resolver una salvedad (gastos 7). Espejo de `_cargar_roturas`, que sólo acepta admin: el
 * encargado resuelve salvedades y el depósito carga bajas, pero sin la sección «A cargo de
 * empleados».
 */
export function puedeCargarRoturaAEmpleado(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede RESOLVER una salvedad (mig 252). Resolver no mueve stock ni
 * plata: sólo escribe quien se hace cargo. Por eso lo puede el encargado, que
 * es el que ya las registra (mig 065), mientras que anular --que si mueve las
 * dos cosas-- sigue siendo de admin.
 *
 * Espejo exacto de `es_encargado_o_admin()`, el gate del RPC
 * `resolver_salvedad`. Antes de la 252 el boton se le mostraba a los dos roles
 * y el servidor le contestaba "Solo admin" al encargado.
 */
export function puedeResolverSalvedad(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol puede EMITIR una nota de credito de venta (#833, mig 276). Espejo
 * del gate de `crear_nota_credito_venta_impl`, que lee `perfiles.rol` crudo y
 * exige admin|encargado, igual que registrar un pago desde la ficha.
 */
export function puedeCrearNotaCreditoVenta(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol puede ANULAR una nota de credito de venta. Solo admin, como anular
 * un pago o una salvedad: borra el credito del cliente. Espejo del gate de
 * `anular_nota_credito_venta`.
 */
export function puedeAnularNotaCreditoVenta(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederDashboard(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'preventista'
}

export function puedeAccederReportes(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederComisiones(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederProveedores(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Gastos: admin y encargado. Espejo de `guardar_gasto` y de la RLS de `gastos`:
 * el encargado carga y ve sus gastos de la sucursal; el admin, todos.
 */
/** Vehículos (alta, baja y ficha con costos): sólo admin. Espejo de `guardar_vehiculo`. */
export function puedeAccederVehiculos(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/** Personal (empleados, arreglos y cuenta): sólo admin. Espejo de las RPCs de personal. */
export function puedeAccederPersonal(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederGastos(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Crear y editar rubros de gasto: sólo un admin de todas las sucursales activas (espejo de
 * `guardar_rubro_gasto`; 1597-b5, #1597, decisión del dueño: los rubros son de toda la empresa).
 */
export function puedeCrearRubroGasto(
  rol: RolUsuario | null | undefined,
  tieneTodasLasSucursales: boolean,
): boolean {
  return rol === 'admin' && tieneTodasLasSucursales
}

export function puedeAccederPromociones(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederCondicionesMayoristas(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederTransferencias(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeAccederGeolocalizacion(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export function puedeCrearCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'preventista' || rol === 'encargado'
}

export function puedeCrearPedido(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'preventista' || rol === 'encargado'
}

/**
 * Si el rol puede dar de baja logica (o reactivar) un cliente.
 *
 * Espeja lo que ya permite el servidor: el trigger
 * `clientes_guard_update_preventista` (mig 080) tiene `activo` en su blacklist
 * SOLO para el rol preventista, asi que encargado si puede. La UI decia `isAdmin`
 * a mano y le negaba al encargado algo que la base le permite.
 */
export function puedeDesactivarCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol puede eliminar un cliente de verdad (DELETE).
 *
 * Solo admin, para coincidir con la policy `mt_clientes_delete`. Ademas casi
 * nunca aplica: desde la mig 200 la FK de pedidos es RESTRICT, asi que solo se
 * puede borrar un cliente sin ningun movimiento.
 */
export function puedeEliminarCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/** Si el rol puede ver la facturacion total en el dashboard. Solo admin. */
export function puedeVerFacturacionTotal(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/**
 * Si el rol puede ver el costo y el margen de cada producto en la lista de
 * Productos (#776). Admin y encargado, por decisión del dueño (era sólo admin,
 * WP-52; se amplió al encargado con #974): es información comercial sensible y
 * `/productos` no tiene gate de rol, así que sin este permiso la vería en su
 * celular cualquier preventista o transportista.
 *
 * Espejo de la RPC `costos_productos()` (`es_encargado_o_admin()`): a los demás
 * roles los costos ni siquiera les llegan al navegador.
 */
export function puedeVerCostoProducto(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol ve el precio de CADA LINEA de un pedido (precio unitario, subtotal,
 * monto de una salvedad). Decision del dueno (2026-10-08, vale blanco): en un
 * vale blanco el precio de la linea ES el costo del producto, asi que al
 * preventista --que no accede a costos, ver `puedeVerCostoProducto`-- se le
 * oculta por linea y solo ve el total. Admin y encargado ven todo.
 *
 * Solo aplica a `tipo_factura = 'VB'`: en ZZ/FC el precio es el de lista y lo
 * ve cualquiera que vea el pedido. Hoy se oculta unicamente al preventista
 * (transportista queda como estaba; deposito no ve montos de ningun pedido, #999); un rol desconocido (sin
 * perfil cargado) tambien se oculta, para que un render sin sesion no filtre
 * costos. Es solo presentacion: el servidor sigue mandando las lineas.
 */
export function puedeVerPreciosLineaPedido(
  rol: RolUsuario | null | undefined,
  tipoFactura: string | null | undefined,
): boolean {
  if (tipoFactura !== 'VB') return true
  return rol === 'admin' || rol === 'encargado' || rol === 'transportista'
}

/**
 * Si el rol ve el precio de venta en la lista de Productos (#999). Todos menos
 * depósito, por decisión del dueño (2026-10-07): depósito no ve montos.
 *
 * Espejo de la RLS: depósito no lee `productos` por REST (mt_productos_select lo
 * excluye) y su lista sale de `catalogo_deposito()`, que no trae precio.
 */
export function puedeVerPrecioVenta(rol: RolUsuario | null | undefined): boolean {
  return rol !== 'deposito'
}

/**
 * Si el rol puede generar el PDF de la lista de precios desde Productos. Admin,
 * encargado y preventista, por decisión del dueño (2026-10-09): es para dársela
 * al cliente. Transportista y depósito no.
 *
 * Es sólo la UI: lo que la lista muestra (precio y escalas mayoristas) ya lo lee
 * por RLS cualquiera de estos tres roles, que lo usan al tomar un pedido.
 */
export function puedeGenerarListaPrecios(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado' || rol === 'preventista'
}

/** Si el rol puede ver agregados comerciales (top productos por venta, ticket promedio). Solo admin. */
export function puedeVerAgregadosDashboard(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

/** Si el rol puede registrar pagos desde la ficha de cliente (admin o encargado). */
export function puedeRegistrarPagoCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado'
}

/**
 * Si el rol puede ver el aviso de deuda previa del cliente al cargar un pedido y
 * en la tarjeta del pedido. Admin, encargado y preventista.
 *
 * Es quien vende el que necesita saberlo antes de tomar el pedido. Se le oculta
 * al transportista y al depósito, que también entran a /pedidos
 * (TopNavigation): el saldo que ve la app es el del último sync y no incluye lo
 * cobrado en la calle, así que en el reparto sería un número desactualizado
 * discutiéndose delante del cliente. Al encargado sí, por el mismo criterio con
 * el que `mostrarMontosEnStats` le deja ver el stat de impagos.
 */
export function puedeVerDeudaCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin' || rol === 'encargado' || rol === 'preventista'
}

/** Si el rol puede editar el descuento porcentual precargado del cliente. */
export function puedeEditarDescuentoCliente(rol: RolUsuario | null | undefined): boolean {
  return rol === 'admin'
}

export type PedidoStatKey =
  | 'pendientes'
  | 'enPreparacion'
  | 'enCamino'
  | 'entregados'
  | 'impagos'
  | 'total'
  /** Vales blancos (consumo interno, N11): línea propia, no suma a los demás. */
  | 'consumoInterno'

export function mostrarMontosEnStats(
  rol: RolUsuario | null | undefined,
  key: PedidoStatKey,
): boolean {
  if (rol === 'encargado') return key === 'impagos'
  // Depósito entra a /pedidos para preparar la mercadería: ve los conteos, no
  // la plata. Mismo criterio que `puedeVerDeudaCliente`, que ya le niega la
  // deuda en la tarjeta del pedido (#717).
  if (rol === 'deposito') return false
  return true
}
