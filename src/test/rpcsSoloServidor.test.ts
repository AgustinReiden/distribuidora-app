import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * El front no llama RPCs que `authenticated` no puede ejecutar.
 *
 * Una función de `public` sin EXECUTE para `authenticated` es de servidor
 * (bot, cron, CI con service_role) o no la llama nadie. Si el front la llama,
 * falla en runtime con 42501 para TODOS los roles, y nada lo ve antes: el
 * nombre de la RPC es un string, `tsc` no lo mira y los tests mockean
 * `supabase.rpc`. Pasó con `useRecorridos.crearRecorrido`, que siguió
 * apuntando a `crear_recorrido` después de que la mig 314 (#1009) la revocara
 * (#1019).
 *
 * La lista son las funciones que una migración le revocó a `authenticated`. Al
 * revocar otra, sumala acá en el mismo PR; al devolverle el GRANT (con un guard
 * de rol, si es DEFINER), sacala.
 */
const RPCS_SIN_EXECUTE_PARA_AUTHENTICATED: Record<string, string> = {
  // mig 314 (#1009): sin caller en la app.
  crear_recorrido: 'mig 314, borrada en la ola 3 (Rut-B10)',
  crear_rendicion_por_fecha: 'mig 314, borrada en #1368',
  obtener_estadisticas_rendiciones: 'mig 314, borrada en #1368',
  pedido_bundle_para_promo: 'mig 314',
  puede_leer_pedido: 'mig 314',
  // mig 314: sólo CI, con service_role (scripts/check-*.mjs).
  auditoria_permisos_execute: 'mig 314',
  auditoria_funciones_costo_sin_valuacion: 'mig 314',
  auditoria_funciones_stock_sin_origen: 'mig 314',
  auditoria_definer_sin_rol: 'mig 314',
  // #1020: sólo CI.
  auditoria_predicado_pedidos: '#1020',
  // #1048: dejaban suplantar a un admin / guard que no se ejecutaba; sin caller.
  registrar_ingreso_sucursal: '#1048, borrada en #1475',
  registrar_transferencia: '#1048, borrada en #1108',
  cerrar_recorridos_vencidos: '#1048',
  // #1048: helper de las RPCs de comisiones, sólo lo llaman DEFINER.
  comision_regla_alcanzable: '#1048',
  // #1056: un transportista borraba el orden de otro; sin caller.
  limpiar_orden_entrega: '#1056, borrada en #1313',
  // #1076: borrada (DROP), bajaba stock sin app.stock_origen; sin caller.
  descontar_stock_atomico: '#1076',
  // #1097: helpers de servidor de la huella lote -> linea; solo los llaman
  // actualizar_pedido_items, sustituir_regalo_pedido y dividir_regalo_pedido.
  _foto_huella_lineas: '#1097',
  _rehacer_huella_lineas: '#1097',
  // #1090: pura de servidor de la cantidad de corte; solo la llaman
  // actualizar_pedido_items, dividir_regalo_pedido y el gate de paridad
  // (scripts/espejo-cadena-regalo.mjs, con service_role).
  regalo_cantidad_base: '#1090',
  // #1325: la conversión de una cadena; sólo la llaman las funciones del server
  // y el gate de paridad (scripts/espejo-cadena-regalo.mjs, con service_role).
  regalo_cantidad_tras_eslabon: '#1325',
  // #1300: el conteo del cupo de una promo. Sólo lo llaman los triggers del
  // límite y `promos_cupo`, que es la que el front sí puede llamar.
  regalo_usos_de_linea: '#1300',
  _promo_usos: '#1300',
  // #1135: sólo CI, con service_role (scripts/check-grants-tablas.mjs).
  auditoria_grants_tablas: '#1135',
  // cargo_1_base (#1220): puras del cargo de envío, sólo las llaman las RPCs
  // DEFINER y el gate de paridad (scripts/espejo-cargo-envio.mjs, con
  // service_role); el front tiene su espejo en src/utils/montoMinimo.ts. Y el
  // estado con que nace un pedido, que sólo lo llaman las RPCs de alta.
  cargo_envio_pedido_puro: 'cargo_1_base',
  cargo_envio_desglose: 'cargo_1_base',
  cargo_tras_edicion: 'cargo_1_base',
  _cargo_envio_estado_alta: 'cargo_1_base',
  // #1262: la Red de los reportes; sólo la llaman los reportes DEFINER.
  _sucursales_red: '#1262',
  // #1250: sólo CI, con service_role (scripts/check-fechas-utc.mjs).
  auditoria_fechas_utc: '#1250',
  // mig 415 (#1291): sólo CI, con service_role (scripts/check-rpcs-definer.mjs).
  auditoria_rpcs_definer: 'mig 415',
  auditoria_funciones_modo_regalo_vivo: '#1330',
  auditoria_reportes_join_interno: '#1330',
  auditoria_comision_mes_cerrado: '#1330',
  // #1490: sólo CI, con service_role (scripts/check-rol-sin-activo.mjs).
  auditoria_rol_sin_activo: '#1490',
  // cobros_1 y cobros_2 (#1249, #1246): helpers de las RPCs de pago, sólo los
  // llaman las DEFINER. El front cobra por registrar_pagos_pedido, el wrapper.
  _forma_pago_de_cobro: 'cobros_1',
  registrar_pagos_pedido_impl: 'cobros_2',
  // cobros_3 (#1248): el excedente al cambiar el cliente y la foto de la
  // rendición; los llaman cambiar_cliente_pedido y las RPCs de rendición.
  _pagos_excedente_a_favor: 'cobros_3',
  _rendicion_pagos: 'cobros_3',
  _rendicion_entregas: 'cobros_3',
  _rendicion_tomar_foto: 'cobros_3',
  // #1468: el monto de un cobro (sin NaN, al centavo); lo llaman los FIFO, el
  // cobro de boleta y la imputación de un crédito, todas DEFINER.
  _monto_de_cobro: '#1468',
  // gastos_1 (gastos 1/5): la expansión por mes la consume el estado de
  // resultados desde el server; la cuota es su pura (el front tiene
  // cuotaDeGasto en src/utils/gastos.ts); y el chequeo de "todas las
  // sucursales" sólo lo llaman guardar_gasto y anular_gasto.
  gastos_por_mes: 'mig 411_gastos_1',
  _gasto_cuota: 'mig 411_gastos_1',
  _tiene_todas_las_sucursales: 'mig 411_gastos_1',
  // gastos_3 (gastos 2/5): el cuerpo de guardar_gasto y anular_gasto, que
  // también llama confirmar_rendicion desde el cierre, y la clave y el lock de
  // una rendición.
  _guardar_gasto: 'mig 413_gastos_3',
  _anular_gasto: 'mig 413_gastos_3',
  _rendicion_clave: 'mig 413_gastos_3',
  _rendicion_bloquear: 'mig 413_gastos_3',
  // 07-4: el cuerpo de registrar_compra_completa, que ahora es el envoltorio con la clave.
  _registrar_compra_completa: 'mig 604_compra_clave_del_alta',
  // gastos_4 (gastos 3/5): quién ve a un empleado, su forma en JSON y la
  // conciliación de su cuenta, que sólo llaman las RPCs de Personal y los dos
  // triggers; y esos triggers, que no tienen EXECUTE para nadie.
  _empleado_visible: '430_gastos_4',
  _empleado_json: '430_gastos_4',
  _cuenta_empleado_conciliar: '430_gastos_4',
  pagos_cuenta_empleado: '430_gastos_4',
  gastos_cuenta_empleado: '430_gastos_4',
  // gastos_5 (gastos 4/5): la comisión por línea, los períodos, lo que entra en
  // una liquidación y de qué plata sale el pago, que sólo llaman sus RPCs;
  // personal_por_mes, para el estado de resultados (#1269); y las dos guardas,
  // que no tienen EXECUTE para nadie.
  _comision_lineas: '437_gastos_5',
  _empleado_dia_de_entrega: '437_gastos_5',
  _periodo_que_contiene: '437_gastos_5',
  _empleado_ultima_hasta: '437_gastos_5',
  _empleado_periodo_siguiente: '437_gastos_5',
  _liquidacion_sueldo_propuesto: '437_gastos_5',
  _liquidacion_lineas: '437_gastos_5',
  _liquidacion_json: '437_gastos_5',
  _liquidacion_resumen_json: '437_gastos_5',
  _movimiento_origen_json: '437_gastos_5',
  _pago_de_rendicion: '437_gastos_5',
  personal_por_mes: '437_gastos_5',
  // El aguinaldo y los premios del mes: la llama _eerr_periodo.
  _aguinaldo_premios_por_mes: '621_personal_aguinaldo_y_premios',
  empleado_arreglos_periodo_cerrado: '437_gastos_5',
  empleados_periodo_cerrado: '437_gastos_5',
  // gastos_6: lo que vio el modal, que sólo llaman confirmar_rendicion y
  // resolver_rendicion; y la guarda de los gastos de una resolución, que no
  // tiene EXECUTE para nadie.
  _rendicion_cambio_visto: '446_gastos_6',
  rendicion_faltantes_guarda_gasto: '446_gastos_6',
  // #1520: sólo CI, con service_role (scripts/check-integridad.mjs y
  // scripts/check-locks.mjs).
  auditoria_nan: '#1520',
  auditoria_locks: '#1520',
  // #1515 (PRM-3): borrada (DROP); ninguna pantalla la usaba y en modo A
  // descontaba el regalo dos veces.
  ajustar_stock_promocion_completo: '#1515, borrada',
  // #1545 y #1562: el piso de la fecha de carga, que llaman las RPCs DEFINER de gastos y personal.
  _fecha_carga_validar_piso: '490',
  _fecha_carga_piso: '#1562',
  _fecha_rendicion_validar_piso: '#1562',
  // #1553 (mig 510): la hora de captura de un GPS; sólo la llaman
  // registrar_geolocalizacion_pedido y registrar_visita_cliente, que son DEFINER.
  _gps_hora_de_captura: '510',
  // 1561-b10 y 1596-b10 (plan #1603): la retención de avisos y auditoría; sólo la
  // llama scripts/purgar-retencion.mjs, con service_role.
  purgar_retencion: 'NNN_usuarios_sucursal_default_y_retencion',
  // Ola 3 (#1730): la plata en un mensaje; sólo la llaman confirmar_rendicion y resolver_rendicion.
  _plata_texto: '565_ola3_efectivo_contado',
  _rendicion_motivo_negativo: '565_ola3_efectivo_contado',
  // #1799 (H2): las auditorías de integridad las corren el CI y el cron con
  // service_role; el front no las llama.
  auditoria_sucursal_cruzada: '602_hardening_rpcs_sucursal',
  auditoria_integridad: '602_hardening_rpcs_sucursal',
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(__dirname, '..')

function listarArchivos(dir: string, acc: string[] = []): string[] {
  for (const nombre of fs.readdirSync(dir)) {
    const ruta = path.join(dir, nombre)
    if (fs.statSync(ruta).isDirectory()) {
      if (nombre === 'node_modules' || nombre === '__tests__' || nombre === 'test') continue
      listarArchivos(ruta, acc)
    } else if (/\.(ts|tsx|js|jsx)$/.test(nombre) && !/\.(test|spec)\./.test(nombre)) {
      acc.push(ruta)
    }
  }
  return acc
}

describe('src/: RPCs sin EXECUTE para authenticated', () => {
  it('ningún archivo del front las llama por supabase.rpc', () => {
    const llamadas: string[] = []
    for (const archivo of listarArchivos(SRC)) {
      const texto = fs.readFileSync(archivo, 'utf8')
      for (const m of texto.matchAll(/\.rpc\(\s*['"`]([a-z0-9_]+)['"`]/g)) {
        const rpc = m[1]
        if (rpc in RPCS_SIN_EXECUTE_PARA_AUTHENTICATED) {
          llamadas.push(`${path.relative(SRC, archivo)} → ${rpc} (${RPCS_SIN_EXECUTE_PARA_AUTHENTICATED[rpc]})`)
        }
      }
    }
    expect(
      llamadas,
      'El front llama una RPC que authenticated no puede ejecutar: falla con 42501 para todos los roles',
    ).toEqual([])
  })
})
