/**
 * La búsqueda y los filtros de una pantalla sobreviven a salir y volver (16-2).
 *
 * Viven EN MEMORIA, en este módulo: ni en `sessionStorage` ni en la dirección, así que recargar la
 * página arranca limpio. Van por pantalla + usuario + sucursal, se guarda sólo lo que difiere de
 * fábrica (las fechas de fábrica son relativas: no tocadas, se calculan de nuevo) y vencen al cambiar
 * el día argentino. Cambiar de usuario o de sucursal olvida todo. La página no se guarda.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { fechaLocalISO } from '../utils/formatters'

export interface AmbitoFiltros {
  usuarioId: string | null | undefined
  sucursalId: number | null | undefined
}

/** Sin usuario ni sucursal no se recuerda nada: para una vista montada sin su container. */
export const SIN_AMBITO: AmbitoFiltros = { usuarioId: null, sucursalId: null }

const memoria = new Map<string, { dia: string; cambios: object }>()
let ambitoVisto: string | null = null

/** No queda nada guardado: al cambiar de sucursal, al cerrar sesión y en los tests. */
export function olvidarFiltrosRecordados(): void {
  memoria.clear()
  ambitoVisto = null
}

/** La clave del usuario en la sucursal, o `null` si falta alguno (no se guarda nada). */
function observarAmbito({ usuarioId, sucursalId }: AmbitoFiltros): string | null {
  if (!usuarioId || sucursalId == null) return null
  const clave = `${usuarioId}|${sucursalId}`
  if (clave !== ambitoVisto) {
    if (ambitoVisto !== null) memoria.clear()
    ambitoVisto = clave
  }
  return clave
}

function leer<T>(pantalla: string, clave: string | null): Partial<T> {
  const guardado = clave ? memoria.get(`${clave}|${pantalla}`) : undefined
  return guardado && guardado.dia === fechaLocalISO() ? (guardado.cambios as Partial<T>) : {}
}

function guardar(pantalla: string, clave: string | null, cambios: object): void {
  if (!clave) return
  const k = `${clave}|${pantalla}`
  if (Object.keys(cambios).length === 0) memoria.delete(k)
  else memoria.set(k, { dia: fechaLocalISO(), cambios })
}

/** Deja puestos los filtros de una pantalla antes de entrar en ella; reemplazan a los que tuviera. */
export function dejarFiltros(pantalla: string, ambito: AmbitoFiltros, cambios: object): void {
  guardar(pantalla, observarAmbito(ambito), cambios)
}

const vacio = (v: unknown): boolean => v === undefined || v === null || v === false

function diferencias<T extends object>(fabrica: T, valores: T): Partial<T> {
  const cambios: Partial<T> = {}
  const claves = new Set([...Object.keys(fabrica), ...Object.keys(valores)]) as Set<keyof T & string>
  for (const k of claves) {
    if (fabrica[k] !== valores[k] && !(vacio(fabrica[k]) && vacio(valores[k]))) cambios[k] = valores[k]
  }
  return cambios
}

export interface OpcionesFiltros<T> {
  /** Qué queda puesto al cambiar de sucursal. Sin esto, todo vuelve a fábrica. */
  alCambiarDeSucursal?: (cambios: Partial<T>) => Partial<T>
}

export interface FiltrosRecordados<T> {
  filtros: T
  cambiar: (parche: Partial<T> | ((actual: T) => Partial<T>)) => void
  limpiar: () => void
  /** Hay algo distinto de fábrica. */
  hayCambios: boolean
}

export function useFiltrosRecordados<T extends object>(
  pantalla: string,
  ambito: AmbitoFiltros,
  fabrica: () => T,
  opciones: OpcionesFiltros<T> = {},
): FiltrosRecordados<T> {
  const usuarioId = ambito.usuarioId ?? null
  const sucursalId = ambito.sucursalId ?? null
  const clave = observarAmbito(ambito)

  const [estado, setEstado] = useState(() => ({
    usuarioId,
    sucursalId,
    clave,
    base: fabrica(),
    cambios: leer<T>(pantalla, clave),
  }))

  // Cambió el usuario o la sucursal con la pantalla abierta: se ajusta en el render.
  let vigente = estado
  if (estado.usuarioId !== usuarioId || estado.sucursalId !== sucursalId) {
    const otroUsuario = estado.usuarioId !== null && estado.usuarioId !== usuarioId
    const otraSucursal = estado.sucursalId !== null && estado.sucursalId !== sucursalId
    const base = fabrica()
    let cambios: Partial<T>
    if (otroUsuario) cambios = leer<T>(pantalla, clave)
    else if (otraSucursal) {
      cambios = opciones.alCambiarDeSucursal?.(estado.cambios) ?? leer<T>(pantalla, clave)
      guardar(pantalla, clave, cambios)
    } else cambios = { ...leer<T>(pantalla, clave), ...estado.cambios }
    vigente = { usuarioId, sucursalId, clave, base, cambios }
    setEstado(vigente)
  }

  const cambiar = useCallback((parche: Partial<T> | ((actual: T) => Partial<T>)) => {
    setEstado(previo => {
      const actual: T = { ...previo.base, ...previo.cambios }
      const nuevo: T = { ...actual, ...(typeof parche === 'function' ? parche(actual) : parche) }
      const cambios = diferencias(previo.base, nuevo)
      guardar(pantalla, previo.clave, cambios)
      return { ...previo, cambios }
    })
  }, [pantalla])

  const limpiar = useCallback(() => {
    setEstado(previo => {
      guardar(pantalla, previo.clave, {})
      return { ...previo, base: fabrica(), cambios: {} }
    })
  }, [pantalla, fabrica])

  const filtros = useMemo((): T => ({ ...vigente.base, ...vigente.cambios }), [vigente.base, vigente.cambios])

  return { filtros, cambiar, limpiar, hayCambios: Object.keys(vigente.cambios).length > 0 }
}

/** La página de la lista: no se guarda y vuelve a la 1 al cambiar de usuario o de sucursal. */
export function usePaginaPorAmbito({ usuarioId, sucursalId }: AmbitoFiltros) {
  const [pagina, setPagina] = useState(1)
  const marca = `${usuarioId ?? ''}|${sucursalId ?? ''}`
  const [marcaVista, setMarcaVista] = useState(marca)
  if (marcaVista !== marca) {
    setMarcaVista(marca)
    setPagina(1)
  }
  return [pagina, setPagina] as const
}

/**
 * Un chofer, zona o rubro guardado que ya no está en la lista dejaría la pantalla vacía y el
 * desplegable mostrando «Todos»: se suelta. Con la lista vacía (todavía no llegó) se espera.
 */
export function useSoltarFiltroHuerfano(
  valor: string | null | undefined,
  ids: ReadonlyArray<string>,
  soltar: () => void,
  neutros: ReadonlyArray<string> = [],
): void {
  const huerfano = !!valor && !neutros.includes(valor) && ids.length > 0 && !ids.includes(valor)
  useEffect(() => {
    if (huerfano) soltar()
  }, [huerfano, soltar])
}
