/* eslint-disable react-refresh/only-export-components */
import { useState, useEffect, useLayoutEffect, createContext, useContext, useRef, useCallback, ReactNode } from 'react'
import { isAuthApiError, isAuthRefreshDiscardedError, isAuthRetryableFetchError, Session, User } from '@supabase/supabase-js'
import { supabase } from './base'
import { logger } from '../../utils/logger'
import { beginAuthTrace, logAuthEvent, logAuthTiming, resetAuthTrace } from '../../utils/authPerformance'
import { esFalloDeRed } from '../../utils/falloDeRed'
import { fijarUsuarioRequestIds } from '../../utils/requestIdPersistente'
import { fijarUsuarioNotificaciones } from '../../utils/notificacionesGuardadas'
import { olvidarBorradoresDeOtrosUsuarios } from '../../utils/borradorCompraClaves'
import { limpiarDatosSensiblesLocales } from '../../lib/limpiezaLocal'
import { olvidarRastroDeOtrosUsuarios } from '../../lib/offlineDb'
import { EVENTO_SESION_RENOVADA, leerSesionGuardada, olvidarSesionPorRenovar } from '../../lib/sesionGuardada'
import { queryClient } from '../../lib/queryClient'
import { guardarAvisoDeCierre, leerAvisoDeCierre } from '../../utils/avisoDeCierreDeSesion'
import { EVENTO_REVALIDAR_PERFIL } from '../../utils/revalidarPerfil'
import type { RolUsuario } from '../../types'
import { PERFIL_COLUMNAS } from '../../lib/perfilColumnas'

/**
 * Cuanto aguanta la sesion sin uso. Se cuenta USO REAL: el tiempo que la app
 * paso suspendida o en segundo plano no suma.
 *
 * El bug que arregla: el timer era un unico setTimeout de 8 h. En el iPhone,
 * con la app agregada al inicio, iOS la suspende al cerrarla y el timeout
 * queda pendiente; al volver a abrirla a la manana siguiente el temporizador
 * ya estaba vencido y disparaba el logout en el acto. La usuaria lo vivia como
 * "cada cierto tiempo se me cierra la sesion sola".
 */
const INACTIVITY_TIMEOUT_MS = 8 * 60 * 60 * 1000
/** Cada cuanto se suma inactividad. Fino para no pasarse del plazo por mucho. */
const INACTIVITY_TICK_MS = 60 * 1000
/**
 * Un salto mayor a esto entre dos ticks significa que el navegador congelo los
 * timers (app suspendida, pestania dormida): ese tiempo no es uso, no cuenta.
 */
const INACTIVITY_SALTO_MAX_MS = INACTIVITY_TICK_MS * 3
/** Cada cuánto se revalida el perfil con la sesión abierta (pestaña visible y con red). */
const REVALIDACION_PERFIL_MS = 7 * 60 * 1000
/** Mínimo entre dos revalidaciones por foco, visibilidad o intervalo. */
const REVALIDACION_MIN_MS = 60 * 1000
/**
 * Mínimo entre dos recuperaciones por renovación de la sesión. Con el reloj del teléfono adelantado,
 * cada pedido renueva la sesión: sin esto, dos consultas que siguen fallando se despiertan una a la otra,
 * y la relectura de un perfil que no contesta se despierta a sí misma.
 */
const RECUPERACION_MIN_MS = 30 * 1000
const AUTH_REQUEST_TIMEOUT_MS = 15000
const AUTH_BOOTSTRAP_FAILSAFE_TIMEOUT_MS = AUTH_REQUEST_TIMEOUT_MS + 3000

type ActivityEventName =
  | 'mousedown'
  | 'keydown'
  | 'touchstart'
  | 'scroll'
  | 'mousemove'
  | 'click'
  | 'input'
  | 'touchmove'

const ACTIVITY_EVENTS: ActivityEventName[] = [
  'mousedown',
  'keydown',
  'touchstart',
  'touchmove',
  'scroll',
  'mousemove',
  'click',
  'input'
]

/** Lo que dice el login. Contiene «perfil»: `LoginScreen` sólo muestra tal cual los mensajes que lo nombran. */
const MENSAJE_PERFIL_DESACTIVADO = 'Tu perfil está desactivado. Consultá con el administrador.'

export interface Perfil {
  id: string;
  nombre: string;
  /** No viene de `perfiles` (1601-b5): el propio está en la sesión (`user.email`). */
  email?: string;
  rol: RolUsuario;
  zona?: string;
  activo: boolean;
  /** Entró con una clave provisoria: la app le pide elegir la suya antes que nada (App.tsx). */
  clave_provisoria?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface AuthContextValue {
  user: User | null;
  perfil: Perfil | null;
  loading: boolean;
  authReady: boolean;
  login: (email: string, password: string) => Promise<{ user: User | null; session: unknown }>;
  logout: () => Promise<void>;
  isAdmin: boolean;
  isPreventista: boolean;
  isTransportista: boolean;
  isEncargado: boolean;
  isAdminOrEncargado: boolean;
  zonaUsuario: string | undefined;
}

const AuthContext = createContext<AuthContextValue | null>(null)

interface AuthProviderProps {
  children: ReactNode;
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timeoutId)
        resolve(value)
      },
      (error) => {
        clearTimeout(timeoutId)
        reject(error)
      }
    )
  })
}

/**
 * Último perfil conocido, para arrancar sin señal.
 *
 * EL BUG QUE ARREGLA: abrir la PWA sin red cerraba la sesión. El token guardado
 * era válido, pero `fetchPerfil` fallaba por red, el refresh también, y el
 * bootstrap terminaba en `signOutLocal` — o sea, se descartaba un token bueno
 * por no poder leer una fila. El preventista quedaba en la pantalla de login,
 * sin señal para volver a entrar, con `MainApp` sin montar: ni la cola offline
 * ni nada de lo que la app tiene para funcionar sin conexión.
 *
 * Mismo criterio que `leerMontoMinimoCacheado` con la política comercial: lo
 * último que se supo es mejor que nada cuando no hay a quién preguntarle.
 */
const CLAVE_PERFIL_CACHEADO = 'distribuidora:ultimo-perfil'

function guardarPerfilCacheado(perfil: Perfil): void {
  try {
    localStorage.setItem(CLAVE_PERFIL_CACHEADO, JSON.stringify(perfil))
  } catch {
    // Sin storage se arranca sin caché: es una mejora, no un requisito.
  }
}

/** Eligió su clave: sin esto, una recarga sin señal la volvía a pedir con lo guardado en el teléfono. */
export function perfilGuardadoYaEligioClave(userId: string | undefined): void {
  const guardado = userId ? leerPerfilCacheado(userId) : null
  if (guardado) guardarPerfilCacheado({ ...guardado, clave_provisoria: false })
}

/**
 * Quien elige salir borra el perfil guardado antes de cerrar la sesión. Si la sesión ya no está y el perfil sigue, no
 * salió: el servidor la rechazó (se cambió la clave en otro equipo y el pase ya había vencido) o la cerró otra
 * pestaña por lo mismo. Deja dicho por qué, salvo que ya haya un motivo.
 */
function avisarSiNoEligioSalir(): boolean {
  let habiaPerfil = false
  try {
    habiaPerfil = localStorage.getItem(CLAVE_PERFIL_CACHEADO) !== null
  } catch {
    // Sin storage no se sabe: se trata como una salida elegida, igual que antes.
  }
  if (habiaPerfil && leerAvisoDeCierre() === null) guardarAvisoDeCierre('sesion-cerrada')
  return habiaPerfil
}

function leerPerfilCacheado(userId: string): Perfil | null {
  try {
    const crudo = localStorage.getItem(CLAVE_PERFIL_CACHEADO)
    if (!crudo) return null
    const perfil = JSON.parse(crudo) as Perfil
    // Del usuario de ESTA sesión y de nadie más: en un teléfono compartido, el
    // perfil cacheado del anterior le daría a este el rol del otro. Y uno desactivado no
    // sirve para arrancar sin señal (1600-b15).
    return perfil?.id === userId && perfil.activo !== false ? perfil : null
  } catch {
    return null
  }
}

/**
 * Cierra la sesión de este teléfono, sin llevarse la del que entre después.
 *
 * Con la sesión vencida, `signOut` espera la renovación en curso (hasta 30 s sin señal) y recién
 * ahí borra la sesión que haya en ese momento: en un teléfono compartido, si mientras tanto
 * entró otro, lo sacaba a él. Por eso la vencida se borra ya, y al terminar la espera sólo se
 * llama a `signOut` (que avisa a las otras pestañas) si nadie entró. Sin sesión guardada es igual:
 * la espera puede ser la del que salió antes (el que entra escribió mal la clave).
 */
async function cerrarSesionDeSupabase(): Promise<void> {
  if (olvidarSesionPorRenovar() || !leerSesionGuardada()) {
    await supabase.auth.initialize()
    if (leerSesionGuardada()) return
  }
  await supabase.auth.signOut({ scope: 'local' })
}

/**
 * ¿La renovación falló sin que el servidor rechazara esta sesión? No hubo servidor, pidió esperar
 * (429), o el teléfono ya tiene otra sesión del mismo usuario: la renovó otra pestaña, y la
 * librería descarta la de ésta o el servidor contesta «ya usada».
 */
function renovacionSinRechazo(error: unknown, usuarioId: string, tokenAntes: string | undefined): boolean {
  if (isAuthRetryableFetchError(error) || esFalloDeRed(error)) return true
  if (isAuthApiError(error) && error.status === 429) return true
  const ahora = leerSesionGuardada()
  if (ahora?.user.id !== usuarioId) return false
  return isAuthRefreshDiscardedError(error) || ahora.refresh_token !== tokenAntes
}

/**
 * Resultado de resolver el perfil. `huboServidor: false` significa que la
 * respuesta nunca llegó — ahí no se toca la sesión.
 */
interface ResultadoPerfil {
  perfil: Perfil | null
  huboServidor: boolean
  /**
   * El servidor contestó y el perfil está desactivado (1600-b15): no es lo mismo que "no
   * se pudo leer" (red) ni que "no existe". Con `desactivado`, `perfil` es null a propósito.
   */
  desactivado?: boolean
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUserState] = useState<User | null>(null)
  const [perfil, setPerfilState] = useState<Perfil | null>(null)
  const [bootstrapLoading, setBootstrapLoading] = useState(true)
  const [authTransitionLoading, setAuthTransitionLoading] = useState(false)

  const mountedRef = useRef(true)
  const userIdRef = useRef<string | null>(null)
  const perfilRef = useRef<Perfil | null>(null)
  const bootstrapLoadingRef = useRef(true)
  const perfilRequestsRef = useRef<Map<string, Promise<ResultadoPerfil>>>(new Map())
  /** El perfil que se está mostrando salió del caché y hay que rehidratarlo. */
  const perfilDesdeCacheRef = useRef(false)
  const ultimaRecuperacionRef = useRef(-Infinity)
  const signOutPromiseRef = useRef<Promise<void> | null>(null)
  const authEventTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  const authEventChainRef = useRef<Promise<void>>(Promise.resolve())

  const setUser = useCallback((nextUser: User | null) => {
    userIdRef.current = nextUser?.id ?? null
    // Las claves de los cobros sin confirmar son de cada usuario (#1410), y
    // las notificaciones guardadas también (INF-5, #1563).
    fijarUsuarioRequestIds(nextUser?.id ?? null)
    fijarUsuarioNotificaciones(nextUser?.id ?? null)
    // Los borradores de compra de otros usuarios no quedan para éste; los suyos
    // se conservan (no se borran al cerrar sesión).
    if (nextUser) {
      olvidarBorradoresDeOtrosUsuarios(nextUser.id)
      // Y el rastro de lo que otro descartó en la cola offline (lleva lo que cargó).
      olvidarRastroDeOtrosUsuarios(nextUser.id).catch(err => {
        logger.warn('[useAuth] No se pudo limpiar el rastro de otros usuarios:', err)
      })
    }
    setUserState(nextUser)
  }, [])

  const setPerfil = useCallback((nextPerfil: Perfil | null) => {
    perfilRef.current = nextPerfil
    setPerfilState(nextPerfil)
  }, [])

  // La ref se pone al día en el commit, no durante el render (react-hooks/refs, #1772): el layout
  // effect corre antes que cualquier efecto y que cualquier handler, que es donde se lee.
  useLayoutEffect(() => {
    perfilRef.current = perfil
    bootstrapLoadingRef.current = bootstrapLoading
  })

  const clearLocalAuthState = useCallback(() => {
    setUser(null)
    setPerfil(null)
  }, [setPerfil, setUser])

  const signOutLocal = useCallback(async (reason: string) => {
    if (signOutPromiseRef.current) {
      return signOutPromiseRef.current
    }

    const signOutPromise = (async () => {
      logger.warn('[useAuth] Clearing local auth state:', reason)
      // Como en el logout (1600-b7): lo del usuario que sale se borra del teléfono.
      // Se lee antes de limpiar el estado, que lo deja en null; el SIGNED_OUT que
      // dispara el signOut de abajo ya no lo sabría. Las claves de reintento no:
      // el que sale así es casi siempre el mismo que vuelve a entrar (ver
      // `conservarClavesDeReintento`).
      const usuarioQueSale = userIdRef.current
      clearLocalAuthState()
      limpiarDatosSensiblesLocales(usuarioQueSale, { conservarClavesDeReintento: true })
      if (mountedRef.current) {
        setAuthTransitionLoading(false)
      }
      try {
        await cerrarSesionDeSupabase()
      } catch (err) {
        logger.error('[useAuth] Error during local signOut:', err)
      } finally {
        signOutPromiseRef.current = null
      }
    })()

    signOutPromiseRef.current = signOutPromise
    return signOutPromise
  }, [clearLocalAuthState])

  const fetchPerfil = useCallback(async (userId: string): Promise<ResultadoPerfil> => {
    const existingRequest = perfilRequestsRef.current.get(userId)
    if (existingRequest) {
      return existingRequest
    }

    const startedAt = now()

    const request = (async (): Promise<ResultadoPerfil> => {
      try {
        const { data, error } = await withTimeout(
          supabase
            .from('perfiles')
            // Sin `*` ni email (1601-b5): el email propio sale de la sesión.
            .select(PERFIL_COLUMNAS)
            .eq('id', userId)
            .maybeSingle(),
          AUTH_REQUEST_TIMEOUT_MS,
          'fetchPerfil'
        )

        if (error) {
          // Sin red no es un error de la app: con señal intermitente la revalidación del perfil
          // falla una y otra vez y cada una mandaba un evento a Sentry (S1).
          if (esFalloDeRed(error)) logger.warn('[useAuth] Sin red al leer el perfil:', error)
          else logger.error('[useAuth] Error fetching perfil:', error)
          return { perfil: null, huboServidor: !esFalloDeRed(error) }
        }

        if (!data) {
          logger.warn('[useAuth] No perfil found for user:', userId)
          return { perfil: null, huboServidor: true }
        }

        const nextPerfil = data as Perfil
        // Un desactivado con el token todavía vivo (el ban de Auth no invalida un access
        // token ya emitido): el server ya le niega todo, y acá no se le arma la app. No
        // se muestra ni se cachea (1600-b15).
        if (nextPerfil.activo === false) {
          logger.warn('[useAuth] El perfil está desactivado:', userId)
          try {
            localStorage.removeItem(CLAVE_PERFIL_CACHEADO)
          } catch {
            // Sin storage no hay nada que olvidar.
          }
          return { perfil: null, huboServidor: true, desactivado: true }
        }
        guardarPerfilCacheado(nextPerfil)
        if (mountedRef.current && userIdRef.current === userId) {
          // Sólo se pisa el estado si algo cambió: la revalidación a mitad de sesión (foco, red,
          // intervalo) no tiene que re-renderizar toda la app cada vez.
          const anterior = perfilRef.current
          const cambio = perfilDesdeCacheRef.current
            || JSON.stringify(anterior) !== JSON.stringify(nextPerfil)
          // Cambió el rol con la sesión abierta (S2): lo que hay en el caché de TanStack se leyó con
          // el rol anterior (un admin bajado a preventista seguiría viendo clientes ajenos en los
          // selectores hasta que venza el staleTime). Se descarta y las pantallas abiertas releen.
          if (!perfilDesdeCacheRef.current && anterior?.id === nextPerfil.id && anterior.rol !== nextPerfil.rol) {
            logAuthEvent('cambio-de-rol', { userId: userId })
            void queryClient.resetQueries()
          }
          perfilDesdeCacheRef.current = false
          if (cambio) setPerfil(nextPerfil)
        }
        return { perfil: nextPerfil, huboServidor: true }
      } catch (err) {
        if (esFalloDeRed(err)) logger.warn('[useAuth] Sin red al leer el perfil:', err)
        else logger.error('[useAuth] Exception fetching perfil:', err)
        // Un timeout tampoco es una respuesta: el servidor no dijo nada.
        return { perfil: null, huboServidor: !esFalloDeRed(err) }
      } finally {
        perfilRequestsRef.current.delete(userId)
        logAuthTiming('fetchPerfil', now() - startedAt, { userId })
      }
    })()

    perfilRequestsRef.current.set(userId, request)
    return request
  }, [setPerfil])

  /**
   * Saca a un usuario desactivado y se lo dice en el login (1600-b15). Una sola vez: el
   * `signOut` local deja `user` en null, así que nada vuelve a hidratarlo ni recarga la página.
   */
  const cerrarPorDesactivado = useCallback(async (source: string): Promise<void> => {
    guardarAvisoDeCierre('desactivado')
    await signOutLocal(`${source}:perfil-desactivado`)
  }, [signOutLocal])

  /**
   * La sesión se cerró en otro equipo (cambiar la clave cierra las demás): el pase que tiene éste sigue vivo cerca
   * de una hora, pero el server ya no le muestra nada, y las listas quedaban vacías sin ningún error. Si el servicio
   * de sesiones también la rechaza, va al ingreso con el motivo.
   *
   * Sólo un `false` dice que se cerró. Sin señal, con un error o sin la función (antes de la migración, o después de
   * volver atrás) no se sabe, y no se saca a nadie.
   */
  const salirSiLaSesionSeCerro = useCallback(async (source: string, userId: string): Promise<void> => {
    const sigueElMismo = (): boolean => mountedRef.current && userIdRef.current === userId
    try {
      const { data } = await withTimeout(supabase.rpc('mi_sesion_abierta'), AUTH_REQUEST_TIMEOUT_MS, 'mi_sesion_abierta')
      if (data !== false || !sigueElMismo()) return

      const tokenAntes = leerSesionGuardada()?.refresh_token
      const { data: renovada, error } = await withTimeout(
        supabase.auth.refreshSession(),
        AUTH_REQUEST_TIMEOUT_MS,
        'refreshSession'
      )
      if (!sigueElMismo()) return
      if (renovada.session) {
        // Otra pestaña ya había vuelto a entrar. Lo que se leyó con la sesión cerrada vino vacío: se pide de nuevo.
        void queryClient.resetQueries()
        return
      }
      if (renovacionSinRechazo(error, userId, tokenAntes)) return
      guardarAvisoDeCierre('sesion-cerrada')
      await signOutLocal(`${source}:sesion-cerrada`)
    } catch (err) {
      logger.warn('[useAuth] No se pudo saber si la sesión sigue abierta:', err)
    }
  }, [signOutLocal])

  const hydrateAuthenticatedUser = useCallback(async (nextUser: User, source: string): Promise<ResultadoPerfil> => {
    setUser(nextUser)
    const resultado = await fetchPerfil(nextUser.id)
    if (resultado.perfil) {
      logAuthEvent('perfil-loaded', {
        source,
        userId: nextUser.id,
        rol: resultado.perfil.rol
      })
    }
    return resultado
  }, [fetchPerfil, setUser])

  /**
   * La sesión no se pudo renovar, pero el servidor no la rechazó: se sigue con el usuario y el
   * perfil guardados. false si no hay con qué (sin sesión guardada o sin perfil de ese mismo
   * usuario).
   *
   * Que haya sesión guardada no prueba que no la rechazaron: la librería borra la rechazada sólo
   * si además está vencida. Quien llama con una vigente mira antes por qué falló la renovación.
   *
   * El token dura una hora: sin esto, abrir la app pasado ese rato con mala señal terminaba en
   * el ingreso, sin señal para volver a entrar. Cuando la librería logra renovarla llega
   * `TOKEN_REFRESHED` y se relee el perfil (ver `handleAuthStateChange`).
   */
  const seguirConLoGuardado = useCallback((source: string): boolean => {
    const guardado = leerSesionGuardada()?.user
    if (!guardado) return false
    if (perfilRef.current?.id === guardado.id) return true
    const cacheado = leerPerfilCacheado(guardado.id)
    if (!cacheado) return false
    logger.warn('[useAuth] La sesión no se pudo renovar: se sigue con lo guardado:', source)
    logAuthEvent('perfil-desde-cache', { source, userId: guardado.id, rol: cacheado.rol })
    perfilDesdeCacheRef.current = true
    setUser(guardado)
    setPerfil(cacheado)
    return true
  }, [setPerfil, setUser])

  const handleSessionResolved = useCallback(async (
    source: string,
    sessionUser: User | null,
    options: { allowRefresh?: boolean } = {}
  ): Promise<ResultadoPerfil> => {
    if (!sessionUser) {
      clearLocalAuthState()
      return { perfil: null, huboServidor: true }
    }

    const resultado = await hydrateAuthenticatedUser(sessionUser, source)
    if (resultado.perfil) {
      return resultado
    }

    // Desactivado: no hay nada que renovar ni que reintentar (el server ya contestó).
    if (resultado.desactivado) {
      await cerrarPorDesactivado(source)
      return resultado
    }

    // SIN SERVIDOR: la sesión no se toca. Renovar el token tampoco va a llegar
    // a ningún lado, y descartarlo dejaría al usuario en el login sin señal
    // para volver a entrar. Se sigue con el último perfil conocido y se
    // rehidrata cuando vuelve la red (ver el listener de 'online').
    if (!resultado.huboServidor) {
      const cacheado = leerPerfilCacheado(sessionUser.id)
      if (cacheado) {
        logger.warn('[useAuth] Sin red: se conserva la sesión con el último perfil conocido')
        logAuthEvent('perfil-desde-cache', { source, userId: sessionUser.id, rol: cacheado.rol })
        perfilDesdeCacheRef.current = true
        setPerfil(cacheado)
        return { perfil: cacheado, huboServidor: false }
      }
      logger.warn('[useAuth] Sin red y sin perfil cacheado; se conserva la sesión igual')
      return { perfil: null, huboServidor: false }
    }

    if (!options.allowRefresh) {
      return resultado
    }

    logger.warn('[useAuth] Perfil fetch failed, attempting session refresh...')
    beginAuthTrace(`${source}:refresh`)

    const refreshStartedAt = now()
    const tokenAntes = leerSesionGuardada()?.refresh_token
    const { data: refreshData, error: refreshError } = await withTimeout(
      supabase.auth.refreshSession(),
      AUTH_REQUEST_TIMEOUT_MS,
      'refreshSession'
    )
    logAuthTiming('refreshSession', now() - refreshStartedAt, { source })

    if (refreshError || !refreshData.session?.user) {
      // Un rechazo es una respuesta: esta sesión no sirve.
      const sinRechazo = renovacionSinRechazo(refreshError, sessionUser.id, tokenAntes)
      if (sinRechazo && seguirConLoGuardado(`${source}:sin-renovar`)) {
        return { perfil: perfilRef.current, huboServidor: false }
      }
      logger.warn('[useAuth] Session refresh failed, clearing auth state')
      await signOutLocal(`${source}:refresh-failed`)
      return { perfil: null, huboServidor: true }
    }

    return hydrateAuthenticatedUser(refreshData.session.user, `${source}:refresh`)
  }, [clearLocalAuthState, cerrarPorDesactivado, hydrateAuthenticatedUser, seguirConLoGuardado, setPerfil, signOutLocal])

  /**
   * Se abrió con el perfil guardado: el de verdad puede tener otro rol, o estar desactivado. Si ya
   * había una lectura en curso era de antes de renovar: se repite.
   *
   * No se espera dentro de la fila de avisos de sesión: colgada, el `SIGNED_OUT` del que sale se
   * procesaba tarde, con otro ya adentro, y lo sacaba a él.
   */
  const releerPerfilTrasRenovar = useCallback(async (userId: string): Promise<void> => {
    let resultado = await fetchPerfil(userId)
    if (!resultado.huboServidor && userIdRef.current === userId) resultado = await fetchPerfil(userId)
    if (resultado.desactivado && mountedRef.current && userIdRef.current === userId) {
      await cerrarPorDesactivado('TOKEN_REFRESHED')
    }
  }, [cerrarPorDesactivado, fetchPerfil])

  const handleAuthStateChange = useCallback(async (event: string, session: Session | null) => {
    if (!mountedRef.current || event === 'INITIAL_SESSION') {
      return
    }

    const nextUser = session?.user ?? null

    logAuthEvent(`auth-state:${event}`, {
      hasSession: Boolean(nextUser),
      userId: nextUser?.id
    })

    if (event === 'SIGNED_OUT') {
      resetAuthTrace()
      const transportistaId = userIdRef.current
      // El que sale desde esta pestaña ya quedó en null. Si todavía hay alguien, la sesión se la cerraron: es el mismo
      // que vuelve a entrar enseguida, y sus claves de reintento se conservan como en `signOutLocal`.
      const conservarClavesDeReintento = transportistaId !== null && avisarSiNoEligioSalir()
      clearLocalAuthState()
      limpiarDatosSensiblesLocales(transportistaId, { conservarClavesDeReintento })
      if (mountedRef.current) {
        setAuthTransitionLoading(false)
        setBootstrapLoading(false)
      }
      return
    }

    if (!nextUser) {
      return
    }

    const alreadyHydrated = userIdRef.current === nextUser.id && perfilRef.current?.id === nextUser.id
    if (alreadyHydrated && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
      if (mountedRef.current) {
        setAuthTransitionLoading(false)
      }
      if (event === 'TOKEN_REFRESHED') {
        // Lo que se pidió mientras la sesión no se podía renovar quedó en error, y nada lo volvía
        // a pedir. Sólo lo que está en error: esto llega también en cada renovación horaria.
        // La que ya se está pidiendo no se corta: una con datos viejos sigue en `error` hasta que
        // llega la respuesta.
        if (Date.now() - ultimaRecuperacionRef.current >= RECUPERACION_MIN_MS) {
          ultimaRecuperacionRef.current = Date.now()
          void queryClient.refetchQueries({
            type: 'active',
            predicate: consulta => consulta.state.status === 'error' && consulta.state.fetchStatus !== 'fetching',
          })
          window.dispatchEvent(new Event(EVENTO_SESION_RENOVADA))
          if (perfilDesdeCacheRef.current) void releerPerfilTrasRenovar(nextUser.id)
        }
      }
      return
    }

    beginAuthTrace(event)
    // Con el usuario ya en pantalla se relee sin tapar la app: el spinner la desmonta, y cambiar la clave propia (un
    // USER_UPDATED, que llega a todas las pestañas) se llevaba el pedido a medio cargar.
    if (mountedRef.current && !alreadyHydrated) {
      setAuthTransitionLoading(true)
    }

    // Otro usuario entró sin que éste saliera (INF-3, #1563): en otra pestaña,
    // supabase-js avisa el login del otro con un SIGNED_IN y comparte el token.
    // Lo que esta pestaña vio es del anterior —las claves de TanStack Query
    // llevan la sucursal, no el usuario—, así que se borra como en un logout
    // antes de cargar al nuevo. La cola offline no: es de cada usuario (FE-1).
    const usuarioAnterior = userIdRef.current
    if (usuarioAnterior && usuarioAnterior !== nextUser.id) {
      logAuthEvent('cambio-de-usuario', { userId: nextUser.id })
      try {
        localStorage.removeItem(CLAVE_PERFIL_CACHEADO)
      } catch {
        // Sin storage no hay nada que olvidar.
      }
      perfilDesdeCacheRef.current = false
      clearLocalAuthState()
      limpiarDatosSensiblesLocales(usuarioAnterior)
    }

    try {
      const { perfil: resolvedPerfil, huboServidor, desactivado } = await handleSessionResolved(event, nextUser)
      // Sin perfil Y con el servidor contestando: esta sesión no sirve. Si no
      // hubo servidor, no se concluye nada — se espera a que vuelva la red. El
      // desactivado ya salió en `handleSessionResolved`.
      if (!resolvedPerfil && huboServidor && !desactivado) {
        await signOutLocal(`${event}:missing-profile`)
      }
    } catch (err) {
      logger.error(`[useAuth] Error handling auth event ${event}:`, err)
      await signOutLocal(`${event}:handler-error`)
    } finally {
      if (mountedRef.current) {
        setAuthTransitionLoading(false)
      }
    }
  }, [clearLocalAuthState, handleSessionResolved, releerPerfilTrasRenovar, signOutLocal])

  const scheduleAuthStateChange = useCallback((event: string, session: Session | null) => {
    const timerId = setTimeout(() => {
      authEventTimersRef.current.delete(timerId)

      authEventChainRef.current = authEventChainRef.current
        .catch(() => undefined)
        .then(async () => {
          if (!mountedRef.current) {
            return
          }

          await handleAuthStateChange(event, session)
        })
    }, 0)

    authEventTimersRef.current.add(timerId)
  }, [handleAuthStateChange])

  useEffect(() => {
    mountedRef.current = true
    const authEventTimers = authEventTimersRef.current

    const initAuth = async () => {
      beginAuthTrace('bootstrap')
      const getSessionStartedAt = now()

      try {
        const { data } = await withTimeout(
          supabase.auth.getSession(),
          AUTH_REQUEST_TIMEOUT_MS,
          'getSession'
        )
        logAuthTiming('getSession', now() - getSessionStartedAt)
        if (!mountedRef.current) {
          return
        }

        // «Sin sesión» con una guardada es que no se pudo renovar: la librería lo devuelve sin lanzar.
        if (!data?.session && seguirConLoGuardado('initAuth:sin-renovar')) {
          return
        }

        // Sin sesión guardada y con el perfil todavía acá: la rechazaron al querer renovarla. Se dice una vez.
        if (!data?.session && !leerSesionGuardada() && avisarSiNoEligioSalir()) {
          localStorage.removeItem(CLAVE_PERFIL_CACHEADO)
        }

        await handleSessionResolved('initAuth', data?.session?.user ?? null, { allowRefresh: true })
      } catch (err) {
        if (esFalloDeRed(err) && seguirConLoGuardado('initAuth:sin-respuesta')) {
          return
        }
        logger.error('[useAuth] Error initializing auth:', err)
        await signOutLocal('initAuth:error')
      } finally {
        if (mountedRef.current) {
          setBootstrapLoading(false)
        }
      }
    }

    void initAuth()

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      scheduleAuthStateChange(event, session)
    })

    const safetyTimer = setTimeout(() => {
      if (!mountedRef.current || !bootstrapLoadingRef.current) {
        return
      }

      if (seguirConLoGuardado('bootstrap:failsafe-timeout')) {
        setBootstrapLoading(false)
        return
      }

      logger.warn(
        `[useAuth] Bootstrap failsafe reached after ${AUTH_BOOTSTRAP_FAILSAFE_TIMEOUT_MS}ms, clearing local auth state`
      )

      void signOutLocal('bootstrap:failsafe-timeout').finally(() => {
        if (mountedRef.current) {
          setBootstrapLoading(false)
        }
      })
    }, AUTH_BOOTSTRAP_FAILSAFE_TIMEOUT_MS)

    return () => {
      mountedRef.current = false
      clearTimeout(safetyTimer)
      authEventTimers.forEach(clearTimeout)
      authEventTimers.clear()
      authEventChainRef.current = Promise.resolve()
      resetAuthTrace()
      subscription.unsubscribe()
    }
  }, [clearLocalAuthState, handleSessionResolved, scheduleAuthStateChange, seguirConLoGuardado, signOutLocal])

  const login = async (email: string, password: string) => {
    beginAuthTrace('login')
    // NOTE: Don't set authTransitionLoading here. It causes AppContent to
    // show the global spinner which unmounts LoginScreen. If signIn fails,
    // the remounted LoginScreen loses the error state. Instead, we only
    // set it after signIn succeeds (before profile fetch).

    try {
      const { data, error } = await withTimeout(
        supabase.auth.signInWithPassword({ email, password }),
        AUTH_REQUEST_TIMEOUT_MS,
        'signInWithPassword'
      )
      if (error) {
        throw error
      }

      // Only show global loading transition after successful auth
      if (mountedRef.current) {
        setAuthTransitionLoading(true)
      }

      if (data.user) {
        const { perfil: resolvedPerfil, desactivado } = await handleSessionResolved('login', data.user)
        if (desactivado) {
          throw new Error(MENSAJE_PERFIL_DESACTIVADO)
        }
        if (!resolvedPerfil) {
          await signOutLocal('login:missing-profile')
          throw new Error('No se pudo cargar el perfil del usuario. Intenta de nuevo.')
        }
      }

      return data
    } catch (err) {
      // Fire-and-forget: don't block error propagation if signOut hangs
      // (e.g. Supabase unreachable in CI)
      signOutLocal('login:error').catch(() => {})
      throw err
    } finally {
      if (mountedRef.current) {
        setAuthTransitionLoading(false)
      }
    }
  }

  const logout = useCallback(async () => {
    logAuthEvent('logout-requested')
    resetAuthTrace()
    const transportistaId = userIdRef.current
    // El perfil cacheado es para arrancar sin señal, no para sobrevivir a un
    // logout: en un teléfono compartido, el que entra después no tiene por qué
    // ver el rol del anterior. La cola de IndexedDB SÍ sobrevive, a propósito
    // (ver getPendingOperations): borrarla sería perder pedidos.
    try {
      localStorage.removeItem(CLAVE_PERFIL_CACHEADO)
    } catch {
      // Sin storage no hay nada que olvidar.
    }
    perfilDesdeCacheRef.current = false
    clearLocalAuthState()
    setBootstrapLoading(false)
    setAuthTransitionLoading(false)
    limpiarDatosSensiblesLocales(transportistaId)

    try {
      await cerrarSesionDeSupabase()
    } catch (err) {
      logger.error('[useAuth] Error during logout:', err)
    }
  }, [clearLocalAuthState])

  // Revalidación del perfil con la sesión abierta (1600-b15; decisión del dueño: las sesiones no
  // caducan, así que el desactivado también tiene que salir a mitad de sesión).
  //
  // Cuándo se vuelve a leer: al volver la red (también rehidrata lo que se resolvió a ciegas con el
  // perfil cacheado), al volver el foco a la app, cada `REVALIDACION_PERFIL_MS` con la pestaña
  // visible y con red, y a pedido (`pedirRevalidacionDelPerfil`: una RPC contestó «Usuario
  // desactivado»). Las de foco, intervalo y visibilidad esperan al menos `REVALIDACION_MIN_MS`
  // entre una y otra: el que está sin señal no paga consultas de más.
  //
  // Cuándo se cierra: SÓLO si el server devuelve la fila con `activo === false` (ver `fetchPerfil`), o si dice que
  // esta sesión se cerró en otro equipo y tampoco la renueva (ver `salirSiLaSesionSeCerro`, que además corre al abrir).
  // Una red caída, un timeout, una respuesta vacía, un 42501 o un `activo` nulo no cierran nada. Una
  // sola vez: `signOutLocal` deja `user` en null y este efecto se desmonta.
  useEffect(() => {
    if (!user) return

    let ultima = 0
    const revalidar = (origen: string, opciones: { forzar?: boolean } = {}): void => {
      if (!mountedRef.current || userIdRef.current !== user.id) return
      if (!opciones.forzar) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        if (Date.now() - ultima < REVALIDACION_MIN_MS) return
      }
      ultima = Date.now()
      void fetchPerfil(user.id).then(resultado => {
        if (resultado.desactivado && mountedRef.current && userIdRef.current === user.id) {
          return cerrarPorDesactivado(origen)
        }
        if (resultado.huboServidor) return salirSiLaSesionSeCerro(origen, user.id)
      })
    }

    // Al abrir, el perfil ya se está leyendo; falta saber si la sesión guardada sigue abierta.
    void salirSiLaSesionSeCerro('inicio', user.id)

    const alVolverLaRed = (): void => revalidar('online', { forzar: true })
    const alVolverElFoco = (): void => revalidar('foco')
    const alCambiarVisibilidad = (): void => {
      if (document.visibilityState === 'visible') revalidar('visible')
    }
    const aPedido = (): void => revalidar('pedido', { forzar: true })
    const intervalId = setInterval(() => revalidar('intervalo'), REVALIDACION_PERFIL_MS)

    window.addEventListener('online', alVolverLaRed)
    window.addEventListener('focus', alVolverElFoco)
    document.addEventListener('visibilitychange', alCambiarVisibilidad)
    window.addEventListener(EVENTO_REVALIDAR_PERFIL, aPedido)
    return () => {
      clearInterval(intervalId)
      window.removeEventListener('online', alVolverLaRed)
      window.removeEventListener('focus', alVolverElFoco)
      document.removeEventListener('visibilitychange', alCambiarVisibilidad)
      window.removeEventListener(EVENTO_REVALIDAR_PERFIL, aPedido)
    }
  }, [user, fetchPerfil, cerrarPorDesactivado, salirSiLaSesionSeCerro])

  useEffect(() => {
    if (!user) return

    // Inactividad acumulada de uso real. Ver INACTIVITY_TIMEOUT_MS.
    let inactividadMs = 0
    let ultimoTick = Date.now()

    const cerrarPorInactividad = () => {
      logger.info('[useAuth] Session closed due to inactivity')
      // El motivo se deja guardado y LoginScreen lo muestra (1600-b6): antes se
      // disparaba un evento de `window` que nadie escuchaba, y el usuario volvía
      // al login sin saber por qué.
      guardarAvisoDeCierre('inactividad')
      void logout()
    }

    const registrarActividad = () => {
      inactividadMs = 0
      ultimoTick = Date.now()
    }

    const intervalId = setInterval(() => {
      const ahora = Date.now()
      const salto = ahora - ultimoTick
      ultimoTick = ahora

      // Timers congelados (app suspendida) o app en segundo plano: no es uso.
      if (salto > INACTIVITY_SALTO_MAX_MS) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

      inactividadMs += salto
      if (inactividadMs >= INACTIVITY_TIMEOUT_MS) {
        cerrarPorInactividad()
      }
    }, INACTIVITY_TICK_MS)

    ACTIVITY_EVENTS.forEach(event => {
      window.addEventListener(event, registrarActividad, { passive: true })
    })
    // Volver a la app no es actividad por si sola, pero si marca el arranque
    // del proximo tramo: sin esto el primer tick post-suspension mediria el
    // salto entero contra el reloj viejo.
    document.addEventListener('visibilitychange', registrarActividad)

    return () => {
      clearInterval(intervalId)
      ACTIVITY_EVENTS.forEach(event => {
        window.removeEventListener(event, registrarActividad)
      })
      document.removeEventListener('visibilitychange', registrarActividad)
    }
  }, [user, logout])

  const loading = bootstrapLoading || authTransitionLoading
  const authReady = !loading && (user === null || perfil !== null)

  const value: AuthContextValue = {
    user,
    perfil,
    loading,
    authReady,
    login,
    logout,
    isAdmin: perfil?.rol === 'admin',
    isPreventista: perfil?.rol === 'preventista',
    isTransportista: perfil?.rol === 'transportista',
    isEncargado: perfil?.rol === 'encargado',
    isAdminOrEncargado: perfil?.rol === 'admin' || perfil?.rol === 'encargado',
    zonaUsuario: perfil?.zona
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth debe usarse dentro de AuthProvider')
  }
  return context
}
