/**
 * Lo que protege esto: el replay de sesión de Sentry graba un video del DOM.
 * `maskAllText: false` mandaba a Sentry la razón social, dirección, teléfono
 * y saldos de los clientes de cada pantalla, en el 10% de las sesiones y el
 * 100% de las que tienen error. Y `beforeSend` sólo redactaba breadcrumbs en
 * su primer nivel: un objeto anidado (`{ cliente: { direccion } }`) pasaba
 * entero.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

interface ReplayConfig {
  maskAllText?: boolean
  maskAllInputs?: boolean
  unmask?: string[]
  maskAttributes?: string[]
  beforeAddRecordingEvent?: (frame: ReplayFrame) => ReplayFrame
}

interface ReplayFrame {
  type: number
  timestamp: number
  data: { tag: string; payload: Record<string, unknown> }
}

interface BreadcrumbData {
  [key: string]: unknown
}

interface EventoDePrueba {
  message?: string
  breadcrumbs?: Array<{ category?: string; message?: string; data?: BreadcrumbData }>
  exception?: { values: Array<{ type: string; value: string }> }
  extra?: Record<string, unknown>
  tags?: Record<string, unknown>
  spans?: Array<{ description?: string; data?: Record<string, unknown> }>
  transaction?: string
}

interface SentryInitConfig {
  beforeSend: (event: EventoDePrueba, hint?: { originalException?: unknown }) => EventoDePrueba
  beforeSendTransaction: (event: EventoDePrueba) => EventoDePrueba | null
  beforeBreadcrumb: (crumb: { category?: string; message?: string }) => { category?: string; message?: string } | null
}

const initMock = vi.fn()
const replayIntegrationMock = vi.fn((config: ReplayConfig) => config)
const browserTracingIntegrationMock = vi.fn(() => ({}))
const feedbackIntegrationMock = vi.fn(() => ({}))

vi.mock('@sentry/react', () => ({
  init: (config: SentryInitConfig) => initMock(config),
  replayIntegration: (config: ReplayConfig) => replayIntegrationMock(config),
  browserTracingIntegration: () => browserTracingIntegrationMock(),
  feedbackIntegration: () => feedbackIntegrationMock(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  setUser: vi.fn(),
  addBreadcrumb: vi.fn(),
  startSpan: vi.fn((_opts: unknown, fn: () => unknown) => fn()),
  withScope: vi.fn(),
  ErrorBoundary: () => null
}))

describe('initSentry', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('VITE_SENTRY_DSN', 'https://public@sentry.example/1')
    vi.stubEnv('PROD', true)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('enmascara todo el texto del replay de sesión', async () => {
    const { initSentry } = await import('./sentry')
    initSentry()

    expect(replayIntegrationMock).toHaveBeenCalledTimes(1)
    const config = replayIntegrationMock.mock.calls[0][0]
    expect(config.maskAllText).toBe(true)
    expect(config.maskAllInputs).toBe(true)
    expect(config.unmask).toEqual(['.sentry-unmask'])
  })

  it('redacta recursivamente los datos sensibles anidados de un breadcrumb', async () => {
    const { initSentry } = await import('./sentry')
    initSentry()

    const initConfig = initMock.mock.calls[0][0] as SentryInitConfig
    const event = {
      breadcrumbs: [
        {
          data: {
            monto: 500,
            cliente: {
              nombre: 'Distribuidora Ejemplo SRL',
              direccion: 'Calle Falsa 123',
              telefono: '3811234567'
            }
          }
        }
      ]
    }

    const result = initConfig.beforeSend(event)
    const data = result.breadcrumbs?.[0]?.data as BreadcrumbData & { cliente: BreadcrumbData }

    expect(data.cliente.nombre).toBe('[REDACTED]')
    expect(data.cliente.direccion).toBe('[REDACTED]')
    expect(data.cliente.telefono).toBe('[REDACTED]')
    expect(data.monto).toBe(500)
  })

  /**
   * #1266: la búsqueda de pedidos manda el nombre o el CUIT tipeado en
   * `clientes.or=(…ilike…)`, y esa URL viajaba entera en el breadcrumb de fetch
   * de cualquier evento posterior.
   */
  describe('URLs y mensajes con datos de clientes', () => {
    /** La URL tal cual la arma supabase-js (URLSearchParams) para `construirFiltrosPedidos`. */
    function urlDeBusqueda(termino: string): string {
      const url = new URL('https://abc.supabase.co/rest/v1/pedidos')
      url.searchParams.append('select', 'id,total,cliente:clientes!inner(nombre_fantasia)')
      url.searchParams.append('estado', 'eq.pendiente')
      url.searchParams.append(
        'clientes.or',
        `(nombre_fantasia.ilike.%${termino}%,razon_social.ilike.%${termino}%,cuit.ilike.%${termino}%,direccion.ilike.%${termino}%)`,
      )
      url.searchParams.append('limit', '50')
      return url.toString()
    }

    async function configDeInit(): Promise<SentryInitConfig> {
      const { initSentry } = await import('./sentry')
      initSentry()
      return initMock.mock.calls[0][0] as SentryInitConfig
    }

    it('saca el CUIT buscado de la URL del breadcrumb de fetch y deja lo demás', async () => {
      const config = await configDeInit()
      const url = urlDeBusqueda('20-12345678-9')

      const result = config.beforeSend({
        breadcrumbs: [{ category: 'fetch', data: { method: 'GET', url, status_code: 200 } }],
      })
      const redactada = result.breadcrumbs?.[0]?.data?.url as string

      expect(decodeURIComponent(redactada)).not.toContain('12345678')
      expect(redactada).toContain('clientes.or=[REDACTED]')
      expect(redactada).toContain('estado=eq.pendiente')
      expect(redactada).toContain('limit=50')
      expect(redactada.startsWith('https://abc.supabase.co/rest/v1/pedidos?select=')).toBe(true)
    })

    it('saca el nombre buscado aunque no tenga números', async () => {
      const config = await configDeInit()

      const result = config.beforeSend({
        breadcrumbs: [{ category: 'xhr', data: { url: urlDeBusqueda('Almacén Don Pepe') } }],
      })

      expect(decodeURIComponent(String(result.breadcrumbs?.[0]?.data?.url))).not.toMatch(/Pepe/)
    })

    it('tapa el mensaje de un RechazoDeNegocioError y deja el código', async () => {
      const config = await configDeInit()
      const { RechazoDeNegocioError } = await import('../utils/rechazoDeNegocio')
      const err = new RechazoDeNegocioError('El cliente Almacén Don Pepe supera su límite', 'limite_credito')

      const result = config.beforeSend(
        { exception: { values: [{ type: 'RechazoDeNegocioError', value: err.message }] } },
        { originalException: err },
      )

      expect(result.exception?.values[0].value).not.toMatch(/Pepe/)
      expect(result.exception?.values[0].value).toContain('limite_credito')
    })

    it('redacta el texto de logger.error(string) y lo que va en extra', async () => {
      const config = await configDeInit()

      const result = config.beforeSend({
        message: 'Pedido de 20-12345678-9 (juan@example.com) sin sincronizar',
        extra: { message: 'Cliente 20345678901', detalle: { url: urlDeBusqueda('Pepe') } },
      })

      expect(result.message).not.toMatch(/12345678|juan@example\.com/)
      expect(String(result.extra?.message)).not.toContain('20345678901')
      expect(decodeURIComponent(JSON.stringify(result.extra))).not.toMatch(/Pepe/)
    })

    it('redacta la URL de los spans de fetch en las transacciones', async () => {
      const config = await configDeInit()
      const url = urlDeBusqueda('20-12345678-9')

      const result = config.beforeSendTransaction({
        transaction: '/pedidos',
        spans: [{ description: 'GET https://abc.supabase.co/rest/v1/pedidos', data: { url, 'http.query': url.slice(url.indexOf('?')) } }],
      })

      expect(decodeURIComponent(JSON.stringify(result?.spans))).not.toContain('12345678')
    })

    it('redacta la URL que graba el Replay como request', async () => {
      const { initSentry } = await import('./sentry')
      initSentry()
      const replay = replayIntegrationMock.mock.calls[0][0]
      const url = urlDeBusqueda('20-12345678-9')

      expect(typeof replay.beforeAddRecordingEvent).toBe('function')
      const frame = replay.beforeAddRecordingEvent!({
        type: 5,
        timestamp: 0,
        data: { tag: 'performanceSpan', payload: { op: 'resource.fetch', description: url, data: { method: 'GET' } } },
      })

      const descripcion = decodeURIComponent(String(frame.data.payload.description))
      expect(descripcion).toContain('https://abc.supabase.co/rest/v1/pedidos?')
      expect(descripcion).not.toContain('12345678')
    })
  })
  /**
   * Higiene de datos del Replay y de los breadcrumbs: lo que hay en pantalla
   * (nombres, teléfonos, direcciones) no tiene que viajar en atributos del DOM,
   * en el mensaje de un click ni en los tags.
   */
  describe('atributos del DOM, breadcrumbs de interacción y tags', () => {
    async function configDeInit(): Promise<SentryInitConfig> {
      const { initSentry } = await import('./sentry')
      initSentry()
      return initMock.mock.calls[0][0] as SentryInitConfig
    }

    async function configDeReplay(): Promise<ReplayConfig> {
      const { initSentry } = await import('./sentry')
      initSentry()
      return replayIntegrationMock.mock.calls[0][0]
    }

    it('el Replay enmascara los atributos que llevan lo que hay en pantalla', async () => {
      const replay = await configDeReplay()
      for (const atributo of ['title', 'placeholder', 'aria-label', 'alt', 'href', 'src']) {
        expect(replay.maskAttributes).toContain(atributo)
      }
    })

    it('redacta los tags del evento', async () => {
      const config = await configDeInit()
      const result = config.beforeSend({ tags: { component: 'Cobro a cliente@ejemplo.com', boundary: 'compact' } })
      expect(JSON.stringify(result.tags)).not.toContain('cliente@ejemplo.com')
      expect(result.tags?.boundary).toBe('compact')
    })

    it('un click o un input pierden los atributos del elemento en el mensaje', async () => {
      const config = await configDeInit()
      const click = config.beforeBreadcrumb({
        category: 'ui.click',
        message: 'div.lista > button.btn[aria-label="Llamar a Persona Ejemplo"][title="Persona Ejemplo"]',
      })
      expect(click?.message).toBe('div.lista > button.btn')

      const input = config.beforeBreadcrumb({
        category: 'ui.input',
        message: 'input#campo[name="persona"][alt="Persona Ejemplo"]',
      })
      expect(input?.message).toBe('input#campo')
    })

    it('también las migas de interacción que arma el Replay (multiClick, slowClickDetected, keyDown)', async () => {
      const config = await configDeInit()
      const replay = await configDeReplay()
      for (const category of ['ui.multiClick', 'ui.slowClickDetected', 'ui.keyDown']) {
        const crumb = config.beforeBreadcrumb({ category, message: 'button.btn[aria-label="Persona Ejemplo"]' })
        expect(crumb?.message).toBe('button.btn')
        const frame = replay.beforeAddRecordingEvent!({
          type: 5, timestamp: 0,
          data: { tag: 'breadcrumb', payload: { category, message: 'button.btn[aria-label="Persona Ejemplo"]' } },
        })
        expect(JSON.stringify(frame)).not.toContain('Persona')
      }
    })

    it('un valor con comillas adentro (el SDK no las escapa) también se saca', async () => {
      const config = await configDeInit()
      const casos: Array<[string, string]> = [
        ['div > button.btn[aria-label="Llamar a Almacén "Don José""]', 'div > button.btn'],
        ['button.btn[title="Almacén "Don José""][alt="Otro "Nombre""] > span.x', 'button.btn > span.x'],
        ['button.btn[name="sin cierre "Persona', 'button.btn'],
      ]
      for (const [entrada, esperado] of casos) {
        const crumb = config.beforeBreadcrumb({ category: 'ui.click', message: entrada })
        expect(crumb?.message).toBe(esperado)
        expect(crumb?.message).not.toContain('Persona')
        expect(crumb?.message).not.toContain('Don')
      }
    })

    it('no toca el mensaje de otras categorías', async () => {
      const config = await configDeInit()
      const crumb = config.beforeBreadcrumb({ category: 'navigation', message: 'a[title="x"]' })
      expect(crumb?.message).toBe('a[title="x"]')
    })

    it('el breadcrumb de interacción que graba el Replay pierde mensaje y atributos del nodo', async () => {
      const replay = await configDeReplay()
      const frame = replay.beforeAddRecordingEvent!({
        type: 5,
        timestamp: 0,
        data: {
          tag: 'breadcrumb',
          payload: {
            category: 'ui.click',
            message: 'button[aria-label="Llamar a Persona Ejemplo"]',
            data: {
              nodeId: 7,
              node: {
                id: 7,
                tagName: 'button',
                attributes: { 'aria-label': 'Llamar a Persona Ejemplo', title: 'Persona Ejemplo', alt: 'Persona', name: 'persona', class: 'btn' },
              },
            },
          },
        },
      })
      const texto = JSON.stringify(frame)
      expect(texto).not.toContain('Persona')
      expect(texto).toContain('btn')
    })

    it('los snapshots y las mutaciones del DOM pierden href, src y atributos de texto', async () => {
      const replay = await configDeReplay()
      const completo = replay.beforeAddRecordingEvent!({
        type: 2,
        timestamp: 0,
        data: {
          node: {
            type: 0,
            childNodes: [
              { type: 2, tagName: 'a', attributes: { href: 'tel:3815550100', class: 'enlace' }, childNodes: [] },
            ],
          },
        },
      } as unknown as ReplayFrame)
      const mutacion = replay.beforeAddRecordingEvent!({
        type: 3,
        timestamp: 0,
        data: {
          source: 0,
          adds: [{ node: { type: 2, tagName: 'a', attributes: { href: 'https://maps.example/?q=Calle+Falsa+123', title: 'Calle Falsa 123' }, childNodes: [] } }],
          attributes: [{ id: 3, attributes: { src: 'https://archivos.example/factura.pdf?firma=abc' } }],
        },
      } as unknown as ReplayFrame)

      const texto = JSON.stringify([completo, mutacion])
      expect(texto).not.toContain('3815550100')
      expect(texto).not.toContain('Calle')
      expect(texto).not.toContain('firma')
      expect(texto).toContain('enlace')
    })
  })
})
