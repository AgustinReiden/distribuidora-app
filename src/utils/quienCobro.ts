/**
 * T4 (#1710, D1 de #1507) · De qué caja es un cobro.
 *
 * Cada cobro va a la rendición de quien lo cobró (`pagos.cobrado_por`, lo pone el server al
 * cobrar y no sigue a la boleta). Lo que cobra el chofer es suyo; lo que cobra la oficina, de quien
 * lo carga; lo que la oficina carga al marcar una entrega con un chofer es del chofer. El admin
 * elige a cualquiera; el encargado, sólo al chofer de la boleta (`_cobrador_de_cobro`).
 *
 * La oficina ve la propuesta de `quienCobroDe` en todas las ventanas que cobran (decisión del dueño
 * del 24/12): una sola regla, un solo campo (`CampoQuienCobro`).
 */
import type { EleccionChofer } from './choferDeEntrega'
import { formatDate } from './formatters'

/**
 * Quién cobró en «Entregar y registrar pago» desde la oficina.
 *
 * - `elegido` es lo que eligió el admin en «Quién cobró»: `null` es él mismo, y `undefined` es
 *   que no eligió (o no puede elegir).
 * - Sin elegir: el chofer de la entrega (el elegido en «Quién repartió» o el de la boleta). Un
 *   retiro en depósito no tiene chofer: es de quien lo carga.
 */
export function cobradorDeLaEntrega(
  elegido: string | null | undefined,
  eleccion: EleccionChofer | null | undefined,
  transportistaDelPedido: string | null | undefined,
): string | null {
  if (elegido !== undefined) return elegido
  if (eleccion?.tipo === 'retiro') return null
  if (eleccion?.tipo === 'chofer') return eleccion.transportistaId
  return transportistaDelPedido || null
}

/**
 * ¿Puede quien mira corregir un cobro de esta rendición (`corregir_cobro_rendicion`)?
 * El admin, en una abierta o en disconformidad. El encargado, sólo en una abierta que no es de un
 * encargado (tampoco la suya). Una cerrada no se corrige: se reabre.
 */
export function puedeCorregirCobro(args: {
  esAdmin: boolean
  esEncargado: boolean
  estado: string
  /** La rendición es de un encargado (también la de quien mira, si lo es). */
  esDeEncargado: boolean
}): boolean {
  const { esAdmin, esEncargado, estado, esDeEncargado } = args
  if (esAdmin) return estado === 'pendiente' || estado === 'disconformidad'
  if (!esEncargado) return false
  return estado === 'pendiente' && !esDeEncargado
}

/** Lo que queda de un faltante a cargo de un empleado, descontado lo que el cliente ya pagó. */
export function pendienteDelFaltante(f: { causal: string; monto: number; recuperado?: number | null }): number {
  if (f.causal !== 'empleado') return 0
  return Math.max(0, Math.round((Number(f.monto) - Number(f.recuperado ?? 0)) * 100) / 100)
}

/**
 * Los faltantes de una rendición vienen netos (`total_faltantes_empleados`): lo cobrado contra un
 * faltante de otro entra en la caja de quien lo recibió y deja ese total en negativo. Para decirlo.
 */
export function faltantesParaMostrar(totalFaltantes: number): { cargados: number; cobradosContraFaltantes: number } {
  return totalFaltantes >= 0
    ? { cargados: totalFaltantes, cobradosContraFaltantes: 0 }
    : { cargados: 0, cobradosContraFaltantes: -totalFaltantes }
}

/**
 * Quién cobró, como lo piden las RPC de cobro: sólo si se eligió (T4, #1710). Sin elegir no se
 * manda: el server lo pone en quien llama, y el llamado es el de siempre.
 */
export function argQuienCobro(cobradoPor: string | null | undefined): { p_cobrado_por?: string } {
  return cobradoPor ? { p_cobrado_por: cobradoPor } : {}
}

/** Una persona que puede figurar en «Quién cobró». */
export interface PersonaQueCobra {
  id: string
  nombre: string
  /** Es del depósito: se ofrece sólo si la boleta la repartió esa persona. */
  deposito?: boolean
}

type UsuarioParaCobrar = { id: string; nombre?: string | null; rol?: string | null; activo?: boolean | null }

/**
 * A quién puede poner el admin en «Quién cobró»: los usuarios activos que no son del depósito
 * (el server además pide que sean de la sucursal).
 */
export function quienesCobranDe(usuarios: ReadonlyArray<UsuarioParaCobrar>): PersonaQueCobra[] {
  return personasDeLaSucursal(usuarios)
    .filter(p => !p.deposito)
    .map(({ id, nombre }) => ({ id, nombre }))
}

/** Todos los activos, para `quienCobroDe`: los del depósito van marcados, porque alguno reparte. */
export function personasDeLaSucursal(usuarios: ReadonlyArray<UsuarioParaCobrar>): PersonaQueCobra[] {
  return usuarios
    .filter(u => u.activo !== false)
    .map(u => ({ id: u.id, nombre: u.nombre ?? '', ...(u.rol === 'deposito' ? { deposito: true } : {}) }))
}

/** Quién cobró: un id, `null` = quien carga («Yo»), `undefined` = falta elegirlo. */
export type QuienCobro = string | null | undefined

export interface QuienCobroResuelto {
  /** A quién se puede poner, además de «Yo». */
  opciones: PersonaQueCobra[]
  cobradoPor: QuienCobro
  /** Por qué hay que elegir, si falta. */
  faltaElegir: string | null
}

/**
 * Quién cobró, cuando carga la oficina: a quién se propone, a quién se puede poner y con quién queda.
 *
 * - Si todo lo que se cobra es de una sola persona, se la propone. Si es de más de una, hay que
 *   elegir. Cuentan como «Yo» las boletas sin chofer, las de quien carga y las de un chofer dado de
 *   baja; una de ésas y una de un chofer son dos personas (decisión del dueño, 24/12).
 * - `entrega` es el chofer que entrega otras boletas en la misma operación: entra en la cuenta.
 * - El admin pone a cualquiera. El encargado, a sí mismo o al chofer de TODAS las boletas que cobra:
 *   a otro el server le rechaza el lote entero.
 * - Lo elegido a mano (`elegido`; `undefined` = no tocó el campo) no se pisa mientras siga siendo
 *   una opción.
 */
export function quienCobroDe(args: {
  /** El `transportista_id` de cada boleta que se cobra. */
  choferes: ReadonlyArray<string | null | undefined>
  entrega?: string | null
  personas: ReadonlyArray<PersonaQueCobra>
  yoId?: string | null
  esAdmin: boolean
  elegido: QuienCobro
}): QuienCobroResuelto {
  const { choferes, entrega, yoId, esAdmin, elegido } = args
  // Sin la lista de personas (no cargó) el cobro de un chofer no pasa callado a «Yo»: se lo propone igual,
  // sin nombre, y el server valida que siga activo. Con más de uno no hay cómo distinguirlos.
  const sinLista = args.personas.length === 0
  const repartieron = [...new Set([...choferes, entrega])].filter((id): id is string => !!id && id !== yoId)
  // Lo ya elegido (un cobro sin confirmar que se repite) también queda: si no, viajaba a nombre de otro.
  const personas = sinLista
    ? [
        ...repartieron.map(id => ({ id, nombre: 'quien repartió', deposito: false })),
        ...(elegido && elegido !== yoId && !repartieron.includes(elegido)
          ? [{ id: elegido, nombre: 'quien habías elegido', deposito: false }] : []),
      ]
    : args.personas
  const noSeSabe = sinLista && repartieron.length > 1
  const persona = (id: string | null | undefined): string | null =>
    id && id !== yoId && personas.some(p => p.id === id) ? id : null
  const deLasBoletas = new Set(choferes.map(persona))
  const todos = new Set(deLasBoletas)
  if (choferes.length > 0 && entrega) todos.add(persona(entrega))

  const [unica = null] = todos
  const propuesta: QuienCobro = todos.size > 1 ? undefined : unica

  const opciones = personas.filter(p => {
    if (p.id === yoId || noSeSabe) return false
    if (!esAdmin) return deLasBoletas.size === 1 && deLasBoletas.has(p.id)
    return !p.deposito || todos.has(p.id)
  })
  const sigueSiendoOpcion = elegido === null || opciones.some(p => p.id === elegido)
  const cobradoPor = elegido !== undefined && sigueSiendoOpcion ? elegido : propuesta
  if (cobradoPor !== undefined) return { opciones, cobradoPor, faltaElegir: null }

  let faltaElegir = 'Elegí quién cobró: estas boletas son de más de una persona.'
  if (noSeSabe) faltaElegir = 'Elegí quién cobró: todavía no se pudo ver quién repartió.'
  else if (!esAdmin && opciones.length === 0) {
    faltaElegir += ' Juntas sólo podés cobrarlas a tu nombre; para la caja de un chofer, cobrá las suyas aparte.'
  }
  return { opciones, cobradoPor, faltaElegir }
}

/** Cómo está la caja de esa persona ese día. En disconformidad ya se controló, pero falta resolverla. */
export type EstadoDeLaCaja = 'abierta' | 'disconformidad' | 'cerrada'

/** Lo que da `useCajaDelCobro`. */
export interface CajaDelCobro {
  estado: EstadoDeLaCaja
  /** Con la caja cerrada, el último día que se le cerró: hasta ahí se rechaza todo cobro. `null`: no se sabe. */
  cerradaHasta: string | null
  /** Ese mismo día ya se controló (cerrada o en disconformidad): es lo que frena una entrega. */
  controladaEseDia: boolean
}

/**
 * En qué caja entra el cobro, para leerlo antes de cobrar. Con la caja en disconformidad no entra en
 * ésa sino en la siguiente de esa persona; con la caja cerrada el server lo rechaza.
 */
export function textoDeLaCaja(args: {
  cobradoPor: string | null
  personas: ReadonlyArray<PersonaQueCobra>
  yoId?: string | null
  fecha: string
  caja?: Pick<CajaDelCobro, 'estado' | 'cerradaHasta'>
}): string {
  const { cobradoPor, personas, yoId, fecha, caja: { estado, cerradaHasta } = { estado: 'abierta', cerradaHasta: null } } = args
  const mia = !cobradoPor || cobradoPor === yoId
  const nombre = personas.find(p => p.id === cobradoPor)?.nombre || 'quien cobró'
  const dia = formatDate(fecha)
  if (estado === 'abierta') return `Entra en ${mia ? 'tu caja' : `la caja de ${nombre}`} del ${dia}`
  const caja = mia ? 'Tu caja' : `La caja de ${nombre}`
  if (estado === 'disconformidad') return `${caja} del ${dia} ya se controló: este cobro entra en la siguiente`
  return `${caja} ${cerradaHasta ? `está cerrada hasta el ${formatDate(cerradaHasta)}` : `del ${dia} ya está cerrada`}: este cobro se va a rechazar`
}

/**
 * Por qué está apagado un botón por la caja cerrada, para leerlo al lado de él. `nombre` en `null` es la
 * de quien carga.
 */
export function motivoCajaCerrada(
  nombre: string | null, caja: Pick<CajaDelCobro, 'cerradaHasta'>, que: 'cobro' | 'entrega',
): string {
  const de = nombre ? `La caja de ${nombre}` : 'Tu caja'
  if (que === 'cobro') return `${de} está cerrada: el cobro se rechazaría`
  return `${de} ${caja.cerradaHasta ? 'está cerrada' : 'ya se controló ese día'}: no se puede marcar la entrega`
}

/**
 * El rechazo del server por caja cerrada no sabe el nombre de quien cobró (`guard_pago_fecha_cerrada`): se la
 * nombra. Lee el mensaje de hoy y el anterior, que decía «la caja de la sucursal» (#1853). Cualquier otro
 * vuelve igual.
 */
export function errorDeCajaCerrada(
  mensaje: string, cobradoPor: QuienCobro, personas: ReadonlyArray<PersonaQueCobra>, yoId?: string | null,
): string {
  const rechazo = /La caja de (?:quien cobró está cerrada hasta el ([\d/]+)|la sucursal esta cerrada hasta el ([\d/]+) para quien cobr[oó]).*?con fecha (\d{2}\/\d{2}\/\d{4})/.exec(mensaje)
  if (!rechazo) return mensaje
  const nombre = personas.find(p => p.id === cobradoPor)?.nombre || 'quien cobró'
  const caja = cobradoPor === null || cobradoPor === yoId ? 'Tu caja' : `La caja de ${nombre}`
  return `${caja} está cerrada hasta el ${rechazo[1] ?? rechazo[2]}: no se puede cargar un cobro con fecha ${rechazo[3]}. Hay que reabrir esa rendición.`
}
