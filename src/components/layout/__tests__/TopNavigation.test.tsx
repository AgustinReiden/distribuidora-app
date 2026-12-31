/**
 * Caracterizacion de la barra de navegacion (`TopNavigation`).
 *
 * NO prueba lo que el menu DEBERIA mostrar: fija lo que muestra HOY, antes del
 * rediseno que va a reagrupar los items. Lo que no puede cambiar sin que alguien
 * lo decida es QUE VE CADA ROL; el orden y los grupos si van a moverse, asi que
 * los conjuntos se comparan ordenados alfabeticamente y no por posicion.
 *
 * El invariante que mas duele romper esta en "menu <-> router": un item de menu
 * que lleva a una ruta que ese rol no puede abrir se ve como un click que
 * rebota a /pedidos sin explicacion. La tabla RUTAS_PERMITIDAS_POR_ROL de abajo
 * esta derivada leyendo los gates de <Route> de src/App.tsx.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { ReactElement } from 'react'

import type { PerfilDB, RolUsuario } from '../../../types'

// =============================================================================
// MOCKS
// =============================================================================

let rolesEfectivosMock: RolUsuario[] = ['admin']
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ rolesEfectivos: rolesEfectivosMock }),
}))

let darkModeMock = false
const toggleDarkMode = vi.fn()
vi.mock('../../../contexts/ThemeContext', () => ({
  useTheme: () => ({ darkMode: darkModeMock, toggleDarkMode }),
}))

// Los tres hijos pesados se aislan: traen supabase, queries y estado propio, y
// ninguno participa de lo que se esta caracterizando.
vi.mock('../DbNotificationBell', () => ({
  default: (): ReactElement => <div>Campanita</div>,
}))
vi.mock('../SucursalSelector', () => ({
  default: (): ReactElement => <div>Selector de sucursal</div>,
}))
vi.mock('../../perfil/VincularTelegramButton', () => ({
  default: (): ReactElement => <div>Vincular Telegram</div>,
}))

// El build id real lo inyecta vite; acá se fija para que el texto de version
// sea determinista.
vi.mock('../../../hooks/useActualizacionDisponible', () => ({
  BUILD_ACTUAL: 'abc123def456',
}))

import TopNavigation from '../TopNavigation'

// =============================================================================
// TABLAS DE REFERENCIA
// =============================================================================

/**
 * A que rutas puede ENTRAR cada rol, leido de los gates de <Route> en
 * src/App.tsx (lineas 283-411). Ojo: los gates miran el rol PRIMARIO
 * (`effectiveRol`), no la union `rolesEfectivos`; desde #731 el menu filtra
 * igual para los items con gate (rol primario, y de los extras solo el
 * transportista), y por la union para las rutas sin gate.
 * `isTransportista` es el unico flag del router que suma el rol extra: ver
 * EXTRA_TRANSPORTISTA.
 *
 *   L283-286  /dashboard             isAdmin || isPreventista
 *   (WP-48)   /hoy                   isPreventista
 *   L288-293  /mis-entregas          isPreventista || isTransportista || isAdminOrEncargado (#723)
 *   L295-297  /pedidos /productos   SIN gate: entran todos
 *   (#999)    /clientes              todos menos depósito
 *   L299-302  /reportes              isAdmin
 *   L304-307  /usuarios              isAdmin
 *   L309-312  /configuracion         isAdminOrEncargado
 *   L314-317  /recorridos            isAdminOrEncargado
 *   L319-322  /recorrido-preventista isAdminOrEncargado
 *   L324-327  /compras               isAdminOrEncargado
 *   L329-332  /proveedores           isAdmin
 *   (gastos)  /gastos                isAdminOrEncargado
 *   (gastos)  /vehiculos             isAdmin
 *   (gastos)  /personal              isAdmin
 *   L338-343  /vencimientos          isAdminOrEncargado || effectiveRol === 'deposito'
 *   L357-360  /horarios-clientes     isAdminOrEncargado
 *   L362-365  /promociones           isAdmin
 *   L367-370  /transferencias        isAdminOrEncargado
 *   L372-375  /rendiciones           isAdminOrEncargado || isTransportista (#724)
 *   L377-380  /salvedades            isAdminOrEncargado
 *   (caja)    /cuentas-por-cobrar    isAdminOrEncargado
 *   L382-385  /analytics             isAdmin
 *   L387-390  /comisiones            isAdmin
 *   L392-395  /metas                 isAdmin
 *   L397-400  /reportes-gerenciales  isAdmin
 *   L402-405  /bot-telegram          isAdmin
 *   L407-410  /geolocalizacion       isAdmin
 */
const RUTAS_PERMITIDAS_POR_ROL: Record<RolUsuario, readonly string[]> = {
  admin: [
    '/dashboard', '/mis-entregas', '/pedidos', '/clientes', '/productos',
    '/reportes', '/usuarios', '/historial', '/configuracion', '/recorridos', '/recorrido-preventista',
    '/compras', '/proveedores', '/vencimientos', '/horarios-clientes', '/promociones',
    '/transferencias', '/rendiciones', '/salvedades', '/cuentas-por-cobrar', '/analytics', '/comisiones',
    '/metas', '/reportes-gerenciales', '/estado-resultados', '/bot-telegram', '/geolocalizacion', '/gastos', '/vehiculos', '/personal',
  ],
  encargado: [
    '/mis-entregas', '/pedidos', '/clientes', '/productos', '/configuracion',
    '/recorridos', '/recorrido-preventista', '/compras', '/vencimientos',
    '/horarios-clientes', '/transferencias', '/rendiciones', '/salvedades', '/gastos', '/cuentas-por-cobrar',
  ],
  preventista: ['/hoy', '/dashboard', '/mis-entregas', '/pedidos', '/clientes', '/productos'],
  transportista: ['/pedidos', '/mis-entregas', '/rendiciones', '/clientes', '/productos'],
  deposito: ['/pedidos', '/productos', '/vencimientos'],
}

/**
 * Lo que suma el transportista como ROL EXTRA (#723, #724). El router lo deja
 * entrar a estas dos rutas porque `isTransportista` cuenta los extras, y el
 * menu se las ofrece con los items del transportista ("Mis entregas" suelta y
 * "Cobros"), salvo al admin y al encargado: ellos ya tienen la version de
 * oficina de las dos ("Mis entregas" y "Rendiciones" en Operaciones), y lo que
 * ven no cambia.
 */
const EXTRA_TRANSPORTISTA = {
  rutas: ['/mis-entregas', '/rendiciones'],
  etiquetas: ['Mis entregas', 'Cobros'],
  noLoSumaElPrimario: ['admin', 'encargado'] as readonly RolUsuario[],
} as const

/** Rutas que el router le abre a [primario, extra]. */
const rutasDelRouter = (primario: RolUsuario, extra: RolUsuario): readonly string[] =>
  extra === 'transportista'
    ? [...new Set([...RUTAS_PERMITIDAS_POR_ROL[primario], ...EXTRA_TRANSPORTISTA.rutas])]
    : RUTAS_PERMITIDAS_POR_ROL[primario]

/** Etiquetas con gate que el rol extra le suma al menu de [primario, extra]. */
const etiquetasConGateDelExtra = (primario: RolUsuario, extra: RolUsuario): readonly string[] =>
  extra === 'transportista' && !EXTRA_TRANSPORTISTA.noLoSumaElPrimario.includes(primario)
    ? EXTRA_TRANSPORTISTA.etiquetas
    : []

/**
 * Etiquetas que no ve nadie: el item con `hidden: true` en la config del menu, y
 * el label viejo de /analytics, que desde #713 se ve como "Exportar a Power BI"
 * y no tiene que volver a aparecer con el nombre anterior.
 */
const ITEMS_OCULTOS = ['Recorrido Preventista', 'Centro de Analisis'] as const

/**
 * Lo que cada rol ve en la barra y en el panel desplegable. Usuarios,
 * Configuración y Bot Telegram no estan: desde #713 viven en el menu del
 * usuario (ADMINISTRACION_POR_ROL). "Mis entregas" del admin y del encargado
 * esta en la linea de Operaciones: desde #799 (admin) y desde la decision del
 * dueño del 26/09 (encargado) va en ese grupo y no suelta en la barra.
 */
const LABELS_POR_ROL = {
  admin: [
    'Dashboard', 'Pedidos',
    'Clientes', 'Cuentas por Cobrar', 'Reportes', 'Reportes Gerenciales', 'Estado de resultados', 'Exportar a Power BI', 'Comisiones', 'Objetivos',
    'Productos', 'Compras', 'Vencimientos', 'Proveedores', 'Promociones', 'Mov. Sucursales',
    'Recorridos', 'Rendiciones', 'Salvedades', 'Geolocalización', 'Horarios a revisar', 'Mis entregas',
    'Gastos', 'Vehículos', 'Personal',
  ],
  encargado: [
    'Pedidos',
    'Clientes', 'Cuentas por Cobrar',
    'Productos', 'Compras', 'Vencimientos', 'Mov. Sucursales',
    'Recorridos', 'Rendiciones', 'Salvedades', 'Horarios a revisar', 'Mis entregas',
    'Gastos',
  ],
  preventista: ['Hoy', 'Dashboard', 'Pedidos', 'Mis entregas', 'Clientes', 'Productos'],
  // #723/#724: "Cobros" es su vista de /rendiciones (solo su fila, sin acciones).
  transportista: ['Pedidos', 'Mis entregas', 'Cobros'],
  deposito: ['Pedidos', 'Productos', 'Vencimientos'],
} as const satisfies Record<RolUsuario, readonly string[]>

/** La seccion "Administración" del menu del usuario, por rol (#713). */
const ADMINISTRACION_POR_ROL = {
  admin: ['Usuarios', 'Configuración', 'Historial', 'Bot Telegram'],
  encargado: ['Configuración'],
  preventista: [],
  transportista: [],
  deposito: [],
} as const satisfies Record<RolUsuario, readonly string[]>

/**
 * Los items cuyas <Route> no tienen gate (App.tsx L295-297): los abre
 * cualquier rol, asi que el rol extra si los suma (#731).
 */
const ETIQUETAS_SIN_GATE: readonly string[] = ['Pedidos', 'Clientes', 'Productos']

/** Label del menu -> ruta a la que navega (el id del item). */
const RUTA_DE_LA_ETIQUETA: Record<string, string> = {
  'Hoy': '/hoy',
  'Dashboard': '/dashboard',
  'Pedidos': '/pedidos',
  'Mis entregas': '/mis-entregas',
  'Clientes': '/clientes',
  'Cuentas por Cobrar': '/cuentas-por-cobrar',
  'Reportes': '/reportes',
  'Reportes Gerenciales': '/reportes-gerenciales',
  'Estado de resultados': '/estado-resultados',
  'Exportar a Power BI': '/analytics',
  'Comisiones': '/comisiones',
  'Objetivos': '/metas',
  'Productos': '/productos',
  'Compras': '/compras',
  'Vencimientos': '/vencimientos',
  'Proveedores': '/proveedores',
  'Promociones': '/promociones',
  'Mov. Sucursales': '/transferencias',
  'Recorridos': '/recorridos',
  'Rendiciones': '/rendiciones',
  'Cobros': '/rendiciones',
  'Salvedades': '/salvedades',
  'Geolocalización': '/geolocalizacion',
  'Horarios a revisar': '/horarios-clientes',
  'Gastos': '/gastos',
  'Vehículos': '/vehiculos',
  'Personal': '/personal',
  'Usuarios': '/usuarios',
  'Historial': '/historial',
  'Bot Telegram': '/bot-telegram',
  'Configuración': '/configuracion',
}

// =============================================================================
// HELPERS
// =============================================================================

const PERFIL = {
  id: 'u-1',
  nombre: 'Jorge Perez',
  email: 'jorge@distribuidora.test',
  rol: 'admin',
} as unknown as PerfilDB

function RutaActual(): ReactElement {
  const { pathname } = useLocation()
  return <p>{`Ruta actual: ${pathname}`}</p>
}

function renderNav(
  roles: RolUsuario[],
  opciones: { perfil?: PerfilDB | null; onLogout?: () => void; oscuro?: boolean } = {},
): { onLogout: () => void } {
  rolesEfectivosMock = roles
  darkModeMock = opciones.oscuro ?? false
  const onLogout = opciones.onLogout ?? vi.fn()

  render(
    <MemoryRouter initialEntries={['/pedidos']}>
      <TopNavigation
        perfil={opciones.perfil === undefined ? PERFIL : opciones.perfil}
        onLogout={onLogout}
      />
      <RutaActual />
    </MemoryRouter>,
  )
  return { onLogout }
}

const navEscritorio = (): HTMLElement =>
  screen.getByRole('navigation', { name: 'Navegacion principal' })

const navMovil = (): HTMLElement => {
  const escritorio = navEscritorio()
  const otra = screen.getAllByRole('navigation').find(nav => nav !== escritorio)
  if (!otra) throw new Error('No se encontro el nav del menu movil')
  return otra
}

const textoDe = (el: Element): string => (el.textContent ?? '').trim()
const ordenado = (labels: readonly string[]): string[] => [...labels].sort()

/**
 * Abre cada grupo desplegable del menu de escritorio y devuelve todas las
 * etiquetas visibles (items sueltos + items de cada grupo).
 */
async function etiquetasDelEscritorio(): Promise<string[]> {
  const user = userEvent.setup()
  const nav = navEscritorio()
  const primerNivel = within(nav).queryAllByRole('button')
  const etiquetas: string[] = []

  for (const boton of primerNivel) {
    if (boton.getAttribute('aria-haspopup') === 'true') {
      await user.click(boton)
      const desplegable = within(nav).getByRole('menu')
      etiquetas.push(...within(desplegable).getAllByRole('menuitem').map(textoDe))
      await user.click(boton) // cerrar antes de pasar al grupo siguiente
    } else {
      etiquetas.push(textoDe(boton))
    }
  }
  return etiquetas
}

const etiquetasDelMovil = (): string[] =>
  within(navMovil()).queryAllByRole('button').map(textoDe)

const seccionAdministracion = (): HTMLElement | null =>
  screen.queryByRole('group', { name: 'Administración' })

/**
 * Abre el menu del usuario, devuelve las etiquetas de su seccion
 * "Administración" (vacio si no la hay) y lo vuelve a cerrar.
 */
async function etiquetasDeAdministracion(): Promise<string[]> {
  const user = userEvent.setup()
  const boton = screen.getByRole('button', { name: 'Menu de usuario' })
  await user.click(boton)
  const seccion = seccionAdministracion()
  const etiquetas = seccion ? within(seccion).getAllByRole('button').map(textoDe) : []
  await user.click(boton)
  return etiquetas
}

/** Clickea un item del menu de escritorio, este suelto o dentro de un grupo. */
async function irA(etiqueta: string): Promise<void> {
  const user = userEvent.setup()
  const nav = navEscritorio()

  const suelto = within(nav).queryByRole('button', { name: etiqueta })
  if (suelto) {
    await user.click(suelto)
    return
  }

  const grupos = within(nav)
    .queryAllByRole('button')
    .filter(b => b.getAttribute('aria-haspopup') === 'true')

  for (const grupo of grupos) {
    await user.click(grupo)
    const desplegable = within(nav).getByRole('menu')
    const item = within(desplegable).queryByRole('menuitem', { name: etiqueta })
    if (item) {
      await user.click(item)
      return
    }
    await user.click(grupo)
  }
  throw new Error(`No hay ningun item de menu con la etiqueta "${etiqueta}"`)
}

beforeEach(() => {
  toggleDarkMode.mockClear()
})

// =============================================================================
// A) MATRIZ ROL -> ITEMS
// =============================================================================

describe('TopNavigation — que ve cada rol', () => {
  it.each(Object.keys(LABELS_POR_ROL) as RolUsuario[])(
    'el rol %s ve exactamente sus items en el menu de escritorio',
    async rol => {
      renderNav([rol])
      expect(ordenado(await etiquetasDelEscritorio())).toEqual(ordenado(LABELS_POR_ROL[rol]))
    },
  )

  it.each(Object.keys(LABELS_POR_ROL) as RolUsuario[])(
    'el rol %s ve los mismos items en el menu movil',
    rol => {
      renderNav([rol])
      expect(ordenado(etiquetasDelMovil())).toEqual(ordenado(LABELS_POR_ROL[rol]))
    },
  )

  it('el multi-rol preventista+transportista ve la union: lo del preventista mas "Cobros"', async () => {
    renderNav(['preventista', 'transportista'])
    // "Pedidos" y "Mis entregas" el preventista ya los tenia (#723: la misma
    // pantalla le muestra lo que vendio y lo que repartio); el extra suma
    // "Cobros" (#724).
    expect(ordenado(await etiquetasDelEscritorio()))
      .toEqual(ordenado([...LABELS_POR_ROL.preventista, 'Cobros']))
  })

  it.each(['admin', 'encargado'] as const)(
    'el %s con transportista como rol extra ve lo mismo que su rol solo, en escritorio y en movil',
    async rol => {
      renderNav([rol, 'transportista'])
      // Ya tiene la version de oficina de lo que aporta el transportista
      // ("Mis entregas" y "Rendiciones" en Operaciones): el extra no suma nada.
      expect(ordenado(await etiquetasDelEscritorio())).toEqual(ordenado(LABELS_POR_ROL[rol]))
      expect(ordenado(etiquetasDelMovil())).toEqual(ordenado(LABELS_POR_ROL[rol]))
    },
  )

  it.each(['preventista', 'deposito'] as const)(
    'el %s con transportista como rol extra suma "Mis entregas" y "Cobros", en escritorio y en movil',
    async rol => {
      renderNav([rol, 'transportista'])
      const esperado = ordenado([...new Set([...LABELS_POR_ROL[rol], 'Mis entregas', 'Cobros'])])
      expect(ordenado(await etiquetasDelEscritorio())).toEqual(esperado)
      expect(ordenado(etiquetasDelMovil())).toEqual(esperado)
    },
  )

  it('un rol extra que no es transportista no suma items con gate: el encargado con preventista extra no ve "Dashboard"', async () => {
    renderNav(['encargado', 'preventista'])
    // /dashboard exige isAdmin || isPreventista, calculadas sobre el rol
    // primario (App.tsx): ofrecerlo seria un click que rebota a /pedidos.
    const visibles = await etiquetasDelEscritorio()
    expect(visibles).not.toContain('Dashboard')
    expect(ordenado(visibles)).toEqual(ordenado(LABELS_POR_ROL.encargado))
  })

  it('el deposito con preventista extra no suma "Clientes" ni "Dashboard" ni "Mis entregas"', async () => {
    renderNav(['deposito', 'preventista'])
    // Las tres tienen gate sobre el rol primario (/clientes desde #999: depósito
    // no ve los saldos). Ofrecerlas sería un click que rebota a /pedidos.
    const esperado = ordenado(LABELS_POR_ROL.deposito)
    expect(ordenado(await etiquetasDelEscritorio())).toEqual(esperado)
    expect(ordenado(etiquetasDelMovil())).toEqual(esperado)
  })

  it('sin roles efectivos el menu queda vacio, en escritorio y en movil', () => {
    renderNav([])
    expect(within(navEscritorio()).queryAllByRole('button')).toHaveLength(0)
    expect(within(navMovil()).queryAllByRole('button')).toHaveLength(0)
  })

  it('sin roles efectivos el menu del usuario no tiene seccion "Administración"', async () => {
    renderNav([])
    expect(await etiquetasDeAdministracion()).toEqual([])
  })

  it.each(Object.keys(LABELS_POR_ROL) as RolUsuario[])(
    'los items hidden no se le muestran al rol %s',
    async rol => {
      renderNav([rol])
      const visibles = await etiquetasDelEscritorio()
      for (const oculto of ITEMS_OCULTOS) {
        expect(visibles).not.toContain(oculto)
      }
      expect(etiquetasDelMovil()).not.toContain('Recorrido Preventista')
      expect(etiquetasDelMovil()).not.toContain('Centro de Analisis')
    },
  )

  it.each(['preventista', 'transportista', 'deposito'] as const)(
    'el grupo "Operaciones" no existe para %s',
    rol => {
      renderNav([rol])
      expect(within(navEscritorio()).queryByRole('button', { name: /Operaciones/ })).toBeNull()
    },
  )
})

// =============================================================================
// ADMINISTRACION EN EL MENU DEL USUARIO Y "EXPORTAR A POWER BI" (#713)
// =============================================================================

describe('TopNavigation — Administración en el menu del usuario y "Exportar a Power BI"', () => {
  async function itemsDelGrupo(nombre: RegExp): Promise<string[]> {
    const user = userEvent.setup()
    await user.click(within(navEscritorio()).getByRole('button', { name: nombre }))
    const desplegable = within(navEscritorio()).getByRole('menu')
    return within(desplegable).getAllByRole('menuitem').map(textoDe)
  }

  it('el admin ve "Exportar a Power BI" en Comercial, junto a los reportes', async () => {
    renderNav(['admin'])
    const comercial = await itemsDelGrupo(/Comercial/)
    expect(comercial).toContain('Exportar a Power BI')
    expect(comercial).toContain('Reportes')
    expect(comercial).toContain('Reportes Gerenciales')
  })

  it('"Exportar a Power BI" navega a /analytics', async () => {
    renderNav(['admin'])
    await irA('Exportar a Power BI')
    expect(screen.getByText('Ruta actual: /analytics')).toBeInTheDocument()
  })

  it('el encargado no ve "Exportar a Power BI"', async () => {
    renderNav(['encargado'])
    expect(await etiquetasDelEscritorio()).not.toContain('Exportar a Power BI')
    expect(etiquetasDelMovil()).not.toContain('Exportar a Power BI')
  })

  it('el menu del usuario cerrado no ofrece la seccion "Administración"', () => {
    renderNav(['admin'])
    expect(seccionAdministracion()).toBeNull()
    expect(screen.queryByText('Administración')).toBeNull()
  })

  it('el admin ve en el menu del usuario la seccion "Administración" con Usuarios, Configuración, Historial y Bot Telegram', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))

    const seccion = screen.getByRole('group', { name: 'Administración' })
    expect(within(seccion).getByText('Administración')).toBeInTheDocument()
    expect(ordenado(within(seccion).getAllByRole('button').map(textoDe)))
      .toEqual(ordenado(['Usuarios', 'Configuración', 'Historial', 'Bot Telegram']))
    // "Cerrar sesion" sigue en el menu, fuera de la seccion.
    expect(within(seccion).queryByRole('button', { name: 'Cerrar sesion' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cerrar sesion' })).toBeInTheDocument()
  })

  it('el encargado ve en la seccion "Administración" solo "Configuración"', async () => {
    renderNav(['encargado'])
    expect(await etiquetasDeAdministracion()).toEqual(['Configuración'])
  })

  it.each(['preventista', 'transportista', 'deposito'] as const)(
    'el %s no ve la seccion "Administración" en el menu del usuario',
    async rol => {
      renderNav([rol])
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))

      // El menu esta abierto: "Cerrar sesion" se ve y la seccion no.
      expect(screen.getByRole('button', { name: 'Cerrar sesion' })).toBeInTheDocument()
      expect(seccionAdministracion()).toBeNull()
      expect(screen.queryByText('Administración')).toBeNull()
      for (const item of ['Usuarios', 'Configuración', 'Historial', 'Bot Telegram']) {
        expect(screen.queryByRole('button', { name: item })).toBeNull()
      }
    },
  )

  it.each([
    ['admin', 'Usuarios'],
    ['admin', 'Configuración'],
    ['admin', 'Bot Telegram'],
    ['encargado', 'Configuración'],
  ] as const)(
    'el %s elige "%s" en el menu del usuario: navega a su ruta y cierra el menu',
    async (rol, etiqueta) => {
      renderNav([rol])
      const user = userEvent.setup()
      const boton = screen.getByRole('button', { name: 'Menu de usuario' })
      await user.click(boton)

      const seccion = screen.getByRole('group', { name: 'Administración' })
      await user.click(within(seccion).getByRole('button', { name: etiqueta }))

      expect(screen.getByText(`Ruta actual: ${RUTA_DE_LA_ETIQUETA[etiqueta]}`)).toBeInTheDocument()
      expect(boton).toHaveAttribute('aria-expanded', 'false')
      expect(seccionAdministracion()).toBeNull()
    },
  )

  it.each(['admin', 'encargado'] as const)(
    'para el %s, Usuarios, Configuración y Bot Telegram ya no estan en la barra ni en el panel',
    async rol => {
      renderNav([rol])
      const barra = await etiquetasDelEscritorio()
      const panel = etiquetasDelMovil()
      for (const movido of ['Usuarios', 'Configuración', 'Historial', 'Bot Telegram']) {
        expect(barra).not.toContain(movido)
        expect(panel).not.toContain(movido)
      }
      // Tampoco como grupo: ni boton en la barra ni titulo en el panel.
      expect(within(navEscritorio()).queryByRole('button', { name: /Administración/ })).toBeNull()
      expect(within(navMovil()).queryByText('Administración')).toBeNull()
    },
  )

  // Entrega 1 de gastos: el grupo nuevo de la barra es «Finanzas» (no «Administración»,
  // que sigue siendo sólo la seccion del menu del usuario).
  it.each([
    ['admin', ['Gastos', 'Vehículos', 'Personal']],
    ['encargado', ['Gastos']],
  ] as const)('para el %s, el grupo "Finanzas" de la barra tiene sólo sus destinos de gastos', async (rol, esperado) => {
    renderNav([rol])
    expect(ordenado(await itemsDelGrupo(/Finanzas/))).toEqual(ordenado([...esperado]))
  })
})

// =============================================================================
// NAVEGACION
// =============================================================================

describe('TopNavigation — navegar', () => {
  it('un item suelto navega a "/<id>"', async () => {
    renderNav(['admin'])
    await irA('Dashboard')
    expect(screen.getByText('Ruta actual: /dashboard')).toBeInTheDocument()
  })

  it('un item dentro de un grupo navega a "/<id>"', async () => {
    renderNav(['admin'])
    await irA('Clientes')
    expect(screen.getByText('Ruta actual: /clientes')).toBeInTheDocument()
  })

  it('"Mov. Sucursales" navega a /transferencias, no a /mov-sucursales', async () => {
    renderNav(['admin'])
    await irA('Mov. Sucursales')
    expect(screen.getByText('Ruta actual: /transferencias')).toBeInTheDocument()
  })

  it('"Objetivos" navega a /metas', async () => {
    renderNav(['admin'])
    await irA('Objetivos')
    expect(screen.getByText('Ruta actual: /metas')).toBeInTheDocument()
  })

  it('al elegir un item el grupo se cierra', async () => {
    renderNav(['admin'])
    await irA('Clientes')
    expect(within(navEscritorio()).queryByRole('menu')).toBeNull()
  })

  it('abrir un grupo marca aria-expanded y cerrarlo lo devuelve a false', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    const grupo = within(navEscritorio()).getByRole('button', { name: /Comercial/ })

    expect(grupo).toHaveAttribute('aria-expanded', 'false')
    await user.click(grupo)
    expect(grupo).toHaveAttribute('aria-expanded', 'true')
    await user.click(grupo)
    expect(grupo).toHaveAttribute('aria-expanded', 'false')
  })
})

// =============================================================================
// "MIS ENTREGAS": SUELTA PARA PREVENTISTA, EN OPERACIONES PARA ADMIN (#799) Y ENCARGADO
// =============================================================================

describe('TopNavigation — "Mis entregas" (#799)', () => {
  /** Los botones de primer nivel de la barra que no abren un grupo. */
  const itemsSueltos = (): string[] =>
    within(navEscritorio())
      .queryAllByRole('button')
      .filter(b => b.getAttribute('aria-haspopup') !== 'true')
      .map(textoDe)

  async function itemsDeOperaciones(): Promise<string[]> {
    const user = userEvent.setup()
    const grupo = within(navEscritorio()).getByRole('button', { name: /Operaciones/ })
    await user.click(grupo)
    const items = within(within(navEscritorio()).getByRole('menu')).getAllByRole('menuitem').map(textoDe)
    await user.click(grupo)
    return items
  }

  /** `b` viene despues de `a` en el documento. */
  const vieneDespues = (a: Node, b: Node): boolean =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it.each([
    ['admin', ['Dashboard', 'Pedidos']],
    ['encargado', ['Pedidos']],
  ] as const)('el %s no la ve suelta en la barra: la ve al final de Operaciones', async (rol, sueltos) => {
    renderNav([rol])
    expect(within(navEscritorio()).queryByRole('button', { name: 'Mis entregas' })).toBeNull()
    expect(itemsSueltos()).toEqual(sueltos)
    const operaciones = await itemsDeOperaciones()
    expect(operaciones[operaciones.length - 1]).toBe('Mis entregas')
    expect(operaciones.filter(e => e === 'Mis entregas')).toHaveLength(1)
  })

  it.each(['admin', 'encargado'] as const)('el %s la elige en Operaciones: navega a /mis-entregas y cierra el desplegable', async rol => {
    renderNav([rol])
    const user = userEvent.setup()
    const grupo = within(navEscritorio()).getByRole('button', { name: /Operaciones/ })
    await user.click(grupo)

    const desplegable = within(navEscritorio()).getByRole('menu')
    await user.click(within(desplegable).getByRole('menuitem', { name: 'Mis entregas' }))

    expect(screen.getByText('Ruta actual: /mis-entregas')).toBeInTheDocument()
    expect(within(navEscritorio()).queryByRole('menu')).toBeNull()
    expect(grupo).toHaveAttribute('aria-expanded', 'false')
  })

  it.each(['admin', 'encargado'] as const)('en el panel del %s, "Mis entregas" va bajo el titulo "Operaciones"', rol => {
    renderNav([rol])
    const panel = navMovil()
    const botones = within(panel).getAllByRole('button', { name: 'Mis entregas' })
    expect(botones).toHaveLength(1)
    // Operaciones es el ultimo grupo del panel: lo que viene despues de su
    // titulo es de Operaciones.
    expect(vieneDespues(within(panel).getByText('Operaciones'), botones[0])).toBe(true)
  })

  it.each(['preventista', 'transportista'] as const)(
    'el %s la ve suelta en la barra, y lleva a /mis-entregas',
    async rol => {
      renderNav([rol])
      const user = userEvent.setup()
      const boton = within(navEscritorio()).getByRole('button', { name: 'Mis entregas' })
      expect(boton).not.toHaveAttribute('aria-haspopup')
      expect(itemsSueltos()).toContain('Mis entregas')

      await user.click(boton)
      expect(screen.getByText('Ruta actual: /mis-entregas')).toBeInTheDocument()
    },
  )

  it.each(['preventista'] as const)(
    'en el panel del %s, "Mis entregas" va con los items sueltos, antes del primer grupo',
    rol => {
      renderNav([rol])
      const panel = navMovil()
      const boton = within(panel).getByRole('button', { name: 'Mis entregas' })
      expect(vieneDespues(boton, within(panel).getByText('Comercial'))).toBe(true)
    },
  )


  it.each([
    [['admin', 'preventista'], 'en Operaciones'],
    [['admin', 'encargado'], 'en Operaciones'],
    [['encargado', 'admin'], 'en Operaciones'],
    [['encargado', 'preventista'], 'en Operaciones'],
    [['preventista', 'admin'], 'suelta'],
    // #723: el extra de transportista no le suma una segunda "Mis entregas".
    [['admin', 'transportista'], 'en Operaciones'],
    [['encargado', 'transportista'], 'en Operaciones'],
    [['preventista', 'transportista'], 'suelta'],
  ] as const)(
    'el multi-rol %j la ve una sola vez, %s: la decide el rol primario',
    async (roles, donde) => {
      renderNav([...roles])
      const barra = await etiquetasDelEscritorio()
      expect(barra.filter(e => e === 'Mis entregas')).toHaveLength(1)
      expect(etiquetasDelMovil().filter(e => e === 'Mis entregas')).toHaveLength(1)
      expect(itemsSueltos().includes('Mis entregas')).toBe(donde === 'suelta')
    },
  )
})

// =============================================================================
// "HOY" DEL PREVENTISTA (WP-48, #773)
// =============================================================================

describe('TopNavigation — "Hoy" del preventista (WP-48)', () => {
  it('es el primer item del menu del preventista, suelto, en escritorio y en el panel', () => {
    renderNav(['preventista'])
    const primero = within(navEscritorio()).getAllByRole('button')[0]
    expect(textoDe(primero)).toBe('Hoy')
    expect(primero).not.toHaveAttribute('aria-haspopup')
    expect(etiquetasDelMovil()[0]).toBe('Hoy')
  })

  it('lleva a /hoy', async () => {
    renderNav(['preventista'])
    await irA('Hoy')
    expect(screen.getByText('Ruta actual: /hoy')).toBeInTheDocument()
  })

  const SIN_HOY: RolUsuario[][] = [
    ['admin'], ['encargado'], ['transportista'], ['deposito'],
    ['admin', 'preventista'], ['encargado', 'preventista'], ['transportista', 'preventista'], ['deposito', 'preventista'],
  ]
  it.each(SIN_HOY.map(roles => [roles]))(
    'con %j (el rol primario no es preventista) no aparece',
    async roles => {
      renderNav(roles)
      expect(await etiquetasDelEscritorio()).not.toContain('Hoy')
      expect(etiquetasDelMovil()).not.toContain('Hoy')
    },
  )
})

// =============================================================================
// INVARIANTE MENU <-> ROUTER
// =============================================================================

describe('TopNavigation — invariante menu <-> router', () => {
  it.each(Object.keys(LABELS_POR_ROL) as RolUsuario[])(
    'todo item visible para %s lleva a una ruta que ese rol puede abrir',
    async rol => {
      renderNav([rol])
      // La barra y, desde #713, la seccion "Administración" del menu del usuario.
      const administracion = await etiquetasDeAdministracion()
      expect(ordenado(administracion)).toEqual(ordenado(ADMINISTRACION_POR_ROL[rol]))
      const visibles = [...await etiquetasDelEscritorio(), ...administracion]
      expect(visibles.length).toBeGreaterThan(0)

      for (const etiqueta of visibles) {
        const ruta = RUTA_DE_LA_ETIQUETA[etiqueta]
        expect(ruta, `falta la ruta de "${etiqueta}" en la tabla del test`).toBeDefined()
        expect(
          RUTAS_PERMITIDAS_POR_ROL[rol],
          `"${etiqueta}" -> ${ruta} no esta habilitada para ${rol} en App.tsx`,
        ).toContain(ruta)
      }
    },
  )

  it.each(LABELS_POR_ROL.encargado)(
    'el item "%s" del encargado navega de verdad a la ruta que dice la tabla',
    async etiqueta => {
      renderNav(['encargado'])
      await irA(etiqueta)
      expect(screen.getByText(`Ruta actual: ${RUTA_DE_LA_ETIQUETA[etiqueta]}`)).toBeInTheDocument()
    },
  )

  it('el multi-rol preventista+transportista no ofrece nada fuera de su router', async () => {
    renderNav(['preventista', 'transportista'])
    // El rol PRIMARIO es el primero de rolesEfectivos (App.tsx L236-239), y es
    // contra ese que gatean las <Route>; isTransportista suma el extra.
    for (const etiqueta of await etiquetasDelEscritorio()) {
      expect(rutasDelRouter('preventista', 'transportista')).toContain(RUTA_DE_LA_ETIQUETA[etiqueta])
    }
  })

  it('el multi-rol transportista+preventista no ofrece rutas que el router le rebota: ve lo del transportista, Clientes y Productos', async () => {
    // #731: las <Route> gatean por el rol PRIMARIO (`effectiveRol`, App.tsx
    // L225-234). Cuando el menu filtraba todo por la union `rolesEfectivos`, a
    // un transportista con 'preventista' como rol extra (mig 155) le ofrecia
    // "Dashboard" y "Mis entregas", y el click rebotaba a /pedidos sin ningun
    // mensaje. Ahora esas dos se filtran por el rol primario; "Clientes" y
    // "Productos" no tienen gate (App.tsx L295-297), y el extra si las suma.
    // Desde #723 "Mis entregas" SI es del transportista (le muestra lo que
    // repartio): vuelve, ahora porque el router la deja pasar.
    renderNav(['transportista', 'preventista'])
    const visibles = await etiquetasDelEscritorio()

    expect(visibles).not.toContain('Dashboard')
    const esperado = ordenado(['Pedidos', 'Mis entregas', 'Cobros', 'Clientes', 'Productos'])
    expect(ordenado(visibles)).toEqual(esperado)
    expect(ordenado(etiquetasDelMovil())).toEqual(esperado)

    const fueraDelRouter = visibles
      .map(etiqueta => RUTA_DE_LA_ETIQUETA[etiqueta])
      .filter(ruta => !RUTAS_PERMITIDAS_POR_ROL.transportista.includes(ruta))
    expect(fueraDelRouter).toEqual([])
  })

  const ROLES = Object.keys(LABELS_POR_ROL) as RolUsuario[]
  const MULTI_ROLES = ROLES.flatMap(primario =>
    ROLES.filter(extra => extra !== primario).map(extra => [primario, extra] as const),
  )

  it.each(MULTI_ROLES)(
    'el multi-rol %s (primario) + %s (extra) no ofrece nada que el router del primario rebote',
    async (primario, extra) => {
      // El router de este usuario es el de su rol primario, mas las rutas
      // sin gate, que abre cualquiera (/clientes, todos menos depósito), mas lo que abre isTransportista (el unico
      // flag que suma los extras: /mis-entregas y /rendiciones, #723/#724). Lo
      // que ve es lo de su primario, lo sin gate que le toca al extra y, si el
      // extra es transportista, sus dos items (salvo admin y encargado).
      renderNav([primario, extra])
      const barra = await etiquetasDelEscritorio()
      const administracion = await etiquetasDeAdministracion()

      for (const etiqueta of [...barra, ...administracion]) {
        expect(
          rutasDelRouter(primario, extra),
          `"${etiqueta}" rebota para ${primario} con ${extra} extra`,
        ).toContain(RUTA_DE_LA_ETIQUETA[etiqueta])
      }

      // Lo sin gate del extra suma, salvo lo que la guarda le rebota al primario
      // (/clientes a depósito, #999).
      const sinGateDelExtra = LABELS_POR_ROL[extra].filter(e =>
        ETIQUETAS_SIN_GATE.includes(e) && RUTAS_PERMITIDAS_POR_ROL[primario].includes(RUTA_DE_LA_ETIQUETA[e]))
      expect(ordenado(barra))
        .toEqual(ordenado([...new Set([
          ...LABELS_POR_ROL[primario], ...sinGateDelExtra, ...etiquetasConGateDelExtra(primario, extra),
        ])]))
      // Administración tiene gate en las tres rutas: la decide el primario.
      expect(ordenado(administracion)).toEqual(ordenado(ADMINISTRACION_POR_ROL[primario]))
    },
  )
})

// =============================================================================
// MENU MOVIL
// =============================================================================

describe('TopNavigation — menu movil', () => {
  it('el boton arranca como "Abrir menu" con aria-expanded en false', () => {
    renderNav(['admin'])
    const boton = screen.getByRole('button', { name: 'Abrir menu' })
    expect(boton).toHaveAttribute('aria-expanded', 'false')
  })

  it('al abrirlo pasa a llamarse "Cerrar menu" y marca aria-expanded', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Abrir menu' }))

    const boton = screen.getByRole('button', { name: 'Cerrar menu' })
    expect(boton).toHaveAttribute('aria-expanded', 'true')
  })

  it('un segundo click en la hamburguesa lo cierra', async () => {
    // #730: el boton vive en el header, fuera de `menuRef`. El `mousedown` del
    // listener de "click afuera" cerraba el menu y el `onClick` del mismo toque
    // lo volvia a abrir. Ahora el listener ignora los toques sobre la
    // hamburguesa y el unico que la alterna es su onClick.
    renderNav(['admin'])
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Abrir menu' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar menu' }))

    expect(screen.queryByRole('button', { name: 'Cerrar menu' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Abrir menu' }))
      .toHaveAttribute('aria-expanded', 'false')
  })

  it('un click afuera del menu movil abierto lo sigue cerrando', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: 'Abrir menu' }))
    await user.click(screen.getByText(/Ruta actual:/))

    expect(screen.getByRole('button', { name: 'Abrir menu' }))
      .toHaveAttribute('aria-expanded', 'false')
  })

  it('elegir un item del menu movil navega y cierra el menu', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Abrir menu' }))

    await user.click(within(navMovil()).getByRole('button', { name: 'Clientes' }))

    expect(screen.getByText('Ruta actual: /clientes')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir menu' }))
      .toHaveAttribute('aria-expanded', 'false')
  })

  it('muestra los titulos de los grupos que le tocan al rol', () => {
    renderNav(['admin'])
    const movil = navMovil()
    expect(within(movil).getByText('Comercial')).toBeInTheDocument()
    expect(within(movil).getByText('Inventario')).toBeInTheDocument()
    expect(within(movil).getByText('Operaciones')).toBeInTheDocument()
  })

  it('al deposito no le muestra los grupos que no puede ver', () => {
    renderNav(['deposito'])
    const movil = navMovil()
    expect(within(movil).getByText('Inventario')).toBeInTheDocument()
    expect(within(movil).queryByText('Comercial')).toBeNull()
    expect(within(movil).queryByText('Operaciones')).toBeNull()
  })
})

// =============================================================================
// DESTINO DEL SKIP LINK
// =============================================================================

describe('TopNavigation — destino del skip link "Ir a la navegación"', () => {
  // SkipLinks.tsx enfoca document.getElementById('main-navigation'). La barra
  // solo se muestra desde xl (#799; con #713 era desde 2xl), asi que el destino
  // tiene que envolver tambien a la hamburguesa, que es la navegacion en
  // cualquier ancho menor.
  it('envuelve a la hamburguesa y a la barra de navegacion', () => {
    renderNav(['admin'])
    const destino = document.getElementById('main-navigation')
    if (!destino) throw new Error('No hay ningun elemento con id "main-navigation"')
    expect(within(destino).getByRole('button', { name: 'Abrir menu' })).toBeInTheDocument()
    expect(within(destino).getByRole('navigation', { name: 'Navegacion principal' })).toBeInTheDocument()
  })
})

// =============================================================================
// MENU DE USUARIO
// =============================================================================

describe('TopNavigation — menu de usuario', () => {
  it('muestra nombre, email, label del rol y la version del build', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))

    expect(screen.getByText('Jorge Perez')).toBeInTheDocument()
    expect(screen.getByText('jorge@distribuidora.test')).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(screen.getByText('Version abc123def456')).toBeInTheDocument()
  })

  it('"Cerrar sesion" llama a onLogout', async () => {
    const { onLogout } = renderNav(['admin'])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar sesion' }))

    expect(onLogout).toHaveBeenCalledTimes(1)
  })

  it('el boton cerrado no ofrece "Cerrar sesion"', () => {
    renderNav(['admin'])
    expect(screen.queryByRole('button', { name: 'Cerrar sesion' })).toBeNull()
  })

  it('un segundo click en el boton de usuario cierra el menu', async () => {
    renderNav(['admin'])
    const user = userEvent.setup()
    const boton = screen.getByRole('button', { name: 'Menu de usuario' })

    await user.click(boton)
    expect(boton).toHaveAttribute('aria-expanded', 'true')
    await user.click(boton)
    expect(boton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Cerrar sesion' })).toBeNull()
  })

  it('el label del rol sale de perfil.rol, no de los roles efectivos', async () => {
    renderNav(['admin'], {
      perfil: { id: 'u-9', nombre: 'Ana Gomez', email: 'ana@t.test', rol: 'encargado' } as unknown as PerfilDB,
    })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))

    expect(screen.getByText('Encargado')).toBeInTheDocument()
  })

  it('sin perfil muestra "Usuario" y el rol como "Sin rol"', async () => {
    renderNav(['admin'], { perfil: null })
    const user = userEvent.setup()

    expect(screen.getByRole('button', { name: 'Menu de usuario' })).toHaveTextContent('Usuario')
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))
    expect(screen.getByText('Sin rol')).toBeInTheDocument()
  })
})

// =============================================================================
// TEMA
// =============================================================================

describe('TopNavigation — boton de tema', () => {
  it('en claro ofrece "Cambiar a modo oscuro" y llama a toggleDarkMode', async () => {
    renderNav(['admin'], { oscuro: false })
    const user = userEvent.setup()

    const boton = screen.getByRole('button', { name: 'Cambiar a modo oscuro' })
    expect(screen.queryByRole('button', { name: 'Cambiar a modo claro' })).toBeNull()

    await user.click(boton)
    expect(toggleDarkMode).toHaveBeenCalledTimes(1)
  })

  it('en oscuro ofrece "Cambiar a modo claro"', async () => {
    renderNav(['admin'], { oscuro: true })
    const user = userEvent.setup()

    const boton = screen.getByRole('button', { name: 'Cambiar a modo claro' })
    expect(screen.queryByRole('button', { name: 'Cambiar a modo oscuro' })).toBeNull()

    await user.click(boton)
    expect(toggleDarkMode).toHaveBeenCalledTimes(1)
  })
})

// =============================================================================
// BARRA SUPERIOR EN EL CELULAR (#1047)
// =============================================================================

// jsdom no aplica Tailwind: no hay forma de medir el ancho. Lo que se fija son
// las clases que lo producen. En el celular (debajo de `sm`, 640 px) el boton de
// tema sale de la barra y vive en el menu del usuario; desde `sm` queda en la
// barra como siempre. La medicion real de 375 px se hace en el navegador.
describe('TopNavigation — barra superior en el celular (#1047)', () => {
  const botonDeLaBarra = (nombre: string): HTMLElement =>
    within(screen.getByRole('banner')).getByRole('button', { name: nombre })

  async function abrirMenuDeUsuario(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Menu de usuario' }))
    return user
  }

  it('el boton de tema de la barra es solo de escritorio: oculto debajo de sm, visible desde sm', () => {
    renderNav(['admin'])
    const boton = botonDeLaBarra('Cambiar a modo oscuro')

    expect(boton).toHaveClass('hidden')
    expect(boton).toHaveClass('sm:inline-flex')
  })

  it('el menu de usuario tiene un item de tema solo de celular que llama a toggleDarkMode', async () => {
    renderNav(['admin'])
    const user = await abrirMenuDeUsuario()

    const item = screen.getByRole('button', { name: 'Modo oscuro' })
    expect(item).toHaveClass('sm:hidden')
    expect(item).not.toHaveClass('hidden')

    await user.click(item)
    expect(toggleDarkMode).toHaveBeenCalledTimes(1)
  })

  it('en oscuro el item del menu ofrece "Modo claro" y llama a toggleDarkMode', async () => {
    renderNav(['admin'], { oscuro: true })
    const user = await abrirMenuDeUsuario()

    expect(screen.queryByRole('button', { name: 'Modo oscuro' })).toBeNull()
    const item = screen.getByRole('button', { name: 'Modo claro' })
    expect(item).toHaveClass('sm:hidden')

    await user.click(item)
    expect(toggleDarkMode).toHaveBeenCalledTimes(1)
  })

  it('el item de tema no vive en "Administración" y no existe con el menu cerrado', async () => {
    renderNav(['admin'])
    expect(screen.queryByRole('button', { name: 'Modo oscuro' })).toBeNull()

    await abrirMenuDeUsuario()
    const item = screen.getByRole('button', { name: 'Modo oscuro' })
    expect(within(screen.getByRole('group', { name: 'Administración' })).queryByRole('button', { name: 'Modo oscuro' })).toBeNull()
    expect(item.closest('[role="group"]')).toBeNull()
  })

  it('el item de tema esta en el menu para todos los roles (no depende del rol)', async () => {
    renderNav(['preventista'])
    await abrirMenuDeUsuario()
    expect(screen.getByRole('button', { name: 'Modo oscuro' })).toBeInTheDocument()
  })

  it('el lado derecho puede ceder (min-w-0) y el avatar con su menu no se achica (shrink-0)', () => {
    renderNav(['admin'])
    const ladoDerecho = botonDeLaBarra('Cambiar a modo oscuro').parentElement as HTMLElement
    const menuDeUsuario = screen.getByRole('button', { name: 'Menu de usuario' }).parentElement as HTMLElement

    expect(ladoDerecho).toHaveClass('min-w-0')
    expect(ladoDerecho).toContainElement(menuDeUsuario)
    expect(menuDeUsuario.parentElement).toBe(ladoDerecho)
    expect(menuDeUsuario).toHaveClass('shrink-0')
  })
})
