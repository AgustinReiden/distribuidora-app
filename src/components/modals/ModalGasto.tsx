/**
 * ModalGasto — registrar o editar un gasto (entrega 1 de gastos).
 *
 * Arranca con lo mínimo (rubro, monto, fecha, comprobante, sucursal y mes) y el
 * resto aparece según lo que se elige: el bloque de IVA con factura A o M, el
 * vehículo con un rubro de Vehículos, los litros y km con Combustible, el reparto
 * en meses con Seguro y Bienes de uso. Los permisos los valida el server
 * (`guardar_gasto`); acá sólo se esconde lo que el rol no puede usar.
 *
 * "Con qué plata se pagó" (entregas 2 y 3): la oficina, una rendición (transportista y
 * día) o un empleado que puso su plata (queda a su favor en su cuenta). Abierto desde "Cerrar rendición" (`desdeCierre`) la plata es esa rendición y
 * el modal trabaja en borrador: `onSave` no escribe nada, el cierre guarda todo junto.
 */
import React, { useId, useMemo, useState } from 'react'
import { useCambiosDesdeApertura } from '../../hooks/useCambiosDesdeApertura'
import type { FormEvent, ReactNode, SelectHTMLAttributes } from 'react'
import { z } from 'zod'
import { AlertTriangle, CalendarRange, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import ModalBase from './ModalBase'
import { Button } from '../ui/Button'
import { Combobox } from '../ui/Combobox'
import { InputMonto } from '../ui/InputMonto'
import { CampoNumero } from '../ui/CampoNumero'
import { leerEntero, motivoEnteroTipeado, numeroConMiles } from '../../utils/normalizarNumero'
import { cn } from '../../lib/utils'
import { useKmDelGastoQuery } from '../../hooks/queries/useGastosQuery'
import { getErrorMessage } from '../../utils/errorHandling'
import { formatPrecio } from '../../utils/formatters'
import { parseDecimal } from '../../utils/calculations'
import { MENSAJE_MONTO_ILEGIBLE, montoATexto, parseMonto, pisoDeFechaDeCarga } from '../../utils/personal'
import {
  ALICUOTAS_IVA_GASTO,
  COMPROBANTES_GASTO,
  GRUPOS_GASTO,
  costoDeGasto,
  cuotaDeGasto,
  daCreditoFiscal,
  errorDeDesglose,
  errorDeFechaGasto,
  etiquetaGrupo,
  etiquetaMes,
  ivaDesdeNeto,
  ivaSugerido,
  mesSugerido,
  netoDeGasto,
  rangoMesImputado,
  renglonesParaIva,
  sumarMeses,
  topeIvaGastoCentavos,
} from '../../utils/gastos'
import type {
  ComprobanteGasto,
  Gasto,
  GrupoGasto,
  GuardarGastoPayload,
  RubroGasto,
  Vehiculo,
} from '../../types/gastos'
import type { EmpleadoParaElegir } from '../../types/personal'
import { RegistroIlegiblesContext, useRegistroIlegibles } from '../../hooks/useRegistroIlegibles'
import { AvisoCamposEnRojo } from '../ui/AvisoCamposEnRojo'
import { RepartoSucursales } from '../ui/RepartoSucursales'
import { errorDeReparto, partesDeMonto, partesTipeadas, textosDeReparto, type ParteReparto } from '../../utils/repartoCompartido'

const MENSAJE_SIN_EMPLEADO = 'Elegí qué empleado pagó el gasto'
const MENSAJE_SIN_RENDICION = 'Elegí de qué rendición salió la plata: el transportista y el día'
const MENSAJE_MESES_RANGO = 'El reparto es de 1 a 120 meses'
const MENSAJE_MESES_VACIO = 'Poné en cuántos meses se reparte (de 1 a 120)'

// Schema CO-LOCADO a propósito (no en lib/schemas.ts): ver ModalCambioProducto.tsx
// para el incidente de chunk desincronizado que motivó la regla.
// Los ids van con coerce porque llegan como number pero el Combobox trabaja con
// strings (`z.string()` tiraría "Invalid input" en runtime).
// eslint-disable-next-line react-refresh/only-export-components
export const modalGastoSchema = z
  .object({
    id: z.coerce.number().int().positive().optional(),
    fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha es obligatoria' }),
    rubro_id: z.coerce
      .number({ error: 'Elegí un rubro' })
      .int({ message: 'Elegí un rubro' })
      .positive({ message: 'Elegí un rubro' }),
    monto_total: z.coerce
      .number({ error: 'El monto tiene que ser mayor a cero' })
      .positive({ message: 'El monto tiene que ser mayor a cero' }),
    comprobante: z.enum(['factura_a', 'factura_m', 'factura_b', 'factura_c', 'recibo', 'ticket', 'ninguno']),
    comprobante_numero: z.string().nullable().optional(),
    alicuota_iva: z.union([z.literal(21), z.literal(10.5), z.literal(27)]).nullable().optional(),
    iva: z.coerce.number().min(0, { message: 'Ningún importe puede ser negativo' }).default(0),
    percepcion_iva: z.coerce.number().min(0, { message: 'Ningún importe puede ser negativo' }).default(0),
    percepcion_iibb: z.coerce.number().min(0, { message: 'Ningún importe puede ser negativo' }).default(0),
    otros_impuestos: z.coerce.number().min(0, { message: 'Ningún importe puede ser negativo' }).default(0),
    sucursal_id: z.coerce.number().int().positive({ message: 'Elegí la sucursal' }),
    compartido: z.boolean(),
    vehiculo_id: z.coerce.number().int().positive().nullable().optional(),
    litros: z.coerce.number().positive({ message: 'Los litros tienen que ser mayores a cero' }).nullable().optional(),
    km_tablero: z.coerce
      .number({ error: 'Los km del tablero tienen que ser un número' })
      .int({ message: 'Los km del tablero tienen que ser un número entero' })
      .min(0, { message: 'Los km del tablero no pueden ser negativos' })
      .nullable()
      .optional(),
    mes_imputado: z.string().regex(/^\d{4}-\d{2}-01$/, { message: 'El mes del gasto tiene que ser el primero del mes' }),
    repartir_meses: z.coerce
      .number()
      .int({ message: 'Los meses del reparto tienen que ser un número entero' })
      .min(1, { message: 'El reparto es de 1 a 120 meses' })
      .max(120, { message: 'El reparto es de 1 a 120 meses' }),
    origen_pago: z.enum(['oficina', 'rendicion', 'empleado']),
    rendicion_transportista_id: z.string().nullable().optional(),
    rendicion_fecha: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, { message: MENSAJE_SIN_RENDICION })
      .nullable()
      .optional(),
    empleado_id: z.coerce.number().int().positive().nullable().optional(),
    observacion: z.string().nullable().optional(),
    // 1562-c1: el rango lo valida errorDeDesglose (con el mensaje del server); acá sólo viaja. El
    // campo vacío o con letras llega como NaN, que zod rechaza antes del superRefine: con el mismo
    // mensaje, no el suyo en inglés.
    renglones_factura: z.number({ error: 'Los renglones de la factura van de 1 a 99' }).optional(),
    // 1599-b9: la versión que vio quien edita. Sin declararla, zod la sacaría del payload.
    updated_at_esperado: z.string().optional(),
    // #1269: el % de cada sucursal de un gasto compartido (el server valida que sume 100).
    reparto: z
      .array(z.object({ sucursal_id: z.coerce.number().int().positive(), porcentaje: z.number() }))
      .optional(),
  })
  .superRefine((g, ctx) => {
    if (g.origen_pago === 'empleado' && !g.empleado_id) {
      ctx.addIssue({ code: 'custom', message: MENSAJE_SIN_EMPLEADO, path: ['empleado_id'] })
    }
    if (g.origen_pago === 'rendicion' && (!g.rendicion_transportista_id || !g.rendicion_fecha)) {
      ctx.addIssue({ code: 'custom', message: MENSAJE_SIN_RENDICION, path: ['rendicion_transportista_id'] })
    }
    const error = errorDeDesglose(g)
    if (error) ctx.addIssue({ code: 'custom', message: error, path: ['iva'] })
  })

export interface ModalGastoProps {
  /** Edición. */
  gasto?: Gasto | null
  /** Rubros activos. */
  rubros: RubroGasto[]
  /** Vehículos activos de la sucursal actual. */
  vehiculos: Vehiculo[]
  sucursalActual: { id: number; nombre: string }
  sucursalesUsuario: Array<{ id: number; nombre: string }>
  /** Para el texto del aviso de compartido. */
  sucursalesActivas: Array<{ id: number; nombre: string }>
  esAdmin: boolean
  /** Quién edita: con `tieneTodasLasSucursales` decide si puede pasar a compartido un gasto ajeno. */
  usuarioId?: string
  tieneTodasLasSucursales?: boolean
  /** Sólo admin: crea el rubro desde el buscador. */
  onCrearRubro?: (nombre: string, grupo: GrupoGasto) => Promise<RubroGasto>
  /** Para "Una rendición". Sin la lista, un gasto nuevo es siempre de la oficina. */
  transportistas?: Array<{ id: string; nombre: string }>
  /** Abierto desde "Cerrar rendición": la plata es esa rendición y el modal trabaja en borrador. */
  desdeCierre?: { transportistaId: string; transportistaNombre: string; fecha: string }
  /** Con `desdeCierre`: cuándo se guarda de verdad el borrador. Default: el cierre; «Resolver» pone el suyo. */
  avisoDeGuardado?: string
  /** Para "Un empleado". Sin la lista (o desde el cierre) no hay tercera pastilla. */
  empleados?: EmpleadoParaElegir[]
  /** Los rubros siguen cargando: hasta que lleguen no se guarda (sin ellos no se sabe si el rubro pide litros). */
  rubrosCargando?: boolean
  /** El vehículo con que arranca un alta sin borrador (el habitual del chofer), si está en `vehiculos`.
   *  Viaja en el payload sólo si el rubro elegido es del grupo Vehículos, como uno elegido a mano. */
  vehiculoInicialId?: number | null
  /** Los valores con que arranca. Pisan los de `gasto` y traen sus km: no se piden al server. */
  borrador?: GuardarGastoPayload | null
  onSave: (payload: GuardarGastoPayload) => Promise<void>
  onClose: () => void
}

/** Lo que el formulario muestra al abrir: el borrador pisa al gasto. */
interface ValoresIniciales {
  rubro_id: number
  monto_total: number
  fecha: string
  comprobante: ComprobanteGasto
  comprobante_numero: string | null
  alicuota_iva: number | null
  iva: number
  percepcion_iva: number
  percepcion_iibb: number
  otros_impuestos: number
  sucursal_id: number
  compartido: boolean
  vehiculo_id: number | null
  litros: number | null
  mes_imputado: string
  repartir_meses: number
  observacion: string | null
  origen_pago: 'oficina' | 'rendicion' | 'empleado'
  rendicion_transportista_id: string | null
  rendicion_fecha: string | null
  empleado_id: number | null
  /** `undefined`: no se sabe (la lista y el cierre no los traen). */
  renglones_factura: number | undefined
  /** El reparto fijado de un gasto compartido, si se sabe. */
  reparto: ParteReparto[] | null
}

function valoresIniciales(gasto: Gasto | null | undefined, borrador: GuardarGastoPayload | null | undefined): ValoresIniciales | null {
  if (borrador) {
    return {
      rubro_id: Number(borrador.rubro_id),
      monto_total: borrador.monto_total,
      fecha: borrador.fecha,
      comprobante: borrador.comprobante,
      comprobante_numero: borrador.comprobante_numero ?? null,
      alicuota_iva: borrador.alicuota_iva ?? null,
      iva: borrador.iva ?? 0,
      percepcion_iva: borrador.percepcion_iva ?? 0,
      percepcion_iibb: borrador.percepcion_iibb ?? 0,
      otros_impuestos: borrador.otros_impuestos ?? 0,
      sucursal_id: borrador.sucursal_id,
      compartido: borrador.compartido,
      vehiculo_id: borrador.vehiculo_id ?? null,
      litros: borrador.litros ?? null,
      mes_imputado: borrador.mes_imputado,
      repartir_meses: borrador.repartir_meses,
      observacion: borrador.observacion ?? null,
      origen_pago: borrador.origen_pago,
      rendicion_transportista_id: borrador.rendicion_transportista_id ?? null,
      rendicion_fecha: borrador.rendicion_fecha ?? null,
      empleado_id: borrador.empleado_id ?? null,
      renglones_factura: borrador.renglones_factura,
      reparto: borrador.reparto ?? null,
    }
  }
  if (gasto) {
    return {
      rubro_id: gasto.rubro_id,
      monto_total: gasto.monto_total,
      fecha: gasto.fecha,
      comprobante: gasto.comprobante,
      comprobante_numero: gasto.comprobante_numero,
      alicuota_iva: gasto.alicuota_iva,
      iva: gasto.iva,
      percepcion_iva: gasto.percepcion_iva,
      percepcion_iibb: gasto.percepcion_iibb,
      otros_impuestos: gasto.otros_impuestos,
      sucursal_id: gasto.sucursal_id,
      compartido: gasto.compartido,
      vehiculo_id: gasto.vehiculo_id,
      litros: gasto.litros,
      mes_imputado: gasto.mes_imputado,
      repartir_meses: gasto.repartir_meses,
      observacion: gasto.observacion,
      origen_pago: gasto.origen_pago,
      rendicion_transportista_id: gasto.rendicion_transportista_id,
      rendicion_fecha: gasto.rendicion_fecha,
      empleado_id: gasto.empleado_id,
      renglones_factura: gasto.renglones_factura,
      reparto: gasto.reparto ?? null,
    }
  }
  return null
}

/** "2026-10-28" → "28/10". */
const diaYMes = (fechaISO: string): string => `${fechaISO.slice(8, 10)}/${fechaISO.slice(5, 7)}`

type Alicuota = (typeof ALICUOTAS_IVA_GASTO)[number]

/**
 * El rubro como lo ve el modal. `pide_litros_km` puede ser `undefined`: el rubro de un gasto que
 * viene del cierre de una rendición (`obtener_gastos_rendiciones`) no trae el flag, y un rubro
 * dado de baja no está en la lista de activos. Ahí el modal NO sabe, y no sabe no es «no pide».
 */
type RubroEnModal = Omit<RubroGasto, 'pide_litros_km'> & { pide_litros_km?: boolean }

/** Un importe opcional: en blanco es 0 (no hay nada que leer); lo que no se entiende es `null`. */
const importeOpcional = (txt: string): number | null => (txt.trim() ? parseMonto(txt) : 0)

const hoyEnTucuman = (): string =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Tucuman' })

/** 45.5 → "45,50": los litros, sin puntos de miles (se leen con `parseDecimal`). */
const formatoInput = (n: number): string => n.toFixed(2).replace('.', ',')

/** "Tucumán", "Tucumán y Taco Pozo", "A, B y C". */
function unirConY(nombres: string[]): string {
  if (nombres.length <= 1) return nombres.join('')
  return `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`
}

const CLASE_INPUT =
  'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-brand-500 dark:bg-gray-700 dark:text-white'
const MENSAJE_ERROR_KM = 'No se pudo leer el km del tablero. Cerrá y volvé a abrir el gasto.'
const CLASE_LINK = 'text-sm text-brand-600 dark:text-brand-400 font-medium hover:underline'
const CLASE_ETIQUETA = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1'
const CLASE_SELECT = cn(CLASE_INPUT, 'bg-white')
/** Los campos del bloque de IVA: más chicos, dentro del recuadro gris. */
const CLASE_CAMPO_IVA =
  'w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-right text-sm bg-white dark:bg-gray-700 dark:text-white'

function Pastilla({
  activa, onClick, children, className,
}: { activa: boolean; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={activa}
      onClick={onClick}
      className={cn(
        'p-2 border rounded-lg text-sm transition-colors',
        activa
          ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/20 text-brand-700 dark:text-brand-300 font-medium'
          : 'border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300',
        className,
      )}
    >
      {children}
    </button>
  )
}

/** Un select con la flecha de los demás campos: el CSS global le saca la del navegador. */
function Lista({ contenedor, className, children, ...resto }: SelectHTMLAttributes<HTMLSelectElement> & { contenedor?: string }) {
  return (
    <div className={cn('relative', contenedor)}>
      <select {...resto} className={cn(className, 'pr-9')}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
    </div>
  )
}

const textoAlicuota = (a: Alicuota): string => `${String(a).replace('.', ',')}%`

export default function ModalGasto({
  gasto, rubros, vehiculos, sucursalActual, sucursalesUsuario, sucursalesActivas,
  esAdmin, usuarioId, tieneTodasLasSucursales = false, onCrearRubro,
  transportistas, desdeCierre, avisoDeGuardado = 'Se guarda cuando confirmes el cierre.', empleados, rubrosCargando = false, vehiculoInicialId = null, borrador, onSave, onClose,
}: ModalGastoProps): React.ReactElement {
  // B20: los campos de número en rojo frenan el guardado.
  const ilegibles = useRegistroIlegibles()
  const edicion = Boolean(gasto) || Boolean(borrador)
  const ini = valoresIniciales(gasto, borrador)
  const id = useId()

  // ---- Rubro --------------------------------------------------------------
  const [rubroId, setRubroId] = useState<string>(ini ? String(ini.rubro_id) : '')
  const [rubrosCreados, setRubrosCreados] = useState<RubroGasto[]>([])
  const [nuevoRubro, setNuevoRubro] = useState<{ nombre: string; grupo: GrupoGasto | null } | null>(null)
  const [creandoRubro, setCreandoRubro] = useState(false)

  const rubrosTodos = useMemo<RubroEnModal[]>(() => {
    const lista: RubroEnModal[] = [...rubros, ...rubrosCreados.filter(c => !rubros.some(r => r.id === c.id))]
    // Un gasto viejo puede tener un rubro dado de baja: no está en la lista de
    // activos pero tiene que seguir viéndose elegido.
    if (gasto?.rubro && !lista.some(r => r.id === gasto.rubro_id)) {
      lista.push({
        id: gasto.rubro_id, nombre: gasto.rubro.nombre, grupo: gasto.rubro.grupo, palabras_busqueda: null,
        // GAS-1: el embed del gasto trae si el rubro pide litros y km, pero el de una rendición no.
        // Sin el dato queda `undefined` (no sabe): con `false` fijo, editar una carga descartaba
        // sus litros y su lectura de km.
        pide_litros_km: gasto.rubro.pide_litros_km,
        reparto_sugerido_meses: null, sugiere_mes_anterior: false, activo: false,
      })
    }
    // Agrupados por grupo, en el orden del spec, y por nombre dentro de cada uno.
    const orden = (g: GrupoGasto) => GRUPOS_GASTO.findIndex(x => x.valor === g)
    return lista.sort((a, b) => orden(a.grupo) - orden(b.grupo) || a.nombre.localeCompare(b.nombre, 'es'))
  }, [rubros, rubrosCreados, gasto])

  const rubro = rubroId ? rubrosTodos.find(r => String(r.id) === rubroId) ?? null : null

  // ---- Importes y comprobante ---------------------------------------------
  const [montoTxt, setMontoTxt] = useState(ini ? montoATexto(ini.monto_total) : '')
  // El día de hoy se toma una vez por montaje: el tope de la fecha no se mueve mientras se carga.
  const [hoy] = useState(hoyEnTucuman)
  const [fecha, setFecha] = useState(ini?.fecha ?? desdeCierre?.fecha ?? hoy)
  const [comprobante, setComprobante] = useState<ComprobanteGasto>(ini?.comprobante ?? 'ticket')
  const [alicuota, setAlicuota] = useState<Alicuota>(
    (ini?.alicuota_iva as Alicuota | null | undefined) ?? 21,
  )
  // El IVA o el neto que se tipeó a mano, uno solo: el otro sale del total. `null» = los dos salen
  // del total y la alícuota.
  const [desgloseManual, setDesgloseManual] = useState<{ campo: 'iva' | 'neto'; texto: string } | null>(
    ini && daCreditoFiscal(ini.comprobante) ? { campo: 'iva', texto: montoATexto(ini.iva) } : null,
  )
  const [percIvaTxt, setPercIvaTxt] = useState(ini?.percepcion_iva ? montoATexto(ini.percepcion_iva) : '')
  const [percIibbTxt, setPercIibbTxt] = useState(ini?.percepcion_iibb ? montoATexto(ini.percepcion_iibb) : '')
  const [otrosTxt, setOtrosTxt] = useState(ini?.otros_impuestos ? montoATexto(ini.otros_impuestos) : '')
  const [mostrarPerc, setMostrarPerc] = useState(
    Boolean(ini && (ini.percepcion_iva || ini.percepcion_iibb || ini.otros_impuestos)),
  )
  const [numero, setNumero] = useState(ini?.comprobante_numero ?? '')
  const [mostrarNumero, setMostrarNumero] = useState(Boolean(ini?.comprobante_numero))

  const conCredito = daCreditoFiscal(comprobante)
  // Los importes se leen con `parseMonto`: «280.000» es doscientos ochenta mil, y lo que no se
  // entiende se muestra como 0 mientras se tipea y frena el guardado con un aviso (este monto va
  // a la cuenta de un empleado).
  const montoTotal = importeOpcional(montoTxt) ?? 0
  const percIva = conCredito ? importeOpcional(percIvaTxt) ?? 0 : 0
  const percIibb = conCredito ? importeOpcional(percIibbTxt) ?? 0 : 0
  const otros = conCredito ? importeOpcional(otrosTxt) ?? 0 : 0
  const ivaSug = ivaSugerido(montoTotal, alicuota, percIva + percIibb, otros)
  // El sugerido es un número (puede dar negativo si las percepciones pasan el total: el schema lo
  // frena con su aviso); sólo lo tipeado a mano se lee del texto. El total es lo que se pagó y no
  // se mueve: el neto copiado de la factura recalcula el IVA, y el IVA tipeado, el neto.
  const manualLeido = desgloseManual ? importeOpcional(desgloseManual.texto) ?? 0 : 0
  const iva = !conCredito ? 0
    : desgloseManual?.campo === 'iva' ? manualLeido
      : desgloseManual?.campo === 'neto' ? ivaDesdeNeto(montoTotal, manualLeido, percIva + percIibb, otros)
        : ivaSug
  const importeIlegible = [montoTxt, ...(conCredito ? [percIvaTxt, percIibbTxt, otrosTxt, desgloseManual?.texto ?? ''] : [])]
    .some(t => importeOpcional(t) === null)
  const desglose = { monto_total: montoTotal, iva, percepcion_iva: percIva, percepcion_iibb: percIibb, otros_impuestos: otros }
  const neto = netoDeGasto(desglose)
  const costo = costoDeGasto(desglose)
  const ivaTxt = desgloseManual?.campo === 'iva' ? desgloseManual.texto : montoATexto(iva)
  const netoTxt = desgloseManual?.campo === 'neto' ? desgloseManual.texto : montoATexto(neto)
  // 1562-c1 (#1562): los renglones de la factura A o M; el tope del IVA tolera un centavo por
  // renglón. La lista no trae los guardados: al editar se arranca con los que necesita el IVA que el
  // server ya aceptó, y viajan sólo si se tocan o se sabían (si no, el server conserva los suyos).
  // El campo aparece cuando el IVA pasa del 27 % pelado, o si ya dice otra cosa que uno.
  const [renglonesTxt, setRenglonesTxt] = useState(() => String(
    ini?.renglones_factura ?? (ini && daCreditoFiscal(ini.comprobante) ? renglonesParaIva(ini) : 1)))
  const [renglonesTocados, setRenglonesTocados] = useState(false)
  // Un entero, con los miles que pone el campo (B20, D17); con coma no es una cantidad.
  const renglones = leerEntero(renglonesTxt) ?? Number.NaN
  const mostrarRenglones = conCredito
    && (renglonesTocados || renglones !== 1 || Math.round(iva * 100) > topeIvaGastoCentavos(desglose))

  // ---- Vehículo, litros y km ----------------------------------------------
  const [vehiculoId, setVehiculoId] = useState(() => {
    if (ini?.vehiculo_id) return String(ini.vehiculo_id)
    // Sólo en un alta, y sólo si ese vehículo es de la sucursal (está en la lista).
    if (!ini && vehiculoInicialId != null && vehiculos.some(v => v.id === vehiculoInicialId)) return String(vehiculoInicialId)
    return ''
  })
  const [litrosTxt, setLitrosTxt] = useState(ini?.litros ? formatoInput(ini.litros) : '')
  // Los km del tablero no viajan en `Gasto`: la lectura vive en `vehiculo_km`. Al editar se
  // la trae y se precarga (si el campo no viaja, `guardar_gasto` la borra). `kmEditado` es
  // null mientras nadie tocó el campo: ahí se ve lo que trajo la lectura.
  const { data: kmPrevio, isLoading: cargandoKm, isError: errorKm } = useKmDelGastoQuery(gasto?.vehiculo_id != null && !borrador ? gasto.id : null)
  const [kmEditado, setKmEditado] = useState<string | null>(null)
  // Un borrador trae sus km: no hay lectura que pedir.
  const kmInicial = borrador ? (borrador.km_tablero ?? null) : (kmPrevio ?? null)
  const kmTxt = kmEditado ?? (kmInicial != null ? numeroConMiles(kmInicial) : '')
  const [mostrarLitrosManual, setMostrarLitros] = useState(Boolean(ini?.litros))
  const mostrarLitros = mostrarLitrosManual || kmInicial != null
  const pideVehiculo = rubro?.grupo === 'vehiculos'
  // Con el flag en `undefined` (rubro de un cierre de rendición) no se sabe si pide litros y km:
  // los campos se muestran si el gasto ya los tiene, para que no desaparezcan.
  const flagLitrosKm = rubro?.pide_litros_km
  const tieneLitrosKmGuardados = ini?.litros != null || kmInicial != null
  const pideLitros = flagLitrosKm === true || (rubro != null && flagLitrosKm === undefined && tieneLitrosKmGuardados)
  const sabeQueNoLosPide = flagLitrosKm === false

  // ---- Sucursal ------------------------------------------------------------
  const [sucursalSel, setSucursalSel] = useState<number>(ini?.sucursal_id ?? sucursalActual.id)
  const [compartido, setCompartido] = useState(ini?.compartido ?? false)
  const puedeCompartir = esAdmin
  // #1269 (decisión del dueño, 10/12): el % de cada sucursal se fija al cargar y se guarda; nunca se
  // recalcula con las ventas. Por defecto, partes iguales; el guardado, si cubre a las mismas sucursales.
  const idsActivas = sucursalesActivas.map(s => s.id)
  const [repartoTxt, setRepartoTxt] = useState<Record<number, string>>(() => textosDeReparto(idsActivas, ini?.reparto))
  const partesDelReparto = partesTipeadas(idsActivas, repartoTxt)
  // El reparto lo elige sólo un admin de todas las sucursales (el server lo frena igual): el de una
  // sola lo ve y no lo manda (en el alta va en partes iguales; en la edición queda el guardado).
  const puedeElegirReparto = puedeCompartir && tieneTodasLasSucursales
  const repartoError = puedeElegirReparto && compartido ? errorDeReparto(partesDelReparto) : null
  const variasSucursales = sucursalesUsuario.length > 1
  const nombresActivas = unirConY(sucursalesActivas.map(s => s.nombre))
  // Una edición NUNCA cambia la sucursal: el server no lo deja (`guardar_gasto`), así que
  // viaja la del gasto aunque el usuario esté parado en otra. En el alta, el compartido se
  // carga donde está el usuario: de ahí cuelga el crédito fiscal.
  const sucursalDelGasto = ini ? ini.sucursal_id : compartido ? sucursalActual.id : sucursalSel
  const sucursalDelGastoNombre =
    sucursalesUsuario.find(s => s.id === sucursalDelGasto)?.nombre
    ?? sucursalesActivas.find(s => s.id === sucursalDelGasto)?.nombre
    ?? sucursalActual.nombre
  // Los vehículos que llegan son los de la sucursal actual (RLS): para un gasto de otra
  // sucursal no hay con qué elegir. En una edición se conserva el vehículo que ya tenía.
  const vehiculoOtraSucursal = sucursalDelGasto !== sucursalActual.id
  // Con quién se comparte: las demás sucursales activas. En el alta de un admin de una sola
  // son "las otras"; al editar, las que no son la del gasto.
  const otrasSucursales = sucursalesActivas.filter(s => s.id !== sucursalDelGasto)
  // Pasar a compartido un gasto que cargó otro lo rechaza el server, salvo a un admin con todas
  // las sucursales: en la edición la casilla sólo está si ya es compartido, si lo cargó el
  // usuario o si tiene todas.
  const puedeCambiarCompartido = !gasto || gasto.compartido || gasto.creado_por === usuarioId || tieneTodasLasSucursales

  // ---- Mes y reparto ------------------------------------------------------
  const [mesManual, setMesManual] = useState<string | null>(ini?.mes_imputado ?? null)
  const [repartirManual, setRepartirManual] = useState<boolean | null>(ini ? ini.repartir_meses > 1 : null)
  // Lo tipeado en los meses, o null mientras no se tocaron (se ve la sugerencia del rubro). Lo que
  // se ve es lo que se guarda (N1 de la segunda lente): fuera de 1 a 120, vacío o con coma, el campo
  // queda en rojo con su motivo y frena el guardado; nada de topear ni de volver a un default callado.
  const [mesesTxt, setMesesTxt] = useState<string | null>(ini && ini.repartir_meses > 1 ? String(ini.repartir_meses) : null)
  const [mostrarMes, setMostrarMes] = useState(false)

  const sugerencia = rubro?.reparto_sugerido_meses ?? null
  const mesImputado = mesManual ?? mesSugerido(fecha, { sugiere_mes_anterior: rubro?.sugiere_mes_anterior ?? false })
  const repartir = repartirManual ?? sugerencia != null
  // La sugerencia del rubro (o 2 al tildar «Repartir» en uno que no sugiere) es lo que se precarga;
  // el tope va sobre la sugerencia, nunca sobre lo tipeado.
  const mesesSugeridos = Math.min(120, Math.max(2, sugerencia ?? 2))
  const mesesLeidos = mesesTxt === null ? mesesSugeridos : leerEntero(mesesTxt)
  const motivoMeses = !repartir || mesesTxt === null
    ? null
    : mesesTxt.trim() === ''
      ? MENSAJE_MESES_VACIO
      : motivoEnteroTipeado(mesesTxt) ?? (mesesLeidos === null || mesesLeidos < 1 || mesesLeidos > 120 ? MENSAJE_MESES_RANGO : null)
  const mesesValidos = motivoMeses === null && mesesLeidos !== null
  // Con los meses en rojo no se guarda (lo frena el registro); para la cuenta de la pantalla vale 1.
  const repartirMeses = repartir && mesesValidos && mesesLeidos !== null ? mesesLeidos : 1
  const bloqueMesAbierto = mostrarMes || repartir || Boolean(rubro?.sugiere_mes_anterior)
  const mesFin = sumarMeses(mesImputado, repartirMeses - 1)
  const rangoMes = rangoMesImputado(fecha)

  // ---- Con qué plata -------------------------------------------------------
  // Un gasto de una rendición se conserva aunque no llegue la lista de transportistas: la
  // plata sólo cambia si el usuario la cambia.
  const [origen, setOrigen] = useState<'oficina' | 'rendicion' | 'empleado'>(
    desdeCierre ? 'rendicion' : ini?.origen_pago ?? 'oficina',
  )
  const [transportistaId, setTransportistaId] = useState(ini?.rendicion_transportista_id ?? '')
  // El día de la rendición sigue a la fecha del gasto hasta que se lo cambia a mano.
  const [diaManual, setDiaManual] = useState<string | null>(ini?.rendicion_fecha ?? null)
  const diaRendicion = diaManual ?? fecha
  const [empleadoId, setEmpleadoId] = useState(ini?.empleado_id != null ? String(ini.empleado_id) : '')
  const ofreceRendicion = Boolean(transportistas)
  // Desde el cierre la plata es la rendición: no hay con qué otra plata elegir.
  const ofreceEmpleado = Boolean(empleados) && !desdeCierre
  const mostrarPlata = (ofreceRendicion || ofreceEmpleado) && !desdeCierre
  // Los activos menos el propio (no se carga un gasto como pagado por uno mismo), y en una edición
  // el que ya estaba aunque se haya dado de baja.
  const empleadoActual = ini?.empleado_id ?? null
  const opcionesEmpleado = useMemo(
    () => (empleados ?? []).filter(e => e.id === empleadoActual || (e.activo && e.usuario_id !== usuarioId)),
    [empleados, usuarioId, empleadoActual],
  )

  // ---- Observación y estado -----------------------------------------------
  const [observacion, setObservacion] = useState(ini?.observacion ?? '')
  const [mostrarObs, setMostrarObs] = useState(Boolean(ini?.observacion))
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  const elegirRubro = (r: RubroEnModal) => {
    if (String(r.id) === rubroId) return
    setRubroId(String(r.id))
    // El rubro nuevo trae sus propias sugerencias de mes y de reparto.
    setMesManual(null)
    setRepartirManual(null)
    // Los meses que el usuario tipeó no se pisan: el rubro nuevo sólo sugiere si no se tocaron.
  }

  const crearRubro = async () => {
    if (!nuevoRubro?.grupo || !onCrearRubro) return
    setCreandoRubro(true)
    setError('')
    try {
      const creado = await onCrearRubro(nuevoRubro.nombre, nuevoRubro.grupo)
      setRubrosCreados(prev => [...prev, creado])
      elegirRubro(creado)
      setNuevoRubro(null)
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setCreandoRubro(false)
    }
  }

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    // Radix escucha Escape en captura, antes que el buscador: con la lista
    // abierta, Escape tiene que cerrar sólo la lista (ver ModalCompra).
    const enfocado = document.activeElement
    const comboboxAbierto = enfocado?.getAttribute('role') === 'combobox' &&
      enfocado.getAttribute('aria-expanded') === 'true'
    if (comboboxAbierto) event.preventDefault()
  }

  // La X, Escape y el «atrás» del teléfono preguntan «Salir sin guardar» si el formulario cambió respecto de
  // como abrió (decisión 4 del dueño, #1603): una edición sin tocar no pregunta.
  const hayCambios = useCambiosDesdeApertura({
    rubroId, montoTxt, fecha, comprobante, alicuota, desgloseManual, percIvaTxt, percIibbTxt, otrosTxt, numero,
    renglonesTxt, vehiculoId, litrosTxt, kmEditado, sucursalSel, compartido, mesManual, repartirManual, mesesTxt,
    origen, transportistaId, diaManual, empleadoId, observacion, repartoTxt,
  })

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError('')
    if (ilegibles.hay) return // un número en rojo: el motivo ya está a la vista
    if (errorKm) return // el mensaje ya está a la vista y el botón deshabilitado
    if (repartoError) return // el reparto en rojo: el motivo ya está a la vista

    if (importeIlegible) {
      setError(MENSAJE_MONTO_ILEGIBLE)
      return
    }
    const pideLitrosKm = pideVehiculo && pideLitros
    // Los litros no llevan miles: «38.512», como lo muestra el surtidor, son 38,51 (#1560).
    const litros = pideLitrosKm && litrosTxt.trim() ? parseDecimal(litrosTxt) : null
    // H1 de la segunda lente: los km se leen con el mismo lector que pone el campo en rojo
    // (`leerEntero`). El de antes (`replace(/\./g, '')` + `Number`) leía «185,000» (la tecla del
    // punto) como 185. Lo que no es un entero no se guarda.
    const km = pideLitrosKm && kmTxt.trim() ? leerEntero(kmTxt) : null
    if (pideLitrosKm && kmTxt.trim() && km === null) {
      setError(motivoEnteroTipeado(kmTxt) ?? 'Revisá los km del tablero')
      return
    }
    // El número sólo viaja si el comprobante elegido muestra el campo.
    const tieneCampoNumero = conCredito
      || ((comprobante === 'factura_b' || comprobante === 'factura_c' || comprobante === 'recibo') && mostrarNumero)
    const payload: GuardarGastoPayload = {
      ...(gasto ? { id: gasto.id } : {}),
      fecha,
      rubro_id: rubroId as unknown as number,
      monto_total: montoTotal,
      comprobante,
      comprobante_numero: tieneCampoNumero && numero.trim() ? numero.trim() : null,
      alicuota_iva: conCredito ? alicuota : null,
      iva,
      percepcion_iva: percIva,
      percepcion_iibb: percIibb,
      otros_impuestos: otros,
      sucursal_id: sucursalDelGasto,
      compartido: puedeCompartir && compartido,
      vehiculo_id: vehiculoOtraSucursal
        ? (ini?.vehiculo_id ?? null)
        : pideVehiculo && vehiculoId ? (vehiculoId as unknown as number) : null,
      // GAS-1: `_guardar_gasto` lee una clave ausente como NULL y borra la lectura de km, así que
      // en una edición nada de lo guardado se omite. Un rubro que pide litros y km los manda con lo
      // que muestra el formulario (vacíos, como null). Uno que se SABE que no los pide borra de forma
      // explícita lo que el gasto tuviera (venía de otro rubro). Uno que no dice si los pide (flag
      // `undefined`: el rubro de un cierre de rendición no trae el dato) manda los valores ACTUALES,
      // los que se ven o, si no hay campos, los guardados: nunca borra por no saber. Sin nada
      // guardado ni que borrar, las claves van ausentes.
      ...(pideLitrosKm
        ? { litros, km_tablero: km }
        : edicion && tieneLitrosKmGuardados && (sabeQueNoLosPide || flagLitrosKm === undefined)
          ? sabeQueNoLosPide
            ? { litros: null, km_tablero: null }
            : { litros: ini?.litros ?? null, km_tablero: kmInicial }
          : {}),
      mes_imputado: mesImputado,
      repartir_meses: repartirMeses,
      origen_pago: origen,
      rendicion_transportista_id: origen === 'rendicion' ? (desdeCierre?.transportistaId ?? (transportistaId || null)) : null,
      rendicion_fecha: origen === 'rendicion' ? (desdeCierre?.fecha ?? (diaRendicion || null)) : null,
      empleado_id: origen === 'empleado' && empleadoId ? (empleadoId as unknown as number) : null,
      observacion: observacion.trim() ? observacion.trim() : null,
      ...(conCredito ? { renglones_factura: renglones } : {}),
      // #1269: sólo un gasto compartido lleva reparto; un no compartido no.
      ...(puedeElegirReparto && compartido
        ? { reparto: partesDelReparto.map(p => ({ sucursal_id: p.sucursal_id, porcentaje: p.porcentaje as number })) }
        : {}),
      // 1599-b9 (#1599): la versión que se abrió. Si otro guardó en el medio, el server rechaza y
      // este guardado no pisa al otro. Desde el cierre no va: ese modal compara sus propios vistos.
      ...(gasto?.updated_at && !desdeCierre ? { updated_at_esperado: gasto.updated_at } : {}),
    }

    const resultado = modalGastoSchema.safeParse(payload)
    if (!resultado.success) {
      setError(resultado.error.issues[0]?.message ?? 'Revisá los datos del gasto')
      return
    }
    // Los renglones se validan siempre (el tope), pero en una edición viajan sólo si se tocaron o se
    // sabían: los deducidos del IVA no pisan los guardados.
    const datos = { ...resultado.data } as GuardarGastoPayload
    const esEdicionGuardada = Boolean(gasto) || borrador?.id != null
    if (esEdicionGuardada && !renglonesTocados && ini?.renglones_factura === undefined) {
      delete datos.renglones_factura
    }
    // La fecha no es futura ni anterior al piso (GTO-A, #1545), y el mes imputado cae en el rango
    // del server (GTO-6, #1521). La que el gasto ya tenía no tiene piso, ni el día de la rendición
    // que se está cerrando. Desde Gastos el día de la rendición sigue a la fecha (abajo), así que
    // eximirlo dejaba pasar cualquier fecha: el server lo exime sólo si esa rendición existe
    // (GTO-1, #1562), y acá sólo se sabe del cierre.
    const errorFecha = errorDeFechaGasto(fecha, mesImputado, hoy, {
      fechaGuardada: gasto?.fecha ?? null,
      diaDelCierre: desdeCierre?.fecha ?? null,
    })
    if (errorFecha) {
      setError(errorFecha)
      return
    }

    setGuardando(true)
    try {
      // El schema coacciona los ids a number: se manda lo validado, no el crudo.
      await onSave(datos)
      onClose()
    } catch (err) {
      // getErrorMessage, no `err instanceof Error`: el error de supabase-js es
      // un objeto plano. Ver src/utils/errorDeSupabase.ts.
      setError(getErrorMessage(err))
    } finally {
      setGuardando(false)
    }
  }

  const cuotaMensual = repartir && mesesValidos ? cuotaDeGasto(costo, repartirMeses, 1) : null

  return (
    <ModalBase
      title={edicion ? 'Editar gasto' : 'Registrar gasto'}
      onClose={onClose}
      maxWidth="max-w-xl"
      hayCambios={hayCambios}
      onEscapeKeyDown={handleEscapeKeyDown}
    >
<RegistroIlegiblesContext.Provider value={ilegibles.registro}>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {/* Rubro */}
        <div>
          <label htmlFor={`${id}-rubro`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Rubro <span className="text-red-500">*</span>
          </label>
          <Combobox
            id={`${id}-rubro`}
            opciones={rubrosTodos}
            getKey={r => String(r.id)}
            getLabel={r => r.nombre}
            getTextosBusqueda={r => [r.nombre, r.palabras_busqueda, etiquetaGrupo(r.grupo)]}
            renderOpcion={r => (
              <span className="flex items-center justify-between gap-2">
                <span>{r.nombre}</span>
                <span className="text-xs text-gray-500">{etiquetaGrupo(r.grupo)}</span>
              </span>
            )}
            valor={rubroId}
            onSeleccionar={elegirRubro}
            onCrear={onCrearRubro ? texto => setNuevoRubro({ nombre: texto, grupo: null }) : undefined}
            textoCrear={t => `+ Crear rubro "${t}"`}
            placeholder="Buscá o creá un rubro"
          />
          {nuevoRubro && (
            <div className="mt-2 p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-sm">
              <p className="text-gray-700 dark:text-gray-300">
                Rubro nuevo: <b>{nuevoRubro.nombre}</b>. ¿En qué grupo va?
              </p>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {GRUPOS_GASTO.map(g => (
                  <Pastilla
                    key={g.valor}
                    activa={nuevoRubro.grupo === g.valor}
                    onClick={() => setNuevoRubro({ ...nuevoRubro, grupo: g.valor })}
                    className="p-1.5 text-xs"
                  >
                    {g.etiqueta}
                  </Pastilla>
                ))}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-xs text-gray-500">El grupo decide en qué renglón del resultado cae.</p>
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setNuevoRubro(null)}>
                    Descartar
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!nuevoRubro.grupo || creandoRubro}
                    loading={creandoRubro}
                    onClick={crearRubro}
                  >
                    Agregar y usar
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Monto y fecha */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-monto`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Monto total <span className="text-red-500">*</span>
            </label>
            <div>
              <InputMonto
                prefijo="$"
                id={`${id}-monto`}
                value={montoTxt}
                onChange={setMontoTxt}
                placeholder="0,00"
                className={cn(CLASE_INPUT, 'pl-7 text-right')}
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${id}-fecha`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Fecha <span className="text-red-500">*</span>
            </label>
            <input
              id={`${id}-fecha`}
              type="date"
              value={fecha}
              min={!edicion && !desdeCierre ? pisoDeFechaDeCarga(hoy) : undefined}
              max={hoy}
              onChange={e => setFecha(e.target.value)}
              className={CLASE_INPUT}
            />
          </div>
        </div>

        {/* Comprobante */}
        <div>
          <label htmlFor={`${id}-comprobante`} className={CLASE_ETIQUETA}>
            Comprobante <span className="text-red-500">*</span>
          </label>
          <Lista
            id={`${id}-comprobante`}
            value={comprobante}
            onChange={e => setComprobante(e.target.value as ComprobanteGasto)}
            className={CLASE_SELECT}
          >
            {COMPROBANTES_GASTO.map(c => (
              <option key={c.valor} value={c.valor}>{c.etiqueta}</option>
            ))}
          </Lista>

          {conCredito && (
            <div className="mt-2 p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-sm space-y-2">
              {/* En el celular la alícuota va arriba: el neto y el IVA necesitan el ancho para los miles. */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div className="col-span-2 sm:col-span-1">
                  <label htmlFor={`${id}-alicuota`} className="block text-xs text-gray-600 dark:text-gray-400">Alícuota</label>
                  <Lista
                    id={`${id}-alicuota`}
                    value={String(alicuota)}
                    onChange={e => setAlicuota(Number(e.target.value) as Alicuota)}
                    contenedor="mt-1"
                    className={cn(CLASE_CAMPO_IVA, 'text-left')}
                  >
                    {ALICUOTAS_IVA_GASTO.map(a => (
                      <option key={a} value={String(a)}>{textoAlicuota(a)}</option>
                    ))}
                  </Lista>
                </div>
                <label className="block text-xs text-gray-600 dark:text-gray-400">
                  Neto
                  <InputMonto
                    value={netoTxt}
                    onChange={texto => setDesgloseManual({ campo: 'neto', texto })}
                    className={cn(CLASE_CAMPO_IVA, 'mt-1')}
                  />
                </label>
                <label className="block text-xs text-gray-600 dark:text-gray-400">
                  IVA
                  <InputMonto
                    value={ivaTxt}
                    onChange={texto => setDesgloseManual({ campo: 'iva', texto })}
                    className={cn(CLASE_CAMPO_IVA, 'mt-1')}
                  />
                </label>
              </div>
              {mostrarRenglones && (
                <div className="flex items-center gap-2">
                  <label htmlFor={`${id}-renglones`} className="text-xs text-gray-600 dark:text-gray-400">
                    Renglones de la factura
                  </label>
                  <CampoNumero
                    id={`${id}-renglones`}
                    entero
                    value={renglonesTxt}
                    onChange={t => { setRenglonesTxt(t); setRenglonesTocados(true) }}
                    className={cn(CLASE_CAMPO_IVA, 'w-20')}
                  />
                  <span className="text-xs text-gray-500">
                    Si la factura redondea el IVA de cada renglón, el IVA puede pasar del 27 % un centavo por renglón.
                  </span>
                </div>
              )}
              <button type="button" className={CLASE_LINK} onClick={() => setMostrarPerc(v => !v)}>
                + percepciones e impuestos
              </button>
              {mostrarPerc && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {([
                    ['Percepción de IVA', percIvaTxt, setPercIvaTxt],
                    ['Percepción de IIBB', percIibbTxt, setPercIibbTxt],
                    ['Otros impuestos', otrosTxt, setOtrosTxt],
                  ] as const).map(([etiqueta, valor, set]) => (
                    <label key={etiqueta} className="text-xs text-gray-600 dark:text-gray-400">
                      {etiqueta}
                      <InputMonto
                        value={valor}
                        onChange={set}
                        placeholder="0,00"
                        className="mt-1 w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-right text-sm dark:bg-gray-700 dark:text-white"
                      />
                    </label>
                  ))}
                </div>
              )}
              <input
                type="text"
                aria-label="Número de factura"
                value={numero}
                onChange={e => setNumero(e.target.value)}
                placeholder="Número de factura (opcional)"
                className="w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg font-mono text-sm dark:bg-gray-700 dark:text-white"
              />
              <p className="text-xs text-gray-500">
                El IVA y las percepciones suman a la posición fiscal; al resultado va el costo sin ellos.
                Si la factura está a nombre de otra empresa del grupo, cargala como Sin comprobante: su IVA no es de la distribuidora.
              </p>
            </div>
          )}

          {(comprobante === 'factura_b' || comprobante === 'factura_c' || comprobante === 'recibo') && (
            mostrarNumero ? (
              <input
                type="text"
                aria-label="Número de comprobante"
                value={numero}
                onChange={e => setNumero(e.target.value)}
                placeholder="Número (opcional)"
                className="mt-2 w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg font-mono text-sm dark:bg-gray-700 dark:text-white"
              />
            ) : (
              <button type="button" className={cn(CLASE_LINK, 'mt-1')} onClick={() => setMostrarNumero(true)}>
                + número de comprobante
              </button>
            )
          )}
        </div>

        {/* Vehículo, litros y km */}
        {pideVehiculo && (
          <div>
            <label htmlFor={`${id}-vehiculo`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Vehículo
            </label>
            <Combobox
              id={`${id}-vehiculo`}
              opciones={vehiculos}
              getKey={v => String(v.id)}
              getLabel={v => `${v.patente} · ${v.descripcion}`}
              getTextosBusqueda={v => [v.patente, v.descripcion]}
              valor={vehiculoId}
              // Un vehículo dado de baja no está en la lista de activos: se sigue viendo elegido.
              textoSinOpcion={
                gasto?.vehiculo ? `${gasto.vehiculo.patente} · ${gasto.vehiculo.descripcion}`
                  // La RLS de `vehiculos` es por sucursal actual: el embed puede llegar null.
                  : gasto?.vehiculo_id != null ? `Vehículo de ${sucursalDelGastoNombre}` : ''
              }
              onSeleccionar={v => setVehiculoId(String(v.id))}
              placeholder="Buscá por patente o modelo"
              textoSinResultados="No hay vehículos cargados"
              disabled={vehiculoOtraSucursal}
            />
            {vehiculoOtraSucursal && (
              <p className="mt-1 text-xs text-gray-500">
                {`Los vehículos son de ${sucursalActual.nombre}. Para cargar un gasto de un vehículo de ${sucursalDelGastoNombre}, cambiá de sucursal.`}
              </p>
            )}
            {pideLitros && (mostrarLitros ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                {/* Los litros no llevan miles (B20, D17): la tecla del punto es la coma. */}
                <CampoNumero
                  sinMiles
                  aria-label="Litros"
                  placeholder="Litros"
                  value={litrosTxt}
                  onChange={setLitrosTxt}
                  className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-right text-sm dark:bg-gray-700 dark:text-white"
                />
                {/* Los miles los pone el campo (B20, D17); una coma la rechaza el schema. */}
                <CampoNumero
                  entero
                  aria-label="Km del tablero"
                  placeholder="Km del tablero"
                  value={kmTxt}
                  onChange={setKmEditado}
                  className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg text-right text-sm dark:bg-gray-700 dark:text-white"
                />
              </div>
            ) : (
              <button type="button" className={cn(CLASE_LINK, 'mt-1')} onClick={() => setMostrarLitros(true)}>
                + litros y km del tablero
              </button>
            ))}
          </div>
        )}

        {/* Sucursal */}
        {puedeCompartir && variasSucursales && !edicion && !desdeCierre ? (
          <div>
            <label htmlFor={`${id}-sucursal`} className={CLASE_ETIQUETA}>
              Sucursal <span className="text-red-500">*</span>
            </label>
            <Lista
              id={`${id}-sucursal`}
              value={compartido ? 'compartido' : String(sucursalSel)}
              onChange={e => {
                if (e.target.value === 'compartido') {
                  setCompartido(true)
                  return
                }
                const elegida = Number(e.target.value)
                setSucursalSel(elegida)
                setCompartido(false)
                // Los vehículos son de la sucursal actual: al pasar a otra, el elegido ya no vale.
                if (elegida !== sucursalActual.id) setVehiculoId('')
              }}
              className={CLASE_SELECT}
            >
              {sucursalesUsuario.map(s => (
                <option key={s.id} value={String(s.id)}>{s.nombre}</option>
              ))}
              <option value="compartido">Compartido</option>
            </Lista>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Sucursal{' '}
              <span className="ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold bg-brand-100 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300">
                {sucursalDelGastoNombre}
              </span>
            </p>
            {puedeCompartir && puedeCambiarCompartido && otrasSucursales.length > 0 && (
              <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  className="w-4 h-4"
                  checked={compartido}
                  onChange={e => setCompartido(e.target.checked)}
                />
                Es compartido con {unirConY(otrasSucursales.map(s => s.nombre))}
              </label>
            )}
          </div>
        )}

        {puedeCompartir && compartido && (
          <div role="alert" className="flex items-start gap-3 p-3 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" aria-hidden="true" />
            <div className="text-sm text-amber-800 dark:text-amber-200 space-y-1">
              <p>
                <b>Gasto compartido entre {nombresActivas}.</b> Se reparte entre las dos según lo que vendió cada una en el mes, y lo ven los admins de las dos. Usalo sólo para lo que es de las dos, como la oficina o el contador.
              </p>
              {conCredito && (
                <p>
                  El crédito fiscal queda en {sucursalDelGastoNombre}: cargala desde la sucursal a cuyo nombre está la factura.
                </p>
              )}
            </div>
          </div>
        )}

        {puedeCompartir && compartido && (
          <RepartoSucursales
            idBase={`${id}-reparto`}
            sucursales={sucursalesActivas}
            textos={repartoTxt}
            onChange={(sid, t) => setRepartoTxt(prev => ({ ...prev, [sid]: t }))}
            montos={
              repartoError === null && Number.isFinite(montoTotal) && montoTotal > 0
                ? Object.fromEntries(
                  partesDeMonto(montoTotal, partesDelReparto as ParteReparto[]).map(p => [p.sucursal_id, p.monto]),
                )
                : null
            }
            error={repartoError}
            soloLectura={!puedeElegirReparto}
            pie={puedeElegirReparto
              ? 'Se guarda con el gasto y no cambia con las ventas.'
              : 'Se guarda con el gasto y no cambia con las ventas. Lo cambia sólo un admin de todas las sucursales.'}
          />
        )}

        {/* Con qué plata */}
        {desdeCierre && (
          <p className="text-sm text-gray-700 dark:text-gray-300">
            Con la plata de la rendición de <b className="text-gray-900 dark:text-white">{desdeCierre.transportistaNombre}</b> del {diaYMes(desdeCierre.fecha)}. Se descuenta del efectivo que entrega.
          </p>
        )}
        {mostrarPlata && (
          <div>
            <label htmlFor={`${id}-plata`} className={CLASE_ETIQUETA}>
              Con qué plata se pagó <span className="text-red-500">*</span>
            </label>
            <Lista
              id={`${id}-plata`}
              value={origen}
              onChange={e => setOrigen(e.target.value as typeof origen)}
              className={CLASE_SELECT}
            >
              <option value="oficina">La oficina</option>
              {/* La que ya tiene el gasto se ofrece aunque no haya llegado su lista. */}
              {(ofreceRendicion || origen === 'rendicion') && <option value="rendicion">Una rendición</option>}
              {(ofreceEmpleado || origen === 'empleado') && <option value="empleado">Un empleado</option>}
            </Lista>
            {origen === 'rendicion' && transportistas && (
              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Combobox
                  aria-label="Transportista de la rendición"
                  opciones={transportistas}
                  getKey={t => t.id}
                  getLabel={t => t.nombre}
                  valor={transportistaId}
                  textoSinOpcion={ini?.rendicion_transportista_id ? 'Otro usuario' : ''}
                  onSeleccionar={t => setTransportistaId(t.id)}
                  placeholder="Transportista"
                  textoSinResultados="No hay transportistas"
                />
                <input
                  type="date"
                  aria-label="Día de la rendición"
                  value={diaRendicion}
                  onChange={e => setDiaManual(e.target.value)}
                  className={CLASE_INPUT}
                />
              </div>
            )}
            {origen === 'empleado' && (
              <div className="mt-2">
                <Combobox
                  aria-label="Empleado que pagó"
                  opciones={opcionesEmpleado}
                  getKey={e => String(e.id)}
                  getLabel={e => e.nombre}
                  valor={empleadoId}
                  // Un empleado que ya no está en la lista se sigue viendo elegido.
                  textoSinOpcion={empleadoActual != null && String(empleadoActual) === empleadoId ? 'Otro empleado' : ''}
                  onSeleccionar={e => setEmpleadoId(String(e.id))}
                  placeholder="Empleado"
                  textoSinResultados="No hay empleados"
                />
              </div>
            )}
            <p className="mt-1 text-xs text-gray-500">
              {origen === 'rendicion'
                ? 'Se descuenta del efectivo que entrega ese día. Si esa rendición ya está cerrada, el gasto se carga desde «Editar cierre» en Rendiciones.'
                : origen === 'empleado'
                  ? 'Queda a su favor en su cuenta y se le devuelve con el sueldo.'
                  : 'Sale de la caja de la oficina: no toca ninguna rendición.'}
            </p>
          </div>
        )}

        {/* Mes */}
        <div className="text-sm text-gray-600 dark:text-gray-400 flex flex-wrap items-center gap-x-2 gap-y-1">
          <CalendarRange className="w-4 h-4 text-gray-500" aria-hidden="true" />
          <span>
            Va al resultado de <b className="text-gray-900 dark:text-white">{etiquetaMes(mesImputado)}</b>
          </span>
          <button type="button" className={CLASE_LINK} onClick={() => setMostrarMes(v => !v)}>
            cambiar
          </button>
        </div>
        {bloqueMesAbierto && (
          <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-sm space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800">
                <button
                  type="button"
                  aria-label="Mes anterior"
                  className="px-2 py-1 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-l-lg disabled:opacity-40 disabled:cursor-not-allowed"
                  disabled={mesImputado <= rangoMes.min}
                  onClick={() => setMesManual(sumarMeses(mesImputado, -1))}
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <span className="px-2 min-w-[130px] text-center text-gray-800 dark:text-gray-100 font-medium">
                  {etiquetaMes(mesImputado)}
                </span>
                <button
                  type="button"
                  aria-label="Mes siguiente"
                  className="px-2 py-1 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-r-lg disabled:opacity-40 disabled:cursor-not-allowed"
                  disabled={mesImputado >= rangoMes.max}
                  onClick={() => setMesManual(sumarMeses(mesImputado, 1))}
                >
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <label className="inline-flex items-center gap-2 text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  className="w-4 h-4"
                  checked={repartir}
                  onChange={e => setRepartirManual(e.target.checked)}
                />
                Repartir en
              </label>
              <span className="inline-flex items-center gap-1 text-gray-700 dark:text-gray-300">
                <CampoNumero
                  entero
                  aria-label="Meses del reparto"
                  disabled={!repartir}
                  value={mesesTxt ?? String(mesesSugeridos)}
                  motivo={motivoMeses}
                  onChange={setMesesTxt}
                  className="w-16 px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md text-right dark:bg-gray-700 dark:text-white disabled:opacity-50"
                />
                meses
              </span>
            </div>
            {rubro?.sugiere_mes_anterior && (
              <p className="text-xs text-gray-500">Este rubro corresponde al mes anterior al del pago.</p>
            )}
            {cuotaMensual != null && (
              <p className="rounded-md bg-brand-50 dark:bg-brand-900/20 text-brand-800 dark:text-brand-200 px-2.5 py-1.5">
                {`${formatPrecio(cuotaMensual)} por mes al resultado, de ${etiquetaMes(mesImputado)} a ${etiquetaMes(mesFin)}`}
              </p>
            )}
          </div>
        )}

        {/* Observación */}
        <div>
          {mostrarObs ? (
            <textarea
              aria-label="Observación"
              rows={2}
              value={observacion}
              onChange={e => setObservacion(e.target.value)}
              placeholder="Algo que convenga saber de este gasto"
              className={cn(CLASE_INPUT, 'text-sm')}
            />
          ) : (
            <button type="button" className={CLASE_LINK} onClick={() => setMostrarObs(true)}>
              + Agregar observación
            </button>
          )}
        </div>

        {errorKm && (
          <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <p className="text-sm text-red-600 dark:text-red-400">{MENSAJE_ERROR_KM}</p>
          </div>
        )}

        {error && (
          <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          </div>
        )}

        {/* N4/T2: dice por qué está frenado el Guardar y lleva al campo en rojo. */}
        <AvisoCamposEnRojo className="mb-2" />
        <div className="flex gap-3 pt-2">
          <Button type="button" variant="secondary" size="md" onClick={onClose} className="flex-1">
            Cancelar
          </Button>
          <Button type="submit" variant="primary" size="md" loading={guardando} disabled={guardando || cargandoKm || errorKm || rubrosCargando || ilegibles.hay || repartoError !== null} className="flex-1">
            {desdeCierre ? (edicion ? 'Aplicar cambios' : 'Agregar a la rendición') : 'Guardar gasto'}
          </Button>
        </div>
        {desdeCierre && (
          <p className="text-xs text-gray-500 text-center">{avisoDeGuardado}</p>
        )}
      </form>
    </RegistroIlegiblesContext.Provider>
    </ModalBase>
  )
}
