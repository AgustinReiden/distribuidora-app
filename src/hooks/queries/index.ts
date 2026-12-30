/**
 * TanStack Query hooks - Barrel export
 *
 * Estos hooks reemplazan los hooks legacy de useState/useEffect
 * con mejor gestión de cache, optimistic updates y background refetching.
 */

// Productos
export {
  productosKeys,
  useProductosQuery,
  useProductoQuery,
  useMinimosVentaQuery,
  useCrearProductoMutation,
  useActualizarProductoMutation,
  useEliminarProductoMutation,
  useActualizarPreciosMasivoMutation,
  useActualizarMinimoVentaMasivoMutation,
  useActualizarVentaDeAMasivoMutation,
} from './useProductosQuery'
export { catalogoDepositoKeys, useCatalogoDepositoQuery } from './useCatalogoDepositoQuery'
export type {
  ActualizarPreciosMasivoItem,
  ActualizarPreciosMasivoResult,
  ErrorPreciosMasivo,
  ActualizarMinimoVentaMasivoInput,
  ActualizarMinimoVentaMasivoResult,
  ActualizarVentaDeAMasivoInput,
} from './useProductosQuery'

// Categorías
export {
  categoriasKeys,
  useCategoriasQuery,
  useCrearCategoriaMutation,
  useRenombrarCategoriaMutation,
  useEliminarCategoriaMutation,
  useRubrosAMediasQuery,
  useTerminarRubroMutation,
  useImpactoEliminarRubroQuery,
  useToggleCategoriaActivaMutation,
  useSubcategoriasQuery,
  useCrearSubcategoriaMutation,
  useRenombrarSubcategoriaMutation,
  useEliminarSubcategoriaMutation,
} from './useCategoriasQuery'
export type { CategoriaDB, ImpactoEliminarRubro, RubroAMedias } from './useCategoriasQuery'

// Stock de la red (cross-sucursal, solo lectura)
export { stockRedKeys, useStockRedQuery } from './useStockRedQuery'
export type { StockRed, StockRedSucursal } from './useStockRedQuery'

// Marcas (mig 158)
export {
  marcasKeys,
  useMarcasQuery,
  useCrearMarcaMutation,
  useRenombrarMarcaMutation,
  useEliminarMarcaMutation,
  useMetasDeMarcaQuery,
  useToggleMarcaActivaMutation,
  useAsignarMarcaMasivaMutation,
} from './useMarcasQuery'
export type { MarcaDB, AsignarMarcaMasivaArgs } from './useMarcasQuery'

// Catálogo de cargos de compra: conceptos, medidas y medidas por producto (mig 278)
export {
  cargosCatalogoKeys,
  useCargoConceptosQuery,
  useCargoMedidasQuery,
  useProductoMedidasQuery,
  useGuardarProductoMedidasMutation,
} from './useCargosCatalogoQuery'
export type { MedidaProductoInput } from './useCargosCatalogoQuery'

// Encuadres de impuestos internos (mig 277)
export {
  impuestosInternosKeys,
  useCatalogoIIQuery,
  useGuardarEncuadreIIMutation,
  useCambiarAlicuotaIIMutation,
  useCancelarAlicuotaProgramadaMutation,
} from './useImpuestosInternosQuery'
export type { CatalogoII, EncuadreIIInput, CambiarAlicuotaInput } from './useImpuestosInternosQuery'

// Alta de categoría y marca desde la ficha y desde la compra
export { useAsegurarCatalogo } from './useAsegurarCatalogo'
export type { NombresNuevosCatalogo, CatalogoResuelto } from './useAsegurarCatalogo'

// Metas por preventista (migs 159-161)
export {
  metasKeys,
  periodoMensual,
  useAvanceMetasQuery,
  useMetasPreventistaQuery,
  useRendimientoPreventistasQuery,
  // Ojo: `useGuardarMetaMutation` (sin sufijo) ya existe y es el de
  // metas_gerenciales (mig 108). Son cosas distintas.
  useGuardarMetaPreventistaMutation,
  useDesactivarMetaPreventistaMutation,
  useCopiaMetasQuery,
  useCopiarMetasPreventistaMutation,
} from './useMetasPreventistaQuery'
export type {
  TipoMeta,
  EstadoMeta,
  TipoAlcance,
  AlcanceMeta,
  AvanceMeta,
  AvanceMetasResultado,
  MetaPreventista,
  GuardarMetaInput,
  RendimientoPreventista,
  RendimientoResultado,
  RendimientoPorMarca,
  RendimientoPorCategoria,
} from './useMetasPreventistaQuery'

// Clientes
export {
  clientesKeys,
  useClientesQuery,
  useClientesOperativosQuery,
  useClienteQuery,
  useCrearClienteMutation,
  useActualizarClienteMutation,
  useEliminarClienteMutation,
  contarReferenciasDeCliente,
  verificarDuplicadoCliente,
} from './useClientesQuery'

// Politica comercial por sucursal (mig 204)
export {
  usePoliticasComercialesQuery,
  useParametrosVencimientoQuery,
  useActualizarMontoMinimoMutation,
  useActualizarPoliticaMinimoMutation,
  useImpactoMinimoQuery,
  leerMontoMinimoCacheado,
  leerReglaMinimoCacheada,
  POLITICAS_POR_DEFECTO,
  politicasComercialesKeys,
} from './usePoliticasComercialesQuery'
export type { PoliticasComerciales, ImpactoMinimo } from './usePoliticasComercialesQuery'

// Pedidos
export {
  pedidosKeys,
  usePedidosPaginatedQuery,
  usePedidoQuery,
  usePedidosByTransportistaQuery,
  usePedidosByClienteQuery,
  useCrearPedidoMutation,
  useCambiarEstadoMutation,
  useAsignarTransportistaMutation,
  useQuitarPedidoDeRecorridosMutation,
  useVolverPedidoAPendienteMutation,
  usePedidosNoEntregadosQuery,
  usePedidosAsignadosQuery,
  useEntregasMasivasMutation,
  useCancelarPedidoMutation,
  useRevertirCancelacionMutation,
  useCambiarClientePedidoMutation,
  usePedidosNoPagadosQuery,
  usePedidosParaEntregaYPagoQuery,
  usePagosMasivosMutation,
  useEntregaYPagoMasivosMutation,
} from './usePedidosQuery'
export type { PaginatedResult, ResultadoEntregaYPagoMasivo } from './usePedidosQuery'
export { usePedidoStatsQuery, EMPTY_PEDIDO_STATS_SUMMARY } from './usePedidoStatsQuery'
export type { PedidoStatsBucket, PedidoStatsSummary } from './usePedidoStatsQuery'

// Usuarios
export {
  usuariosKeys,
  useUsuariosQuery,
  useUsuarioQuery,
  useUsuariosByRolQuery,
  useTransportistasQuery,
  usePreventistasQuery,
  usePreventistasAsignablesQuery,
  useVendedoresComisionablesQuery,
  usePerfilRolesQuery,
  useAsignarPerfilRolesMutation,
  useActualizarUsuarioMutation,
  useToggleUsuarioActivoMutation,
} from './useUsuariosQuery'

// Compras
export {
  comprasKeys,
  useComprasQuery,
  useComprasTransferenciasQuery,
  useCompraQuery,
  useTraerCompraFresca,
  useComprasByProveedorQuery,
  useCargosPlantillaProveedorQuery,
  useComprasMismaFacturaQuery,
  useRegistrarCompraMutation,
  useActualizarCompraMutation,
  useAnularCompraMutation,
  useCambiarProveedorCompraMutation,
} from './useComprasQuery'
export type { ActualizarCompraItemsInput, CambiarProveedorCompraInput, CompraMismaFactura } from './useComprasQuery'

// Escáner de facturas: equivalencias proveedor → producto (mig 292)
export {
  escaneoKeys,
  useCandidatosEscaneoQuery,
  useRegistrarEquivalenciasMutation,
} from './useEscaneoQuery'
export type { CandidatosEscaneo } from './useEscaneoQuery'

// Proveedores
export {
  proveedoresKeys,
  useProveedoresQuery,
  useProveedoresActivosQuery,
  useProveedorQuery,
  useCrearProveedorMutation,
  useActualizarProveedorMutation,
  useToggleProveedorActivoMutation,
  useEliminarProveedorMutation,
} from './useProveedoresQuery'

// Mermas
export {
  mermasKeys,
  useRegistrarMermaMutation,
} from './useMermasQuery'

// Reporte de mermas agregado en la base (mig 226)
export {
  mermasReporteKeys,
  fetchReporteMermas,
  fetchReporteMermasCompleto,
  useMermasReporteQuery,
  LIMITE_DETALLE_MERMAS,
  MERMAS_PAGE_SIZE,
} from './useMermasReporteQuery'
export type {
  ReporteMermas,
  MermaMotivoReporte,
  MermaDetalle,
  TotalesMermasReporte,
} from './useMermasReporteQuery'

// Cambios de productos cliente↔depósito
export {
  cambiosProductosKeys,
  useRegistrarCambioProductoMutation,
  useCrearPedidoCambioEnRutaMutation,
  useCompletarCambioParadaMutation,
  useCambiosProductosClienteQuery,
} from './useCambiosProductosQuery'
export type { RegistrarCambioInput, CompletarCambioParadaInput, CambioProductoCliente } from './useCambiosProductosQuery'

// Grupos de Precio Mayorista
export {
  gruposPrecioKeys,
  useGruposPrecioQuery,
  usePricingMapQuery,
  useCrearGrupoPrecioMutation,
  useActualizarGrupoPrecioMutation,
  useEliminarGrupoPrecioMutation,
  useToggleGrupoPrecioActivoMutation,
  useGruposPrecioPorProductoQuery,
  useActualizarPrecioEscalaMutation,
  // Gestión desde la ficha del producto
  useAgregarProductoACondicionMutation,
  useQuitarProductoDeCondicionMutation,
  useCrearEscalaMutation,
  useActualizarEscalaMutation,
  useEliminarEscalaMutation,
  useCrearCondicionParaProductoMutation,
  useConsolidarCondicionesMutation,
} from './useGruposPrecioQuery'
export type {
  ActualizarPrecioEscalaInput,
  CrearEscalaInput,
  ActualizarEscalaInput,
  CrearCondicionParaProductoInput,
  ConsolidarCondicionesInput,
} from './useGruposPrecioQuery'
// Lista de precios en PDF: lectura en el momento, sin caché.
export { fetchDatosListaPrecios } from './listaPrecios'

// No entregados por motivo y barrida (migs 142-144)
export { noEntregadosKeys, useCanceladosEnRepartoQuery, useNoEntregadosQuery, usePedidosSinResolverQuery } from './useNoEntregadosQuery'
export type { NoEntregadosResumen, NoEntregadoFila, PedidoSinResolver } from './useNoEntregadosQuery'

// Panel "Mis entregas": el día a día del preventista (mig 179)
export {
  jornadasKeys,
  useJornadasPreventistaQuery,
  useJornadaDetalleQuery,
} from './useJornadasPreventistaQuery'
export type {
  JornadasResultado,
  ResumenDia,
  PedidoDelDia,
  SalvedadResumen,
  PendientesResumen,
} from './useJornadasPreventistaQuery'

// Comisiones variables (migs 148-150)
export {
  comisionesKeys,
  useCalcularComisionesQuery,
  useComisionReglasQuery,
  useGuardarComisionReglaMutation,
  useDesactivarComisionReglaMutation,
} from './useComisionesQuery'
export type {
  ComisionesResultado,
  ComisionPreventista,
  ComisionPorOrigen,
  ComisionRegla,
  OrigenComision,
  GuardarComisionReglaInput,
} from './useComisionesQuery'

// Zonas estandarizadas
export {
  zonasKeys,
  useZonasEstandarizadasQuery,
  usePreventistaZonasQuery,
  useCrearZonaMutation,
  useDueniosZonasQuery,
  useSimularAsignacionZonaMutation,
  useAsignarPreventistaZonaMutation,
  useRenombrarZonaMutation,
  useEliminarZonaMutation,
  useToggleZonaActivaMutation,
} from './useZonasQuery'
export type { ZonaDB, ResultadoAsignacionZona } from './useZonasQuery'

// Depósito de la sucursal (origen/cierre de rutas)
export {
  depositoKeys,
  DEPOSITO_DEFAULT,
  useDepositoCoords,
  useSetDepositoMutation,
  destinoKeys,
  useDestinoCoords,
  useSetDestinoMutation,
} from './useDepositoQuery'
export type { DepositoCoords } from './useDepositoQuery'

// Recorrido activo del transportista (para la ruta real)
export {
  recorridoActivoKeys,
  useRecorridoActivoQuery,
} from './useRecorridoActivoQuery'
export type { RecorridoActivo } from './useRecorridoActivoQuery'

// Recorrido vigente de un transportista+fecha (para editar la ruta del día)
export {
  recorridoExistenteKeys,
  useRecorridoExistenteQuery,
} from './useRecorridoExistenteQuery'
export type { RecorridoExistente } from './useRecorridoExistenteQuery'

// Rutas en curso del transportista (para avisar que ya hay una en otra fecha)
export { rutasEnCursoKeys, useRutasEnCursoQuery, useRutasEnCursoMultiQuery } from './useRutasEnCursoQuery'
export type { RutaEnCurso } from './useRutasEnCursoQuery'

// Reasignar una ruta ya armada a otro transportista (mig 172)
export { useCambiarTransportistaRutaMutation } from './useCambiarTransportistaRutaMutation'
export type { CambiarTransportistaRutaInput } from './useCambiarTransportistaRutaMutation'

// Recorridos de una fecha con paradas completas (para re-descargar la hoja de ruta)
export {
  recorridosHojaRutaKeys,
  useRecorridosHojaRutaQuery,
} from './useRecorridosHojaRutaQuery'
export type { RecorridoHojaRuta } from './useRecorridosHojaRutaQuery'

// Sucursales (el flujo viejo de transferencias fue reemplazado por movimientos)
export {
  sucursalesKeys,
  useSucursalesQuery,
} from './useTransferenciasQuery'

// Movimientos entre sucursales (con aprobación, mig 076;
// descuento preventivo de stock + editar/cancelar, mig 139)
export {
  movimientosKeys,
  MOVIMIENTOS_PAGE_SIZE,
  useMovimientosQuery,
  useMovimientoItemsQuery,
  useCrearMovimientoMutation,
  useAceptarMovimientoMutation,
  useDenegarMovimientoMutation,
  useCancelarMovimientoMutation,
  useEditarMovimientoMutation,
} from './useMovimientosQuery'
export type {
  EstadoMovimiento,
  MovimientoSucursalDB,
  MovimientoItemDB,
  MovimientosFiltros,
  ResolucionItem,
} from './useMovimientosQuery'

// Notificaciones (campanita DB-backed, mig 076)
export {
  useNotificacionesQuery,
  useMarcarNotificacionLeidaMutation,
  useMarcarTodasNotificacionesLeidasMutation,
} from './useNotificacionesQuery'
export type { NotificacionDB } from './useNotificacionesQuery'

// Sustitucion de regalos en promociones (mig 058)
export { useSustituirRegaloMutation, useDividirRegaloMutation } from './useSustituirRegaloMutation'

// Anulacion de salvedades (mig 244, #621)
export { useAnularSalvedadMutation, useAnularSalvedadSoloMarcaMutation } from './useAnularSalvedadMutation'
// Lista paginada, KPIs y resolución de salvedades
export {
  useSalvedadesQuery,
  useEstadisticasSalvedadesQuery,
  useResolverSalvedadMutation,
  salvedadesKeys,
  SALVEDADES_PAGE_SIZE,
} from './useSalvedadesQuery'
export type { SalvedadesFiltros, PaginaSalvedades } from './useSalvedadesQuery'
// Cierre en lote del atraso de salvedades (#1198)
export {
  useCerrarSalvedadesEnLoteMutation,
  useConteoCierreEnLoteQuery,
} from './useCierreSalvedadesEnLote'
export type { ResultadoCierreEnLote } from './useCierreSalvedadesEnLote'
// Reporte de rechazos (#1198)
export { useRechazosReporteQuery, rechazosReporteKeys } from './useRechazosReporteQuery'
export type { ReporteRechazos } from './useRechazosReporteQuery'
// Reporte de bonificaciones
export { useBonificacionesReporteQuery, bonificacionesReporteKeys } from './useBonificacionesReporteQuery'
export type { ReporteBonificaciones } from './useBonificacionesReporteQuery'

// Métricas
export {
  metricasKeys,
  useMetricasQuery,
  useReportePreventistasQuery,
  useInvalidateMetricas,
} from './useMetricasQuery'

// Estado de resultados mensual (#1269)
export { estadoResultadosKeys, useEstadoResultadosQuery } from './useEstadoResultadosQuery'

// Reportes Gerenciales (dashboard vivo + análisis mensual, mig 095)
export {
  reporteGerencialKeys,
  useReporteGerencialQuery,
  useReporteCombosQuery,
  useReporteCombosRotacionQuery,
  useAnalisisMensualQuery,
  useMetasGerencialQuery,
  useGuardarMetaMutation,
  useAlertaDetalleQuery,
} from './useReporteGerencialQuery'
export type {
  ReporteGerencial,
  ReporteKpis,
  ReporteMes,
  ReporteVendedor,
  ReporteCategoria,
  ReporteProducto,
  ReporteCliente,
  ReporteCobranza,
  MermaMotivo,
  BonifPromo,
  ReporteCombos,
  ComboReporte,
  ComboProductoReporte,
  ComboPeriodoReporte,
  ReporteCombosRotacion,
  ComboRotacion,
  ComboRotacionProducto,
  Alerta,
  MetasGerenciales,
  AlertaDetalleItem,
  AnalisisMensual,
} from './useReporteGerencialQuery'

// Geolocalización de preventistas (panel admin)
export {
  geolocalizacionKeys,
  useGeolocalizacionPreventistasQuery,
} from './useGeolocalizacionPreventistasQuery'
export type {
  GpsStatus,
  UltimaUbicacion,
  PreventistaResumen,
  PedidoConGps,
  VisitaConGps,
  GeolocalizacionPanelData,
} from './useGeolocalizacionPreventistasQuery'

// Visitas (ping de preventista a cliente)
export {
  visitasKeys,
  useVisitasHoyQuery,
  useRegistrarVisitaMutation,
} from './useVisitasQuery'
export type { VisitaHoy, RegistrarVisitaInput } from './useVisitasQuery'

// Promociones
export {
  promocionesKeys,
  usePromoMapQuery,
  usePromoCuposQuery,
  usePromocionesListQuery,
  useCrearPromocionMutation,
  useActualizarPromocionMutation,
  useEliminarPromocionMutation,
  useTogglePromocionActivaMutation,
  usePromoUnidadesEntregadasQuery,
  usePromoAcumuladoresMapQuery,
  usePromoAcumuladorQuery,
  usePedidoSustitucionesQuery,
  contarReferenciasDePromocion,
} from './usePromocionesQuery'
export { useSimularSalvedadPromoImpactoQuery } from './useSimularSalvedadQuery'
export type { PromoImpactoSalvedad } from './useSimularSalvedadQuery'
export { useSimularSalvedadesPromoImpactoQuery } from './useSimularSalvedadesQuery'
export type { RegaloSimulado, SalvedadSimulada } from './useSimularSalvedadesQuery'
export { useSimularSalvedadesComboImpactoQuery } from './useSimularSalvedadComboQuery'
export type { SalvedadComboSimulada } from './useSimularSalvedadComboQuery'
export type { PromocionConDetalles, PromocionFormInput, ReferenciasPromocionCount } from './usePromocionesQuery'

// Notas de Crédito
export {
  notasCreditoKeys,
  useNotasCreditoByCompraQuery,
  useNotasCreditoResumenQuery,
  useRegistrarNotaCreditoMutation,
  useAnularNotaCreditoCompraMutation,
} from './useNotasCreditoQuery'
export type { NCResumen } from './useNotasCreditoQuery'

// Rendicion del dia (helper para pagos masivos)
export {
  rendicionCerradaKeys,
  useRendicionCerradaQuery,
  useControlRendicionCerradoQuery,
} from './useRendicionCerradaQuery'

// Cajas sin cerrar de la sucursal (aviso del tablero y de Rendiciones)
export { cajasSinCerrarKeys, useCajasSinCerrarQuery } from './useCajasSinCerrarQuery'

// Bot Telegram - Vinculación
export {
  botVinculacionKeys,
  useGenerarCodigoVinculacionBot,
} from './useBotVinculacion'
export type { CodigoVinculacionResult } from './useBotVinculacion'

// Bot Telegram - Vista admin (Phase 4 task 4.2)
export {
  botAdminKeys,
  useBotVinculadosQuery,
  useBotAuditLogQuery,
  useBotAuditSummaryQuery,
  useBotDigestsEnviadosQuery,
  useToggleBotUsuarioMutation,
} from './useBotAdmin'
export type {
  BotVinculado,
  BotAuditEvent,
  BotAuditPorTipo,
  BotAuditPorPerfil,
  BotAuditToolTop,
  BotAuditSummary,
  BotDigestEnviado,
  BotAuditFilters,
  BotToggleUsuarioInput,
  BotToggleUsuarioResult,
} from './useBotAdmin'

// Bot Telegram - Configuración del digest por admin
export {
  botDigestConfigKeys,
  DIAS_SEMANA,
  SECCIONES_DIGEST,
  formatHora,
  labelSeccion,
  resumirDias,
  useBotDigestConfigQuery,
  useGuardarBotDigestConfigMutation,
  useGuardarAvisoAtrasadosMutation,
} from './useBotDigestConfig'
export type {
  AvisoAtrasadosConfig,
  BotDigestConfig,
  GuardarAvisoAtrasadosInput,
  GuardarConfigDigestInput,
  SeccionDigestKey,
} from './useBotDigestConfig'

// Deudores en mora (cuenta corriente)
export { useDeudoresMoraQuery } from './useDeudoresMoraQuery'
export type { DeudorMora } from './useDeudoresMoraQuery'

// Gastos, vehículos y rubros (entrega 1 del módulo de gastos)
export {
  GASTO_COLUMNAS,
  gastosKeys,
  useGastosDelMesQuery,
  useKmDelGastoQuery,
  useRendicionesCerradasQuery,
  useGuardarGastoMutation,
  useAnularGastoMutation,
} from './useGastosQuery'
export {
  vehiculosKeys,
  useVehiculosQuery,
  useGuardarVehiculoMutation,
  useRegistrarKmMutation,
  useCorregirLecturaKmMutation,
  useVehiculoFichaQuery,
} from './useVehiculosQuery'
export type { GuardarVehiculoInput, FichaVehiculoDatos } from './useVehiculosQuery'
export {
  rubrosGastoKeys,
  useRubrosGastoQuery,
  useGuardarRubroGastoMutation,
} from './useRubrosGastoQuery'
export type { GuardarRubroGastoInput } from './useRubrosGastoQuery'
// Las boletas pendientes de un cliente (la imputación a mano y el adelanto contra una boleta, #1721)
export { usePedidosParaImputarQuery } from './useImputarCreditoQuery'
// Personal: empleados, arreglos de sueldo y su cuenta corriente (entrega 3 de gastos)
export {
  personalKeys,
  usePersonalQuery,
  useCuentaEmpleadoQuery,
  useEmpleadosParaElegirQuery,
  useClienteAdmiteAdelantoQuery,
  useGuardarEmpleadoMutation,
  useGuardarArregloMutation,
  useDarDeBajaEmpleadoMutation,
  useReactivarEmpleadoMutation,
  useRegistrarMovimientoEmpleadoMutation,
  useRevertirMovimientoEmpleadoMutation,
  useVistaPreviaLiquidacionQuery,
  useLiquidacionQuery,
  useLiquidarEmpleadoMutation,
  useAnularLiquidacionMutation,
} from './usePersonalQuery'
export { sucursalesActivasKeys, useSucursalesActivasQuery } from './useSucursalesActivasQuery'
export type { SucursalActiva } from './useSucursalesActivasQuery'
