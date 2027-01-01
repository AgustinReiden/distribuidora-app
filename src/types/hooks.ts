/**
 * Tipos para los hooks de la aplicación
 */

import type { CondicionIva } from '../utils/calculations'
import type { TipoUltimaCompra } from '../utils/letraComprobante'
import type { EstadoPedido } from './index'
import type { CambiosGastosRendicion, FaltanteDeRendicion, GastoDeRendicion, ResolucionRendicion } from './gastos'
import type { CambioDeVersion } from '../utils/versionPedido'
import type { CargoRotura } from './personal'
import type { RazonCompra } from '../utils/renglonUnidadCompra'

export type { CondicionIva }

// =============================================================================
// ENTIDADES DE BASE DE DATOS (formato real)
// =============================================================================

export interface ClienteDB {
  id: string;
  codigo?: number;
  cuit?: string | null;
  razon_social?: string | null;
  nombre_fantasia: string;
  direccion: string;
  aclaracion_direccion?: string | null;
  latitud?: number | null;
  longitud?: number | null;
  /** place_id de Google del lugar elegido en el autocompletado (mig 151). */
  place_id?: string | null;
  telefono?: string | null;
  email?: string | null;
  contacto?: string | null;
  zona_id?: string | null;
  /** Formato canónico "HH:MM-HH:MM y …" (mig 140). Fuente de las ventanas del ruteo. */
  horarios_atencion?: string | null;
  /** Días que abre, bitmask de 7 chars Lunes→Domingo. null = abre todos (mig 140). */
  dias_atencion?: string | null;
  /** Texto libre tal como estaba antes del backfill de la mig 141. Solo lectura. */
  horarios_atencion_original?: string | null;
  /**
   * @deprecated (mig 140) Los preventistas nunca tuvieron permiso de escribirla,
   * por eso quedó vacía en 619/621. El horario canónico es `horarios_atencion`.
   * Se conserva porque la imprimen los PDFs y porque tiene precedencia si está cargada.
   */
  horario_entrega?: string | null;
  /**
   * true = el cliente declaró que no atiende con horario fijo (mig 157).
   * Distinto de `horarios_atencion` vacío ("todavía no se cargó"): suprime el
   * pedido de horario al cargar un pedido.
   */
  sin_horario_fijo?: boolean | null;
  rubro?: string | null;
  notas?: string | null;
  limite_credito?: number;
  dias_credito?: number;
  saldo_cuenta?: number;
  descuento_porcentaje?: number;
  /**
   * Comprobante por defecto al crear pedidos de este cliente (mig 116). 'VB'
   * = cliente de consumo interno: es el único que puede recibir vales blancos.
   */
  tipo_factura_default?: 'ZZ' | 'FC' | 'VB';
  /**
   * Descuentos por categoría (override del descuento general). N-a-1 via
   * cliente_descuentos_categoria. Para productos de una categoría con descuento
   * configurado, este prevalece sobre `descuento_porcentaje`.
   */
  descuentos_categoria?: Array<{ categoria: string; descuento_porcentaje: number }>;
  /**
   * IDs de preventistas asignados (N-a-N via tabla cliente_preventistas).
   * Si el array está vacío o ausente, cualquier preventista lo puede ver.
   * Si contiene uno o más IDs, solo esos preventistas (y admin) operan con él.
   * Un preventista que ya le vendió lo sigue VIENDO como historial (mig 358),
   * pero no lo opera: ver `esClienteOperable`.
   * Excluyente con `reservado_admin`: si el cliente está reservado, esto va vacío.
   */
  preventista_ids?: string[];
  /**
   * Tercer estado de asignación (mig 214): el cliente lo atiende administración.
   * Lo ven admin, encargado, transportista y depósito, y el preventista que ya
   * le vendió (su historial no se rompe). Ningún otro preventista lo ve ni lo
   * puede tomar. Solo admin lo pone y lo saca.
   */
  reservado_admin?: boolean;
  /**
   * #1656 (decisión del dueño D4a): sus pedidos no tienen compra mínima / no pagan cargo de
   * envío. Dos marcas por separado; sólo las cambia el admin. Rigen el alta.
   */
  sin_compra_minima?: boolean;
  sin_cargo_envio?: boolean;
  activo?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ProductoDB {
  id: string;
  codigo?: string | null;
  nombre: string;
  precio: number;
  stock: number;
  stock_minimo?: number;
  categoria?: string | null;
  /** FK a `categorias`; la sincroniza un trigger desde el texto `categoria` (mig 146) */
  categoria_id?: string | null;
  /**
   * Subrubro (mig 270): hija de `categoria_id` en `categorias` (`parent_id`).
   * `categoria_id` sigue siendo el rubro; esto es un dato extra. NULL = sin subrubro.
   */
  subcategoria_id?: string | null;
  /**
   * FK a `marcas` (mig 158). Ortogonal a la categoría: Manaos (marca) +
   * gaseosas (categoría). NULL = sin marca asignada.
   */
  marca_id?: string | null;
  /**
   * Mínimo de unidades por pedido para este producto (mig 147). NULL = sin
   * mínimo. Ojo: NO es `stock_minimo`, que es el umbral de alerta de reposición.
   */
  cantidad_minima_venta?: number | null;
  /**
   * Se vende de a N (#1774): la cantidad del producto en un pedido es múltiplo de N. NULL = de a 1.
   * El mínimo de venta es múltiplo de N (D1, CHECK de la base).
   */
  venta_de_a?: number | null;
  /**
   * La unidad en que se compra (mig 591, #1775): «compra_unidades_factura de la factura son
   * compra_unidades_stock de stock». null las dos = 1:1. La equivalencia del proveedor la pisa.
   */
  compra_unidades_factura?: number | null;
  compra_unidades_stock?: number | null;
  /** El rótulo de la unidad de la factura («caja», «unidad»). */
  compra_etiqueta?: string | null;
  proveedor_id?: string | null;
  costo_sin_iva?: number | null;
  costo_con_iva?: number | null;
  /**
   * DERIVADO del encuadre (mig 277): la efectiva vigente en %, a 4 decimales.
   * No se tipea; la base la escribe. Con encuadre NULL conserva el heredado.
   */
  impuestos_internos?: number | null;
  /** Encuadre de impuestos internos (mig 277). null = sin definir. */
  ii_encuadre_id?: number | string | null;
  precio_sin_iva?: number | null;
  porcentaje_iva?: number | null;
  /**
   * Condición frente al IVA (mig 177). La venta la hereda vía porcentaje_iva:
   * un producto exento o no gravado tiene la alícuota en 0 (CHECK en la BD).
   */
  condicion_iva?: CondicionIva;
  /** Costo real canónico: FC = neto×(1+II/100); ZZ = pagado (mig 111) */
  costo_real?: number | null;
  /** Costo promedio ponderado: valuación de stock y CMV (mig 127) */
  costo_promedio?: number | null;
  /** Comprobante de la última compra que fijó el costo (mig 111; B y C desde la mig 407) */
  ultimo_tipo_compra?: TipoUltimaCompra | null;
  activo?: boolean;
  created_at?: string;
  updated_at?: string;
  unidades_de_venta_por_fardo?: number | null;
  etiqueta_bulto?: string | null;
  /**
   * Cuántas unidades sueltas (botellas, paquetes) trae UNA unidad de stock
   * (mig XXX, #950): Manaos 3L = 6, Placer 500 = 12, papas = 1. NULL = no
   * cargado. Con este dato una barra de regalo cuyo contenedor es este
   * producto cierra un bloque cada este número. No es
   * `unidades_de_venta_por_fardo` (eso es la aclaración de la boleta).
   */
  unidades_por_bulto?: number | null;
}

export interface PedidoItemDB {
  id: string;
  pedido_id: string;
  producto_id: string;
  producto?: ProductoDB;
  cantidad: number;
  precio_unitario: number;
  subtotal?: number;
  es_bonificacion?: boolean;
  promocion_id?: string;
  descripcion_regalo?: string | null;
  /** Clave de la cadena de sustituciones de este regalo (#1057): los eslabones
   *  con el mismo `cadena_id` son los de esta línea. La decide el server. */
  regalo_cadena_id?: string | null;
  /** Factor de fracción congelado al crear la línea (mig 212). Manda sobre el
   *  vivo de la promo para todo lo que DESCRIBE la línea (issue #534). */
  unidades_por_bloque_al_crear?: number | null;
  /** Datos de la promo asociada (sólo presente cuando promocion_id está set).
   *  Es el fallback vivo de `factor_bonificacion`, y por eso trae también el
   *  gate `regalo_mueve_stock`, no sólo el divisor. */
  promocion?: {
    unidades_por_bloque?: number | null;
    regalo_mueve_stock?: boolean | null;
  } | null;
  /** Si el regalo mueve stock, según la foto de la promo del pedido (#1376):
   *  columna real de pedido_items (#1417) que sella un trigger con el mismo
   *  modo que usa el server. Manda sobre `promocion.regalo_mueve_stock`, que es
   *  la promo de hoy. NULL en una línea de venta. */
  regalo_mueve_stock_foto?: boolean | null;
  /** Precio sin IVA por unidad, SIEMPRE (teórico en ZZ; mig 123) */
  neto_unitario?: number;
  /** IVA discriminado: solo FC (débito real); 0 en ZZ */
  iva_unitario?: number;
  impuestos_internos_unitario?: number;
  porcentaje_iva?: number;
  /** Ingreso REAL por unidad: FC = neto · ZZ = precio final (mig 123) */
  ingreso_real_unitario?: number;
  /**
   * Por qué se cobró este precio (mig 148). Es el dato con el que la edición
   * decide si el precio se re-resuelve o se respeta tal cual: sólo 'manual'
   * (y el 'desconocido'/NULL de los ítems que nadie etiquetó) queda congelado.
   * NULL en ítems anteriores a la mig 148.
   */
  origen_precio?: 'lista' | 'mayorista' | 'desc_cliente' | 'desc_categoria' | 'manual' | 'bonificacion' | 'desconocido' | 'costo_interno' | 'combo' | null;
  /** El combo de la línea (#1191). Un producto en combo es dos líneas: la del combo y la suelta. */
  combo_id?: string | null;
  /** Lo que valdría la unidad sin el combo (#1191). */
  precio_sin_combo_unitario?: number | null;
  /** La lista del día de la venta: con ella se cotiza la edición de lo que ya estaba (`precioVendido.ts`). */
  precio_lista_al_crear?: number | null;
  /**
   * Unidades que salieron de este combo porque el cliente rechazó parte de él
   * (#1192): van a su precio sin combo.
   */
  combo_roto_id?: string | null;
}

export interface PerfilDB {
  id: string;
  nombre: string;
  /** Sólo para admin y encargado, por `emails_de_usuarios()` (1601-b5): `perfiles` no lo da por REST. */
  email?: string;
  rol?: 'admin' | 'preventista' | 'transportista' | 'deposito' | 'encargado';
  zona?: string;
  activo?: boolean;
  /** Entró, o va a entrar, con una clave que le puso un admin: hasta que elija la suya no ve nada. */
  clave_provisoria?: boolean;
}

export interface PedidoSalvedadResumen {
  id: string;
  motivo: string;
  cantidad_afectada: number;
  monto_afectado: number;
  estado_resolucion: string;
  producto_id: string;
  /**
   * Lo que el total subió (o bajó) por rehacer el combo, aparte de
   * `monto_afectado` (#1192). null si la salvedad no tocó un combo.
   */
  recargo_combo?: number | null;
}

export interface PedidoDB {
  id: string;
  cliente_id: string;
  cliente?: ClienteDB;
  /**
   * Lo que el cliente debia ANTES de este pedido, calculado en la base
   * (computed column `deuda_previa`, mig 215). No confundir con
   * `cliente.saldo_cuenta`, que es el saldo de HOY e incluye este pedido y los
   * posteriores.
   */
  deuda_previa?: number;
  /**
   * Que boletas componen esa deuda, en orden cronologico (computed column
   * `deuda_previa_detalle`, mig 218). Va impresa en la comanda: el
   * transportista necesita saber cuales reclamar para poder imputar el cobro.
   */
  deuda_previa_detalle?: Array<{ id: string | number; fecha?: string | null; monto: number }>;
  usuario_id?: string;
  usuario?: PerfilDB | null;
  transportista_id?: string | null;
  transportista?: PerfilDB | null;
  /**
   * Quién pasó el pedido a 'entregado' y cuándo (trigger del servidor; el front
   * nunca los manda). NULL si no está entregado, si lo hizo el servidor o si es
   * anterior al registro. `entregado_at` NO es `fecha_entrega`: ésta es la fecha
   * declarada de la entrega; aquélla, el instante en que se marcó.
   */
  entregado_por?: string | null;
  entregado_at?: string | null;
  /** Lo resuelve el front con la consulta a `perfiles` (pedidos no embebe perfiles). */
  entregado_por_perfil?: PerfilDB | null;
  /** El cliente lo retiró en el depósito: entregado sin chofer (mig 385, #1204). */
  retiro_deposito?: boolean;
  estado: EstadoPedido;
  estado_pago?: 'pendiente' | 'parcial' | 'pagado';
  forma_pago?: string;
  total: number;
  /**
   * Cargo de envío por quedar bajo el mínimo de la sucursal (mig 389, #1220).
   * `total` lo incluye. Desde cargo_1_base `total_neto`/`total_iva` también: en FC
   * su neto (`round(cargo / 1.21, 2)`) y su IVA, en ZZ el cargo entero al neto.
   * `total_real` (la base del margen) y las líneas, no.
   */
  cargo_envio?: number;
  /**
   * Estado del cargo (cargo_1_base): lo fija el alta y lo cambia la edición. Un
   * pedido leído antes de la migración no lo trae: vale como 'no_aplica'.
   */
  cargo_envio_estado?: 'no_aplica' | 'cobrado' | 'gratis' | 'bonificado';
  /**
   * #1656: de dónde viene cada excepción del pedido ('cliente' = la marca del cliente,
   * 'venta' = la puso el admin al cargarlo; null = sin excepción). Las de venta traen
   * quién (`excepcion_por`), cuándo y el motivo.
   */
  excepcion_minimo?: 'cliente' | 'venta' | null;
  excepcion_envio?: 'cliente' | 'venta' | null;
  excepcion_por?: string | null;
  excepcion_at?: string | null;
  excepcion_motivo?: string | null;
  /** Σ neto (sin IVA, SIEMPRE — teórico en ZZ; mig 123) */
  total_neto?: number;
  total_iva?: number;
  /** Σ ingreso real (FC: neto · ZZ: final; mig 123) — base del margen real */
  total_real?: number;
  /** 'VB' = vale blanco (consumo interno, a costo, saldado por naturaleza). */
  tipo_factura?: 'ZZ' | 'FC' | 'VB';
  monto_pagado?: number;
  notas?: string | null;
  motivo_cancelacion?: string | null;
  /** El motivo tipificado de la baja (mig 143): 'cambio_de_cliente', 'falta_stock', etc. */
  motivo_cancelacion_tipo?: string | null;
  orden_entrega?: number | null;
  items?: PedidoItemDB[];
  salvedades?: PedidoSalvedadResumen[];
  // Subset de pagos.* embebido por usePedidosQuery para que la card derive
  // la forma de pago real (ej: "Combinado") sin queries adicionales.
  /**
   * `de_saldo_a_favor` (#1469): el pago llegó desde un crédito del cliente.
   * `a_cuenta` (#1329): lo cargó un FIFO de la ficha. Con las dos, el cambio de
   * cliente no lo pasa al cliente nuevo (#1489).
   */
  pagos?: Array<{ forma_pago: string; monto: number; de_saldo_a_favor?: boolean | null; a_cuenta?: boolean | null }>;
  stock_descontado?: boolean;
  fecha?: string;
  fecha_entrega?: string | null;
  fecha_entrega_programada?: string | null;
  /** #1697: la entrega programada que tenía antes de que una no entrega la pasara al día siguiente. NULL: nunca se refechó. */
  entrega_refechada_desde?: string | null;
  // Fecha local (YYYY-MM-DD) de la última asignación de transportista,
  // derivada de pedido_historial (campo_modificado='transportista_id').
  // Solo la adjunta fetchPedidosAsignados para el filtro del modal de rutas.
  fecha_asignacion?: string | null;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  // El GPS del check-in ya no viene en el pedido: vive en `pedido_gps` (PedidoGps), que lee
  // sólo el admin (permisos-B4, mig 555_ola3_t8b_pedido_gps).
  // Canal de origen del pedido. 'cambio' marca una parada de cambio/devolución
  // (pedido especial total=0; mig 089), no una venta.
  canal?: string;
  // Detalle del cambio embebido (recorrido_cambios) cuando canal='cambio'.
  // Lo adjunta la ruta activa del transportista para mostrar qué retirar/entregar.
  cambio?: ParadaCambioDetalle | null;
}

/**
 * El check-in GPS del preventista al confirmar un pedido: una fila de `pedido_gps`
 * (permisos-B4, mig 555_ola3_t8b_pedido_gps). La lee sólo el admin de la sucursal; sin fila,
 * el pedido no tiene check-in (previo a la mig 040, o de un rol que no captura GPS).
 */
export interface PedidoGps {
  pedido_id: string | number;
  gps_status: 'ok' | 'denied' | 'unavailable' | 'timeout' | 'error';
  gps_lat?: number | null;
  gps_lng?: number | null;
  gps_accuracy?: number | null;
}

/** Detalle de una parada de cambio/devolución (recorrido_cambios, mig 089). */
export interface ParadaCambioDetalle {
  producto_devuelto_nombre?: string | null;
  cantidad_devuelta?: number | null;
  producto_entregado_nombre?: string | null;
  cantidad_entregada?: number | null;
  observaciones?: string | null;
  aplicado_at?: string | null;
}

export interface PagoDB {
  id: string;
  cliente_id: string;
  monto: number;
  forma_pago: string;
  notas?: string | null;
  usuario_id?: string;
  created_at?: string;
  /**
   * Fecha contable del pago (YYYY-MM-DD). Es la que define en qué rendición
   * entra, y no siempre coincide con `created_at`: un cobro se puede registrar
   * al día siguiente. La columna existe desde el baseline; el tipo no la
   * declaraba.
   */
  fecha?: string | null;  /**
   * Nota de crédito de venta de la que sale este crédito (mig 276, #833). Solo
   * con `forma_pago = 'nota_credito'`; ese pago se anula anulando la NC.
   */
  nota_credito_id?: string | null;
  /**
   * #1469: el pago llegó a esta boleta desde un crédito (saldo a favor) o desde
   * otra boleta. Lo pone un trigger; nadie lo escribe a mano.
   */
  de_saldo_a_favor?: boolean | null;
  /** Lo cargó un FIFO de la ficha (pago a cuenta, #1329). Con `pedido_id`, es saldo a favor aplicado. */
  a_cuenta?: boolean | null;
  /** Raíz del pago del que salió este pedazo (partir un pago). Con `pedido_id`, es saldo a favor aplicado. */
  pago_origen_id?: string | null;
  /** De qué caja es el cobro (T4): lo pone el server al cobrar y no sigue a la boleta. */
  cobrado_por?: string | null;
  /**
   * #1699: lo que entró de más (+) o de menos (−) respecto de `monto` por el redondeo del cobro en el
   * reparto (sólo efectivo). El saldo del cliente usa `monto`; la caja de quien cobró, monto + redondeo.
   */
  redondeo?: number | null;
}

// =============================================================================
// INPUTS PARA FORMULARIOS
// =============================================================================

export interface ProductoFormInput {
  codigo?: string;
  nombre: string;
  precio: number;
  /**
   * Saldo de stock. En una EDICIÓN es opcional a propósito: `undefined` =
   * "no tocar". La ficha solo lo manda si el admin lo cambió a mano; el resto
   * del tiempo el saldo lo mueven los pedidos y las compras.
   */
  stock?: number;
  /**
   * Stock que la ficha vio al abrirse. Viaja junto a `stock` en las ediciones
   * y hace de compare-and-swap: si el saldo cambió en el medio, el update no
   * matchea ninguna fila y se aborta en vez de pisar lo que pasó mientras tanto.
   */
  stock_esperado?: number;
  /** `null` = sin cargar (usa 10); 0 = sin alerta. */
  stock_minimo?: number | null;
  categoria?: string;
  /** Subrubro (mig 270). null / '' = sin subrubro. Debe ser hijo del rubro elegido. */
  subcategoria_id?: string | null;
  /** FK a `marcas` (mig 158). null / '' = sin marca. */
  marca_id?: string | null;
  /** Mínimo de venta del producto (mig 147). null lo quita. */
  cantidad_minima_venta?: number | null;
  /** Se vende de a N (#1774). null = de a 1. */
  venta_de_a?: number | null;
  /** «Se compra en…» (mig 591, #1775). null las tres = 1:1. */
  compra_unidades_factura?: number | null;
  compra_unidades_stock?: number | null;
  compra_etiqueta?: string | null;
  proveedor_id?: string | null;
  costo_sin_iva?: number | string;
  costo_con_iva?: number | string;
  /** Lo deriva la base del encuadre (mig 277); mandarlo no lo fija. */
  impuestos_internos?: number | string;
  /** Encuadre de impuestos internos (mig 277). null / '' = sin definir. */
  ii_encuadre_id?: string | null;
  precio_sin_iva?: number | string;
  porcentaje_iva?: number;
  /**
   * Condición de IVA (mig 177). Va SIEMPRE junto a `porcentaje_iva`: la BD
   * tiene un CHECK cruzado y mandar uno solo la haría fallar.
   */
  condicion_iva?: CondicionIva;
  /** Costo real canónico calculado en el modal (mig 111) */
  costo_real?: number | null;
  /** Costo promedio ponderado; solo se envía si el admin lo corrige a mano (mig 127) */
  costo_promedio?: number | null;
  unidades_de_venta_por_fardo?: number | null;
  etiqueta_bulto?: string | null;
  /** Unidades sueltas por unidad de stock (mig XXX, #950). null = limpiar, undefined = no tocar. */
  unidades_por_bulto?: number | null;
  /** Baja lógica (sólo admin). false = deja de ofrecerse, conserva el historial. */
  activo?: boolean;
}

// =============================================================================
// FILTROS
// =============================================================================

export interface FiltrosPedidosState {
  fechaDesde: string | null;
  fechaHasta: string | null;
  estado: string;
  estadoPago: string;
  transportistaId: string;
  usuarioId?: string;
  busqueda: string;
  conSalvedad: 'todos' | 'con_salvedad' | 'sin_salvedad';
  verCancelados?: boolean;
  fechaEntregaProgramada?: string | null;
  /** Un solo pedido, por número (`/pedidos?pedido=<id>`): los demás filtros no cuentan. */
  pedidoId?: string;
}

// =============================================================================
// RETURN TYPES DE HOOKS
// =============================================================================

export interface UseProductosReturn {
  productos: ProductoDB[];
  loading: boolean;
  refetch: () => Promise<void>;
}

// PedidoOffline / UseOfflineSyncReturn viven en `hooks/useOfflineSync.ts`, que
// es la implementacion real. Habia acá una copia stale con OTRA forma
// (`{ id, data, timestamp }`) que no coincidia con nada: quien la importara
// desde `../../types` tipaba contra una cola que no existe.
export type { PedidoOffline, UseOfflineSyncReturn } from '../hooks/useOfflineSync'

// =============================================================================
// DASHBOARD TYPES
// =============================================================================

export interface ProductoVendido {
  id: string;
  nombre: string;
  cantidad: number;
}

export interface ClienteActivo {
  id: string;
  nombre: string;
  total: number;
  pedidos: number;
}

export interface VentaPorDia {
  dia: string;
  ventas: number;
  pedidos: number;
}

// Buckets de estado del dashboard. 'en_preparacion' (hoy sin uso en la BD)
// se agrupa dentro de `pendiente` (pre-reparto).
export interface PedidosPorEstado {
  pendiente: number;
  asignado: number;
  entregado: number;
}

export interface DashboardMetricasExtended {
  /** $ de pedidos ENTREGADOS del período (convención: venta = entregado). */
  ventasPeriodo: number;
  /** $ de pedidos pendiente, en preparación y asignado del período (aún no entregados); sin canje ni vale blanco; sin envío. */
  ventasEnCurso: number;
  /** Pedidos no cancelados del período (actividad total). */
  pedidosPeriodo: number;
  /** Base del ticket promedio. */
  pedidosEntregados: number;
  pedidosEnCurso: number;
  /** Ventana anterior de igual duración; null si historico o rango sin desde. */
  ventasPeriodoAnterior?: number | null;
  pedidosPeriodoAnterior?: number | null;
  productosMasVendidos: ProductoVendido[];
  clientesMasActivos: ClienteActivo[];
  pedidosPorEstado: PedidosPorEstado;
  /** Rechazos totales del período: cancelados por motivo no administrativo (#1197). */
  pedidosRechazados: number;
  /** De los pedidos tomados en el período (fecha del pedido), los que se entregaron: sólo para la tasa de entrega. */
  tomadosEntregados: number;
  /** Siempre los últimos 7 días calendario, independiente del período. */
  ventasPorDia: VentaPorDia[];
}

/**
 * Venta por vendedor, definición canónica (mig 241): pedidos `entregado`, de
 * cualquier canal de venta, por el día de venta (la entrega, #1891). Ya no trae contadores de
 * pipeline —pendientes/asignados/entregados—: con el universo acotado a
 * entregados valían 0, 0 y "todos".
 */
export interface ReportePreventista {
  /** `null` en la fila "(sin vendedor)": los pedidos sin `usuario_id` (#1297). */
  id: string | null;
  nombre: string;
  email: string;
  totalVentas: number;
  cantidadPedidos: number;
  /** La plata que entró (#1747); con `totalRedondeo`, lo cancelado con plata es `totalPagado - totalRedondeo`. */
  totalPagado: number;
  totalPendiente: number;
  /** #1747: Σ pagos.redondeo (+ entró de más, − de menos). Opcional: una respuesta anterior no lo manda y vale 0. */
  totalRedondeo?: number;
  /** #1727: la venta a empleados (neta de sus notas), DENTRO de `totalVentas`. */
  ventasEmpleados?: number;
  /** #1727: las boletas a empleados, DENTRO de `cantidadPedidos`. */
  pedidosEmpleados?: number;
}

export type FiltroPeriodo = 'hoy' | 'semana' | 'mes' | 'anio' | 'personalizado' | 'historico';

// =============================================================================
// BACKUP TYPES
// =============================================================================

export interface BackupData {
  fecha: string;
  tipo: string;
  clientes?: ClienteDB[];
  productos?: ProductoDB[];
  pedidos?: PedidoDB[];
}

export interface FiltrosExportacion {
  estado?: string;
  estadoPago?: string;
  transportistaId?: string;
  fechaDesde?: string;
  fechaHasta?: string;
  busqueda?: string;
}

export interface UseBackupReturnExtended {
  exportando: boolean;
  exportarDatos: (tipo?: string) => Promise<BackupData>;
  descargarJSON: (tipo?: string) => Promise<void>;
  exportarPedidosExcel: (
    pedidos: PedidoDB[],
    filtrosActivos?: FiltrosExportacion,
    transportistas?: PerfilDB[]
  ) => Promise<void>;
}

// =============================================================================
// PAGOS TYPES
// =============================================================================

export interface PagoDBWithUsuario extends PagoDB {
  usuario?: {
    id: string;
    nombre: string;
  } | null;
  referencia?: string | null;
  pedido_id?: string | null;
}

export interface PagoFormInput {
  clienteId: string;
  pedidoId?: string | null;
  monto: number | string;
  formaPago?: string;
  referencia?: string | null;
  notas?: string | null;
  /** Ya no se manda: el server cobra a nombre de la sesión (#1246). */
  usuarioId?: string | null;
  /** Fecha contable del pago (YYYY-MM-DD). Si se omite, hoy en Argentina. */
  fecha?: string | null;
  /**
   * UUID de idempotencia (mig 167). Si se manda, un reintento del mismo pago
   * devuelve el cobro original de `registrar_pagos_pedido` en vez de
   * duplicarlo. Generarlo con `useRequestIdEstable`.
   */
  clientRequestId?: string | null;
  /**
   * De qué caja (rendición) es el cobro (T4, #1710). Sin él, de quien lo carga; el admin elige a
   * cualquiera, y el encargado sólo al chofer de la boleta. `null` es «yo».
   */
  cobradoPor?: string | null;
}

export interface ResumenCuenta {
  saldo_actual: number;
  limite_credito: number;
  credito_disponible: number;
  total_pedidos: number;
  total_compras: number;
  total_pagos: number;
  pedidos_pendientes_pago: number;
  ultimo_pedido: string | null;
  ultimo_pago: string | null;
}

export interface RegistrarPagoBatchInput {
  clienteId: string;
  pedidoId: string;
  fecha: string; // YYYY-MM-DD
  observaciones?: string | null;
  pagos: Array<{ formaPago: string; monto: number }>;
  usuarioId?: string | null;
  /**
   * UUIDs de idempotencia por línea de `pagos`, alineados por posición (mig 167).
   * El cobro es una sola llamada a `registrar_pagos_pedido`: va con el primero.
   */
  clientRequestIds?: string[];
  /**
   * De qué caja (rendición) es el cobro (T4, #1710). Sin él, de quien lo carga; el admin elige a
   * cualquiera, y el encargado sólo al chofer de la boleta. `null` es «yo».
   */
  cobradoPor?: string | null;
}

export interface PagoFifoAplicacion {
  pago_id: number;
  pedido_id: number | null;
  pedido_fecha?: string;
  /** Forma de pago de esta aplicación (presente en pagos combinados). */
  forma_pago?: string;
  monto: number;
  saldo_a_favor?: boolean;
}

export interface RegistrarPagoFifoInput {
  clienteId: string;
  monto: number;
  formaPago: string;
  fecha?: string;
  referencia?: string;
  notas?: string;
  /** UUID de idempotencia (mig 167). Ver `useRequestIdEstable`. */
  clientRequestId?: string;
  /**
   * De qué caja (rendición) es el cobro (T4, #1710). Sin él, de quien lo carga; el admin elige a
   * cualquiera, y el encargado sólo al chofer de la boleta. `null` es «yo».
   */
  cobradoPor?: string | null;
}

export interface RegistrarPagoFifoResult {
  pagoIds: number[];
  sobrante: number;
  montoTotal: number;
  aplicaciones: PagoFifoAplicacion[];
  /**
   * Saldo a favor que el cliente ya tenía y se consumió contra sus boletas antes
   * de imputar esta plata (mig 165). No sale de este pago: explica por qué se
   * cancelaron más boletas de las que cubre `montoTotal`.
   */
  creditoAplicado: number;
  /**
   * true si el servidor reconoció el `clientRequestId` y devolvió el resultado
   * de un intento anterior (mig 167). No se registró nada nuevo: el pago ya
   * estaba. Sirve para avisarle al usuario que su primer intento sí entró.
   */
  idempotentReplay?: boolean;
}

/**
 * Pago combinado (varias formas de pago) imputado por FIFO en una sola
 * transacción server-side. Cada forma se aplica a los pedidos más antiguos
 * con saldo pendiente; el sobrante por forma queda como saldo a favor.
 */
export interface RegistrarPagoCombinadoFifoInput {
  clienteId: string;
  metodos: Array<{ formaPago: string; monto: number }>;
  fecha?: string;
  referencia?: string;
  notas?: string;
  /** UUID de idempotencia (mig 167). Ver `useRequestIdEstable`. */
  clientRequestId?: string;
  /**
   * De qué caja (rendición) es el cobro (T4, #1710). Sin él, de quien lo carga; el admin elige a
   * cualquiera, y el encargado sólo al chofer de la boleta. `null` es «yo».
   */
  cobradoPor?: string | null;
}

/**
 * Un cobro de boleta como lo devuelve la RPC. `idempotentReplay`: el server ya
 * tenía esa clave y devolvió el cobro de un intento anterior, sin cobrar de nuevo.
 */
export type PagoRegistradoResultado = PagoDBWithUsuario & { idempotentReplay?: boolean };

export interface UsePagosReturnExtended {
  pagos: PagoDBWithUsuario[];
  loading: boolean;
  /** La última carga de los pagos del cliente falló: `pagos` vacío no significa "sin pagos". */
  errorPagos?: boolean;
  /** `null` si no se pudieron cargar (ya se notificó): no es lo mismo que un cliente sin pagos. */
  fetchPagosCliente: (clienteId: string) => Promise<PagoDBWithUsuario[] | null>;
  /** `null` si no se pudieron cargar (ya se notificó): no es lo mismo que una boleta sin pagos. */
  fetchPagosPedido: (pedidoId: string) => Promise<PagoDBWithUsuario[] | null>;
  registrarPago: (pago: PagoFormInput) => Promise<PagoRegistradoResultado>;
  registrarPagosBatch: (input: RegistrarPagoBatchInput) => Promise<{ pagos: PagoDBWithUsuario[]; idempotentReplay: boolean }>;
  registrarPagoFIFO: (input: RegistrarPagoFifoInput) => Promise<RegistrarPagoFifoResult>;
  registrarPagoCombinadoFIFO: (input: RegistrarPagoCombinadoFifoInput) => Promise<RegistrarPagoFifoResult>;
  eliminarPago: (pagoId: string) => Promise<void>;
  /**
   * Quita de la boleta un pago que es saldo a favor aplicado: vuelve a ser crédito suelto del
   * cliente (RPC `desimputar_pago`, sólo admin, mig 479). Idempotente: con el pago ya suelto
   * contesta `yaEstabaSuelto`.
   */
  desimputarPago: (pagoId: string, pedidoId: string) => Promise<{ yaEstabaSuelto: boolean; saldoAFavor: number; adelantoDevuelto?: boolean }>;
  actualizarFormaPagoDePago: (pagoId: string, nuevaFormaPago: string) => Promise<void>;
  obtenerResumenCuenta: (clienteId: string) => Promise<ResumenCuenta | null>;
}

// =============================================================================
// MERMAS TYPES
// =============================================================================

export interface MermaDBExtended {
  id: string;
  producto_id: string;
  cantidad: number;
  motivo: string;
  observaciones?: string | null;
  stock_anterior: number;
  stock_nuevo: number;
  usuario_id?: string | null;
  created_at?: string;
  /**
   * Costo promedio ponderado CONGELADO al momento de la merma (mig 119), lo
   * sella un trigger BEFORE INSERT así que cubre todos los caminos de alta.
   * NULL en las 479 filas anteriores a que existiera.
   */
  costo_unitario?: number | null;
}

/**
 * Lo que viaja a `registrar_merma_manual` (mig 232). NO lleva stockAnterior /
 * stockNuevo: el saldo lo calcula el servidor con el producto lockeado, que es
 * el arreglo de la concurrencia (#518). Tampoco usuarioId: es `auth.uid()`.
 */
export interface MermaFormInputExtended {
  productoId: string;
  cantidad: number;
  motivo: string;
  observaciones?: string | null;
  /** A quién se le carga el costo (sólo admin, gastos 7): viaja en la misma llamada. */
  cargos?: CargoRotura[] | null;
}

export interface MermaRegistroResult {
  success: boolean;
  merma: MermaDBExtended | null;
}

// =============================================================================
// COMPRAS TYPES
// =============================================================================

export interface ProveedorDBExtended {
  id: string;
  nombre: string;
  cuit?: string | null;
  direccion?: string | null;
  latitud?: number | null;
  longitud?: number | null;
  telefono?: string | null;
  email?: string | null;
  contacto?: string | null;
  notas?: string | null;
  activo?: boolean;
  created_at?: string;
}

export interface CompraItemDBExtended {
  id: string;
  compra_id: string;
  producto_id: string;
  producto?: ProductoDB | null;
  cantidad: number;
  costo_unitario: number;
  subtotal?: number;
  bonificacion?: number;
  /** Snapshots fiscales por línea (mig 113); NULL en líneas previas */
  porcentaje_iva?: number | null;
  impuestos_internos?: number | null;
  costo_neto_unitario?: number | null;
  costo_real_unitario?: number | null;
  /** Condición frente al IVA de la línea (mig 177). Default 'gravado' en la BD. */
  condicion_iva?: CondicionIva;
  /** Stock del producto antes y después de esta línea, al registrarla. */
  stock_anterior?: number | null;
  stock_nuevo?: number | null;
  /**
   * El papel (mig 590, #1775): lo que dice la factura, en su unidad, y la razón «unidades_factura
   * de la factura son unidades_stock de stock». NULL las cinco = un renglón 1:1.
   */
  cantidad_factura?: number | null;
  precio_factura?: number | string | null;
  unidades_factura?: number | null;
  unidades_stock?: number | null;
  etiqueta_factura?: string | null;
}

export interface CompraDBExtended {
  id: string;
  proveedor_id?: string | null;
  proveedor?: ProveedorDBExtended | null;
  proveedor_nombre?: string | null;
  usuario_id?: string | null;
  usuario?: { id: string; nombre: string } | null;
  numero_factura?: string | null;
  fecha_compra?: string;
  subtotal?: number;
  iva?: number;
  /** Desglose fiscal de cabecera (mig 113) */
  impuestos_internos?: number;
  percepcion_iva?: number;
  percepcion_iibb?: number;
  no_gravado?: number;
  /** Bonificaciones generales gravadas de la factura, con su signo (mig 195). */
  bonificaciones?: number;
  otros_impuestos?: number;
  total: number;
  forma_pago?: string;
  estado?: 'activa' | 'cancelada';
  notas?: string | null;
  tipo_factura?: 'ZZ' | 'FC';
  /** mig 293. A/B/C/M; NULL con FC = A (legado), siempre NULL en ZZ. */
  letra_comprobante?: 'A' | 'B' | 'C' | 'M' | null;
  items?: CompraItemDBExtended[];
  /**
   * Cargos prorrateados (mig 192). `undefined` significa "no los leí", no "no
   * tiene": quien edite la compra sin ellos le borra el flete en silencio.
   */
  cargos?: CompraCargoDBExtended[];
  /** Impuesto interno declarado por alícuota (mig 194): {tasa: monto}. */
  ii_declarado?: Record<number, number> | null;
  created_at?: string;
}

/** Cómo se pre-llena el vector de pesos de un cargo (`compra_cargos.base_prorrateo`). */
/**
 * 'medida' (mig 278): peso = cantidad / unidades por pallet (o separador, o lugar
 * del flete). Como las otras, sólo precarga: el vector de pesos manda.
 */
export type BaseProrrateoCompra = 'monto' | 'cantidad' | 'unidades' | 'medida';

/**
 * Un cargo de una compra anterior, reusado como plantilla en la siguiente.
 *
 * Viaja SIN monto a propósito: el concepto y las banderas fiscales se repiten
 * factura a factura —el flete y los pallets de Manaos son los mismos todos los
 * meses— y el importe no.
 */
export interface CargoPlantillaCompra {
  concepto: string;
  condicionIva: CondicionIva;
  enFactura: boolean;
  prorrateaAlCosto: boolean;
  afectaBaseII: boolean;
  baseProrrateo: BaseProrrateoCompra;
  /** Concepto del catálogo (mig 278). null en compras anteriores o texto libre. */
  conceptoId?: string | null;
  /** Medida con la que se repartió, si la base es 'medida' (mig 278). */
  medidaId?: string | null;
  /**
   * producto_id → peso.
   *
   * Los repartos se guardan contra `compra_items.id`, que no significa nada en
   * otra compra: el producto es lo único que sobrevive de una factura a la que
   * viene. Una línea de la compra nueva que no matchee ningún producto de la
   * vieja queda en 0, o sea excluida del cargo.
   */
  pesosPorProducto: Record<string, number>;
}

/**
 * Un cargo tal como viaja a las RPCs de compra (mig 194).
 *
 * `pesos` va por ÍNDICE del array de items del MISMO payload, base 0. No por
 * producto y no por el id local del modal: `compra_items.id` todavía no existe
 * cuando el cliente arma esto, así que el índice es lo único que las dos puntas
 * pueden nombrar. La RPC rechaza un índice fuera de rango.
 */
export interface CompraCargoInput {
  concepto: string;
  /** SIN IVA. Negativo = bonificación. */
  monto: number;
  condicionIva: CondicionIva;
  enFactura: boolean;
  prorrateaAlCosto: boolean;
  afectaBaseII: boolean;
  baseProrrateo: BaseProrrateoCompra;
  /** índice de la línea (base 0) → peso. El 0 excluye la línea. */
  pesos: Record<number, number>;
  /**
   * Concepto del catálogo (mig 278). Sólo estadística y plantilla: la RPC guarda
   * NULL si no existe. `undefined` = cliente que no lo conoce.
   */
  conceptoId?: string | null;
  /** Medida de la base 'medida' (mig 278). Ídem. */
  medidaId?: string | null;
  /**
   * "+ Crear 'X'": el concepto se da de alta en el catálogo al guardar, con los
   * valores de este renglón como defaults, ANTES de llamar a la RPC (para que la
   * compra ya guarde su id). Si el alta falla, la compra se guarda igual.
   */
  crearConcepto?: boolean;
  /**
   * mig 281 (#866): el cargo viene con factura de un tercero (el transportista).
   * Sólo se manda en `true`; ausente = sin tercero.
   */
  comprobanteTercero?: boolean;
  /** IVA de esa factura: crédito fiscal, no costo. */
  ivaMonto?: number | null;
  terceroNombre?: string | null;
  terceroComprobante?: string | null;
}

/** Un reparto persistido: contra qué línea pesa un cargo y cuánto. */
export interface CompraCargoRepartoDB {
  compra_item_id: string;
  peso: number;
}

/** Un cargo tal como vuelve de la base, con su vector de pesos. */
export interface CompraCargoDBExtended {
  id: string;
  orden?: number | null;
  concepto: string;
  monto: number;
  condicion_iva?: CondicionIva | null;
  en_factura?: boolean | null;
  prorratea_al_costo?: boolean | null;
  afecta_base_ii?: boolean | null;
  base_prorrateo?: BaseProrrateoCompra | null;
  /** mig 278. Nullable; no viene en filas de antes de la migración. */
  concepto_id?: string | number | null;
  medida_id?: string | number | null;
  /** mig 281 (#866): factura propia de un tercero (flete del transportista). */
  comprobante_tercero?: boolean | null;
  iva_monto?: number | string | null;
  tercero_nombre?: string | null;
  tercero_comprobante?: string | null;
  repartos?: CompraCargoRepartoDB[] | null;
}

/** Los cargos de la última compra no cancelada de un proveedor. */
export interface PlantillaCargosProveedor {
  compraId: string;
  numeroFactura: string | null;
  fechaCompra: string | null;
  cargos: CargoPlantillaCompra[];
}

export interface CompraFormInputExtended {
  /** La clave del formulario (07-4): reintentar con ella devuelve la compra ya guardada. Ver `utils/claveCompra`. */
  clave?: string;
  proveedorId?: string | null;
  proveedorNombre?: string | null;
  numeroFactura?: string | null;
  fechaCompra?: string;
  subtotal?: number;
  iva?: number;
  /** Desglose fiscal de cabecera (mig 113/114). Percepciones y no gravado NO integran costo. */
  impuestosInternos?: number;
  percepcionIva?: number;
  percepcionIibb?: number;
  noGravado?: number;
  /**
   * Σ de los cargos GRAVADOS que vienen en la factura, con su signo (mig 195).
   * Negativo = bonificación general. Sin esta columna la cabecera no tiene dónde
   * restar una bonificación que no es un renglón de producto.
   */
  bonificaciones?: number;
  otrosImpuestos?: number;
  total?: number;
  formaPago?: string;
  notas?: string | null;
  usuarioId?: string | null;
  tipoFactura?: 'ZZ' | 'FC';
  /** mig 293. Sólo con FC; null/ausente = A. */
  letraComprobante?: 'A' | 'B' | 'C' | 'M' | null;
  items: Array<{
    productoId: string;
    cantidad: number;
    costoUnitario?: number;
    subtotal?: number;
    bonificacion?: number;
    porcentajeIva?: number;
    condicionIva?: CondicionIva;
    impuestosInternos?: number;
    /** #1775: la unidad de la factura y el papel (ver `CompraItemForm`). Ausente = 1:1. */
    razon?: RazonCompra | null;
    cantidadFactura?: number;
    precioFactura?: number;
    /**
     * Vencimientos de la línea (migs 223/224). NO viajan en `p_items`: se
     * mandan aparte con `sincronizar_lotes_compra` una vez que la compra existe.
     */
    vencimientos?: Array<{ fecha: string; cantidad: number }>;
  }>;
  /** Cargos de la factura (mig 194). Los pesos van por índice de `items`. */
  cargos?: CompraCargoInput[];
  /**
   * Impuesto interno declarado por alícuota: {tasa: monto}. Alimenta el factor
   * de ajuste del motor; sin esto el factor se calcula en la vista previa del
   * navegador y se tira a la basura al guardar.
   */
  iiDeclarado?: Record<number, number>;
  /**
   * Unidades por medida que van a la ficha de cada producto (mig 278). NO viajan
   * en la compra: las manda `guardar_producto_medidas` DESPUÉS de registrarla,
   * como los vencimientos. Si fallan, la compra queda igual.
   */
  medidasFicha?: Array<{ productoId: string; medidaId: string; unidadesPor: number }>;
  /**
   * Escáner (mig 292): qué producto es cada línea escaneada de la factura, para
   * que la próxima del mismo proveedor la reconozca sola. NO viaja en la compra:
   * lo manda `registrar_equivalencias_proveedor` DESPUÉS, sin bloquearla.
   */
  equivalenciasEscaneo?: Array<{
    producto_id: string;
    codigo_proveedor: string | null;
    descripcion: string;
    /** La razón (mig 590, #1775), sólo si se confirmó o se pidió recordar. */
    unidades_factura?: number | null;
    unidades_stock?: number | null;
    etiqueta?: string | null;
  }>;
}

export interface ProveedorFormInputExtended {
  nombre: string;
  cuit?: string | null;
  direccion?: string | null;
  latitud?: number | null;
  longitud?: number | null;
  telefono?: string | null;
  email?: string | null;
  contacto?: string | null;
  notas?: string | null;
  activo?: boolean;
}

export interface ResumenComprasPorProveedor {
  total: number;
  compras: number;
  unidades: number;
}

export interface ResumenCompras {
  totalMonto: number;
  totalCompras: number;
  totalUnidades: number;
  porProveedor: Record<string, ResumenComprasPorProveedor>;
}

/**
 * Lo que devuelve `registrar_compra_completa`, avisos incluidos.
 *
 * Los dos warnings son BLANDOS: la compra quedó registrada igual. La RPC no
 * puede decidir cuál de los dos números que el usuario tipeó está bien, así que
 * los deja como llegaron y avisa. Si el cliente los tira, el aviso no existe.
 */
export interface RegistrarCompraResult {
  success: boolean;
  compraId: string;
  /** La compra ya había entrado con un intento anterior de la misma clave: no se cargó de nuevo. */
  replay?: boolean;
  /** El total calculado no coincide con el informado (umbral: 1 peso). */
  warningDescuadre?: string | null;
  /** La apertura del impuesto interno por alícuota no cuadra con el total, o declara una tasa que ninguna línea usa. */
  warningIiDeclarado?: string | null;
  /**
   * Los vencimientos no se pudieron guardar (migs 223/224). La compra SÍ quedó
   * registrada: el lote va por una segunda llamada, y que falle deja los
   * vencimientos sin cargar — el mismo estado que si el usuario los hubiera
   * dejado en blanco, que es un estado soportado. Se avisa, no se rompe.
   */
  warningLotes?: string | null;
  /** El alta de un concepto nuevo en el catálogo falló (mig 278). La compra se guardó sin su id. */
  warningConceptos?: string | null;
  /** Las medidas no se pudieron guardar en la ficha (mig 278). La compra se guardó igual. */
  warningMedidas?: string | null;
  /** Las equivalencias del escáner no se pudieron guardar (mig 292). La compra se guardó igual. */
  warningEquivalencias?: string | null;
  /**
   * Productos cuyo costo de REPOSICIÓN no se tocó porque esta factura no es la
   * última de ese producto (mig 236). El stock y el promedio suman igual: lo
   * que no se pisa es `costo_real` / `costo_sin_iva` / `costo_con_iva`, que es
   * de dónde salen los precios de venta. Pasa al cargar una factura
   * traspapelada con su fecha real.
   */
  warningCostoReposicion?: WarningCostoReposicion[];
}

/** Una línea de {@link RegistrarCompraResult.warningCostoReposicion} (mig 236). */
export interface WarningCostoReposicion {
  producto_id: number;
  fecha_compra: string;
  /** La fecha de la compra más nueva de ese producto, que es la que manda. */
  fecha_ultima_compra: string;
}

// =============================================================================
// NOTAS DE CREDITO TYPES
// =============================================================================

export interface NotaCreditoItemDB {
  id: string;
  nota_credito_id: string;
  producto_id: string;
  producto?: ProductoDB | null;
  cantidad: number;
  costo_unitario: number;
  subtotal: number;
  stock_anterior: number;
  stock_nuevo: number;
  /** mig 590 (#1775, D4): de qué renglón de la compra sale (NULL = nota por producto, en unidades de stock). */
  compra_item_id?: number | string | null;
  /** mig 590: la cantidad en la medida de la factura (NULL = en unidades de stock). */
  cantidad_factura?: number | null;
  unidades_factura?: number | null;
  unidades_stock?: number | null;
  created_at?: string;
}

export interface NotaCreditoDB {
  id: string;
  compra_id: string;
  numero_nota?: string | null;
  fecha: string;
  subtotal: number;
  iva: number;
  total: number;
  motivo?: string | null;
  usuario_id?: string | null;
  usuario?: { id: string; nombre: string } | null;
  items?: NotaCreditoItemDB[];
  created_at?: string;
  /** II que acredita la nota (mig 280). Opcional por respuestas viejas. */
  impuestos_internos?: number | null;
  /** 'ajuste' = sin mercadería (mig 280). Lo deriva la base de los items. */
  tipo?: 'devolucion' | 'ajuste' | null;
  /**
   * mig 523: la nota se anuló (`anular_nota_credito_compra`). Queda en el
   * historial pero no cuenta para nada (`esNotaVigente`).
   */
  anulada?: boolean | null;
  anulada_at?: string | null;
  /** id de perfiles, SIN clave foránea (mig 524): no se embebe. */
  anulada_por?: string | null;
  /** Nombre de quien la anuló, resuelto aparte por `fetchNotasCreditoByCompra`. */
  anulada_por_nombre?: string | null;
  motivo_anulacion?: string | null;
}

export interface NotaCreditoFormInput {
  compraId: string;
  numeroNota?: string | null;
  motivo?: string | null;
  subtotal: number;
  iva: number;
  total: number;
  /**
   * II de la nota (mig 280). Devolución: la vista previa (la base lo
   * recalcula). Ajuste sin mercadería: lo que declara quien la carga.
   */
  impuestosInternos?: number;
  /** La del papel del proveedor (AAAA-MM-DD): el mes en el que resta. Sin ella, hoy. */
  fecha?: string;
  usuarioId?: string | null;
  /** Vacío = ajuste sin mercadería (descuento, precio, II). */
  items: Array<{
    productoId: string;
    cantidad: number;
    costoUnitario: number;
    subtotal: number;
    /** #1775 (D4): de qué renglón de la compra sale; sólo en un renglón en la medida de la factura. */
    compraItemId?: string;
    /** #1775 (D4): la cantidad en la medida de la factura; `cantidad` es su conversión a stock. */
    cantidadFactura?: number;
  }>;
}

// =============================================================================
// NOTAS DE CRÉDITO DE VENTA (#833, mig 276)
// =============================================================================

/** Motivo de una nota de crédito de venta. Espejo del CHECK de la tabla. */
/** Los de `nc_venta_motivos()` (B16 v3); espejo en `utils/notaCreditoVenta.ts`. */
export type MotivoNotaCreditoVenta =
  | 'cliente_rechaza'
  | 'error_pedido'
  | 'error_entrega'
  | 'producto_vencido'
  | 'producto_danado'
  | 'descuento_comercial'
  | 'otro';

export interface NotaCreditoVentaItemDB {
  id: string;
  nota_credito_id: string;
  /** NULL si una edición posterior del pedido recreó el renglón. */
  pedido_item_id: string | null;
  producto_id: string;
  producto?: { id: string; nombre: string } | null;
  /** 0 = renglón por monto (un descuento comercial sin unidades, B22): la plata es `subtotal`. */
  cantidad: number;
  precio_unitario: number;
  subtotal: number;
  /**
   * B22: lo que la nota hizo con la mercadería del renglón (a qué lote volvió, qué huella
   * perdió la línea) y su merma. NULL si no movió nada. Opcionales: un server anterior no los tiene.
   */
  lotes_devueltos?: unknown[] | null;
  merma_id?: string | null;
}

/**
 * Documento aparte (no modifica el pedido; según el motivo mueve mercadería, B22). El crédito es un pago
 * sin pedido con forma `nota_credito` que la apunta por `pagos.nota_credito_id`.
 */
export interface NotaCreditoVentaDB {
  id: string;
  sucursal_id: string;
  cliente_id: string;
  pedido_id: string;
  /**
   * Día argentino (YYYY-MM-DD) de imputación: el de su boleta (B16). Es el que
   * cuenta para los reportes y la posición fiscal; cuándo se emitió es `created_at`.
   */
  fecha: string;
  motivo: MotivoNotaCreditoVenta;
  /**
   * B16 v3: si resta de la comisión de su boleta (lo decide el server al crearla y
   * al anularla). Opcional: un server anterior no la tiene.
   */
  resta_comision?: boolean;
  observaciones?: string | null;
  total: number;
  usuario_id?: string | null;
  created_at?: string;
  anulada: boolean;
  anulada_por?: string | null;
  anulada_at?: string | null;
  motivo_anulacion?: string | null;
  items?: NotaCreditoVentaItemDB[];
}

// =============================================================================
// SUCURSALES Y TRANSFERENCIAS TYPES
// =============================================================================

export interface SucursalDB {
  id: string;
  nombre: string;
  direccion?: string | null;
  activa?: boolean;
  created_at?: string;
}

export interface UsuarioSucursalDB {
  // BIGSERIAL in DB — PostgREST returns this as a JS number, not string. (H12)
  id: number;
  usuario_id: string;
  sucursal_id: number;
  // Sin `rol`: desde la 486 (#1519) el rol es perfiles.rol en toda sucursal.
  es_default: boolean;
  created_at?: string;
  sucursal?: SucursalDB | null;
}

/**
 * Audit log de sustituciones de regalos (mig 058). Una fila por cambio
 * de producto/cantidad sobre un item bonificacion.
 */
export interface PedidoItemSustitucionDB {
  id: string;
  pedido_id: string;
  pedido_item_id: string;
  promocion_id: string | null;
  producto_original_id: string;
  producto_sustituto_id: string;
  /** NUMERIC en DB; soporta fraccion */
  cantidad_original: number;
  cantidad_sustituta: number;
  regalo_mueve_stock_snapshot: boolean | null;
  /** Contenedor que el admin eligio para el sustituto (modo B). Mig 059. */
  ajuste_producto_id_nuevo: string | null;
  motivo: string;
  autorizado_por: string;
  sucursal_id: number;
  created_at: string;
  /** Agrupa las filas de un reparto en varios sabores (mig 275, #831). NULL = sustitucion simple. */
  reparto_id?: string | null;
  /** La linea a la que pertenece: su `pedido_items.regalo_cadena_id` (#1057). */
  cadena_id?: string | null;
  /** Solo filas de reparto: el producto que describe el texto de la linea repartida (#1057). */
  producto_raiz_id?: string | null;
}

/** Input para la RPC sustituir_regalo_pedido */
export interface SustituirRegaloInput {
  pedidoItemId: string;
  productoNuevoId: string;
  cantidadNueva: number;  // puede ser fraccion
  motivo: string;
  /** Contenedor del producto sustituto (modo B). Default: el ajuste_producto_id
   *  de la promo original. Si NULL/undefined: el sustituto no acumula bloque. */
  ajusteProductoIdNuevo?: string | null;
  clientRequestId?: string;
}

/**
 * Acumulador por (promo, producto regalado, sucursal). Una promo modo B
 * puede tener varios acumuladores cuando admin sustituye regalos. Mig 059.
 *
 * NO tiene el factor: `unidades_por_bloque` y `stock_por_bloque` salen siempre
 * de `promociones` en vivo (issue #535). `ajuste_producto_id` sí es dato por
 * fila — es el contenedor que eligió el admin para ESE sabor sustituido.
 */
export interface PromoAcumuladorDB {
  id: string;
  promocion_id: string;
  producto_regalo_id: string;
  ajuste_producto_id: string | null;
  usos_pendientes: number;
  sucursal_id: number;
  created_at: string;
  updated_at: string;
}

/** Una fila de `previsualizar_cambio_factor`: qué le pasaría a una barra. */
export interface PreviewCambioFactorDB {
  barra: 'default' | 'sustituto';
  producto_regalo_id: string | null;
  producto_regalo: string | null;
  contenedor_id: string | null;
  contenedor: string | null;
  resto_actual: number;
  bloques_a_cerrar: number;
  unidades_de_stock: number;
  resto_final: number;
}

export interface SustituirRegaloResult {
  sustitucionId: string;
  modo: 'A' | 'B';
  idempotentReplay?: boolean;
  /** `pedidos.updated_at` antes y después (#1376). No viene en un replay. */
  version?: CambioDeVersion;
}

/** Input para la RPC dividir_regalo_pedido (mig 275, #831). */
export interface DividirRegaloInput {
  pedidoItemId: string;
  /** Al menos dos partes; la suma tiene que ser la cantidad de la linea, en su misma unidad. */
  partes: Array<{ productoId: string; cantidad: number }>;
  motivo: string;
  clientRequestId?: string;
}

export interface DividirRegaloResult {
  sustitucionId: string;
  repartoId: string;
  modo: 'A' | 'B';
  idempotentReplay?: boolean;
  /** `pedidos.updated_at` antes y después (#1376). No viene en un replay. */
  version?: CambioDeVersion;
}

// =============================================================================
// RECORRIDOS TYPES
// =============================================================================

export interface TransportistaBasic {
  id: string;
  nombre: string;
}

/** Parada de un recorrido (fila de recorrido_pedidos con el pedido embebido) */
export interface RecorridoParada {
  pedido_id?: string;
  orden_entrega?: number;
  estado_entrega?: string;
  hora_entrega?: string | null;
  pedido?: PedidoDB;
}

export interface RecorridoDBExtended {
  id: string;
  transportista_id: string;
  transportista?: TransportistaBasic | null;
  fecha: string;
  /** Paradas del recorrido, mapeadas desde recorrido_pedidos por useRecorridos */
  pedidos?: RecorridoParada[];
  /** Encoded polylines (ruta real sobre calles) guardadas al aplicar el orden */
  polylines?: string[] | null;
  pedidos_json?: Array<{ pedido_id: string; orden_entrega: number }>;
  estado?: string;
  total_pedidos?: number;
  pedidos_entregados?: number;
  total_facturado?: number;
  total_cobrado?: number;
  distancia_total?: number;
  duracion_total?: number;
  completed_at?: string | null;
  created_at?: string;
}

export interface PedidoOrdenado {
  pedido_id?: string;
  id?: string;
  orden?: number;
}

export interface EstadisticaTransportista {
  transportista: TransportistaBasic | null;
  recorridos: number;
  pedidosTotales: number;
  pedidosEntregados: number;
  totalFacturado: number;
  totalCobrado: number;
  /** #1769: `pagos.redondeo` de lo cobrado; la plata que entró es `totalCobrado + totalRedondeo`. */
  totalRedondeo?: number;
  distanciaTotal: number;
}

export interface EstadisticasRecorridos {
  total: number;
  porTransportista: EstadisticaTransportista[];
}

export interface UseRecorridosReturnExtended {
  recorridos: RecorridoDBExtended[];
  recorridoActual: { id: string } | null;
  loading: boolean;
  /** La última carga (lista o estadísticas) falló: la lista vacía no significa «sin recorridos». */
  error: boolean;
  fetchRecorridosHoy: () => Promise<RecorridoDBExtended[]>;
  fetchRecorridosPorFecha: (fecha: string) => Promise<RecorridoDBExtended[]>;
  getEstadisticasRecorridos: (fechaDesde: string, fechaHasta: string) => Promise<EstadisticasRecorridos>;
}

// =============================================================================
// FICHA CLIENTE TYPES
// =============================================================================

export interface PedidoClienteWithItems extends PedidoDB {
  items?: Array<PedidoItemDB & { producto?: ProductoDB }>;
}

export interface ProductoFavorito {
  nombre: string;
  cantidad: number;
  veces: number;
}

export interface EstadisticasCliente {
  totalPedidos: number;
  totalCompras: number;
  pedidosPagados: number;
  /** Plata cobrada: sin notas de crédito ni adelantos de sueldo (frv-B3). */
  montoPagado: number;
  /** Notas de crédito aplicadas a boletas, aparte del cobrado (frv-B3). */
  notaCreditoAplicada?: number;
  /** Adelantos de sueldo, aparte del cobrado (frv-B3). */
  adelantoSueldo?: number;
  /** De lo cobrado, lo que llegó a boletas desde saldo a favor: informativo, ya está en montoPagado (frv-B3). */
  saldoAFavorAplicado?: number;
  pedidosPendientes: number;
  montoPendiente: number;
  ticketPromedio: number;
  frecuenciaCompra: number;
  diasDesdeUltimoPedido: number | null;
  productosFavoritos: ProductoFavorito[];
  /** Vales blancos (VB) entregados: consumo interno a costo, fuera de la venta (N11). */
  consumoInterno?: { monto: number; cantidad: number };
}

export interface UseFichaClienteReturn {
  pedidosCliente: PedidoClienteWithItems[];
  estadisticas: EstadisticasCliente | null;
  loading: boolean;
  /** El último fetch falló: `estadisticas` y `pedidosCliente` no son "cero", son desconocidos. */
  error: boolean;
  /** Cantidad real de pedidos del cliente; `pedidosCliente` trae sólo los últimos 50. */
  pedidosTotales: number;
  refetch: () => Promise<void>;
}

// =============================================================================
// REPORTES FINANCIEROS TYPES
// =============================================================================

export interface AgingDeuda {
  corriente: number;
  vencido30: number;
  vencido60: number;
  vencido90: number;
}

export interface ReporteCuentaPorCobrar {
  /** `zona` es el nombre de `zonas` que arma la RPC, no una columna de clientes. */
  cliente: ClienteDB & { zona?: string | null };
  totalDeuda: number;
  /** Incluye el crédito a favor sin imputar que la RPC le aplica al saldo (FIFO). */
  totalPagado: number;
  /** COB-4: saldo a favor del cliente que la RPC ya descontó del saldo y del aging. Opcional por compat con respuestas viejas. */
  creditoAplicado?: number;
  /** #1769: `pagos.redondeo` de las boletas con saldo; la plata que entró es `totalPagado + totalRedondeo`. */
  totalRedondeo?: number;
  saldoPendiente: number;
  limiteCredito: number;
  creditoDisponible: number;
  aging: AgingDeuda;
  pedidosPendientes: number;
}

export interface ProductoRentabilidad {
  /** `null` en la fila "(producto borrado)": las líneas cuyo producto se borró,
   *  que siguen siendo venta (mig 410, #1262). */
  id: string | null;
  nombre: string;
  codigo?: string | null;
  /** Sin regalos, como `unidades` de reporte_gerencial (#1363). */
  cantidadVendida: number;
  /** El regalo de este producto, en bloques: las partes de un fraccionado ya
   *  divididas por su factor (#1363). Opcional por compat. */
  cantidadRegalada?: number;
  ingresos: number;
  costos: number;
  margen: number;
  margenPorcentaje: number;
  /** Alguna línea sin costo (`costo_valuacion` NULL): su costo cuenta 0 y el
   *  margen está sobreestimado (mig 410). Opcional por compat. */
  sinCosto?: boolean;
  /** Margen del producto partido (#1193). Opcionales por compat con respuestas viejas. */
  fueraDeCombo?: MargenCombo;
  dentroDeCombo?: MargenCombo;
}

export interface MargenCombo {
  cantidad: number;
  ingresos: number;
  costos: number;
  margen: number;
}

export interface TotalesRentabilidad {
  ingresosTotales: number;
  costosTotales: number;
  margenTotal: number;
  cantidadPedidos: number;
  margenPorcentaje: number;
  ventasBrutas: number;
  ivaDiscriminado: number;
  impuestosInternos: number;
  ventasNetas: number;
  /** Ingresos de las líneas sin costo, que entran al margen a costo 0 (mig 410). */
  ingresosSinCosto?: number;
  /** Σ cantidadVendida: cierra contra `kpis.unidades` del gerencial (#1363). */
  unidadesVendidas?: number;
  /** Σ de los regalos en bloques (#1363). */
  unidadesRegaladas?: number;
}

export interface ReporteRentabilidad {
  productos: ProductoRentabilidad[];
  totales: TotalesRentabilidad;
}

// Las ventas por cliente y por zona ya no se agregan en el navegador: salen del
// RPC `reporte_ventas_por_cliente` (mig 197). Sus tipos viven en
// `hooks/queries/useVentasPorClienteQuery.ts`.

export interface UseReportesFinancierosReturn {
  loading: boolean;
  /** La última carga de Cuentas por Cobrar falló (REP-A, #1544): no es «sin datos». */
  errorCuentas: boolean;
  /** La última carga de Rentabilidad falló (REP-A, #1544): no son $0. */
  errorRentabilidad: boolean;
  generarReporteCuentasPorCobrar: () => Promise<ReporteCuentaPorCobrar[]>;
  generarReporteRentabilidad: (fechaDesde?: string | null, fechaHasta?: string | null, combos?: 'incluir' | 'excluir' | 'solo') => Promise<ReporteRentabilidad>;
}

// =============================================================================
// RENDICIONES TYPES (auto-calculadas + control diario)
// =============================================================================

/**
 * Resumen diario auto-calculado por (fecha_entrega, transportista).
 * Retornado por la RPC `obtener_resumen_rendiciones`. No se persiste: se
 * calcula sobre pedidos entregados.
 */
export type EstadoRendicion = 'pendiente' | 'confirmada' | 'disconformidad' | 'resuelta';

/** #1736: una reapertura de la rendición («Reabrir control»), como la devuelve obtener_resumen_rendiciones. */
/** #1699 (P1): los cobros con redondeo de una rendición, con su total (`obtener_resumen_rendiciones`). */
export interface RedondeosRendicion {
  /** + de más, − de menos. */
  total: number;
  cobros: Array<{ pago_id: string; pedido_id: string | null; cliente_id: string | null; cliente: string | null; redondeo: number }>;
}

export interface ReaperturaRendicion {
  reabierta_at: string;
  motivo: string;
  estado_anterior: string;
  efectivo_contado: number | null;
  disconformidad_observaciones: string | null;
  disconformidad_at: string | null;
}

/** Lo último que se contó de una caja sin cerrar, y lo primero (`conteos_de_caja`). */
export interface ConteoDeCaja {
  contado: number;
  contado_primero: number;
}

/** Lo que contesta `contar_caja`: recién ahí se sabe cuánto tenía que haber. */
export interface ConteoGuardado extends ConteoDeCaja {
  a_entregar: number;
}

export interface ResumenRendicionDiaria {
  fecha: string;
  transportista_id: string;
  transportista_nombre: string;
  total_efectivo: number;
  total_transferencia: number;
  total_cheque: number;
  total_cuenta_corriente: number;
  total_tarjeta: number;
  total_otros: number;
  /**
   * Adelantos de sueldo del día (mig 273, #832). INFORMATIVO: no está en
   * `total_general` ni en ningún bucket, no es plata que rinda el transportista.
   */
  total_adelanto_sueldo: number;
  /** Total cobrado ese día (suma de pagos, sin adelantos de sueldo) */
  total_general: number;
  /** Cobros vinculados a un pedido entregado en la misma fecha del pago. */
  total_entregas: number;
  /** Cobros de cuenta corriente: pago sin pedido, FIFO sobre pedidos viejos
   *  o pago a pedido no entregado en la fecha. */
  total_ctascte: number;
  /** Cantidad de pedidos entregados ese día */
  cantidad_pedidos: number;
  /** Total facturado entregado ese día (para comparar contra cobrado) */
  total_entregado: number;
  /** Gastos pagados con la plata de esta rendición (`gastos.monto_total`, sin anulados). */
  total_gastos: number;
  cantidad_gastos: number;
  /** Pagos al personal (sueldos, liquidaciones) con la plata de esta rendición. Sólo el total: nunca quién cobró. */
  total_pagos_personal: number;
  /** Deuda de empleados imputada al resolver la rendición (movimientos `faltante`). Resta del efectivo a entregar. */
  total_faltantes_empleados: number;
  /**
   * Rend-B7 (T5): cuáles son los pagos al personal y los faltantes de la rendición (una huella opaca de
   * los movimientos, sin nombres ni montos). El cierre y la resolución la devuelven tal cual: el server
   * rechaza si cambiaron aunque la suma sea la misma. `undefined` con un server de antes.
   */
  huella_pagos_personal?: string;
  huella_faltantes?: string;
  /**
   * Ola 3 (#1730): el efectivo que contó quien recibió la plata al cerrar. `null` en un cierre de antes
   * (o sin cierre): esa disconformidad se resuelve como siempre.
   */
  efectivo_contado?: number | null;
  /** Ola 3 (#1730): quién la cerró (id), para ofrecer «Reabrir control» sólo a quien puede. */
  controlada_por_id?: string | null;
  /** Ola 3 (#1730): si el admin corrigió lo contado, lo que se contó primero y el motivo (también lo ve el chofer). */
  efectivo_contado_original?: number | null;
  contado_corregido_motivo?: string | null;
  /**
   * #1736 (decisión del dueño 02/12): cada «Reabrir control» del día, en orden. De una disconformidad,
   * con la nota del desacuerdo y cuándo se marcó.
   */
  reaperturas?: ReaperturaRendicion[];
  /** #1699 (P1, decisión del dueño 02/12): los cobros redondeados del día y su total. */
  redondeos?: RedondeosRendicion | null;
  /** Esos gastos, uno por uno (`obtener_gastos_rendiciones`). */
  gastos: GastoDeRendicion[];
  /** Las líneas vivas de la diferencia imputada (`obtener_faltantes_rendiciones`). */
  faltantes: FaltanteDeRendicion[];
  /** Estado de la rendición: pendiente | confirmada | disconformidad | resuelta */
  estado: EstadoRendicion;
  observaciones: string | null;
  /** true si estado ∈ {confirmada, resuelta}. Mantenido por compat con UI vieja. */
  controlada: boolean;
  controlada_at: string | null;
  controlada_por_nombre: string | null;
  resuelta_at: string | null;
  resuelta_por_nombre: string | null;
}

/** Resultado de `consultar_control_rendicion` (para el warning al editar fecha_entrega). */
export interface ControlRendicionInfo {
  controlada: boolean;
  controlada_at: string | null;
  controlada_por_nombre: string | null;
}

export interface UseRendicionesReturn {
  resumenes: ResumenRendicionDiaria[];
  loading: boolean;
  /** La última carga falló: la lista vacía no significa «no hay rendiciones en el rango». */
  error: boolean;
  fetchResumen: (
    fechaDesde: string,
    fechaHasta: string,
    transportistaId?: string | null
  ) => Promise<ResumenRendicionDiaria[]>;
  desmarcarControlada: (fecha: string, transportistaId: string, motivo: string) => Promise<void>;
  /** Confirma una rendición (estado: confirmada | disconformidad) y guarda sus gastos en el mismo call. */
  confirmarRendicion: (
    fecha: string,
    transportistaId: string,
    estado: 'confirmada' | 'disconformidad',
    observaciones: string | null,
    gastos: CambiosGastosRendicion
  ) => Promise<void>;
  /** «Primero se cuenta y después se ve»: guarda lo contado y devuelve cuánto tenía que haber. */
  contarCaja: (fecha: string, transportistaId: string, contado: number, motivo?: string) => Promise<ConteoGuardado>;
  /**
   * Resuelve una rendición en disconformidad (sólo admin). Preserva el historial de observaciones
   * y, con `resolucion.lineas`, imputa la diferencia: deuda de un empleado o gasto de la rendición.
   */
  resolverRendicion: (
    fecha: string,
    transportistaId: string,
    observaciones: string,
    resolucion: ResolucionRendicion
  ) => Promise<void>;
  /** Deshace una resolución entera (sólo admin): compensa las deudas, anula los gastos y reabre la disconformidad. */
  deshacerResolucion: (fecha: string, transportistaId: string, motivo: string) => Promise<void>;
  consultarControl: (transportistaId: string, fecha: string) => Promise<ControlRendicionInfo>;
  /** Confirmado o resuelto: el día que el server no deja reabrir como efecto secundario (#1342). */
  controlCerrado: (transportistaId: string, fecha: string) => Promise<boolean>;
  refetch: () => Promise<void>;
}

// =============================================================================
// SALVEDADES TYPES
// =============================================================================

export type MotivoSalvedad =
  | 'faltante_stock'
  | 'producto_danado'
  | 'cliente_rechaza'
  | 'error_pedido'
  | 'producto_vencido'
  | 'diferencia_precio'
  | 'entregado_otro_cliente'
  | 'otro';

export type EstadoResolucionSalvedad =
  | 'pendiente'
  | 'reprogramada'
  | 'nota_credito'
  | 'descuento_transportista'
  | 'absorcion_empresa'
  | 'resuelto_otro'
  | 'anulada';

export interface SalvedadItemDB {
  id: string;
  pedido_id: string;
  pedido_item_id: string;
  producto_id: string;
  cantidad_original: number;
  cantidad_afectada: number;
  cantidad_entregada: number;
  motivo: MotivoSalvedad;
  descripcion?: string | null;
  foto_url?: string | null;
  monto_afectado: number;
  precio_unitario: number;
  estado_resolucion: EstadoResolucionSalvedad;
  resolucion_notas?: string | null;
  resolucion_fecha?: string | null;
  resuelto_por?: string | null;
  stock_devuelto: boolean;
  stock_devuelto_at?: string | null;
  pedido_reprogramado_id?: string | null;
  reportado_por: string;
  /** Si la línea afectada era un regalo, y de qué promo. Los guarda la mig 227
   *  para que `anular_salvedad` pueda devolverla COMO regalo y no como venta a
   *  precio 0 (issue #538). NULL en las salvedades anteriores a esa migración. */
  es_bonificacion?: boolean | null;
  promocion_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SalvedadHistorialDB {
  id: string;
  salvedad_id: string;
  accion: string;
  estado_anterior?: string | null;
  estado_nuevo?: string | null;
  notas?: string | null;
  usuario_id?: string | null;
  created_at?: string;
}

export interface SalvedadItemDBExtended extends SalvedadItemDB {
  producto?: ProductoDB | null;
  producto_nombre?: string;
  producto_codigo?: string | null;
  pedido?: PedidoDB | null;
  cliente_id?: string;
  cliente_nombre?: string;
  transportista_id?: string | null;
  transportista_nombre?: string | null;
  pedido_estado?: string;
  pedido_total?: number;
  reportado_por_nombre?: string;
  resuelto_por_nombre?: string | null;
  historial?: SalvedadHistorialDB[];
}

export interface RegistrarSalvedadInput {
  pedidoId: string;
  pedidoItemId: string;
  cantidadAfectada: number;
  motivo: MotivoSalvedad;
  descripcion?: string | null;
  fotoUrl?: string | null;
  devolverStock?: boolean;
  /**
   * UUID de idempotencia (mig 049). Lo genera QUIEN arma el lote, no el handler:
   * tiene que sobrevivir a que el usuario vuelva a tocar "Confirmar" tras un
   * fallo parcial. Generarlo con `useRequestIdEstable`, cuya cache vive lo que
   * vive el modal — o sea, exactamente un intento de entrega.
   * Si se omite, el handler acuña uno nuevo (camino de salvedad suelta).
   */
  clientRequestId?: string;
}

export interface RegistrarSalvedadResult {
  success: boolean;
  error?: string;
  /**
   * Codigo estable del fallo. `item_no_encontrado` = la linea ya no esta en el pedido;
   * `salvedad_anulada` = la de esa clave entro y un admin la anulo (#1504).
   */
  codigo?: string;
  salvedad_id?: string;
  monto_afectado?: number;
  cantidad_entregada?: number;
  stock_devuelto?: boolean;
  nuevo_total_pedido?: number;
  /** Lo que el total subió (o bajó) por rehacer el combo (#1192); null sin combo. */
  recargo_combo?: number | null;
  /**
   * Con qué estado quedó (#1700): la que carga la oficina (admin o encargado) nace
   * `resuelto_otro`; la del chofer, `pendiente`. Sin dato, un server anterior a #1700.
   */
  estado_resolucion?: string;
}

/**
 * `anulada` NO entra (mig 244, #621): anular restituye la linea del pedido,
 * recalcula los totales y revierte la merma, y `resolver_salvedad` sólo escribe
 * un estado. El RPC rechaza 'anulada' desde la 244; el tipo lo dice acá para
 * que no llegue a viajar.
 */
export interface ResolverSalvedadInput {
  salvedadId: string;
  estadoResolucion: Exclude<EstadoResolucionSalvedad, 'pendiente' | 'anulada'>;
  notas?: string | null;
  pedidoReprogramadoId?: string | null;
  /** A quién se le carga el costo (sólo admin, y sólo con `descuento_transportista`, gastos 7). */
  cargos?: CargoRotura[] | null;
}

/** Entrada del RPC `anular_salvedad` (mig 244). Las notas son obligatorias: es
 *  una accion que mueve stock y plata y tiene que quedar dicho por que. */
export interface AnularSalvedadInput {
  salvedadId: string;
  notas: string;
  /**
   * T5 (decisión del dueño 28/11): con la boleta entregada en un día con la caja cerrada, el admin
   * elige a dónde va la diferencia que recortó la salvedad: `cobrador` (vuelve como un cobro de hoy en
   * la rendición de hoy de quien cobró) o `cliente` (no se repone: la boleta queda debiendo). Sin la
   * caja cerrada no hace falta.
   */
  destinoCobro?: DestinoCobroSalvedad;
}

export type DestinoCobroSalvedad = 'cobrador' | 'cliente'

export interface EstadisticasSalvedades {
  total: number;
  pendientes: number;
  resueltas: number;
  anuladas: number;
  monto_total_afectado: number;
  monto_pendiente: number;
  por_motivo?: Record<MotivoSalvedad, number>;
  por_resolucion?: Record<EstadoResolucionSalvedad, number>;
  por_producto?: Array<{
    producto_id: string;
    producto_nombre: string;
    cantidad: number;
    monto: number;
    unidades_afectadas: number;
  }>;
  por_transportista?: Array<{
    transportista_id: string;
    transportista_nombre: string;
    cantidad: number;
    monto: number;
  }>;
}

// =============================================================================
// GRUPOS DE PRECIO MAYORISTA TYPES
// =============================================================================

export interface GrupoPrecioDB {
  id: string;
  nombre: string;
  descripcion?: string | null;
  activo?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface GrupoPrecioProductoDB {
  id: string;
  grupo_precio_id: string;
  producto_id: string;
  created_at?: string;
}

export interface GrupoPrecioEscalaDB {
  id: string;
  grupo_precio_id: string;
  cantidad_minima: number;
  precio_unitario: number;
  etiqueta?: string | null;
  activo?: boolean;
  /** Minimo de productos DISTINTOS que deben contar para activar. Default 1 = clasica. */
  min_productos_distintos?: number;
  created_at?: string;
}

/** Fila de la tabla grupo_precio_escala_minimos: minimo individual por producto por escala. */
export interface GrupoPrecioEscalaMinimoDB {
  /**
   * Identificador tecnico (BIGSERIAL) agregado en la migracion 006 para
   * compatibilidad con el audit trigger generico (que accede a NEW.id).
   * La identidad logica sigue siendo (escala_id, producto_id).
   */
  id?: string;
  escala_id: string;
  producto_id: string;
  cantidad_minima_por_item: number;
  /**
   * Precio mayorista especifico para este producto cuando la escala aplica.
   * Si es null o undefined, se usa el precio_unitario de la escala.
   */
  precio_unitario_override?: number | null;
  sucursal_id: string;
  created_at?: string;
}

export interface GrupoPrecioConDetalles extends GrupoPrecioDB {
  productos: GrupoPrecioProductoDB[];
  escalas: GrupoPrecioEscalaDB[];
  /** Minimos por producto agrupados por escalaId. Solo se llenan para escalas combinadas. */
  escalaMinimos?: Record<string, GrupoPrecioEscalaMinimoDB[]>;
}

export interface GrupoPrecioFormInput {
  /**
   * La clave del alta (un uuid por vez que se abre el formulario, C4b de #1603): el reintento de
   * la misma alta devuelve la condición que ya entró y no crea otra. La edición no la usa.
   */
  clave?: string;
  nombre: string;
  descripcion?: string | null;
  productoIds: string[];
  escalas: Array<{
    cantidadMinima: number;
    precioUnitario: number;
    etiqueta?: string | null;
    /** Minimo de productos distintos (default 1 = clasica). */
    minProductosDistintos?: number;
    /**
     * Config por producto para escalas combinadas: cantidad minima individual
     * y, opcionalmente, un precio mayorista especifico para ese producto. Si
     * precioOverride es null/undefined, el producto usa el `precioUnitario`
     * de la escala cuando aplica.
     */
    minimosPorProducto?: Record<string, { cantidad: number; precioOverride?: number | null }>;
  }>;
}

// =============================================================================
// PROMOCIONES TYPES
// =============================================================================

export type TipoPromocion = 'bonificacion';

export type ModoExclusionPromocion = 'acumulable' | 'excluyente';

export interface PromocionDB {
  id: string;
  nombre: string;
  tipo: TipoPromocion;
  activo: boolean;
  fecha_inicio: string;
  fecha_fin: string | null;
  producto_regalo_id?: string | null;
  usos_pendientes?: number;
  prioridad?: number;
  regalo_mueve_stock?: boolean;
  modo_exclusion?: ModoExclusionPromocion;
  ajuste_automatico?: boolean;
  ajuste_producto_id?: string | null;
  unidades_por_bloque?: number | null;
  stock_por_bloque?: number | null;
  descripcion_regalo?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromocionProductoDB {
  id: string;
  promocion_id: string;
  producto_id: string;
}

export interface PromocionReglaDB {
  id: string;
  promocion_id: string;
  clave: string;
  valor: number;
}
