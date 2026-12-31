/**
 * La parada del chofer (pantalla nueva): qué se deja, cuánto se cobra, qué se manda y cómo se cuenta.
 *
 * Son cuentas sin pantalla ni red. El servidor vuelve a hacerlas al recibir la parada (`terminar_parada`): acá se hacen
 * para decirlas ANTES de terminar. Con una promoción o un combo de por medio el total es una estimación, y la pantalla
 * lo dice.
 */
import { MOTIVOS_NO_ENTREGA, LABEL_MOTIVO, type MotivoNoEntrega } from '../constants/motivosNoEntrega'
import { planCobroReparto } from './cobroReparto'
import { formatPrecio } from './formatters'
import { parsearFranjas } from './horariosCliente'

// -------------------------------------------------------------------- lo que viene del servidor (mi_reparto)
export interface RenglonParada { id: number; producto: string; cantidad: number; precio: number; regalo: boolean; con_promo: boolean }
export interface PromoParada { compra: number; bonif: number; ventas: number[]; regalos: number[] }
export interface CanjeParada { retira: string | null; retira_cantidad: number; deja: string | null; deja_cantidad: number; observaciones: string | null }
export interface DetalleParada {
  direccion: string | null; aclaracion: string | null; telefono: string | null; latitud: number | null; longitud: number | null
  horario: string | null; nota: string | null; canal: string; tipo_factura: string
  total: number; pagado: number
  /** De una parada terminada: lo que la boleta tenía pago antes. */
  pagado_antes?: number | null
  cargo_envio?: number
  /** Los que llevaba, también si ya se rechazó alguno entero. */
  renglones: RenglonParada[]
  promos?: PromoParada[]
  canje: CanjeParada | null
}
export type FormaCobro = 'efectivo' | 'transferencia' | 'cheque' | 'tarjeta'
export type MotivoRenglon = 'rechazo' | 'roto' | 'vencido' | 'falto'
export interface NoEntregado { pedido_item_id: number; cantidad: number; motivo: MotivoRenglon }
export interface CobroEnvio { tipo: 'pago' | 'queda_debiendo' | 'en_hoja' | 'nada'; metodos?: Array<{ forma_pago: FormaCobro; monto: number }> }
export interface Visto { boletas: Array<{ pedido_id: number; total: number; renglones: Array<{ id: number; cantidad: number }> | null }>; pagos: number[] }
export interface EstadoCobro {
  /** Uno que no está acá es el de un cobro al que ya no le queda ningún pago (`_parada_cobro_estado`): ver `cobroSinPagos`. */
  estado: 'cobrado' | 'para_revisar' | 'descartado' | 'queda_debiendo' | 'en_hoja' | 'nada' | (string & {})
  monto?: number; cobro_id?: number; revisar_id?: number; motivos?: string[]; resuelto_motivo?: string
}
const COBRO_EN_PIE: readonly string[] = ['cobrado', 'para_revisar', 'descartado', 'queda_debiendo', 'en_hoja', 'nada']
/** La oficina le sacó los pagos: esa plata ya no está cargada. */
export const cobroSinPagos = (c: EstadoCobro | null | undefined): boolean => c != null && !COBRO_EN_PIE.includes(c.estado)
export interface Propuesta { pedido_id: number; resultado: 'entregado' | 'no_entregado'; motivo: MotivoNoEntrega | null; nota: string | null; no_entregado: NoEntregado[]; cobro: CobroEnvio }
export interface EnvioParada extends Propuesta { recorrido_id: number; terminada_at: string; visto: Visto }
export type MotivoCorreccion = 'plata' | 'mercaderia' | 'no_se_entrego' | 'si_se_entrego' | 'no_era_esta' | 'otra'
export interface CorreccionParada { id?: number; estado: 'pendiente' | 'aceptada' | 'rechazada'; motivo: MotivoCorreccion; nota: string | null; propuesta: Propuesta | null; resuelto_motivo?: string | null }
export interface ParadaReparto {
  pedido_id: number; recorrido_id: number; orden: number | null; estado_entrega: string | null
  cliente_id: number; cliente_nombre: string; estado: string | null
  cobrables: Array<{ pedido_id: number; fecha: string; debe: number }>
  visto: Visto; detalle: DetalleParada
  parada_id: number | null; resultado: 'entregado' | 'no_entregado' | null; terminada_at?: string | null
  entrega: 'aplicada' | 'ya_estaba' | 'sin_aplicar' | 'descartada' | null
  cobro: EstadoCobro | null
  cargado: { motivo: MotivoNoEntrega | null; nota: string | null; no_entregado: NoEntregado[]; cobro: CobroEnvio } | null
  correccion: CorreccionParada | null
  /** La oficina la sacó de la hoja después de que salió. Lo pone el teléfono: la base deja de traerla. */
  sacada?: boolean
}

// -------------------------------------------------------------------- lo que el chofer va marcando
export type Resto = '' | 'debe' | Exclude<FormaCobro, 'efectivo'>
export interface Borrador {
  rechazo: Record<number, number>
  falto: Record<number, number>
  /** Lo que rechazó de ese renglón está roto o vencido. */
  como: Record<number, 'roto' | 'vencido'>
  efectivo: number
  otro: number
  /** Escribió cuánto va de la otra forma: ya no se completa solo. */
  tocado: boolean
  resto: Resto
  hoja: boolean
  motivo: '' | MotivoNoEntrega
  nota: string
}
export const borradorVacio = (): Borrador => ({ rechazo: {}, falto: {}, como: {}, efectivo: 0, otro: 0, tocado: false, resto: '', hoja: false, motivo: '', nota: '' })
export const NOMBRE_FORMA: Record<FormaCobro, string> = { efectivo: 'Efectivo', transferencia: 'Transferencia', cheque: 'Cheque', tarjeta: 'Tarjeta' }
/** Los del dibujo, en su orden y con sus palabras. */
export const MOTIVOS_DE_LA_PARADA: ReadonlyArray<{ valor: MotivoNoEntrega; label: string }> =
  (['cerrado', 'ausente', 'sin_dinero', 'cliente_rechaza', 'direccion_incorrecta', 'clima', 'otro'] as const)
    .map(v => ({ valor: v, label: v === 'sin_dinero' ? 'No tenía plata' : MOTIVOS_NO_ENTREGA.find(m => m.valor === v)!.label }))
const rotuloMotivo = (m: string): string => MOTIVOS_DE_LA_PARADA.find(x => x.valor === m)?.label ?? LABEL_MOTIVO[m] ?? m

/** $ 54.000, y $ 54.000,50 si tiene centavos. */
export const plata = (n: number): string => formatPrecio(n).replace(/,00$/, '')
/** 17:20, como en la hoja: `formatHora` da «05:20 p. m.». */
export const hora = (cuando: string): string => new Date(cuando).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires' })
const centavos = (n: number): number => Math.round(n * 100) / 100
const suma = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0)

// -------------------------------------------------------------------- qué deja
export const esValeBlanco = (p: ParadaReparto): boolean => p.detalle.tipo_factura === 'VB'
export const esCanje = (p: ParadaReparto): boolean => p.detalle.canal === 'cambio' && p.detalle.canje != null
const deVenta = (p: ParadaReparto): RenglonParada[] => p.detalle.renglones.filter(r => !r.regalo)
export const sacado = (d: Borrador, id: number): number => (d.rechazo[id] ?? 0) + (d.falto[id] ?? 0)

/** Los regalos que se pierden por lo que no se deja, por renglón. */
export function regalosPerdidos(p: ParadaReparto, d: Borrador): Record<number, number> {
  const perdidos: Record<number, number> = {}
  const regalos = p.detalle.renglones.filter(r => r.regalo)
  const ventas = p.detalle.renglones.filter(r => !r.regalo && r.con_promo)
  // Sin las reglas de la promoción, la proporción con la que salió.
  const promos: PromoParada[] = p.detalle.promos?.length ? p.detalle.promos
    : regalos.length && ventas.length ? [{ compra: suma(ventas.map(v => v.cantidad)) / suma(regalos.map(r => r.cantidad)), bonif: 1, ventas: ventas.map(v => v.id), regalos: regalos.map(r => r.id) }] : []
  for (const promo of promos) {
    const lleva = suma(p.detalle.renglones.filter(r => promo.ventas.includes(r.id)).map(r => r.cantidad))
    const deja = lleva - suma(promo.ventas.map(id => sacado(d, id)))
    if (deja === lleva || !(promo.compra > 0)) continue
    const da = (n: number): number => Math.floor(n / promo.compra + 1e-9) * promo.bonif
    const suyos = regalos.filter(r => promo.regalos.includes(r.id))
    // Como registrar_salvedad: nunca más de lo que esto hizo perder, ni más de lo que sobra.
    let faltan = Math.max(Math.min(suma(suyos.map(r => r.cantidad)) - da(deja), da(lleva) - da(deja)), 0)
    for (const r of [...suyos].reverse()) {
      const saca = Math.min(r.cantidad - (perdidos[r.id] ?? 0), faltan)
      if (saca > 0) { perdidos[r.id] = (perdidos[r.id] ?? 0) + saca; faltan -= saca }
    }
  }
  return perdidos
}

// -------------------------------------------------------------------- cuánto es
/** El total de la boleta con todo lo que llevaba (el envío incluido). */
function totalEntero(p: ParadaReparto): number {
  if (p.parada_id == null) return p.detalle.total
  return centavos(suma(p.detalle.renglones.map(r => r.cantidad * r.precio)) + (p.detalle.cargo_envio ?? 0))
}
/** Lo que tenía pago antes de esta parada. */
function pagadoAntes(p: ParadaReparto): number {
  if (p.parada_id == null) return p.detalle.pagado
  if (p.detalle.pagado_antes != null) return p.detalle.pagado_antes
  return Math.max(p.detalle.pagado - (p.cobro?.estado === 'cobrado' ? p.cobro.monto ?? 0 : 0), 0)
}

export interface CuentaParada {
  /** El total de la boleta con lo que se deja. */
  total: number
  /** Lo que hay que cobrar de esta boleta: 0 si es un vale blanco o ya estaba paga. */
  falta: number
  /** Unidades que llevaba y que deja, sin los regalos. */
  lleva: number
  deja: number
  /** No deja nada: es una parada sin entregar. */
  nada: boolean
  /** Hay una promoción o un combo de por medio y no se deja todo: el total lo confirma la oficina. */
  estimado: boolean
  /** Lo que había pagado de más, por lo que no se le dejó. */
  pagoDeMas: number
}
export function cuentaDe(p: ParadaReparto, d: Borrador = borradorVacio()): CuentaParada {
  const ventas = deVenta(p)
  const lleva = suma(ventas.map(r => r.cantidad))
  const deja = lleva - suma(ventas.map(r => sacado(d, r.id)))
  const total = centavos(totalEntero(p) - suma(ventas.map(r => sacado(d, r.id) * r.precio)))
  const antes = pagadoAntes(p)
  return {
    total, lleva, deja,
    falta: esValeBlanco(p) || esCanje(p) ? 0 : Math.max(centavos(total - antes), 0),
    nada: lleva > 0 && deja === 0,
    estimado: ventas.some(r => r.con_promo && sacado(d, r.id) > 0),
    pagoDeMas: esValeBlanco(p) ? 0 : Math.max(centavos(antes - total), 0),
  }
}

const viejas = (p: ParadaReparto): ParadaReparto['cobrables'] => p.cobrables.filter(b => b.pedido_id !== p.pedido_id)
/** Lo que el cliente debe de otras boletas que se pueden cobrar en la puerta. Las que le lleva hoy (`deHoy`) no son de antes. */
export const deudaDeAntes = (p: ParadaReparto, deHoy: ReadonlySet<number> = new Set()): number => centavos(suma(viejas(p).filter(b => !deHoy.has(b.pedido_id)).map(b => b.debe)))

export function metodosDe(d: Borrador): Array<{ forma_pago: FormaCobro; monto: number }> {
  const m: Array<{ forma_pago: FormaCobro; monto: number }> = []
  if (d.efectivo > 0) m.push({ forma_pago: 'efectivo', monto: centavos(d.efectivo) })
  if (d.otro > 0 && d.resto !== '' && d.resto !== 'debe') m.push({ forma_pago: d.resto, monto: centavos(d.otro) })
  return m
}
export interface Reparto { debe: number; redondeo: number; aLoViejo: number; aFavor: number }
/** Qué pasa con lo que pagó: lo que queda debiendo, el redondeo, lo que va a otras boletas y lo que queda a favor. */
export function repartoDe(p: ParadaReparto, d: Borrador, margen: number): Reparto {
  const { falta } = cuentaDe(p, d)
  if (falta === 0 || d.hoja) return { debe: 0, redondeo: 0, aLoViejo: 0, aFavor: 0 }
  const plan = planCobroReparto([{ id: String(p.pedido_id), falta }], viejas(p).map(b => ({ id: String(b.pedido_id), falta: b.debe })),
    metodosDe(d).map(m => ({ formaPago: m.forma_pago, monto: m.monto })), margen)
  return {
    debe: plan.quedaDebiendo, redondeo: plan.redondeo, aFavor: plan.aFavor,
    aLoViejo: centavos(suma(plan.pedazos.filter(x => x.boletaId !== String(p.pedido_id)).map(x => x.monto))),
  }
}

// -------------------------------------------------------------------- lo que se manda
export function propuestaDe(p: ParadaReparto, d: Borrador): Propuesta {
  if (d.motivo) {
    return { pedido_id: p.pedido_id, resultado: 'no_entregado', motivo: d.motivo, nota: d.nota.trim() || null, no_entregado: [], cobro: { tipo: 'nada' } }
  }
  const no: NoEntregado[] = []
  for (const r of deVenta(p)) {
    if (d.rechazo[r.id] > 0) no.push({ pedido_item_id: r.id, cantidad: d.rechazo[r.id], motivo: d.como[r.id] ?? 'rechazo' })
    if (d.falto[r.id] > 0) no.push({ pedido_item_id: r.id, cantidad: d.falto[r.id], motivo: 'falto' })
  }
  const metodos = metodosDe(d)
  const cobro: CobroEnvio = cuentaDe(p, d).falta === 0 ? { tipo: 'nada' } : d.hoja ? { tipo: 'en_hoja' } : metodos.length ? { tipo: 'pago', metodos } : { tipo: 'queda_debiendo' }
  return { pedido_id: p.pedido_id, resultado: 'entregado', motivo: null, nota: null, no_entregado: no, cobro }
}
/** Qué dice que estuvo mal, según qué cambió de lo que había cargado. */
export function motivoDeCorreccion(antes: Propuesta, ahora: Propuesta): MotivoCorreccion {
  if (ahora.resultado === 'no_entregado') return 'no_se_entrego'
  if (antes.resultado === 'no_entregado') return 'si_se_entrego'
  return JSON.stringify(ahora.no_entregado) !== JSON.stringify(antes.no_entregado) ? 'mercaderia' : 'plata'
}
export const envioDe = (p: ParadaReparto, d: Borrador, cuando: Date): EnvioParada =>
  ({ ...propuestaDe(p, d), recorrido_id: p.recorrido_id, terminada_at: cuando.toISOString(), visto: p.visto })

/** Lo que se había cargado, otra vez como borrador: para mostrarlo y para corregir a partir de ahí. */
export function borradorDe(x: Omit<Propuesta, 'pedido_id' | 'resultado'> & { resultado: Propuesta['resultado'] | null }): Borrador {
  const d = borradorVacio()
  if (x.resultado === 'no_entregado') return { ...d, motivo: x.motivo ?? 'otro', nota: x.nota ?? '' }
  for (const n of x.no_entregado ?? []) {
    const donde = n.motivo === 'falto' ? d.falto : d.rechazo
    donde[n.pedido_item_id] = (donde[n.pedido_item_id] ?? 0) + n.cantidad
    if (n.motivo === 'roto' || n.motivo === 'vencido') d.como[n.pedido_item_id] = n.motivo
  }
  const otro = x.cobro.metodos?.find(m => m.forma_pago !== 'efectivo')
  return {
    ...d, efectivo: suma((x.cobro.metodos ?? []).filter(m => m.forma_pago === 'efectivo').map(m => m.monto)),
    otro: otro?.monto ?? 0, tocado: true, hoja: x.cobro.tipo === 'en_hoja',
    resto: otro ? otro.forma_pago as Resto : x.cobro.tipo === 'queda_debiendo' ? 'debe' : '',
  }
}

// -------------------------------------------------------------------- cómo se cuenta
export interface Linea { titulo: string; dato: string; tono?: 'aviso' | 'mal' }
const unidades = (n: number): string => `${n} ${n === 1 ? 'fardo' : 'fardos'}`
const minuscula = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

/** Los renglones de «Vas a anotar» y de una parada terminada. */
export function lineasDe(p: ParadaReparto, d: Borrador, margen: number, terminada = false): Linea[] {
  if (esCanje(p) && !d.motivo) {
    const c = p.detalle.canje!
    return [{ titulo: terminada ? 'Retiraste' : 'Retirás', dato: `${c.retira_cantidad} de ${c.retira ?? 'producto'}` }, { titulo: terminada ? 'Dejaste' : 'Dejás', dato: `${c.deja_cantidad} de ${c.deja ?? 'producto'}` }]
  }
  if (d.motivo) {
    return [
      { titulo: terminada ? 'No entregada' : 'No se entrega', dato: rotuloMotivo(d.motivo) + (d.nota ? `: ${d.nota}` : ''), tono: 'mal' },
      { titulo: 'El pedido', dato: d.motivo === 'cliente_rechaza' ? 'Vuelve al depósito. Lo decide la oficina' : 'Va de nuevo mañana' },
    ]
  }
  const c = cuentaDe(p, d)
  const r = repartoDe(p, d, margen)
  const perdidos = regalosPerdidos(p, d)
  const lineas: Linea[] = [{ titulo: terminada ? 'Entregado' : 'Entregás', dato: c.deja === c.lleva ? `Todo: ${unidades(c.lleva)}` : `${c.deja} de ${unidades(c.lleva)}` }]
  for (const x of p.detalle.renglones) {
    if (perdidos[x.id] > 0) lineas.push({ titulo: 'Se pierde el regalo, vuelve al depósito', dato: `${perdidos[x.id]} de ${x.producto}`, tono: 'aviso' })
    if (d.rechazo[x.id] > 0) lineas.push({ titulo: 'Rechazó, vuelve al depósito', dato: `${d.rechazo[x.id]} de ${x.producto}${d.como[x.id] ? `, ${d.como[x.id]}` : ''}`, tono: 'aviso' })
    if (d.falto[x.id] > 0) lineas.push({ titulo: 'Faltó en el camión', dato: `${d.falto[x.id]} de ${x.producto}`, tono: 'aviso' })
  }
  if (esValeBlanco(p)) lineas.push({ titulo: 'Cobro', dato: 'Vale blanco: no se cobra' })
  else if (c.falta === 0) {
    lineas.push({ titulo: 'Cobro', dato: 'Ya estaba paga' })
    if (c.pagoDeMas > 0) lineas.push({ titulo: 'Había pagado de más', dato: `${plata(c.pagoDeMas)}. Lo resuelve la oficina`, tono: 'aviso' })
  } else if (d.hoja) lineas.push({ titulo: 'Cobro', dato: `Anotalo en la hoja: son ${plata(c.falta)}`, tono: 'aviso' })
  else {
    for (const m of metodosDe(d)) lineas.push({ titulo: m.forma_pago === 'efectivo' ? 'En efectivo' : m.forma_pago === 'transferencia' ? 'Dice que transfirió' : NOMBRE_FORMA[m.forma_pago], dato: plata(m.monto) })
    if (r.redondeo !== 0) lineas.push({ titulo: 'Redondeo', dato: `${r.redondeo > 0 ? '+' : '−'} ${plata(Math.abs(r.redondeo))}` })
    if (r.aLoViejo > 0) lineas.push({ titulo: 'Paga de lo que debía', dato: plata(r.aLoViejo) })
    if (r.aFavor > 0) lineas.push({ titulo: 'Le queda a favor', dato: plata(r.aFavor) })
    if (r.debe > 0) lineas.push({ titulo: 'Queda debiendo', dato: plata(r.debe), tono: 'aviso' })
  }
  if (c.estimado) lineas.push({ titulo: 'Había una promoción', dato: 'La oficina confirma el total' })
  return lineas
}

/** En un renglón: para la lista y para contar una corrección. */
export function enCorto(p: ParadaReparto, d: Borrador, margen: number): string {
  if (d.motivo) return rotuloMotivo(d.motivo) + (d.nota ? `: ${d.nota}` : '')
  if (esCanje(p)) return 'Cambio hecho'
  const c = cuentaDe(p, d)
  const partes = [
    c.deja < c.lleva ? `dejó ${c.deja} de ${unidades(c.lleva)}` : '',
    esValeBlanco(p) ? 'vale blanco' : c.falta === 0 ? 'ya estaba paga' : d.hoja ? 'el cobro está en la hoja' : '',
    ...(c.falta > 0 && !d.hoja ? metodosDe(d).map(m => `${plata(m.monto)} en ${minuscula(NOMBRE_FORMA[m.forma_pago])}`) : []),
    repartoDe(p, d, margen).debe > 0 ? `debe ${plata(repartoDe(p, d, margen).debe)}` : '',
  ].filter(Boolean).join(', ')
  return partes.charAt(0).toUpperCase() + partes.slice(1)
}

/** Lo que tiene que volver al depósito de las paradas terminadas, sumado por producto. */
export function vuelveAlDeposito(terminadas: ReadonlyArray<{ parada: ParadaReparto; borrador: Borrador }>): Array<{ producto: string; cantidad: number }> {
  const total = new Map<string, number>()
  const va = (producto: string, n: number): void => { if (n > 0) total.set(producto, (total.get(producto) ?? 0) + n) }
  for (const { parada: p, borrador: d } of terminadas) {
    if (esCanje(p)) {
      const c = p.detalle.canje!
      if (d.motivo) va(c.deja ?? 'Producto', c.deja_cantidad)
      else va(`${c.retira ?? 'Producto'} (del cambio)`, c.retira_cantidad)
      continue
    }
    const perdidos = regalosPerdidos(p, d)
    for (const r of p.detalle.renglones) {
      if (d.motivo) va(r.producto, r.cantidad)
      else if (r.regalo) va(r.producto, perdidos[r.id] ?? 0)
      else va(r.producto + (d.como[r.id] ? ` (${d.como[r.id]})` : ''), d.rechazo[r.id] ?? 0)
    }
  }
  return [...total].map(([producto, cantidad]) => ({ producto, cantidad }))
}

/** «Atiende de 8 a 13 y 17 a 21». El texto libre va como está. */
export function atiende(horario: string | null): string | null {
  if (!horario) return null
  const hora = (h: string): string => h.replace(/^0(?=\d)/, '').replace(/:00$/, '')
  const franjas = parsearFranjas(horario)
  return `Atiende de ${franjas.length ? franjas.map(f => `${hora(f.apertura)} a ${hora(f.cierre)}`).join(' y ') : horario}`
}
