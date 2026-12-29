import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase, setSucursalHeader } from '../lib/supabase'
import type { UsuarioSucursalDB, RolUsuario } from '../types'
import { notifyError } from '../hooks/supabase/base'
import { esMotivoDeUsuarioDesactivado, pedirRevalidacionDelPerfil } from '../utils/revalidarPerfil'
import { logger } from '../utils/logger'
import { esFalloDeRed } from '../utils/falloDeRed'
import { EVENTO_SESION_RENOVADA } from '../lib/sesionGuardada'
import { SUCURSAL_STORAGE_KEY, SUCURSALES_CACHEADAS_STORAGE_KEY } from '../lib/sucursalStorageKey'
import { olvidarFiltrosRecordados } from '../hooks/useFiltrosRecordados'

/** Exportada para que `useAuth` pueda leer la sucursal activa al hacer logout. */
export { SUCURSAL_STORAGE_KEY }

export interface SucursalInfo {
  id: number
  nombre: string
  rol: RolUsuario // perfiles.rol: el mismo en toda sucursal desde la 486 (#1519)
  /**
   * Capacidades operativas EXTRA en esta sucursal (tabla perfil_roles, mig 155).
   * Se SUMAN a `rol`; no lo reemplazan. Caso de uso: el preventista de Taco Pozo
   * que acompaña al camión y también reparte.
   */
  rolesExtra: RolUsuario[]
}

export interface SucursalContextValue {
  /**
   * Dueño de la sesión. Vive acá porque es el dato que necesita todo lo que
   * está aislado por usuario **además** de por sucursal — hoy, la cola offline
   * de IndexedDB, que es del teléfono y no de la sesión: sin saber quién está
   * adentro, el usuario B veía y replayaba los pedidos encolados por A.
   */
  userId: string | null
  currentSucursalId: number | null
  currentSucursalNombre: string | null
  currentSucursalRol: RolUsuario | null
  /** Roles extra en la sucursal activa. Ver SucursalInfo.rolesExtra. */
  currentSucursalRolesExtra: RolUsuario[]
  sucursales: SucursalInfo[]
  loading: boolean
  /**
   * No se pudo saber qué sucursales tiene (la consulta falló o pasó `ESPERA_MAXIMA_MS`) y no hay
   * copia guardada. No es «no tiene ninguna»: eso lo contesta el servidor.
   */
  sinRespuesta: boolean
  /** Vuelve a preguntar las sucursales, sin descartar la respuesta que esté por llegar. */
  reintentar: () => void
  hasMultipleSucursales: boolean
  /**
   * Cambia de sucursal y dice cómo terminó (N1 de la revisión de B12a): `ok`, `rechazado` (el
   * servidor dijo que no) o `fallo` (no hubo respuesta: red). Quien sólo cambia puede ignorarlo.
   */
  switchSucursal: (sucursalId: number) => Promise<ResultadoCambioSucursal>
}

/** Cómo terminó `switchSucursal`. */
export type ResultadoCambioSucursal = 'ok' | 'rechazado' | 'fallo'

/**
 * Últimas sucursales que el servidor confirmó para este usuario.
 *
 * Este contexto bloquea el arranque: si la consulta falla, `sucursales` queda
 * vacío y la app muestra "sin sucursal asignada". Sin señal eso convertía un
 * arranque offline en un cartel de error, con `MainApp` montado pero inservible
 * — justo el escenario para el que existe toda la maquinaria offline.
 *
 * Se usa cuando la consulta falló, por la red o por un error pasajero del
 * servidor, o cuando tarda demasiado. Si el servidor contesta que el usuario no
 * tiene sucursales, eso es una respuesta y se respeta: el cartel es correcto
 * (ver C6, que reemplazó el fallback fantasma a la sucursal id=1).
 */
const CLAVE_SUCURSALES_CACHEADAS = SUCURSALES_CACHEADAS_STORAGE_KEY

function guardarSucursalesCacheadas(userId: string, sucursales: SucursalInfo[]): void {
  try {
    localStorage.setItem(CLAVE_SUCURSALES_CACHEADAS, JSON.stringify({ userId, sucursales }))
  } catch {
    // Sin storage se arranca sin caché: es una mejora, no un requisito.
  }
}

function leerSucursalesCacheadas(userId: string): SucursalInfo[] | null {
  try {
    const crudo = localStorage.getItem(CLAVE_SUCURSALES_CACHEADAS)
    if (!crudo) return null
    const guardado = JSON.parse(crudo) as { userId?: string; sucursales?: SucursalInfo[] }
    // De ESTE usuario y de nadie más: en un teléfono compartido, las sucursales
    // del anterior le darían a este acceso a un tenant que no es suyo.
    if (guardado?.userId !== userId || !Array.isArray(guardado.sucursales)) {
      // Lo de otro usuario no se usa y tampoco se deja en el teléfono.
      if (guardado?.userId !== userId) localStorage.removeItem(CLAVE_SUCURSALES_CACHEADAS)
      return null
    }
    return guardado.sucursales.length > 0 ? guardado.sucursales : null
  } catch {
    return null
  }
}

const SIN_ROLES_EXTRA: RolUsuario[] = []

/**
 * Cuánto se espera la respuesta antes de seguir con la copia guardada o de ofrecer «Reintentar».
 * El tope va acá y no en el fetch, que no tiene plazo a propósito (`lib/supabase.ts`).
 */
const ESPERA_MAXIMA_MS = 4000

const MENSAJE_CAMBIO_SUCURSAL_FALLO = 'No se pudo cambiar de sucursal. Revisá tu conexión y probá de nuevo.'
const MENSAJE_CAMBIO_SUCURSAL_RECHAZADO = 'No tenés acceso a esa sucursal, así que no se cambió.'

/** `cambiar_sucursal` contesta `{ success: false, error }` (no un error) cuando rechaza el cambio. */
function cambioDeSucursalRechazado(data: unknown): boolean {
  return (data as { success?: unknown } | null | undefined)?.success === false
}

/**
 * El motivo que manda el server («No autorizado para esta sucursal», «Usuario desactivado»…),
 * cuando viene. Sin motivo, el texto genérico: decir «no tenés acceso» a un desactivado era mentir.
 */
function mensajeDeCambioRechazado(data: unknown): string {
  const motivo = (data as { error?: unknown } | null | undefined)?.error
  return typeof motivo === 'string' && motivo.trim() !== ''
    ? `No se cambió de sucursal: ${motivo.trim()}.`
    : MENSAJE_CAMBIO_SUCURSAL_RECHAZADO
}

const SucursalContext = createContext<SucursalContextValue | null>(null)

interface SucursalProviderProps {
  children: ReactNode
  userId: string | null
  globalRol: RolUsuario | null
}

export function SucursalProvider({ children, userId, globalRol }: SucursalProviderProps): React.ReactElement {
  const [sucursales, setSucursales] = useState<SucursalInfo[]>([])
  const [currentSucursalId, setCurrentSucursalId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [sinRespuesta, setSinRespuesta] = useState(false)
  /** `preguntar` del efecto de abajo, para «Reintentar». */
  const preguntarRef = useRef<((aPedido: boolean) => void) | null>(null)
  /** La sucursal activa de ESTA pestaña y de quién es: la del storage la puede cambiar otra. */
  const activaRef = useRef<{ userId: string; id: number } | null>(null)
  const queryClient = useQueryClient()

  // Load usuario_sucursales when userId changes
  useEffect(() => {
    // Se cerró la sesión: los filtros recordados no esperan a que se abra otra pantalla.
    if (!userId) olvidarFiltrosRecordados()
    if (!userId || !globalRol) {
      setSucursales([])
      setCurrentSucursalId(null)
      setSucursalHeader(null)
      activaRef.current = null
      setSinRespuesta(false)
      setLoading(false)
      return
    }

    // Cambió el usuario o el rol (o se desmontó): nada de lo que se preguntó sirve ya.
    let cancelled = false
    /** Número de la última consulta que salió, y de la última cuya respuesta se usó. */
    let ultima = 0
    let aplicada = 0
    /** El servidor contestó las dos consultas: no hace falta volver a preguntar. */
    let confirmado = false
    /** La última consulta salió hace menos de `ESPERA_MAXIMA_MS` y no contestó. */
    let esperando = false
    let tope: ReturnType<typeof setTimeout> | undefined

    /** Elige la sucursal activa de una lista ya resuelta y setea el header. */
    const activar = (lista: SucursalInfo[], idPorDefecto?: number) => {
      setSinRespuesta(false)
      setSucursales(lista)
      const storedId = localStorage.getItem(SUCURSAL_STORAGE_KEY)
      const deEstaPestana = activaRef.current?.userId === userId ? activaRef.current.id : null
      const storedNum = deEstaPestana ?? (storedId ? parseInt(storedId, 10) : null)
      const activeId = storedNum && lista.some(s => s.id === storedNum)
        ? storedNum
        : (idPorDefecto ?? lista[0].id)
      setCurrentSucursalId(activeId)
      setSucursalHeader(activeId)
      activaRef.current = { userId, id: activeId }
      localStorage.setItem(SUCURSAL_STORAGE_KEY, String(activeId))
    }

    /**
     * No se pudo saber: se sigue con las sucursales que el servidor confirmó la
     * última vez, y sin copia se ofrece reintentar. Un error pasajero de la base
     * tampoco es «no tiene sucursales». Si ya hay una respuesta en uso, se queda.
     */
    const seguirSinRespuesta = () => {
      if (aplicada > 0) return
      const cacheadas = leerSucursalesCacheadas(userId)
      if (!cacheadas) {
        setSinRespuesta(true)
        return
      }
      logger.warn('[SucursalContext] Sin respuesta: se usan las últimas sucursales conocidas')
      // El rol es el del perfil (#1519), que puede haber cambiado desde que se guardó la copia.
      activar(cacheadas.map(s => ({ ...s, rol: globalRol })))
      setLoading(false)
    }

    /**
     * Cada pregunta es una consulta nueva y no anula las anteriores: vale la primera que conteste,
     * salvo que ya haya contestado una que salió después. `aPedido`: la espera el usuario.
     */
    const preguntar = async (aPedido: boolean): Promise<void> => {
      const numero = ++ultima
      /** Mientras haya una más nueva en curso, el fallo de ésta no dice nada. */
      const fallar = () => {
        if (cancelled || numero !== ultima) return
        esperando = false
        clearTimeout(tope)
        seguirSinRespuesta()
        setLoading(false)
      }
      esperando = true
      clearTimeout(tope)
      // La consulta sigue: si contesta después del tope, vale lo que contesta.
      tope = setTimeout(() => {
        esperando = false
        seguirSinRespuesta()
      }, ESPERA_MAXIMA_MS)
      if (aPedido) {
        setLoading(true)
        setSinRespuesta(false)
      }
      try {
        // Los roles extra se piden SIN filtrar por sucursal: la policy
        // perfil_roles_select_propio no depende del header X-Sucursal-ID, que
        // en este punto todavia no esta seteado (se setea mas abajo).
        const [{ data, error }, rolesExtraRes] = await Promise.all([
          supabase
            .from('usuario_sucursales')
            // Sin `rol`: desde la 486 (#1519) el rol es perfiles.rol en toda
            // sucursal, y la columna se dropea en #1525.
            .select('id, usuario_id, sucursal_id, es_default, sucursal:sucursales(id, nombre)')
            .eq('usuario_id', userId),
          supabase
            .from('perfil_roles')
            .select('sucursal_id, rol')
            .eq('usuario_id', userId),
        ])

        // Antes de tocar la copia guardada: puede ser ya la de otro usuario.
        if (cancelled || numero < aplicada) return

        if (error) {
          logger.error('[SucursalContext] Error loading sucursales:', error)
          fallar()
          return
        }

        aplicada = numero
        confirmado = !rolesExtraRes.error
        if (numero === ultima) {
          esperando = false
          clearTimeout(tope)
        }

        const rolesExtraPorSucursal = new Map<number, RolUsuario[]>()
        // Tolerante a fallo a proposito: este contexto bloquea el arranque de
        // la app. Se usan los de la copia guardada, y así tampoco se la pisa con
        // una lista sin ellos; sin copia, el usuario entra con su rol primario.
        if (rolesExtraRes.error) {
          logger.warn('[SucursalContext] No se pudieron cargar los roles extra:', rolesExtraRes.error)
          for (const s of leerSucursalesCacheadas(userId) ?? []) {
            rolesExtraPorSucursal.set(s.id, s.rolesExtra ?? SIN_ROLES_EXTRA)
          }
        }
        for (const fila of (rolesExtraRes.data ?? []) as Array<{ sucursal_id: number; rol: string }>) {
          const acumulado = rolesExtraPorSucursal.get(fila.sucursal_id) ?? []
          acumulado.push(fila.rol as RolUsuario)
          rolesExtraPorSucursal.set(fila.sucursal_id, acumulado)
        }

        if (!data || data.length === 0) {
          logger.warn('[SucursalContext] Usuario sin sucursales asignadas')
          setSinRespuesta(false)
          setSucursales([])
          setCurrentSucursalId(null)
          setSucursalHeader(null)
          activaRef.current = null
          setLoading(false)
          return
        }

        const mapped: SucursalInfo[] = (data as unknown as UsuarioSucursalDB[]).map(us => {
          const sucNombre = (us.sucursal as unknown as { id: number; nombre: string })?.nombre ?? `Sucursal ${us.sucursal_id}`
          return {
            id: us.sucursal_id,
            nombre: sucNombre,
            rol: globalRol,
            rolesExtra: rolesExtraPorSucursal.get(us.sucursal_id) ?? SIN_ROLES_EXTRA,
          }
        })

        guardarSucursalesCacheadas(userId, mapped)

        // Determine active sucursal: check localStorage first, then es_default, then first
        const defaultEntry = (data as unknown as UsuarioSucursalDB[]).find(us => us.es_default)
        activar(mapped, defaultEntry?.sucursal_id)
        setLoading(false)
      } catch (err) {
        logger.error('[SucursalContext] Exception loading sucursales:', err)
        fallar()
      }
    }

    // Se está trabajando con la copia, o sin saber los roles extra: al volver la red o renovarse la
    // sesión se pregunta de nuevo, sin tocar la pantalla. Si falla, se sigue con lo que hay.
    const alRecuperar = () => {
      if (!confirmado && !esperando) void preguntar(false)
    }

    preguntarRef.current = aPedido => { void preguntar(aPedido) }
    void preguntar(true)
    window.addEventListener('online', alRecuperar)
    window.addEventListener(EVENTO_SESION_RENOVADA, alRecuperar)

    return () => {
      cancelled = true
      preguntarRef.current = null
      clearTimeout(tope)
      window.removeEventListener('online', alRecuperar)
      window.removeEventListener(EVENTO_SESION_RENOVADA, alRecuperar)
    }
  }, [userId, globalRol])

  const reintentar = useCallback(() => preguntarRef.current?.(true), [])

  const switchSucursal = useCallback(async (sucursalId: number): Promise<ResultadoCambioSucursal> => {
    if (sucursalId === currentSucursalId) return 'ok'
    if (!userId) return 'fallo'

    try {
      // Call RPC to update es_default in DB
      const { data, error } = await supabase.rpc('cambiar_sucursal', { p_sucursal_id: sucursalId })
      if (error) {
        logger.error('[SucursalContext] Error switching sucursal:', error)
        notifyError(MENSAJE_CAMBIO_SUCURSAL_FALLO)
        // Sin respuesta (red) no es un «no» del servidor (N1).
        return esFalloDeRed(error) ? 'fallo' : 'rechazado'
      }
      // 1563-b3: `cambiar_sucursal` NO lanza cuando rechaza: contesta
      // `{ success: false, error }` con status 200 ("No autorizado para esta
      // sucursal"). Mirar sólo `error` daba el cambio por hecho: el header y la
      // sucursal activa quedaban en una sucursal que el servidor no confirmó.
      if (cambioDeSucursalRechazado(data)) {
        logger.warn('[SucursalContext] cambiar_sucursal rechazó el cambio:', data)
        notifyError(mensajeDeCambioRechazado(data))
        // «Usuario desactivado»: que `useAuth` lo confirme con el perfil y lo saque.
        if (esMotivoDeUsuarioDesactivado((data as { error?: unknown }).error)) pedirRevalidacionDelPerfil()
        return 'rechazado'
      }

      olvidarFiltrosRecordados()
      setSucursalHeader(sucursalId)
      activaRef.current = { userId, id: sucursalId }
      // Se redibuja ya, antes de invalidar: si no, las consultas en pantalla todavía llevan la clave de la
      // sucursal anterior, salen con el encabezado de la nueva y la respuesta queda a nombre de la vieja,
      // también en el teléfono (la configuración, los combos).
      flushSync(() => setCurrentSucursalId(sucursalId))
      localStorage.setItem(SUCURSAL_STORAGE_KEY, String(sucursalId))

      // Invalidate ALL queries so data refetches for new sucursal
      await queryClient.invalidateQueries()
      return 'ok'
    } catch (err) {
      logger.error('[SucursalContext] Exception switching sucursal:', err)
      notifyError(MENSAJE_CAMBIO_SUCURSAL_FALLO)
      return esFalloDeRed(err) ? 'fallo' : 'rechazado'
    }
  }, [currentSucursalId, userId, queryClient])

  const value = useMemo<SucursalContextValue>(() => {
    const currentSucursal = sucursales.find(s => s.id === currentSucursalId)
    return {
      userId,
      currentSucursalId,
      currentSucursalNombre: currentSucursal?.nombre ?? null,
      currentSucursalRol: currentSucursal?.rol ?? globalRol,
      currentSucursalRolesExtra: currentSucursal?.rolesExtra ?? SIN_ROLES_EXTRA,
      sucursales,
      loading,
      sinRespuesta,
      reintentar,
      hasMultipleSucursales: sucursales.length > 1,
      switchSucursal,
    }
  }, [userId, currentSucursalId, sucursales, loading, sinRespuesta, reintentar, globalRol, switchSucursal])

  return (
    <SucursalContext.Provider value={value}>
      {children}
    </SucursalContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSucursal(): SucursalContextValue {
  const context = useContext(SucursalContext)
  if (!context) {
    throw new Error('useSucursal debe usarse dentro de un SucursalProvider')
  }
  return context
}

export default SucursalContext
