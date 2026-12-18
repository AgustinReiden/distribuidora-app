/**
 * El rastro de una exportación de datos a un archivo (#1802, H5: SOC 2 CC7.2 / ISO 27001 A.8.15).
 *
 * Toda descarga de datos —un Excel, un PDF, el backup— deja una fila 'EXPORT' en `audit_logs`
 * por la RPC `registrar_exportacion`: quién, en qué sucursal, qué recurso, con qué filtros y
 * cuántas filas. Es el ÚNICO lugar del front que la llama: los que arman archivos
 * (`utils/excel.ts`, `lib/pdf/*`, `useBackup`) pasan por acá.
 *
 * Nunca frena la exportación. Se llama antes de armar el archivo y NO se espera: si la RPC
 * falla (sin red, sesión vencida, un bundle viejo contra una base sin la función), el archivo
 * sale igual y el error va a Sentry. Esperarla tampoco sería mejor: la impresión de comandas
 * abre una ventana (`window.open`) que el navegador bloquea si el clic quedó varios segundos
 * atrás. La promesa que devuelve no se rechaza nunca; existe para los tests.
 */
import { captureException } from '../lib/sentry'
import { errorDeSupabase } from './errorDeSupabase'

export type FormatoExportacion = 'xlsx' | 'pdf' | 'json'

/** Qué se exporta: el que arma la pantalla lo sabe; el que arma el archivo, no. */
export interface Exportacion {
  /**
   * Nombre estable del recurso, en minúsculas y con puntos: 'reporte.ventas_clientes',
   * 'pedidos.hoja_ruta'. Es lo que se busca en la auditoría: no lleva fechas ni ids.
   */
  recurso: string
  /** Los filtros con que se armó (fechas, sucursal, cliente…). Chicos: van a la auditoría. */
  filtros?: Record<string, unknown>
}

export interface RegistroExportacion extends Exportacion {
  formato: FormatoExportacion
  /** Filas de datos del archivo (o pedidos, en un PDF de pedidos). */
  filas: number
}

/** La forma que acepta el server (`registrar_exportacion`): minúsculas, dígitos, `_`, `.` y `-`. */
export const RECURSO_EXPORTACION = /^[a-z0-9][a-z0-9_.-]{0,79}$/

/**
 * Tope de los filtros, en bytes del JSON. El server corta en 4 KB medidos sobre `jsonb::text`,
 * que agrega un espacio después de cada `:` y `,`: con 3 KB acá no se llega nunca.
 */
export const TOPE_FILTROS_BYTES = 3000

/** Cuántos ids de una tanda (pedidos de una hoja de ruta…) se anotan como máximo. */
export const TOPE_IDS = 100

/** Los ids de una tanda, para los filtros: hasta {@link TOPE_IDS}, y cuántos eran. */
export function idsParaAuditoria(ids: ReadonlyArray<unknown>): { ids: unknown[]; cantidad: number } {
  return { ids: ids.slice(0, TOPE_IDS), cantidad: ids.length }
}

/** Los filtros como los recibe la RPC: JSON plano, con el formato del archivo, y chicos. */
export function filtrosParaAuditoria(
  filtros: Record<string, unknown> | undefined,
  formato: FormatoExportacion,
): Record<string, unknown> {
  let plano: unknown = {}
  try {
    // Fechas a texto, undefined afuera, sin funciones ni referencias a objetos de la pantalla.
    plano = JSON.parse(JSON.stringify(filtros ?? {}))
  } catch {
    plano = { filtros_ilegibles: true }
  }
  if (plano === null || typeof plano !== 'object' || Array.isArray(plano)) plano = {}
  const conFormato = { ...(plano as Record<string, unknown>), archivo: formato }
  if (new TextEncoder().encode(JSON.stringify(conFormato)).length > TOPE_FILTROS_BYTES) {
    return { archivo: formato, filtros_truncados: true }
  }
  return conFormato
}

/** Las filas como `integer` de Postgres: entero, no negativo, sin NaN. */
export function filasParaAuditoria(filas: number): number {
  if (!Number.isFinite(filas) || filas < 0) return 0
  return Math.min(Math.trunc(filas), 2_147_483_647)
}

function reportar(error: unknown, recurso: string): void {
  const e = error instanceof Error ? error : new Error(String(error))
  captureException(e, { tags: { area: 'exportacion', recurso } })
}

/**
 * Registra la exportación en la auditoría. No la espera quien llama (`void
 * registrarExportacion(...)`), y nunca se rechaza: un error va a Sentry.
 */
export async function registrarExportacion(registro: RegistroExportacion): Promise<void> {
  const { recurso, formato } = registro
  try {
    if (!RECURSO_EXPORTACION.test(recurso)) {
      throw new Error(`registrar_exportacion: el recurso «${recurso}» no tiene la forma que acepta el server`)
    }
    // Import diferido: los que arman archivos (chunks de PDF y Excel) no cargan el cliente por
    // su cuenta, y si el cliente no se puede crear (un test sin variables de entorno) es un
    // error más que se reporta, no una excepción al importar el módulo.
    const { supabase } = await import('../lib/supabase')
    const { error } = await supabase.rpc('registrar_exportacion', {
      p_recurso: recurso,
      p_filtros: filtrosParaAuditoria(registro.filtros, formato),
      p_filas: filasParaAuditoria(registro.filas),
    })
    // El code (42883, 42501…) viaja en el ErrorDeSupabase, que Sentry guarda con el evento.
    if (error) throw errorDeSupabase(error, 'registrar_exportacion: sin conexión')
  } catch (error) {
    reportar(error, recurso)
  }
}
