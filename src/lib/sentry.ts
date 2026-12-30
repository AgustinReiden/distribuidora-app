/**
 * Configuración de Sentry para monitoreo de errores y performance
 *
 * Para activar Sentry en producción:
 * 1. Crear cuenta en https://sentry.io
 * 2. Crear proyecto React
 * 3. Agregar VITE_SENTRY_DSN al archivo .env
 *
 * Variables de entorno requeridas:
 * - VITE_SENTRY_DSN: DSN del proyecto Sentry
 *
 * Features:
 * - Error tracking con contexto
 * - Performance monitoring (Web Vitals, transacciones)
 * - Session replay para debugging
 * - Alertas configurables
 */

import * as Sentry from '@sentry/react'
import type { Event, EventHint } from '@sentry/react'
import { redactSensitiveFields, redactarTexto, redactarUrl } from '../utils/redactSensitiveData'

// =============================================================================
// TYPE DEFINITIONS
// =============================================================================

/** Web Vital metric names */
export type WebVitalName = 'LCP' | 'FID' | 'CLS' | 'TTFB' | 'FCP' | 'INP'

/** Web Vital rating */
export type WebVitalRating = 'good' | 'needs-improvement' | 'poor'

/** Web Vital metric object from web-vitals library */
export interface WebVitalMetric {
  /** Metric name */
  name: WebVitalName
  /** Metric value */
  value: number
  /** Metric rating based on thresholds */
  rating: WebVitalRating
  /** Unique ID for the metric */
  id?: string
  /** Delta from previous value */
  delta?: number
  /** Navigation type */
  navigationType?: string
}

/** Performance thresholds configuration */
export interface PerformanceThresholds {
  LCP: number
  FID: number
  CLS: number
  TTFB: number
  FCP: number
}

/** Quién usa la app, para el registro de errores: el uuid, nunca el nombre ni el email. */
export interface SesionEnSentry {
  id: string
  rol: string | null
  sucursalId: number | null
}

/** Tags for Sentry context */
export interface SentryTags {
  [key: string]: string | number | boolean
}

/** Extra data for Sentry context */
export interface SentryExtra {
  [key: string]: unknown
}

/** Context object for captureException */
export interface CaptureExceptionContext {
  tags?: SentryTags
  extra?: SentryExtra
}

/** Breadcrumb level */
export type BreadcrumbLevel = 'debug' | 'info' | 'warning' | 'error' | 'fatal'

/** Breadcrumb data */
export interface BreadcrumbData {
  [key: string]: unknown
}

/** Breadcrumb configuration */
export interface SentryBreadcrumb {
  category?: string
  message: string
  level?: BreadcrumbLevel
  data?: BreadcrumbData
}

/** Message level */
export type MessageLevel = 'info' | 'warning' | 'error'

/** Metric tags */
export interface MetricTags {
  [key: string]: string | number | boolean
}

/** Distribution units */
export type DistributionUnit = 'millisecond' | 'second' | 'byte' | 'kilobyte' | 'megabyte' | 'none'

/** Hook return type for useSentryErrorBoundary */
export interface SentryErrorBoundaryHook {
  captureException: (error: Error, context?: CaptureExceptionContext) => void
  captureMessage: (message: string, level?: MessageLevel) => void
  addBreadcrumb: (breadcrumb: SentryBreadcrumb) => void
}

/** Default export interface */
export interface SentryModule {
  init: () => void
  captureException: (error: Error, context?: CaptureExceptionContext) => void
  captureMessage: (message: string, level?: MessageLevel) => void
  identificarSesion: (sesion: SesionEnSentry | null) => void
  addBreadcrumb: (breadcrumb: SentryBreadcrumb) => void
  ErrorBoundary: typeof Sentry.ErrorBoundary
}

// =============================================================================
// CONSTANTS
// =============================================================================

const SENTRY_DSN: string | undefined = import.meta.env.VITE_SENTRY_DSN
const IS_PRODUCTION: boolean = import.meta.env.PROD

// Umbrales de performance para alertas
const PERFORMANCE_THRESHOLDS: PerformanceThresholds = {
  LCP: 2500, // Largest Contentful Paint (ms)
  FID: 100,  // First Input Delay (ms)
  CLS: 0.1,  // Cumulative Layout Shift
  TTFB: 800, // Time to First Byte (ms)
  FCP: 1800  // First Contentful Paint (ms)
}

// =============================================================================
// REDACCIÓN
// =============================================================================

/** Claves cuyo valor es una URL entera: breadcrumbs de fetch/xhr/navegación, atributos de span, headers. */
const CLAVES_URL = new Set(['url', 'from', 'to', 'http.url', 'url.full', 'referer'])
/** Claves cuyo valor es sólo el query string (`?or=...` o `or=...`). */
const CLAVES_QUERY = new Set(['http.query', 'url.query', 'query_string'])

function redactarValores(valor: unknown, clave = ''): unknown {
  if (typeof valor === 'string') {
    const c = clave.toLowerCase()
    if (CLAVES_URL.has(c)) return redactarUrl(valor)
    if (CLAVES_QUERY.has(c)) return valor.startsWith('?') ? redactarUrl(valor) : redactarUrl(`?${valor}`).slice(1)
    return redactarTexto(valor)
  }
  if (Array.isArray(valor)) return valor.map(v => redactarValores(v))
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, redactarValores(v, k)]))
  }
  return valor
}

/** Claves sensibles fuera, y en lo que queda: URLs por `redactarUrl`, texto por `redactarTexto`. */
function redactarDatos<T>(datos: T): T {
  return redactarValores(redactSensitiveFields(datos)) as T
}

/**
 * Lo que arma un `RechazoDeNegocioError` es un mensaje del server que puede
 * nombrar al cliente; no hay forma de reconocer un nombre en texto libre, así
 * que se manda sólo el código.
 */
function mensajeDeRechazo(hint?: EventHint): string {
  const codigo = (hint?.originalException as { codigo?: unknown } | undefined)?.codigo
  return typeof codigo === 'string' && codigo
    ? `Rechazo de negocio (${codigo}) [mensaje redactado]`
    : 'Rechazo de negocio [mensaje redactado]'
}

/**
 * Todo lo que un evento puede llevar de un cliente, antes de salir (#1266).
 * Antes se redactaban sólo las CLAVES de `breadcrumbs[].data`: la URL de la
 * búsqueda de pedidos (`or=(nombre_fantasia.ilike.*…*,cuit.ilike.*…*)`) viajaba
 * entera en el breadcrumb de fetch, igual que `extra`, `contexts`, el mensaje
 * de un `RechazoDeNegocioError` y el texto de `logger.error(string)`.
 */
function redactarEvento<E extends Event>(event: E, hint?: EventHint): E {
  if (event.message) event.message = redactarTexto(event.message)
  if (event.logentry?.message) event.logentry.message = redactarTexto(event.logentry.message)
  if (event.request) event.request = redactarDatos(event.request)
  if (event.extra) event.extra = redactarDatos(event.extra)
  if (event.contexts) event.contexts = redactarDatos(event.contexts)
  // Los tags pasan por la misma redacción: llevan nombres de componentes y de
  // pantallas que a veces se arman con lo que hay en pantalla.
  if (event.tags) event.tags = redactarDatos(event.tags)

  // Recursivo: un objeto anidado (ej. { cliente: { direccion, telefono } })
  // antes sólo se redactaba en su primer nivel.
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(crumb => ({
      ...crumb,
      ...(crumb.message ? { message: redactarTexto(crumb.message) } : {}),
      ...(crumb.data ? { data: redactarDatos(crumb.data) } : {}),
    }))
  }

  for (const ex of event.exception?.values ?? []) {
    if (ex.type === 'RechazoDeNegocioError') ex.value = mensajeDeRechazo(hint)
    else if (ex.value) ex.value = redactarTexto(ex.value)
  }

  // Los spans de fetch traen la URL entera en sus atributos (`url`, `http.query`).
  if (event.spans) {
    event.spans = event.spans.map(span => ({
      ...span,
      ...(span.description ? { description: redactarTexto(span.description) } : {}),
      ...(span.data ? { data: redactarDatos(span.data) } : {}),
    }))
  }

  return event
}

// Atributos de un elemento que llevan lo que hay en pantalla: el `href` de un
// `tel:` o de un mapa, la `src` de un archivo, un `aria-label` o un `title` con
// el nombre de un cliente o de un empleado. El Replay los graba aparte del texto,
// y `maskAllText` no los cubre.
const ATRIBUTOS_ENMASCARADOS_EN_REPLAY = ['title', 'placeholder', 'aria-label', 'alt', 'href', 'src']
// Lo que además lleva el nodo de un breadcrumb de interacción.
const ATRIBUTOS_DE_NODO = new Set([...ATRIBUTOS_ENMASCARADOS_EN_REPLAY, 'name'])
/** Toda miga de interacción (`ui.click`, `ui.input`, y las que arma el Replay: `ui.multiClick`, `ui.slowClickDetected`, `ui.keyDown`…). */
const esCategoriaDeInteraccion = (categoria: unknown): boolean => typeof categoria === 'string' && categoria.startsWith('ui.')
/** Dónde empieza el segmento `[aria-label="…"]` con que el SDK describe el elemento en el mensaje. */
const INICIO_DE_SEGMENTO = /\[(?:aria-label|title|alt|name)="/
/**
 * Dónde termina: el SDK no escapa las comillas del valor, así que el cierre es el
 * `"]` que sigue al final, a otro segmento (`[`) o al próximo elemento (` > `).
 */
const CIERRE_DE_SEGMENTO = /"\](?= > |\[|$)/g

/** Saca los segmentos de atributo del mensaje, aunque el valor tenga comillas adentro. Sin cierre, tapa hasta el final. */
function sinSegmentosDeAtributo(mensaje: string): string {
  let resultado = mensaje
  for (;;) {
    const inicio = resultado.search(INICIO_DE_SEGMENTO)
    if (inicio === -1) return resultado
    CIERRE_DE_SEGMENTO.lastIndex = inicio
    const cierre = CIERRE_DE_SEGMENTO.exec(resultado)
    resultado = resultado.slice(0, inicio) + (cierre ? resultado.slice(cierre.index + 2) : '')
  }
}

function taparAtributos(atributos: unknown): void {
  if (!atributos || typeof atributos !== 'object') return
  const mapa = atributos as Record<string, unknown>
  for (const clave of Object.keys(mapa)) {
    if (ATRIBUTOS_DE_NODO.has(clave.toLowerCase()) && typeof mapa[clave] === 'string') mapa[clave] = '[REDACTED]'
  }
}

/** Un nodo de un snapshot o de una mutación del DOM, con sus hijos. */
function taparNodo(nodo: unknown): void {
  if (!nodo || typeof nodo !== 'object') return
  const n = nodo as { attributes?: unknown; childNodes?: unknown }
  taparAtributos(n.attributes)
  if (Array.isArray(n.childNodes)) n.childNodes.forEach(taparNodo)
}

/**
 * El Replay graba los requests por su cuenta (no pasa por `beforeSend`): cada
 * fetch es un `performanceSpan` con la URL en `description`, y los breadcrumbs
 * van como frames propios. Enmascarar el DOM no tapa eso. Los atributos del DOM
 * ya salen enmascarados (`maskAttributes`); acá se vuelve a pasar por los
 * snapshots, las mutaciones y los breadcrumbs de interacción.
 */
function redactarFrameDeReplay<F>(frame: F): F {
  const f = frame as {
    type?: unknown
    data?: {
      tag?: unknown
      source?: unknown
      node?: unknown
      adds?: Array<{ node?: unknown }>
      attributes?: Array<{ attributes?: unknown }>
      payload?: Record<string, unknown>
    }
  }
  const data = f.data
  if (f.type === 2) taparNodo(data?.node)
  if (f.type === 3 && data?.source === 0) {
    if (Array.isArray(data.adds)) data.adds.forEach(a => taparNodo(a?.node))
    if (Array.isArray(data.attributes)) data.attributes.forEach(a => taparAtributos(a?.attributes))
  }

  const payload = data?.payload
  if (!payload || (data.tag !== 'performanceSpan' && data.tag !== 'breadcrumb')) return frame
  if (typeof payload.description === 'string') payload.description = redactarTexto(payload.description)
  if (typeof payload.message === 'string') {
    const mensaje = esCategoriaDeInteraccion(payload.category) ? sinSegmentosDeAtributo(payload.message) : payload.message
    payload.message = redactarTexto(mensaje)
  }
  if (payload.data && typeof payload.data === 'object') {
    taparNodo((payload.data as { node?: unknown }).node)
    payload.data = redactarDatos(payload.data)
  }
  return frame
}

// =============================================================================
// INITIALIZATION
// =============================================================================

/**
 * Inicializa Sentry si está configurado
 */
export function initSentry(): void {
  // Solo inicializar si hay DSN configurado
  if (!SENTRY_DSN) {
    if (IS_PRODUCTION) {
      console.warn('[Sentry] DSN no configurado. Los errores no se reportarán.')
    }
    return
  }

  Sentry.init({
    dsn: SENTRY_DSN,

    // La misma identidad que /version.json: en producción, el commit publicado.
    release: `distribuidora-app@${__APP_BUILD_ID__}`,

    // Solo capturar errores en producción
    enabled: IS_PRODUCTION,

    // Porcentaje de transacciones a monitorear (performance)
    tracesSampleRate: IS_PRODUCTION ? 0.2 : 1.0, // 20% en prod, 100% en dev

    // Porcentaje de sesiones a monitorear (crashes)
    replaysSessionSampleRate: 0.1, // 10%

    // Capturar 100% de sesiones con error
    replaysOnErrorSampleRate: 1.0,

    // Entorno
    environment: IS_PRODUCTION ? 'production' : 'development',

    // Configuración de profiling para performance
    profilesSampleRate: IS_PRODUCTION ? 0.1 : 0, // 10% en prod

    // Filtrar datos sensibles antes de enviar
    beforeSend(event, hint) {
      // Redactar datos sensibles del usuario
      if (event.user) {
        delete event.user.ip_address
      }

      return redactarEvento(event, hint)
    },

    // Un click o un input se describe en el mensaje con los atributos del
    // elemento (`[aria-label="…"]`, `[title="…"]`): ahí cae lo que hay en pantalla.
    beforeBreadcrumb(crumb) {
      if (esCategoriaDeInteraccion(crumb.category) && typeof crumb.message === 'string') {
        crumb.message = sinSegmentosDeAtributo(crumb.message)
      }
      return crumb
    },

    // Filtrar transacciones de performance
    beforeSendTransaction(event) {
      // Ignorar transacciones de health checks
      if (event.transaction?.includes('/health') || event.transaction?.includes('/ping')) {
        return null
      }
      return redactarEvento(event)
    },

    // Ignorar ciertos errores comunes
    ignoreErrors: [
      // Errores de red que no son bugs
      'Network Error',
      'Failed to fetch',
      'Load failed',
      // Errores de extensiones del navegador
      'chrome-extension://',
      'moz-extension://',
      // Errores de ResizeObserver (común en React)
      'ResizeObserver loop limit exceeded',
      // Errores de autenticación (esperados)
      'Invalid login credentials',
      'JWT expired',
      // Errores de PWA
      'The operation was aborted',
      'Registration failed - Service Worker'
    ],

    // Propagation targets for tracing (moved from browserTracingIntegration in Sentry v10)
    tracePropagationTargets: ['localhost', /^\//],

    // Integrations
    integrations: [
      // Tracing de navegación y requests
      Sentry.browserTracingIntegration({
        // Capturar interacciones del usuario
        enableInp: true
      }),
      // Replay de sesiones. Cuidado con relajar esto: hay razón social,
      // dirección, teléfono y saldos de clientes en pantalla en casi toda la
      // app, y el 10% de las sesiones (100% de las que tienen error) suben
      // un video del DOM a Sentry.
      Sentry.replayIntegration({
        // Enmascara TODO el texto del DOM por defecto. Si hace falta
        // legibilidad puntual para debug, agregar la clase `sentry-unmask`
        // al elemento -- pero sólo en algo que no muestre datos de cliente.
        maskAllText: true,
        maskAllInputs: true,
        unmask: ['.sentry-unmask'],
        // No grabar elementos sensibles
        blockAllMedia: true,
        // Redactar selectores específicos
        block: ['.sensitive-data', '[data-sentry-block]'],
        // Los atributos que llevan lo que hay en pantalla. Reemplaza la lista
        // por defecto del SDK (title, placeholder, aria-label): se repite entera.
        maskAttributes: ATRIBUTOS_ENMASCARADOS_EN_REPLAY,
        // Las URLs de los requests y los breadcrumbs que graba el Replay.
        beforeAddRecordingEvent: redactarFrameDeReplay
      }),
      // Feedback del usuario
      // NOTE: autoInject deshabilitado porque el botón flotante molestaba al
      // layout y no se usaba. La integración queda configurada en código para
      // poder habilitarla rápido si más adelante la necesitamos.
      Sentry.feedbackIntegration({
        autoInject: false,
        colorScheme: 'system',
        showBranding: false,
        buttonLabel: 'Reportar problema',
        submitButtonLabel: 'Enviar reporte',
        cancelButtonLabel: 'Cancelar',
        formTitle: 'Reportar un problema',
        messagePlaceholder: 'Describe qué pasó...',
        successMessageText: '¡Gracias por tu reporte!'
      })
    ]
  })

  console.log('[Sentry] Inicializado correctamente')
}

// =============================================================================
// WEB VITALS
// =============================================================================

/**
 * Reporta métricas de Web Vitals a Sentry
 * @param metric - Métrica de web-vitals
 */
export function reportWebVital(metric: WebVitalMetric): void {
  const { name, value, rating } = metric

  // Agregar como breadcrumb para tracking
  Sentry.addBreadcrumb({
    category: 'web-vital',
    message: `${name}: ${value.toFixed(name === 'CLS' ? 3 : 0)}`,
    level: rating === 'poor' ? 'warning' : 'info',
    data: {
      metric: name,
      value,
      rating,
      page: window.location.pathname
    }
  })

  // Crear alerta si excede el umbral
  const threshold = PERFORMANCE_THRESHOLDS[name as keyof PerformanceThresholds]
  if (threshold && value > threshold) {
    Sentry.addBreadcrumb({
      category: 'performance',
      message: `Web Vital ${name} excede umbral: ${value.toFixed(2)} > ${threshold}`,
      level: 'warning',
      data: { metric: name, value, threshold, rating }
    })
  }
}

// =============================================================================
// PERFORMANCE MONITORING
// =============================================================================

/**
 * Inicia una transacción de performance personalizada
 * @param name - Nombre de la transacción
 * @param op - Tipo de operación
 */
export function startTransaction(name: string, op: string = 'function'): void {
  Sentry.startSpan({ name, op }, () => {})
}

/**
 * Mide el tiempo de una operación async
 * @param name - Nombre de la medición
 * @param fn - Función a medir
 * @returns El resultado de la función
 */
export async function measureAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return Sentry.startSpan({ name, op: 'function' }, async () => {
    return await fn()
  })
}

// =============================================================================
// METRICS
// =============================================================================

/**
 * Registra una métrica personalizada via breadcrumb
 * @param name - Nombre de la métrica
 * @param value - Valor
 * @param tags - Tags adicionales
 */
export function recordMetric(name: string, value: number, tags: MetricTags = {}): void {
  Sentry.addBreadcrumb({
    category: 'metric',
    message: `${name}: ${value}`,
    level: 'info',
    data: { name, value, ...tags }
  })
}

/**
 * Incrementa un contador via breadcrumb
 * @param name - Nombre del contador
 * @param value - Valor a incrementar
 * @param tags - Tags adicionales
 */
export function incrementCounter(name: string, value: number = 1, tags: MetricTags = {}): void {
  Sentry.addBreadcrumb({
    category: 'counter',
    message: `${name}: +${value}`,
    level: 'info',
    data: { name, value, ...tags }
  })
}

/**
 * Registra una distribución via breadcrumb
 * @param name - Nombre
 * @param value - Valor
 * @param unit - Unidad (millisecond, byte, etc.)
 * @param tags - Tags adicionales
 */
export function recordDistribution(
  name: string,
  value: number,
  unit: DistributionUnit = 'millisecond',
  tags: MetricTags = {}
): void {
  Sentry.addBreadcrumb({
    category: 'distribution',
    message: `${name}: ${value}${unit}`,
    level: 'info',
    data: { name, value, unit, ...tags }
  })
}

// =============================================================================
// ERROR TRACKING
// =============================================================================

/**
 * Captura una excepción manualmente
 * @param error - Error a capturar
 * @param context - Contexto adicional
 */
export function captureException(error: Error, context: CaptureExceptionContext = {}): void {
  if (!SENTRY_DSN) {
    console.error('[Error]', error, context)
    return
  }

  Sentry.withScope((scope) => {
    // Agregar contexto extra
    if (context.tags) {
      for (const [key, value] of Object.entries(context.tags)) {
        scope.setTag(key, value)
      }
    }

    if (context.extra) {
      for (const [key, value] of Object.entries(context.extra)) {
        scope.setExtra(key, value)
      }
    }

    Sentry.captureException(error)
  })
}

/**
 * Captura un mensaje (no error) para logging
 * @param message - Mensaje a capturar
 * @param level - Nivel del mensaje
 */
export function captureMessage(message: string, level: MessageLevel = 'info'): void {
  if (!SENTRY_DSN) {
    console.log(`[${level.toUpperCase()}]`, message)
    return
  }

  Sentry.captureMessage(message, level)
}

// =============================================================================
// USER CONTEXT
// =============================================================================

/** De quién son los errores que siguen, con qué rol y en qué sucursal. `null` al salir. */
export function identificarSesion(sesion: SesionEnSentry | null): void {
  if (!SENTRY_DSN) return

  Sentry.setUser(sesion ? { id: sesion.id } : null)
  Sentry.setTags({
    rol: sesion?.rol ?? undefined,
    sucursal_id: sesion?.sucursalId != null ? String(sesion.sucursalId) : undefined,
  })
}

// =============================================================================
// BREADCRUMBS
// =============================================================================

/**
 * Agrega un breadcrumb para debugging
 * @param breadcrumb - Breadcrumb data
 */
export function addBreadcrumb(breadcrumb: SentryBreadcrumb): void {
  if (!SENTRY_DSN) return

  Sentry.addBreadcrumb({
    category: breadcrumb.category || 'app',
    message: breadcrumb.message,
    level: breadcrumb.level || 'info',
    data: breadcrumb.data
  })
}

// =============================================================================
// REACT INTEGRATION
// =============================================================================

/**
 * Higher-order component para error boundary con Sentry
 */
export const SentryErrorBoundary = Sentry.ErrorBoundary

/**
 * Hook para capturar errores en componentes funcionales
 */
export const useSentryErrorBoundary = (): SentryErrorBoundaryHook => {
  return {
    captureException,
    captureMessage,
    addBreadcrumb
  }
}

// =============================================================================
// DEFAULT EXPORT
// =============================================================================

const sentryModule: SentryModule = {
  init: initSentry,
  captureException,
  captureMessage,
  identificarSesion,
  addBreadcrumb,
  ErrorBoundary: SentryErrorBoundary
}

export default sentryModule
