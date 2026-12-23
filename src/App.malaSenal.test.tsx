/**
 * Abrir y cerrar la app con mala señal: 02-7, 02-8 y 02-9 (= 14-1) de la auditoría del
 * 22/12/2026.
 *
 * Es la App de verdad (sesión, sucursales, menú, rutas, avisos y cola) con el
 * supabase-js real y el servidor simulado. Sólo las pantallas de adentro son de mentira:
 * acá se mira cuándo se montan y cuál. Que la pantalla de Pedidos de verdad pida cada
 * lista una vez lo prueba `App.unaVezCadaLista.test.tsx`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import {
  CLAVE_SUCURSALES, dejarSesionEnElTelefono, esperar, instalarRed, limpiarRed, ok, perfilDe, ponerNavegador,
  type Red, type Respuesta,
} from './test/redDeSupabase'

vi.mock('./components/vistas/VistaRendiciones', () => ({ default: () => <p>Pantalla de cobros</p> }))
vi.mock('./components/containers/ClientesContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ComprasContainer', () => ({ default: () => null }))
vi.mock('./components/containers/VencimientosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/DashboardContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProductosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProveedoresContainer', () => ({ default: () => null }))
vi.mock('./components/containers/RevisionHorariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/UsuariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ConfiguracionContainer', () => ({ default: () => null }))

/**
 * La pantalla de Pedidos de mentira. Pide los productos con el hook de verdad: es la lista
 * con la que se mira cuándo y cuántas veces se pide. Con `doMock` en cada test porque el
 * hook lee el contexto de la App que se cargó en ese test.
 */
function simularPedidos(): void {
  vi.doMock('./components/containers/PedidosContainer', async () => {
    const { useProductosQuery } = await import('./hooks/queries/useProductosQuery')
    return {
      default: function PedidosDeMentira() {
        useProductosQuery()
        return <label>Nota del pedido <input /></label>
      },
    }
  })
}

// Cargar la App la primera vez lleva mucho más que cualquiera de los tests.
beforeAll(async () => {
  instalarRed()
  simularPedidos()
  await import('./App')
  limpiarRed()
}, 300_000)

let red: Red

// Cada test carga la App de nuevo: la librería y el cliente de consultas guardan estado.
beforeEach(() => {
  vi.resetModules()
  simularPedidos()
  localStorage.clear()
  sessionStorage.clear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(new Date('2026-12-22T10:00:00-03:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  ponerNavegador(true)
  dejarSesionEnElTelefono('ana', 1800)
  red.respuestas.usuario_sucursales = () => MI_SUCURSAL
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  limpiarRed()
})

const MI_SUCURSAL: Respuesta = ok([
  { id: 1, usuario_id: 'ana', sucursal_id: 2, es_default: true, sucursal: { id: 2, nombre: 'Norte' } },
])
const FALLA_PASAJERA: Respuesta = {
  status: 500,
  body: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null },
}
const nuncaContesta = (): Promise<Respuesta> => new Promise(() => {})
const tarda = (ms: number, respuesta: Respuesta) => async (): Promise<Respuesta> => {
  await esperar(ms)
  return respuesta
}

const guardarCopiaDeSucursales = (): void => {
  localStorage.setItem(CLAVE_SUCURSALES, JSON.stringify({
    userId: 'ana', sucursales: [{ id: 2, nombre: 'Norte', rol: 'preventista', rolesExtra: [] }],
  }))
}

async function pasar(segundos: number): Promise<void> {
  for (let i = 0; i < segundos * 2; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
      await new Promise(resolve => { globalThis.setImmediate(resolve) })
    })
  }
}

async function abrirLaApp(ruta = '/pedidos'): Promise<void> {
  window.history.pushState({}, '', ruta)
  const { queryClient } = await import('./lib/queryClient')
  const { default: App } = await import('./App')
  // Las pantallas son lazy: cargadas de antes, montarlas no depende del disco.
  await import('./components/containers/PedidosContainer')
  await import('./components/vistas/VistaRendiciones')
  render(<QueryClientProvider client={queryClient}><App /></QueryClientProvider>)
}

const pantallaDePedidos = (): HTMLElement | null => screen.queryByLabelText('Nota del pedido')
const cartelSinSucursal = (): HTMLElement | null => screen.queryByText('Sin sucursal asignada')
const boton = (nombre: RegExp): HTMLElement => screen.getByRole('button', { name: nombre })

describe('02-7 — un error pasajero no es «Sin sucursal asignada»', () => {
  it('sin copia guardada: no muestra el cartel, y ofrece «Reintentar» y «Cerrar sesión»', async () => {
    red.respuestas.usuario_sucursales = () => FALLA_PASAJERA

    await abrirLaApp()
    await pasar(10)

    expect(cartelSinSucursal()).toBeNull()
    expect(boton(/reintentar/i)).toBeVisible()
    expect(boton(/cerrar sesi[oó]n/i)).toBeVisible()
  })

  it('«Reintentar» vuelve a preguntar, y si el servidor ya contesta, entra', async () => {
    red.respuestas.usuario_sucursales = () => FALLA_PASAJERA
    await abrirLaApp()
    await pasar(10)
    red.respuestas.usuario_sucursales = () => MI_SUCURSAL

    fireEvent.click(boton(/reintentar/i))
    await pasar(3)

    expect(pantallaDePedidos()).not.toBeNull()
  })

  it('con la copia guardada, entra con ella', async () => {
    guardarCopiaDeSucursales()
    red.respuestas.usuario_sucursales = () => FALLA_PASAJERA

    await abrirLaApp()
    await pasar(5)

    expect(cartelSinSucursal()).toBeNull()
    expect(pantallaDePedidos()).not.toBeNull()
    expect(red.de('productos').slice(-1)[0]?.sucursal).toBe('2')
  })
})

describe('02-9 — al abrir se espera a saber la sucursal, con un tope', () => {
  it('mientras no se sabe la sucursal no se pide ninguna lista; después, una sola vez', async () => {
    red.respuestas.usuario_sucursales = tarda(1500, MI_SUCURSAL)

    await abrirLaApp()
    await pasar(10)

    expect(pantallaDePedidos()).not.toBeNull()
    expect(red.de('productos').map(p => p.sucursal)).toEqual(['2'])
  })

  it('si la respuesta no llega y hay copia guardada, a los 6 segundos ya entró con ella', async () => {
    guardarCopiaDeSucursales()
    red.respuestas.usuario_sucursales = nuncaContesta

    await abrirLaApp()
    await pasar(6)

    expect(pantallaDePedidos()).not.toBeNull()
    expect(red.de('productos').map(p => p.sucursal)).toEqual(['2'])
  })

  it('si la respuesta no llega y no hay copia, a los 6 segundos ofrece «Reintentar» y «Cerrar sesión»', async () => {
    red.respuestas.usuario_sucursales = nuncaContesta
    await abrirLaApp()
    await pasar(6)

    expect(cartelSinSucursal()).toBeNull()
    expect(pantallaDePedidos()).toBeNull()
    expect(boton(/cerrar sesi[oó]n/i)).toBeVisible()
    red.respuestas.usuario_sucursales = () => MI_SUCURSAL
    fireEvent.click(boton(/reintentar/i))
    await pasar(3)

    expect(pantallaDePedidos()).not.toBeNull()
  })

  it('desde esa espera, «Cerrar sesión» lleva al ingreso', async () => {
    red.respuestas.usuario_sucursales = nuncaContesta
    await abrirLaApp()
    await pasar(6)

    fireEvent.click(boton(/cerrar sesi[oó]n/i))
    await pasar(3)

    expect(boton(/ingresar/i)).toBeVisible()
  })

  it('el preventista que también reparte recarga «Cobros» y se queda en «Cobros»', async () => {
    red.respuestas.usuario_sucursales = tarda(1500, MI_SUCURSAL)
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])

    await abrirLaApp('/rendiciones')
    await pasar(10)

    expect(window.location.pathname).toBe('/rendiciones')
    expect(screen.queryByText('Pantalla de cobros')).not.toBeNull()
  })
})

describe('02-8 — cerrar sesión avisa de los pedidos rechazados', () => {
  async function encolar(cuantos: number, rechazados: boolean): Promise<void> {
    const { markAsFailed, queueOperation } = await import('./lib/offlineDb')
    for (let i = 0; i < cuantos; i++) {
      const id = await queueOperation('CREATE_PEDIDO', { clienteId: 5, clienteNombre: 'Kiosco Rosa', items: [], total: 8000 }, 'ana', 5, 2)
      if (rechazados) await markAsFailed(id, 'El producto está desactivado', { terminal: true })
    }
  }

  /** Abre la app con esa cola, sin señal para que no se mande, y cierra la sesión. Devuelve lo que avisó. */
  async function avisosAlCerrarSesion(cola: { pendientes: number; rechazados: number }): Promise<string> {
    const { clearAllData } = await import('./lib/offlineDb')
    await clearAllData()
    await encolar(cola.pendientes, false)
    await encolar(cola.rechazados, true)
    guardarCopiaDeSucursales()
    red.senal = false
    ponerNavegador(false)
    await abrirLaApp()
    // Sin señal la librería reintenta sola cada lectura unos segundos antes de darla por fallida.
    await pasar(40)
    expect(pantallaDePedidos()).not.toBeNull()

    fireEvent.click(boton(/menu de usuario/i))
    fireEvent.click(boton(/cerrar sesi[oó]n/i))
    await pasar(2)
    expect(boton(/ingresar/i)).toBeVisible()
    return document.body.textContent ?? ''
  }

  it('con dos rechazados, dice cuántos son y que no se mandan solos', async () => {
    const dicho = await avisosAlCerrarSesion({ pendientes: 0, rechazados: 2 })

    expect(dicho).toMatch(/2[^.]*rechazad/i)
    // Lo que se dice de los pendientes sería mentira: un rechazado no sale solo.
    expect(dicho).not.toMatch(/se van a sincronizar cuando vuelvas/i)
  })

  it('con uno por mandar y dos rechazados, avisa de los dos casos', async () => {
    const dicho = await avisosAlCerrarSesion({ pendientes: 1, rechazados: 2 })

    expect(dicho).toMatch(/Quedan? 1 /)
    expect(dicho).toMatch(/2[^.]*rechazad/i)
  })

  it('(hoy anda) con uno por mandar y ninguno rechazado, avisa como siempre', async () => {
    const dicho = await avisosAlCerrarSesion({ pendientes: 1, rechazados: 0 })

    expect(dicho).toMatch(/Quedan? 1 .*se van? a sincronizar cuando vuelvas a entrar/)
    expect(dicho).not.toMatch(/rechazad/i)
  })

  it('(hoy anda) sin nada en la cola, no avisa nada', async () => {
    const dicho = await avisosAlCerrarSesion({ pendientes: 0, rechazados: 0 })

    expect(dicho).not.toMatch(/sincronizar|rechazad/i)
  })
})

describe('lo que hoy anda y tiene que seguir', () => {
  it('si el servidor contesta que no tiene ninguna sucursal, sale el cartel aunque haya copia', async () => {
    guardarCopiaDeSucursales()
    red.respuestas.usuario_sucursales = () => ok([])

    await abrirLaApp()
    await pasar(5)

    expect(cartelSinSucursal()).not.toBeNull()
    expect(pantallaDePedidos()).toBeNull()
  })

  it('un cambio de rol con la app abierta no desmonta la pantalla: lo tipeado sigue ahí', async () => {
    await abrirLaApp()
    await pasar(5)
    fireEvent.change(pantallaDePedidos() as HTMLElement, { target: { value: 'dejar en la puerta' } })
    red.perfiles.ana = perfilDe('ana', { rol: 'encargado' })
    red.respuestas.usuario_sucursales = tarda(3000, MI_SUCURSAL)
    const antes = red.de('usuario_sucursales').length

    // Volver a la app hace que se relea el perfil, y el rol nuevo, las sucursales.
    fireEvent(window, new Event('focus'))
    await pasar(1)
    expect(red.de('usuario_sucursales').length).toBe(antes + 1)
    expect(pantallaDePedidos()).toHaveValue('dejar en la puerta')
    await pasar(5)

    expect(pantallaDePedidos()).toHaveValue('dejar en la puerta')
  })

  it('el preventista que no reparte no entra a «Cobros»', async () => {
    red.respuestas.usuario_sucursales = tarda(1500, MI_SUCURSAL)

    await abrirLaApp('/rendiciones')
    await pasar(10)

    expect(window.location.pathname).toBe('/pedidos')
    expect(screen.queryByText('Pantalla de cobros')).toBeNull()
  })
})

describe('lo que encontró la revisión del PR', () => {
  it('«Reintentar» no descarta la respuesta que estaba por llegar', async () => {
    red.respuestas.usuario_sucursales = tarda(7000, MI_SUCURSAL)
    await abrirLaApp()
    await pasar(5)

    fireEvent.click(boton(/reintentar/i))
    await pasar(2.5)

    expect(pantallaDePedidos()).not.toBeNull()
    // Y cuando llega la segunda, no pasa nada: cada lista se pidió una vez.
    await pasar(8)
    expect(red.de('productos').map(p => p.sucursal)).toEqual(['2'])
  })

  it('si la primera falla después de tocar «Reintentar», se espera la segunda sin el cartel de sin sucursal', async () => {
    red.respuestas.usuario_sucursales = tarda(6000, FALLA_PASAJERA)
    await abrirLaApp()
    await pasar(5)
    red.respuestas.usuario_sucursales = tarda(3000, MI_SUCURSAL)

    fireEvent.click(boton(/reintentar/i))
    await pasar(2)
    expect(cartelSinSucursal()).toBeNull()
    await pasar(2)

    expect(pantallaDePedidos()).not.toBeNull()
  })

  it('abierta sin señal con la copia, al renovarse la sesión vuelve a preguntar la sucursal y los roles extra', async () => {
    dejarSesionEnElTelefono('ana', -3600)
    guardarCopiaDeSucursales()
    red.senal = false
    await abrirLaApp()
    await pasar(40)
    fireEvent.change(pantallaDePedidos() as HTMLElement, { target: { value: 'dejar en la puerta' } })
    red.respuestas.perfil_roles = () => ok([{ sucursal_id: 2, rol: 'transportista' }])

    // La señal vuelve sin que el teléfono avise (`online`): sólo se entera la sesión.
    red.senal = true
    await pasar(90)

    expect(localStorage.getItem(CLAVE_SUCURSALES)).toContain('transportista')
    expect(pantallaDePedidos()).toHaveValue('dejar en la puerta')
  })
})
