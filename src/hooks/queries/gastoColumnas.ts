/**
 * Columnas de `Gasto` a mano: un `*` no distingue lo que la tabla sume mañana.
 * Vive aparte para que `useGastosQuery` y `useVehiculosQuery` (la ficha del
 * vehículo lee gastos) la compartan sin importarse entre sí.
 *
 * Va como suma de literales y no como `[...].join(',')`: el gate de embeds
 * (#1256, src/test/embedsRepo.test.ts) lee el select del código y no evalúa un
 * join, así que lo daría por no resuelto.
 */
export const GASTO_COLUMNAS =
  'id,sucursal_id,compartido,fecha,rubro_id,monto_total,comprobante,' +
  'comprobante_numero,alicuota_iva,iva,percepcion_iva,percepcion_iibb,' +
  'otros_impuestos,neto,costo,vehiculo_id,litros,mes_imputado,' +
  'repartir_meses,mes_fin,origen_pago,observacion,creado_por,anulado_at,' +
  'created_at,updated_at,rendicion_transportista_id,rendicion_fecha,empleado_id,' +
  'rubro:gasto_rubros(id,nombre,grupo,pide_litros_km),' +
  'reparto:gasto_repartos(sucursal_id,porcentaje),' +
  'vehiculo:vehiculos(id,patente,descripcion)'
