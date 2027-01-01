/**
 * TanStack Query hooks para los Reportes Gerenciales.
 *
 * Los datos salen del RPC `reporte_gerencial(sucursal, desde, hasta, ...)`
 * (mig 095, última reescritura 110: cobranza real desde `pagos`, split de
 * mermas y `bonif_promos`), que devuelve TODO el dashboard en un JSONB.
 * p_sucursal_id NULL = consolidado de red. El análisis narrativo mensual vive
 * en la tabla `reportes_mensuales` (lo escribe Claude Code vía /reporte-mensual).
 */
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'

export interface ReporteKpis {
  venta: number
  pedidos: number
  clientes: number
  ticket: number
  clientes_nuevos: number
  cmv: number
  bonif: number
  unidades: number
  unidades_bonif: number
  margen_comercial: number
  margen_neto: number
  base_comision: number
  comision_pct_default: number
  /**
   * D11 en la Red (decisión del dueño del 28/11): la simulación con el % de la sucursal de cada
   * venta, sobre las dos bases. `por_sucursal` = las sucursales del reporte tienen % distintos.
   * Opcional: un server de antes no lo trae.
   */
  comision_simulacion?: { por_sucursal: boolean; base: number; venta: number }
  /** Total operativo (la contribución resta este número). */
  mermas: number
  /** Split del total (mig 110): perdida+ajuste+muestra = mermas.
   *  Opcionales por compat con respuestas cacheadas pre-110. */
  mermas_perdida?: number
  mermas_ajuste?: number
  mermas_muestra?: number
  /** Facturas + transferencias netas entre sucursales (mig YYY). */
  compras: number
  /** Solo facturas de proveedores (mig YYY; opcional por compat con cache). */
  compras_facturas?: number
  /** + recibido de otras sucursales, − enviado; aceptados desde 05/10/2026. En la Red da 0. */
  compras_transferencias?: number
  /** Notas de crédito de compra del período, por la fecha de la nota (1557-b3): `compras`
   *  ya las restó (facturas − notas + transferencias). Opcional por compat con cache. */
  compras_notas_credito?: number
  /** Venta de líneas sin costo. Queda FUERA de los márgenes (1562-b6). */
  ingreso_sin_costo: number
  /** Lo mismo en ingreso real (FC: neto · ZZ: final), fuera de los márgenes reales (1562-b6). */
  ingreso_real_sin_costo?: number
  /** Venta antes de las notas de crédito de venta (REP-D, #1545): venta_bruta −
   *  notas_credito_venta = venta. Si viene, la venta y los márgenes ya son netos de notas. */
  venta_bruta?: number
  /** Fiscal (mig 120, opcionales por compat con respuestas cacheadas):
   *  venta_neta = venta − iva_debito (FC: sin IVA; ZZ: el final, que no
   *  discrimina IVA); da lo mismo que venta_real (REP-2). iva_debito = Σ
   *  total_iva de ventas FC. */
  venta_neta?: number
  iva_debito?: number
  margen_comercial_neto?: number
  /** Terna real (mig 124): venta_real = Σ total_real (FC: neto · ZZ: final).
   *  margen_real = venta_real − cmv es LA métrica del negocio. */
  venta_real?: number
  margen_real?: number
  margen_real_neto?: number
  fc_venta?: number
  fc_pedidos?: number
  zz_venta?: number
  zz_pedidos?: number
  /** Notas de crédito de compra SIN mercadería del período (mig 280, #867),
   *  por la fecha de la nota. FC: neto + II · ZZ: total. Ya están SUMADAS en
   *  todos los márgenes (restan del lado del costo); `cmv` no las incluye. */
  descuentos_proveedores?: number
  /** Notas de crédito de VENTA vigentes del período, en el día de venta de su boleta
   *  (mig 289, #845). Desde REP-D ya están restadas de `venta` y de los márgenes
   *  (llega `venta_bruta`); con un RPC anterior las resta la contribución
   *  (`notasCreditoAparte`). Opcionales por compat con cache. */
  notas_credito_venta?: number
  notas_credito_venta_n?: number
  /** Consumo interno (vales blancos, tipo_factura = 'VB'), a costo (mig B del VB).
   *  NO es venta: queda fuera de `venta`, CMV, márgenes y rankings; va como línea propia.
   *  Opcional: una respuesta de antes de esa migración (o cacheada) no lo trae. */
  consumo_interno?: { monto: number; pedidos: number }
  /** #1727: la venta a empleados, DENTRO de `venta` y de `pedidos` (es venta). */
  empleados?: { venta: number; pedidos: number; cmv: number; bonif: number; margen_comercial: number }
}

/** Resultado del RPC posicion_fiscal (mig 121). Estimación de gestión. */
export interface PosicionFiscal {
  meta: {
    sucursal_id: number | null
    sucursal_nombre: string
    desde: string
    hasta: string
    generado_at: string
    nota: string
  }
  ventas: {
    fc_pedidos: number
    fc_venta: number
    fc_neto: number
    iva_debito: number
    zz_pedidos: number
    zz_venta: number
    pct_fc: number
    /** Vales blancos (consumo interno) del período: INFORMATIVO, fuera de FC/ZZ y de la
     *  venta. Opcionales: el RPC viejo no los devuelve. */
    vb_monto?: number
    vb_pedidos?: number
  }
  compras: {
    fc_compras: number
    fc_total: number
    fc_neto: number
    /** Neto de notas de crédito de compra FC (mig 280). */
    iva_credito: number
    /** Neto del II que acreditan las notas de crédito (mig 280). */
    ii_compras: number
    /** IVA de cargos con factura de un tercero (flete del transportista), por la
     *  fecha de la compra y sin mirar tipo_factura. Ya SUMADO en iva_credito (mig 281). */
    iva_fletes?: number
    /** IVA de las notas de crédito de compra FC del período, ya restado de iva_credito (mig 280). */
    iva_notas_credito?: number
    /** II de las notas de crédito del período, ya restado de ii_compras (mig 280). */
    ii_notas_credito?: number
    percepcion_iva: number
    percepcion_iibb: number
    zz_compras: number
    zz_total: number
    pct_fc: number
  }
  /**
   * Gastos con factura A o M del período (gastos, entrega 1): su IVA y sus
   * percepciones ya están sumados en `posicion`. Opcional: el RPC viejo, o una
   * respuesta cacheada de antes de la migración, no trae la clave.
   */
  gastos?: {
    cantidad: number
    iva_credito: number
    percepcion_iva: number
    percepcion_iibb: number
  }
  posicion: {
    /** iva_debito − (iva_credito de compras y gastos) − (percepcion_iva de compras y gastos). Positivo = IVA a pagar estimado. */
    saldo_tecnico: number
    iva_debito: number
    /** IVA crédito de las compras MÁS el de los gastos con factura A o M. */
    iva_credito: number
    /** Percepciones de compras y de gastos. */
    percepciones_a_favor: number
  }
}

/** Fila de mermas por motivo, con clasificación de negocio (mig 110). */
export interface MermaMotivo {
  motivo: string
  unidades: number
  costo: number
  clasificacion: 'perdida' | 'ajuste' | 'muestra'
}

/** Lo regalado por promoción × producto (mig 110). */
export interface BonifPromo {
  promocion: string
  producto: string
  /** BOTELLAS si es_fraccion, fardos si no. */
  unidades: number
  es_fraccion: boolean
  /** Costo real (misma convención que kpis.bonif). */
  costo: number
  /** Valuado a precio de lista actual (÷ unidades_por_bloque si fracción). */
  valor_venta: number
}

/** Un producto dentro de un combo (mig 387, #1193). */
export interface ComboProductoReporte {
  producto_id: number
  producto: string
  unidades: number
  /** Venta prorrateada: lo que ese producto aportó dentro del combo. */
  venta: number
  descuento: number
  costo: number
  /** Real (mig 123): Σ ingreso real − Σ costo. */
  margen: number
}

export interface ComboReporte {
  combo_id: number
  nombre: string
  sucursal_id: number
  combos_vendidos: number
  venta: number
  /** Σ (precio sin combo − precio) × cantidad. INFORMATIVO: no se resta de ningún margen. */
  descuento: number
  costo: number
  ingreso_real: number
  margen: number
  productos: ComboProductoReporte[]
}

export interface ComboPeriodoReporte {
  combo_id: number
  combos: number
  venta: number
  descuento: number
  margen: number
}

/** Respuesta de `reporte_combos` (mig 387). Admin y encargado. */
export interface ReporteCombos {
  meta: { sucursal_id: number | null; sucursal_nombre: string; desde: string; hasta: string }
  kpis: {
    combos_vendidos: number
    venta: number
    descuento: number
    costo: number
    ingreso_real: number
    margen: number
    descuento_anterior: number | null
    venta_anterior: number | null
  }
  combos: ComboReporte[]
  mensual: (ComboPeriodoReporte & { mes: string })[]
  semanal: (ComboPeriodoReporte & { semana: string })[]
}

/** Un componente de un combo: unidades por semana durante la vigencia vs el período igual de antes. */
export interface ComboRotacionProducto {
  producto_id: number
  producto: string
  /** El `producto_a_mover_id` del combo: el que el dueño quiere mover. */
  es_a_mover: boolean
  unidades_durante: number
  unidades_antes: number
  por_semana_durante: number
  por_semana_antes: number
}

export interface ComboRotacion {
  combo_id: number
  nombre: string
  activo: boolean
  producto_a_mover_id: number | null
  vigencia_desde: string
  vigencia_hasta: string
  dias: number
  previo_desde: string
  previo_hasta: string
  /** Pedidos con el combo / pedidos con alguno de sus productos, en la vigencia. */
  pedidos_con_combo: number
  pedidos_con_producto: number
  productos: ComboRotacionProducto[]
}

/** Respuesta de `reporte_combos_rotacion` (mig 390). Admin y encargado. */
export interface ReporteCombosRotacion {
  meta: { desde: string; hasta: string }
  combos: ComboRotacion[]
  rotos: {
    combos_armados: number
    combos_rotos: number
    pedidos_afectados: number
    /** Lo que los pedidos pagan de más por romper el combo (`pedido_combos.recargo`). */
    recargo_recuperado: number
    por_combo: { combo_id: number; nombre: string; armados: number; rotos: number; pedidos: number; recargo: number }[]
  }
}

export interface ReporteMes {
  mes: string
  pedidos: number
  venta: number
  clientes: number
  ticket: number
  cmv: number
  bonif: number
  mermas: number
  /** Facturas + transferencias netas del mes (mig YYY). */
  compras: number
  /** Transferencias netas entre sucursales del mes (mig YYY). */
  compras_transferencias?: number
  /** Notas de crédito de compra del mes (1557-b3), ya restadas de `compras`. */
  compras_notas_credito?: number
  /** Venta sin costo del mes, fuera de su margen (1562-b6). */
  ingreso_sin_costo?: number
  /** Ajustes de proveedores del mes (mig 280). Suman al margen. */
  descuentos_proveedores?: number
  /** Notas de crédito de venta del mes, en el día de venta de su boleta (mig 289). */
  notas_credito_venta?: number
}

export interface ReporteVendedor {
  /** Id del perfil (mig 209). Es la clave para cruzar con calcular_comisiones.
   *  `null` en la fila "(sin vendedor)": los pedidos sin `usuario_id`, para que
   *  Σ vendedores cierre contra la venta (mig 410, #1262). Nadie comisiona por
   *  ella y su `base_nc` es 0. */
  id: string | null
  nombre: string
  rol: string | null
  pedidos: number
  venta: number
  margen_comercial: number
  bonif: number
  base_nc: number
  /** D11 en la Red: la simulación con el % de la sucursal de cada venta (sobre base_nc y venta). */
  comision_simulada_base?: number
  comision_simulada_venta?: number
  /** Venta de líneas sin costo, fuera de `margen_comercial` (1562-b6). */
  venta_sin_costo?: number
  /** #1727: lo de la venta a empleados, DENTRO de cada columna de arriba (las mismas líneas). */
  venta_empleados?: number
  pedidos_empleados?: number
  cmv_empleados?: number
  margen_comercial_empleados?: number
  margen_real_empleados?: number
  venta_real_empleados?: number
  bonif_empleados?: number
  venta_sin_costo_empleados?: number
}

export interface ReporteCategoria {
  categoria: string
  venta: number
  margen_comercial: number
  bonif: number
  sin_costo: boolean
  /** Venta de líneas sin costo, fuera de `margen_comercial` (1562-b6). */
  venta_sin_costo?: number
}

export interface ReporteProducto {
  /** #1472: el ranking es por producto. NULL = líneas de productos borrados. */
  producto_id?: number | null
  nombre: string
  /** Sucursal del producto: en la Red distingue el mismo artículo de dos sucursales. */
  sucursal?: string | null
  unidades: number
  venta: number
  margen: number
}

export interface ReporteCliente {
  /** #1472: el ranking es por cliente, no por nombre. */
  cliente_id?: number
  cliente: string
  /** Distingue a dos clientes que se llaman igual (topGerencial.ts). */
  razon_social?: string | null
  pedidos: number
  venta: number
}

export interface ReporteCobranza {
  /** Cobros REALES (tabla pagos) de los pedidos del período, por forma (mig 110). */
  /** `no_dineraria` (mig 289): nota de crédito o adelanto de sueldo, que
   *  cancelan deuda pero no son plata. */
  formas: { forma_pago: string; monto: number; no_dineraria?: boolean }[]
  /** SÓLO plata (mig 289): la que ENTRÓ (#1747). Por pedido, lo cubierto
   *  (LEAST(monto_pagado, total)) se parte: lo no dinerario cuenta primero, el
   *  resto es plata; el `redondeo` es la diferencia entre lo que entró y eso. */
  cobrado: number
  /** NC y adelantos imputados a pedidos del período (mig 289). Opcional por
   *  compat con cache. cobrado − redondeo + credito_aplicado + pendiente = Σ total. */
  credito_aplicado?: number
  /** Σ pagos.redondeo (#1747): + entró de más, − entró de menos respecto de lo que
   *  canceló. Opcional: una respuesta anterior no lo manda y vale 0. En `formas` va
   *  como la fila `redondeo` (`no_dineraria`) con el signo contrario. */
  redondeo?: number
  /** Σ GREATEST(total − monto_pagado, 0). */
  pendiente: number
}

export interface Alerta {
  severidad: 'critical' | 'warning' | 'info'
  codigo: string
  titulo: string
  detalle: string
  valor: number
  seccion: string
}

/**
 * Métricas del cargo de envío (mig cargo_5, spec §2), sobre los pedidos que cuentan
 * como venta y tienen productos. `recaudado` es el cargo efectivo
 * (`total − GREATEST(total − cargo_envio, 0)`); `pct_cobrado` es un ratio 0..1
 * (cobrados / cobrados + gratis + bonificados); `venta_productos` es `kpis.venta`
 * y `venta_total = venta_productos + recaudado`.
 */
export interface ReporteEnvios {
  recaudado: number
  cobrados: number
  gratis: number
  bonificados: number
  pct_cobrado: number
  venta_productos: number
  venta_total: number
}

export interface ReporteGerencial {
  meta: {
    sucursal_id: number | null
    sucursal_nombre: string
    desde: string
    hasta: string
    generado_at: string
    incluye_no_entregados?: boolean
  }
  kpis: ReporteKpis
  mensual: ReporteMes[]
  vendedores: ReporteVendedor[]
  categorias: ReporteCategoria[]
  top_productos: ReporteProducto[]
  top_clientes: ReporteCliente[]
  cobranza: ReporteCobranza
  serie_diaria: [string, number][]
  flags: { ingreso_sin_costo: number; pct_sin_costo: number }
  // Detalle de mermas y de bonificaciones por promo (mig 110; opcionales por
  // compat con respuestas cacheadas del RPC anterior).
  mermas_motivo?: MermaMotivo[]
  bonif_promos?: BonifPromo[]
  // KPIs del período anterior (cuando se pide comparar) + alertas, ambos del RPC.
  comparativo?: (ReporteKpis & { desde: string; hasta: string }) | null
  alertas?: Alerta[]
  /** `null` si en el período ningún pedido fue cobrado, gratis o bonificado (la
   *  sucursal no cobra envío); ausente en una respuesta de antes de cargo_5. */
  envios?: ReporteEnvios | null
  /** NO sale de `reporte_gerencial`: lo suma el container desde `reporte_combos`. */
  combos?: ReporteCombos
  /** Ídem: de `reporte_combos_rotacion`. */
  combosRotacion?: ReporteCombosRotacion
}

export interface AnalisisMensual {
  sucursal_id: number | null
  periodo: string
  analisis_md: string | null
  generado_por: string | null
  generado_at: string | null
}

export const reporteGerencialKeys = {
  all: ['reporte-gerencial'] as const,
  range: (suc: number | null, desde: string, hasta: string, incluirNoEntregados: boolean, comparar: boolean) =>
    ['reporte-gerencial', suc, desde, hasta, incluirNoEntregados, comparar] as const,
  analisis: (suc: number | null, periodo: string | null) =>
    ['reporte-gerencial-analisis', suc, periodo] as const,
}

/** Datos en vivo del dashboard. sucursalId null = consolidado de red. */
export function useReporteGerencialQuery(
  sucursalId: number | null,
  desde: string,
  hasta: string,
  incluirNoEntregados = false,
  comparar = false,
  enabled = true,
) {
  return useQuery({
    queryKey: reporteGerencialKeys.range(sucursalId, desde, hasta, incluirNoEntregados, comparar),
    queryFn: async (): Promise<ReporteGerencial> => {
      const { data, error } = await supabase.rpc('reporte_gerencial', {
        p_sucursal_id: sucursalId,
        p_desde: desde,
        p_hasta: hasta,
        p_incluir_no_entregados: incluirNoEntregados,
        p_comparar: comparar,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el reporte gerencial. Revisá tu conexión e intentá de nuevo.')
      return data as ReporteGerencial
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** Análisis de combos del período (mig 387, #1193). sucursalId null = red. */
export function useReporteCombosQuery(
  sucursalId: number | null,
  desde: string,
  hasta: string,
  incluirNoEntregados = false,
  comparar = false,
  enabled = true,
) {
  return useQuery({
    queryKey: ['reporte-combos', sucursalId, desde, hasta, incluirNoEntregados, comparar] as const,
    queryFn: async (): Promise<ReporteCombos> => {
      const { data, error } = await supabase.rpc('reporte_combos', {
        p_sucursal_id: sucursalId,
        p_desde: desde,
        p_hasta: hasta,
        p_incluir_no_entregados: incluirNoEntregados,
        p_comparar: comparar,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el análisis de combos. Revisá tu conexión e intentá de nuevo.')
      return data as ReporteCombos
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** Rotación, conversión y combos rotos del período (mig 390, #1193). */
export function useReporteCombosRotacionQuery(
  sucursalId: number | null,
  desde: string,
  hasta: string,
  incluirNoEntregados = false,
  enabled = true,
) {
  return useQuery({
    queryKey: ['reporte-combos-rotacion', sucursalId, desde, hasta, incluirNoEntregados] as const,
    queryFn: async (): Promise<ReporteCombosRotacion> => {
      const { data, error } = await supabase.rpc('reporte_combos_rotacion', {
        p_sucursal_id: sucursalId,
        p_desde: desde,
        p_hasta: hasta,
        p_incluir_no_entregados: incluirNoEntregados,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar la rotación de combos. Revisá tu conexión e intentá de nuevo.')
      return data as ReporteCombosRotacion
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** Posición fiscal del período (mig 121). sucursalId null = red. */
export function usePosicionFiscalQuery(
  sucursalId: number | null,
  desde: string,
  hasta: string,
  enabled = true,
) {
  return useQuery({
    queryKey: ['posicion-fiscal', sucursalId, desde, hasta] as const,
    queryFn: async (): Promise<PosicionFiscal> => {
      const { data, error } = await supabase.rpc('posicion_fiscal', {
        p_sucursal_id: sucursalId,
        p_desde: desde,
        p_hasta: hasta,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar la posición fiscal. Revisá tu conexión e intentá de nuevo.')
      return data as PosicionFiscal
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

export interface MetasGerenciales {
  venta: number | null
  margen_neto: number | null
}

export interface AlertaDetalleItem {
  nombre: string
  valor: number
  detalle: string
}

/**
 * Lista detrás de una alerta (lazy: solo al hacer click). codigo = alerta.codigo.
 *
 * `desde`/`hasta`/`incluirNoEntregados` son los MISMOS del reporte, y no son
 * opcionales de adorno: `productos_sin_costo` suma la venta del período con los
 * estados del toggle, igual que el KPI `ingreso_sin_costo`. Sin ellos la lista
 * sumaba todo el histórico y sólo lo entregado, así que no podía cuadrar con el
 * número de la alerta que la abre (mig 238, #511).
 *
 * Las otras dos alertas son contra el día de hoy y el RPC las ignora a propósito.
 */
export function useAlertaDetalleQuery(
  sucursalId: number | null,
  codigo: string | null,
  desde: string,
  hasta: string,
  incluirNoEntregados: boolean,
  enabled = true,
) {
  return useQuery({
    queryKey: ['alerta-detalle', sucursalId, codigo, desde, hasta, incluirNoEntregados] as const,
    queryFn: async (): Promise<AlertaDetalleItem[]> => {
      const { data, error } = await supabase.rpc('reporte_alerta_detalle', {
        p_sucursal_id: sucursalId,
        p_codigo: codigo,
        p_desde: desde,
        p_hasta: hasta,
        p_incluir_no_entregados: incluirNoEntregados,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el detalle de la alerta. Revisá tu conexión e intentá de nuevo.')
      return (data as AlertaDetalleItem[] | null) ?? []
    },
    enabled: enabled && !!codigo,
    staleTime: 5 * 60 * 1000,
  })
}

/** Metas (objetivos) del mes para una sucursal (null = red). Sólo aplica a meses. */
export function useMetasGerencialQuery(
  sucursalId: number | null,
  periodoMes: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ['metas-gerenciales', sucursalId, periodoMes] as const,
    queryFn: async (): Promise<MetasGerenciales> => {
      let q = supabase.from('metas_gerenciales').select('metrica, valor').eq('periodo', periodoMes as string)
      q = sucursalId == null ? q.is('sucursal_id', null) : q.eq('sucursal_id', sucursalId)
      const { data, error } = await q
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar las metas del mes. Revisá tu conexión e intentá de nuevo.')
      const rows = (data as { metrica: string; valor: number }[] | null) ?? []
      return {
        venta: rows.find((r) => r.metrica === 'venta')?.valor ?? null,
        margen_neto: rows.find((r) => r.metrica === 'margen_neto')?.valor ?? null,
      }
    },
    enabled: enabled && !!periodoMes,
    staleTime: 5 * 60 * 1000,
  })
}

/** Upsert de una meta mensual (admin). Invalida metas tras guardar. */
export function useGuardarMetaMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (vars: { sucursalId: number | null; periodo: string; metrica: 'venta' | 'margen_neto'; valor: number }) => {
      const { error } = await supabase.rpc('guardar_meta_gerencial', {
        p_sucursal_id: vars.sucursalId,
        p_periodo: vars.periodo,
        p_metrica: vars.metrica,
        p_valor: vars.valor,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la meta se guardó. Revisá las metas antes de reintentar.')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['metas-gerenciales'] })
    },
  })
}

/** Análisis narrativo guardado para un mes (escrito por Claude Code). */
export function useAnalisisMensualQuery(
  sucursalId: number | null,
  periodo: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: reporteGerencialKeys.analisis(sucursalId, periodo),
    queryFn: async (): Promise<AnalisisMensual | null> => {
      let q = supabase
        .from('reportes_mensuales')
        .select('sucursal_id, periodo, analisis_md, generado_por, generado_at')
        .eq('periodo', periodo as string)
      q = sucursalId == null ? q.is('sucursal_id', null) : q.eq('sucursal_id', sucursalId)
      const { data, error } = await q.maybeSingle()
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el análisis mensual. Revisá tu conexión e intentá de nuevo.')
      return (data as AnalisisMensual | null) ?? null
    },
    enabled: enabled && !!periodo,
    staleTime: 5 * 60 * 1000,
  })
}
