/**
 * Tipos del módulo de gastos (entrega 1: vehículos, rubros y gastos).
 * Los ids son bigint en la base y llegan como `number` en runtime.
 */

export type GrupoGasto =
  | 'vehiculos'
  | 'inmueble'
  | 'impuestos'
  | 'administracion'
  | 'bienes_de_uso'
  | 'otros'

export type ComprobanteGasto =
  | 'factura_a'
  | 'factura_m'
  | 'factura_b'
  | 'factura_c'
  | 'recibo'
  | 'ticket'
  | 'ninguno'

export type OrigenPagoGasto = 'oficina' | 'rendicion' | 'empleado'

export interface RubroGasto {
  id: number
  nombre: string
  grupo: GrupoGasto
  palabras_busqueda: string | null
  pide_litros_km: boolean
  reparto_sugerido_meses: number | null
  sugiere_mes_anterior: boolean
  activo: boolean
  /**
   * Rubro que usa el sistema (`faltantes_caja` lo busca `resolver_rendicion`). Se renombra pero no se da
   * de baja: el server lo rechaza (#1521). `null` en los demás.
   */
  clave?: string | null
}

export interface Vehiculo {
  id: number
  sucursal_id: number
  patente: string
  descripcion: string
  activo: boolean
}

export interface Gasto {
  id: number
  sucursal_id: number
  compartido: boolean
  fecha: string
  rubro_id: number
  monto_total: number
  comprobante: ComprobanteGasto
  comprobante_numero: string | null
  alicuota_iva: number | null
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
  neto: number
  costo: number
  vehiculo_id: number | null
  litros: number | null
  mes_imputado: string
  repartir_meses: number
  mes_fin: string
  origen_pago: OrigenPagoGasto
  /** Con `origen_pago = 'rendicion'`: de qué rendición (transportista y día) salió la plata. */
  rendicion_transportista_id: string | null
  rendicion_fecha: string | null
  /** Con `origen_pago = 'empleado'`: quién puso la plata de su bolsillo (queda a su favor en su cuenta). */
  empleado_id: number | null
  observacion: string | null
  creado_por: string
  anulado_at: string | null
  created_at: string
  /**
   * La versión del gasto (1599-b9, #1599): la edición la manda como `updated_at_esperado` y el server
   * rechaza si otro lo cambió en el medio. La trae `GASTO_COLUMNAS`.
   */
  updated_at?: string
  /**
   * Los renglones de la factura A o M (1562-c1): el tope del IVA tolera un centavo por renglón. La
   * lista no la trae (así anda también antes de la migración); el modal la deduce del IVA guardado.
   */
  renglones_factura?: number
  /**
   * El reparto fijado de un gasto compartido (#1269, decisión del dueño 10/12): % por sucursal que
   * se guarda con el gasto y no cambia con las ventas. `null`/ausente si no es compartido.
   */
  reparto?: Array<{ sucursal_id: number; porcentaje: number }> | null
  /** `pide_litros_km` viaja en el embed: un rubro dado de baja no está en la lista de activos. */
  rubro?: Pick<RubroGasto, 'id' | 'nombre' | 'grupo'> & { pide_litros_km?: boolean }
  vehiculo?: Pick<Vehiculo, 'id' | 'patente' | 'descripcion'> | null
}

/** Lo que recibe guardar_gasto(p_gasto jsonb). */
export interface GuardarGastoPayload {
  id?: number
  fecha: string
  rubro_id: number
  monto_total: number
  comprobante: ComprobanteGasto
  comprobante_numero?: string | null
  alicuota_iva?: number | null
  iva?: number
  percepcion_iva?: number
  percepcion_iibb?: number
  otros_impuestos?: number
  sucursal_id: number
  compartido: boolean
  vehiculo_id?: number | null
  /** En una edición, la clave ausente es «sin cambios»; `null` explícito borra el valor guardado. */
  litros?: number | null
  km_tablero?: number | null
  mes_imputado: string
  repartir_meses: number
  origen_pago: 'oficina' | 'rendicion' | 'empleado'
  rendicion_transportista_id?: string | null
  rendicion_fecha?: string | null
  empleado_id?: number | null
  observacion?: string | null
  /**
   * 1562-c1 (#1562): cuántos renglones tiene la factura A o M. El tope del IVA es el 27 % del neto
   * más un centavo por renglón. En una edición, la clave ausente conserva lo guardado.
   */
  renglones_factura?: number
  /**
   * Sólo con `compartido`: el % de cada sucursal activa (suma 100, hasta 2 decimales). Sin la clave,
   * un alta parte en iguales y una edición conserva el que tenía.
   */
  reparto?: Array<{ sucursal_id: number; porcentaje: number }>
  /**
   * 1599-b9 (#1599): el `updated_at` del gasto que vio quien edita. Si otro lo cambió en el medio,
   * el server rechaza («Este gasto cambió desde que lo abriste…»). Sin la clave no compara.
   */
  updated_at_esperado?: string
  /**
   * reportes-R3 (tanda 6 de #1603): la clave del alta (un uuid). El mismo alta reintentada con la
   * misma clave devuelve el gasto del primer intento. La pone `useGuardarGastoMutation`.
   */
  clave?: string
}

/** Un elemento de `obtener_gastos_rendiciones`: siempre trae rubro y vehículo, los km del tablero y `updated_at`. */
export interface GastoDeRendicion extends Gasto {
  km_tablero: number | null
  updated_at: string
}

/** Un gasto tal como lo vio el modal de cierre: el server compara `(id, updated_at)`. */
export interface GastoVisto {
  id: number
  updated_at: string
}

/** Lo que recibe `confirmar_rendicion` en `p_gastos_rendicion`. */
export interface CambiosGastosRendicion {
  /** Los gastos vivos que mostró el modal, con su `updated_at` tal como llegó. */
  vistos: GastoVisto[]
  guardar: GuardarGastoPayload[]
  quitar: number[]
  /**
   * Lo pagado al personal con la plata de esta rendición al abrir el modal (0 si no hay): el server
   * lo compara con lo vivo, como los gastos, y rechaza si cambió. Sin nombres: sólo el total.
   */
  pagos_personal_visto: number
  /** Lo imputado a empleados (faltantes de rendición) al abrir el modal: se compara igual que los pagos. */
  faltantes_visto: number
  /**
   * Lo cobrado de la rendición al abrir el modal (#1547): el server lo recalcula y rechaza si cambió.
   * Opcional sólo porque el server acepta el cierre de un bundle viejo que no lo conoce; el modal lo
   * manda siempre.
   */
  cobros_visto?: CobrosVistos
  /** Rend-B7 (T5): las huellas del resumen (`huella_pagos_personal`, `huella_faltantes`), tal como llegaron. */
  huella_pagos_personal?: string
  huella_faltantes?: string
  /** Chofer 5: las correcciones de plata sin resolver que se vieron antes de cerrar. Va en todo cierre, aunque no haya ninguna. */
  correcciones_vistas?: number[]
  /** Chofer 5: por qué se cierra aunque falten paradas, cobros para revisar o cobros de la hoja. */
  motivo_incompleta?: string
  /** T5: la clave del cierre. El mismo cierre reintentado con la misma clave no se vuelve a guardar. */
  clave?: string
  /**
   * Ola 3 (#1730): el efectivo que contó quien recibe la plata. El server lo pide (sin él: «Actualizá la
   * app») y de ahí sale la diferencia y el estado.
   */
  efectivo_contado?: number
  /** Ola 3 (#1730): por qué el admin cambió lo contado al corregir una disconformidad (obligatorio si cambia). */
  motivo_contado?: string
}

/**
 * Lo cobrado de una rendición tal como lo muestra su tarjeta (`obtener_resumen_rendiciones`): por forma
 * de pago, sin el adelanto de sueldo, y lo que de eso fue cobro de una entrega del día.
 */
export interface CobrosVistos {
  efectivo: number
  transferencia: number
  cheque: number
  cuenta_corriente: number
  tarjeta: number
  otros: number
  entregas: number
}

/** Por qué faltó plata en una rendición: a dónde se imputa. */
export type CausalFaltante = 'empleado' | 'robo_perdida' | 'gasto_no_cargado' | 'sobrante'

/** Una línea viva de la diferencia imputada al resolver una rendición (`obtener_faltantes_rendiciones`). */
export interface FaltanteDeRendicion {
  id: number
  transportista_id: string
  fecha: string
  causal: CausalFaltante
  monto: number
  observacion: string | null
  empleado: { id: number; nombre: string } | null
  gasto_id: number | null
  rubro_nombre: string | null
  creado_por_nombre: string | null
  created_at: string
  /** Lo que el cliente ya pagó después contra esta línea (T4, #1710): descuenta el faltante. */
  recuperado?: number
  /**
   * SEG-2 (T5, decisión del dueño 28/11): de quién es la deuda, visto por quien pregunta. Al chofer, de
   * la línea de otra persona el server no le manda ni el id ni el nombre (`empleado` en null): sólo esto.
   */
  a_cargo?: 'propio' | 'otro' | null
}

/** Una línea de lo que manda `resolver_rendicion` en `p_resolucion`. */
export type LineaResolucion =
  | { causal: 'empleado'; monto: number; empleado_id: number; observacion: string | null }
  | { causal: 'robo_perdida'; monto: number; observacion: string | null }
  | { causal: 'gasto_no_cargado'; monto: number; gasto: GuardarGastoPayload }
  /** Ola 3 (#1730): el sobrante de caja (se contó más que el a entregar), con su nota. */
  | { causal: 'sobrante'; monto: number; observacion: string }

/** Lo que recibe `resolver_rendicion` en `p_resolucion`: las líneas y lo que vio el modal al abrirse. */
export interface ResolucionRendicion {
  lineas: LineaResolucion[]
  vistos: GastoVisto[]
  pagos_personal_visto: number
  /** m1 (T5): lo imputado a empleados al abrir el modal, como en el cierre. */
  faltantes_visto?: number
  /** m1 (T5): lo cobrado al abrir el modal: un cobro se puede corregir en una disconformidad. */
  cobros_visto?: CobrosVistos
  /** Rend-B7 (T5): las huellas del resumen. */
  huella_pagos_personal?: string
  huella_faltantes?: string
  /** T5: la clave de la resolución (el reintento no vuelve a imputar). */
  clave?: string
}
