/**
 * Transferencias a verificar (ola 3, #1730; decisiones del dueño del 30/11).
 *
 * Todo cobro por transferencia nace «a verificar» (lo pone un trigger en el server). La oficina (admin o
 * encargado) marca cada una «Entró» o «No entró», y si no entró el ADMIN decide quién la debe: el cliente
 * (el cobro se anula y la boleta vuelve a deber) o quien cobró (se le carga en su cuenta de Personal).
 * El aviso sale cuando una lleva `dias_aviso` días o más sin verificar (politicas_comerciales).
 *
 * Decisiones del dueño del 01/12: «quien cobró» es quien registró el cobro; si fue un admin, sólo la
 * puede deber el cliente (R8). Un encargado no marca lo que cobró él (R9). Si después aparece la plata,
 * el admin deshace el «No entró» ya decidido, con motivo (R7).
 *
 * Lo de acá es puro: leer la respuesta de `transferencias_a_verificar()`, los textos y qué botones van.
 * Las reglas las hace cumplir `marcar_transferencia` en el server.
 */

export type EstadoTransferencia = 'a_verificar' | 'entro' | 'no_entro'
export type QuienDebe = 'cliente' | 'chofer'

export interface TransferenciaAVerificar {
  id: number
  fecha: string
  dias: number
  vencida: boolean
  monto: number
  /** Lo que sigue cobrado hoy de esa transferencia (sus pagos vivos). */
  montoVivo: number
  /** Lo que el cliente devolvió sin que se verificara: queda a su favor si la transferencia entra. Sin nada, no viene. */
  montoDevuelto?: number
  /**
   * #1750: lo redondeado en el cobro del reparto de esta transferencia, con su signo (−21: se perdonaron $ 21;
   * +9: el cliente dio $ 9 de más). Si no entró y la debe el cliente, se anula también. 0: sin redondeo.
   */
  redondeoCobro: number
  /** #1750: lo redondeado que ya se anuló al marcarla «No entró · la debe el cliente» (con su signo). */
  redondeoAnulado: number
  pedidos: number[]
  referencia: string | null
  estado: EstadoTransferencia
  decision: QuienDebe | null
  /** R7: el «No entró» que se deshizo porque apareció la plata (la transferencia quedó «Entró»). */
  decisionRevertida: QuienDebe | null
  /** R14: lo que el cargo no siguió porque quien la debe está dado de baja (null: al día). */
  cargoSinAjustar: number | null
  observacion: string | null
  clienteNombre: string
  cobradoPorNombre: string
  /** R8: el cobro lo registró un admin: sólo lo puede deber el cliente. */
  cobradoPorAdmin: boolean
  /** R9: el cobro lo registró quien mira. */
  cobradoPorMi: boolean
  marcadaPorNombre: string | null
  /** Decisión del dueño del 22/12: por qué un admin deshizo el último «Entró», y quién (null: nunca se deshizo). */
  entroDeshechoMotivo: string | null
  entroDeshechoPorNombre: string | null
}

export interface ListaTransferencias {
  diasAviso: number
  vencidas: number
  items: TransferenciaAVerificar[]
}

export const DIAS_AVISO_TRANSFERENCIA_POR_DEFECTO = 3
export const DIAS_AVISO_TRANSFERENCIA_MIN = 1
export const DIAS_AVISO_TRANSFERENCIA_MAX = 60

function numero(v: unknown, siNo = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : siNo
}

function texto(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

function estadoDe(v: unknown): EstadoTransferencia {
  return v === 'entro' || v === 'no_entro' ? v : 'a_verificar'
}

function decisionDe(v: unknown): QuienDebe | null {
  return v === 'cliente' || v === 'chofer' ? v : null
}

/** La respuesta de `transferencias_a_verificar()`, con todo en su tipo. */
export function leerListaTransferencias(data: unknown): ListaTransferencias {
  const d = (data ?? {}) as Record<string, unknown>
  const items = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : []
  return {
    diasAviso: numero(d.dias_aviso, DIAS_AVISO_TRANSFERENCIA_POR_DEFECTO),
    vencidas: numero(d.vencidas),
    items: items.map(i => ({
      id: numero(i.id),
      fecha: String(i.fecha ?? ''),
      dias: numero(i.dias),
      vencida: i.vencida === true,
      monto: numero(i.monto),
      montoVivo: numero(i.monto_vivo),
      montoDevuelto: numero(i.monto_devuelto) || undefined,
      redondeoCobro: numero(i.redondeo_cobro),
      redondeoAnulado: numero(i.redondeo_anulado),
      pedidos: Array.isArray(i.pedidos) ? (i.pedidos as unknown[]).map(p => numero(p)).filter(p => p > 0) : [],
      referencia: texto(i.referencia),
      estado: estadoDe(i.estado),
      decision: decisionDe(i.decision),
      decisionRevertida: decisionDe(i.decision_revertida),
      cargoSinAjustar: i.cargo_sin_ajustar === null || i.cargo_sin_ajustar === undefined ? null : numero(i.cargo_sin_ajustar),
      observacion: texto(i.observacion),
      clienteNombre: texto(i.cliente_nombre) ?? 'Cliente sin nombre',
      cobradoPorNombre: texto(i.cobrado_por_nombre) ?? 'Sin usuario',
      cobradoPorAdmin: i.cobrado_por_admin === true,
      cobradoPorMi: i.cobrado_por_mi === true,
      marcadaPorNombre: texto(i.marcada_por_nombre),
      entroDeshechoMotivo: texto(i.entro_deshecho_motivo),
      entroDeshechoPorNombre: texto(i.entro_deshecho_por_nombre),
    })),
  }
}

/**
 * R14 (decisión del dueño 02/12): a un empleado dado de baja el cargo no se le ajusta. El aviso para el
 * admin, con lo que no siguió (negativo: lo cobrado bajó; positivo: subió).
 */
export function textoCargoSinAjustar(diferencia: number | null, formato: (n: number) => string): string | null {
  if (diferencia === null || diferencia === 0) return null
  return `No se ajustó el cargo: quien la debe está dado de baja (lo cobrado cambió en ${formato(diferencia)}).`
}

/** «Hace 3 días», «Hoy», «Ayer». */
export function textoDias(dias: number): string {
  if (dias <= 0) return 'Hoy'
  if (dias === 1) return 'Ayer'
  return `Hace ${dias} días`
}

/** El aviso de arriba de la lista, o null si no hay ninguna vencida. */
export function textoAvisoTransferencias(vencidas: number, diasAviso: number): string | null {
  if (vencidas <= 0) return null
  const cuantas = vencidas === 1 ? 'Hay 1 transferencia' : `Hay ${vencidas} transferencias`
  const dias = diasAviso === 1 ? '1 día' : `${diasAviso} días`
  return `${cuantas} con ${dias} o más sin verificar. Fijate en el banco si entraron.`
}

/** Rechazó todo antes de que se verificara: si no entró, nadie debe nada; si entró, queda todo a favor. */
export function seDevolvioTodo(t: Partial<Pick<TransferenciaAVerificar, 'montoVivo' | 'montoDevuelto'>>): boolean {
  return t.montoVivo === 0 && (t.montoDevuelto ?? 0) > 0
}

/** Falta mirarla o decidirla (lo mismo que cuenta la base). */
export function estaPendiente(t: Pick<TransferenciaAVerificar, 'estado' | 'decision' | 'montoVivo' | 'montoDevuelto'>): boolean {
  return t.estado === 'a_verificar' || (t.estado === 'no_entro' && t.decision === null && !seDevolvioTodo(t))
}

/** Cómo está, en palabras. */
export function textoEstadoTransferencia(
  t: Pick<TransferenciaAVerificar, 'estado' | 'decision'>
    & Partial<Pick<TransferenciaAVerificar, 'decisionRevertida' | 'montoVivo' | 'montoDevuelto'>>,
): string {
  if (t.estado === 'entro') return t.decisionRevertida ? 'Entró (apareció la plata después del «No entró»)' : 'Entró'
  if (t.estado === 'a_verificar') return 'A verificar'
  if (t.decision === 'cliente') return 'No entró · la debe el cliente'
  if (t.decision === 'chofer') return 'No entró · la debe quien cobró'
  if (seDevolvioTodo(t)) return 'No entró · ya se había devuelto todo: nadie la debe'
  return 'No entró · falta que decida un admin'
}

export interface AccionesTransferencia {
  /** «Entró»: una a verificar (cualquiera de la oficina), o una «No entró» sin decidir (sólo el admin). */
  entro: boolean
  /** «No entró»: una a verificar; el admin, también una «No entró» sin decidir (para decidir). */
  noEntro: boolean
  /** El admin elige quién la debe al marcar «No entró». */
  eligeQuienDebe: boolean
  /** R8: «la debe quien cobró» se ofrece sólo si no la registró un admin. */
  puedeDeberQuienCobro: boolean
  /** R7: «Apareció la plata»: el admin deshace un «No entró» ya decidido. */
  deshacer: boolean
}

type ParaAcciones = Pick<TransferenciaAVerificar, 'estado' | 'decision'>
  & Partial<Pick<TransferenciaAVerificar, 'cobradoPorAdmin' | 'cobradoPorMi' | 'montoVivo' | 'montoDevuelto'>>

/** Qué botones van para esta transferencia y quien mira (decisiones 3 y 5 del 30/11; R7, R8 y R9 del 01/12). */
export function accionesTransferencia(t: ParaAcciones, esAdmin: boolean): AccionesTransferencia {
  const pendienteDeDecidir = t.estado === 'no_entro' && t.decision === null
  // R9: un encargado no marca lo que cobró él.
  const marca = esAdmin || !t.cobradoPorMi
  return {
    entro: marca && (t.estado === 'a_verificar' || (pendienteDeDecidir && esAdmin)),
    noEntro: marca && (t.estado === 'a_verificar' || (pendienteDeDecidir && esAdmin && !seDevolvioTodo(t))),
    eligeQuienDebe: esAdmin && !seDevolvioTodo(t) && (t.estado === 'a_verificar' || pendienteDeDecidir),
    puedeDeberQuienCobro: !t.cobradoPorAdmin,
    deshacer: esAdmin && t.estado === 'no_entro' && t.decision !== null,
  }
}

/**
 * Lo que pasa con cada elección, para que el admin lo lea antes de confirmar.
 *
 * #1750 (decisión del dueño 02/12): si la debe el cliente, se anula también el redondeo del mismo cobro. Debía
 * $ 3.571, pagó $ 2.000 por transferencia y $ 1.550 en efectivo, y se le perdonaron $ 21: vuelve a deber $ 2.021.
 * Si dio $ 9 de más en efectivo, esos $ 9 son suyos y pagan lo que debe, empezando por la boleta más vieja (no
 * siempre la de la transferencia: no se promete cuánto queda debiendo cada boleta).
 */
export function explicacionQuienDebe(
  quien: QuienDebe,
  montoVivo: number,
  cobradoPor: string,
  formato: (n: number) => string,
  redondeoCobro = 0,
): string {
  if (quien === 'cliente') {
    if (redondeoCobro < 0) {
      return `Se anula el cobro de ${formato(montoVivo)} y también el redondeo de ${formato(-redondeoCobro)} de ese cobro: `
        + `la boleta vuelve a deber ${formato(montoVivo - redondeoCobro)}.`
    }
    if (redondeoCobro > 0) {
      return `Se anula el cobro de ${formato(montoVivo)}. Los ${formato(redondeoCobro)} que el cliente dio de más en efectivo `
        + 'dejan de ser redondeo y pagan lo que debe, empezando por la boleta más vieja.'
    }
    return `Se anula el cobro de ${formato(montoVivo)} y la boleta vuelve a deber ese monto.`
  }
  return `Se le carga ${formato(montoVivo)} a ${cobradoPor} en su cuenta de Personal (se descuenta con el sueldo). La boleta sigue cobrada.`
}

/** #1750: el aviso después de «No entró · la debe el cliente», con lo que hizo el server con el redondeo. */
export function textoNoEntroCliente(redondeoAnulado: number, formato: (n: number) => string): string {
  if (redondeoAnulado < 0) {
    return `Se anuló el cobro y el redondeo de ${formato(-redondeoAnulado)}: la boleta vuelve a deber la transferencia más lo redondeado`
  }
  if (redondeoAnulado > 0) {
    return `Se anuló el cobro. Los ${formato(redondeoAnulado)} de más en efectivo pagan lo que debe el cliente, empezando por la boleta más vieja`
  }
  return 'Se anuló el cobro: la boleta vuelve a deber'
}

/** #1750: en la lista, el redondeo que se anuló con «la debe el cliente» (o null si no hubo). */
export function textoRedondeoAnulado(redondeoAnulado: number, formato: (n: number) => string): string | null {
  if (redondeoAnulado < 0) return `También se anuló el redondeo de ${formato(-redondeoAnulado)}.`
  if (redondeoAnulado > 0) return `Los ${formato(redondeoAnulado)} de más en efectivo pasaron a pagar lo que debe el cliente, empezando por la boleta más vieja.`
  return null
}

/** El valor de X que se tipea en /configuracion: entero de 1 a 60, o el motivo del rojo. */
export function errorDeDiasAvisoTransferencia(dias: number | null): string | null {
  if (dias === null || !Number.isFinite(dias)) return 'Escribí cuántos días'
  if (!Number.isInteger(dias)) return 'Va en días enteros'
  if (dias < DIAS_AVISO_TRANSFERENCIA_MIN) return `El mínimo es ${DIAS_AVISO_TRANSFERENCIA_MIN}`
  if (dias > DIAS_AVISO_TRANSFERENCIA_MAX) return `El máximo es ${DIAS_AVISO_TRANSFERENCIA_MAX}`
  return null
}
