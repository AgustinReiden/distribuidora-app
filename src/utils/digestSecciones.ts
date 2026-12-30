/**
 * Catálogo de secciones del digest de Telegram y helpers de presentación (#691).
 *
 * Vive en `utils/` y no en el hook porque es lógica pura y así se testea sin
 * arrastrar el cliente de Supabase (los tests corren sin `.env`).
 *
 * La lista de claves tiene TRES puntas y se mueven juntas:
 *   1. el CHECK `bot_digest_config_secciones_ck` en la base — el gate;
 *   2. `SECCIONES` en `supabase/functions/telegram-digest/secciones.ts` — qué
 *      datos entran realmente al mensaje;
 *   3. `SECCIONES_DIGEST` de acá — cómo se llama cada una en el panel.
 * Cada punta tiene un test con la lista literal: `secciones.test.ts` del lado
 * de la edge function y `digestSecciones.test.ts` de este lado.
 */

/**
 * Las secciones que puede llevar el resumen, con la etiqueta que ve el admin y
 * el rol que la puede recibir (mig 311). La base es la que manda —
 * `digest_secciones_del_rol` rechaza al guardar una sección de otro rol y el
 * listado trae `secciones_permitidas`—; `roles` de acá es sólo para el panel
 * cuando esa lista no viene.
 */
export const SECCIONES_DIGEST = [
  {
    key: 'ventas',
    label: 'Ventas del día',
    detalle: 'Total, pedidos y comparación con el promedio de 7 días',
    roles: ['admin'],
  },
  {
    key: 'top_clientes',
    label: 'Top clientes',
    detalle: 'Los 3 clientes que más compraron',
    roles: ['admin'],
  },
  {
    key: 'top_productos',
    label: 'Top productos',
    detalle: 'Los 3 productos más vendidos',
    roles: ['admin'],
  },
  {
    key: 'stock_critico',
    label: 'Stock crítico',
    detalle: 'Productos por debajo del mínimo',
    roles: ['admin'],
  },
  { key: 'deuda', label: 'Deuda', detalle: 'Vencida y total por cobrar', roles: ['admin'] },
  {
    key: 'pendientes_entrega',
    label: 'Pendientes de entrega',
    detalle: 'Pedidos cargados y sin entregar',
    roles: ['admin'],
  },
  {
    key: 'pendientes_pago',
    label: 'Pendientes de pago',
    detalle: 'Pedidos entregados y sin cobrar',
    roles: ['admin'],
  },
  {
    key: 'recorridos',
    label: 'Recorridos',
    detalle: 'Recorridos del día y paradas',
    roles: ['admin'],
  },
  {
    key: 'rendiciones',
    label: 'Rendiciones',
    detalle: 'Rendiciones sin controlar y la más vieja',
    roles: ['admin'],
  },
  {
    key: 'vencimientos',
    label: 'Lotes por vencer',
    detalle: 'Lotes que vencen dentro del plazo crítico de la sucursal',
    roles: ['admin'],
  },
  {
    key: 'riesgo_preventistas',
    label: 'Clientes atrasados por preventista',
    detalle: 'Cuántos clientes dejaron de comprar en cada cartera y cuánto compraban por mes',
    roles: ['admin'],
  },
  {
    key: 'mis_ventas',
    label: 'Sus ventas',
    detalle: 'Lo que entregó ayer y en lo que va del mes',
    roles: ['preventista'],
  },
  {
    key: 'mis_atrasados',
    label: 'Sus clientes atrasados',
    detalle: 'Los de su cartera que dejaron de comprar, con un botón para ver qué ofrecerles',
    roles: ['preventista'],
  },
  {
    key: 'rutas_abiertas',
    label: 'Rutas que quedaron abiertas',
    detalle: 'De días anteriores, con boletas sin marcar',
    roles: ['admin'],
  },
  {
    key: 'transferencias',
    label: 'Transferencias sin verificar',
    detalle: 'Cuántas son, cuánta plata y la más vieja',
    roles: ['admin'],
  },
] as const

export type SeccionDigestKey = (typeof SECCIONES_DIGEST)[number]['key']

/** Días ISO tal como los guarda `bot_digest_config.dias_semana` (1 = lunes). */
export const DIAS_SEMANA = [
  { iso: 1, corto: 'Lun', largo: 'lunes' },
  { iso: 2, corto: 'Mar', largo: 'martes' },
  { iso: 3, corto: 'Mié', largo: 'miércoles' },
  { iso: 4, corto: 'Jue', largo: 'jueves' },
  { iso: 5, corto: 'Vie', largo: 'viernes' },
  { iso: 6, corto: 'Sáb', largo: 'sábado' },
  { iso: 7, corto: 'Dom', largo: 'domingo' },
] as const

/**
 * Las secciones que el panel le ofrece a una persona. Usa la lista que manda la
 * base (`secciones_permitidas`) y, si no vino, la del catálogo para su rol.
 * Sin rol se asume admin: es lo único que había antes de la mig 311.
 */
export function seccionesParaRol(
  rol: string | null | undefined,
  permitidas?: readonly string[] | null,
): (typeof SECCIONES_DIGEST)[number][] {
  if (permitidas) return SECCIONES_DIGEST.filter((s) => permitidas.includes(s.key))
  const r = rol ?? 'admin'
  return SECCIONES_DIGEST.filter((s) => (s.roles as readonly string[]).includes(r))
}

/** "07:00" a partir de la hora entera que guarda la base. */
export function formatHora(hora: number): string {
  return `${String(hora).padStart(2, '0')}:00`
}

/**
 * Resume los días en una frase corta: "todos los días", "lun a vie", o la
 * lista de abreviaturas. Es lo que se muestra en la fila de la tabla, donde
 * siete casilleros no entran.
 */
export function resumirDias(dias: number[]): string {
  const orden = [...dias].sort((a, b) => a - b)
  if (orden.length === 0) return 'ningún día'
  if (orden.length === 7) return 'todos los días'
  // Los cinco, no cuatro: "lun a jue" escrito "lun a vie" agregaría un día que
  // no eligió.
  if (orden.length === 5 && orden.every((d, i) => d === i + 1)) return 'lun a vie'
  if (orden.length === 2 && orden[0] === 6 && orden[1] === 7) return 'fines de semana'
  return orden.map((d) => DIAS_SEMANA.find((x) => x.iso === d)?.corto ?? d).join(', ')
}

/**
 * Etiqueta de una sección por su clave; la clave cruda si no está en el
 * catálogo. Devolver la clave y no vacío es a propósito: con una fila vieja
 * cuya sección se sacó del catálogo, es mejor que el admin vea algo raro a que
 * la fila parezca tener una sección menos.
 */
export function labelSeccion(key: string): string {
  return SECCIONES_DIGEST.find((s) => s.key === key)?.label ?? key
}

/**
 * Los días en palabras de uso corriente, para frases como "los lunes a las
 * 08:00": "los lunes", "los lunes y jueves", "de lunes a viernes", "todos los
 * días". Distinto de `resumirDias`, que es la versión abreviada de la tabla.
 */
export function describirDias(dias: number[]): string {
  const orden = [...dias].sort((a, b) => a - b)
  if (orden.length === 0) return 'ningún día'
  if (orden.length === 7) return 'todos los días'
  if (orden.length === 5 && orden.every((d, i) => d === i + 1)) return 'de lunes a viernes'
  if (orden.length === 2 && orden[0] === 6 && orden[1] === 7) return 'los fines de semana'
  const nombres = orden.map((d) => DIAS_SEMANA.find((x) => x.iso === d)?.largo ?? String(d))
  if (nombres.length === 1) return `los ${nombres[0]}`
  return `los ${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`
}

/**
 * Frase para el resumen diario de una persona: "No recibe" o "Sí, a las 07:00
 * de lunes a viernes".
 */
export function describirResumenDiario(c: {
  activo: boolean
  hora_local: number
  dias_semana: number[]
}): string {
  if (!c.activo) return 'No recibe'
  const dias = describirDias(c.dias_semana)
  return `Sí, a las ${formatHora(c.hora_local)} ${dias}`
}

/** Frase para el aviso de clientes atrasados: "No" o "Sí, los lunes a las 08:00". */
export function describirAviso(a: { activo: boolean; hora: number; dias: number[] }): string {
  if (!a.activo) return 'No'
  return `Sí, ${describirDias(a.dias)} a las ${formatHora(a.hora)}`
}
