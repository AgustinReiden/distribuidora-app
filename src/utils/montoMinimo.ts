/**
 * Compra mínima en $ por pedido.
 *
 * Espejo EXACTO de `pedido_incumple_minimo` (mig 205). La regla vive en la base
 * para que valga en todos los caminos de alta, pero tiene que estar también acá:
 * si sólo viviera en SQL, un pedido cargado sin señal se aceptaría en el
 * teléfono, el preventista se iría del comercio, y el rechazo llegaría horas
 * después al sincronizar — quedando como una operación fallida en IndexedDB que
 * nadie mira. Es el mismo criterio que ya se usa para el mínimo por producto
 * (mig 147): validar en la base Y avisar antes de confirmar.
 *
 * Si cambiás esta regla, cambiá también `pedido_incumple_minimo`.
 */
import { formatCurrency } from './formatters'
import { redondearSQL } from './calculations'

/**
 * El total que se compara, al centavo: el server lo ve en `numeric` y el front suma doubles
 * (4.35 × 100 da 434.99999999999994 y «< 435» bloquearía un pedido que el server acepta, 1598-b1).
 * Con el redondeo de Postgres (`redondearSQL`, medio hacia afuera), no con `Math.round`: en un
 * medio (1.005) el server sube y `Math.round` baja.
 */
const alCentavo = (total: number): number => (Number.isFinite(total) ? redondearSQL(total, 2) : 0)

/** Un pedido que da exactamente el mínimo pasa. */
export function cumpleMontoMinimo(total: number, minimo: number): boolean {
  if (!Number.isFinite(minimo) || minimo <= 0) return true // 0 = sin política
  return alCentavo(total) >= minimo
}

/**
 * Motivo del rechazo, o null si el pedido está bien.
 *
 * Devuelve el texto ya armado (con los dos montos) porque sale por caminos
 * donde nadie va a ir a buscar cuál era el mínimo.
 */
export function motivoMontoMinimo(total: number, minimo: number): string | null {
  if (cumpleMontoMinimo(total, minimo)) return null
  const faltante = minimo - alCentavo(total)
  return (
    `El pedido no alcanza la compra mínima de ${formatCurrency(minimo)}. ` +
    `Faltan ${formatCurrency(faltante)}.`
  )
}

/**
 * Compra mínima con cargo de envío (mig 389, #1220).
 *
 * Tres modos, que se eligen en /configuracion:
 *   - 'bloquear': bajo `montoMinimo` el pedido se rechaza (lo de la mig 205).
 *   - 'cargo':    bajo `montoMinimo` el pedido entra y paga `cargoEnvio`.
 *   - 'escalas':  bajo `montoMinimo` se rechaza; desde ahí y hasta
 *                 `montoEnvioGratis` entra y paga `cargoEnvio`; desde
 *                 `montoEnvioGratis`, ni se rechaza ni se cobra.
 *
 * Espejo de `pedido_incumple_minimo` y `pedido_cargo_envio`. Si cambiás una
 * regla, cambiá la otra. El `total` que reciben es la suma de los ítems, SIN el
 * cargo: el servidor decide el cargo y lo suma al guardar.
 */
export type ModoMinimoPedido = 'bloquear' | 'cargo' | 'escalas'

export interface ReglaMinimoPedido {
  modo: ModoMinimoPedido
  montoMinimo: number
  montoEnvioGratis: number
  cargoEnvio: number
}

/**
 * Techo de la compra mínima, contra un error de tipeo (1596-b3, #1596; decisión del
 * dueño D36). Espejo del CHECK `politicas_monto_minimo_pedido_techo` y de las RPC
 * `actualizar_politica_minimo_pedido` y `actualizar_monto_minimo_pedido`.
 */
export const MONTO_MINIMO_TECHO = 99_999_999

export const REGLA_MINIMO_POR_DEFECTO: ReglaMinimoPedido = {
  modo: 'bloquear',
  montoMinimo: 0,
  montoEnvioGratis: 0,
  cargoEnvio: 0,
}

/** La regla a partir de los campos de la política comercial de la sucursal. */
export function reglaMinimoDe(politicas: {
  montoMinimoPedido: number
  modoMinimoPedido: ModoMinimoPedido
  montoEnvioGratis: number
  cargoEnvioPedido: number
}): ReglaMinimoPedido {
  return {
    modo: politicas.modoMinimoPedido,
    montoMinimo: politicas.montoMinimoPedido,
    montoEnvioGratis: politicas.montoEnvioGratis,
    cargoEnvio: politicas.cargoEnvioPedido,
  }
}

/** Motivo del rechazo según el modo, o null si el pedido puede cargarse. */
export function motivoRechazoMinimo(total: number, regla: ReglaMinimoPedido): string | null {
  if (regla.modo === 'cargo') return null
  return motivoMontoMinimo(total, regla.montoMinimo)
}

/** Cargo de envío que le toca a un pedido nuevo (0 si ninguno). */
export function cargoEnvioPedido(total: number, regla: ReglaMinimoPedido): number {
  const t = alCentavo(total)
  if (t <= 0) return 0 // sin productos no hay envío que cobrar
  if (!(regla.cargoEnvio > 0)) return 0
  if (regla.modo === 'cargo') {
    return regla.montoMinimo > 0 && t < regla.montoMinimo ? regla.cargoEnvio : 0
  }
  if (regla.modo === 'escalas') {
    return t >= regla.montoMinimo && t < regla.montoEnvioGratis ? regla.cargoEnvio : 0
  }
  return 0
}

/** Cuánto falta para no pagar envío, o null si el pedido no lo paga. */
export function faltanteParaEnvioGratis(total: number, regla: ReglaMinimoPedido): number | null {
  if (cargoEnvioPedido(total, regla) <= 0) return null
  const umbral = regla.modo === 'cargo' ? regla.montoMinimo : regla.montoEnvioGratis
  return Math.max(umbral - alCentavo(total), 0)
}

/*
 * Edición, desglose y venta sin cargo.
 *
 * Espejo de las funciones SQL `cargo_*` de `394_cargo_1_base` (gate:
 * `cargoEnvio.espejo.json`, que corren este archivo y el SQL con los mismos
 * casos). Si cambiás una, cambiá la otra y sumá el caso.
 */
export type CargoEnvioEstado = 'no_aplica' | 'cobrado' | 'gratis' | 'bonificado'
export type DecisionEnvio = 'cobrar' | 'no_cobrar'

/** Desde qué total no se paga envío: el mínimo en `cargo`, el "gratis" en `escalas`. */
export function umbralEnvioGratis(regla: ReglaMinimoPedido): number {
  if (regla.modo === 'cargo') return regla.montoMinimo
  if (regla.modo === 'escalas') return regla.montoEnvioGratis
  return 0
}

/** ¿La política de la sucursal cobra envío en algún caso? */
export function politicaCobraCargo(regla: ReglaMinimoPedido): boolean {
  return (
    (regla.modo === 'cargo' || regla.modo === 'escalas') &&
    regla.cargoEnvio > 0 &&
    umbralEnvioGratis(regla) > 0
  )
}

/** `debajo` ⇔ 0 < total < umbral. El total 0 (sin productos) cuenta como `arriba`. */
export function franjaCargo(total: number, regla: ReglaMinimoPedido): 'debajo' | 'arriba' {
  const t = alCentavo(total)
  return t > 0 && t < umbralEnvioGratis(regla) ? 'debajo' : 'arriba'
}

/**
 * El cargo de un pedido tras editarle los ítems.
 *
 * Sólo se reconsidera si el total cruza la franja: sin cruce, el pedido conserva
 * lo que ya tenía (aunque el costo del envío haya cambiado desde entonces). Con
 * cruce, sólo se decide si hay algo para agregar o para sacar: subir sin cargo
 * queda `gratis` y bajar ya pagando queda igual, para todos. Si no, el
 * preventista no decide (debajo cobra el costo vigente, arriba queda gratis) y
 * admin y encargado sí: sin decisión el pedido queda como está y se pide una
 * (`requiereDecision`); "cobrar" hacia arriba conserva el cargo del pedido.
 *
 * `totalViejo` y `totalNuevo` son totales de PRODUCTOS, sin el cargo: para el
 * pedido guardado, `ventaDePedido(pedido)`. Un pedido que queda sin productos
 * (`totalNuevo <= 0`) nunca paga envío: queda `gratis` con cargo 0, sea quien
 * sea el que edita y haya o no decisión (spec §9); sólo lo frenan antes un
 * `no_aplica` o una política que no cobra.
 */
export function cargoTrasEdicion(a: {
  estado: CargoEnvioEstado
  cargoActual: number
  totalViejo: number
  totalNuevo: number
  regla: ReglaMinimoPedido
  esPreventista: boolean
  decision: DecisionEnvio | null
}): { cargo: number; estado: CargoEnvioEstado; requiereDecision: boolean } {
  const igual = { cargo: a.cargoActual, estado: a.estado, requiereDecision: false }
  if (a.estado === 'no_aplica' || !politicaCobraCargo(a.regla)) return igual

  if (!(a.totalNuevo > 0)) return { cargo: 0, estado: 'gratis', requiereDecision: false }

  const nueva = franjaCargo(a.totalNuevo, a.regla)
  if (franjaCargo(a.totalViejo, a.regla) === nueva) return igual

  const gratis = { cargo: 0, estado: 'gratis' as const, requiereDecision: false }
  // Con cruce, sólo se decide cuando hay algo para sacar o para agregar.
  if (nueva === 'arriba') {
    // (a) Sube sin cargo (gratis o bonificado): no hay envío que sacar.
    if (!(a.cargoActual > 0)) return gratis
    // (c) Sube con cargo: el preventista no decide; el admin lo saca o lo deja
    // con el cargo del pedido (no el vigente: dejar no es volver a cobrar).
    if (a.esPreventista || a.decision === 'no_cobrar') return gratis
    if (a.decision === 'cobrar') return { cargo: a.cargoActual, estado: 'cobrado', requiereDecision: false }
    return { ...igual, requiereDecision: true }
  }
  // (b) Baja ya pagando (p. ej. tras cambiar el umbral): no hay envío que agregar.
  if (a.cargoActual > 0) return igual
  // (d) Baja sin cargo: el preventista cobra el vigente; el admin decide.
  if (a.esPreventista || a.decision === 'cobrar') {
    return { cargo: a.regla.cargoEnvio, estado: 'cobrado', requiereDecision: false }
  }
  if (a.decision === 'no_cobrar') return { cargo: 0, estado: 'bonificado', requiereDecision: false }
  return { ...igual, requiereDecision: true }
}

const redondear2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100

/**
 * Neto e IVA de un cargo de envío. El cargo es precio final: en FC el IVA es el
 * 21 % incluido; en ZZ todo es neto; el vale blanco (VB) no lleva nada.
 */
export function cargoDesglose(
  cargo: number,
  tipoFactura: string | null | undefined,
): { neto: number; iva: number } {
  if (!(cargo > 0) || tipoFactura === 'VB') return { neto: 0, iva: 0 }
  if (tipoFactura !== 'FC') return { neto: redondear2(cargo), iva: 0 }
  const neto = redondear2(cargo / 1.21)
  return { neto, iva: redondear2(cargo - neto) }
}

/** Lo vendido en productos: el total sin el cargo de envío. */
export function ventaDePedido(p: { total: number; cargo_envio?: number | null }): number {
  return Math.max(p.total - (p.cargo_envio ?? 0), 0)
}

const ETIQUETA_ESTADO_ENVIO: Record<CargoEnvioEstado, string> = {
  cobrado: 'Cobrado',
  gratis: 'Gratis',
  bonificado: 'Bonificado',
  no_aplica: 'No aplica',
}

/**
 * Cómo se lee el estado del cargo de envío (`pedidos.cargo_envio_estado`), p. ej.
 * en el historial del pedido (#1231). Un valor que no es un estado va tal cual.
 */
export function etiquetaEstadoEnvio(estado: string): string {
  return Object.prototype.hasOwnProperty.call(ETIQUETA_ESTADO_ENVIO, estado)
    ? ETIQUETA_ESTADO_ENVIO[estado as CargoEnvioEstado]
    : estado
}

/** El envío efectivamente cobrado en un pedido: `total - ventaDePedido` (0 si no hay). */
export function cargoEfectivoDePedido(p: { total: number; cargo_envio?: number | null }): number {
  return p.total - ventaDePedido(p)
}

/*
 * Excepciones a la compra mínima y al cargo de envío (#1656, decisión del dueño D4a).
 *
 * Capa ENCIMA de las reglas de arriba: no cambia ninguna función espejada de SQL
 * (`cargoEnvio.espejo.json`), decide cuándo no se aplican. Espejo de lo que hace
 * `crear_pedido_completo` (y el bot, `crear_pedido_completo_bot`):
 *   - Por cliente: `clientes.sin_compra_minima` y `clientes.sin_cargo_envio`, por separado.
 *     Sólo las cambia el admin.
 *   - Por venta: el admin, al cargar el pedido, lo exceptúa del mínimo, del envío o de los
 *     dos, con un motivo obligatorio (`p_excepcion`). Si no es admin el server rechaza.
 *   - Son independientes: «sin envío» no saca el mínimo y «sin mínimo» no saca el envío.
 *   - Un vale blanco (VB) no tiene ni mínimo ni envío: no se ofrece exceptuarlo.
 * Si cambiás esta regla, cambiá el SQL (migración de #1656) y la copia del bot
 * (`_shared/pricing/cargoEnvio.ts`, `excepcionesDelCliente`).
 */

/** Las marcas del cliente (`clientes.sin_compra_minima` y `clientes.sin_cargo_envio`). */
export interface MarcasExcepcionCliente {
  sin_compra_minima?: boolean | null
  sin_cargo_envio?: boolean | null
}

/** Lo que el admin tildó al cargar la venta (el estado del formulario). */
export interface ExcepcionVentaForm {
  minimo?: boolean | null
  envio?: boolean | null
  motivo?: string | null
}

/** Lo que viaja al server (`p_excepcion`). */
export interface ExcepcionVentaPayload {
  minimo: boolean
  envio: boolean
  motivo: string
}

export interface ExcepcionesDelPedido {
  /** El pedido no tiene compra mínima (por el cliente o por la venta). */
  sinMinimo: boolean
  /** El pedido no paga cargo de envío (por el cliente o por la venta). */
  sinEnvio: boolean
  /** De dónde viene cada una. */
  origenMinimo: 'cliente' | 'venta' | null
  origenEnvio: 'cliente' | 'venta' | null
  /** Lo que la venta agrega a lo que ya trae el cliente: pide motivo. */
  porVentaMinimo: boolean
  porVentaEnvio: boolean
}

export const SIN_EXCEPCIONES: ExcepcionesDelPedido = {
  sinMinimo: false,
  sinEnvio: false,
  origenMinimo: null,
  origenEnvio: null,
  porVentaMinimo: false,
  porVentaEnvio: false,
}

/**
 * Las excepciones que rigen para un pedido nuevo. `esAdmin` es quien carga: la de la venta
 * sólo vale si es admin (el server rechaza a otro). Una marca del cliente prima: si el
 * cliente ya no tiene mínimo, la venta no agrega nada que anotar.
 */
export function excepcionesDelPedido(a: {
  cliente?: MarcasExcepcionCliente | null
  excepcionVenta?: ExcepcionVentaForm | null
  esAdmin: boolean
  esVB?: boolean
}): ExcepcionesDelPedido {
  if (a.esVB) return SIN_EXCEPCIONES
  const clienteMinimo = a.cliente?.sin_compra_minima === true
  const clienteEnvio = a.cliente?.sin_cargo_envio === true
  const porVentaMinimo = a.esAdmin && a.excepcionVenta?.minimo === true && !clienteMinimo
  const porVentaEnvio = a.esAdmin && a.excepcionVenta?.envio === true && !clienteEnvio
  return {
    sinMinimo: clienteMinimo || porVentaMinimo,
    sinEnvio: clienteEnvio || porVentaEnvio,
    origenMinimo: clienteMinimo ? 'cliente' : porVentaMinimo ? 'venta' : null,
    origenEnvio: clienteEnvio ? 'cliente' : porVentaEnvio ? 'venta' : null,
    porVentaMinimo,
    porVentaEnvio,
  }
}

/** Como `motivoRechazoMinimo`, pero un pedido exceptuado del mínimo no se rechaza. */
export function motivoRechazoMinimoConExcepcion(
  total: number,
  regla: ReglaMinimoPedido,
  excepciones: Pick<ExcepcionesDelPedido, 'sinMinimo'>,
): string | null {
  return excepciones.sinMinimo ? null : motivoRechazoMinimo(total, regla)
}

/**
 * Como `cargoEnvioPedido`, con las excepciones (D4d de #1656, decisión del dueño del 07/12:
 * «Sin compra mínima sí paga envío. Con ambas habilitadas no paga envío»). Exceptuado del
 * envío, sola o con la del mínimo: 0. Exceptuado sólo del mínimo: el envío de siempre; en
 * escalas, bajo el mínimo paga como el tramo del medio, hasta el envío gratis (mínimo
 * $ 10.000, gratis desde $ 30.000, envío $ 500: $ 4.000 paga $ 500). Espejo de
 * `_cargo_envio_con_excepcion` (SQL) y de `_shared/pricing/cargoEnvio.ts`.
 */
export function cargoEnvioConExcepcion(
  total: number,
  regla: ReglaMinimoPedido,
  excepciones: Pick<ExcepcionesDelPedido, 'sinEnvio' | 'sinMinimo'>,
): number {
  if (excepciones.sinEnvio) return 0
  if (excepciones.sinMinimo && regla.modo === 'escalas') {
    return cargoEnvioPedido(total, { ...regla, montoMinimo: 0 })
  }
  return cargoEnvioPedido(total, regla)
}

/**
 * El motivo falta: la venta se exceptúa (del mínimo o del envío) y el motivo está vacío o
 * en blanco. Es obligatorio por decisión del dueño (D4b de #1656, 07/12): el server lo
 * rechaza igual; el formulario lo pone en rojo y no deja guardar.
 */
export function faltaMotivoExcepcion(
  excepciones: Pick<ExcepcionesDelPedido, 'porVentaMinimo' | 'porVentaEnvio'>,
  motivo: string | null | undefined,
): boolean {
  return (excepciones.porVentaMinimo || excepciones.porVentaEnvio) && !(motivo ?? '').trim()
}

/** El `p_excepcion` del alta, o undefined si la venta no agrega ninguna (no se manda nada). */
export function payloadExcepcionVenta(
  excepciones: Pick<ExcepcionesDelPedido, 'porVentaMinimo' | 'porVentaEnvio'>,
  motivo: string | null | undefined,
): ExcepcionVentaPayload | undefined {
  if (!excepciones.porVentaMinimo && !excepciones.porVentaEnvio) return undefined
  return {
    minimo: excepciones.porVentaMinimo,
    envio: excepciones.porVentaEnvio,
    motivo: (motivo ?? '').trim(),
  }
}

/** Aviso para quien carga cuando el cliente tiene marcas; null si no tiene ninguna. */
export function avisoMarcasDelCliente(cliente?: MarcasExcepcionCliente | null): string | null {
  const sinMinimo = cliente?.sin_compra_minima === true
  const sinEnvio = cliente?.sin_cargo_envio === true
  if (sinMinimo && sinEnvio) return 'Este cliente no tiene compra mínima y no paga envío.'
  if (sinMinimo) return 'Este cliente no tiene compra mínima.'
  if (sinEnvio) return 'Este cliente no paga envío.'
  return null
}

/** Lo que el pedido guardó de la excepción (`pedidos.excepcion_*`). */
export interface ExcepcionGuardadaPedido {
  excepcion_minimo?: 'cliente' | 'venta' | null
  excepcion_envio?: 'cliente' | 'venta' | null
  excepcion_motivo?: string | null
}

/**
 * Las líneas que se leen en el pedido: «Sin envío (cliente)», «Sin compra mínima: exceptuado
 * por el admin — <motivo>». Vacía si el pedido no tiene ninguna.
 */
export function leyendasExcepcionPedido(p: ExcepcionGuardadaPedido): string[] {
  const motivo = (p.excepcion_motivo ?? '').trim()
  const leyenda = (que: string, origen: 'cliente' | 'venta' | null | undefined): string | null => {
    if (origen === 'cliente') return `${que} (cliente)`
    if (origen === 'venta') return `${que}: exceptuado por el admin${motivo ? ` — ${motivo}` : ''}`
    return null
  }
  return [
    leyenda('Sin compra mínima', p.excepcion_minimo),
    leyenda('Sin envío', p.excepcion_envio),
  ].filter((l): l is string => l !== null)
}
